import { AcpError } from './types';

export type JsonRpcId = number | string;

interface JsonRpcIncomingMessage {
  jsonrpc?: string;
  id?: JsonRpcId | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

export type AcpNotificationHandler = (method: string, params: Record<string, unknown>) => void;
export type AcpRequestHandler = (
  method: string,
  params: Record<string, unknown>,
) => Promise<unknown> | unknown;
export type AcpExitHandler = (code: number | null, stderrTail: string) => void;

export interface StdioAcpClientOptions {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  defaultTimeoutMs?: number;
  onNotification?: AcpNotificationHandler;
  onRequest?: AcpRequestHandler;
  onExit?: AcpExitHandler;
}

type TimeoutHandle = ReturnType<typeof setTimeout>;

interface PendingRpc {
  method: string;
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: TimeoutHandle;
}

const DEFAULT_RPC_TIMEOUT_MS = 30_000;
const MAX_STDERR_LINES = 50;

/**
 * Bidirectional JSON-RPC 2.0 over stdio (NDJSON) client for ACP v1 subprocesses.
 * Handles:
 * - client -> agent requests & correlated responses
 * - client -> agent notifications (e.g. session/cancel)
 * - agent -> client notifications (e.g. session/update)
 * - agent -> client reverse requests (e.g. session/request_permission, fs/read_text_file, fs/write_text_file)
 * - partial/chunked frames, optional Content-Length headers, stderr capture, timeouts, and process exit cleanup.
 */
export class StdioAcpClient {
  private proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'> | null = null;
  private nextId = 1;
  private pending = new Map<string, PendingRpc>();
  private stderrTail: string[] = [];
  private alive = false;
  private closing = false;
  private readonly options: StdioAcpClientOptions;
  private notificationHandler?: AcpNotificationHandler;
  private requestHandler?: AcpRequestHandler;
  private exitHandler?: AcpExitHandler;

  constructor(options: StdioAcpClientOptions) {
    this.options = options;
    this.notificationHandler = options.onNotification;
    this.requestHandler = options.onRequest;
    this.exitHandler = options.onExit;
  }

  isRunning(): boolean {
    return this.alive && this.proc !== null;
  }

  getStderrTail(): string {
    return this.stderrTail.join('\n').trim();
  }

  setNotificationHandler(handler?: AcpNotificationHandler): void {
    this.notificationHandler = handler;
  }

  setRequestHandler(handler?: AcpRequestHandler): void {
    this.requestHandler = handler;
  }

  setExitHandler(handler?: AcpExitHandler): void {
    this.exitHandler = handler;
  }

  async start(): Promise<void> {
    if (this.alive && this.proc) return;
    await this.close();

    this.closing = false;
    this.stderrTail = [];

    const mergedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) mergedEnv[k] = v;
    }
    if (this.options.env) {
      for (const [k, v] of Object.entries(this.options.env)) {
        mergedEnv[k] = v;
      }
    }

    const argv = [this.options.command, ...(this.options.args ?? [])];
    let proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
    try {
      proc = Bun.spawn(argv, {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        cwd: this.options.cwd,
        env: mergedEnv,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new AcpError(
        'SPAWN_FAILED',
        `无法启动 ACP 进程 (${this.options.command}): ${msg}`,
      );
    }

    this.proc = proc;
    this.alive = true;

    this.pumpStdout(proc.stdout);
    this.pumpStderr(proc.stderr);

    void proc.exited.then((code) => {
      const wasClosing = this.closing;
      const stderr = this.getStderrTail();
      this.alive = false;
      if (this.proc === proc) {
        this.proc = null;
      }
      const err = new AcpError(
        wasClosing ? 'CLOSED' : 'CLOSED',
        `ACP 进程已退出 (code=${code})${stderr ? `: ${stderr.slice(-400)}` : ''}`,
      );
      this.rejectAllPending(err);
      if (!wasClosing && this.exitHandler) {
        try {
          this.exitHandler(code, stderr);
        } catch {
          // ignore listener errors
        }
      }
    });
  }

  sendRequest<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    if (!this.alive || !this.proc) {
      return Promise.reject(new AcpError('CLOSED', `ACP 进程未运行，无法发送 ${method}`));
    }

    const id = this.nextId++;
    const key = String(id);
    const effectiveTimeout = timeoutMs ?? this.options.defaultTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    const deferred = Promise.withResolvers<Record<string, unknown>>();

    const timer = setTimeout(() => {
      this.pending.delete(key);
      const stderr = this.getStderrTail();
      deferred.reject(
        new AcpError(
          'TIMEOUT',
          `ACP 调用 ${method} 超时 (${effectiveTimeout}ms)${stderr ? ` | stderr: ${stderr.slice(-300)}` : ''}`,
        ),
      );
    }, effectiveTimeout);

    this.pending.set(key, {
      method,
      resolve: deferred.resolve,
      reject: deferred.reject,
      timer,
    });

    try {
      this.writeMessage({ jsonrpc: '2.0', id, method, params });
    } catch (err) {
      clearTimeout(timer);
      this.pending.delete(key);
      deferred.reject(
        new AcpError(
          'CLOSED',
          `向 ACP 进程写入 ${method} 失败: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }

    return deferred.promise as Promise<T>;
  }

  sendNotification(method: string, params: Record<string, unknown> = {}): void {
    if (!this.alive || !this.proc) return;
    try {
      this.writeMessage({ jsonrpc: '2.0', method, params });
    } catch {
      // process may already be closing
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.alive = false;
    const proc = this.proc;
    this.proc = null;

    this.rejectAllPending(new AcpError('CLOSED', 'ACP 客户端连接已关闭。'));

    if (!proc) return;

    try {
      proc.stdin.end();
    } catch {
      // ignore
    }

    // Give process a brief chance to exit cleanly on EOF before SIGTERM
    const exitedEarly = await this.waitExitWithTimeout(proc, 300);
    if (!exitedEarly) {
      try {
        proc.kill('SIGTERM');
      } catch {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }
      const exitedAfterTerm = await this.waitExitWithTimeout(proc, 1200);
      if (!exitedAfterTerm) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        await this.waitExitWithTimeout(proc, 500);
      }
    }
  }

  private async waitExitWithTimeout(
    proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>,
    ms: number,
  ): Promise<boolean> {
    let timer: TimeoutHandle | undefined;
    try {
      const result = await Promise.race([
        proc.exited.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), ms);
        }),
      ]);
      return result;
    } catch {
      return true;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private writeMessage(payload: Record<string, unknown>): void {
    if (!this.proc) {
      throw new Error('subprocess not active');
    }
    const line = `${JSON.stringify(payload)}\n`;
    this.proc.stdin.write(line);
  }

  private writeReverseResponse(id: JsonRpcId, result: unknown): void {
    if (!this.alive || !this.proc) return;
    try {
      this.writeMessage({
        jsonrpc: '2.0',
        id,
        result: result === undefined ? null : result,
      });
    } catch {
      // ignore write failure during shutdown
    }
  }

  private writeReverseError(id: JsonRpcId, code: number, message: string, data?: unknown): void {
    if (!this.alive || !this.proc) return;
    const errorObj: Record<string, unknown> = { code, message };
    if (data !== undefined) {
      errorObj.data = data;
    }
    try {
      this.writeMessage({
        jsonrpc: '2.0',
        id,
        error: errorObj,
      });
    } catch {
      // ignore write failure during shutdown
    }
  }

  private pumpStdout(stream: ReadableStream<Uint8Array>): void {
    const reader = stream.getReader();
    let byteBuf = Buffer.alloc(0);

    const run = async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          byteBuf = byteBuf.length === 0 ? Buffer.from(value) : Buffer.concat([byteBuf, value]);

          while (byteBuf.length > 0) {
            // Optional LSP-style Content-Length framing support (byte-exact for UTF-8)
            if (byteBuf.subarray(0, 15).toString('ascii').toLowerCase().startsWith('content-length:')) {
              const sepIdx = byteBuf.indexOf('\r\n\r\n');
              const altSepIdx = sepIdx === -1 ? byteBuf.indexOf('\n\n') : -1;
              const headerEnd = sepIdx !== -1 ? sepIdx : altSepIdx;
              const sepLen = sepIdx !== -1 ? 4 : 2;
              if (headerEnd === -1) break;

              const headerText = byteBuf.subarray(0, headerEnd).toString('utf8');
              const match = /content-length:\s*(\d+)/i.exec(headerText);
              if (!match) {
                // Malformed header, drop up to separator
                byteBuf = byteBuf.subarray(headerEnd + sepLen);
                continue;
              }
              const bodyLen = Number(match[1]);
              const bodyStart = headerEnd + sepLen;
              if (byteBuf.length < bodyStart + bodyLen) {
                break;
              }
              const body = byteBuf.subarray(bodyStart, bodyStart + bodyLen).toString('utf8').trim();
              byteBuf = byteBuf.subarray(bodyStart + bodyLen);
              if (body) {
                this.handleRawLine(body);
              }
              continue;
            }

            const nlIdx = byteBuf.indexOf(0x0a); // '\n'
            if (nlIdx === -1) break;
            const line = byteBuf.subarray(0, nlIdx).toString('utf8').trim();
            byteBuf = byteBuf.subarray(nlIdx + 1);
            if (line) {
              this.handleRawLine(line);
            }
          }
        }
        // Flush any remaining complete JSON without trailing newline
        const tail = byteBuf.toString('utf8').trim();
        if (tail) {
          this.handleRawLine(tail);
        }
      } catch {
        // stream closed on shutdown
      } finally {
        reader.releaseLock();
      }
    };

    void run();
  }

  private pumpStderr(stream: ReadableStream<Uint8Array>): void {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const run = async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            this.stderrTail.push(trimmed);
            if (this.stderrTail.length > MAX_STDERR_LINES) {
              this.stderrTail.shift();
            }
          }
        }
        const tail = buffer.trim();
        if (tail) {
          this.stderrTail.push(tail);
          if (this.stderrTail.length > MAX_STDERR_LINES) {
            this.stderrTail.shift();
          }
        }
      } catch {
        // ignore
      } finally {
        reader.releaseLock();
      }
    };

    void run();
  }

  private handleRawLine(line: string): void {
    if (!line.startsWith('{')) return;

    let msg: JsonRpcIncomingMessage;
    try {
      msg = JSON.parse(line) as JsonRpcIncomingMessage;
    } catch {
      return;
    }

    if (!msg || typeof msg !== 'object') return;

    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === 'string' && msg.method.length > 0;

    // 1. Agent -> Client reverse JSON-RPC request (must reply)
    if (hasId && hasMethod) {
      this.dispatchReverseRequest(msg.id as JsonRpcId, msg.method!, msg.params ?? {});
      return;
    }

    // 2. Agent -> Client JSON-RPC notification
    if (!hasId && hasMethod) {
      if (this.notificationHandler) {
        try {
          this.notificationHandler(msg.method!, msg.params ?? {});
        } catch {
          // isolate handler errors from transport loop
        }
      }
      return;
    }

    // 3. Response to a Client -> Agent request
    if (hasId) {
      const key = String(msg.id);
      const entry = this.pending.get(key);
      if (!entry) return;

      clearTimeout(entry.timer);
      this.pending.delete(key);

      if (msg.error) {
        entry.reject(
          new AcpError(
            'RPC_ERROR',
            msg.error.message ?? `ACP JSON-RPC 错误 (${msg.error.code ?? 'unknown'})`,
            msg.error.code,
            msg.error.data,
          ),
        );
        return;
      }

      const resultObj =
        msg.result && typeof msg.result === 'object' && !Array.isArray(msg.result)
          ? (msg.result as Record<string, unknown>)
          : { value: msg.result };
      entry.resolve(resultObj);
    }
  }

  private dispatchReverseRequest(
    id: JsonRpcId,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (!this.requestHandler) {
      this.writeReverseError(id, -32601, `Client method not supported: ${method}`);
      return;
    }

    Promise.resolve()
      .then(() => this.requestHandler!(method, params))
      .then((result) => {
        this.writeReverseResponse(id, result);
      })
      .catch((err) => {
        if (err instanceof AcpError) {
          this.writeReverseError(id, err.rpcCode ?? -32000, err.message, err.data);
        } else {
          const message = err instanceof Error ? err.message : String(err);
          this.writeReverseError(id, -32000, message);
        }
      });
  }

  private rejectAllPending(err: Error): void {
    for (const [key, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(key);
    }
  }
}
