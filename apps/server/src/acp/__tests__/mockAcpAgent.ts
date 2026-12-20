#!/usr/bin/env bun
/**
 * Real stdio JSON-RPC 2.0 NDJSON mock ACP v1 agent subprocess for unit & integration testing.
 *
 * Supported env flags:
 * - MOCK_ACP_STATE_FILE: optional JSON file persisting known sessionIds across restarts
 * - MOCK_ACP_HTTP_MCP: "false" to advertise mcpCapabilities.http = false (triggers stdio relay fallback)
 * - MOCK_ACP_LOAD_SESSION: "false" to disable loadSession capability (default "true")
 * - MOCK_ACP_REQUIRE_AUTH: "true" to require `authenticate` before `session/new`
 */
import fs from 'node:fs';

interface JsonRpcMsg {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface McpServerSpec {
  type?: string;
  name: string;
  url?: string;
  headers?: Array<{ name: string; value: string }>;
  command?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
}

interface SessionState {
  id: string;
  cwd: string;
  mcpServers: McpServerSpec[];
  model: string;
  mode: string;
  prompts: Array<{ text: string; imageCount: number }>;
}

const stateFile = process.env.MOCK_ACP_STATE_FILE || '';
const supportsHttpMcp = process.env.MOCK_ACP_HTTP_MCP !== 'false';
const supportsLoadSession = process.env.MOCK_ACP_LOAD_SESSION !== 'false';
const requireAuth = process.env.MOCK_ACP_REQUIRE_AUTH === 'true';

let authenticated = !requireAuth;
let clientCapabilitiesSeen: Record<string, unknown> = {};
let reverseReqId = 1000;
const pendingReverse = new Map<
  number,
  { resolve: (val: unknown) => void; reject: (err: Error) => void }
>();
const sessions = new Map<string, SessionState>();
const cancelledSessions = new Set<string>();

function loadPersistedIds(): Set<string> {
  if (!stateFile) return new Set();
  try {
    if (!fs.existsSync(stateFile)) return new Set();
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { sessionIds?: string[] };
    return new Set(Array.isArray(raw.sessionIds) ? raw.sessionIds : []);
  } catch {
    return new Set();
  }
}

function savePersistedId(id: string): void {
  if (!stateFile) return;
  const ids = loadPersistedIds();
  ids.add(id);
  try {
    fs.writeFileSync(stateFile, JSON.stringify({ sessionIds: Array.from(ids) }), 'utf8');
  } catch {
    // ignore
  }
}

function writeMsg(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendNotification(method: string, params: Record<string, unknown>): void {
  writeMsg({ jsonrpc: '2.0', method, params });
}

function sendReverseRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
  const id = reverseReqId++;
  return new Promise((resolve, reject) => {
    pendingReverse.set(id, { resolve, reject });
    writeMsg({ jsonrpc: '2.0', id, method, params });
  });
}

function makeConfigOptions(model: string, mode: string) {
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: [
        { value: 'mock-fast-1', name: 'Mock Fast 1', description: 'Fast test model' },
        { value: 'mock-pro-2', name: 'Mock Pro 2', description: 'Reasoning test model' },
      ],
    },
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: mode,
      options: [
        { value: 'default', name: 'Default', description: 'Standard mode' },
        { value: 'storyteller', name: 'Storyteller', description: 'Narrative mode' },
      ],
    },
  ];
}

async function callHttpMcp(
  url: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
): Promise<{ tools: string[]; callResult: unknown }> {
  const initRes = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mock-acp', version: '1.0' } },
    }),
  });
  const sessionId = initRes.headers.get('Mcp-Session-Id') || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
  };
  await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
  });

  const listRes = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  const listJson = (await listRes.json()) as { result?: { tools?: Array<{ name: string }> } };
  const tools = (listJson.result?.tools ?? []).map((t) => t.name);

  const callRes = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: toolName, arguments: toolArgs },
    }),
  });
  const callJson = (await callRes.json()) as { result?: unknown; error?: unknown };
  return { tools, callResult: callJson.result ?? callJson.error };
}

async function callStdioMcp(
  server: McpServerSpec,
  toolName: string,
  toolArgs: Record<string, unknown>,
): Promise<{ tools: string[]; callResult: unknown }> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  for (const pair of server.env ?? []) {
    env[pair.name] = pair.value;
  }

  const proc = Bun.spawn([server.command!, ...(server.args ?? [])], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    env,
  });

  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  const readJsonLine = async (): Promise<Record<string, unknown>> => {
    while (true) {
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) return JSON.parse(line) as Record<string, unknown>;
        continue;
      }
      const { done, value } = await reader.read();
      if (done) throw new Error('stdio MCP relay closed early');
      buf += decoder.decode(value, { stream: true });
    }
  };

  try {
    proc.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mock-acp', version: '1.0' } },
      })}\n`,
    );
    await readJsonLine();

    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);

    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
    const listResp = (await readJsonLine()) as { result?: { tools?: Array<{ name: string }> } };
    const tools = (listResp.result?.tools ?? []).map((t) => t.name);

    proc.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: toolName, arguments: toolArgs },
      })}\n`,
    );
    const callResp = (await readJsonLine()) as { result?: unknown; error?: unknown };
    return { tools, callResult: callResp.result ?? callResp.error };
  } finally {
    try {
      proc.stdin.end();
      proc.kill();
    } catch {
      // ignore
    }
    reader.releaseLock();
  }
}

async function handlePrompt(session: SessionState, promptBlocks: Array<Record<string, unknown>>) {
  cancelledSessions.delete(session.id);

  let fullPromptText = '';
  let imageCount = 0;
  for (const block of promptBlocks) {
    if (block.type === 'text' && typeof block.text === 'string') {
      fullPromptText += (fullPromptText ? '\n' : '') + block.text;
    } else if (block.type === 'image') {
      imageCount++;
    }
  }
  session.prompts.push({ text: fullPromptText, imageCount });

  // Extract directive line if prefixed by bootstrap context, channel hint, or director cue label
  const directiveLine =
    fullPromptText
      .split('\n')
      .map((l) => {
        const idx = l.indexOf('CMD:');
        return idx >= 0 ? l.slice(idx).trim() : '';
      })
      .reverse()
      .find(Boolean) || fullPromptText.trim();

  if (directiveLine.startsWith('CMD:MCP_CALL_JSON:')) {
    const spec = JSON.parse(directiveLine.slice('CMD:MCP_CALL_JSON:'.length)) as {
      tool: string;
      args?: Record<string, unknown>;
      textChunks?: string[];
      thoughtChunks?: string[];
      alsoTryFsRead?: string;
    };
    const server = session.mcpServers[0];
    if (!server) {
      throw new Error('No mcpServers provided to mock ACP agent');
    }

    for (const th of spec.thoughtChunks ?? []) {
      sendNotification('session/update', {
        sessionId: session.id,
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: th } },
      });
    }

    let fsReadBlocked = false;
    if (spec.alsoTryFsRead) {
      try {
        await sendReverseRequest('fs/read_text_file', {
          sessionId: session.id,
          path: spec.alsoTryFsRead,
        });
      } catch {
        fsReadBlocked = true;
      }
    }

    sendNotification('session/update', {
      sessionId: session.id,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: `mcp-json-${Date.now()}`,
        title: `tttrpge__${spec.tool}`,
        kind: 'other',
        status: 'in_progress',
        rawInput: spec.args ?? {},
      },
    });

    const mcpOut =
      server.type === 'http' && server.url
        ? await callHttpMcp(server.url, spec.tool, spec.args ?? {})
        : await callStdioMcp(server, spec.tool, spec.args ?? {});

    sendNotification('session/update', {
      sessionId: session.id,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: `mcp-json-${Date.now()}`,
        status: 'completed',
        content: [{ type: 'text', text: JSON.stringify(mcpOut.callResult) }],
      },
    });

    const chunks =
      spec.textChunks && spec.textChunks.length > 0
        ? spec.textChunks
        : [];
    for (const chunk of chunks) {
      const rendered = chunk.replace('__FS_BLOCKED__', String(fsReadBlocked));
      sendNotification('session/update', {
        sessionId: session.id,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: rendered } },
      });
      await Bun.sleep(45);
    }
    return { stopReason: 'end_turn' };
  }

  if (directiveLine.startsWith('CMD:STREAM')) {
    sendNotification('session/update', {
      sessionId: session.id,
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思考阶段1...' } },
    });
    sendNotification('session/update', {
      sessionId: session.id,
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '思考阶段2' } },
    });
    // Also send a plan & unknown update to confirm graceful ignore
    sendNotification('session/update', {
      sessionId: session.id,
      update: { sessionUpdate: 'plan', entries: [{ content: 'step 1', status: 'completed' }] },
    });
    sendNotification('session/update', {
      sessionId: session.id,
      update: { sessionUpdate: 'future_custom_event', payload: { ok: true } },
    });
    const hasBootstrap = fullPromptText.includes('TTTRPGE ACP ROLE BOOTSTRAP CONTEXT');
    const chunks = [
      '你好，',
      `model=${session.model},mode=${session.mode},`,
      `bootstrap=${hasBootstrap},images=${imageCount},`,
      `caps=${JSON.stringify(clientCapabilitiesSeen)}`,
    ];
    for (const c of chunks) {
      sendNotification('session/update', {
        sessionId: session.id,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: c } },
      });
    }
    return { stopReason: 'end_turn' };
  }

  if (directiveLine.startsWith('CMD:MCP_CALL:')) {
    const toolName = directiveLine.slice('CMD:MCP_CALL:'.length).trim();
    const server = session.mcpServers[0];
    if (!server) {
      throw new Error('No mcpServers provided to mock ACP agent');
    }
    // Validate strict ACP schema for env/headers arrays
    if (server.type === 'http' && !Array.isArray(server.headers)) {
      throw new Error('ACP schema violation: http mcpServer.headers must be an array');
    }
    if (!server.type && !Array.isArray(server.env)) {
      throw new Error('ACP schema violation: stdio mcpServer.env must be an array');
    }

    sendNotification('session/update', {
      sessionId: session.id,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'mcp-1',
        title: `tttrpge__${toolName}`,
        kind: 'other',
        status: 'in_progress',
        rawInput: { expr: '1d100' },
      },
    });

    const permRes = await sendReverseRequest('session/request_permission', {
      sessionId: session.id,
      toolCall: {
        toolCallId: 'mcp-1',
        title: `tttrpge__${toolName}`,
        kind: 'other',
        rawInput: { expr: '1d100' },
      },
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' },
      ],
    });

    const mcpOut =
      server.type === 'http' && server.url
        ? await callHttpMcp(server.url, toolName, { expr: '1d100' })
        : await callStdioMcp(server, toolName, { expr: '1d100' });

    sendNotification('session/update', {
      sessionId: session.id,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'mcp-1',
        status: 'completed',
        content: [{ type: 'text', text: JSON.stringify(mcpOut.callResult) }],
      },
    });

    sendNotification('session/update', {
      sessionId: session.id,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: JSON.stringify({
            transport: server.type === 'http' ? 'http' : 'stdio',
            permRes,
            tools: mcpOut.tools,
            callResult: mcpOut.callResult,
          }),
        },
      },
    });
    return { stopReason: 'end_turn' };
  }

  if (directiveLine.startsWith('CMD:FS_READ:')) {
    const payload = JSON.parse(directiveLine.slice('CMD:FS_READ:'.length)) as {
      path: string;
      line?: number;
      limit?: number;
    };
    try {
      const res = await sendReverseRequest('fs/read_text_file', {
        sessionId: session.id,
        ...payload,
      });
      sendNotification('session/update', {
        sessionId: session.id,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify({ ok: true, res }) },
        },
      });
    } catch (err) {
      sendNotification('session/update', {
        sessionId: session.id,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          },
        },
      });
    }
    return { stopReason: 'end_turn' };
  }

  if (directiveLine.startsWith('CMD:FS_WRITE:')) {
    const payload = JSON.parse(directiveLine.slice('CMD:FS_WRITE:'.length)) as {
      path: string;
      content: string;
    };
    try {
      const res = await sendReverseRequest('fs/write_text_file', {
        sessionId: session.id,
        ...payload,
      });
      sendNotification('session/update', {
        sessionId: session.id,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify({ ok: true, res }) },
        },
      });
    } catch (err) {
      sendNotification('session/update', {
        sessionId: session.id,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          },
        },
      });
    }
    return { stopReason: 'end_turn' };
  }

  if (directiveLine.startsWith('CMD:PERM:')) {
    const toolCall = JSON.parse(directiveLine.slice('CMD:PERM:'.length)) as Record<string, unknown>;
    const permRes = await sendReverseRequest('session/request_permission', {
      sessionId: session.id,
      toolCall,
      options: [
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' },
      ],
    });
    sendNotification('session/update', {
      sessionId: session.id,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: JSON.stringify(permRes) },
      },
    });
    return { stopReason: 'end_turn' };
  }

  if (directiveLine.startsWith('CMD:TERMINAL:')) {
    const payload = JSON.parse(directiveLine.slice('CMD:TERMINAL:'.length)) as {
      command: string;
      args?: string[];
    };
    try {
      const created = (await sendReverseRequest('terminal/create', {
        sessionId: session.id,
        command: payload.command,
        args: payload.args ?? [],
      })) as { terminalId: string };
      const exitStatus = await sendReverseRequest('terminal/wait_for_exit', {
        sessionId: session.id,
        terminalId: created.terminalId,
      });
      const output = await sendReverseRequest('terminal/output', {
        sessionId: session.id,
        terminalId: created.terminalId,
      });
      await sendReverseRequest('terminal/release', {
        sessionId: session.id,
        terminalId: created.terminalId,
      });
      sendNotification('session/update', {
        sessionId: session.id,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify({ ok: true, exitStatus, output }) },
        },
      });
    } catch (err) {
      sendNotification('session/update', {
        sessionId: session.id,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
          },
        },
      });
    }
    return { stopReason: 'end_turn' };
  }

  if (directiveLine.startsWith('CMD:SLOW_CANCEL')) {
    sendNotification('session/update', {
      sessionId: session.id,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial...' } },
    });
    for (let i = 0; i < 40; i++) {
      if (cancelledSessions.has(session.id)) {
        return { stopReason: 'cancelled' };
      }
      await Bun.sleep(25);
    }
    return { stopReason: 'end_turn' };
  }

  sendNotification('session/update', {
    sessionId: session.id,
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ECHO:${directiveLine}` } },
  });
  return { stopReason: 'end_turn' };
}

async function handleRequest(msg: JsonRpcMsg): Promise<void> {
  const id = msg.id!;
  const method = msg.method!;
  const params = msg.params ?? {};

  try {
    if (method === 'initialize') {
      clientCapabilitiesSeen = (params.clientCapabilities ?? {}) as Record<string, unknown>;
      writeMsg({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentInfo: {
            name: 'mock-acp-agent',
            title: 'Mock ACP Agent',
            version: '0.1.0-test',
          },
          agentCapabilities: {
            loadSession: supportsLoadSession,
            mcpCapabilities: {
              http: supportsHttpMcp,
              sse: false,
            },
            promptCapabilities: {
              embeddedContext: true,
              image: true,
            },
            sessionCapabilities: {
              close: {},
            },
          },
          authMethods: [
            {
              id: 'mock_token_auth',
              name: 'Mock Token Auth',
              description: 'Test auth method',
            },
          ],
        },
      });
      return;
    }

    if (method === 'authenticate') {
      if (params.methodId === 'mock_token_auth') {
        authenticated = true;
        writeMsg({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      writeMsg({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown authMethodId: ${String(params.methodId)}` },
      });
      return;
    }

    if (method === 'session/new') {
      if (!authenticated) {
        writeMsg({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'Authentication required before session/new' },
        });
        return;
      }
      const sessionId = `mock-sess-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const state: SessionState = {
        id: sessionId,
        cwd: String(params.cwd ?? process.cwd()),
        mcpServers: Array.isArray(params.mcpServers) ? (params.mcpServers as McpServerSpec[]) : [],
        model: 'mock-fast-1',
        mode: 'default',
        prompts: [],
      };
      sessions.set(sessionId, state);
      savePersistedId(sessionId);

      writeMsg({
        jsonrpc: '2.0',
        id,
        result: {
          sessionId,
          configOptions: makeConfigOptions(state.model, state.mode),
          models: {
            currentModelId: state.model,
            availableModels: [
              { modelId: 'mock-fast-1', name: 'Mock Fast 1' },
              { modelId: 'mock-pro-2', name: 'Mock Pro 2' },
            ],
          },
          modes: {
            currentModeId: state.mode,
            availableModes: [
              { id: 'default', name: 'Default' },
              { id: 'storyteller', name: 'Storyteller' },
            ],
          },
        },
      });
      return;
    }

    if (method === 'session/load') {
      const targetId = String(params.sessionId ?? '');
      const known = sessions.has(targetId) || loadPersistedIds().has(targetId);
      if (!known) {
        writeMsg({
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `Session not found: ${targetId}` },
        });
        return;
      }

      const state: SessionState = sessions.get(targetId) ?? {
        id: targetId,
        cwd: String(params.cwd ?? process.cwd()),
        mcpServers: Array.isArray(params.mcpServers) ? (params.mcpServers as McpServerSpec[]) : [],
        model: 'mock-fast-1',
        mode: 'default',
        prompts: [],
      };
      state.mcpServers = Array.isArray(params.mcpServers)
        ? (params.mcpServers as McpServerSpec[])
        : state.mcpServers;
      sessions.set(targetId, state);

      // Per official ACP spec, replay historical updates BEFORE resolving `session/load`!
      sendNotification('session/update', {
        sessionId: targetId,
        update: {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'OLD_USER_HISTORY' },
        },
      });
      sendNotification('session/update', {
        sessionId: targetId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'OLD_THOUGHT_SHOULD_NOT_LEAK' },
        },
      });
      sendNotification('session/update', {
        sessionId: targetId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'OLD_HISTORY_SHOULD_NOT_LEAK' },
        },
      });

      writeMsg({
        jsonrpc: '2.0',
        id,
        result: {
          configOptions: makeConfigOptions(state.model, state.mode),
        },
      });
      return;
    }

    if (method === 'session/set_config_option') {
      const session = sessions.get(String(params.sessionId ?? ''));
      if (!session) {
        writeMsg({ jsonrpc: '2.0', id, error: { code: -32002, message: 'Unknown session' } });
        return;
      }
      if (params.configId === 'model' && typeof params.value === 'string') {
        session.model = params.value;
      }
      if (params.configId === 'mode' && typeof params.value === 'string') {
        session.mode = params.value;
      }
      writeMsg({
        jsonrpc: '2.0',
        id,
        result: {
          configOptions: makeConfigOptions(session.model, session.mode),
        },
      });
      return;
    }

    if (method === 'session/prompt') {
      const session = sessions.get(String(params.sessionId ?? ''));
      if (!session) {
        writeMsg({ jsonrpc: '2.0', id, error: { code: -32002, message: 'Unknown session' } });
        return;
      }
      const blocks = Array.isArray(params.prompt) ? (params.prompt as Array<Record<string, unknown>>) : [];
      const result = await handlePrompt(session, blocks);
      writeMsg({ jsonrpc: '2.0', id, result });
      return;
    }

    if (method === 'session/close') {
      sessions.delete(String(params.sessionId ?? ''));
      writeMsg({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    writeMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    writeMsg({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
    });
  }
}

async function main(): Promise<void> {
  const reader = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let buf = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      while (true) {
        const nl = buf.indexOf('\n');
        if (nl === -1) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;

        let msg: JsonRpcMsg;
        try {
          msg = JSON.parse(line) as JsonRpcMsg;
        } catch {
          continue;
        }

        const hasId = msg.id !== undefined && msg.id !== null;
        const hasMethod = typeof msg.method === 'string' && msg.method.length > 0;

        // Response to our reverse request
        if (hasId && !hasMethod) {
          const pending = pendingReverse.get(Number(msg.id));
          if (pending) {
            pendingReverse.delete(Number(msg.id));
            if (msg.error) {
              pending.reject(new Error(msg.error.message || `RPC error ${msg.error.code}`));
            } else {
              pending.resolve(msg.result);
            }
          }
          continue;
        }

        // Notification from client (e.g. session/cancel)
        if (!hasId && hasMethod) {
          if (msg.method === 'session/cancel' && typeof msg.params?.sessionId === 'string') {
            cancelledSessions.add(msg.params.sessionId);
          }
          continue;
        }

        // Request from client (run asynchronously so reverse responses & session/cancel can arrive concurrently)
        if (hasId && hasMethod) {
          void handleRequest(msg);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

void main();
