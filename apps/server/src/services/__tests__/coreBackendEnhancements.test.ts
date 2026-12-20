import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import { PiPuppetHub } from '../../engine/piPuppetHub';
import { PiSessionHub } from '../../engine/piSessionHub';
import { handleCampaignRoutes } from '../../routes/campaignRoutes';
import { handleEntityRoutes } from '../../routes/entityRoutes';
import { handleStageRoutes } from '../../routes/stageRoutes';
import { handleTableRoutes } from '../../routes/tableRoutes';
import { handleWorldBoxRoutes } from '../../routes/worldBoxRoutes';
import type { CampaignSnapshot, LiveTextStreamEvent, StageEntry, TableMessage } from '../../types';
import { DEFAULT_CANGMING_EXTERNAL_BLUEPRINT } from '../../worldbox/blueprint';
import { isWorldBoxEnabled } from '../../worldbox/types';
import type { ServerContext } from '../context';
import { RealtimeHub } from '../realtimeHub';
import { StageOrchestrator } from '../stageOrchestrator';
import { StickerService } from '../stickerService';
import { TableOrchestrator } from '../tableOrchestrator';
import { createTurnQueue } from '../turnQueue';
import { canReceiveTextStream, projectCampaignForRole } from '../visibilityProjection';
import { WorldBoxService } from '../worldBoxService';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCampaignDir(prefix: string, title = '核心后端测试战役'): string {
  const dir = makeTempDir(prefix);
  initCampaignDirectory(dir, { title, template: 'blank' });
  return dir;
}

const origEnableWorldBox = process.env.TTTRPGE_ENABLE_WORLDBOX;
const origWidgetTemplatesDir = process.env.TTTRPGE_WIDGET_TEMPLATES_DIR;

afterEach(() => {
  if (origEnableWorldBox === undefined) delete process.env.TTTRPGE_ENABLE_WORLDBOX;
  else process.env.TTTRPGE_ENABLE_WORLDBOX = origEnableWorldBox;

  if (origWidgetTemplatesDir === undefined) delete process.env.TTTRPGE_WIDGET_TEMPLATES_DIR;
  else process.env.TTTRPGE_WIDGET_TEMPLATES_DIR = origWidgetTemplatesDir;

  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Task 1: WorldBox Feature Gate, Hardcoded Path Cleanup & Tool Registration', () => {
  it('defaults isWorldBoxEnabled() to false, removes private host paths, and hides worldBox from API/WS/Agent tools when disabled', async () => {
    delete process.env.TTTRPGE_ENABLE_WORLDBOX;
    expect(isWorldBoxEnabled()).toBe(false);
    expect(DEFAULT_CANGMING_EXTERNAL_BLUEPRINT).not.toContain('dbydd');
    expect(DEFAULT_CANGMING_EXTERNAL_BLUEPRINT).toBe('worldbox/blueprint.json');

    process.env.TTTRPGE_ENABLE_WORLDBOX = '1';
    expect(isWorldBoxEnabled()).toBe(true);
    delete process.env.TTTRPGE_ENABLE_WORLDBOX;

    const dir = makeCampaignDir('tttrpge-wb-gate-');
    const projects = new ProjectManager({ projectDir: dir });
    const store = projects.getStore();
    const camp = store.load();
    // Configure KP & AI PL with non-demo live config so PiSessionHub builds warm sessions
    for (const ag of camp.agents) {
      if (ag.kind !== 'human_pl') {
        ag.llmConfig.mode = 'openai_live';
        ag.llmConfig.baseUrl = 'http://127.0.0.1:9999/v1';
        ag.llmConfig.model = 'mock-model';
      }
    }
    store.save(camp);

    const piPuppetHub = new PiPuppetHub({
      getStore: (id) => projects.getStore(id),
      loadCampaign: (id) => projects.getStore(id).load(),
    });
    const realtime = new RealtimeHub({ projects, piPuppetHub }); // worldBox intentionally undefined

    // 1. RealtimeHub payload omits worldBox when disabled
    expect(realtime.buildPayload('human_kp').campaign.worldBox).toBeUndefined();
    expect(realtime.buildPayload('human_pl').campaign.worldBox).toBeUndefined();

    // 2. /api/worldbox returns 503 when disabled
    const wbCtx = { projects, realtime } as unknown as ServerContext;
    const wbReq = new Request('http://127.0.0.1/api/worldbox?role=human_kp');
    const wbRes = await handleWorldBoxRoutes(wbReq, new URL(wbReq.url), wbCtx);
    expect(wbRes?.status).toBe(503);

    // 3. PiSessionHub omits kp_worldbox & pl_worldbox_chronicle when host.worldBox is undefined
    const piHubDisabled = new PiSessionHub({
      getStore: (id) => projects.getStore(id),
      loadCampaign: (id) => projects.getStore(id).load(),
      saveCampaign: (_id, c) => projects.getStore().save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      createPendingCheckCards: async () => ({ batchId: 'b', messages: [] }),
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: ['ok'], modelUsed: 'mock', triggeredLoreIds: [] }),
      // worldBox omitted
    });

    try {
      const kp = camp.agents.find((a) => a.kind === 'kp')!;
      const aiPl = camp.agents.find((a) => a.kind === 'ai_pl')!;
      await piHubDisabled.getOrCreateSession(camp.id, kp.id);
      await piHubDisabled.getOrCreateSession(camp.id, aiPl.id);
      const capsDisabled = piHubDisabled.inspectCapabilities(camp.id);
      const kpToolsDisabled = capsDisabled.find((c) => c.agentId === kp.id)?.activeTools || [];
      const plToolsDisabled = capsDisabled.find((c) => c.agentId === aiPl.id)?.activeTools || [];
      expect(kpToolsDisabled).not.toContain('kp_worldbox');
      expect(plToolsDisabled).not.toContain('pl_worldbox_chronicle');
    } finally {
      piHubDisabled.disposeProject(camp.id);
    }

    // 4. When host.worldBox IS injected, tools are registered properly
    const worldBox = new WorldBoxService({
      resolveProjectDir: (id) => projects.getStore(id).getProjectDir(),
    });
    const piHubEnabled = new PiSessionHub({
      getStore: (id) => projects.getStore(id),
      loadCampaign: (id) => projects.getStore(id).load(),
      saveCampaign: (_id, c) => projects.getStore().save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      createPendingCheckCards: async () => ({ batchId: 'b', messages: [] }),
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: ['ok'], modelUsed: 'mock', triggeredLoreIds: [] }),
      worldBox,
    });

    try {
      const kp = camp.agents.find((a) => a.kind === 'kp')!;
      const aiPl = camp.agents.find((a) => a.kind === 'ai_pl')!;
      await piHubEnabled.getOrCreateSession(camp.id, kp.id);
      await piHubEnabled.getOrCreateSession(camp.id, aiPl.id);
      const capsEnabled = piHubEnabled.inspectCapabilities(camp.id);
      const kpToolsEnabled = capsEnabled.find((c) => c.agentId === kp.id)?.activeTools || [];
      const plToolsEnabled = capsEnabled.find((c) => c.agentId === aiPl.id)?.activeTools || [];
      expect(kpToolsEnabled).toContain('kp_worldbox');
      expect(plToolsEnabled).toContain('pl_worldbox_chronicle');
    } finally {
      piHubEnabled.disposeProject(camp.id);
    }
  });
});

describe('Task 2: WebSocket Live Text Streaming & Visibility Firewall', () => {
  it('enforces table channel and stage split-party visibility on broadcastTextStream', () => {
    const dir = makeCampaignDir('tttrpge-stream-');
    const projects = new ProjectManager({ projectDir: dir });
    const store = projects.getStore();
    const camp = store.load();
    const human = camp.agents.find((a) => a.kind === 'human_pl')!;
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const aiPl = camp.agents.find((a) => a.kind === 'ai_pl')!;
    const humanPuppetId = human.boundPuppetId;
    const otherPuppet = camp.puppets.find((p) => p.id !== humanPuppetId)!;

    camp.channels.push(
      {
        id: 'dm-test-kp-ai',
        name: '私聊 · KP&AI',
        kind: 'dm',
        memberIds: [kp.id, aiPl.id],
        createdBy: kp.id,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'dm-test-kp-human',
        name: '私聊 · KP&Human',
        kind: 'dm',
        memberIds: [kp.id, human.id],
        createdBy: kp.id,
        createdAt: new Date().toISOString(),
      }
    );
    store.save(camp);

    const piPuppetHub = new PiPuppetHub({
      getStore: (id) => projects.getStore(id),
      loadCampaign: (id) => projects.getStore(id).load(),
    });
    const realtime = new RealtimeHub({ projects, piPuppetHub });

    const sentKp: string[] = [];
    const sentPl: string[] = [];
    const sentSpec: string[] = [];
    realtime.addClient({ send: (d: string) => sentKp.push(d) } as never, 'human_kp');
    realtime.addClient({ send: (d: string) => sentPl.push(d) } as never, 'human_pl');
    realtime.addClient({ send: (d: string) => sentSpec.push(d) } as never, 'spectator');

    const privateTableEvent: LiveTextStreamEvent = {
      streamType: 'table',
      streamId: 'tbl-1',
      channelId: 'dm-test-kp-ai',
      speakerId: kp.id,
      speakerName: kp.name,
      speakerKind: 'kp',
      fullText: '绝密私聊内容',
      done: false,
      timestamp: new Date().toISOString(),
    };
    expect(canReceiveTextStream(camp, privateTableEvent, 'human_kp')).toBe(true);
    expect(canReceiveTextStream(camp, privateTableEvent, 'human_pl')).toBe(false);
    expect(canReceiveTextStream(camp, privateTableEvent, 'spectator')).toBe(false);
    realtime.broadcastTextStream(camp, privateTableEvent);
    expect(sentKp.length).toBe(1);
    expect(sentPl.length).toBe(0);
    expect(sentSpec.length).toBe(0);

    const humanDmEvent: LiveTextStreamEvent = {
      ...privateTableEvent,
      streamId: 'tbl-2',
      channelId: 'dm-test-kp-human',
    };
    realtime.broadcastTextStream(camp, humanDmEvent);
    expect(sentKp.length).toBe(2);
    expect(sentPl.length).toBe(1);
    expect(sentSpec.length).toBe(0);

    const splitStageHiddenFromHuman: LiveTextStreamEvent = {
      streamType: 'stage',
      streamId: 'stg-1',
      speakerId: otherPuppet.id,
      speakerName: otherPuppet.name,
      speakerKind: 'pc',
      presentPuppetIds: [otherPuppet.id],
      fullText: '另一分队的独角戏',
      done: false,
      timestamp: new Date().toISOString(),
    };
    realtime.broadcastTextStream(camp, splitStageHiddenFromHuman);
    expect(sentKp.length).toBe(3);
    expect(sentPl.length).toBe(1); // blocked!
    expect(sentSpec.length).toBe(1); // spectators see all stage

    const splitStageVisibleToHuman: LiveTextStreamEvent = {
      ...splitStageHiddenFromHuman,
      streamId: 'stg-2',
      presentPuppetIds: [humanPuppetId],
      done: true,
    };
    realtime.broadcastTextStream(camp, splitStageVisibleToHuman);
    expect(sentKp.length).toBe(4);
    expect(sentPl.length).toBe(2);
    expect(sentSpec.length).toBe(2);
    const parsed = JSON.parse(sentPl[1]) as { type: string; event: LiveTextStreamEvent };
    expect(parsed.type).toBe('text_stream');
    expect(parsed.event.done).toBe(true);
  });

  it('streams post_table_message and kp_narrate toolcall deltas from PiSessionHub and always emits done:true on finish', async () => {
    const dir = makeCampaignDir('tttrpge-pihub-stream-');
    const projects = new ProjectManager({ projectDir: dir });
    const store = projects.getStore();
    const camp = store.load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    kp.llmConfig.mode = 'openai_live';
    kp.llmConfig.baseUrl = 'http://127.0.0.1:9999/v1';
    kp.llmConfig.model = 'mock-model';
    store.save(camp);

    const emitted: LiveTextStreamEvent[] = [];
    const piHub = new PiSessionHub({
      getStore: (id) => projects.getStore(id),
      loadCampaign: (id) => projects.getStore(id).load(),
      saveCampaign: (_id, c) => projects.getStore().save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      broadcastTextStream: (_camp, ev) => emitted.push(ev),
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      createPendingCheckCards: async () => ({ batchId: 'b', messages: [] }),
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: ['ok'], modelUsed: 'mock', triggeredLoreIds: [] }),
    });

    try {
      await piHub.getOrCreateSession(camp.id, kp.id);
      const internal = piHub as unknown as {
        sessions: Map<string, unknown>;
        handleSessionEvent: (managed: unknown, ev: unknown) => void;
      };
      const managed = internal.sessions.get(`${camp.id}:${kp.id}`);
      expect(managed).toBeTruthy();

      // Simulate streaming kp_narrate toolcall_delta followed by tool_execution_end
      internal.handleSessionEvent(managed, {
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_delta',
          contentIndex: 0,
          delta: '{"narration":"暮色渐沉"}',
          partial: {
            content: [{ type: 'toolCall', name: 'kp_narrate', arguments: { narration: '暮色渐沉' } }],
          },
        },
      });
      internal.handleSessionEvent(managed, {
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          contentIndex: 0,
          partial: {
            content: [
              {
                type: 'toolCall',
                name: 'kp_narrate',
                arguments: { narration: '暮色渐沉，孤灯微明。' },
              },
            ],
          },
        },
      });
      internal.handleSessionEvent(managed, {
        type: 'tool_execution_end',
        toolName: 'kp_narrate',
        isError: false,
        result: {},
      });

      expect(emitted.length).toBeGreaterThanOrEqual(2);
      expect(emitted[0].streamType).toBe('stage');
      expect(emitted[0].speakerKind).toBe('narrator');
      expect(emitted[0].done).toBe(false);
      expect(emitted[emitted.length - 1].done).toBe(true);
      expect(emitted[emitted.length - 1].fullText).toBe('暮色渐沉，孤灯微明。');
    } finally {
      piHub.disposeProject(camp.id);
    }
  });
});

describe('Task 3: Stage & Table Inline Edit / Delete / Truncate + Human Preemption', () => {
  it('supports inline edit, single delete, truncate, RBAC, and revision sync on Stage entries', async () => {
    const dir = makeCampaignDir('tttrpge-stage-edit-');
    const projects = new ProjectManager({ projectDir: dir });
    const store = projects.getStore();
    const camp = store.load();
    const human = camp.agents.find((a) => a.kind === 'human_pl')!;
    const humanPuppet = camp.puppets.find((p) => p.id === human.boundPuppetId)!;
    const otherPuppet = camp.puppets.find((p) => p.id !== humanPuppet.id)!;

    const e1: StageEntry = {
      id: 'stg-1',
      speakerId: 'kp-core',
      speakerName: '旁白 · KP',
      speakerKind: 'narrator',
      timestamp: '20:00',
      swipes: ['第一段旁白'],
      activeSwipe: 0,
      triggeredLoreIds: [],
      modelUsed: 'test',
      location: camp.currentLocation,
    };
    const e2: StageEntry = {
      id: 'stg-2',
      speakerId: humanPuppet.id,
      speakerName: humanPuppet.name,
      speakerKind: 'pc',
      timestamp: '20:01',
      swipes: ['玩家角色原台词'],
      activeSwipe: 0,
      triggeredLoreIds: [],
      modelUsed: 'test',
      location: camp.currentLocation,
    };
    const e3: StageEntry = {
      id: 'stg-3',
      speakerId: otherPuppet.id,
      speakerName: otherPuppet.name,
      speakerKind: 'pc',
      timestamp: '20:02',
      swipes: ['同伴台词'],
      activeSwipe: 0,
      triggeredLoreIds: [],
      modelUsed: 'test',
      location: camp.currentLocation,
    };
    camp.stageEntries = [e1, e2, e3];
    store.save(camp);

    const puppetRevisions: string[] = [];
    const agentRevisions: string[] = [];
    const realtime = new RealtimeHub({
      projects,
      piPuppetHub: { syncPuppetStateHooks: async () => 0 } as never,
    });
    const ctx = {
      projects,
      realtime,
      piPuppetHub: {
        injectStageRevision: async (_pid: string, entry: StageEntry) => {
          puppetRevisions.push(`${entry.id}:${entry.swipes[entry.activeSwipe]}`);
        },
      },
      piHub: {
        injectStageRevisionToAll: async (_pid: string, entry: StageEntry) => {
          agentRevisions.push(`${entry.id}:${entry.swipes[entry.activeSwipe]}`);
        },
      },
    } as unknown as ServerContext;

    // Spectator blocked
    const specReq = new Request('http://127.0.0.1/api/stage/entries/stg-2?role=spectator', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '篡改' }),
    });
    expect((await handleStageRoutes(specReq, new URL(specReq.url), ctx))?.status).toBe(403);

    // human_pl cannot edit another puppet's entry
    const plEditOther = new Request('http://127.0.0.1/api/stage/entries/stg-3?role=human_pl', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '越权编辑' }),
    });
    expect((await handleStageRoutes(plEditOther, new URL(plEditOther.url), ctx))?.status).toBe(403);

    // human_pl CAN edit own bound puppet's entry and triggers revision sync
    const plEditOwn = new Request('http://127.0.0.1/api/stage/entries/stg-2?role=human_pl', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '修订后的精准台词' }),
    });
    const editRes = await handleStageRoutes(plEditOwn, new URL(plEditOwn.url), ctx);
    expect(editRes?.status).toBe(200);
    expect(store.load().stageEntries[1].swipes[0]).toBe('修订后的精准台词');
    expect(puppetRevisions).toEqual(['stg-2:修订后的精准台词']);
    expect(agentRevisions).toEqual(['stg-2:修订后的精准台词']);

    // human_kp truncates from stg-2 -> deletes stg-2 and stg-3, preserves stg-1
    const truncReq = new Request(
      'http://127.0.0.1/api/stage/entries/stg-2?role=human_kp&mode=truncate',
      { method: 'DELETE' }
    );
    const truncRes = await handleStageRoutes(truncReq, new URL(truncReq.url), ctx);
    expect(truncRes?.status).toBe(200);
    const truncBody = (await truncRes!.json()) as { deletedIds: string[]; campaign: CampaignSnapshot };
    expect(truncBody.deletedIds).toEqual(['stg-2', 'stg-3']);
    expect(store.load().stageEntries.map((e) => e.id)).toEqual(['stg-1']);
  });

  it('supports table message edit/delete/truncate (same-channel only) and human typing preemption', async () => {
    const dir = makeCampaignDir('tttrpge-table-edit-');
    const projects = new ProjectManager({ projectDir: dir });
    const store = projects.getStore();
    const camp = store.load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const aiPl = camp.agents.find((a) => a.kind === 'ai_pl')!;
    const human = camp.agents.find((a) => a.kind === 'human_pl')!;

    camp.channels.push({
      id: 'dm-secret',
      name: '私聊 · KP&AI',
      kind: 'dm',
      memberIds: [kp.id, aiPl.id],
      createdBy: kp.id,
      createdAt: new Date().toISOString(),
    });
    const msgs: TableMessage[] = [
      { id: 'm1', channel: 'main', authorId: human.id, authorName: human.name, authorKind: 'human_pl', timestamp: '20:00', body: '主桌 1' },
      { id: 'm2', channel: 'main', authorId: kp.id, authorName: kp.name, authorKind: 'kp', timestamp: '20:01', body: '主桌 2' },
      { id: 'm3', channel: 'dm-secret', authorId: kp.id, authorName: kp.name, authorKind: 'kp', timestamp: '20:02', body: '私聊 1' },
      { id: 'm4', channel: 'main', authorId: aiPl.id, authorName: aiPl.name, authorKind: 'ai_pl', timestamp: '20:03', body: '主桌 3' },
    ];
    camp.tableMessages = msgs;
    store.save(camp);

    const piPuppetHub = new PiPuppetHub({
      getStore: (id) => projects.getStore(id),
      loadCampaign: (id) => projects.getStore(id).load(),
    });
    const realtime = new RealtimeHub({ projects, piPuppetHub });
    const stickers = new StickerService(makeTempDir('stickers-'));
    const stage = new StageOrchestrator({
      projects,
      realtime,
      piPuppetHub,
      injectStageEventToAll: async () => {},
    });
    const table = new TableOrchestrator({
      realtime,
      stickers,
      piPuppetHub,
      piHub: {} as never,
      stage,
    });
    const ctx = { projects, realtime, table, piHub: { injectTableMessageToPeers: async () => {} } } as unknown as ServerContext;

    // human_pl cannot edit private channel message
    const plSecretPatch = new Request('http://127.0.0.1/api/table/messages/m3?role=human_pl', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: '偷改私聊' }),
    });
    expect((await handleTableRoutes(plSecretPatch, new URL(plSecretPatch.url), ctx))?.status).toBe(403);

    // Edit main message
    const editMain = new Request('http://127.0.0.1/api/table/messages/m2?role=human_pl', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: '主桌 2 · 已编辑' }),
    });
    expect((await handleTableRoutes(editMain, new URL(editMain.url), ctx))?.status).toBe(200);
    expect(store.load().tableMessages.find((m) => m.id === 'm2')?.body).toBe('主桌 2 · 已编辑');

    // Truncate from m2 in main -> deletes m2 and m4, keeps m1 AND dm-secret m3!
    const truncMain = new Request('http://127.0.0.1/api/table/messages/m2?role=human_pl&mode=truncate', {
      method: 'DELETE',
    });
    const truncRes = await handleTableRoutes(truncMain, new URL(truncMain.url), ctx);
    expect(truncRes?.status).toBe(200);
    const truncData = (await truncRes!.json()) as { deletedIds: string[] };
    expect(truncData.deletedIds).toEqual(['m2', 'm4']);
    expect(store.load().tableMessages.map((m) => m.id)).toEqual(['m1', 'm3']);

    // Human preemption stops free chat loop immediately before waking any AI
    const preemptReq = new Request('http://127.0.0.1/api/table/preempt?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: 'main' }),
    });
    const preemptRes = await handleTableRoutes(preemptReq, new URL(preemptReq.url), ctx);
    expect(preemptRes?.status).toBe(200);
    expect(table.isHumanPreempted(camp.id, 'main')).toBe(true);

    const liveCamp = store.load();
    const mainCh = liveCamp.channels.find((c) => c.id === 'main')!;
    const completed = await table.runFreeChatLoop({
      store,
      camp: liveCamp,
      channelObj: mainCh,
      eligibleAll: liveCamp.agents.filter((a) => a.kind !== 'human_pl'),
      maxTurns: 3,
    });
    expect(completed).toBe(0);

    // Sending a message clears the preemption window
    const sendReq = new Request('http://127.0.0.1/api/table/message?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '我打完字发出来了', channel: 'main', asRole: 'human_pl', aiPaused: true }),
    });
    expect((await handleTableRoutes(sendReq, new URL(sendReq.url), ctx))?.status).toBe(200);
    expect(table.isHumanPreempted(camp.id, 'main')).toBe(false);
  });
});

describe('Task 4: Split-Party Scene Presence Firewall', () => {
  it('isolates stage entries, puppet reactions, and role projections when camp.presentPuppetIds is active', async () => {
    const dir = makeCampaignDir('tttrpge-split-party-');
    const projects = new ProjectManager({ projectDir: dir });
    const store = projects.getStore();
    const camp = store.load();
    const human = camp.agents.find((a) => a.kind === 'human_pl')!;
    const humanPuppet = camp.puppets.find((p) => p.id === human.boundPuppetId)!;
    const otherPuppet = camp.puppets.find((p) => p.id !== humanPuppet.id)!;

    const piPuppetHub = new PiPuppetHub({
      getStore: (id) => projects.getStore(id),
      loadCampaign: (id) => projects.getStore(id).load(),
    });
    const realtime = new RealtimeHub({ projects, piPuppetHub });
    const stage = new StageOrchestrator({
      projects,
      realtime,
      piPuppetHub,
      injectStageEventToAll: async () => {},
    });
    const ctx = { projects, realtime, stage, piPuppetHub } as unknown as ServerContext;

    // Non-KP forbidden from /api/stage/scene
    const plSceneReq = new Request('http://127.0.0.1/api/stage/scene?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: '密室', presentPuppetIds: [otherPuppet.id] }),
    });
    expect((await handleStageRoutes(plSceneReq, new URL(plSceneReq.url), ctx))?.status).toBe(403);

    // KP switches scene to split-party with ONLY otherPuppet present
    const kpSceneReq = new Request('http://127.0.0.1/api/stage/scene?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        location: '地下密室',
        currentTime: '22:15',
        presentPuppetIds: [otherPuppet.id],
      }),
    });
    const sceneRes = await handleStageRoutes(kpSceneReq, new URL(kpSceneReq.url), ctx);
    expect(sceneRes?.status).toBe(200);

    // Verify persistence in project.json
    const reloaded = store.load();
    expect(reloaded.currentLocation).toBe('地下密室');
    expect(reloaded.currentTime).toBe('22:15');
    expect(reloaded.presentPuppetIds).toEqual([otherPuppet.id]);

    // Publish stage entry -> auto-inherits presentPuppetIds and persists to SQLite
    await stage.publishStageEntry({
      camp: reloaded,
      entry: {
        id: 'stg-secret-room',
        speakerId: 'kp-core',
        speakerName: '旁白 · KP',
        speakerKind: 'narrator',
        timestamp: '22:15',
        swipes: ['只有密室里的同伴听见了机关开启的声音。'],
        activeSwipe: 0,
        triggeredLoreIds: [],
        modelUsed: 'test',
        location: '地下密室',
      },
    });
    const persisted = store.load();
    const secretEntry = persisted.stageEntries.find((e) => e.id === 'stg-secret-room');
    expect(secretEntry?.presentPuppetIds).toEqual([otherPuppet.id]);

    // Role projection hides secret split-party entry from human_pl, keeps it for human_kp & spectator
    const plView = projectCampaignForRole(persisted, 'human_pl');
    const kpView = projectCampaignForRole(persisted, 'human_kp');
    const specView = projectCampaignForRole(persisted, 'spectator');
    expect(plView.stageEntries.some((e) => e.id === 'stg-secret-room')).toBe(false);
    expect(kpView.stageEntries.some((e) => e.id === 'stg-secret-room')).toBe(true);
    expect(specView.stageEntries.some((e) => e.id === 'stg-secret-room')).toBe(true);

    // Triggering puppet reactions schedules ONLY present puppet (otherPuppet), NEVER absent humanPuppet
    const reacted = await stage.triggerStagePuppetReactions({
      camp: persisted,
      narrationSummary: '密室机关开启',
      maxPuppets: 4,
      respectManualMode: false,
    });
    expect(reacted).toEqual([otherPuppet.name]);

    // KP restores full-party scene by passing presentPuppetIds: null
    const restoreReq = new Request('http://127.0.0.1/api/stage/scene?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: '大堂汇合', presentPuppetIds: null }),
    });
    expect((await handleStageRoutes(restoreReq, new URL(restoreReq.url), ctx))?.status).toBe(200);
    expect(store.load().presentPuppetIds).toBeUndefined();
  });
});

describe('Task 5: UI Preferences, Cross-Campaign Custom Widget Templates & Widget Self-Heal', () => {
  it('reads/writes normalized per-role /api/ui/preferences and excludes ui-preferences.json from checkpoints', async () => {
    const dir = makeCampaignDir('tttrpge-uiprefs-');
    const projects = new ProjectManager({ projectDir: dir });
    const store = projects.getStore();
    const ctx = { projects } as unknown as ServerContext;

    // Default GET returns Liquid Glass defaults
    const getDefault = await handleCampaignRoutes(
      new Request('http://127.0.0.1/api/ui/preferences', {
        headers: { 'X-TTTRPGE-Role': 'human_pl' },
      }),
      new URL('http://127.0.0.1/api/ui/preferences'),
      ctx
    );
    expect(getDefault?.status).toBe(200);
    const defaultData = (await getDefault!.json()) as { preferences: Record<string, unknown> };
    expect(defaultData.preferences).toEqual({
      motion: 'system',
      glass: 'regular',
      foregroundOpacity: 0.48,
      ambient: 'abyss',
      specular: true,
      swipeNavigation: true,
      haptics: true,
      purePlLock: false,
    });

    // Save checkpoint BEFORE modifying ui-preferences.json
    const ckpt = store.saveCheckpoint(store.load(), 'before-ui-prefs');

    // PUT with out-of-range opacity, invalid enum, unknown key, and purePlLock: true
    const putPl = await handleCampaignRoutes(
      new Request('http://127.0.0.1/api/ui/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-TTTRPGE-Role': 'human_pl' },
        body: JSON.stringify({
          preferences: {
            motion: 'reduced',
            glass: 'frosted',
            foregroundOpacity: 9.99,
            ambient: 'invalid_theme',
            specular: false,
            swipeNavigation: false,
            haptics: true,
            purePlLock: true,
            hackedExtraKey: 'should-be-dropped',
          },
        }),
      }),
      new URL('http://127.0.0.1/api/ui/preferences'),
      ctx
    );
    expect(putPl?.status).toBe(200);
    const putData = (await putPl!.json()) as { preferences: Record<string, unknown> };
    expect(putData.preferences).toEqual({
      motion: 'reduced',
      glass: 'frosted',
      foregroundOpacity: 0.95,
      ambient: 'abyss',
      specular: false,
      swipeNavigation: false,
      haptics: true,
      purePlLock: true,
    });
    expect('hackedExtraKey' in putData.preferences).toBe(false);

    // human_kp still gets independent defaults
    const getKp = await handleCampaignRoutes(
      new Request('http://127.0.0.1/api/ui/preferences', {
        headers: { 'X-TTTRPGE-Role': 'human_kp' },
      }),
      new URL('http://127.0.0.1/api/ui/preferences'),
      ctx
    );
    const kpData = (await getKp!.json()) as { preferences: Record<string, unknown> };
    expect(kpData.preferences.purePlLock).toBe(false);
    expect(kpData.preferences.glass).toBe('regular');

    // Restoring campaign checkpoint MUST NOT revert or delete ui-preferences.json
    store.restoreCheckpoint(ckpt.id);
    const afterRestore = await handleCampaignRoutes(
      new Request('http://127.0.0.1/api/ui/preferences', {
        headers: { 'X-TTTRPGE-Role': 'human_pl' },
      }),
      new URL('http://127.0.0.1/api/ui/preferences'),
      ctx
    );
    const afterRestoreData = (await afterRestore!.json()) as { preferences: Record<string, unknown> };
    expect(afterRestoreData.preferences.purePlLock).toBe(true);
    expect(afterRestoreData.preferences.glass).toBe('frosted');
  });

  it('saves, lists, cross-campaign installs, and deletes custom widget templates, and queues widget auto-heal', async () => {
    const sharedTplDir = makeTempDir('tttrpge-widget-tpls-');
    process.env.TTTRPGE_WIDGET_TEMPLATES_DIR = sharedTplDir;

    const dirA = makeCampaignDir('tttrpge-tpl-a-', '战役 A');
    const dirB = makeCampaignDir('tttrpge-tpl-b-', '战役 B');
    const projectsA = new ProjectManager({ projectDir: dirA });
    const projectsB = new ProjectManager({ projectDir: dirB });

    const storeA = projectsA.getStore();
    const campA = storeA.load();
    campA.widgets.push({
      id: 'san-tracker',
      title: '克苏鲁理智追踪器',
      author: 'KP',
      description: '跨团复用 SAN 面板',
      html: '<!doctype html><html><head><title>克苏鲁理智追踪器</title></head><body><script>window.parent.postMessage({source:"tttrpge-widget"},"*");</script></body></html>',
    });
    campA.activeWidgetId = 'san-tracker';
    // Make KP live mode to verify runAgentTurn invocation during /heal
    const kpA = campA.agents.find((a) => a.kind === 'kp')!;
    kpA.llmConfig.mode = 'openai_live';
    storeA.save(campA);

    const healCalls: Array<{ agentId: string; customType: string; content: string }> = [];
    const turns = createTurnQueue(() => {});
    const realtimeA = new RealtimeHub({
      projects: projectsA,
      piPuppetHub: { syncPuppetStateHooks: async () => 0 } as never,
    });
    const ctxA = {
      projects: projectsA,
      realtime: realtimeA,
      turns,
      piHub: {
        runAgentTurn: async (p: { agentId: string; customType: string; content: string }) => {
          healCalls.push(p);
          return { postedMessageIds: [], failed: false };
        },
      },
    } as unknown as ServerContext;

    // 1. Save campaign A's mounted widget as a cross-campaign custom template
    const saveTplReq = new Request('http://127.0.0.1/api/widget-templates?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ widgetId: 'san-tracker', id: 'san-tracker-tpl' }),
    });
    const saveTplRes = await handleEntityRoutes(saveTplReq, new URL(saveTplReq.url), ctxA);
    expect(saveTplRes?.status).toBe(200);
    const saveTplBody = (await saveTplRes!.json()) as {
      template: { id: string; isCustomTemplate?: boolean };
      templates: Array<{ id: string; isCustomTemplate?: boolean }>;
    };
    expect(saveTplBody.template.id).toBe('san-tracker-tpl');
    expect(saveTplBody.template.isCustomTemplate).toBe(true);
    expect(saveTplBody.templates.length).toBe(7); // 6 builtin + 1 custom

    // 2. Campaign B sees the custom template and can install it directly!
    const realtimeB = new RealtimeHub({
      projects: projectsB,
      piPuppetHub: { syncPuppetStateHooks: async () => 0 } as never,
    });
    const ctxB = { projects: projectsB, realtime: realtimeB } as unknown as ServerContext;

    const listBRes = await handleEntityRoutes(
      new Request('http://127.0.0.1/api/widget-templates'),
      new URL('http://127.0.0.1/api/widget-templates'),
      ctxB
    );
    const listBBody = (await listBRes!.json()) as {
      templates: Array<{ id: string; isCustomTemplate?: boolean }>;
    };
    expect(listBBody.templates.some((t) => t.id === 'san-tracker-tpl' && t.isCustomTemplate)).toBe(true);

    const installBReq = new Request('http://127.0.0.1/api/widgets/install-template?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'san-tracker-tpl' }),
    });
    const installBRes = await handleEntityRoutes(installBReq, new URL(installBReq.url), ctxB);
    expect(installBRes?.status).toBe(200);
    expect(projectsB.getStore().load().widgets.some((w) => w.title === '克苏鲁理智追踪器')).toBe(true);

    // 3. Builtin templates cannot be deleted; custom template CAN be deleted
    const delBuiltinReq = new Request('http://127.0.0.1/api/widget-templates/rules-ledger?role=human_kp', {
      method: 'DELETE',
    });
    expect((await handleEntityRoutes(delBuiltinReq, new URL(delBuiltinReq.url), ctxA))?.status).toBe(400);

    const delCustomReq = new Request('http://127.0.0.1/api/widget-templates/san-tracker-tpl?role=human_kp', {
      method: 'DELETE',
    });
    const delCustomRes = await handleEntityRoutes(delCustomReq, new URL(delCustomReq.url), ctxA);
    expect(delCustomRes?.status).toBe(200);
    const afterDel = (await delCustomRes!.json()) as { templates: Array<{ id: string }> };
    expect(afterDel.templates.length).toBe(6);

    // 4. POST /api/widgets/:id/heal queues KP repair turn with file path & error stack
    const healReq = new Request('http://127.0.0.1/api/widgets/san-tracker/heal?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        error: 'ReferenceError: renderSanBar is not defined',
        stack: 'at HTMLButtonElement.onclick (san-tracker.html:42:5)',
        line: 42,
      }),
    });
    const healRes = await handleEntityRoutes(healReq, new URL(healReq.url), ctxA);
    expect(healRes?.status).toBe(200);
    const healJson = (await healRes!.json()) as { queued: boolean; widgetId: string; filePath: string };
    expect(healJson.queued).toBe(true);
    expect(healJson.widgetId).toBe('san-tracker');
    expect(healJson.filePath).toBe('widgets/san-tracker.html');

    // Wait for serial turnQueue to drain and inspect the dispatched KP repair prompt
    await turns.enqueue(campA.id, 'drain', async () => {});
    expect(healCalls.length).toBe(1);
    expect(healCalls[0].agentId).toBe(kpA.id);
    expect(healCalls[0].customType).toBe('widget_auto_heal');
    expect(healCalls[0].content).toContain('widgets/san-tracker.html');
    expect(healCalls[0].content).toContain('ReferenceError: renderSanBar is not defined');
    expect(healCalls[0].content).toContain('行号：42');
  });
});
