import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import {
  buildPuppetHindsightExtension,
  resolveEffectiveHindsightConfig,
} from '../../engine/hindsightRag';
import { applyProviderRequestKnobs, buildProtocolPayload } from '../../engine/llmParams';
import { PiPuppetHub } from '../../engine/piPuppetHub';
import { decideNextStagePuppet } from '../../engine/systemOne';
import {
  PROTOCOL_REQUIRED_MAX_TOKENS_FALLBACK,
  recordUpstreamModelLimits,
  resolveUpstreamModelLimits,
  UNRESTRICTED_PI_CONTEXT_WINDOW,
} from '../../engine/upstreamModelLimits';
import { handleEntityRoutes } from '../../routes/entityRoutes';
import { handleStageRoutes } from '../../routes/stageRoutes';
import type { ServerContext } from '../context';
import { DiceMaidenService } from '../diceMaidenService';
import type { PiSessionHub } from '../../engine/piSessionHub';
import type { RealtimeHub } from '../realtimeHub';
import { StageOrchestrator } from '../stageOrchestrator';
import type { WidgetHostDispatchEvent } from '../../types';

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

describe('Upstream Model Limits & Zero Hardcoded Token/Context Caps', () => {
  test('buildProtocolPayload omits output token caps by default and honors explicit knobs', () => {
    const chatDefault = buildProtocolPayload(
      { model: 'gpt-5-mini', messages: [{ role: 'user', content: 'hi' }], max_tokens: 4096 },
      undefined
    );
    expect('max_tokens' in chatDefault.payload).toBe(false);
    expect('max_completion_tokens' in chatDefault.payload).toBe(false);

    const chatExplicit = buildProtocolPayload(
      { model: 'gpt-5-mini', messages: [{ role: 'user', content: 'hi' }] },
      { maxTokens: 32000 }
    );
    expect(chatExplicit.payload.max_tokens).toBe(32000);

    const explicitUnrestricted = buildProtocolPayload(
      { model: 'gpt-5-mini', messages: [], max_tokens: 8192 },
      { maxTokens: 0 },
      16384
    );
    expect('max_tokens' in explicitUnrestricted.payload).toBe(false);
  });

  test('applyProviderRequestKnobs strips SDK-injected output limits on OpenAI protocols unless explicitly set, while keeping Anthropic required max_tokens', () => {
    const openaiPayload: Record<string, unknown> = {
      model: 'deepseek-chat',
      max_tokens: 4096,
      max_completion_tokens: 4096,
      max_output_tokens: 4096,
      messages: [],
    };
    applyProviderRequestKnobs(openaiPayload, undefined, 'openai-completions');
    expect('max_tokens' in openaiPayload).toBe(false);
    expect('max_completion_tokens' in openaiPayload).toBe(false);
    expect('max_output_tokens' in openaiPayload).toBe(false);

    const responsesPayload: Record<string, unknown> = {
      model: 'o3-mini',
      max_output_tokens: 8192,
      input: [],
    };
    applyProviderRequestKnobs(responsesPayload, undefined, 'openai-responses');
    expect('max_output_tokens' in responsesPayload).toBe(false);

    const openaiWithExplicit: Record<string, unknown> = {
      model: 'deepseek-chat',
      max_tokens: 16384,
    };
    applyProviderRequestKnobs(openaiWithExplicit, { maxTokens: 16384 }, 'openai-completions');
    expect(openaiWithExplicit.max_tokens).toBe(16384);

    const anthropicPayload: Record<string, unknown> = {
      model: 'claude-sonnet-4-5',
      max_tokens: 64000,
      messages: [],
    };
    applyProviderRequestKnobs(anthropicPayload, undefined, 'anthropic-messages');
    expect(anthropicPayload.max_tokens).toBe(64000);
  });

  test('resolveUpstreamModelLimits prefers explicit override -> recorded upstream metadata -> Pi builtin -> unrestrictive fallback', async () => {
    const baseUrl = 'https://upstream-limits.example.test/v1';
    recordUpstreamModelLimits(baseUrl, 'custom-upstream-256k', {
      contextWindow: 262_144,
      maxOutputTokens: 32_768,
    });

    const fromRecorded = await resolveUpstreamModelLimits({
      baseUrl,
      modelId: 'custom-upstream-256k',
      probeLive: false,
    });
    expect(fromRecorded.piContextWindow).toBe(262_144);
    expect(fromRecorded.piMaxTokens).toBe(32_768);
    expect(fromRecorded.source).toBe('live_catalog');

    const explicitOverride = await resolveUpstreamModelLimits({
      baseUrl,
      modelId: 'custom-upstream-256k',
      knobs: { maxTokens: 12_000, contextMaxChars: 400_000 },
      probeLive: false,
    });
    expect(explicitOverride.piMaxTokens).toBe(12_000);
    expect(explicitOverride.piContextWindow).toBe(200_000);
    expect(explicitOverride.source).toBe('user_override');

    const unknownFallback = await resolveUpstreamModelLimits({
      baseUrl: 'https://unknown-provider.example.test/v1',
      modelId: 'never-seen-model-xyz',
      probeLive: false,
    });
    expect(unknownFallback.piContextWindow).toBe(UNRESTRICTED_PI_CONTEXT_WINDOW);
    expect(unknownFallback.piMaxTokens).toBe(PROTOCOL_REQUIRED_MAX_TOKENS_FALLBACK);
    expect(unknownFallback.source).toBe('unrestricted');
    expect(unknownFallback.piContextWindow).toBeGreaterThan(1_000_000);
    expect(unknownFallback.piMaxTokens).toBeGreaterThan(16_384);
  });

  test('Hindsight config omits maxTokens by default and respects explicit user recall cap without 600-token puppet clamp', () => {
    const dir = makeTempDir('tttrpge-hs-limits-');
    initCampaignDirectory(dir, {
      title: 'Hindsight Limits Test',
      template: 'blank',
      campaignId: 'hs-limits-01',
    });
    const pm = new ProjectManager({ projectDir: dir });
    const camp = pm.getStore().load();
    camp.modelConfig.hindsight = {
      ...(camp.modelConfig.hindsight || {}),
      enabled: true,
      baseUrl: 'http://127.0.0.1:8888',
      maxRecallTokens: undefined,
    };

    const resolvedDefault = resolveEffectiveHindsightConfig(camp);
    expect(resolvedDefault?.maxRecallTokens).toBeUndefined();

    const puppetAgentDir = path.join(dir, 'puppets', '.pi-hindsight', camp.puppets[0].id);
    buildPuppetHindsightExtension({
      cwd: dir,
      agentDir: puppetAgentDir,
      camp,
      puppet: camp.puppets[0],
    });
    const writtenDefault = JSON.parse(
      fs.readFileSync(path.join(puppetAgentDir, 'hindsight.json'), 'utf8')
    ) as { recall?: { maxTokens?: number } };
    expect(writtenDefault.recall?.maxTokens).toBeUndefined();

    camp.modelConfig.hindsight.maxRecallTokens = 2400;
    buildPuppetHindsightExtension({
      cwd: dir,
      agentDir: puppetAgentDir,
      camp,
      puppet: camp.puppets[0],
    });
    const writtenExplicit = JSON.parse(
      fs.readFileSync(path.join(puppetAgentDir, 'hindsight.json'), 'utf8')
    ) as { recall?: { maxTokens?: number } };
    expect(writtenExplicit.recall?.maxTokens).toBe(2400);
  });
});

describe('Puppet Stage Multi-Round Sequential Interplay', () => {
  test('decideNextStagePuppet with allowReentry alternates smoothly across 2 puppets without single-round lockout', async () => {
    const dir = makeTempDir('tttrpge-stage-reentry-');
    initCampaignDirectory(dir, {
      title: 'Stage Multi-Beat Test',
      template: 'blank',
      campaignId: 'stage-reentry-01',
    });
    const pm = new ProjectManager({ projectDir: dir });
    const camp = pm.getStore().load();
    camp.modelConfig.systemOne = { ...(camp.modelConfig.systemOne || {}), mode: 'off' };
    camp.puppets = camp.puppets.slice(0, 2);
    expect(camp.puppets.length).toBe(2);

    const speakCounts: Record<string, number> = {};
    const sequence: string[] = [];
    let lastSpeakerId: string | undefined;

    for (let beat = 0; beat < 6; beat++) {
      const decision = await decideNextStagePuppet({
        campaign: camp,
        originBeat: '人偶间展开连续对戏',
        latestBeat: `第 ${beat + 1} 拍对戏线索`,
        stepIndex: beat,
        alreadyActedPuppetIds: [],
        allowReentry: true,
        lastSpeakerId,
        speakCounts,
        respectEarlyEnd: false,
      });
      expect(decision.endSceneBeat).toBe(false);
      expect(decision.nextPuppet).not.toBeNull();
      const chosenId = decision.nextPuppet!.id;
      if (lastSpeakerId) {
        expect(chosenId).not.toBe(lastSpeakerId);
      }
      sequence.push(chosenId);
      lastSpeakerId = chosenId;
      speakCounts[chosenId] = (speakCounts[chosenId] || 0) + 1;
    }

    expect(sequence).toHaveLength(6);
    expect(speakCounts[camp.puppets[0].id]).toBe(3);
    expect(speakCounts[camp.puppets[1].id]).toBe(3);
  });

  test('StageOrchestrator & POST /api/stage/free-banter execute multi-round alternating beats by default', async () => {
    const dir = makeTempDir('tttrpge-stage-banter-');
    initCampaignDirectory(dir, {
      title: 'Stage Banter Route Test',
      template: 'blank',
      campaignId: 'stage-banter-01',
    });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    camp.modelConfig.systemOne = { ...(camp.modelConfig.systemOne || {}), mode: 'off' };
    camp.modelConfig.puppetLiveEnabled = false;
    camp.puppets = camp.puppets.slice(0, 2).map((p) => ({
      ...p,
      llmConfig: { ...p.llmConfig, liveEnabled: false },
    }));
    store.save(camp);

    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
      broadcastWidgetEvent: () => {},
    } as unknown as RealtimeHub;
    const mockPiHub = {
      injectTableMessageToPeers: async () => {},
      injectStageEventToAll: async () => {},
      injectStageRevisionToAll: async () => {},
      runAgentTurn: async () => ({ postedMessageIds: [], failed: false }),
      abortChannelRuns: async () => {},
    } as unknown as PiSessionHub;
    const realPuppetHub = new PiPuppetHub({
      getStore: () => pm.getStore(),
      loadCampaign: () => pm.getStore().load(),
    });
    const stageOrchestrator = new StageOrchestrator({
      projects: pm,
      realtime: mockRealtime,
      piPuppetHub: realPuppetHub,
      injectStageEventToAll: async () => {},
    });
    const diceMaiden = new DiceMaidenService({
      projects: pm,
      realtime: mockRealtime,
      getPiHub: () => mockPiHub,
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

    const initialEntries = store.load().stageEntries.length;
    const req = new Request('http://127.0.0.1:3490/api/stage/free-banter?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res = await handleStageRoutes(req, new URL(req.url), ctx);
    expect(res?.status).toBe(200);
    const data = (await res!.json()) as { reactedNames: string[]; campaign: typeof camp };
    expect(data.reactedNames).toHaveLength(4);
    expect(data.campaign.stageEntries.length).toBe(initialEntries + 4);

    const addedSpeakers = data.campaign.stageEntries.slice(-4).map((e) => e.speakerId);
    for (let i = 1; i < addedSpeakers.length; i++) {
      expect(addedSpeakers[i]).not.toBe(addedSpeakers[i - 1]);
    }
  });
});

describe('Blank Programmable Right Canvas, Preset Templates & Bidirectional Event Bus', () => {
  test('Blank campaign starts with empty canvas; supports template install, direct tab CRUD, and bidirectional Table/Stage/Widget events', async () => {
    const dir = makeTempDir('tttrpge-canvas-bus-');
    initCampaignDirectory(dir, {
      title: 'Blank Canvas Bus Test',
      template: 'blank',
      campaignId: 'canvas-bus-01',
    });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const initialCamp = store.load();

    // 1. Blank campaign has ZERO hardcoded right-panel widgets
    expect(initialCamp.widgets).toEqual([]);
    expect(initialCamp.activeWidgetId).toBe('');

    const dispatchedWsEvents: WidgetHostDispatchEvent[] = [];
    const injectedPuppetWidgetEvents: Array<{ widgetTitle: string; summary: string }> = [];
    const tableNotifyCalls: string[] = [];

    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
      broadcastWidgetEvent: (ev: WidgetHostDispatchEvent) => {
        dispatchedWsEvents.push(ev);
      },
    } as unknown as RealtimeHub;
    const mockPiHub = {
      injectTableMessageToPeers: async (_projectId: string, msg: { body: string }) => {
        tableNotifyCalls.push(msg.body);
      },
      injectStageEventToAll: async () => {},
      injectStageRevisionToAll: async () => {},
      runAgentTurn: async () => ({ postedMessageIds: [], failed: false }),
      abortChannelRuns: async () => {},
    } as unknown as PiSessionHub;
    const realPuppetHub = new PiPuppetHub({
      getStore: () => pm.getStore(),
      loadCampaign: () => pm.getStore().load(),
    });
    const origInjectWidgetEvent = realPuppetHub.injectWidgetEvent.bind(realPuppetHub);
    realPuppetHub.injectWidgetEvent = async (projectId, params) => {
      injectedPuppetWidgetEvents.push({
        widgetTitle: params.widgetTitle,
        summary: params.summary,
      });
      return origInjectWidgetEvent(projectId, params);
    };
    const stageOrchestrator = new StageOrchestrator({
      projects: pm,
      realtime: mockRealtime,
      piPuppetHub: realPuppetHub,
      injectStageEventToAll: async () => {},
    });
    const diceMaiden = new DiceMaidenService({
      projects: pm,
      realtime: mockRealtime,
      getPiHub: () => mockPiHub,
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

    // 2. Preset templates catalog lists all extracted modules
    const tplRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/templates'),
      new URL('http://127.0.0.1:3490/api/widgets/templates'),
      ctx
    );
    expect(tplRes?.status).toBe(200);
    const tplJson = (await tplRes!.json()) as { templates: Array<{ id: string }> };
    const tplIds = tplJson.templates.map((t) => t.id);
    expect(tplIds).toEqual(
      expect.arrayContaining([
        'rules-ledger',
        'quest-board',
        'story-clock',
        'exploration-map',
        'free-whiteboard',
        'blank-canvas',
      ])
    );

    // 3. Install preset template -> writes disk files & registers directly as active tab
    const installRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/install-template?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId: 'exploration-map' }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets/install-template?role=human_pl'),
      ctx
    );
    expect(installRes?.status).toBe(200);
    const installJson = (await installRes!.json()) as {
      alreadyInstalled: boolean;
      widget: { id: string; templateId?: string };
      campaign: typeof initialCamp;
    };
    expect(installJson.alreadyInstalled).toBe(false);
    expect(installJson.widget.id).toBe('exploration-map');
    expect(installJson.campaign.activeWidgetId).toBe('exploration-map');
    expect(fs.existsSync(path.join(dir, 'widgets', 'exploration-map.html'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'widgets', 'exploration-map.meta.json'))).toBe(true);

    // Re-installing focuses existing tab without duplication
    const reinstallRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/install-template?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId: 'exploration-map' }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets/install-template?role=human_pl'),
      ctx
    );
    const reinstallJson = (await reinstallRes!.json()) as {
      alreadyInstalled: boolean;
      campaign: typeof initialCamp;
    };
    expect(reinstallJson.alreadyInstalled).toBe(true);
    expect(reinstallJson.campaign.widgets).toHaveLength(1);

    // 4. Create custom programmable tab, edit it, then verify bidirectional messaging
    const createRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'clue-graph', title: '线索图谱' }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets?role=human_pl'),
      ctx
    );
    expect(createRes?.status).toBe(200);
    const createJson = (await createRes!.json()) as {
      widget: { id: string; title: string };
      campaign: typeof initialCamp;
    };
    expect(createJson.widget.id).toBe('clue-graph');
    expect(createJson.campaign.widgets.map((w) => w.id)).toEqual([
      'exploration-map',
      'clue-graph',
    ]);
    expect(createJson.campaign.activeWidgetId).toBe('clue-graph');

    const patchRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/clue-graph?role=human_pl', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '线索图谱 V2',
          html: '<!doctype html><html><head><title>线索图谱 V2</title></head><body>ok</body></html>',
        }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets/clue-graph?role=human_pl'),
      ctx
    );
    expect(patchRes?.status).toBe(200);
    expect(store.load().widgets.find((w) => w.id === 'clue-graph')?.title).toBe('线索图谱 V2');

    // 5A. Right Canvas -> Left Table Chatroom
    const toTableRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/event?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          widgetId: 'clue-graph',
          target: 'table',
          action: 'table_send_message',
          payload: { text: '右侧画布发来线索汇总', triggerAi: false },
        }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets/event?role=human_pl'),
      ctx
    );
    expect(toTableRes?.status).toBe(200);
    const afterTable = store.load();
    expect(afterTable.tableMessages.at(-1)?.body).toContain('右侧画布发来线索汇总');
    expect(tableNotifyCalls.some((b) => b.includes('右侧画布发来线索汇总'))).toBe(true);

    // 5B. Right Canvas -> Left Puppet Stage (emit event + append entry)
    const beforeStageCount = store.load().stageEntries.length;
    const toStageRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/event?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          widgetId: 'clue-graph',
          target: 'stage',
          action: 'stage_emit_event',
          payload: { summary: '机关门轰然滑开一条缝隙', publishBeat: true },
        }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets/event?role=human_pl'),
      ctx
    );
    expect(toStageRes?.status).toBe(200);
    const afterStage = store.load();
    expect(afterStage.stageEntries.length).toBe(beforeStageCount + 1);
    expect(afterStage.stageEntries.at(-1)?.swipes[0]).toContain('机关门轰然滑开一条缝隙');
    expect(injectedPuppetWidgetEvents.length).toBeGreaterThanOrEqual(1);
    expect(injectedPuppetWidgetEvents[0].summary).toContain('机关门轰然滑开一条缝隙');

    // 5C. Right Canvas -> Both Table & Stage simultaneously
    const beforeBothTable = store.load().tableMessages.length;
    const beforeBothStage = store.load().stageEntries.length;
    const toBothRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/event?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          widgetId: 'clue-graph',
          target: 'both',
          action: 'broadcast_discovery',
          payload: { text: '双区同步：祭坛石碑亮起微光', publishBeat: true },
        }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets/event?role=human_pl'),
      ctx
    );
    expect(toBothRes?.status).toBe(200);
    expect(store.load().tableMessages.length).toBe(beforeBothTable + 1);
    expect(store.load().stageEntries.length).toBe(beforeBothStage + 1);

    // 5D. Left Table/Stage -> Right Canvas structured dispatch
    const dispatchRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/dispatch?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetWidgetId: 'clue-graph',
          eventType: 'table_message_push',
          sourcePane: 'table',
          sourceLabel: '林默',
          payload: { body: '把这条线索标到图谱里' },
        }),
      }),
      new URL('http://127.0.0.1:3490/api/widgets/dispatch?role=human_pl'),
      ctx
    );
    expect(dispatchRes?.status).toBe(200);
    expect(dispatchedWsEvents).toHaveLength(1);
    expect(dispatchedWsEvents[0].targetWidgetId).toBe('clue-graph');
    expect(dispatchedWsEvents[0].sourcePane).toBe('table');
    expect(dispatchedWsEvents[0].eventType).toBe('table_message_push');

    // 6. Delete custom widget removes disk files & falls back activeWidgetId cleanly
    const delRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/widgets/clue-graph?role=human_pl', {
        method: 'DELETE',
      }),
      new URL('http://127.0.0.1:3490/api/widgets/clue-graph?role=human_pl'),
      ctx
    );
    expect(delRes?.status).toBe(200);
    const afterDelete = store.load();
    expect(afterDelete.widgets.map((w) => w.id)).toEqual(['exploration-map']);
    expect(afterDelete.activeWidgetId).toBe('exploration-map');
    expect(fs.existsSync(path.join(dir, 'widgets', 'clue-graph.html'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'widgets', 'clue-graph.meta.json'))).toBe(false);
  });
});
