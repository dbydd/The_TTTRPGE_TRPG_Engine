import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CampaignSnapshot, PiAgentProfile, ToolTraceStep } from '../../types';
import {
  AcpSessionHub,
  TrpgAcpMcpRegistry,
  detectInstalledAcpPresets,
  probeAcpAgent,
  type AcpCommandConfig,
  type AcpParticipantContext,
  type TrpgMcpToolDefinition,
} from '../index';

const MOCK_AGENT_PATH = path.resolve(import.meta.dir, 'mockAcpAgent.ts');

function createMockCampaign(projectDir: string): CampaignSnapshot {
  const kpProfile: PiAgentProfile = {
    id: 'kp-main',
    name: '守秘人 KP',
    kind: 'kp',
    avatarUrl: '',
    bio: 'KP',
    titleBadge: 'KP',
    accentColor: '#f59e0b',
    diceColor: '#f59e0b',
    boundPuppetId: '',
    boundPuppetName: '',
    archetype: 'kp',
    model: 'mock-fast-1',
    llmConfig: {
      mode: 'demo',
      baseUrl: '',
      apiKey: '',
      model: 'mock-fast-1',
      temperature: 0.7,
    },
    allowSelfEdit: true,
    selfEditLogs: [],
    status: 'idle',
    sessionCheckpoint: '',
    plugins: [],
    workspaceFiles: [],
  };

  const pl1Profile: PiAgentProfile = {
    ...kpProfile,
    id: 'pl-ai-1',
    name: '调查员林溪',
    kind: 'ai_pl',
    titleBadge: 'PL',
    boundPuppetId: 'pc-lin',
    boundPuppetName: '林溪',
    allowSelfEdit: false,
  };

  const pl2Profile: PiAgentProfile = {
    ...kpProfile,
    id: 'pl-ai-2',
    name: '调查员陆沉',
    kind: 'ai_pl',
    titleBadge: 'PL',
    boundPuppetId: 'pc-lu',
    boundPuppetName: '陆沉',
    allowSelfEdit: false,
  };

  return {
    id: 'test-camp-acp',
    title: 'ACP 测试战役',
    subtitle: 'Protocol & Sandbox Test',
    currentLocation: '旧档案馆',
    currentTime: '22:30',
    clockProgress: 2,
    phase: 'ooc_discuss',
    channels: [],
    puppets: [],
    agents: [kpProfile, pl1Profile, pl2Profile],
    lore: [
      {
        id: 'public-city',
        title: '雾港概览',
        layer: 'L1_public',
        keys: ['雾港'],
        unlocked: true,
        insertionDepth: 2,
        content: '雾港终年多雾。',
      },
      {
        id: 'kp-secret-cult',
        title: '密教真相',
        layer: 'L4_kp_secret',
        keys: ['密教'],
        unlocked: false,
        insertionDepth: 2,
        content: 'KP 绝密真相。',
      },
    ],
    stageEntries: [],
    tableMessages: [],
    rules: [],
    zones: [],
    quests: [],
    assets: [],
    widgets: [],
    activeWidgetId: '',
    bridgeLogs: [],
    modelConfig: {
      puppetLiveEnabled: false,
      puppetBaseUrl: '',
      puppetApiKey: '',
      puppetModel: '',
      agentMode: 'demo',
      agentBaseUrl: '',
      agentApiKey: '',
      agentModel: '',
    },
  };
}

function setupTempProject(): { projectDir: string; camp: CampaignSnapshot } {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-acp-test-'));
  fs.mkdirSync(path.join(projectDir, '.context'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'players', 'kp-main', 'workspace'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'players', 'pl-ai-1', 'workspace'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'players', 'pl-ai-2', 'workspace'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'puppets', 'pc-lin'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'lore'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'worldbox'), { recursive: true });

  fs.writeFileSync(path.join(projectDir, '.context', 'SYSTEM.md'), 'SYS_GLOBAL_RULES', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.context', 'RULES.md'), 'CAMPAIGN_RULES', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.context', 'KP_SYSTEM.md'), 'TOP_SECRET_KP_TRUTH', 'utf8');
  fs.writeFileSync(path.join(projectDir, '.context', 'STAGE_SYSTEM.md'), 'STAGE_IMMERSION_ONLY', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'players', 'kp-main', 'AGENTS.md'), 'KP_AGENT_NOTES', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'players', 'pl-ai-1', 'AGENTS.md'), 'PL1_AGENT_NOTES', 'utf8');
  fs.writeFileSync(
    path.join(projectDir, 'players', 'pl-ai-1', 'workspace', 'notes.md'),
    'line1\nline2\nline3\nline4',
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectDir, 'players', 'pl-ai-2', 'workspace', 'secret.md'),
    'PL2_PRIVATE_NOTES',
    'utf8',
  );
  fs.writeFileSync(path.join(projectDir, 'puppets', 'npc.json'), '{"apiKey":"sk-secret"}', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'puppets', 'pc-lin', 'PUPPET.md'), 'PUPPET_LIN_CARD', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'project.json'), '{"apiKey":"sk-project-secret"}', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'worldbox', 'state.json'), '{"kpOnly":true}', 'utf8');

  const camp = createMockCampaign(projectDir);
  return { projectDir, camp };
}

describe('ACP v1 Client Runtime & Isolated TRPG MCP Bridge', () => {
  let projectDir: string;
  let camp: CampaignSnapshot;
  let hub: AcpSessionHub;
  let mcpRegistry: TrpgAcpMcpRegistry;
  let mcpServer: ReturnType<typeof Bun.serve>;
  let mcpUrlBase: string;
  let stateFile: string;

  beforeAll(() => {
    const setup = setupTempProject();
    projectDir = setup.projectDir;
    camp = setup.camp;
    stateFile = path.join(projectDir, '.mock-acp-state.json');

    mcpRegistry = new TrpgAcpMcpRegistry();
    hub = new AcpSessionHub(mcpRegistry);

    mcpServer = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (req) => mcpRegistry.handleRequest(req),
    });
    mcpUrlBase = `http://127.0.0.1:${mcpServer.port}`;
  });

  afterAll(async () => {
    await hub.disposeAll();
    mcpServer.stop(true);
    fs.rmSync(projectDir, { recursive: true, force: true });
  });

  const makeMockConfig = (extraEnv?: Record<string, string>, overrides?: Partial<AcpCommandConfig>): AcpCommandConfig => ({
    command: process.execPath,
    args: [MOCK_AGENT_PATH],
    env: {
      MOCK_ACP_STATE_FILE: stateFile,
      ...(extraEnv ?? {}),
    },
    timeoutMs: 10_000,
    ...(overrides ?? {}),
  });

  const makeCtx = (
    participantKind: 'kp' | 'ai_pl' | 'puppet',
    participantId: string,
    participantName: string,
    bashEnabled = false,
  ): AcpParticipantContext => ({
    projectId: camp.id,
    projectDir,
    participantKind,
    participantId,
    participantName,
    agentProfile: camp.agents.find((a) => a.id === participantId),
    campaignLoader: () => camp,
    bashEnabled,
  });

  describe('1. probeAcpAgent & detectInstalledAcpPresets', () => {
    it('discovers agentInfo, models, modes, and authMethods from mock ACP agent', async () => {
      const result = await probeAcpAgent(makeMockConfig(), projectDir);
      expect(result.ok).toBe(true);
      expect(result.agentInfo?.name).toBe('mock-acp-agent');
      expect(result.currentModel).toBe('mock-fast-1');
      expect(result.models.map((m) => m.value)).toEqual(['mock-fast-1', 'mock-pro-2']);
      expect(result.currentMode).toBe('default');
      expect(result.modes.map((m) => m.value)).toEqual(['default', 'storyteller']);
      expect(result.authMethods?.[0]?.id).toBe('mock_token_auth');
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it('authenticates automatically when session/new signals auth required', async () => {
      const result = await probeAcpAgent(
        makeMockConfig({ MOCK_ACP_REQUIRE_AUTH: 'true' }),
        projectDir,
      );
      expect(result.ok).toBe(true);
      expect(result.agentInfo?.name).toBe('mock-acp-agent');
    });

    it('returns clean diagnostic error for missing executable (ENOENT)', async () => {
      const result = await probeAcpAgent(
        { command: '__nonexistent_acp_binary_tttrpge__', args: ['--mode=acp'], timeoutMs: 3_000 },
        projectDir,
      );
      expect(result.ok).toBe(false);
      expect(result.models).toEqual([]);
      expect(result.modes).toEqual([]);
      expect(result.error).toBeTruthy();
    });

    it('detects preset list with omp as first preset', () => {
      const presets = detectInstalledAcpPresets();
      expect(presets.length).toBeGreaterThanOrEqual(4);
      expect(presets[0]?.id).toBe('omp');
      expect(presets[0]?.command).toBe('omp');
      expect(presets[0]?.args).toEqual(['--mode=acp']);
      for (const p of presets) {
        expect(typeof p.available).toBe('boolean');
      }
    });

    if (fs.existsSync('/opt/homebrew/bin/omp')) {
      it('live smoke test: probes real /opt/homebrew/bin/omp --mode=acp --no-session', async () => {
        const res = await probeAcpAgent(
          {
            command: '/opt/homebrew/bin/omp',
            args: ['--mode=acp', '--no-session'],
            timeoutMs: 15_000,
          },
          projectDir,
        );
        expect(res.ok).toBe(true);
        expect(res.agentInfo?.name).toBeTruthy();
        expect(Array.isArray(res.models)).toBe(true);
        expect(Array.isArray(res.modes)).toBe(true);
      }, 20_000);
    }
  });

  describe('2. TrpgAcpMcpRegistry role isolation & Streamable HTTP MCP', () => {
    it('isolates tools across KP, AI PL, and Puppet tokens and executes tools/call', async () => {
      const kpTools: TrpgMcpToolDefinition[] = [
        {
          name: 'kp_reveal_lore',
          description: 'Unlock lore entry',
          inputSchema: { type: 'object', properties: { loreId: { type: 'string' } } },
          execute: async (args) => ({
            content: [{ type: 'text', text: `unlocked:${String(args.loreId)}` }],
          }),
        },
      ];
      const plTools: TrpgMcpToolDefinition[] = [
        {
          name: 'roll_dice',
          description: 'Roll dice expression',
          inputSchema: { type: 'object', properties: { expr: { type: 'string' } } },
          execute: async (args) => ({
            content: [{ type: 'text', text: `rolled:${String(args.expr)}=42` }],
          }),
        },
      ];
      const puppetTools: TrpgMcpToolDefinition[] = [
        {
          name: 'stage_get_scene',
          description: 'Read current scene',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ content: [{ type: 'text', text: '旧档案馆 · 22:30' }] }),
        },
        {
          name: 'stage_list_present',
          description: 'Read present puppets',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ content: [{ type: 'text', text: '林溪, 陆沉' }] }),
        },
        {
          name: 'stage_get_self_state',
          description: 'Read own HP/inventory',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ content: [{ type: 'text', text: 'HP: 10/10' }] }),
        },
      ];

      const kpReg = mcpRegistry.registerSession({ tools: kpTools, participantKind: 'kp', participantId: 'kp-main' });
      const plReg = mcpRegistry.registerSession({ tools: plTools, participantKind: 'ai_pl', participantId: 'pl-ai-1' });
      const pupReg = mcpRegistry.registerSession({ tools: puppetTools, participantKind: 'puppet', participantId: 'pc-lin' });

      try {
        const rpc = async (token: string, body: unknown) => {
          const res = await fetch(`${mcpUrlBase}/api/mcp/acp/${token}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(body),
          });
          return { status: res.status, headers: res.headers, json: res.status === 202 ? null : await res.json() };
        };

        // Initialize + initialized notification + ping
        const init = await rpc(kpReg.token, {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26' },
        });
        expect(init.status).toBe(200);
        expect(init.headers.get('Mcp-Session-Id')).toBeTruthy();
        expect(init.json.result.serverInfo.name).toBe('tttrpge-domain-mcp');

        const notif = await rpc(kpReg.token, {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
          params: {},
        });
        expect(notif.status).toBe(202);

        const ping = await rpc(kpReg.token, { jsonrpc: '2.0', id: 2, method: 'ping', params: {} });
        expect(ping.json.result).toEqual({});

        // GET with SSE accept returns 405 per Streamable HTTP spec; plain GET returns metadata JSON
        const sseGet = await fetch(`${mcpUrlBase}/api/mcp/acp/${kpReg.token}`, {
          method: 'GET',
          headers: { Accept: 'text/event-stream' },
        });
        expect(sseGet.status).toBe(405);

        // Strict tool isolation across roles
        const kpList = await rpc(kpReg.token, { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
        const plList = await rpc(plReg.token, { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} });
        const pupList = await rpc(pupReg.token, { jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} });

        expect(kpList.json.result.tools.map((t: { name: string }) => t.name)).toEqual(['kp_reveal_lore']);
        expect(plList.json.result.tools.map((t: { name: string }) => t.name)).toEqual(['roll_dice']);
        expect(pupList.json.result.tools.map((t: { name: string }) => t.name)).toEqual([
          'stage_get_scene',
          'stage_list_present',
          'stage_get_self_state',
        ]);

        // Cross-role call blocked
        const forbiddenCall = await rpc(plReg.token, {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'kp_reveal_lore', arguments: { loreId: 'kp-secret-cult' } },
        });
        expect(forbiddenCall.json.error.code).toBe(-32602);

        // Authorized call succeeds
        const okCall = await rpc(plReg.token, {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'roll_dice', arguments: { expr: '1d100' } },
        });
        expect(okCall.json.result.content[0].text).toBe('rolled:1d100=42');

        // Unknown token returns 404
        const badToken = await rpc('invalid-token-xyz', { jsonrpc: '2.0', id: 8, method: 'ping', params: {} });
        expect(badToken.status).toBe(404);
      } finally {
        mcpRegistry.unregisterSession(kpReg.token);
        mcpRegistry.unregisterSession(plReg.token);
        mcpRegistry.unregisterSession(pupReg.token);
      }
    });
  });

  describe('3. AcpSessionHub streaming, MCP loop (HTTP & stdio relay), persistence, load replay isolation & cancel', () => {
    it('streams text/thoughts, switches model/mode, passes images, and bootstraps context once', async () => {
      const textChunks: string[] = [];
      const thoughtChunks: string[] = [];

      const ctx = makeCtx('ai_pl', 'pl-ai-1', '调查员林溪');
      const config = makeMockConfig(undefined, { model: 'mock-pro-2', modeId: 'storyteller' });

      const first = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: 'CMD:STREAM',
        images: [{ mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }],
        onTextDelta: (delta) => textChunks.push(delta),
        onThoughtDelta: (delta) => thoughtChunks.push(delta),
      });

      expect(first.stopReason).toBe('end_turn');
      expect(thoughtChunks).toEqual(['思考阶段1...', '思考阶段2']);
      expect(first.thoughts).toBe('思考阶段1...思考阶段2');
      expect(textChunks.length).toBeGreaterThan(1);
      expect(first.text).toContain('model=mock-pro-2,mode=storyteller');
      expect(first.text).toContain('bootstrap=true');
      expect(first.text).toContain('images=1');
      expect(first.text).toContain('"readTextFile":true');

      // Second turn on same session does NOT re-inject bootstrap context
      const second = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: 'CMD:STREAM',
      });
      expect(second.sessionId).toBe(first.sessionId);
      expect(second.text).toContain('bootstrap=false');
    });

    it('completes end-to-end MCP tool loop via Streamable HTTP and via automatic stdio relay fallback', async () => {
      const rollTool: TrpgMcpToolDefinition = {
        name: 'roll_dice',
        description: 'Roll dice',
        inputSchema: { type: 'object', properties: { expr: { type: 'string' } } },
        execute: async (args) => ({
          content: [{ type: 'text', text: `DICE_OK:${String(args.expr)}` }],
        }),
      };

      const traces: ToolTraceStep[] = [];
      const ctx = makeCtx('ai_pl', 'pl-ai-1', '调查员林溪');

      // Path A: Direct Streamable HTTP MCP (mcpCapabilities.http = true)
      const httpRes = await hub.runParticipantPrompt({
        ctx,
        config: makeMockConfig({ MOCK_ACP_HTTP_MCP: 'true' }),
        mcpUrlBase,
        tools: [rollTool],
        promptText: 'CMD:MCP_CALL:roll_dice',
        onToolTrace: (step) => traces.push(step),
      });
      const httpParsed = JSON.parse(httpRes.text);
      expect(httpParsed.transport).toBe('http');
      expect(httpParsed.permRes.outcome).toEqual({ outcome: 'selected', optionId: 'allow_once' });
      expect(httpParsed.tools).toEqual(['roll_dice']);
      expect(httpParsed.callResult.content[0].text).toBe('DICE_OK:1d100');
      expect(traces.length).toBeGreaterThanOrEqual(1);
      expect(httpRes.toolTrace[0]?.tool).toBe('tttrpge__roll_dice');

      // Path B: Automatic stdio-to-HTTP relay fallback (mcpCapabilities.http = false)
      const stdioRes = await hub.runParticipantPrompt({
        ctx,
        config: makeMockConfig({ MOCK_ACP_HTTP_MCP: 'false' }),
        mcpUrlBase,
        tools: [rollTool],
        promptText: 'CMD:MCP_CALL:roll_dice',
      });
      const stdioParsed = JSON.parse(stdioRes.text);
      expect(stdioParsed.transport).toBe('stdio');
      expect(stdioParsed.tools).toEqual(['roll_dice']);
      expect(stdioParsed.callResult.content[0].text).toBe('DICE_OK:1d100');
    });

    it('persists sessionId, resumes via session/load, and ignores session/load historical replay chunks', async () => {
      const ctx = makeCtx('kp', 'kp-main', '守秘人 KP');
      const config = makeMockConfig();

      const turn1 = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: 'CMD:STREAM',
      });
      const persistedPath = path.join(projectDir, 'players', 'kp-main', '.acp-session.json');
      expect(fs.existsSync(persistedPath)).toBe(true);
      const persisted = JSON.parse(fs.readFileSync(persistedPath, 'utf8'));
      expect(persisted.sessionId).toBe(turn1.sessionId);

      // Simulate server restart (keep persisted session file)
      await hub.disposeParticipant(camp.id, 'kp', 'kp-main', { clearPersistedSession: false });

      const streamedDuringTurn2: string[] = [];
      const thoughtsDuringTurn2: string[] = [];

      const turn2 = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: 'CMD:STREAM',
        onTextDelta: (d) => streamedDuringTurn2.push(d),
        onThoughtDelta: (d) => thoughtsDuringTurn2.push(d),
      });

      // Resumed exact same sessionId via session/load
      expect(turn2.sessionId).toBe(turn1.sessionId);
      // Historical replay sent during session/load MUST NOT leak into turn 2
      expect(turn2.text).not.toContain('OLD_HISTORY_SHOULD_NOT_LEAK');
      expect(turn2.thoughts).not.toContain('OLD_THOUGHT_SHOULD_NOT_LEAK');
      expect(streamedDuringTurn2.join('')).not.toContain('OLD_HISTORY_SHOULD_NOT_LEAK');
      expect(thoughtsDuringTurn2.join('')).not.toContain('OLD_THOUGHT_SHOULD_NOT_LEAK');
      // Because session/load succeeded, bootstrap context is NOT re-injected
      expect(turn2.text).toContain('bootstrap=false');

      // Corrupt persisted sessionId to unknown ID -> must seamlessly fall back to session/new
      await hub.disposeParticipant(camp.id, 'kp', 'kp-main', { clearPersistedSession: false });
      fs.writeFileSync(
        persistedPath,
        JSON.stringify({
          sessionId: 'non-existent-session-id-999',
          command: config.command,
          args: config.args,
          cwd: projectDir,
          updatedAt: new Date().toISOString(),
        }),
        'utf8',
      );

      const turn3 = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: 'CMD:STREAM',
      });
      expect(turn3.sessionId).not.toBe('non-existent-session-id-999');
      expect(turn3.text).toContain('bootstrap=true');
    });

    it('cancels an in-flight prompt via AbortSignal (session/cancel)', async () => {
      const ctx = makeCtx('kp', 'kp-main', '守秘人 KP');
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 80);

      const res = await hub.runParticipantPrompt({
        ctx,
        config: makeMockConfig(),
        mcpUrlBase,
        tools: [],
        promptText: 'CMD:SLOW_CANCEL',
        abortSignal: controller.signal,
      });

      expect(res.stopReason).toBe('cancelled');
      expect(res.text).toBe('partial...');
    });
  });

  describe('4. fsPolicy Hard Firewall Enforcement (AI PL, Puppet, and Bash/Terminal)', () => {
    it('blocks AI PL from reading KP_SYSTEM.md, puppets/*.json, project.json, worldbox, and other players; allows own workspace read/write', async () => {
      const ctx = makeCtx('ai_pl', 'pl-ai-1', '调查员林溪', false);
      const config = makeMockConfig();

      const runRead = async (targetPath: string, extra?: { line?: number; limit?: number }) => {
        const res = await hub.runParticipantPrompt({
          ctx,
          config,
          mcpUrlBase,
          tools: [],
          promptText: `CMD:FS_READ:${JSON.stringify({ path: targetPath, ...(extra ?? {}) })}`,
        });
        return JSON.parse(res.text) as { ok: boolean; res?: { content: string }; error?: string };
      };

      // Forbidden reads MUST fail closed
      expect((await runRead('.context/KP_SYSTEM.md')).ok).toBe(false);
      expect((await runRead('puppets/npc.json')).ok).toBe(false);
      expect((await runRead('project.json')).ok).toBe(false);
      expect((await runRead('players/pl-ai-2/workspace/secret.md')).ok).toBe(false);
      expect((await runRead('worldbox/state.json')).ok).toBe(false);

      // Own workspace read succeeds with line (1-based) and limit slicing
      const ownRead = await runRead('players/pl-ai-1/workspace/notes.md', { line: 2, limit: 2 });
      expect(ownRead.ok).toBe(true);
      expect(ownRead.res?.content).toBe('line2\nline3');

      // Own workspace write succeeds atomically & fires onHostFileWritten
      const writtenPaths: string[] = [];
      const writeOkRes = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: `CMD:FS_WRITE:${JSON.stringify({
          path: 'players/pl-ai-1/workspace/notes.md',
          content: 'updated-by-acp-pl',
        })}`,
        onHostFileWritten: (abs) => writtenPaths.push(abs),
      });
      expect(JSON.parse(writeOkRes.text).ok).toBe(true);
      expect(writtenPaths.length).toBe(1);
      expect(writtenPaths[0]).toEndWith(path.join('players', 'pl-ai-1', 'workspace', 'notes.md'));
      expect(fs.readFileSync(path.join(projectDir, 'players', 'pl-ai-1', 'workspace', 'notes.md'), 'utf8')).toBe(
        'updated-by-acp-pl',
      );

      // Forbidden writes MUST fail closed
      const writeForbidden = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: `CMD:FS_WRITE:${JSON.stringify({
          path: '.context/KP_SYSTEM.md',
          content: 'hacked',
        })}`,
      });
      expect(JSON.parse(writeForbidden.text).ok).toBe(false);
      expect(fs.readFileSync(path.join(projectDir, '.context', 'KP_SYSTEM.md'), 'utf8')).toBe(
        'TOP_SECRET_KP_TRUTH',
      );

      // session/request_permission checks for AI PL
      const askPerm = async (toolCall: Record<string, unknown>) => {
        const res = await hub.runParticipantPrompt({
          ctx,
          config,
          mcpUrlBase,
          tools: [],
          promptText: `CMD:PERM:${JSON.stringify(toolCall)}`,
        });
        return JSON.parse(res.text) as { outcome: { outcome: string; optionId?: string } };
      };

      expect(
        (await askPerm({ title: 'read_file', kind: 'read', locations: [{ path: '.context/KP_SYSTEM.md' }] }))
          .outcome.optionId,
      ).toBe('reject_once');
      expect(
        (await askPerm({ title: 'read_file', kind: 'read', rawInput: { path: 'puppets/npc.json' } }))
          .outcome.optionId,
      ).toBe('reject_once');
      expect(
        (await askPerm({ title: 'read_file', kind: 'read', rawInput: { path: 'project.json' } }))
          .outcome.optionId,
      ).toBe('reject_once');
      expect(
        (await askPerm({ title: 'bash', kind: 'execute', rawInput: { command: 'echo hi' } }))
          .outcome.optionId,
      ).toBe('reject_once');
      expect(
        (
          await askPerm({
            title: 'write_file',
            kind: 'edit',
            rawInput: { path: 'players/pl-ai-1/workspace/notes.md', content: 'ok' },
          })
        ).outcome.optionId,
      ).toBe('allow_once');
    });

    it('100% blocks Puppet from all host FS & terminal requests while allowing only its stage MCP tools', async () => {
      const puppetTools: TrpgMcpToolDefinition[] = [
        {
          name: 'stage_get_scene',
          description: 'Read current stage scene',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ content: [{ type: 'text', text: '雨夜书房' }] }),
        },
      ];
      const ctx = makeCtx('puppet', 'pc-lin', '林溪', true); // Even if bashEnabled=true passed, puppet MUST ignore it
      const config = makeMockConfig();

      // Verify protocol-level clientCapabilities for puppet declare fs=false & terminal=false
      const streamRes = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: puppetTools,
        promptText: 'CMD:STREAM',
      });
      expect(streamRes.text).toContain('"readTextFile":false');
      expect(streamRes.text).toContain('"writeTextFile":false');
      expect(streamRes.text).toContain('"terminal":false');

      // Direct fs/read_text_file MUST be rejected (even for own PUPPET.md!)
      const fsReadRes = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: puppetTools,
        promptText: `CMD:FS_READ:${JSON.stringify({ path: 'puppets/pc-lin/PUPPET.md' })}`,
      });
      expect(JSON.parse(fsReadRes.text).ok).toBe(false);

      // Direct fs/write_text_file MUST be rejected
      const fsWriteRes = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: puppetTools,
        promptText: `CMD:FS_WRITE:${JSON.stringify({ path: 'players/pl-ai-1/workspace/notes.md', content: 'nope' })}`,
      });
      expect(JSON.parse(fsWriteRes.text).ok).toBe(false);

      // Direct terminal/create MUST be rejected
      const termRes = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: puppetTools,
        promptText: `CMD:TERMINAL:${JSON.stringify({ command: 'echo', args: ['hi'] })}`,
      });
      expect(JSON.parse(termRes.text).ok).toBe(false);

      // session/request_permission: reject any file/terminal tool
      const permFs = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: puppetTools,
        promptText: `CMD:PERM:${JSON.stringify({
          title: 'read_file',
          kind: 'read',
          rawInput: { path: '.context/SYSTEM.md' },
        })}`,
      });
      expect(JSON.parse(permFs.text).outcome.optionId).toBe('reject_once');

      // session/request_permission: allow registered stage MCP tool
      const mcpRes = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: puppetTools,
        promptText: 'CMD:MCP_CALL:stage_get_scene',
      });
      const mcpParsed = JSON.parse(mcpRes.text);
      expect(mcpParsed.permRes.outcome).toEqual({ outcome: 'selected', optionId: 'allow_once' });
      expect(mcpParsed.callResult.content[0].text).toBe('雨夜书房');
    });

    it('guards terminal/* with evaluateBashCommand when bashEnabled=true for AI PL', async () => {
      const ctx = makeCtx('ai_pl', 'pl-ai-1', '调查员林溪', true);
      const config = makeMockConfig();

      // Safe echo command succeeds
      const okTerm = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: `CMD:TERMINAL:${JSON.stringify({ command: 'echo', args: ['hello_acp_terminal'] })}`,
      });
      const okParsed = JSON.parse(okTerm.text);
      expect(okParsed.ok).toBe(true);
      expect(okParsed.exitStatus.exitCode).toBe(0);
      expect(okParsed.output.output.trim()).toBe('hello_acp_terminal');

      // Credential / KP secret exfiltration via terminal MUST be blocked by evaluateBashCommand
      const blockedProjectJson = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: `CMD:TERMINAL:${JSON.stringify({ command: 'cat', args: ['project.json'] })}`,
      });
      expect(JSON.parse(blockedProjectJson.text).ok).toBe(false);

      const blockedKpSecret = await hub.runParticipantPrompt({
        ctx,
        config,
        mcpUrlBase,
        tools: [],
        promptText: `CMD:TERMINAL:${JSON.stringify({ command: 'cat', args: ['.context/KP_SYSTEM.md'] })}`,
      });
      expect(JSON.parse(blockedKpSecret.text).ok).toBe(false);
    });
  });
});
