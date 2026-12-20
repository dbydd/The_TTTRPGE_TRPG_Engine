#!/usr/bin/env bun
/**
 * Minimal zero-dependency stdio-to-Streamable-HTTP MCP relay for ACP agents
 * whose `agentCapabilities.mcpCapabilities.http` is not true.
 *
 * Works in both source mode (`bun apps/server/src/acp/stdioMcpRelay.ts <mcpHttpUrl>`)
 * and compiled single-binary CLI mode (`tttrpge --acp-mcp-relay <mcpHttpUrl>`).
 */

function writeLine(obj: unknown): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function writeRpcError(id: unknown, code: number, message: string): void {
  if (id === undefined || id === null) return;
  writeLine({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  });
}

export async function runStdioMcpRelay(targetUrl: string): Promise<void> {
  const cleanUrl = targetUrl.trim();
  if (!cleanUrl) {
    process.stderr.write('[tttrpge-stdio-mcp-relay] Missing target MCP HTTP URL argument.\n');
    process.exit(1);
  }

  let mcpSessionId: string | undefined;

  async function forwardMessage(rawLine: string): Promise<void> {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawLine) as Record<string, unknown>;
    } catch {
      return;
    }

    const reqId = parsed.id;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (mcpSessionId) {
      headers['Mcp-Session-Id'] = mcpSessionId;
    }

    let res: Response;
    try {
      res = await fetch(cleanUrl, {
        method: 'POST',
        headers,
        body: rawLine,
      });
    } catch (err) {
      writeRpcError(
        reqId,
        -32000,
        `MCP HTTP relay fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    const newSessionId = res.headers.get('Mcp-Session-Id') || res.headers.get('mcp-session-id');
    if (newSessionId) {
      mcpSessionId = newSessionId;
    }

    if (res.status === 202 || res.status === 204) {
      return;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const bodyText = await res.text();

    if (!res.ok) {
      if (bodyText.trim().startsWith('{')) {
        process.stdout.write(`${bodyText.trim()}\n`);
        return;
      }
      writeRpcError(reqId, -32000, `MCP HTTP relay error (${res.status}): ${bodyText.slice(0, 300)}`);
      return;
    }

    if (!bodyText.trim()) return;

    if (contentType.includes('text/event-stream')) {
      for (const line of bodyText.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('data:')) {
          const data = trimmed.slice(5).trim();
          if (data.startsWith('{') || data.startsWith('[')) {
            process.stdout.write(`${data}\n`);
          }
        }
      }
      return;
    }

    try {
      const json = JSON.parse(bodyText);
      if (Array.isArray(json)) {
        for (const item of json) {
          writeLine(item);
        }
      } else {
        writeLine(json);
      }
    } catch {
      process.stdout.write(`${bodyText.trim()}\n`);
    }
  }

  const reader = Bun.stdin.stream().getReader();
  let byteBuf = Buffer.alloc(0);
  let queue: Promise<void> = Promise.resolve();

  const enqueue = (line: string) => {
    queue = queue.then(() => forwardMessage(line)).catch((err) => {
      process.stderr.write(
        `[tttrpge-stdio-mcp-relay] Forward error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    });
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      byteBuf = byteBuf.length === 0 ? Buffer.from(value) : Buffer.concat([byteBuf, value]);

      while (byteBuf.length > 0) {
        if (byteBuf.subarray(0, 15).toString('ascii').toLowerCase().startsWith('content-length:')) {
          const sepIdx = byteBuf.indexOf('\r\n\r\n');
          const altSepIdx = sepIdx === -1 ? byteBuf.indexOf('\n\n') : -1;
          const headerEnd = sepIdx !== -1 ? sepIdx : altSepIdx;
          const sepLen = sepIdx !== -1 ? 4 : 2;
          if (headerEnd === -1) break;

          const headerText = byteBuf.subarray(0, headerEnd).toString('utf8');
          const match = /content-length:\s*(\d+)/i.exec(headerText);
          if (!match) {
            byteBuf = byteBuf.subarray(headerEnd + sepLen);
            continue;
          }
          const bodyLen = Number(match[1]);
          const bodyStart = headerEnd + sepLen;
          if (byteBuf.length < bodyStart + bodyLen) break;

          const body = byteBuf.subarray(bodyStart, bodyStart + bodyLen).toString('utf8').trim();
          byteBuf = byteBuf.subarray(bodyStart + bodyLen);
          if (body) enqueue(body);
          continue;
        }

        const nlIdx = byteBuf.indexOf(0x0a);
        if (nlIdx === -1) break;
        const line = byteBuf.subarray(0, nlIdx).toString('utf8').trim();
        byteBuf = byteBuf.subarray(nlIdx + 1);
        if (line) enqueue(line);
      }
    }

    const tail = byteBuf.toString('utf8').trim();
    if (tail) enqueue(tail);
    await queue;
  } finally {
    reader.releaseLock();
  }
}

if (import.meta.main) {
  const targetUrl = process.argv[2]?.trim() || '';
  void runStdioMcpRelay(targetUrl);
}
