import type { WorldBoxLaunchConfig, WorldBoxMcpCallResult, WorldBoxMcpTransport } from './types';
import { WorldBoxError } from './types';

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

type RpcTimeoutHandle = NodeJS.Timeout | number;

interface PendingRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: RpcTimeoutHandle;
}

const DEFAULT_RPC_TIMEOUT_MS = 30_000;

/**
 * Lightweight, zero-dependency JSON-RPC 2.0 stdio MCP client for Bun.
 * Speaks newline-delimited JSON-RPC over stdin/stdout (compatible with Python `mcp` SDK / worldbox-mcp 0.6.0).
 */
export class StdioWorldBoxMcpClient implements WorldBoxMcpTransport {
  private proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'> | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private connected = false;
  private cachedTools: string[] = [];
  private stderrTail: string[] = [];
  private readonly config: WorldBoxLaunchConfig;

  constructor(config: WorldBoxLaunchConfig) {
    this.config = config;
  }

  isConnected(): boolean {
    return this.connected && this.proc !== null;
  }

  getStderrTail(): string {
    return this.stderrTail.join('\n').trim();
  }

  async connect(): Promise<{ serverName?: string; tools: string[] }> {
    if (this.connected && this.proc) {
      return { tools: [...this.cachedTools] };
    }

    await this.close();
    this.stderrTail = [];

    const mergedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) mergedEnv[k] = v;
    }
    if (this.config.worldboxDir) {
      mergedEnv.WORLDBOX_MCP_WORLDBOX_DIR = this.config.worldboxDir;
    }
    if (this.config.env) {
      for (const [k, v] of Object.entries(this.config.env)) {
        mergedEnv[k] = v;
      }
    }

    let proc: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
    try {
      proc = Bun.spawn([this.config.command, ...this.config.args], {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        cwd: this.config.cwd,
        env: mergedEnv,
      });
    } catch (err) {
      throw new WorldBoxError(
        'BRIDGE_ERROR',
        `无法启动 WorldBox MCP 进程 (${this.config.command}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    this.proc = proc;
    this.pumpStdout(proc.stdout);
    this.pumpStderr(proc.stderr);
    void proc.exited.then((code) => {
      const stderr = this.getStderrTail();
      this.connected = false;
      this.proc = null;
      const err = new WorldBoxError(
        'NOT_CONNECTED',
        `WorldBox MCP 进程已退出 (code=${code})${stderr ? `: ${stderr.slice(-300)}` : ''}`,
      );
      this.rejectAllPending(err);
    });

    try {
      const initResult = await this.sendRequest(
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: {
            name: 'tttrpge-worldbox-bridge',
            version: '0.1.0',
          },
        },
        this.config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
      );

      this.sendNotification('notifications/initialized', {});
      this.connected = true;

      const tools = await this.listTools();
      this.cachedTools = tools;

      const serverInfo = initResult.serverInfo as { name?: string } | undefined;
      return {
        serverName: serverInfo?.name,
        tools,
      };
    } catch (err) {
      await this.close();
      throw err instanceof WorldBoxError
        ? err
        : new WorldBoxError(
            'BRIDGE_ERROR',
            `WorldBox MCP 握手失败: ${err instanceof Error ? err.message : String(err)}`,
          );
    }
  }

  async listTools(): Promise<string[]> {
    const res = await this.sendRequest('tools/list', {}, this.config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS);
    const rawTools = Array.isArray(res.tools) ? res.tools : [];
    const names: string[] = [];
    for (const item of rawTools) {
      if (item && typeof item === 'object' && 'name' in item && typeof item.name === 'string' && item.name.length > 0) {
        names.push(item.name);
      }
    }
    this.cachedTools = names;
    return [...names];
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<WorldBoxMcpCallResult> {
    if (!this.connected || !this.proc) {
      throw new WorldBoxError('NOT_CONNECTED', 'WorldBox MCP 尚未连接，请先执行 connect。');
    }

    const res = await this.sendRequest(
      'tools/call',
      { name, arguments: args },
      timeoutMs ?? this.config.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS,
    );

    const isError = res.isError === true;
    const contentBlocks = Array.isArray(res.content) ? res.content : [];
    let rawText = '';
    let image: WorldBoxMcpCallResult['image'];

    for (const block of contentBlocks) {
      if (!block || typeof block !== 'object') continue;
      const typed = block as Record<string, unknown>;
      if (typed.type === 'text' && typeof typed.text === 'string') {
        rawText = rawText ? `${rawText}\n${typed.text}` : typed.text;
      } else if (typed.type === 'image' && typeof typed.data === 'string') {
        const mime =
          (typeof typed.mimeType === 'string' && typed.mimeType) ||
          (typeof typed.mime_type === 'string' && typed.mime_type) ||
          'image/jpeg';
        image = {
          dataBase64: typed.data,
          mimeType: mime,
        };
      }
    }

    let parsedData: Record<string, unknown> = {};
    if (res.structuredContent && typeof res.structuredContent === 'object' && !Array.isArray(res.structuredContent)) {
      parsedData = res.structuredContent as Record<string, unknown>;
    } else if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedData = parsed as Record<string, unknown>;
        } else {
          parsedData = { value: parsed };
        }
      } catch {
        parsedData = { text: rawText };
      }
    }

    if (isError) {
      const msg =
        (typeof parsedData.message === 'string' && parsedData.message) ||
        (typeof parsedData.error === 'string' && parsedData.error) ||
        rawText ||
        `MCP 工具 ${name} 返回错误`;
      throw new WorldBoxError('BRIDGE_ERROR', msg);
    }

    return {
      data: parsedData,
      image,
      rawText: rawText || undefined,
    };
  }

  async close(): Promise<void> {
    this.connected = false;
    const proc = this.proc;
    this.proc = null;
    this.rejectAllPending(new WorldBoxError('NOT_CONNECTED', 'WorldBox MCP 连接已关闭。'));
    if (proc) {
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      try {
        proc.kill();
      } catch {
        // ignore
      }
      try {
        const timeout = Promise.withResolvers<void>();
        setTimeout(() => timeout.resolve(), 1500);
        await Promise.race([proc.exited, timeout.promise]);
      } catch {
        // ignore
      }
    }
  }

  private sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.proc) return;
    const line = `${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`;
    this.proc.stdin.write(line);
  }

  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (!this.proc) {
      return Promise.reject(new WorldBoxError('NOT_CONNECTED', 'WorldBox MCP 进程未运行。'));
    }

    const id = this.nextId++;
    const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
    const deferred = Promise.withResolvers<Record<string, unknown>>();

    const timer = setTimeout(() => {
      this.pending.delete(id);
      deferred.reject(new WorldBoxError('BRIDGE_ERROR', `WorldBox MCP 调用 ${method} 超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    this.pending.set(id, { resolve: deferred.resolve, reject: deferred.reject, timer });
    try {
      this.proc.stdin.write(payload);
    } catch (err) {
      clearTimeout(timer);
      this.pending.delete(id);
      deferred.reject(
        new WorldBoxError(
          'BRIDGE_ERROR',
          `向 WorldBox MCP 写入失败: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
    return deferred.promise;
  }

  private pumpStdout(stream: ReadableStream<Uint8Array>): void {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const run = async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          while (true) {
            // Support optional LSP-style Content-Length framing if emitted
            const headerMatch = /^Content-Length:\s*(\d+)\r?\n\r?\n/.exec(buffer);
            if (headerMatch) {
              const len = Number(headerMatch[1]);
              const bodyStart = headerMatch[0].length;
              if (Buffer.byteLength(buffer.slice(bodyStart), 'utf-8') < len) {
                break;
              }
              const body = buffer.slice(bodyStart, bodyStart + len);
              buffer = buffer.slice(bodyStart + len);
              this.handleLine(body);
              continue;
            }

            const nl = buffer.indexOf('\n');
            if (nl === -1) break;
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line) {
              this.handleLine(line);
            }
          }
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
            if (this.stderrTail.length > 30) {
              this.stderrTail.shift();
            }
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

  private handleLine(line: string): void {
    if (!line.startsWith('{')) return;
    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(line) as JsonRpcResponse;
    } catch {
      return;
    }

    if (msg.id === undefined || msg.id === null) {
      return;
    }
    const reqId = typeof msg.id === 'number' ? msg.id : Number(msg.id);
    const entry = this.pending.get(reqId);
    if (!entry) return;

    clearTimeout(entry.timer);
    this.pending.delete(reqId);

    if (msg.error) {
      entry.reject(
        new WorldBoxError(
          'BRIDGE_ERROR',
          msg.error.message ?? `MCP JSON-RPC error (${msg.error.code ?? 'unknown'})`,
        ),
      );
      return;
    }

    entry.resolve((msg.result ?? {}) as Record<string, unknown>);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }
}
