import { describe, expect, it } from 'bun:test';
import {
  applyLiveTextStreamEvent,
  applyServerPayload,
  createAppModelStore,
} from '../../models/appStore';
import {
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  type AppearancePreferences,
  type AppearanceRepository,
} from '../../models/appearanceRepository';
import type { CampaignRepository, RealtimeSyncEvent } from '../../models/campaignRepository';
import type {
  CampaignSnapshot,
  LiveTextStreamEvent,
  UserRole,
  WidgetTemplateMeta,
  WorldBoxView,
} from '../../types/trpg';
import { createAppearanceViewModel, type ViewportProbe } from '../appearanceViewModel';
import { createCanvasViewModel, deriveCanvasViewState } from '../canvasViewModel';
import { createManagementViewModel } from '../managementViewModel';
import { describeApiRequest, describeModelSetupHint } from '../noticeViewModel';
import { createStageViewModel } from '../stageViewModel';
import { createTableViewModel } from '../tableViewModel';
import { createWorkspaceViewModel } from '../workspaceViewModel';
import { WORLD_BOX_TAB_ID } from '../../types/trpg';

function makeCampaign(overrides: Partial<CampaignSnapshot> = {}): CampaignSnapshot {
  return {
    id: 'camp-upgrade-1',
    title: '雾港升级测试团',
    subtitle: '',
    currentLocation: '灯塔栈桥',
    currentTime: '21:15',
    clockProgress: 1,
    phase: 'stage_act',
    channels: [
      {
        id: 'main',
        name: '主桌群聊',
        kind: 'main',
        memberIds: ['kp-core', 'pl-human', 'pl-ai1'],
        createdBy: 'kp-core',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
    puppets: [
      {
        id: 'p1',
        name: '林雾',
        roleType: 'pc',
        ownerPlayerId: 'pl-human',
        ownerDisplayName: '你',
        modelLabel: 'demo',
        llmConfig: {
          liveEnabled: false,
          baseUrl: '',
          apiKey: '',
          model: 'demo',
          temperature: 0.8,
        },
        titleLine: '调查员',
        avatarUrl: '/p1.png',
        activeOutfitId: 'o1',
        outfits: [
          {
            id: 'o1',
            name: '常服',
            description: '常服',
            avatarUrl: '/p1.png',
            visualPromptNote: '常服',
            unlocked: true,
          },
        ],
        description: '',
        personality: '',
        scenario: '',
        actingContract: '',
        knowledgeScope: [],
        stateProjection: {
          hp: 10,
          hpMax: 10,
          cognition: 60,
          cognitionMax: 80,
          condition: '正常',
          inventory: [],
          skills: { 侦查: 75, 图书馆: 60 },
        },
      },
      {
        id: 'p2',
        name: '陈默',
        roleType: 'pc',
        ownerPlayerId: 'pl-ai1',
        ownerDisplayName: '阿哲',
        modelLabel: 'demo',
        llmConfig: {
          liveEnabled: false,
          baseUrl: '',
          apiKey: '',
          model: 'demo',
          temperature: 0.8,
        },
        titleLine: '向导',
        avatarUrl: '/p2.png',
        activeOutfitId: 'o2',
        outfits: [],
        description: '',
        personality: '',
        scenario: '',
        actingContract: '',
        knowledgeScope: [],
        stateProjection: {
          hp: 12,
          hpMax: 12,
          cognition: 70,
          cognitionMax: 80,
          condition: '正常',
          inventory: [],
        },
      },
    ],
    agents: [
      {
        id: 'kp-core',
        name: 'KP',
        kind: 'kp',
        avatarUrl: '/kp.png',
        bio: '',
        titleBadge: '守秘人',
        accentColor: '#dfa12b',
        diceColor: '#dfa12b',
        boundPuppetId: '',
        boundPuppetName: '',
        archetype: '主持人',
        model: 'demo',
        llmConfig: { mode: 'demo', baseUrl: '', apiKey: '', model: 'demo', temperature: 0.7 },
        allowSelfEdit: false,
        selfEditLogs: [],
        status: '待命',
        sessionCheckpoint: '',
        plugins: [],
        workspaceFiles: [],
      },
      {
        id: 'pl-human',
        name: '我',
        kind: 'human_pl',
        avatarUrl: '/me.png',
        bio: '',
        titleBadge: '玩家',
        accentColor: '#44b5ad',
        diceColor: '#44b5ad',
        boundPuppetId: 'p1',
        boundPuppetName: '林雾',
        archetype: '玩家',
        model: 'human',
        llmConfig: { mode: 'demo', baseUrl: '', apiKey: '', model: 'demo', temperature: 0.7 },
        allowSelfEdit: false,
        selfEditLogs: [],
        status: '在线',
        sessionCheckpoint: '',
        plugins: [],
        workspaceFiles: [],
      },
    ],
    lore: [],
    stageEntries: [
      {
        id: 'se-1',
        speakerId: 'p1',
        speakerName: '林雾',
        speakerKind: 'pc',
        timestamp: '21:10',
        swipes: ['原台词 A'],
        activeSwipe: 0,
        triggeredLoreIds: [],
        modelUsed: 'demo',
        location: '灯塔栈桥',
      },
      {
        id: 'se-2',
        speakerId: 'p2',
        speakerName: '陈默',
        speakerKind: 'pc',
        timestamp: '21:11',
        swipes: ['原台词 B'],
        activeSwipe: 0,
        triggeredLoreIds: [],
        modelUsed: 'demo',
        location: '灯塔栈桥',
      },
    ],
    tableMessages: [
      {
        id: 'tm-1',
        channel: 'main',
        authorId: 'pl-human',
        authorName: '我',
        authorKind: 'human_pl',
        timestamp: '21:10',
        body: '第一条讨论',
      },
      {
        id: 'tm-2',
        channel: 'main',
        authorId: 'kp-core',
        authorName: 'KP',
        authorKind: 'kp',
        timestamp: '21:11',
        body: '第二条回应',
      },
    ],
    rules: [],
    zones: [],
    quests: [],
    assets: [],
    widgets: [
      {
        id: 'clock-1',
        title: '倒计时时钟',
        author: 'KP',
        description: '测试画布',
        html: '<div>clock</div>',
      },
    ],
    activeWidgetId: 'clock-1',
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
    ...overrides,
  };
}

function makeMockRepo(initialCampaign: CampaignSnapshot) {
  let camp = initialCampaign;
  const calls: Record<string, unknown[][]> = {};
  const record = (name: string, ...args: unknown[]) => {
    calls[name] = calls[name] || [];
    calls[name].push(args);
  };
  let templates: WidgetTemplateMeta[] = [
    {
      id: 'rules-ledger',
      defaultWidgetId: 'rules-ledger',
      title: '规则手账',
      category: 'trpg_core',
      icon: 'scroll',
      author: '内置',
      description: '内置模板',
    },
  ];
  let syncCb: ((ev: RealtimeSyncEvent) => void) | null = null;
  let streamCb: ((ev: LiveTextStreamEvent, projectId?: string) => void) | null = null;

  const repo = {
    setViewerRole: (role: UserRole) => record('setViewerRole', role),
    getCampaign: async () => ({
      campaign: camp,
      checkpoints: [],
      storage: { campaignDir: '/tmp', sqlitePath: '/tmp/db', fileMappedDirs: [], sqliteTables: [] },
    }),
    getWidgetTemplates: async () => ({ templates, templatesDir: '/tmp/widget-templates' }),
    saveWidgetTemplate: async (payload: { widgetId?: string; id?: string; title?: string }) => {
      record('saveWidgetTemplate', payload);
      const tpl: WidgetTemplateMeta = {
        id: payload.id || 'custom-clock',
        defaultWidgetId: payload.widgetId || 'clock-1',
        title: payload.title || '倒计时时钟',
        category: 'custom',
        icon: 'code',
        author: '用户收藏',
        description: '跨战役自定义模板',
        isCustomTemplate: true,
      };
      templates = [...templates, tpl];
      return { template: tpl, templates };
    },
    deleteWidgetTemplate: async (templateId: string) => {
      record('deleteWidgetTemplate', templateId);
      templates = templates.filter((t) => t.id !== templateId);
      return { ok: true, deletedId: templateId, templates };
    },
    healWidget: async (widgetId: string, payload: { error: string; stack?: string; line?: number }) => {
      record('healWidget', widgetId, payload);
      return { queued: true, widgetId };
    },
    editStageEntry: async (entryId: string, text: string) => {
      record('editStageEntry', entryId, text);
      camp = {
        ...camp,
        stageEntries: camp.stageEntries.map((e) =>
          e.id === entryId ? { ...e, swipes: [text], activeSwipe: 0 } : e
        ),
      };
      const entry = camp.stageEntries.find((e) => e.id === entryId)!;
      return { entry, campaign: camp };
    },
    deleteStageEntry: async (entryId: string, mode: 'single' | 'truncate' = 'single') => {
      record('deleteStageEntry', entryId, mode);
      const idx = camp.stageEntries.findIndex((e) => e.id === entryId);
      const deletedIds =
        idx < 0
          ? []
          : mode === 'truncate'
            ? camp.stageEntries.slice(idx).map((e) => e.id)
            : [entryId];
      const delSet = new Set(deletedIds);
      camp = { ...camp, stageEntries: camp.stageEntries.filter((e) => !delSet.has(e.id)) };
      return { deletedIds, campaign: camp };
    },
    updateStageScene: async (patch: {
      location?: string;
      currentTime?: string;
      presentPuppetIds?: string[] | null;
    }) => {
      record('updateStageScene', patch);
      camp = {
        ...camp,
        ...(patch.location ? { currentLocation: patch.location } : {}),
        ...(patch.currentTime ? { currentTime: patch.currentTime } : {}),
        presentPuppetIds: patch.presentPuppetIds === null ? undefined : patch.presentPuppetIds,
      };
      return {
        scene: {
          location: camp.currentLocation,
          currentTime: camp.currentTime,
          presentPuppetIds: camp.presentPuppetIds,
        },
        campaign: camp,
      };
    },
    editTableMessage: async (messageId: string, body: string) => {
      record('editTableMessage', messageId, body);
      camp = {
        ...camp,
        tableMessages: camp.tableMessages.map((m) => (m.id === messageId ? { ...m, body } : m)),
      };
      const message = camp.tableMessages.find((m) => m.id === messageId)!;
      return { message, campaign: camp };
    },
    deleteTableMessage: async (messageId: string, mode: 'single' | 'truncate' = 'single') => {
      record('deleteTableMessage', messageId, mode);
      const idx = camp.tableMessages.findIndex((m) => m.id === messageId);
      const deletedIds =
        idx < 0
          ? []
          : mode === 'truncate'
            ? camp.tableMessages.slice(idx).map((m) => m.id)
            : [messageId];
      const delSet = new Set(deletedIds);
      camp = { ...camp, tableMessages: camp.tableMessages.filter((m) => !delSet.has(m.id)) };
      return { deletedIds, campaign: camp };
    },
    preemptTableChannel: async (channelId?: string) => {
      record('preemptTableChannel', channelId);
      return { ok: true, preempted: true };
    },
    updateSettings: async (patch: Record<string, unknown>) => {
      record('updateSettings', patch);
      camp = {
        ...camp,
        modelConfig: {
          ...camp.modelConfig,
          ...(patch as Partial<CampaignSnapshot['modelConfig']>),
        },
      };
      return { campaign: camp };
    },
    getAcpPresets: async () => {
      record('getAcpPresets');
      return {
        ok: true,
        presets: [
          {
            id: 'omp',
            label: 'OMP CLI',
            command: 'omp',
            args: ['--mode=acp'],
            available: true,
          },
        ],
      };
    },
    probeAcp: async (payload: { command: string; args?: string[]; authMethodId?: string }) => {
      record('probeAcp', payload);
      return {
        ok: true,
        command: payload.command,
        args: payload.args || [],
        agentInfo: { name: 'omp', title: 'Oh My Pi', version: '1.2.0' },
        models: [{ value: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' }],
        currentModel: 'gemini-2.5-flash',
        modes: [{ value: 'default', name: '标准模式' }],
        currentMode: 'default',
        latencyMs: 88,
      };
    },
    connectRealtime: (
      onSync: (ev: RealtimeSyncEvent) => void,
      _onTrace?: unknown,
      _onWidget?: unknown,
      _onStatus?: unknown,
      onTextStream?: (ev: LiveTextStreamEvent, projectId?: string) => void
    ) => {
      syncCb = onSync;
      streamCb = onTextStream ?? null;
      return () => {
        syncCb = null;
        streamCb = null;
      };
    },
  } as unknown as CampaignRepository;

  return {
    repo,
    calls,
    emitSync: (ev: RealtimeSyncEvent) => syncCb?.(ev),
    emitTextStream: (ev: LiveTextStreamEvent, projectId?: string) => streamCb?.(ev, projectId),
  };
}

describe('WorldBox conditional visibility & default canvasTab', () => {
  it('hides WorldBox when campaign.worldBox is absent and derives hasWorldBox=true when present', () => {
    const campWithoutWb = makeCampaign({ worldBox: undefined });
    const store = createAppModelStore({ campaign: campWithoutWb });
    const { repo } = makeMockRepo(campWithoutWb);
    const tableVM = createTableViewModel(store, repo);
    const canvasVM = createCanvasViewModel(store, repo, tableVM);

    // Default canvasTab is empty (never WORLD_BOX_TAB_ID)
    expect(store.getState().canvasTab).toBe('');
    expect(deriveCanvasViewState(store.getState()).hasWorldBox).toBe(false);

    // Trying to switch to WORLD_BOX_TAB_ID without campaign.worldBox is blocked
    canvasVM.setActiveTab(WORLD_BOX_TAB_ID);
    expect(store.getState().canvasTab).toBe('');

    // When backend explicitly delivers worldBox, hasWorldBox becomes true & tab switch works
    const fogWorldBox: WorldBoxView = {
      perspective: 'player',
      viewerId: 'human_pl',
      initialized: true,
      connected: true,
      title: '测试世界',
      tick: 10,
      paused: true,
      mapDimensions: { width: 128, height: 128 },
      calendar: '纪元元年',
      eraTags: [],
      activeConditions: [],
      terrainOpCount: 0,
      terrainRevision: null,
      visibleRegions: [],
      visibleLandmarks: [],
      visibleBindings: [],
      visibleChronicle: [],
      lastSyncedAt: null,
    };
    const campWithWb = makeCampaign({ worldBox: fogWorldBox });
    applyServerPayload(store, { campaign: campWithWb });
    expect(deriveCanvasViewState(store.getState()).hasWorldBox).toBe(true);

    canvasVM.setActiveTab(WORLD_BOX_TAB_ID);
    expect(store.getState().canvasTab).toBe(WORLD_BOX_TAB_ID);

    // Subsequent sync with worldBox keeps WORLD_BOX_TAB_ID
    applyServerPayload(store, { campaign: campWithWb });
    expect(store.getState().canvasTab).toBe(WORLD_BOX_TAB_ID);

    // If worldBox is later removed, applyServerPayload falls back cleanly to activeWidgetId
    applyServerPayload(store, { campaign: campWithoutWb });
    expect(store.getState().canvasTab).toBe('clock-1');
  });
});

describe('Live text_stream updates & campaign_sync cleanup', () => {
  it('ingests stage/table text_stream events, removes on done:true, and prunes on campaign_sync', () => {
    const camp = makeCampaign();
    const store = createAppModelStore({ campaign: camp });
    const { repo, emitSync, emitTextStream } = makeMockRepo(camp);
    const workspaceVM = createWorkspaceViewModel(store, repo);
    const dispose = workspaceVM.init();

    const stageEvent: LiveTextStreamEvent = {
      streamType: 'stage',
      streamId: 'st-live-1',
      speakerId: 'p1',
      speakerName: '林雾',
      speakerKind: 'pc',
      fullText: '她推开了锈蚀的铁门',
      done: false,
      timestamp: new Date().toISOString(),
    };
    emitTextStream(stageEvent, camp.id);
    expect(store.getState().activeStageStreams['st-live-1']?.fullText).toBe('她推开了锈蚀的铁门');

    // Incremental update
    emitTextStream({ ...stageEvent, fullText: '她推开了锈蚀的铁门，听见海风呼啸。' }, camp.id);
    expect(store.getState().activeStageStreams['st-live-1']?.fullText).toBe(
      '她推开了锈蚀的铁门，听见海风呼啸。'
    );

    // done: true removes stream immediately
    emitTextStream({ ...stageEvent, done: true }, camp.id);
    expect(store.getState().activeStageStreams['st-live-1']).toBeUndefined();

    // Table stream cleaned up when matching persisted message arrives via campaign_sync
    const tableEvent: LiveTextStreamEvent = {
      streamType: 'table',
      streamId: 'tb-live-1',
      channelId: 'main',
      speakerId: 'kp-core',
      speakerName: 'KP',
      speakerKind: 'kp',
      fullText: '请做一个侦查检定',
      done: false,
      timestamp: new Date().toISOString(),
    };
    emitTextStream(tableEvent, camp.id);
    expect(store.getState().activeTableStreams['tb-live-1']?.fullText).toBe('请做一个侦查检定');

    // Cross-project event is ignored
    applyLiveTextStreamEvent(
      store,
      { ...tableEvent, streamId: 'other-proj-stream', fullText: 'ignored' },
      'different-campaign'
    );
    expect(store.getState().activeTableStreams['other-proj-stream']).toBeUndefined();

    emitSync({
      campaign: {
        ...camp,
        tableMessages: [
          ...camp.tableMessages,
          {
            id: 'tm-3',
            channel: 'main',
            authorId: 'kp-core',
            authorName: 'KP',
            authorKind: 'kp',
            timestamp: '21:12',
            body: '请做一个侦查检定',
          },
        ],
      },
    });
    expect(store.getState().activeTableStreams['tb-live-1']).toBeUndefined();

    dispose();
  });
});

describe('Stage & Table edit/delete/truncate, split scene, preemption & Canvas templates/heal', () => {
  it('supports stageVM editEntry, deleteEntry(single|truncate), and updateScene(presentPuppetIds)', async () => {
    const camp = makeCampaign();
    const store = createAppModelStore({ campaign: camp, userRole: 'human_kp' });
    const { repo, calls } = makeMockRepo(camp);
    const stageVM = createStageViewModel(store, repo);

    await stageVM.editEntry('se-1', '修订后的台词 A');
    expect(store.getState().campaign?.stageEntries[0]?.swipes[0]).toBe('修订后的台词 A');
    expect(calls.editStageEntry).toHaveLength(1);

    await stageVM.updateScene({ presentPuppetIds: ['p1'] });
    expect(store.getState().campaign?.presentPuppetIds).toEqual(['p1']);

    await stageVM.updateScene({ presentPuppetIds: null });
    expect(store.getState().campaign?.presentPuppetIds).toBeUndefined();

    await stageVM.deleteEntry('se-1', 'truncate');
    expect(store.getState().campaign?.stageEntries).toHaveLength(0);
    expect(calls.deleteStageEntry?.[0]).toEqual(['se-1', 'truncate']);
  });

  it('supports tableVM editMessage, deleteMessage(single|truncate), and preemptChannel', async () => {
    const camp = makeCampaign();
    const store = createAppModelStore({ campaign: camp, freeChatRunning: true });
    const { repo, calls } = makeMockRepo(camp);
    const tableVM = createTableViewModel(store, repo);

    await tableVM.editMessage('tm-1', '修订后的桌边发言');
    expect(store.getState().campaign?.tableMessages[0]?.body).toBe('修订后的桌边发言');

    const preempted = await tableVM.preemptChannel('main');
    expect(preempted).toBe(true);
    expect(store.getState().freeChatRunning).toBe(false);
    expect(calls.preemptTableChannel?.[0]).toEqual(['main']);

    await tableVM.deleteMessage('tm-2', 'single');
    expect(store.getState().campaign?.tableMessages.map((m) => m.id)).toEqual(['tm-1']);

    await tableVM.deleteMessage('tm-1', 'truncate');
    expect(store.getState().campaign?.tableMessages).toHaveLength(0);
  });

  it('supports canvasVM saveWidgetTemplate, deleteWidgetTemplate, and healWidget', async () => {
    const camp = makeCampaign();
    const store = createAppModelStore({ campaign: camp });
    const { repo, calls } = makeMockRepo(camp);
    const tableVM = createTableViewModel(store, repo);
    const canvasVM = createCanvasViewModel(store, repo, tableVM);

    const saved = await canvasVM.saveWidgetTemplate({ widgetId: 'clock-1', title: '我的时钟' });
    expect(saved.isCustomTemplate).toBe(true);
    expect(store.getState().widgetTemplates.some((t) => t.id === saved.id)).toBe(true);

    await canvasVM.deleteWidgetTemplate(saved.id);
    expect(store.getState().widgetTemplates.some((t) => t.id === saved.id)).toBe(false);

    const queued = await canvasVM.healWidget('clock-1', {
      error: 'ReferenceError: foo is not defined',
      line: 14,
    });
    expect(queued).toBe(true);
    expect(calls.healWidget?.[0]).toEqual([
      'clock-1',
      { error: 'ReferenceError: foo is not defined', line: 14 },
    ]);
  });
});

describe('ACP presets, probe, QuickStart apply & notice model setup hint', () => {
  it('probes ACP, lists presets, applies QuickStart for both ACP and LLM API modes', async () => {
    const camp = makeCampaign();
    const store = createAppModelStore({ campaign: camp });
    const { repo, calls } = makeMockRepo(camp);
    const managementVM = createManagementViewModel(store, repo);

    const presets = await managementVM.getAcpPresets();
    expect(presets).toHaveLength(1);
    expect(presets[0]?.command).toBe('omp');

    const probe = await managementVM.probeAcp({ command: 'omp', args: ['--mode=acp'] });
    expect(probe.ok).toBe(true);
    expect(probe.agentInfo?.name).toBe('omp');
    expect(probe.models[0]?.value).toBe('gemini-2.5-flash');

    await managementVM.applyQuickStart({
      connectionKind: 'acp',
      providerName: 'ACP 智能体协议',
      baseUrl: '',
      apiKey: '',
      api: 'openai-completions',
      primaryModel: 'gemini-2.5-flash',
      puppetModel: '',
      purePlLock: true,
      acpCommand: 'omp',
      acpArgs: ['--mode=acp'],
      acpModeId: 'default',
    });

    const afterAcp = store.getState().campaign?.modelConfig;
    expect(afterAcp?.agentMode).toBe('acp_live');
    expect(afterAcp?.acpCommand).toBe('omp');
    expect(afterAcp?.puppetRunMode).toBe('acp');
    expect(afterAcp?.puppetAcpCommand).toBe('omp');
    expect(afterAcp?.puppetAcpModel).toBe('gemini-2.5-flash');
    expect(describeModelSetupHint(afterAcp)).toBeNull();
    expect(describeModelSetupHint({ agentMode: 'acp_live', acpCommand: '' })).not.toBeNull();

    await managementVM.applyQuickStart({
      connectionKind: 'llm_api',
      providerName: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-test',
      api: 'openai-completions',
      primaryModel: 'google/gemini-2.5-flash',
      puppetModel: 'google/gemini-2.5-pro',
      purePlLock: false,
    });

    const afterApi = store.getState().campaign?.modelConfig;
    expect(afterApi?.agentMode).toBe('magpie_live');
    expect(afterApi?.agentBaseUrl).toBe('https://openrouter.ai/api/v1');
    expect(afterApi?.agentModel).toBe('google/gemini-2.5-flash');
    expect(afterApi?.puppetRunMode).toBe('llm_api');
    expect(afterApi?.puppetModel).toBe('google/gemini-2.5-pro');
    expect(calls.updateSettings).toHaveLength(2);
    expect(describeApiRequest('PATCH', '/api/stage/entries/se-1')?.label).toBe('编辑舞台演出');
    expect(describeApiRequest('POST', '/api/widgets/clock-1/heal')?.label).toBe('派发 KP 修复画布');
  });
});

describe('purePlLock anti-spoiler lock', () => {
  it('normalizes purePlLock and forces human_kp back to human_pl when enabled', async () => {
    expect(normalizeAppearance(null).purePlLock).toBe(false);
    expect(normalizeAppearance({ purePlLock: true }).purePlLock).toBe(true);

    const appStore = createAppModelStore({ userRole: 'human_kp' });
    let saved: AppearancePreferences = { ...DEFAULT_APPEARANCE };
    const repo: AppearanceRepository = {
      load: async () => saved,
      save: async (prefs) => {
        saved = prefs;
      },
    };
    const vp: ViewportProbe = {
      isPortraitLayout: () => false,
      prefersReducedMotion: () => false,
      subscribe: () => () => {},
    };
    const switchedRoles: UserRole[] = [];
    const vm = createAppearanceViewModel({
      repo,
      viewport: vp,
      appStore,
      setMobileTab: () => {},
      setUserRole: (role) => {
        switchedRoles.push(role);
        appStore.setState({ userRole: role });
      },
    });

    vm.setPreference('purePlLock', true);
    expect(vm.store.getState().prefs.purePlLock).toBe(true);
    expect(appStore.getState().userRole).toBe('human_pl');
    expect(switchedRoles).toEqual(['human_pl']);

    // Unlocking keeps current role intact
    vm.setPreference('purePlLock', false);
    expect(vm.store.getState().prefs.purePlLock).toBe(false);
    expect(appStore.getState().userRole).toBe('human_pl');
  });
});
