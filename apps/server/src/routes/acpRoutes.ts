import {
  detectInstalledAcpPresets,
  normalizeAcpArgs,
  probeAcpAgent,
} from '../acp';
import { jsonResponse } from '../http/responses';
import type { ServerContext } from '../services/context';

export async function handleAcpRoutes(
  req: Request,
  url: URL,
  ctx: ServerContext
): Promise<Response | null> {
  const { pathname } = url;

  // ---- Per-session isolated Streamable HTTP MCP bridge for ACP agents ----
  const mcpMatch = pathname.match(/^\/api\/mcp\/acp\/([^/]+)\/?$/);
  if (mcpMatch) {
    if (!ctx.acpHub) {
      return jsonResponse(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'ACP MCP registry is not initialized on this server.' },
        },
        503
      );
    }
    const token = decodeURIComponent(mcpMatch[1]);
    return ctx.acpHub.getMcpRegistry().handleRequest(req, token);
  }

  // ---- Local ACP CLI preset detection ----
  if (req.method === 'GET' && pathname === '/api/acp/presets') {
    return jsonResponse({
      ok: true,
      presets: detectInstalledAcpPresets(),
    });
  }

  // ---- Live ACP agent probe (initialize + session/new -> models/modes) ----
  if (req.method === 'POST' && pathname === '/api/acp/probe') {
    const body = (await req.json().catch(() => ({}))) as {
      command?: string;
      args?: string[] | string;
      env?: Record<string, string>;
      cwd?: string;
      authMethodId?: string;
      timeoutMs?: number;
    };

    const command = typeof body.command === 'string' ? body.command.trim() : '';
    const args = normalizeAcpArgs(body.args) ?? [];

    let defaultCwd = process.cwd();
    try {
      defaultCwd = ctx.projects.getStore().getProjectDir();
    } catch {
      // fallback to process.cwd()
    }

    const result = await probeAcpAgent(
      {
        command,
        args,
        ...(body.env && typeof body.env === 'object' && !Array.isArray(body.env)
          ? { env: body.env }
          : {}),
        ...(typeof body.authMethodId === 'string' && body.authMethodId.trim()
          ? { authMethodId: body.authMethodId.trim() }
          : {}),
        ...(typeof body.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
          ? { timeoutMs: Math.max(1_000, Math.min(60_000, Math.round(body.timeoutMs))) }
          : {}),
      },
      typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : defaultCwd
    );

    return jsonResponse(result, 200);
  }

  return null;
}
