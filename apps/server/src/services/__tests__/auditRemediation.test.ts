import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import {
  initCampaignDirectory,
  ProjectManager,
  ProjectStore,
} from '../../db/projectManager';
import { exportCampaignLog } from '../../engine/exporter';
import { PiPuppetHub } from '../../engine/piPuppetHub';
import { selectSemanticLore } from '../../engine/systemOne';
import { handleEntityRoutes } from '../../routes/entityRoutes';
import { handleStageRoutes } from '../../routes/stageRoutes';
import { handleTableRoutes } from '../../routes/tableRoutes';
import type { ServerContext } from '../context';
import { DiceMaidenService } from '../diceMaidenService';
import { StageOrchestrator } from '../stageOrchestrator';
import {
  canReceiveAgentTrace,
  projectCampaignForRole,
} from '../visibilityProjection';
import { resolveOperationBank } from '../../../../../packages/pi-hindsight-s1enhanced/extensions/banks/bank-selection';
import type { ResolvedConfig } from '../../../../../packages/pi-hindsight-s1enhanced/extensions/types';
import type { PiSessionHub } from '../../engine/piSessionHub';
import type { RealtimeHub } from '../realtimeHub';
import type { StageEntry } from '../../types';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('Audit Remediation · Versioned Checkpoints, Single-Campaign Directory & Daily Flows', () => {
  test('CAS + Pi Session Branch checkpoint restore cleans post-checkpoint files, preserves API keys & Hindsight, and survives restart', () => {
    const dir = makeTempDir('tttrpge-ckpt-v2-');
    initCampaignDirectory(dir, {
      title: 'Checkpoint Acceptance Campaign',
      template: 'blank',
      campaignId: 'ckpt-accept-01',
    });

    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();

    // Configure deployment credentials before checkpoint
    camp.modelConfig.agentApiKey = 'sk-initial-key';
    const aiPl = camp.agents.find((a) => a.id === 'pl-ai-1')!;
    aiPl.llmConfig.apiKey = 'sk-ai1-initial';
    store.save(camp);

    // Write pre-checkpoint editable files
    const aiAgentsMd = path.join(dir, 'players', 'pl-ai-1', 'AGENTS.md');
    const aiNotesMd = path.join(dir, 'players', 'pl-ai-1', 'workspace', 'notes.md');
    fs.mkdirSync(path.dirname(aiNotesMd), { recursive: true });
    fs.writeFileSync(aiAgentsMd, '# AI 队友 · Checkpointed Card V1\n', 'utf8');
    fs.writeFileSync(aiNotesMd, '# 笔记 V1\n- 检查点前的线索\n', 'utf8');

    // Create a real Pi SessionManager .jsonl for pl-ai-1 with pre-checkpoint entries (including an assistant message so Pi flushes .jsonl to disk)
    const piSessionDir = path.join(dir, 'players', 'pl-ai-1', '.pi-sessions');
    fs.mkdirSync(piSessionDir, { recursive: true });
    const smBefore = SessionManager.create(dir, piSessionDir);
    smBefore.appendCustomMessageEntry('trpg_table_message', '检查点前消息 1', true, {
      channelId: 'main',
    });
    smBefore.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: '检查点前推理回复' }],
      api: 'openai-completions',
      provider: 'test',
      model: 'test-model',
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now(),
    });
    const preLeafId = smBefore.appendCustomMessageEntry(
      'trpg_table_message',
      '检查点前消息 2',
      true,
      { channelId: 'main' }
    );
    expect(smBefore.getLeafId()).toBe(preLeafId);

    // 1. Save Checkpoint A
    const ckptA = store.saveCheckpoint(store.load(), '分支起点 A');
    expect(ckptA.fileCount).toBeGreaterThan(5);
    expect(ckptA.recoveryScope?.hindsightMemory).toBe('not_rewound');
    expect(ckptA.recoveryScope?.deploymentConfig).toBe('preserved');

    // 2. Post-checkpoint mutations: add puppet, add widget, modify AGENTS.md & notes, rotate API key, append Pi turn
    const liveCamp = store.load();
    liveCamp.modelConfig.agentApiKey = 'sk-rotated-keep-me';
    liveCamp.agents.find((a) => a.id === 'pl-ai-1')!.llmConfig.apiKey = 'sk-ai1-rotated';
    liveCamp.puppets.push({
      ...liveCamp.puppets[0],
      id: 'puppet-post-ckpt',
      name: '分支后新NPC',
    });
    liveCamp.widgets.push({
      id: 'post-ckpt-widget',
      title: '分支后组件',
      description: 'should disappear after restore',
      author: 'KP',
      html: '<html><body>post-ckpt</body></html>',
    });
    store.save(liveCamp);

    fs.writeFileSync(aiAgentsMd, '# AI 队友 · Post-Checkpoint Mutated V2\n', 'utf8');
    fs.writeFileSync(aiNotesMd, '# 笔记 V2\n- 不该保留的未来剧透\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'widgets', 'stray-hot-widget.html'),
      '<html><title>Stray</title></html>',
      'utf8'
    );

    const smAfter = SessionManager.continueRecent(dir, piSessionDir);
    const postLeafId = smAfter.appendCustomMessageEntry(
      'trpg_table_message',
      '检查点后剧透消息 3',
      true,
      { channelId: 'main' }
    );
    expect(smAfter.getLeafId()).toBe(postLeafId);

    // Sanity check post-checkpoint files exist before restore
    expect(fs.existsSync(path.join(dir, 'puppets', 'puppet-post-ckpt.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'widgets', 'post-ckpt-widget.html'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'widgets', 'stray-hot-widget.html'))).toBe(true);

    // 3. Restore Checkpoint A
    const restored = store.restoreCheckpoint(ckptA.id);
    expect(restored).not.toBeNull();
    expect(restored!.puppets.some((p) => p.id === 'puppet-post-ckpt')).toBe(false);
    expect(restored!.widgets.some((w) => w.id === 'post-ckpt-widget')).toBe(false);

    // 4. Simulate full backend restart by opening a brand-new ProjectStore on the same directory
    const restartedStore = new ProjectStore(dir);
    const reloaded = restartedStore.load();

    // Post-checkpoint files must be physically GONE
    expect(fs.existsSync(path.join(dir, 'puppets', 'puppet-post-ckpt.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'puppets', 'puppet-post-ckpt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'widgets', 'post-ckpt-widget.html'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'widgets', 'stray-hot-widget.html'))).toBe(false);

    // Managed text files restored verbatim
    expect(fs.readFileSync(aiAgentsMd, 'utf8')).toBe('# AI 队友 · Checkpointed Card V1\n');
    expect(fs.readFileSync(aiNotesMd, 'utf8')).toBe('# 笔记 V1\n- 检查点前的线索\n');

    // Deployment credentials PRESERVED across restore (not reverted to old keys!)
    expect(reloaded.modelConfig.agentApiKey).toBe('sk-rotated-keep-me');
    expect(reloaded.agents.find((a) => a.id === 'pl-ai-1')!.llmConfig.apiKey).toBe(
      'sk-ai1-rotated'
    );

    // Pi Session tree branched cleanly to preLeafId: post-checkpoint entry is NOT in active branch!
    const smReopened = SessionManager.continueRecent(dir, piSessionDir);
    const branchEntries = smReopened.getBranch();
    const branchTexts = branchEntries.map((e) => JSON.stringify(e)).join('\n');
    expect(branchTexts).toContain('检查点前消息 2');
    expect(branchTexts).not.toContain('检查点后剧透消息 3');
    // And the abandoned future branch is still preserved in the tree!
    const allEntries = smReopened.getEntries();
    expect(allEntries.some((e) => e.id === postLeafId)).toBe(true);

    // Save a second checkpoint from the restored head -> forms a branching DAG (parentId === ckptA.id)!
    const ckptB = restartedStore.saveCheckpoint(restartedStore.load(), '分支 B');
    expect(ckptB.parentId).toBe(ckptA.id);
  });

  test('Directory rename decoupling & in-place resetProject preserve template and API keys with zero -2 sibling folders', () => {
    const parent = makeTempDir('tttrpge-decouple-');
    const originalDir = path.join(parent, 'my-first-folder');
    initCampaignDirectory(originalDir, {
      title: 'Decoupled Generic Campaign',
      template: 'blank',
      campaignId: 'stable-camp-id',
    });

    const renamedDir = path.join(parent, 'completely-renamed-folder');
    fs.renameSync(originalDir, renamedDir);

    const pm = new ProjectManager({ projectDir: renamedDir });
    const store = pm.getStore();
    expect(store.projectDir).toBe(renamedDir);
    expect(store.projectId).toBe('stable-camp-id');

    const camp = store.load();
    camp.modelConfig.agentApiKey = 'sk-preserve-on-reset';
    camp.tableMessages.push({
      id: 'extra-msg',
      channel: 'main',
      authorId: 'pl-human',
      authorName: '你',
      authorKind: 'human_pl',
      timestamp: '17:00',
      body: '重置前临时消息',
    });
    store.save(camp);

    // Reset strictly in-place!
    const resetCamp = pm.resetProject();
    expect(resetCamp.id).toBe('stable-camp-id');
    expect(resetCamp.tableMessages.some((m) => m.id === 'extra-msg')).toBe(false);
    // Original blank template restored cleanly with initial rules & puppets
    expect(resetCamp.rules.length).toBeGreaterThanOrEqual(1);
    expect(resetCamp.puppets.length).toBeGreaterThanOrEqual(2);
    // Deployment key preserved
    expect(resetCamp.modelConfig.agentApiKey).toBe('sk-preserve-on-reset');
    // ZERO sibling `-2` directory created in parent!
    expect(fs.readdirSync(parent)).toEqual(['completely-renamed-folder']);
  });

  test('Daily-flow bugs #1-#5: secret roll fallback redaction, human KP retry guard, swipe revision sync, liveEnabled=false + disabled lore, widget select persistence', async () => {
    const dir = makeTempDir('tttrpge-bugs-');
    initCampaignDirectory(dir, {
      title: 'Daily Flow Bug Regression',
      template: 'blank',
      campaignId: 'bug-reg-01',
    });

    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    // Force offline/demo modes so zero external HTTP happens
    camp.modelConfig.puppetLiveEnabled = false;
    for (const ag of camp.agents) {
      ag.llmConfig.mode = 'demo';
      ag.llmConfig.baseUrl = '';
    }
    for (const p of camp.puppets) {
      p.llmConfig.liveEnabled = false;
      p.llmConfig.baseUrl = 'http://127.0.0.1:9999';
      p.llmConfig.model = 'should-not-be-called';
    }
    camp.modelConfig.fallbackBaseUrl = '';
    camp.modelConfig.puppetBaseUrl = '';
    camp.modelConfig.systemOne = {
      mode: 'off',
      baseUrl: '',
      model: '',
      threshold: 0.55,
      maxCascadeDepth: 0,
    };

    // Add a pending SECRET roll card
    camp.tableMessages.push({
      id: 'msg-secret-roll',
      channel: 'main',
      authorId: 'kp-core',
      authorName: 'KP',
      authorKind: 'kp',
      timestamp: '16:45',
      body: 'KP 发起暗骰',
      roll: {
        id: 'roll-secret-1',
        actorName: '调查员一号',
        skill: '侦查',
        expression: '1d100',
        target: 65,
        secret: true,
        pending: true,
        reason: '暗中观察异常线索',
      },
    });
    store.save(camp);

    const puppetRevisions: StageEntry[] = [];
    const agentRevisions: StageEntry[] = [];

    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
    } as unknown as RealtimeHub;

    const mockPiHub = {
      injectTableMessageToPeers: async () => {},
      injectStageEventToAll: async () => {},
      injectStageRevisionToAll: async (_pid: string, entry: StageEntry) => {
        agentRevisions.push(entry);
      },
      runAgentTurn: async () => ({ postedMessageIds: [], failed: false }),
      abortChannelRuns: async () => {},
    } as unknown as PiSessionHub;

    const realPuppetHub = new PiPuppetHub({
      getStore: () => pm.getStore(),
      loadCampaign: () => pm.getStore().load(),
    });
    const origInjectRevision = realPuppetHub.injectStageRevision.bind(realPuppetHub);
    realPuppetHub.injectStageRevision = async (pid, entry) => {
      puppetRevisions.push(entry);
      return origInjectRevision(pid, entry);
    };

    const diceMaiden = new DiceMaidenService({
      projects: pm,
      realtime: mockRealtime,
      getPiHub: () => mockPiHub,
    });
    const stageOrchestrator = new StageOrchestrator({
      projects: pm,
      realtime: mockRealtime,
      piPuppetHub: realPuppetHub,
      injectStageEventToAll: async () => {},
    });

    const ctx = {
      projects: pm,
      realtime: mockRealtime,
      piHub: mockPiHub,
      piPuppetHub: realPuppetHub,
      diceMaiden,
      stage: stageOrchestrator,
      table: {
        runTableMessageReactions: async () => {},
        executeSingleAgentTurn: async () => ({ message: {} as never }),
        requestStopFreeChat: () => {},
        runFreeChatLoop: async () => 0,
      },
      stickers: {
        listProjectStickers: () => [],
        resolveStickerVision: () => undefined,
      },
    } as unknown as ServerContext;

    // Bug #4A: liveEnabled === false MUST stay offline even when baseUrl & model are set
    const puppetPerf = await realPuppetHub.performPuppetTurn({
      projectId: camp.id,
      puppet: camp.puppets[0],
      direction: '试探性环顾四周',
      camp,
    });
    expect(puppetPerf.modelUsed).toContain('离线演示');

    // Bug #4B: selectSemanticLore MUST skip entries with enabled === false
    const disabledOnlyCamp = {
      ...camp,
      lore: camp.lore.map((l) => ({ ...l, enabled: false })),
    };
    const semRes = await selectSemanticLore({
      campaign: disabledOnlyCamp,
      puppet: camp.puppets[0],
      cueText: '大象 狮子 蓝衣',
      recentStage: camp.stageEntries,
    });
    expect(semRes.lore).toEqual([]);
    expect(semRes.engineUsed).toBe('none');

    // Bug #1: Secret roll settles purely in Table (no premature Stage jump!) & hides all secret numbers/outcomes for human_pl,
    // AND manual /api/table/adjudicate-rolls in demo KP mode ALSO must not leak secret numbers/outcomes!
    const beforeStageLen = store.load().stageEntries.length;
    const beforePendingCount = store.load().tableMessages.filter(
      (m) => m.channel === 'main' && m.roll?.pending
    ).length;
    const rollReq = new Request('http://127.0.0.1:3490/api/table/roll?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: 'msg-secret-roll' }),
    });
    const rollRes = await handleTableRoutes(rollReq, new URL(rollReq.url), ctx);
    expect(rollRes?.status).toBe(200);
    const afterRoll = store.load();
    expect(afterRoll.stageEntries.length).toBe(beforeStageLen);
    // Also verify projected payload for human_pl does not expose kpOnlyVerdict / rolled / margin
    const rollJson = (await rollRes!.json()) as {
      campaign: typeof afterRoll;
      remainingPendingCount: number;
    };
    expect(rollJson.remainingPendingCount).toBe(beforePendingCount - 1);
    const plRollCard = rollJson.campaign.tableMessages.find((m) => m.id === 'msg-secret-roll');
    expect(plRollCard?.roll?.kpOnlyVerdict).toBeUndefined();
    expect(plRollCard?.roll?.rolled).toBeUndefined();
    expect(plRollCard?.roll?.margin).toBeUndefined();
    expect(plRollCard?.roll?.achievedTierLabel).toBeUndefined();

    // Manually trigger KP adjudication (demo KP mode): MUST NOT leak secret roll numbers or pass/fail!
    const adjReq = new Request('http://127.0.0.1:3490/api/table/adjudicate-rolls?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'main', messageIds: ['msg-secret-roll'] }),
    });
    const adjRes = await handleTableRoutes(adjReq, new URL(adjReq.url), ctx);
    expect(adjRes?.status).toBe(200);
    const afterAdj = store.load();
    const kpAdjMsg = [...afterAdj.tableMessages]
      .reverse()
      .find((m) => m.authorKind === 'kp' && m.id !== 'msg-secret-roll');
    expect(kpAdjMsg).toBeDefined();
    expect(kpAdjMsg!.body).toContain('暗骰已纳入裁决');
    expect(kpAdjMsg!.body).not.toMatch(/成功|失败|大成功|大失败|险败|严重失败|1d100|<=|65|✅|❌/);

    // Bug #2: Human KP message has no retryContext & /api/table/retry rejects it with 400!
    const kpPostReq = new Request('http://127.0.0.1:3490/api/table/message?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '我是人类 KP 发出的裁决',
        channel: 'main',
        asRole: 'human_kp',
        aiPaused: true,
      }),
    });
    const kpPostRes = await handleTableRoutes(kpPostReq, new URL(kpPostReq.url), ctx);
    expect(kpPostRes?.status).toBe(200);
    const afterHumanKp = store.load();
    const humanKpMsg = afterHumanKp.tableMessages.find((m) => m.body === '我是人类 KP 发出的裁决');
    expect(humanKpMsg).toBeDefined();
    expect(humanKpMsg?.retryContext).toBeUndefined();

    const retryHumanReq = new Request('http://127.0.0.1:3490/api/table/retry?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: humanKpMsg!.id }),
    });
    const retryHumanRes = await handleTableRoutes(retryHumanReq, new URL(retryHumanReq.url), ctx);
    expect(retryHumanRes?.status).toBe(400);
    expect(store.load().tableMessages.some((m) => m.id === humanKpMsg!.id)).toBe(true);

    // Bug #3: /api/stage/swipe syncs revision to BOTH PiPuppetHub and PiSessionHub!
    const multiSwipeCamp = store.load();
    const targetEntry = multiSwipeCamp.stageEntries[0];
    targetEntry.swipes.push('备选文学演绎版本 2');
    store.save(multiSwipeCamp);

    const swipeReq = new Request('http://127.0.0.1:3490/api/stage/swipe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryId: targetEntry.id, delta: 1 }),
    });
    const swipeRes = await handleStageRoutes(swipeReq, new URL(swipeReq.url), ctx);
    expect(swipeRes?.status).toBe(200);
    expect(puppetRevisions.length).toBe(1);
    expect(puppetRevisions[0].activeSwipe).toBe(1);
    expect(agentRevisions.length).toBe(1);
    expect(agentRevisions[0].activeSwipe).toBe(1);

    // Bug #5: /api/widgets/select persists activeWidgetId to disk!
    const wCamp = store.load();
    wCamp.widgets.push({
      id: 'w-second',
      title: '第二组件',
      description: 'persist test',
      author: 'KP',
      html: '<html><body>w2</body></html>',
    });
    store.save(wCamp);

    const selectReq = new Request('http://127.0.0.1:3490/api/widgets/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ widgetId: 'w-second' }),
    });
    const selectRes = await handleEntityRoutes(selectReq, new URL(selectReq.url), ctx);
    expect(selectRes?.status).toBe(200);
    expect(store.load().activeWidgetId).toBe('w-second');

    // Interactive Map Board APIs: background mount, pins/labels/strokes, kp_only projection & ACL!
    const boardPatchRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/map/board?role=human_pl', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backgroundUrl: '/assets/uploads/ink-map.png', showZones: false }),
      }),
      new URL('http://127.0.0.1:3490/api/map/board?role=human_pl'),
      ctx
    );
    expect(boardPatchRes?.status).toBe(200);
    expect(store.load().mapBoard?.backgroundUrl).toBe('/assets/uploads/ink-map.png');
    expect(store.load().mapBoard?.showZones).toBe(false);

    // KP plants a kp_only secret pin + PL plants a public pin
    const kpPinRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/map/pins?role=human_kp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          x: 420,
          y: 310,
          label: '暗道机关',
          tags: ['秘密'],
          visibility: 'kp_only',
        }),
      }),
      new URL('http://127.0.0.1:3490/api/map/pins?role=human_kp'),
      ctx
    );
    expect(kpPinRes?.status).toBe(200);
    const kpPinJson = (await kpPinRes!.json()) as { pin: { id: string } };

    const plPinRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/map/pins?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          x: 200,
          y: 180,
          label: '旧铁环',
          tags: ['线索'],
          visibility: 'kp_only', // PL cannot escalate to kp_only -> coerced to 'all'
        }),
      }),
      new URL('http://127.0.0.1:3490/api/map/pins?role=human_pl'),
      ctx
    );
    expect(plPinRes?.status).toBe(200);
    const plPinJson = (await plPinRes!.json()) as {
      pin: { id: string; visibility: string };
      campaign: typeof camp;
    };
    expect(plPinJson.pin.visibility).toBe('all');
    // PL view MUST NOT see KP's kp_only pin!
    expect(plPinJson.campaign.mapBoard?.pins.some((p) => p.id === kpPinJson.pin.id)).toBe(false);
    expect(plPinJson.campaign.mapBoard?.pins.some((p) => p.id === plPinJson.pin.id)).toBe(true);

    // PL attempting to delete KP's secret pin MUST be rejected with 403!
    const plDelSecretRes = await handleEntityRoutes(
      new Request(`http://127.0.0.1:3490/api/map/pins/${kpPinJson.pin.id}?role=human_pl`, {
        method: 'DELETE',
      }),
      new URL(`http://127.0.0.1:3490/api/map/pins/${kpPinJson.pin.id}?role=human_pl`),
      ctx
    );
    expect(plDelSecretRes?.status).toBe(403);

    // Strokes + undo last
    const strokeRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/map/strokes?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          points: [
            { x: 100, y: 100 },
            { x: 250, y: 220 },
          ],
          color: '#e25c5c',
          dashed: true,
          label: '潜入路线',
        }),
      }),
      new URL('http://127.0.0.1:3490/api/map/strokes?role=human_pl'),
      ctx
    );
    expect(strokeRes?.status).toBe(200);
    expect(store.load().mapBoard?.strokes.length).toBe(1);

    const undoStrokeRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/map/strokes/last?role=human_pl', {
        method: 'DELETE',
      }),
      new URL('http://127.0.0.1:3490/api/map/strokes/last?role=human_pl'),
      ctx
    );
    expect(undoStrokeRes?.status).toBe(200);
    expect(store.load().mapBoard?.strokes.length).toBe(0);
  });

  test('Server-side role visibility projection & Exporter redaction isolate secrets for PL & Spectator', () => {
    const dir = makeTempDir('tttrpge-vis-');
    initCampaignDirectory(dir, {
      title: 'Visibility Projection Test',
      template: 'blank',
      campaignId: 'vis-test-01',
    });
    const store = new ProjectStore(dir);
    const camp = store.load();

    // Add KP secret lore & locked L2 lore to test projection filtering
    camp.lore.push(
      {
        id: 'lore-kp-only',
        title: 'KP 绝密设定',
        layer: 'L4_kp_secret',
        keys: ['绝密'],
        enabled: true,
        unlocked: true,
        insertionDepth: 4,
        content: '仅 KP 可见的终局设定。',
      },
      {
        id: 'lore-locked-clue',
        title: '未解锁档案',
        layer: 'L2_discovered',
        keys: ['档案'],
        enabled: true,
        unlocked: false,
        insertionDepth: 4,
        content: '尚未触发解锁的中间线索。',
      }
    );

    // Add a private DM channel between KP and pl-ai-1 (human PL is NOT a member)
    camp.channels.push({
      id: 'dm-kp-ai1',
      name: '私聊 · KP & AI 队友',
      kind: 'dm',
      memberIds: ['kp-core', 'pl-ai-1'],
      createdBy: 'kp-core',
      createdAt: new Date().toISOString(),
    });
    camp.tableMessages.push({
      id: 'msg-secret-dm',
      channel: 'dm-kp-ai1',
      authorId: 'kp-core',
      authorName: 'KP',
      authorKind: 'kp',
      timestamp: '16:50',
      isWhisper: true,
      body: '绝密私聊真相：密室钥匙藏在暗格中',
    });
    camp.tableMessages.push({
      id: 'msg-secret-verdict',
      channel: 'main',
      authorId: 'kp-core',
      authorName: '🎲 骰娘',
      authorKind: 'system',
      timestamp: '16:51',
      body: '暗骰结果已密送 KP',
      roll: {
        id: 'r-sec',
        actorName: '调查员一号',
        skill: '灵感',
        expression: '1d100',
        target: 60,
        rolled: 12,
        detailRolls: [12],
        passed: true,
        outcome: 'extreme',
        secret: true,
        pending: false,
        reason: '秘密判定',
        kpOnlyVerdict: 'KP 绝密：1d100=12 极难成功',
      },
    });
    camp.stageEntries.push({
      id: 'stage-dir-test',
      speakerId: 'puppet-pc-2',
      speakerName: '同伴角色',
      speakerKind: 'pc',
      timestamp: '16:52',
      location: camp.currentLocation,
      modelUsed: 'test',
      triggeredLoreIds: [],
      ephemeralDirection: 'AI 队友私有导演意图：偷偷藏起钥匙',
      activeSwipe: 0,
      swipes: ['同伴角色不动声色地将手指滑进外套口袋。'],
    });

    const plView = projectCampaignForRole(camp, 'human_pl');
    expect(plView.channels.some((c) => c.id === 'dm-kp-ai1')).toBe(false);
    expect(plView.tableMessages.some((m) => m.id === 'msg-secret-dm')).toBe(false);
    const plSecMsg = plView.tableMessages.find((m) => m.id === 'msg-secret-verdict')!;
    expect(plSecMsg.roll?.kpOnlyVerdict).toBeUndefined();
    expect(plSecMsg.roll?.rolled).toBeUndefined();
    expect(plView.lore.some((l) => l.layer === 'L4_kp_secret')).toBe(false);
    expect(plView.lore.some((l) => l.layer === 'L2_discovered' && !l.unlocked)).toBe(false);
    expect(plView.agents.find((a) => a.id === 'kp-core')!.workspaceFiles).toEqual([]);
    expect(plView.agents.find((a) => a.id === 'pl-ai-1')!.workspaceFiles).toEqual([]);
    expect(
      plView.stageEntries.find((e) => e.id === 'stage-dir-test')?.ephemeralDirection
    ).toBeUndefined();

    const specView = projectCampaignForRole(camp, 'spectator');
    expect(specView.channels.every((c) => c.kind === 'main')).toBe(true);
    expect(specView.agents.every((a) => a.workspaceFiles.length === 0)).toBe(true);

    const kpView = projectCampaignForRole(camp, 'human_kp');
    expect(kpView.channels.some((c) => c.id === 'dm-kp-ai1')).toBe(true);
    expect(kpView.lore.some((l) => l.layer === 'L4_kp_secret')).toBe(true);
    expect(
      kpView.tableMessages.find((m) => m.id === 'msg-secret-verdict')?.roll?.kpOnlyVerdict
    ).toContain('极难成功');

    // Agent trace role gate
    expect(canReceiveAgentTrace(camp, 'kp-core', 'human_pl')).toBe(false);
    expect(canReceiveAgentTrace(camp, 'kp-core', 'spectator')).toBe(false);
    expect(canReceiveAgentTrace(camp, 'pl-ai-1', 'human_pl')).toBe(false);
    expect(canReceiveAgentTrace(camp, 'kp-core', 'human_kp')).toBe(true);
    expect(canReceiveAgentTrace(camp, 'pl-human', 'human_pl')).toBe(true);

    // Exporter redaction: screenplay must never contain ephemeralDirection; full_md for human_pl redacts KP secrets
    const screenplay = exportCampaignLog(camp, 'screenplay', 'human_kp');
    expect(screenplay.content).not.toContain('AI 队友私有导演意图');
    const plFull = exportCampaignLog(camp, 'full_md', 'human_pl');
    expect(plFull.content).not.toContain('绝密私聊真相');
    expect(plFull.content).not.toContain('极难成功');
    expect(plFull.content).not.toContain('AI 队友私有导演意图');
  });

  test('Hindsight resolveOperationBank strictly enforces declared banks allowlist and read/write ACL', () => {
    const config = {
      banks: [
        {
          id: 'player-private',
          alias: 'project',
          enabled: true,
          access: 'read-write',
          bankId: 'trpg-camp-pl-azhe',
        },
        {
          id: 'campaign-public',
          alias: 'user',
          enabled: true,
          access: 'read',
          bankId: 'trpg-camp-public',
        },
      ],
    } as unknown as ResolvedConfig;

    // Own private bank: read & write allowed
    expect(
      resolveOperationBank({
        requestedBank: 'trpg-camp-pl-azhe',
        config,
        projectBankId: 'trpg-camp-pl-azhe',
        mode: 'read',
      })
    ).toBe('trpg-camp-pl-azhe');
    expect(
      resolveOperationBank({
        requestedBank: 'trpg-camp-pl-azhe',
        config,
        projectBankId: 'trpg-camp-pl-azhe',
        mode: 'write',
      })
    ).toBe('trpg-camp-pl-azhe');

    // Shared public bank: read allowed, write FORBIDDEN!
    expect(
      resolveOperationBank({
        requestedBank: 'trpg-camp-public',
        config,
        projectBankId: 'trpg-camp-pl-azhe',
        mode: 'read',
      })
    ).toBe('trpg-camp-public');
    expect(() =>
      resolveOperationBank({
        requestedBank: 'trpg-camp-public',
        config,
        projectBankId: 'trpg-camp-pl-azhe',
        mode: 'write',
      })
    ).toThrow(/read-only/i);

    // Foreign / KP private bank: BOTH read and write FORBIDDEN!
    expect(() =>
      resolveOperationBank({
        requestedBank: 'trpg-camp-kp-core',
        config,
        projectBankId: 'trpg-camp-pl-azhe',
        mode: 'read',
      })
    ).toThrow(/access denied|authorized banks/i);
    expect(() =>
      resolveOperationBank({
        requestedBank: 'trpg-camp-pl-xiaoman',
        config,
        projectBankId: 'trpg-camp-pl-azhe',
        mode: 'write',
      })
    ).toThrow(/access denied|authorized banks/i);
  });
});
