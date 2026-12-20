import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AcpSessionHub } from '../../acp';
import { ProjectManager } from '../../db/projectManager';
import { PiPuppetHub } from '../../engine/piPuppetHub';
import { PiSessionHub } from '../../engine/piSessionHub';
import { handleAcpRoutes } from '../../routes/acpRoutes';
import { handleCampaignRoutes } from '../../routes/campaignRoutes';
import { handleEntityRoutes } from '../../routes/entityRoutes';
import { handleStageRoutes } from '../../routes/stageRoutes';
import { handleTableRoutes } from '../../routes/tableRoutes';
import type { LiveTextStreamEvent } from '../../types';
import { CampaignDirectorService } from '../campaignDirectorService';
import type { ServerContext } from '../context';
import { DiceMaidenService } from '../diceMaidenService';
import { ModelCatalogService } from '../modelCatalogService';
import { PiObservatoryService } from '../piObservatoryService';
import { ProjectWatcherService } from '../projectWatcher';
import { RealtimeHub } from '../realtimeHub';
import { StageOrchestrator } from '../stageOrchestrator';
import { StickerService } from '../stickerService';
import { TableOrchestrator } from '../tableOrchestrator';

const MOCK_AGENT_PATH = path.resolve(import.meta.dir, '../../acp/__tests__/mockAcpAgent.ts');
const SERVER_INDEX_PATH = path.resolve(import.meta.dir, '../../index.ts');

describe('ACP Backend End-to-End Integration', () => {
  let tmpDir: string;
  let projects: ProjectManager;
  let acpHub: AcpSessionHub;
  let piHub: PiSessionHub;
  let piPuppetHub: PiPuppetHub;
  let realtime: RealtimeHub;
  let projectWatcher: ProjectWatcherService;
  let ctx: ServerContext;
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let stateFile: string;
  const capturedStreams: LiveTextStreamEvent[] = [];

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-acp-e2e-'));
    const projectDir = path.join(tmpDir, 'camp-acp');
    stateFile = path.join(tmpDir, 'mock-acp-state.json');

    projects = new ProjectManager({ projectDir });
    const stickers = new StickerService(path.join(tmpDir, 'builtin-stickers'));
    acpHub = new AcpSessionHub();

    let serverPort = 0;
    const getMcpUrlBase = () => `http://127.0.0.1:${serverPort}`;

    piPuppetHub = new PiPuppetHub({
      getStore: (projectId) => projects.getStore(projectId),
      loadCampaign: (projectId) => projects.getStore(projectId).load(),
      onStageStream: (camp, ev) => {
        capturedStreams.push(ev);
        realtime.broadcastTextStream(camp, ev);
      },
      acpHub,
      getMcpUrlBase,
    });

    realtime = new RealtimeHub({ projects, piPuppetHub });
    const campaignDirector = new CampaignDirectorService({
      projects,
      realtime,
      onAbortChannel: async (projectId, channelId) => {
        await piHub.abortChannelRuns(projectId, channelId);
      },
    });
    const diceMaiden = new DiceMaidenService({
      projects,
      realtime,
      getPiHub: () => piHub,
      onPendingCheckCreated: (projectId, check) => campaignDirector.pushPendingCheck(projectId, check),
      onPendingCheckResolved: (projectId, id) => campaignDirector.resolvePendingCheck(projectId, id),
    });
    const stage = new StageOrchestrator({
      projects,
      realtime,
      piPuppetHub,
      injectStageEventToAll: (projectId, entry) => piHub.injectStageEventToAll(projectId, entry),
      campaignDirector,
    });

    piHub = new PiSessionHub({
      getStore: (projectId) => projects.getStore(projectId),
      loadCampaign: (projectId) => projects.getStore(projectId).load(),
      saveCampaign: (projectId, camp) => projects.getStore(projectId).save(camp),
      broadcastCampaign: (camp, notice) => realtime.broadcastCampaign(camp, notice),
      broadcastActivity: (camp, agentId, state, status, steps, chId) =>
        realtime.broadcastAgentActivity(camp, agentId, state, status, steps, chId),
      listStickers: (store) => stickers.listProjectStickers(store),
      resolveStickerImage: (store, sticker) => stickers.resolveStickerImage(store, sticker),
      createPendingCheckCards: (params) => diceMaiden.createPendingCheckCards(params),
      issueAuthoritativeRoll: (params) => diceMaiden.issueAuthoritativeRoll(params),
      triggerStageReactions: (params) => stage.triggerStagePuppetReactions(params),
      performPuppet: (params) => piPuppetHub.performPuppetTurn(params),
      onStageEntryPublished: (projectId, entry, excludePuppetId) =>
        piPuppetHub.injectStageBeat(projectId, entry, excludePuppetId),
      onBeforeCheckpointRestore: (projectId, preserveAgentId) => {
        piHub.disposeProject(projectId, preserveAgentId);
        piPuppetHub.disposeProject(projectId);
        void acpHub.resetProjectSessions(projectId, projects.getStore(projectId).getProjectDir());
      },
      onAfterCheckpointRestore: (projectId, restored) => {
        campaignDirector.rehydrateProject(projectId, restored);
      },
      onAgentTraceEvent: (projectId, agentId, ev) => realtime.broadcastAgentTrace(projectId, agentId, ev),
      onAgentFileMutated: (projectId, agentId, relPosix) => {
        projectWatcher.handleFileChanges(projectId, [relPosix], {
          source: 'agent_tool',
          actorAgentId: agentId,
        });
      },
      broadcastTextStream: (camp, ev) => {
        capturedStreams.push(ev);
        realtime.broadcastTextStream(camp, ev);
      },
      acpHub,
      getMcpUrlBase,
    });

    projectWatcher = new ProjectWatcherService({
      projects,
      realtime,
      piHub,
      piPuppetHub,
      acpHub,
    });

    const table = new TableOrchestrator({
      realtime,
      stickers,
      piPuppetHub,
      piHub,
      stage,
      campaignDirector,
    });

    ctx = {
      projects,
      realtime,
      projectWatcher,
      campaignDirector,
      stickers,
      diceMaiden,
      piPuppetHub,
      piHub,
      stage,
      table,
      modelCatalog: new ModelCatalogService(),
      piObservatory: new PiObservatoryService({ projects, piHub }),
      acpHub,
      getMcpUrlBase,
      paths: {
        repoRoot: tmpDir,
        builtinStickersDir: path.join(tmpDir, 'builtin-stickers'),
        webDistDir: '',
      },
    };

    const routeHandlers = [
      handleAcpRoutes,
      handleCampaignRoutes,
      handleStageRoutes,
      handleTableRoutes,
      handleEntityRoutes,
    ];

    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (req) => {
        const url = new URL(req.url);
        for (const h of routeHandlers) {
          const res = await h(req, url, ctx);
          if (res) return res;
        }
        return new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 });
      },
    });
    serverPort = server.port!;
    baseUrl = `http://127.0.0.1:${serverPort}`;
  });

  afterAll(async () => {
    projectWatcher.dispose();
    await acpHub.disposeAll();
    server.stop(true);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. serves GET /api/acp/presets and POST /api/acp/probe', async () => {
    const presetsRes = await fetch(`${baseUrl}/api/acp/presets`);
    expect(presetsRes.status).toBe(200);
    const presetsJson = (await presetsRes.json()) as {
      ok: boolean;
      presets: Array<{ id: string; command: string; args: string[]; available: boolean }>;
    };
    expect(presetsJson.ok).toBe(true);
    expect(presetsJson.presets[0]?.id).toBe('omp');
    expect(presetsJson.presets[0]?.args).toEqual(['--mode=acp']);

    const probeOkRes = await fetch(`${baseUrl}/api/acp/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_STATE_FILE: stateFile },
      }),
    });
    expect(probeOkRes.status).toBe(200);
    const probeOk = (await probeOkRes.json()) as {
      ok: boolean;
      agentInfo?: { name: string };
      models: Array<{ value: string }>;
      modes: Array<{ value: string }>;
    };
    expect(probeOk.ok).toBe(true);
    expect(probeOk.agentInfo?.name).toBe('mock-acp-agent');
    expect(probeOk.models.map((m) => m.value)).toEqual(['mock-fast-1', 'mock-pro-2']);
    expect(probeOk.modes.map((m) => m.value)).toEqual(['default', 'storyteller']);

    const probeFailRes = await fetch(`${baseUrl}/api/acp/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: '__nonexistent_acp_cmd_999__', args: ['--mode=acp'] }),
    });
    expect(probeFailRes.status).toBe(200);
    const probeFail = (await probeFailRes.json()) as { ok: boolean; error?: string };
    expect(probeFail.ok).toBe(false);
    expect(probeFail.error).toBeTruthy();
  });

  it('2. persists ACP settings via PATCH /api/settings and per-entity config routes', async () => {
    const patchRes = await fetch(`${baseUrl}/api/settings?role=human_kp`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agentMode: 'acp_live',
        acpCommand: process.execPath,
        acpArgs: [MOCK_AGENT_PATH],
        acpModel: 'mock-pro-2',
        acpModeId: 'storyteller',
        puppetRunMode: 'acp',
        puppetAcpCommand: process.execPath,
        puppetAcpArgs: [MOCK_AGENT_PATH],
        puppetAcpModel: 'mock-fast-1',
        puppetAcpModeId: 'default',
        applyToAllAgents: true,
        applyToAllPuppets: true,
      }),
    });
    expect(patchRes.status).toBe(200);

    const saved = projects.getStore().load();
    expect(saved.modelConfig.agentMode).toBe('acp_live');
    expect(saved.modelConfig.acpCommand).toBe(process.execPath);
    expect(saved.modelConfig.acpArgs).toEqual([MOCK_AGENT_PATH]);
    expect(saved.modelConfig.acpModel).toBe('mock-pro-2');
    expect(saved.modelConfig.acpModeId).toBe('storyteller');
    expect(saved.modelConfig.puppetRunMode).toBe('acp');
    expect(saved.modelConfig.puppetAcpCommand).toBe(process.execPath);
    expect(saved.modelConfig.puppetAcpArgs).toEqual([MOCK_AGENT_PATH]);
    expect(saved.modelConfig.puppetAcpModel).toBe('mock-fast-1');
    expect(saved.modelConfig.puppetAcpModeId).toBe('default');

    const aiAgent = saved.agents.find((a) => a.kind === 'ai_pl');
    expect(aiAgent?.llmConfig.mode).toBe('acp_live');
    expect(aiAgent?.llmConfig.acpCommand).toBe(process.execPath);
    expect(aiAgent?.llmConfig.acpArgs).toEqual([MOCK_AGENT_PATH]);

    const puppet = saved.puppets[0];
    expect(puppet?.llmConfig.runMode).toBe('acp');
    expect(puppet?.llmConfig.acpCommand).toBe(process.execPath);
  });

  it('3. runs OOC AI PL and KP via ACP with MCP tools (post_table_message & kp_narrate) and text_stream', async () => {
    const store = projects.getStore();
    const camp = store.load();
    const aiPl = camp.agents.find((a) => a.kind === 'ai_pl')!;
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    expect(aiPl).toBeTruthy();
    expect(kp).toBeTruthy();

    // Turn A: AI PL calls `post_table_message` via Streamable HTTP MCP and also emits text_stream chunks
    capturedStreams.length = 0;
    const plTurn = await piHub.runAgentTurn({
      projectId: camp.id,
      agentId: aiPl.id,
      channelId: 'main',
      customType: 'trpg_table_message',
      content: `CMD:MCP_CALL_JSON:${JSON.stringify({
        tool: 'post_table_message',
        args: { channelId: 'main', body: '我来排查门缝里的灰尘！' },
        thoughtChunks: ['先分析局面'],
        textChunks: ['准备发言', '完成工具调用'],
      })}`,
      forcePostIfUnposted: true,
    });

    expect(plTurn.failed).toBe(false);
    expect(plTurn.postedMessageIds.length).toBe(1);
    const campAfterPl = store.load();
    const plMsgs = campAfterPl.tableMessages.filter(
      (m) => m.authorId === aiPl.id && m.body.includes('我来排查门缝里的灰尘！')
    );
    // Must post exactly once (no duplicate fallback bubble)
    expect(plMsgs.length).toBe(1);
    expect(
      capturedStreams.some(
        (s) => s.streamType === 'table' && s.speakerId === aiPl.id && s.done === false
      )
    ).toBe(true);
    expect(
      capturedStreams.some(
        (s) => s.streamType === 'table' && s.speakerId === aiPl.id && s.done === true
      )
    ).toBe(true);

    // Turn B: KP calls `kp_narrate` via MCP, advancing stage + clock
    const stageBefore = campAfterPl.stageEntries.length;
    capturedStreams.length = 0;
    const kpTurn = await piHub.runAgentTurn({
      projectId: camp.id,
      agentId: kp.id,
      channelId: 'main',
      customType: 'trpg_table_message',
      content: `CMD:MCP_CALL_JSON:${JSON.stringify({
        tool: 'kp_narrate',
        args: {
          narration: '雨幕垂落，旧门轴发出一声令人牙酸的轻响，一道暗门在烛火下浮现。',
          advanceMinutes: 15,
          advanceClock: 1,
          wakePuppets: false,
        },
        textChunks: ['已将最新剧情同步至舞台。'],
      })}`,
      forcePostIfUnposted: true,
    });

    expect(kpTurn.failed).toBe(false);
    const campAfterKp = store.load();
    expect(campAfterKp.stageEntries.length).toBe(stageBefore + 1);
    const latestStage = campAfterKp.stageEntries[campAfterKp.stageEntries.length - 1];
    expect(latestStage.speakerKind).toBe('narrator');
    expect(latestStage.swipes[0]).toContain('一道暗门在烛火下浮现');
    // Since KP didn't call `post_table_message` directly, its non-empty prose was published cleanly
    expect(kpTurn.postedMessageIds.length).toBe(1);
    expect(
      capturedStreams.some(
        (s) => s.streamType === 'table' && s.speakerId === kp.id && s.done === true
      )
    ).toBe(true);
  });

  it('4. runs Stage IC Puppet via ACP with streaming, read-only lore MCP tool, and hard fsPolicy block', async () => {
    const store = projects.getStore();
    const camp = store.load();
    const puppet = camp.puppets[0]!;
    expect(puppet).toBeTruthy();

    // Add a public lore entry to verify `search_my_lore` works via MCP
    camp.lore.push({
      id: 'lore-public-lamp',
      title: '青铜煤油灯',
      layer: 'L1_public',
      keys: ['煤油灯'],
      unlocked: true,
      insertionDepth: 2,
      content: '提灯的灯罩内侧刻着一行极小的航标编号。',
    });
    store.save(camp);

    capturedStreams.length = 0;
    const perf = await piPuppetHub.performPuppetTurn({
      projectId: camp.id,
      puppet,
      direction: `CMD:MCP_CALL_JSON:${JSON.stringify({
        tool: 'search_my_lore',
        args: { query: '煤油灯' },
        alsoTryFsRead: '.context/KP_SYSTEM.md',
        textChunks: [
          '她压低帽檐，指尖掠过冰冷的煤油灯罩。',
          '「这里曾有人提灯走过，」她低声道，确认防火墙拦截=__FS_BLOCKED__。',
        ],
      })}`,
      camp: store.load(),
    });

    expect(perf.modelUsed).toContain('ACP Puppet');
    expect(perf.toolsUsed).toContain('search_my_lore');
    // Verify Puppet attempting to call fs/read_text_file on KP_SYSTEM.md was 100% blocked!
    expect(perf.swipes[0]).toContain('确认防火墙拦截=true');
    // Verify Stage text_stream emitted incremental + final done frames
    expect(
      capturedStreams.some(
        (s) => s.streamType === 'stage' && s.speakerId === puppet.id && s.done === false
      )
    ).toBe(true);
    expect(
      capturedStreams.some(
        (s) => s.streamType === 'stage' && s.speakerId === puppet.id && s.done === true
      )
    ).toBe(true);
  });

  it('5. resets ACP sessions & clears persisted .acp-session.json on checkpoint restore', async () => {
    const store = projects.getStore();
    const camp = store.load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const kpSessionFile = path.join(store.getProjectDir(), 'players', kp.id, '.acp-session.json');

    // Create checkpoint before post-checkpoint ACP state
    const ckptRes = await fetch(`${baseUrl}/api/checkpoints?role=human_kp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'ACP 回档前存档点' }),
    });
    expect(ckptRes.status).toBe(200);
    const ckptJson = (await ckptRes.json()) as { checkpoint: { id: string } };
    const ckptId = ckptJson.checkpoint.id;

    // Ensure KP has an active ACP session + persisted session file
    expect(fs.existsSync(kpSessionFile)).toBe(true);
    const beforeRestoreSessionId = JSON.parse(fs.readFileSync(kpSessionFile, 'utf8')).sessionId;
    expect(acpHub.listActiveSessions().length).toBeGreaterThan(0);

    // Restore checkpoint via HTTP route
    const restoreRes = await fetch(`${baseUrl}/api/checkpoints/${ckptId}/restore?role=human_kp`, {
      method: 'POST',
    });
    expect(restoreRes.status).toBe(200);

    // Active ACP sessions and persisted session files must be cleared so future branch memory never leaks
    expect(acpHub.listActiveSessions().filter((s) => s.projectId === camp.id)).toEqual([]);
    expect(fs.existsSync(kpSessionFile)).toBe(false);

    // Running KP again creates a brand-new sessionId instead of resuming the future branch
    await piHub.runAgentTurn({
      projectId: camp.id,
      agentId: kp.id,
      channelId: 'main',
      customType: 'trpg_table_message',
      content: 'CMD:STREAM',
      forcePostIfUnposted: true,
    });
    const afterRestoreSessionId = JSON.parse(fs.readFileSync(kpSessionFile, 'utf8')).sessionId;
    expect(afterRestoreSessionId).not.toBe(beforeRestoreSessionId);
  });

  it('6. supports --acp-mcp-relay <url> CLI subcommand without booting HTTP server', async () => {
    const reg = acpHub.getMcpRegistry().registerSession({
      tools: [
        {
          name: 'ping_tool',
          description: 'Echo test',
          inputSchema: { type: 'object', properties: {} },
          execute: async () => ({ content: [{ type: 'text', text: 'PONG_FROM_RELAY' }] }),
        },
      ],
      participantKind: 'ai_pl',
      participantId: 'relay-test',
    });
    const endpoint = acpHub.getMcpRegistry().buildEndpointUrl(baseUrl, reg.token);

    const proc = Bun.spawn([process.execPath, SERVER_INDEX_PATH, '--acp-mcp-relay', endpoint], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });

    try {
      proc.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26' },
        })}\n`
      );
      proc.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'ping_tool', arguments: {} },
        })}\n`
      );
      proc.stdin.end();

      const outText = await new Response(proc.stdout).text();
      await proc.exited;
      const lines = outText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('{'))
        .map((l) => JSON.parse(l) as { id?: number; result?: { content?: Array<{ text: string }> } });

      expect(lines.length).toBe(2);
      expect(lines[1]?.id).toBe(2);
      expect(lines[1]?.result?.content?.[0]?.text).toBe('PONG_FROM_RELAY');
    } finally {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      acpHub.getMcpRegistry().unregisterSession(reg.token);
    }
  });
});
