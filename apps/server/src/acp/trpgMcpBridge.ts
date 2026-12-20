import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AcpMcpServerEntry,
  AcpParticipantKind,
  TrpgMcpToolDefinition,
} from './types';

export const DEFAULT_MCP_PROTOCOL_VERSION = '2025-03-26';
export const TRPG_MCP_SERVER_NAME = 'tttrpge';
export const TRPG_MCP_SERVER_INFO = {
  name: 'tttrpge-domain-mcp',
  version: '0.2.0',
} as const;

export interface RegisteredMcpSession {
  token: string;
  mcpSessionId: string;
  sessionKey?: string;
  participantKind?: AcpParticipantKind;
  participantId?: string;
  participantName?: string;
  tools: Map<string, TrpgMcpToolDefinition>;
  toolList: TrpgMcpToolDefinition[];
  createdAt: number;
  lastUsedAt: number;
}

export interface RegisterMcpSessionOptions {
  tools: TrpgMcpToolDefinition[];
  sessionKey?: string;
  participantKind?: AcpParticipantKind;
  participantId?: string;
  participantName?: string;
}

interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

const MCP_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

function makeRpcResponse(id: number | string | null, result: unknown): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

function makeRpcError(
  id: number | string | null,
  code: number,
  message: string,
  data?: unknown,
): Record<string, unknown> {
  const err: Record<string, unknown> = { code, message };
  if (data !== undefined) err.data = data;
  return {
    jsonrpc: '2.0',
    id,
    error: err,
  };
}

function jsonHttpResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...MCP_CORS_HEADERS,
      ...(extraHeaders ?? {}),
    },
  });
}

/**
 * Returns the absolute path to the bundled stdio-to-HTTP MCP relay script.
 */
export function resolveStdioMcpRelayPath(): string {
  return path.resolve(import.meta.dir, 'stdioMcpRelay.ts');
}

/**
 * Build the `mcpServers` entry passed to ACP `session/new` / `session/load`.
 * Uses Streamable HTTP directly when the ACP agent advertises `mcpCapabilities.http`,
 * and automatically falls back to the bundled stdio-to-HTTP relay otherwise:
 * - Source tree: `[relayScriptPath, mcpUrl]`
 * - Compiled single-binary CLI (`/$bunfs` or missing relay script on disk): `['--acp-mcp-relay', mcpUrl]`
 */
export function buildAcpMcpServerEntry(opts: {
  mcpUrl: string;
  supportsHttp: boolean;
  serverName?: string;
}): AcpMcpServerEntry {
  const name = opts.serverName ?? TRPG_MCP_SERVER_NAME;
  if (opts.supportsHttp) {
    return {
      type: 'http',
      name,
      url: opts.mcpUrl,
      headers: [],
    };
  }
  const relayScriptPath = resolveStdioMcpRelayPath();
  const isCompiledSingleBinary =
    import.meta.dir.startsWith('/$bunfs') || !fs.existsSync(relayScriptPath);
  return {
    name,
    command: process.execPath,
    args: isCompiledSingleBinary
      ? ['--acp-mcp-relay', opts.mcpUrl]
      : [relayScriptPath, opts.mcpUrl],
    env: [],
  };
}

/**
 * Zero-config, per-session token-isolated Streamable HTTP MCP server registry.
 * Serves `POST /api/mcp/acp/:token` and `GET /api/mcp/acp/:token` (plus `DELETE` / `OPTIONS`).
 *
 * Each ACP participant session receives an isolated high-entropy token bound solely
 * to that participant's permitted `TrpgMcpToolDefinition[]`:
 * - KP sees KP domain tools
 * - AI PL sees PL domain tools
 * - Puppet sees only its read-only stage domain tools
 */
export class TrpgAcpMcpRegistry {
  private readonly sessions = new Map<string, RegisteredMcpSession>();

  registerSession(opts: RegisterMcpSessionOptions): {
    token: string;
    path: string;
    mcpSessionId: string;
  } {
    const token = crypto.randomBytes(24).toString('hex');
    const mcpSessionId = crypto.randomUUID();
    const toolsMap = new Map<string, TrpgMcpToolDefinition>();
    const toolList: TrpgMcpToolDefinition[] = [];

    for (const tool of opts.tools) {
      if (!tool?.name) continue;
      toolsMap.set(tool.name, tool);
      toolList.push(tool);
    }

    const now = Date.now();
    this.sessions.set(token, {
      token,
      mcpSessionId,
      sessionKey: opts.sessionKey,
      participantKind: opts.participantKind,
      participantId: opts.participantId,
      participantName: opts.participantName,
      tools: toolsMap,
      toolList,
      createdAt: now,
      lastUsedAt: now,
    });

    return {
      token,
      path: `/api/mcp/acp/${token}`,
      mcpSessionId,
    };
  }

  updateSessionTools(token: string, tools: TrpgMcpToolDefinition[]): boolean {
    const session = this.sessions.get(token);
    if (!session) return false;

    const toolsMap = new Map<string, TrpgMcpToolDefinition>();
    const toolList: TrpgMcpToolDefinition[] = [];
    for (const tool of tools) {
      if (!tool?.name) continue;
      toolsMap.set(tool.name, tool);
      toolList.push(tool);
    }
    session.tools = toolsMap;
    session.toolList = toolList;
    session.lastUsedAt = Date.now();
    return true;
  }

  unregisterSession(token: string): boolean {
    return this.sessions.delete(token);
  }

  hasSession(token: string): boolean {
    return this.sessions.has(token);
  }

  getSession(token: string): RegisteredMcpSession | undefined {
    return this.sessions.get(token);
  }

  getToolNames(token: string): Set<string> {
    const session = this.sessions.get(token);
    if (!session) return new Set();
    return new Set(session.tools.keys());
  }

  buildEndpointUrl(mcpUrlBase: string, token: string): string {
    const trimmed = mcpUrlBase.replace(/\/+$/, '');
    if (trimmed.endsWith('/api/mcp/acp')) {
      return `${trimmed}/${token}`;
    }
    return `${trimmed}/api/mcp/acp/${token}`;
  }

  clear(): void {
    this.sessions.clear();
  }

  /**
   * Standard Fetch API handler suitable for mounting directly in Bun.serve / route dispatchers:
   * handles `/api/mcp/acp/:token` for POST, GET, DELETE, and OPTIONS.
   */
  async handleRequest(req: Request, tokenOverride?: string): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
    }

    const token = tokenOverride ?? this.extractTokenFromUrl(req.url);
    if (!token) {
      return jsonHttpResponse(
        makeRpcError(null, -32600, 'Missing ACP MCP session token.'),
        400,
      );
    }

    const session = this.sessions.get(token);
    if (!session) {
      return jsonHttpResponse(
        makeRpcError(null, -32001, 'Unknown or expired ACP MCP session token.'),
        404,
      );
    }

    session.lastUsedAt = Date.now();
    const sessionHeaders = { 'Mcp-Session-Id': session.mcpSessionId };

    if (req.method === 'GET') {
      const accept = (req.headers.get('accept') || '').toLowerCase();
      // Streamable HTTP spec: servers that do not expose an unsolicited SSE stream on GET return 405.
      if (accept.includes('text/event-stream')) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: 'Server-initiated SSE stream is not required for this endpoint; use POST JSON-RPC.',
          }),
          {
            status: 405,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              Allow: 'POST, DELETE, OPTIONS',
              ...MCP_CORS_HEADERS,
              ...sessionHeaders,
            },
          },
        );
      }
      return jsonHttpResponse(
        {
          ok: true,
          serverInfo: TRPG_MCP_SERVER_INFO,
          protocolVersion: DEFAULT_MCP_PROTOCOL_VERSION,
          participantKind: session.participantKind,
          participantId: session.participantId,
          toolCount: session.toolList.length,
        },
        200,
        sessionHeaders,
      );
    }

    if (req.method === 'DELETE') {
      // Allow client-initiated MCP session teardown without dropping token unexpectedly if reused,
      // simply acknowledge termination per MCP Streamable HTTP spec.
      return new Response(null, {
        status: 204,
        headers: {
          ...MCP_CORS_HEADERS,
          ...sessionHeaders,
        },
      });
    }

    if (req.method !== 'POST') {
      return jsonHttpResponse(
        makeRpcError(null, -32600, `Unsupported HTTP method: ${req.method}`),
        405,
        { Allow: 'GET, POST, DELETE, OPTIONS', ...sessionHeaders },
      );
    }

    let payload: unknown;
    try {
      payload = await req.json();
    } catch {
      return jsonHttpResponse(
        makeRpcError(null, -32700, 'Parse error: invalid JSON body.'),
        400,
        sessionHeaders,
      );
    }

    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return jsonHttpResponse(
          makeRpcError(null, -32600, 'Invalid Request: empty JSON-RPC batch.'),
          400,
          sessionHeaders,
        );
      }
      const responses: Record<string, unknown>[] = [];
      for (const item of payload) {
        const out = await this.handleSingleRpc(session, item as McpJsonRpcRequest);
        if (out !== null) {
          responses.push(out);
        }
      }
      if (responses.length === 0) {
        return new Response(null, {
          status: 202,
          headers: { ...MCP_CORS_HEADERS, ...sessionHeaders },
        });
      }
      return jsonHttpResponse(responses, 200, sessionHeaders);
    }

    if (!payload || typeof payload !== 'object') {
      return jsonHttpResponse(
        makeRpcError(null, -32600, 'Invalid Request: JSON-RPC message must be an object.'),
        400,
        sessionHeaders,
      );
    }

    const rpcResponse = await this.handleSingleRpc(session, payload as McpJsonRpcRequest);
    if (rpcResponse === null) {
      return new Response(null, {
        status: 202,
        headers: { ...MCP_CORS_HEADERS, ...sessionHeaders },
      });
    }

    return jsonHttpResponse(rpcResponse, 200, sessionHeaders);
  }

  private extractTokenFromUrl(rawUrl: string): string | null {
    try {
      const url = new URL(rawUrl, 'http://localhost');
      const match = /^\/api\/mcp\/acp\/([^/]+)\/?$/.exec(url.pathname);
      return match?.[1] ? decodeURIComponent(match[1]) : null;
    } catch {
      return null;
    }
  }

  private async handleSingleRpc(
    session: RegisteredMcpSession,
    msg: McpJsonRpcRequest,
  ): Promise<Record<string, unknown> | null> {
    if (!msg || typeof msg !== 'object') {
      return makeRpcError(null, -32600, 'Invalid Request');
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const id = hasId ? (msg.id as number | string) : null;
    const method = typeof msg.method === 'string' ? msg.method : '';

    if (!method) {
      return hasId ? makeRpcError(id, -32600, 'Invalid Request: missing method') : null;
    }

    // Standard MCP notifications return 202 Accepted with no JSON-RPC response body
    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return hasId ? makeRpcResponse(id, {}) : null;
    }

    if (method === 'initialize') {
      const requestedVersion =
        typeof msg.params?.protocolVersion === 'string' && msg.params.protocolVersion.trim()
          ? msg.params.protocolVersion.trim()
          : DEFAULT_MCP_PROTOCOL_VERSION;
      return makeRpcResponse(id, {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: TRPG_MCP_SERVER_INFO,
      });
    }

    if (method === 'ping') {
      return makeRpcResponse(id, {});
    }

    if (method === 'tools/list') {
      const tools = session.toolList.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
      }));
      return makeRpcResponse(id, { tools });
    }

    if (method === 'tools/call') {
      const params = msg.params ?? {};
      const toolName = typeof params.name === 'string' ? params.name.trim() : '';
      const rawArgs = params.arguments;
      const toolArgs: Record<string, unknown> =
        rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? (rawArgs as Record<string, unknown>)
          : {};

      if (!toolName) {
        return makeRpcError(id, -32602, 'Invalid params: missing tool name.');
      }

      const tool = session.tools.get(toolName);
      if (!tool) {
        return makeRpcError(
          id,
          -32602,
          `Tool "${toolName}" is not available for this participant session.`,
        );
      }

      try {
        const result = await tool.execute(toolArgs);
        const content = Array.isArray(result?.content)
          ? result.content
          : [{ type: 'text' as const, text: '' }];
        return makeRpcResponse(id, {
          content,
          ...(result?.isError ? { isError: true } : {}),
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return makeRpcResponse(id, {
          content: [{ type: 'text', text: `Tool "${toolName}" failed: ${errMsg}` }],
          isError: true,
        });
      }
    }

    return hasId ? makeRpcError(id, -32601, `Method not found: ${method}`) : null;
  }
}
