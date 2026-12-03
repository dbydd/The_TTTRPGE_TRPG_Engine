import { describe, expect, it } from 'bun:test';
import {
  createCachedSelector,
  createObservableStore,
  shallowEqual,
} from '../../mvvm/observableStore';
import {
  applyAgentLiveTraceEvent,
  applyServerPayload,
  createAppModelStore,
} from '../../models/appStore';
import type {
  AgentTraceWsPayload,
  CampaignRepository,
  RealtimeSyncEvent,
} from '../../models/campaignRepository';
import type {
  AgentPiInspection,
  AgentTraceItem,
  CampaignSnapshot,
  ModelCatalogResponse,
  PiAgentProfile,
  PuppetCard,
} from '../../types/trpg';
import { createStageViewModel, deriveStageViewState } from '../stageViewModel';
import {
  applyMentionChoice,
  computeMentionPopoverState,
  createTableViewModel,
  deriveTableViewState,
  dismissMentionPopover,
} from '../tableViewModel';
import { createCanvasViewModel, deriveCanvasViewState } from '../canvasViewModel';
import { createWorkspaceViewModel } from '../workspaceViewModel';
import { createManagementViewModel } from '../managementViewModel';
import {
  PROTOCOL_LABELS,
  createModelPickerViewModel,
  deriveProjectProviders,
  filterModelCatalog,
  formatTokenCount,
} from '../modelPickerViewModel';
import {
  createAgentWorkbenchViewModel,
  filterAgentTimeline,
} from '../agentWorkbenchViewModel';

function makeAgent(overrides: Partial<PiAgentProfile> = {}): PiAgentProfile {
  return {
    id: 'agent-1',
    name: 'KP',
    kind: 'kp',
    avatarUrl: '/avatar-kp.png',
    bio: '',
    titleBadge: '守秘人',
    accentColor: '#dfa12b',
    diceColor: '#dfa12b',
    boundPuppetId: '',
    boundPuppetName: '',
    archetype: '主持人',
    model: 'demo',
    llmConfig: {
      mode: 'demo',
      baseUrl: '',
      apiKey: '',
      model: 'demo',
      temperature: 0.7,
    },
    allowSelfEdit: false,
    selfEditLogs: [],
    status: '待命',
    sessionCheckpoint: '',
    plugins: [],
    workspaceFiles: [],
    ...overrides,
  };
}

function makePuppet(overrides: Partial<PuppetCard> = {}): PuppetCard {
  return {
    id: 'puppet-pc1',
    name: '角色甲',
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
    avatarUrl: '/avatar-pc1.png',
    activeOutfitId: 'outfit-default',
    outfits: [
      {
        id: 'outfit-default',
        name: '米白风衣',
        description: '常服',
        avatarUrl: '/avatar-pc1.png',
        visualPromptNote: '米白风衣',
        unlocked: true,
      },
    ],
    description: '冷静的观察者',
    personality: '理性',
    scenario: '雾港档案室',
    actingContract: '保持第一人称沉浸',
    knowledgeScope: ['公共线索'],
    stateProjection: {
      hp: 12,
      hpMax: 12,
      cognition: 70,
      cognitionMax: 80,
      condition: '正常',
      inventory: ['线索折页'],
    },
    ...overrides,
  };
}

function makeCampaign(overrides: Partial<CampaignSnapshot> = {}): CampaignSnapshot {
  const kpAgent = makeAgent({
    id: 'kp-core',
    name: 'KP',
    kind: 'kp',
    titleBadge: '守秘人',
  });
  const humanAgent = makeAgent({
    id: 'pl-human',
    name: '我',
    kind: 'human_pl',
    titleBadge: '人类玩家',
    boundPuppetId: 'puppet-pc1',
    boundPuppetName: '角色甲',
  });
  const azheAgent = makeAgent({
    id: 'pl-azhe',
    name: '阿哲',
    kind: 'ai_pl',
    titleBadge: '激进派',
    boundPuppetId: 'puppet-chenmo',
    boundPuppetName: '陈默',
  });
  const suAgent = makeAgent({
    id: 'pl-su',
    name: '苏苏',
    kind: 'ai_pl',
    titleBadge: '细节控',
    boundPuppetId: 'puppet-shixia',
    boundPuppetName: '时夏',
  });

  const pc1 = makePuppet();
  const chenmo = makePuppet({
    id: 'puppet-chenmo',
    name: '陈默',
    ownerPlayerId: 'pl-azhe',
    ownerDisplayName: '阿哲',
  });

  return {
    id: 'camp-demo',
    title: '雾港档案测试团',
    subtitle: '通用跑团测试',
    currentLocation: '旧码头入口',
    currentTime: '16:40',
    clockProgress: 2,
    phase: 'stage_act',
    channels: [
      {
        id: 'main',
        name: '主桌群聊',
        kind: 'main',
        memberIds: ['kp-core', 'pl-human', 'pl-azhe', 'pl-su'],
        createdBy: 'kp-core',
        createdAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'dm-azhe',
        name: '私聊 · 阿哲',
        kind: 'dm',
        memberIds: ['pl-human', 'pl-azhe'],
        createdBy: 'pl-human',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
    puppets: [pc1, chenmo],
    agents: [kpAgent, humanAgent, azheAgent, suAgent],
    lore: [],
    stageEntries: [],
    tableMessages: [],
    rules: [
      {
        id: 'r6',
        clauseNo: '守则第六条',
        text: '不要在停电后单独进入档案库。',
        flagged: false,
      },
    ],
    zones: [
      {
        id: 'zone-dock',
        name: '旧码头入口（当前位置）',
        x: 10,
        y: 10,
        w: 100,
        h: 60,
        status: 'current',
        summary: '海雾弥漫的旧石阶。',
        rulesHint: '留意灯塔信号。',
      },
      {
        id: 'zone-archive',
        name: '东翼档案室',
        x: 140,
        y: 10,
        w: 100,
        h: 60,
        status: 'fog',
        summary: '应急蓝灯闪烁。',
        rulesHint: '17:15 后切换蓝灯。',
      },
    ],
    quests: [],
    assets: [
      {
        id: 'asset-bg',
        name: '雾港黄昏',
        category: 'scene_bg',
        url: '/bg-dock.png',
        tags: [],
        createdAt: '2026-01-01T00:00:00Z',
      },
    ],
    widgets: [
      {
        id: 'w1',
        title: '时钟面板',
        author: 'KP',
        description: '倒计时',
        html: '<div />',
      },
    ],
    activeWidgetId: 'w1',
    bridgeLogs: [],
    modelConfig: {
      puppetLiveEnabled: false,
      puppetBaseUrl: '',
      puppetApiKey: '',
      puppetModel: 'demo',
      agentMode: 'demo',
      agentBaseUrl: '',
      agentApiKey: '',
      agentModel: 'demo',
    },
    maxAutonomousTurns: 3,
    humanControlMode: 'director',
    ...overrides,
  };
}

function createMockRepo(
  baseCampaign: CampaignSnapshot,
  overrides: Partial<CampaignRepository> = {}
): {
  repo: CampaignRepository;
  calls: Record<string, unknown[][]>;
  emitRealtime: (ev: RealtimeSyncEvent) => void;
  emitAgentTrace: (payload: AgentTraceWsPayload) => void;
} {
  const calls: Record<string, unknown[][]> = {};
  const record = (name: string, ...args: unknown[]) => {
    calls[name] = calls[name] || [];
    calls[name].push(args);
  };

  let realtimeHandler: ((ev: RealtimeSyncEvent) => void) | null = null;
  let traceHandler: ((payload: AgentTraceWsPayload) => void) | null = null;

  const base = {
    setViewerRole: (role: Parameters<NonNullable<CampaignRepository['setViewerRole']>>[0]) => {
      record('setViewerRole', role);
    },
    getCampaign: async (role?: Parameters<CampaignRepository['getCampaign']>[0]) => {
      record('getCampaign', role);
      return {
        campaign: baseCampaign,
        checkpoints: [],
        storage: { campaignDir: '/tmp', sqlitePath: '/tmp/db', fileMappedDirs: [], sqliteTables: [] },
      };
    },
    resetCampaign: async () => {
      record('resetCampaign');
      return {
        campaign: baseCampaign,
        checkpoints: [],
        storage: { campaignDir: '/tmp', sqlitePath: '/tmp/db', fileMappedDirs: [], sqliteTables: [] },
      };
    },
    updateProjectSettings: async (patch: Parameters<CampaignRepository['updateProjectSettings']>[0]) => {
      record('updateProjectSettings', patch);
      return {
        campaign: {
          ...baseCampaign,
          humanControlMode: patch.humanControlMode ?? baseCampaign.humanControlMode,
          maxAutonomousTurns: patch.maxAutonomousTurns ?? baseCampaign.maxAutonomousTurns,
          diceRuleset: patch.diceRuleset ?? baseCampaign.diceRuleset,
        },
      };
    },
    stageDirect: async (payload: Parameters<CampaignRepository['stageDirect']>[0]) => {
      record('stageDirect', payload);
      return { campaign: baseCampaign };
    },
    runFreeBanter: async (payload?: Parameters<CampaignRepository['runFreeBanter']>[0]) => {
      record('runFreeBanter', payload);
      return { campaign: baseCampaign };
    },
    stopStageCascade: async () => {
      record('stopStageCascade');
      return { stopped: true };
    },
    stageSwipe: async (entryId: string, delta: number) => {
      record('stageSwipe', entryId, delta);
      return { campaign: baseCampaign };
    },
    stageRegenerate: async (entryId: string) => {
      record('stageRegenerate', entryId);
      return { campaign: baseCampaign };
    },
    sendTableMessage: async (payload: Parameters<CampaignRepository['sendTableMessage']>[0]) => {
      record('sendTableMessage', payload);
      return { campaign: baseCampaign };
    },
    createChannel: async (payload: Parameters<CampaignRepository['createChannel']>[0]) => {
      record('createChannel', payload);
      const newCh = {
        id: 'ch-new',
        name: payload.name || '新频道',
        kind: payload.kind,
        memberIds: payload.memberIds,
        createdBy: payload.createdBy || 'pl-human',
        createdAt: '2026-01-01T00:00:00Z',
      };
      return {
        channel: newCh,
        campaign: { ...baseCampaign, channels: [...baseCampaign.channels, newCh] },
      };
    },
    deleteChannel: async (channelId: string) => {
      record('deleteChannel', channelId);
      return {
        campaign: {
          ...baseCampaign,
          channels: baseCampaign.channels.filter((c) => c.id !== channelId),
        },
      };
    },
    uploadTableImages: async (files: File[] | FileList) => {
      record('uploadTableImages', files.length);
      return {
        images: Array.from(files).map((f, idx) => ({
          url: `/assets/uploads/chat-mock-${idx}.png`,
          name: f.name || `image-${idx + 1}.png`,
          mimeType: f.type || 'image/png',
        })),
      };
    },
    retryTableMessage: async (messageId: string) => {
      record('retryTableMessage', messageId);
      return { campaign: baseCampaign };
    },
    requestChecks: async (payload: Parameters<CampaignRepository['requestChecks']>[0]) => {
      record('requestChecks', payload);
      return { campaign: baseCampaign, batchId: 'batch-mock-1', messageIds: ['ooc-mock-1'] };
    },
    executeRoll: async (messageId: string) => {
      record('executeRoll', messageId);
      return { campaign: baseCampaign };
    },
    executeRollBatch: async (payload: Parameters<CampaignRepository['executeRollBatch']>[0]) => {
      record('executeRollBatch', payload);
      return {
        campaign: baseCampaign,
        resolvedMessageIds: ['kp-c1', 'kp-c2'],
        remainingPendingCount: 0,
      };
    },
    adjudicateRolls: async (payload: Parameters<CampaignRepository['adjudicateRolls']>[0]) => {
      record('adjudicateRolls', payload);
      return { campaign: baseCampaign, adjudicatedCount: 2 };
    },
    customRoll: async (payload: Parameters<CampaignRepository['customRoll']>[0]) => {
      record('customRoll', payload);
      return { campaign: baseCampaign };
    },
    startFreeChat: async (payload: Parameters<CampaignRepository['startFreeChat']>[0]) => {
      record('startFreeChat', payload);
      return { campaign: baseCampaign, completedTurns: 1 };
    },
    stopFreeChat: async (channel: string) => {
      record('stopFreeChat', channel);
      return { stopped: true };
    },
    toggleRuleFlag: async (ruleId: string) => {
      record('toggleRuleFlag', ruleId);
      return { campaign: baseCampaign };
    },
    moveZone: async (zoneId: string) => {
      record('moveZone', zoneId);
      return { campaign: baseCampaign };
    },
    updateMapBoard: async (patch: Parameters<CampaignRepository['updateMapBoard']>[0]) => {
      record('updateMapBoard', patch);
      return {
        campaign: {
          ...baseCampaign,
          mapBoard: {
            width: 1200,
            height: 780,
            pins: [],
            strokes: [],
            labels: [],
            ...(baseCampaign.mapBoard || {}),
            ...patch,
          },
        },
      };
    },
    uploadMapBackground: async (file: File) => {
      record('uploadMapBackground', file.name);
      return { backgroundUrl: '/assets/uploads/mock-bg.png', campaign: baseCampaign };
    },
    createMapPin: async (payload: Parameters<CampaignRepository['createMapPin']>[0]) => {
      record('createMapPin', payload);
      const pin = {
        id: 'pin-mock-1',
        x: payload.x,
        y: payload.y,
        label: payload.label,
        note: payload.note || '',
        tags: payload.tags || [],
        color: payload.color || '#dfa12b',
        icon: payload.icon || ('pin' as const),
        authorId: 'pl-human',
        authorName: '我',
        authorRole: 'pl' as const,
        visibility: payload.visibility || ('all' as const),
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      return { pin, campaign: baseCampaign };
    },
    updateMapPin: async (pinId: string, patch: Parameters<CampaignRepository['updateMapPin']>[1]) => {
      record('updateMapPin', pinId, patch);
      return {
        pin: {
          id: pinId,
          x: patch.x ?? 100,
          y: patch.y ?? 100,
          label: patch.label ?? '图钉',
          tags: patch.tags ?? [],
          color: patch.color ?? '#dfa12b',
          authorId: 'pl-human',
          authorName: '我',
          authorRole: 'pl' as const,
          visibility: 'all' as const,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        campaign: baseCampaign,
      };
    },
    deleteMapPin: async (pinId: string) => {
      record('deleteMapPin', pinId);
      return { campaign: baseCampaign };
    },
    createMapLabel: async (payload: Parameters<CampaignRepository['createMapLabel']>[0]) => {
      record('createMapLabel', payload);
      const label = {
        id: 'lbl-mock-1',
        x: payload.x,
        y: payload.y,
        text: payload.text,
        color: payload.color || '#dfa12b',
        fontSize: payload.fontSize || 14,
        badge: payload.badge !== false,
        authorId: 'pl-human',
        authorName: '我',
        visibility: payload.visibility || ('all' as const),
        createdAt: '2026-01-01T00:00:00Z',
      };
      return { label, campaign: baseCampaign };
    },
    updateMapLabel: async (labelId: string, patch: Parameters<CampaignRepository['updateMapLabel']>[1]) => {
      record('updateMapLabel', labelId, patch);
      return {
        label: {
          id: labelId,
          x: patch.x ?? 100,
          y: patch.y ?? 100,
          text: patch.text ?? '标签',
          color: patch.color ?? '#dfa12b',
          authorId: 'pl-human',
          authorName: '我',
          visibility: 'all' as const,
          createdAt: '2026-01-01T00:00:00Z',
        },
        campaign: baseCampaign,
      };
    },
    deleteMapLabel: async (labelId: string) => {
      record('deleteMapLabel', labelId);
      return { campaign: baseCampaign };
    },
    createMapStroke: async (payload: Parameters<CampaignRepository['createMapStroke']>[0]) => {
      record('createMapStroke', payload);
      const stroke = {
        id: 'stk-mock-1',
        points: payload.points,
        color: payload.color || '#e25c5c',
        width: payload.width || 3,
        authorId: 'pl-human',
        authorName: '我',
        visibility: payload.visibility || ('all' as const),
        createdAt: '2026-01-01T00:00:00Z',
      };
      return { stroke, campaign: baseCampaign };
    },
    deleteMapStroke: async (strokeId: string) => {
      record('deleteMapStroke', strokeId);
      return { campaign: baseCampaign };
    },
    createMapZone: async (payload: Parameters<CampaignRepository['createMapZone']>[0]) => {
      record('createMapZone', payload);
      const zone = {
        id: 'zone-mock-new',
        name: payload.name || '新区域',
        x: payload.x ?? 50,
        y: payload.y ?? 50,
        w: payload.w ?? 140,
        h: payload.h ?? 80,
        status: payload.status || ('explored' as const),
        summary: payload.summary || '',
        rulesHint: payload.rulesHint || '',
      };
      return { zone, campaign: baseCampaign };
    },
    updateMapZone: async (zoneId: string, patch: Parameters<CampaignRepository['updateMapZone']>[1]) => {
      record('updateMapZone', zoneId, patch);
      return { zone: { ...baseCampaign.zones[0], ...patch, id: zoneId }, campaign: baseCampaign };
    },
    deleteMapZone: async (zoneId: string) => {
      record('deleteMapZone', zoneId);
      return { campaign: baseCampaign };
    },
    toggleQuestObjective: async (questId: string, objectiveId: string) => {
      record('toggleQuestObjective', questId, objectiveId);
      return { campaign: baseCampaign };
    },
    selectWidget: async (widgetId: string) => {
      record('selectWidget', widgetId);
      return { campaign: { ...baseCampaign, activeWidgetId: widgetId } };
    },
    getWidgetTemplates: async () => {
      record('getWidgetTemplates');
      return {
        templates: [
          {
            id: 'rules-ledger',
            defaultWidgetId: 'rules-ledger',
            title: '规则手账',
            description: '规则条款模板',
            category: 'core' as const,
            icon: 'scroll' as const,
          },
          {
            id: 'exploration-map',
            defaultWidgetId: 'exploration-map',
            title: '探索地图',
            description: '交互探索地图模板',
            category: 'core' as const,
            icon: 'map' as const,
          },
        ],
      };
    },
    installWidgetTemplate: async (payload: {
      templateId: string;
      widgetId?: string;
      title?: string;
      duplicate?: boolean;
    }) => {
      record('installWidgetTemplate', payload);
      const id = payload.widgetId || payload.templateId;
      const widget = {
        id,
        templateId: payload.templateId,
        title: payload.title || payload.templateId,
        author: '预制模板',
        description: 'mounted template',
        html: '<html><body>template</body></html>',
      };
      return {
        alreadyInstalled: false,
        widget,
        campaign: {
          ...baseCampaign,
          widgets: [...baseCampaign.widgets.filter((w) => w.id !== id), widget],
          activeWidgetId: id,
        },
      };
    },
    createWidget: async (payload: { id?: string; title: string; description?: string; html?: string }) => {
      record('createWidget', payload);
      const id = payload.id || 'custom-new';
      const widget = {
        id,
        title: payload.title,
        author: '用户自定义',
        description: payload.description || '',
        html: payload.html || '<html><body>custom</body></html>',
      };
      return {
        widget,
        campaign: {
          ...baseCampaign,
          widgets: [...baseCampaign.widgets, widget],
          activeWidgetId: id,
        },
      };
    },
    updateWidget: async (widgetId: string, payload: { title?: string; description?: string; html?: string }) => {
      record('updateWidget', widgetId, payload);
      const updated = {
        ...(baseCampaign.widgets.find((w) => w.id === widgetId) || {
          id: widgetId,
          title: widgetId,
          author: '用户自定义',
          description: '',
          html: '',
        }),
        ...payload,
      };
      return {
        widget: updated,
        campaign: {
          ...baseCampaign,
          widgets: baseCampaign.widgets.map((w) => (w.id === widgetId ? updated : w)),
          activeWidgetId: widgetId,
        },
      };
    },
    deleteWidget: async (widgetId: string) => {
      record('deleteWidget', widgetId);
      const remaining = baseCampaign.widgets.filter((w) => w.id !== widgetId);
      return {
        campaign: {
          ...baseCampaign,
          widgets: remaining,
          activeWidgetId: remaining[0]?.id || '',
        },
      };
    },
    dispatchWidgetEvent: async (payload: {
      targetWidgetId?: string;
      eventType: string;
      sourcePane?: 'table' | 'stage' | 'agent' | 'host';
      sourceLabel?: string;
      payload?: Record<string, unknown>;
    }) => {
      record('dispatchWidgetEvent', payload);
      return {
        event: {
          id: 'wev-mock-1',
          targetWidgetId: payload.targetWidgetId || '*',
          eventType: payload.eventType,
          sourcePane: payload.sourcePane || 'host',
          sourceLabel: payload.sourceLabel || '宿主',
          payload: payload.payload || {},
          timestamp: '20:30',
        },
        campaign: baseCampaign,
      };
    },
    cycleWidget: async () => {
      record('cycleWidget');
      return { campaign: baseCampaign };
    },
    postWidgetEvent: async (
      widgetId: string,
      action: string,
      payload: Record<string, unknown>,
      target?: 'table' | 'stage' | 'both' | 'host',
      requestId?: string
    ) => {
      record('postWidgetEvent', widgetId, action, payload, target, requestId);
      return { campaign: baseCampaign };
    },
    updateSettings: async (patch: Parameters<CampaignRepository['updateSettings']>[0]) => {
      record('updateSettings', patch);
      const { applyToAllAgents: _a, applyToAllPuppets: _p, ...modelPatch } = patch;
      return {
        campaign: {
          ...baseCampaign,
          modelConfig: {
            ...baseCampaign.modelConfig,
            ...modelPatch,
          },
        },
      };
    },
    saveCheckpoint: async (label?: string) => {
      record('saveCheckpoint', label);
      const ckpt = { id: 'ckpt-1', label: label || 'manual', createdAt: '2026-01-01T00:00:00Z' };
      return { checkpoint: ckpt, checkpoints: [ckpt] };
    },
    restoreCheckpoint: async (ckptId: string) => {
      record('restoreCheckpoint', ckptId);
      return { campaign: baseCampaign };
    },
    switchOutfit: async (
      puppetId: string,
      payload: Parameters<CampaignRepository['switchOutfit']>[1]
    ) => {
      record('switchOutfit', puppetId, payload);
      return { campaign: baseCampaign };
    },
    updatePuppetVisuals: async (
      puppetId: string,
      payload: Parameters<CampaignRepository['updatePuppetVisuals']>[1]
    ) => {
      record('updatePuppetVisuals', puppetId, payload);
      return { campaign: baseCampaign };
    },
    updateAgentConfig: async (
      agentId: string,
      payload: Parameters<CampaignRepository['updateAgentConfig']>[1]
    ) => {
      record('updateAgentConfig', agentId, payload);
      return {
        campaign: {
          ...baseCampaign,
          agents: baseCampaign.agents.map((a) =>
            a.id === agentId
              ? {
                  ...a,
                  ...(payload.mcpServers !== undefined ? { mcpServers: payload.mcpServers } : {}),
                  ...(payload.allowSelfEdit !== undefined
                    ? { allowSelfEdit: payload.allowSelfEdit }
                    : {}),
                }
              : a
          ),
        },
      };
    },
    updateAgentProfile: async (
      agentId: string,
      payload: Parameters<CampaignRepository['updateAgentProfile']>[1]
    ) => {
      record('updateAgentProfile', agentId, payload);
      return { campaign: baseCampaign };
    },
    saveAgentWorkspaceFile: async (agentId: string, path: string, content: string) => {
      record('saveAgentWorkspaceFile', agentId, path, content);
      return { campaign: baseCampaign };
    },
    triggerAgentSelfModify: async (agentId: string, prompt?: string) => {
      record('triggerAgentSelfModify', agentId, prompt);
      return { campaign: baseCampaign };
    },
    discoverModels: async (extraProviders?: Parameters<CampaignRepository['discoverModels']>[0]) => {
      record('discoverModels', extraProviders);
      return {
        fetchedAt: '2026-12-02T03:00:00Z',
        providers: [],
        models: [],
      } as ModelCatalogResponse;
    },
    inspectAgentPi: async (
      agentId: string,
      viewerRole?: Parameters<CampaignRepository['inspectAgentPi']>[1],
      limit?: number
    ) => {
      record('inspectAgentPi', agentId, viewerRole, limit);
      return {
        agentId,
        agentName: baseCampaign.agents.find((a) => a.id === agentId)?.name || agentId,
        agentKind: baseCampaign.agents.find((a) => a.id === agentId)?.kind || 'ai_pl',
        firewallBlocked: false,
        process: {
          sessionActive: true,
          sessionId: 'sess-test-1',
          sessionFile: '/tmp/sess.jsonl',
          cwd: `/tmp/players/${agentId}`,
          model: 'group/free-lab',
          baseUrl: 'http://127.0.0.1:3425',
          thinkingLevel: 'medium',
          isStreaming: false,
          activityState: 'idle',
          status: '待命',
          totalEntries: 12,
          estimatedContextTokens: 4096,
          usageSummary: { input: 2048, output: 512, cacheRead: 1024 },
          compactionCount: 0,
          lastUpdatedAt: '2026-12-02T03:00:00Z',
        },
        live: {
          thinkingText: '',
          draftText: '',
          activeToolName: null,
          events: [],
        },
        timeline: [],
        systemPrompt: '# System Prompt',
        contextFiles: [],
        capabilities: {
          codemodeEnabled: true,
          codemodeMode: 'on',
          mcpServers: [],
          mcpErrors: [],
          activeTools: ['read', 'post_table_message'],
          toolsGrouped: {
            builtin: ['read'],
            trpg: ['post_table_message'],
            kp: [],
            hindsight: [],
            mcp: [],
            codemode: [],
            extension: [],
          },
          loadedExtensions: [],
          loadedSkills: [],
          extensionErrors: [],
          configuredExtensionPaths: [],
          configuredSkillPaths: [],
          hindsightRag: { enabled: false },
        },
      } as AgentPiInspection;
    },
    getPuppetContextFiles: async (puppetId: string) => {
      record('getPuppetContextFiles', puppetId);
      return { puppetId, puppetName: puppetId, contextFiles: [] };
    },
    savePuppetContextFile: async (puppetId: string, filePath: string, content: string) => {
      record('savePuppetContextFile', puppetId, filePath, content);
      return { savedPath: filePath, scope: 'puppet', contextFiles: [] };
    },
    popDirector: async (frameId?: string, reason?: string) => {
      record('popDirector', frameId, reason);
      return {
        campaign: {
          ...baseCampaign,
          directorStack: (baseCampaign.directorStack || []).filter((f) => f.id !== frameId),
        },
      };
    },
    clearDirectors: async () => {
      record('clearDirectors');
      return { campaign: { ...baseCampaign, directorStack: [] } };
    },
    getLlmWiki: async () => {
      record('getLlmWiki');
      return { wikiDir: '/tmp/llmwiki', isExternal: false, relLabel: 'llmwiki/', pageCount: 1, pages: [] };
    },
    readLlmWikiPage: async (pagePath: string) => {
      record('readLlmWikiPage', pagePath);
      return { ok: true, path: pagePath, content: '# Index', wikiDir: '/tmp/llmwiki' };
    },
    saveLlmWikiPage: async (pagePath: string, content: string) => {
      record('saveLlmWikiPage', pagePath, content);
      return {
        ok: true,
        path: pagePath,
        wikiDir: '/tmp/llmwiki',
        overview: { wikiDir: '/tmp/llmwiki', isExternal: false, relLabel: 'llmwiki/', pageCount: 1, pages: [] },
      };
    },
    deleteLlmWikiPage: async (pagePath: string) => {
      record('deleteLlmWikiPage', pagePath);
      return {
        ok: true,
        path: pagePath,
        wikiDir: '/tmp/llmwiki',
        overview: { wikiDir: '/tmp/llmwiki', isExternal: false, relLabel: 'llmwiki/', pageCount: 0, pages: [] },
      };
    },
    exportAgentBundle: async (agentId: string, sharedId?: string) => {
      record('exportAgentBundle', agentId, sharedId);
      return { bundle: { schema: 'tttrpge-agent-bundle/v1', agent: { id: agentId } } };
    },
    importAgentBundle: async (payload: Record<string, unknown>) => {
      record('importAgentBundle', payload);
      return { campaign: baseCampaign };
    },
    publishAgentToSharedVault: async (agentId: string, payload?: Record<string, unknown>) => {
      record('publishAgentToSharedVault', agentId, payload);
      return {
        sharedId: 'shared-1',
        vaultDir: '/tmp/shared-agents',
        agentDir: '/tmp/shared-agents/shared-1',
        summary: {
          sharedId: 'shared-1',
          dirPath: '/tmp/shared-agents/shared-1',
          name: '阿杰',
          kind: 'ai_pl' as const,
          titleBadge: '共享桌友',
          archetype: '推演型',
          bio: '',
          avatarUrl: '',
          accentColor: '#44b5ad',
          diceColor: '#dfa12b',
          hasAgentsMd: true,
          hasPuppetCard: false,
          workspaceFileCount: 1,
          memoryEntryCount: 2,
          sharedHindsightBankId: 'tttrpge-shared-agent-shared-1',
          updatedAt: '2026-12-03T00:00:00Z',
        },
        campaign: baseCampaign,
      };
    },
    updateAgentSharedRef: async (agentId: string, sharedRef: unknown) => {
      record('updateAgentSharedRef', agentId, sharedRef);
      return { campaign: baseCampaign };
    },
    listSharedAgents: async (vaultDir?: string) => {
      record('listSharedAgents', vaultDir);
      return { vaultDir: vaultDir || '/tmp/shared-agents', agents: [] };
    },
    mountSharedAgent: async (sharedId: string, payload?: Record<string, unknown>) => {
      record('mountSharedAgent', sharedId, payload);
      return { campaign: baseCampaign, vaultDir: '/tmp/shared-agents' };
    },
    connectRealtime: (
      onSync: (ev: RealtimeSyncEvent) => void,
      onAgentTrace?: (payload: AgentTraceWsPayload) => void
    ) => {
      record('connectRealtime');
      realtimeHandler = onSync;
      traceHandler = onAgentTrace || null;
      return () => {
        record('disconnectRealtime');
        realtimeHandler = null;
        traceHandler = null;
      };
    },
    ...overrides,
  } as unknown as CampaignRepository;

  return {
    repo: base,
    calls,
    emitRealtime: (ev: RealtimeSyncEvent) => {
      realtimeHandler?.(ev);
    },
    emitAgentTrace: (payload: AgentTraceWsPayload) => {
      traceHandler?.(payload);
    },
  };
}

describe('ObservableStore & Cached Selector', () => {
  it('subscribes, notifies on state change, skips no-op updates, and unsubscribes', () => {
    const store = createObservableStore({ count: 0, label: 'init' });
    let notifications = 0;
    const unsub = store.subscribe(() => {
      notifications += 1;
    });

    // No-op partial update should not notify
    store.setState({ count: 0 });
    expect(notifications).toBe(0);

    // Partial update notifies
    store.setState({ count: 1 });
    expect(store.getState()).toEqual({ count: 1, label: 'init' });
    expect(notifications).toBe(1);

    // Functional update notifies
    store.setState((prev) => ({ ...prev, label: 'updated' }));
    expect(store.getState()).toEqual({ count: 1, label: 'updated' });
    expect(notifications).toBe(2);

    // Unsubscribe stops notifications
    unsub();
    store.setState({ count: 2 });
    expect(notifications).toBe(2);
    expect(store.getState().count).toBe(2);
  });

  it('caches object selector snapshots across identical or unrelated state updates', () => {
    const selectSlice = createCachedSelector((s: { a: number; b: number; other: string }) => ({
      a: s.a,
      b: s.b,
    }));

    const s1 = { a: 1, b: 2, other: 'x' };
    const snap1 = selectSlice(s1);
    const snap1Again = selectSlice(s1);
    expect(snap1Again).toBe(snap1); // strict reference equality

    // Unrelated field changes -> fresh object from raw selector, but cached ref returned!
    const s2 = { a: 1, b: 2, other: 'y' };
    const snap2 = selectSlice(s2);
    expect(snap2).toBe(snap1);
    expect(shallowEqual(snap1, { a: 1, b: 2 })).toBe(true);

    // Relevant field changes -> new snapshot reference
    const s3 = { a: 99, b: 2, other: 'y' };
    const snap3 = selectSlice(s3);
    expect(snap3).not.toBe(snap1);
    expect(snap3).toEqual({ a: 99, b: 2 });
  });
});

describe('deriveStageViewState & StageViewModel', () => {
  it('derives correct action kind, labels, and submit eligibility across control modes & roles', () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign, userRole: 'human_pl', controlMode: 'director' });

    // director + empty draft -> autonomous wake ("唤醒角色甲")
    const directorEmpty = deriveStageViewState(store.getState(), '');
    expect(directorEmpty.myPuppetName).toBe('角色甲');
    expect(directorEmpty.activeOutfitName).toBe('米白风衣');
    expect(directorEmpty.sceneBannerUrl).toBe('/bg-dock.png');
    expect(directorEmpty.canAutonomousWake).toBe(true);
    expect(directorEmpty.canSubmit).toBe(true);
    expect(directorEmpty.primaryActionKind).toBe('wake');
    expect(directorEmpty.primaryActionLabel).toBe('唤醒角色甲');

    // director + non-empty draft -> micro_direct ("微操导演")
    const directorDraft = deriveStageViewState(store.getState(), '压低声音观察门廊');
    expect(directorDraft.canSubmit).toBe(true);
    expect(directorDraft.primaryActionKind).toBe('micro_direct');
    expect(directorDraft.primaryActionLabel).toBe('微操导演');

    // manual + empty draft -> disabled
    store.setState({ controlMode: 'manual' });
    const manualEmpty = deriveStageViewState(store.getState(), '   ');
    expect(manualEmpty.canAutonomousWake).toBe(false);
    expect(manualEmpty.canSubmit).toBe(false);
    expect(manualEmpty.primaryActionKind).toBe('manual');
    expect(manualEmpty.primaryActionLabel).toBe('演出');

    // manual + non-empty draft -> enabled
    const manualDraft = deriveStageViewState(store.getState(), '角色甲缓缓推开铁门。');
    expect(manualDraft.canSubmit).toBe(true);
    expect(manualDraft.primaryActionKind).toBe('manual');

    // auto + empty draft -> autonomous wake enabled
    store.setState({ controlMode: 'auto' });
    const autoEmpty = deriveStageViewState(store.getState(), '');
    expect(autoEmpty.canAutonomousWake).toBe(true);
    expect(autoEmpty.canSubmit).toBe(true);
    expect(autoEmpty.primaryActionKind).toBe('wake');
    expect(autoEmpty.primaryActionLabel).toBe('唤醒角色甲');

    // human_kp + narrator -> kp_narrate (empty disabled, non-empty enabled)
    store.setState({ userRole: 'human_kp' });
    const kpNarratorEmpty = deriveStageViewState(store.getState(), '', 'narrator');
    expect(kpNarratorEmpty.canAutonomousWake).toBe(false);
    expect(kpNarratorEmpty.canSubmit).toBe(false);
    expect(kpNarratorEmpty.primaryActionKind).toBe('kp_narrate');
    expect(kpNarratorEmpty.primaryActionLabel).toBe('公告并顺演');

    const kpNarratorDraft = deriveStageViewState(store.getState(), '远方传来钟声', 'narrator');
    expect(kpNarratorDraft.canSubmit).toBe(true);
    expect(kpNarratorDraft.primaryActionKind).toBe('kp_narrate');

    // human_kp + puppet target -> wake when empty, micro_direct when non-empty
    const kpPuppetEmpty = deriveStageViewState(store.getState(), '', 'puppet-chenmo');
    expect(kpPuppetEmpty.canAutonomousWake).toBe(true);
    expect(kpPuppetEmpty.canSubmit).toBe(true);
    expect(kpPuppetEmpty.primaryActionKind).toBe('wake');
    expect(kpPuppetEmpty.primaryActionLabel).toBe('唤醒演出');

    const kpPuppetDraft = deriveStageViewState(store.getState(), '露出警觉神情', 'puppet-chenmo');
    expect(kpPuppetDraft.canSubmit).toBe(true);
    expect(kpPuppetDraft.primaryActionKind).toBe('micro_direct');
    expect(kpPuppetDraft.primaryActionLabel).toBe('微操唤醒');
  });

  it('stageVM.changeControlMode updates store & persists via repository', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign, userRole: 'human_pl', controlMode: 'director' });
    const { repo, calls } = createMockRepo(campaign);
    const stageVM = createStageViewModel(store, repo);

    await stageVM.changeControlMode('manual');

    expect(store.getState().controlMode).toBe('manual');
    expect(calls.updateProjectSettings).toEqual([[{ humanControlMode: 'manual' }]]);
  });

  it('stageVM.submitOrWake sends empty text wake payload in director mode and blocks empty manual submit', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign, userRole: 'human_pl', controlMode: 'director' });
    const { repo, calls } = createMockRepo(campaign);
    const stageVM = createStageViewModel(store, repo);

    const woke = await stageVM.submitOrWake('');
    expect(woke).toBe(true);
    expect(calls.stageDirect).toEqual([
      [{ text: '', targetPuppetId: 'puppet-pc1', mode: 'director' }],
    ]);
    expect(store.getState().isBusy).toBe(false);

    // Manual mode with empty text must NOT call stageDirect
    store.setState({ controlMode: 'manual' });
    const blocked = await stageVM.submitOrWake('   ');
    expect(blocked).toBe(false);
    expect(calls.stageDirect.length).toBe(1);
  });
});

describe('@Mention & @all![exclude] Autocomplete State Machine', () => {
  const peers: PiAgentProfile[] = [
    makeAgent({ id: 'kp-core', name: 'KP', kind: 'kp', titleBadge: '守秘人' }),
    makeAgent({
      id: 'pl-azhe',
      name: '阿哲',
      kind: 'ai_pl',
      titleBadge: '激进派',
      boundPuppetName: '陈默',
    }),
    makeAgent({
      id: 'pl-su',
      name: '苏苏',
      kind: 'ai_pl',
      titleBadge: '细节控',
      boundPuppetName: '时夏',
    }),
  ];

  it('lists @全体成员, @all![除外成员], and all peers on bare @', () => {
    const pop = computeMentionPopoverState('@', 1, peers);
    expect(pop.isOpen).toBe(true);
    expect(pop.isExcludeMode).toBe(false);
    expect(pop.suggestions.map((s) => s.kind)).toEqual([
      'broadcast_all',
      'broadcast_filter',
      'agent',
      'agent',
      'agent',
    ]);

    // Apply @全体成员
    const appliedAll = applyMentionChoice('@', 1, pop.suggestions[0]);
    expect(appliedAll.nextDraft).toBe('@全体成员 ');
    expect(appliedAll.nextCursor).toBe('@全体成员 '.length);

    // Apply @all![除外成员] opens bracket and places cursor inside
    const appliedFilter = applyMentionChoice('大家来看 @al', 9, pop.suggestions[1]);
    expect(appliedFilter.nextDraft).toBe('大家来看 @all![] ');
    expect(appliedFilter.nextCursor).toBe('大家来看 @all!['.length);
  });

  it('supports @all![ exclusion mode, multi-exclusion comma appending, and duplicate filtering', () => {
    // Cursor right inside @all![]
    const draft1 = '@all![] ';
    const cursor1 = '@all!['.length;
    const pop1 = computeMentionPopoverState(draft1, cursor1, peers);
    expect(pop1.isOpen).toBe(true);
    expect(pop1.isExcludeMode).toBe(true);
    expect(pop1.suggestions.map((s) => s.id)).toEqual(['ex-kp-core', 'ex-pl-azhe', 'ex-pl-su']);

    // Pick KP -> @all![KP] with cursor before ]
    const step1 = applyMentionChoice(draft1, cursor1, pop1.suggestions[0]);
    expect(step1.nextDraft).toBe('@all![KP] ');
    expect(step1.nextCursor).toBe('@all![KP'.length);

    // User types comma to exclude a second peer: @all![KP,] -> KP is filtered out!
    const draft2 = '@all![KP,] ';
    const cursor2 = '@all![KP,'.length;
    const pop2 = computeMentionPopoverState(draft2, cursor2, peers);
    expect(pop2.isOpen).toBe(true);
    expect(pop2.isExcludeMode).toBe(true);
    expect(pop2.suggestions.map((s) => s.id)).toEqual(['ex-pl-azhe', 'ex-pl-su']);

    // User types partial token "阿" -> narrows to 阿哲
    const draft2Partial = '@all![KP,阿] ';
    const cursor2Partial = '@all![KP,阿'.length;
    const pop2Partial = computeMentionPopoverState(draft2Partial, cursor2Partial, peers);
    expect(pop2Partial.suggestions.length).toBe(1);
    expect(pop2Partial.suggestions[0].kind).toBe('exclude_agent');

    // Pick 阿哲 -> replaces trailing token cleanly without doubling bracket
    const step2 = applyMentionChoice(draft2Partial, cursor2Partial, pop2Partial.suggestions[0]);
    expect(step2.nextDraft).toBe('@all![KP,阿哲] ');
    expect(step2.nextCursor).toBe('@all![KP,阿哲'.length);

    // Adding another comma filters out BOTH KP and 阿哲 (duplicate filtering)
    const draft3 = '@all![KP,阿哲,] ';
    const cursor3 = '@all![KP,阿哲,'.length;
    const pop3 = computeMentionPopoverState(draft3, cursor3, peers);
    expect(pop3.suggestions.map((s) => s.id)).toEqual(['ex-pl-su']);

    // Escape in exclude mode jumps cursor past closing bracket
    const esc = dismissMentionPopover(step2.nextDraft, step2.nextCursor, true);
    expect(esc.nextDraft).toBe('@all![KP,阿哲] ');
    expect(esc.nextCursor).toBe('@all![KP,阿哲]'.length);
  });

  it('triggers mid-sentence after CJK characters or punctuation without spaces, while ignoring emails', () => {
    // Mid-sentence directly after Chinese character (no space!)
    const draftCjk = '我觉得这里应该让@阿 看看';
    const cursorCjk = '我觉得这里应该让@阿'.length;
    const popCjk = computeMentionPopoverState(draftCjk, cursorCjk, peers);
    expect(popCjk.isOpen).toBe(true);
    expect(popCjk.suggestions.map((s) => s.id)).toEqual(['pl-azhe']);

    // Applying mid-sentence avoids double space when afterCursor already starts with space
    const appliedMid = applyMentionChoice(draftCjk, cursorCjk, popCjk.suggestions[0]);
    expect(appliedMid.nextDraft).toBe('我觉得这里应该让@阿哲 看看');
    expect(appliedMid.nextCursor).toBe('我觉得这里应该让@阿哲'.length);

    // Mid-sentence right after Chinese comma + second @ in same message
    const draftSecond = '刚才@KP说过，现在问问@';
    const popSecond = computeMentionPopoverState(draftSecond, draftSecond.length, peers);
    expect(popSecond.isOpen).toBe(true);
    const kpItem = popSecond.suggestions.find((s) => s.id === 'kp-core')!;
    const appliedSecond = applyMentionChoice(draftSecond, draftSecond.length, kpItem);
    expect(appliedSecond.nextDraft).toBe('刚才@KP说过，现在问问@KP ');

    // Mid-sentence @all![...] directly after Chinese text
    const draftFilter = '先问问@al';
    const popFilter = computeMentionPopoverState(draftFilter, draftFilter.length, peers);
    const filterItem = popFilter.suggestions.find((s) => s.kind === 'broadcast_filter')!;
    const appliedFilter = applyMentionChoice(draftFilter, draftFilter.length, filterItem);
    expect(appliedFilter.nextDraft).toBe('先问问@all![] ');
    expect(appliedFilter.nextCursor).toBe('先问问@all!['.length);

    // Must NOT trigger inside email addresses
    const popEmail = computeMentionPopoverState('联系 test@kp', '联系 test@kp'.length, peers);
    expect(popEmail.isOpen).toBe(false);
  });
});

describe('TableViewModel, CanvasViewModel, WorkspaceViewModel & ManagementViewModel', () => {
  it('tableVM switches channels and sends messages with correct role/controlMode flags', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({
      campaign,
      userRole: 'human_pl',
      controlMode: 'auto',
      aiPaused: true,
    });
    const { repo, calls } = createMockRepo(campaign);
    const tableVM = createTableViewModel(store, repo);

    tableVM.selectChannel('dm-azhe');
    expect(store.getState().activeChannelId).toBe('dm-azhe');

    await tableVM.sendMessage('偷偷商量一下', 'dm-azhe');
    expect(calls.sendTableMessage).toEqual([
      [
        {
          text: '偷偷商量一下',
          channel: 'dm-azhe',
          asRole: 'human_pl',
          aiPaused: true,
          autoActStage: true,
          sticker: undefined,
        },
      ],
    ]);
    expect(store.getState().isBusy).toBe(false);

    tableVM.toggleAiPaused();
    expect(store.getState().aiPaused).toBe(false);
  });

  it('tableVM.sendMessage renders optimistic message immediately and reconciles on resolve or drop', async () => {
    const campaign = makeCampaign();
    const initialCount = campaign.tableMessages.length;
    const store = createAppModelStore({ campaign, userRole: 'human_pl' });
    const { repo } = createMockRepo(campaign);

    let resolveSend!: (val: { campaign: CampaignSnapshot }) => void;
    repo.sendTableMessage = () =>
      new Promise<{ campaign: CampaignSnapshot }>((res) => {
        resolveSend = res;
      });

    const tableVM = createTableViewModel(store, repo);
    const pending = tableVM.sendMessage('立刻出现测试', 'main');

    // Synchronously visible BEFORE HTTP returns!
    expect(store.getState().isBusy).toBe(true);
    expect(store.getState().campaign?.tableMessages.length).toBe(initialCount + 1);
    const optMsg = store.getState().campaign!.tableMessages.at(-1)!;
    expect(optMsg.id.startsWith('ooc-opt-')).toBe(true);
    expect(optMsg.body).toBe('立刻出现测试');

    // Authoritative server response cleanly replaces the optimistic message (no duplicate)
    const serverCamp: CampaignSnapshot = {
      ...campaign,
      tableMessages: [
        ...campaign.tableMessages,
        {
          ...optMsg,
          id: 'ooc-u-server-1',
        },
      ],
    };
    resolveSend({ campaign: serverCamp });
    await pending;

    expect(store.getState().isBusy).toBe(false);
    expect(store.getState().campaign?.tableMessages.length).toBe(initialCount + 1);
    expect(store.getState().campaign?.tableMessages.at(-1)?.id).toBe('ooc-u-server-1');

    // Network drop fallback: reconciles via repo.getCampaign() instead of losing state or leaving isBusy stuck
    let fallbackCalled = false;
    repo.sendTableMessage = async () => {
      throw new Error('socket hang up');
    };
    repo.getCampaign = async () => {
      fallbackCalled = true;
      return { campaign: serverCamp, projects: [], checkpoints: [], storage: null as never };
    };
    await tableVM.sendMessage('断网测试', 'main');
    expect(fallbackCalled).toBe(true);
    expect(store.getState().isBusy).toBe(false);
    expect(store.getState().campaign?.tableMessages.length).toBe(initialCount + 1);
  });

  it('canvasVM routes rule questioning through tableVM and switches mobileTab to table', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign, activeChannelId: 'dm-azhe', mobileTab: 'canvas' });
    const { repo, calls } = createMockRepo(campaign);
    const tableVM = createTableViewModel(store, repo);
    const canvasVM = createCanvasViewModel(store, repo, tableVM);

    await canvasVM.questionRule(campaign.rules[0]);
    expect(store.getState().activeChannelId).toBe('main');
    expect(store.getState().mobileTab).toBe('table');
    expect(calls.sendTableMessage.length).toBe(1);
    const sentArg = calls.sendTableMessage[0][0] as { text: string; channel: string };
    expect(sentArg.channel).toBe('main');
    expect(sentArg.text).toContain('守则第六条');
  });

  it('workspaceVM initializes via repo, handles realtime sync & notices, and cleans up on dispose', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore();
    const { repo, calls, emitRealtime } = createMockRepo(campaign);
    const workspaceVM = createWorkspaceViewModel(store, repo);

    const cleanup = workspaceVM.init();
    await Promise.resolve();
    await Promise.resolve();

    expect(store.getState().campaign?.id).toBe('camp-demo');
    expect(store.getState().selectedZoneId).toBe('zone-dock');

    emitRealtime({
      campaign: { ...campaign, currentTime: '17:00' },
      notice: { text: '舞台有新演出', targetTab: 'stage' },
    });
    expect(store.getState().campaign?.currentTime).toBe('17:00');
    expect(store.getState().mobileBridgeNotice).toEqual({
      text: '舞台有新演出',
      targetTab: 'stage',
    });

    workspaceVM.setMobileTab('table');
    workspaceVM.followNotice();
    expect(store.getState().mobileTab).toBe('stage');
    expect(store.getState().mobileBridgeNotice).toBeNull();

    cleanup();
    expect(calls.disconnectRealtime?.length).toBe(1);
  });

  it('managementVM saves checkpoints and binds assets cleanly', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign });
    applyServerPayload(store, { campaign });
    const { repo, calls } = createMockRepo(campaign);
    const managementVM = createManagementViewModel(store, repo);

    await managementVM.saveCheckpoint('第1幕存档');
    expect(store.getState().checkpoints.length).toBe(1);
    expect(store.getState().checkpoints[0].label).toBe('第1幕存档');

    await managementVM.bindAssetToPuppet('puppet-pc1', 'outfit', {
      id: 'a1',
      name: '透明雨衣',
      category: 'outfit',
      url: '/raincoat.png',
      tags: [],
      description: '雨夜防水造型',
      createdAt: '2026-01-01T00:00:00Z',
    });
    expect(calls.switchOutfit).toEqual([
      [
        'puppet-pc1',
        {
          newOutfit: {
            name: '透明雨衣',
            description: '雨夜防水造型',
            avatarUrl: '/raincoat.png',
            visualPromptNote: '雨夜防水造型',
          },
        },
      ],
    ]);
  });
});


describe('ModelPickerViewModel & Live Catalog Filtering', () => {
  const sampleCatalog: ModelCatalogResponse = {
    fetchedAt: '2026-12-02T03:10:00Z',
    providers: [
      {
        id: 'gateway-a',
        name: 'Primary Gateway',
        api: 'openai-completions',
        monogram: 'PG',
        accentColor: '#dfa12b',
        baseUrl: 'https://gateway-a.example/v1',
        apiKey: 'sk-gateway-a',
        status: 'online',
        latencyMs: 14,
        modelCount: 3,
      },
      {
        id: 'local-b',
        name: 'Local Inference',
        api: 'openai-responses',
        monogram: 'LI',
        accentColor: '#44b5ad',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'sk-local-b',
        status: 'online',
        latencyMs: 6,
        modelCount: 2,
      },
    ],
    models: [
      {
        id: 'group/free-lab',
        displayName: 'Free Lab Reasoning',
        api: 'openai-completions',
        providerId: 'gateway-a',
        providerName: 'Primary Gateway',
        providerMonogram: 'PG',
        providerAccent: '#dfa12b',
        baseUrl: 'https://gateway-a.example/v1',
        apiKey: 'sk-gateway-a',
        ownedBy: 'primary-router',
        contextWindow: 1048576,
        maxOutputTokens: 32768,
        inputModalities: ['text', 'image'],
        outputModalities: ['text'],
        reasoning: true,
        reasoningLevels: ['low', 'medium', 'high'],
        toolCall: true,
        categories: ['chat', 'reasoning', 'vision'],
      },
      {
        id: 'decider-fast',
        displayName: 'Decider Fast',
        api: 'openai-completions',
        providerId: 'gateway-a',
        providerName: 'Primary Gateway',
        providerMonogram: 'PG',
        providerAccent: '#dfa12b',
        baseUrl: 'https://gateway-a.example/v1',
        apiKey: 'sk-gateway-a',
        ownedBy: 'typesafe-s1',
        contextWindow: 32768,
        maxOutputTokens: 1024,
        inputModalities: ['text'],
        outputModalities: ['text'],
        reasoning: false,
        reasoningLevels: [],
        toolCall: false,
        categories: ['fast'],
      },
      {
        id: 'text-embedding-3-small',
        displayName: 'Embedding Small',
        api: 'openai-completions',
        providerId: 'gateway-a',
        providerName: 'Primary Gateway',
        providerMonogram: 'PG',
        providerAccent: '#dfa12b',
        baseUrl: 'https://gateway-a.example/v1',
        apiKey: 'sk-gateway-a',
        ownedBy: 'openai',
        contextWindow: 8192,
        inputModalities: ['text'],
        outputModalities: ['embedding'],
        reasoning: false,
        reasoningLevels: [],
        toolCall: false,
        categories: ['embedding'],
      },
      {
        id: 'Qwen3.6-35B-A3B-oQ4e',
        displayName: 'Qwen 3.6 Local',
        api: 'openai-responses',
        providerId: 'local-b',
        providerName: 'Local Inference',
        providerMonogram: 'LI',
        providerAccent: '#44b5ad',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'sk-local-b',
        ownedBy: 'qwen-local',
        contextWindow: 262144,
        maxOutputTokens: 16384,
        inputModalities: ['text'],
        outputModalities: ['text'],
        reasoning: true,
        reasoningLevels: ['on', 'off'],
        toolCall: true,
        categories: ['chat', 'reasoning'],
      },
      {
        id: 'd3-mini-oQ8e',
        displayName: 'D3 Mini Fast',
        api: 'openai-responses',
        providerId: 'local-b',
        providerName: 'Local Inference',
        providerMonogram: 'LI',
        providerAccent: '#44b5ad',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'sk-local-b',
        ownedBy: 'mlx',
        contextWindow: 128000,
        inputModalities: ['text'],
        outputModalities: ['text'],
        reasoning: false,
        reasoningLevels: [],
        toolCall: true,
        categories: ['chat', 'fast'],
      },
    ],
  };

  it('formats token counts accurately for power-of-two and decimal sizes', () => {
    expect(formatTokenCount(1048576)).toBe('1.0M');
    expect(formatTokenCount(262144)).toBe('256K');
    expect(formatTokenCount(32768)).toBe('32K');
    expect(formatTokenCount(128000)).toBe('128K');
    expect(formatTokenCount(512)).toBe('512');
    expect(formatTokenCount(undefined)).toBe('—');
    expect(formatTokenCount(0)).toBe('—');
  });

  it('filters catalog by provider, category counts, and search across id/displayName/ownedBy', () => {
    const allRes = filterModelCatalog(sampleCatalog, {
      providerId: 'all',
      category: 'all',
      query: '',
    });
    expect(allRes.totalInProvider).toBe(5);
    expect(allRes.models.length).toBe(5);
    expect(allRes.categoryCounts).toEqual({
      all: 5,
      chat: 3,
      reasoning: 2,
      vision: 1,
      fast: 2,
      other: 1,
    });

    // Provider filter + reasoning category
    const localReasoning = filterModelCatalog(sampleCatalog, {
      providerId: 'local-b',
      category: 'reasoning',
      query: '',
    });
    expect(localReasoning.totalInProvider).toBe(2);
    expect(localReasoning.categoryCounts.fast).toBe(1);
    expect(localReasoning.models.map((m) => m.id)).toEqual(['Qwen3.6-35B-A3B-oQ4e']);

    // Search by ownedBy
    const byOwner = filterModelCatalog(sampleCatalog, {
      providerId: 'all',
      category: 'all',
      query: 'typesafe-s1',
    });
    expect(byOwner.models.map((m) => m.id)).toEqual(['decider-fast']);

    // Search by displayName
    const byDisplay = filterModelCatalog(sampleCatalog, {
      providerId: 'all',
      category: 'vision',
      query: 'free lab',
    });
    expect(byDisplay.models.map((m) => m.id)).toEqual(['group/free-lab']);

    // Other category catches embedding
    const otherCat = filterModelCatalog(sampleCatalog, {
      providerId: 'all',
      category: 'other',
      query: '',
    });
    expect(otherCat.models.map((m) => m.id)).toEqual(['text-embedding-3-small']);
  });

  it('modelPickerVM loads catalog with cache, probes custom providers with protocols, and removes them cleanly', async () => {
    const campaign = makeCampaign();
    const { repo, calls } = createMockRepo(campaign, {
      discoverModels: async (extraProviders) => {
        calls.discoverModels = calls.discoverModels || [];
        calls.discoverModels.push([extraProviders]);
        return {
          ...sampleCatalog,
          providers: [
            ...sampleCatalog.providers,
            ...(extraProviders || []).map((ep) => ({
              id: `custom-${ep.api || 'openai-completions'}-${ep.baseUrl}`,
              name: ep.name || 'Custom',
              api: ep.api || ('openai-completions' as const),
              monogram: 'Cu',
              accentColor: '#68a6e8',
              baseUrl: ep.baseUrl,
              apiKey: ep.apiKey || '',
              status: 'online' as const,
              modelCount: 1,
            })),
          ],
        };
      },
    });

    const vm = createModelPickerViewModel(repo);
    const first = await vm.loadCatalog();
    expect(first?.models.length).toBe(5);
    expect(calls.discoverModels.length).toBe(1);

    // Cached load should not re-fetch
    await vm.loadCatalog(false);
    expect(calls.discoverModels.length).toBe(1);

    // Force refresh re-fetches
    await vm.loadCatalog(true);
    expect(calls.discoverModels.length).toBe(2);

    // Probe custom provider normalizes trailing slash and defaults api to openai-completions
    const probed = await vm.probeCustomProvider('http://127.0.0.1:11434/v1/', 'sk-local', 'Ollama');
    expect(calls.discoverModels.length).toBe(3);
    expect(vm.store.getState().extraProviders).toEqual([
      {
        name: 'Ollama',
        api: 'openai-completions',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'sk-local',
      },
    ]);
    expect(probed?.providers.some((p) => p.baseUrl === 'http://127.0.0.1:11434/v1')).toBe(true);

    // Probe anthropic-messages and openai-responses endpoints explicitly
    const anthropicRes = await vm.probeCustomProvider(
      'https://api.anthropic.com/',
      'sk-ant-123',
      'Anthropic',
      'anthropic-messages'
    );
    expect(
      anthropicRes?.providers.some(
        (p) => p.baseUrl === 'https://api.anthropic.com' && p.api === 'anthropic-messages'
      )
    ).toBe(true);

    const responsesRes = await vm.probeCustomProvider(
      'https://api.openai.com/v1/',
      'sk-oa-456',
      'OpenAI Responses',
      'openai-responses'
    );
    expect(
      responsesRes?.providers.some(
        (p) => p.baseUrl === 'https://api.openai.com/v1' && p.api === 'openai-responses'
      )
    ).toBe(true);

    const lastProbeArg = calls.discoverModels[calls.discoverModels.length - 1][0] as Array<{
      api?: string;
      baseUrl: string;
    }>;
    expect(lastProbeArg.map((p) => [p.baseUrl, p.api])).toEqual([
      ['http://127.0.0.1:11434/v1', 'openai-completions'],
      ['https://api.anthropic.com', 'anthropic-messages'],
      ['https://api.openai.com/v1', 'openai-responses'],
    ]);

    // Remove custom providers
    await vm.removeCustomProvider('http://127.0.0.1:11434/v1');
    await vm.removeCustomProvider('https://api.anthropic.com', 'anthropic-messages');
    await vm.removeCustomProvider('https://api.openai.com/v1', 'openai-responses');
    expect(vm.store.getState().extraProviders).toEqual([]);
  });

  it('deriveProjectProviders synthesizes deduplicated generic providers with zero hardcoded URLs and honors explicit providers', () => {
    expect(PROTOCOL_LABELS['openai-completions'].short).toBe('OpenAI Chat');
    expect(PROTOCOL_LABELS['openai-responses'].short).toBe('OpenAI Responses');
    expect(PROTOCOL_LABELS['anthropic-messages'].short).toBe('Anthropic');

    // Empty config -> zero hardcoded URLs synthesized
    const emptyDerived = deriveProjectProviders(makeCampaign().modelConfig);
    expect(emptyDerived).toEqual([]);

    // Legacy endpoints -> deduplicates /v1 suffix and preserves distinct protocols/hosts
    const legacyDerived = deriveProjectProviders({
      puppetLiveEnabled: true,
      agentMode: 'magpie_live',
      agentApi: 'openai-completions',
      agentBaseUrl: 'https://router.example.com/v1/',
      agentApiKey: '',
      agentModel: 'gpt-4.1',
      puppetApi: 'anthropic-messages',
      puppetBaseUrl: 'https://api.anthropic.com',
      puppetApiKey: 'sk-ant',
      puppetModel: 'claude-sonnet',
      fallbackApi: 'openai-responses',
      fallbackBaseUrl: 'https://api.openai.com/v1',
      fallbackApiKey: 'sk-oa',
      fallbackModel: 'o4-mini',
      systemOne: {
        mode: 'typesafe_system_one',
        baseUrl: 'https://router.example.com',
        apiKey: 'sk-filled-from-s1',
        model: 'classifier',
      },
    });

    expect(legacyDerived.length).toBe(3);
    expect(legacyDerived.map(({ id: _id, ...rest }) => rest)).toEqual([
      {
        name: 'router.example.com',
        api: 'openai-completions',
        baseUrl: 'https://router.example.com/v1',
        apiKey: 'sk-filled-from-s1',
        enabled: true,
      },
      {
        name: 'api.anthropic.com',
        api: 'anthropic-messages',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant',
        enabled: true,
      },
      {
        name: 'api.openai.com',
        api: 'openai-responses',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-oa',
        enabled: true,
      },
    ]);

    // Explicit providers array takes precedence over legacy URL fields
    const explicitDerived = deriveProjectProviders({
      providers: [
        {
          id: 'custom-claude',
          name: 'My Claude Endpoint',
          api: 'anthropic-messages',
          baseUrl: 'https://claude.internal/v1/',
          apiKey: 'sk-secret',
          enabled: true,
        },
      ],
      puppetLiveEnabled: true,
      agentMode: 'magpie_live',
      agentBaseUrl: 'https://legacy.ignored.example/v1',
      agentApiKey: 'legacy',
      agentModel: 'legacy-model',
      puppetBaseUrl: 'https://legacy-puppet.ignored.example/v1',
      puppetApiKey: '',
      puppetModel: '',
    });

    expect(explicitDerived).toEqual([
      {
        id: 'custom-claude',
        name: 'My Claude Endpoint',
        api: 'anthropic-messages',
        baseUrl: 'https://claude.internal/v1',
        apiKey: 'sk-secret',
        enabled: true,
      },
    ]);
  });

  it('managementVM.upsertProjectProvider and removeProjectProvider update modelConfig.providers and refresh modelPickerVM', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign });
    let currentCampaign = campaign;
    const { repo, calls } = createMockRepo(campaign, {
      updateSettings: async (patch) => {
        calls.updateSettings = calls.updateSettings || [];
        calls.updateSettings.push([patch]);
        const { applyToAllAgents: _a, applyToAllPuppets: _p, ...rest } = patch;
        currentCampaign = {
          ...currentCampaign,
          modelConfig: {
            ...currentCampaign.modelConfig,
            ...rest,
          },
        };
        return { campaign: currentCampaign };
      },
      discoverModels: async (extraProviders) => {
        calls.discoverModels = calls.discoverModels || [];
        calls.discoverModels.push([extraProviders]);
        return sampleCatalog;
      },
    });

    const pickerVM = createModelPickerViewModel(repo);
    const managementVM = createManagementViewModel(store, repo, pickerVM);

    // Prime picker cache first
    await pickerVM.loadCatalog(false);
    expect(calls.discoverModels.length).toBe(1);

    // Add a new Anthropic provider
    const afterAdd = await managementVM.upsertProjectProvider({
      id: '',
      name: 'Claude Primary',
      api: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com/',
      apiKey: 'sk-ant-key',
      enabled: true,
    });

    expect(afterAdd.length).toBe(1);
    const { id: createdId, ...addedRest } = afterAdd[0];
    expect(Boolean(createdId)).toBe(true);
    expect(addedRest).toEqual({
      name: 'Claude Primary',
      api: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-key',
      enabled: true,
    });
    expect(store.getState().campaign?.modelConfig.providers).toEqual(afterAdd);
    expect(calls.discoverModels.length).toBe(2);

    // Edit existing provider in-place by id
    const editedId = afterAdd[0].id;
    const afterEdit = await managementVM.upsertProjectProvider({
      id: editedId,
      name: 'OpenAI Responses Gateway',
      api: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-oa-key',
      enabled: true,
    });

    expect(afterEdit.length).toBe(1);
    expect(afterEdit[0]).toEqual({
      id: editedId,
      name: 'OpenAI Responses Gateway',
      api: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-oa-key',
      enabled: true,
    });
    expect(calls.discoverModels.length).toBe(3);

    // Remove provider cleanly
    const afterRemove = await managementVM.removeProjectProvider(editedId);
    expect(afterRemove).toEqual([]);
    expect(store.getState().campaign?.modelConfig.providers).toEqual([]);
    expect(calls.discoverModels.length).toBe(4);
  });
});

describe('AgentWorkbenchViewModel, Timeline Filter & Live Trace Streaming', () => {
  const sampleTimeline: AgentTraceItem[] = [
    {
      id: 't1',
      timestamp: '2026-12-02T03:00:01Z',
      kind: 'trigger',
      title: '主桌群聊 · 新消息触发',
      channelName: '主桌群聊',
      text: '角色甲询问值班员的袖口颜色',
    },
    {
      id: 't2',
      timestamp: '2026-12-02T03:00:02Z',
      kind: 'thinking',
      title: 'KP 思维链',
      model: 'group/free-lab',
      thinking: '先核对 L4 守则笔记，看看值班员是否已经被冒名顶替。',
    },
    {
      id: 't3',
      timestamp: '2026-12-02T03:00:03Z',
      kind: 'tool_call',
      title: '调用沙盒脚本检索线索',
      toolName: 'codemode',
      toolArgs: '{"code":"return await read(\\"workspace/l4-secret.md\\")"}',
    },
    {
      id: 't4',
      timestamp: '2026-12-02T03:00:04Z',
      kind: 'tool_result',
      title: 'codemode 返回结果',
      toolName: 'codemode',
      toolResultText: '值班员在 17:00 后会换上黑色袖口。',
      isError: false,
    },
    {
      id: 't5',
      timestamp: '2026-12-02T03:00:05Z',
      kind: 'assistant',
      title: 'KP 桌边回复',
      model: 'group/free-lab',
      text: '你可以做一个侦查检定来看看值班员袖口的细节。',
      thinking: '给玩家一次侦查检定机会，不要直接剧透。',
      usage: { input: 1200, output: 180, cacheRead: 800 },
    },
  ];

  it('filters agent timeline across all/thinking/tools/triggers and keyword queries', () => {
    expect(filterAgentTimeline(sampleTimeline, 'all', '').length).toBe(5);
    expect(filterAgentTimeline(sampleTimeline, 'thinking', '').map((i) => i.id)).toEqual([
      't2',
      't5',
    ]);
    expect(filterAgentTimeline(sampleTimeline, 'tools', '').map((i) => i.id)).toEqual([
      't3',
      't4',
    ]);
    expect(filterAgentTimeline(sampleTimeline, 'triggers', '').map((i) => i.id)).toEqual(['t1']);

    // Keyword search across tool args & tool name
    expect(filterAgentTimeline(sampleTimeline, 'tools', 'codemode l4-secret').map((i) => i.id)).toEqual([
      't3',
    ]);

    // Keyword search inside thinking text
    expect(filterAgentTimeline(sampleTimeline, 'thinking', '冒名顶替').map((i) => i.id)).toEqual([
      't2',
    ]);
  });

  it('loads inspection, toggles global MCP overrides cleanly, and ingests WS agent_trace events', async () => {
    const campaign = makeCampaign();
    const azhe = campaign.agents.find((a) => a.id === 'pl-azhe')!;
    azhe.mcpServers = {
      memory: { exposure: 'codemode', enabled: true },
    };

    const store = createAppModelStore({ campaign, userRole: 'human_kp' });
    const { repo, calls, emitAgentTrace } = createMockRepo(campaign);
    const managementVM = createManagementViewModel(store, repo);
    const workspaceVM = createWorkspaceViewModel(store, repo);
    const wbVM = createAgentWorkbenchViewModel(store, repo, managementVM);

    // Load inspection
    const insp = await wbVM.loadInspection('pl-azhe');
    expect(insp?.agentId).toBe('pl-azhe');
    expect(wbVM.store.getState().inspection?.process.sessionId).toBe('sess-test-1');
    expect(calls.inspectAgentPi).toEqual([['pl-azhe', 'human_kp', 80]]);

    // Toggle global MCP override preserves existing fields and flips enabled -> false
    await wbVM.toggleGlobalMcpOverride(azhe, 'memory', true);
    expect(calls.updateAgentConfig[0]).toEqual([
      'pl-azhe',
      {
        mcpServers: {
          memory: { exposure: 'codemode', enabled: false },
        },
      },
    ]);
    // Reloaded inspection after saving override
    expect(calls.inspectAgentPi.length).toBe(2);

    // Live WS agent_trace ingestion updates appStore.agentLiveTraces
    const cleanup = workspaceVM.init();
    emitAgentTrace({
      projectId: 'camp-demo',
      agentId: 'pl-azhe',
      event: {
        id: 'ev-1',
        timestamp: '2026-12-02T03:01:00Z',
        kind: 'thinking',
        summary: '正在分析线索矛盾',
        detail: '刚才看到档案编号有篡改痕迹，和守则矛盾！',
      },
    });
    emitAgentTrace({
      projectId: 'camp-demo',
      agentId: 'pl-azhe',
      event: {
        id: 'ev-2',
        timestamp: '2026-12-02T03:01:01Z',
        kind: 'tool_start',
        summary: '调用工具',
        toolName: 'hindsight_recall',
      },
    });

    const trace = store.getState().agentLiveTraces['pl-azhe'];
    expect(trace.thinkingText).toBe('刚才看到档案编号有篡改痕迹，和守则矛盾！');
    expect(trace.activeToolName).toBe('hindsight_recall');
    expect(trace.events.length).toBe(2);

    // Settled clears activeToolName
    applyAgentLiveTraceEvent(store, {
      projectId: 'camp-demo',
      agentId: 'pl-azhe',
      event: {
        id: 'ev-3',
        timestamp: '2026-12-02T03:01:03Z',
        kind: 'settled',
        summary: '本轮结束',
      },
    });
    expect(store.getState().agentLiveTraces['pl-azhe'].activeToolName).toBeNull();
    cleanup();
  });
});

describe('RichMarkdown Preprocessing (Math, SVG, Image References)', () => {
  it('lifts raw inline SVG, normalizes LaTeX delimiters, resolves project assets, and preserves fenced code', async () => {
    const {
      isSvgCodeBlock,
      preprocessRichMarkdown,
      resolveMarkdownImageUrl,
    } = await import('../markdownUtils');

    const sampleAssets = [
      {
        id: 'asset-map-1',
        name: '遗迹平面图',
        category: 'scene_bg' as const,
        url: '/assets/uploads/ruin_map.png',
        tags: ['地图'],
        createdAt: '2026-12-02T00:00:00Z',
      },
    ];

    expect(resolveMarkdownImageUrl('asset:遗迹平面图', sampleAssets)).toBe('/assets/uploads/ruin_map.png');
    expect(resolveMarkdownImageUrl('asset:asset-map-1', sampleAssets)).toBe('/assets/uploads/ruin_map.png');
    expect(resolveMarkdownImageUrl('uploads/photo.png', sampleAssets)).toBe('/assets/uploads/photo.png');
    expect(resolveMarkdownImageUrl('assets/stickers/ok.svg', sampleAssets)).toBe('/assets/stickers/ok.svg');
    expect(isSvgCodeBlock('svg', '<svg viewBox="0 0 10 10"></svg>')).toBe(true);
    expect(isSvgCodeBlock('html', '<svg><circle r="5"/></svg>')).toBe(true);
    expect(isSvgCodeBlock('html', '<div>not svg</div>')).toBe(false);

    const raw = [
      '概率公式 \\(P = \\frac{1}{100}\\) 与块公式：',
      '\\[E = mc^2\\]',
      '内联图：<svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>',
      '素材引用：![[遗迹平面图|地下室入口]]',
      '```ts',
      'const rawKeep = "\\(not-math\\) <svg></svg>";',
      '```',
    ].join('\n');

    const processed = preprocessRichMarkdown(raw, { assets: sampleAssets });
    expect(processed).toContain('$P = \\frac{1}{100}$');
    expect(processed).toContain('$$\nE = mc^2\n$$');
    expect(processed).toContain('```svg\n<svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>\n```');
    expect(processed).toContain('![地下室入口](/assets/uploads/ruin_map.png)');
    // Fenced TS block must stay completely untouched!
    expect(processed).toContain('const rawKeep = "\\(not-math\\) <svg></svg>";');
  });
});

describe('Audit Remediation MVVM Persistence & Role Sync', () => {
  it('canvasVM.selectWidget persists activeWidgetId to repository and workspaceVM.setUserRole triggers role-projected reload', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign });
    const { repo, calls } = createMockRepo(campaign);
    const workspaceVM = createWorkspaceViewModel(store, repo);
    const tableVM = createTableViewModel(store, repo);
    const canvasVM = createCanvasViewModel(store, repo, tableVM);

    await canvasVM.selectWidget('w-2');
    expect(calls.selectWidget).toEqual([['w-2']]);
    expect(store.getState().campaign?.activeWidgetId).toBe('w-2');

    workspaceVM.setUserRole('human_kp');
    await Promise.resolve();
    expect(store.getState().userRole).toBe('human_kp');
    expect(calls.setViewerRole).toEqual([['human_kp']]);
    expect(calls.getCampaign).toEqual([['human_kp']]);
  });

  it('derives pendingCheckMessages & unadjudicatedSettledBatch cleanly and runs batch rolls without blocking global isBusy', async () => {
    const pendingCamp = makeCampaign({
      tableMessages: [
        {
          id: 'kp-c1',
          channel: 'main',
          authorId: 'kp-core',
          authorName: 'KP',
          authorKind: 'kp',
          timestamp: '17:00',
          body: '请过侦查',
          roll: {
            id: 'r1',
            batchId: 'batch-42',
            actorName: '角色甲',
            skill: '侦查',
            expression: '1d100',
            target: 65,
            pending: true,
            reason: '观察门廊',
          },
        },
        {
          id: 'kp-c2',
          channel: 'main',
          authorId: 'kp-core',
          authorName: 'KP',
          authorKind: 'kp',
          timestamp: '17:00',
          body: '请过潜行',
          roll: {
            id: 'r2',
            batchId: 'batch-42',
            actorName: '陈默',
            skill: '潜行',
            expression: '1d100',
            target: 55,
            pending: true,
            reason: '贴墙潜入',
          },
        },
      ],
    });

    const pendingView = deriveTableViewState({
      campaign: pendingCamp,
      activeChannelId: 'main',
      userRole: 'human_pl',
    });
    expect(pendingView.pendingCheckMessages.length).toBe(2);
    expect(pendingView.unadjudicatedSettledBatch).toBeNull();

    const settledCamp = makeCampaign({
      tableMessages: [
        {
          id: 'kp-c1',
          channel: 'main',
          authorId: 'kp-core',
          authorName: 'KP',
          authorKind: 'kp',
          timestamp: '17:00',
          body: '请过侦查',
          roll: {
            id: 'r1',
            batchId: 'batch-42',
            actorName: '角色甲',
            skill: '侦查',
            expression: '1d100',
            target: 65,
            rolled: 70,
            outcome: 'partial_fail',
            passed: false,
            pending: false,
            reason: '观察门廊',
          },
        },
        {
          id: 'kp-c2',
          channel: 'main',
          authorId: 'kp-core',
          authorName: 'KP',
          authorKind: 'kp',
          timestamp: '17:00',
          body: '请过潜行',
          roll: {
            id: 'r2',
            batchId: 'batch-42',
            actorName: '陈默',
            skill: '潜行',
            expression: '1d100',
            target: 55,
            rolled: 22,
            outcome: 'hard',
            passed: true,
            pending: false,
            reason: '贴墙潜入',
          },
        },
        {
          id: 'dm-n1',
          channel: 'main',
          authorId: 'system-dice-maiden',
          authorName: '骰娘 · 权威裁判',
          authorKind: 'system',
          timestamp: '17:01',
          body: '掷骰公告 1',
          roll: {
            id: 'r1',
            batchId: 'batch-42',
            actorName: '角色甲',
            skill: '侦查',
            expression: '1d100',
            target: 65,
            rolled: 70,
            outcome: 'partial_fail',
            passed: false,
            pending: false,
            reason: '观察门廊',
          },
        },
      ],
    });

    const settledView = deriveTableViewState({
      campaign: settledCamp,
      activeChannelId: 'main',
      userRole: 'human_pl',
    });
    expect(settledView.pendingCheckMessages.length).toBe(0);
    expect(settledView.unadjudicatedSettledBatch).toEqual({
      batchId: 'batch-42',
      messageIds: ['kp-c1', 'kp-c2'],
      count: 2,
    });

    let busyDuringBatch = false;
    const store = createAppModelStore({ campaign: pendingCamp, userRole: 'human_kp' });
    const { repo, calls } = createMockRepo(pendingCamp, {
      executeRollBatch: async (payload) => {
        busyDuringBatch = store.getState().isBusy;
        calls.executeRollBatch = [...(calls.executeRollBatch || []), [payload]];
        return {
          campaign: settledCamp,
          resolvedMessageIds: ['kp-c1', 'kp-c2'],
          remainingPendingCount: 0,
        };
      },
    });
    const tableVM = createTableViewModel(store, repo);

    await tableVM.requestChecks({
      channel: 'main',
      checks: [
        { actorName: '角色甲', skill: '侦查', target: 65, difficulty: 'hard' },
        { actorName: '陈默', skill: '潜行', target: 55 },
      ],
    });
    expect(calls.requestChecks?.length).toBe(1);

    await tableVM.executeRollBatch('main', ['kp-c1', 'kp-c2'], 'batch-42');
    expect(busyDuringBatch).toBe(false);
    expect(calls.executeRollBatch?.length).toBe(1);

    await tableVM.adjudicateRolls('main', ['kp-c1', 'kp-c2'], 'batch-42');
    expect(calls.adjudicateRolls?.length).toBe(1);
  });

  it('derives mapBoard defaults/tags and routes interactive map actions cleanly through canvasVM', async () => {
    const campaign = makeCampaign({
      mapBoard: {
        title: '苍冥舆图',
        backgroundUrl: '/assets/uploads/ink_map.png',
        backgroundOpacity: 0.85,
        width: 1400,
        height: 900,
        showGrid: true,
        showZones: true,
        pins: [
          {
            id: 'pin-1',
            x: 320,
            y: 410,
            label: '旧铁环',
            note: '锈迹斑斑',
            tags: ['机关', '线索'],
            color: '#dfa12b',
            icon: 'pin',
            authorId: 'pl-human',
            authorName: '我',
            authorRole: 'pl',
            visibility: 'all',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ],
        strokes: [],
        labels: [],
      },
    });
    const store = createAppModelStore({ campaign });
    const { repo, calls } = createMockRepo(campaign);
    const tableVM = createTableViewModel(store, repo);
    const canvasVM = createCanvasViewModel(store, repo, tableVM);

    const view = deriveCanvasViewState(store.getState());
    expect(view.mapBoard.backgroundUrl).toBe('/assets/uploads/ink_map.png');
    expect(view.allMapTags).toEqual(['机关', '线索']);

    await canvasVM.updateMapBoard({ backgroundUrl: '/assets/uploads/new_ink.png' });
    expect(calls.updateMapBoard?.length).toBe(1);

    const createdPin = await canvasVM.createMapPin({
      x: 500,
      y: 260,
      label: '火熔岩口',
      tags: ['高危'],
    });
    expect(createdPin.id).toBe('pin-mock-1');
    expect(calls.createMapPin?.length).toBe(1);

    await canvasVM.discussMapPin(view.mapBoard.pins[0]);
    expect(calls.sendTableMessage?.length).toBe(1);
    expect(String((calls.sendTableMessage[0][0] as { text: string }).text)).toContain('旧铁环');
  });

  it('supports uploading chat images and sending image-only table messages optimistically', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign });
    let capturedImagesInOptimistic: number | undefined;
    const { repo, calls } = createMockRepo(campaign, {
      sendTableMessage: async (payload) => {
        capturedImagesInOptimistic =
          store.getState().campaign?.tableMessages.at(-1)?.images?.length;
        return {
          campaign: {
            ...campaign,
            tableMessages: [
              ...campaign.tableMessages,
              {
                id: 'ooc-server-img',
                channel: payload.channel,
                authorId: 'pl-human',
                authorName: '你',
                authorKind: 'human_pl',
                timestamp: '20:15',
                body: payload.text,
                images: payload.images,
              },
            ],
          },
        };
      },
    });
    const tableVM = createTableViewModel(store, repo);

    const fakeFile = new File([new Uint8Array([137, 80, 78, 71])], 'cliff-sketch.png', {
      type: 'image/png',
    });
    const uploaded = await tableVM.uploadChatImages([fakeFile]);
    expect(calls.uploadTableImages).toEqual([[1]]);
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].url).toBe('/assets/uploads/chat-mock-0.png');

    // Sending an image-only message (empty text) must succeed and render optimistically
    await tableVM.sendMessage('   ', 'main', undefined, uploaded);
    expect(capturedImagesInOptimistic).toBe(1);
    const saved = store.getState().campaign?.tableMessages.at(-1);
    expect(saved?.body).toBe('');
    expect(saved?.images?.[0]?.name).toBe('cliff-sketch.png');
  });

  it('safely normalizes AI-written partial mapBoard pins/labels/strokes without tags or metadata', () => {
    const partialBoard = {
      title: '红崖局部舆图',
      backgroundUrl: '/assets/uploads/red-cliff-board.png',
      width: 1200,
      height: 800,
      pins: [
        // Mirrors minimal pin JSON written directly by KP AI to map/board.json
        { id: 'pin-ai-1', x: 425, y: 169, label: '背阴岩肩（当前）', color: '#9de1b8' },
      ],
      strokes: [{ id: 'stk-bad', points: [{ x: 1, y: 2 }] }],
      labels: [{ id: 'lbl-ai-1', x: 300, y: 200, text: '铁环' }],
    } as unknown as CampaignSnapshot['mapBoard'];

    const campaign = makeCampaign({ mapBoard: partialBoard });
    const store = createAppModelStore({ campaign });
    const view = deriveCanvasViewState(store.getState());

    expect(view.mapBoard.pins).toHaveLength(1);
    expect(view.mapBoard.pins[0].tags).toEqual([]);
    expect(view.mapBoard.pins[0].visibility).toBe('all');
    expect(view.mapBoard.pins[0].authorName).toBe('KP');
    expect(view.mapBoard.strokes).toEqual([]);
    expect(view.mapBoard.labels).toHaveLength(1);
    expect(view.mapBoard.labels[0].color).toBe('#dfa12b');
    expect(view.allMapTags).toEqual([]);
  });

  it('stageVM supports multi-beat (1/4/8) and interruptible continuous stage playback', async () => {
    const campaign = makeCampaign();
    const store = createAppModelStore({ campaign });
    let batchCount = 0;
    let stageVM!: ReturnType<typeof createStageViewModel>;
    const { repo, calls } = createMockRepo(campaign, {
      runFreeBanter: async (payload) => {
        calls.runFreeBanter = [...(calls.runFreeBanter || []), [payload]];
        batchCount += 1;
        if (payload?.continuous && batchCount >= 2) {
          // Simulate user clicking Stop during continuous playback
          void stageVM.stopStageCascade();
        }
        return { campaign, reactedNames: ['角色甲', '陈默'].slice(0, payload?.maxBeats ?? 2) };
      },
    });
    stageVM = createStageViewModel(store, repo);

    // Default play mode is multi_4
    expect(store.getState().stagePlayMode).toBe('multi_4');
    await stageVM.runSequentialStage();
    expect(calls.runFreeBanter?.[0]?.[0]).toEqual({
      maxBeats: 4,
      allowReentry: true,
      respectEarlyEnd: false,
    });

    stageVM.setStagePlayMode('single');
    await stageVM.runSequentialStage();
    expect(calls.runFreeBanter?.[1]?.[0]).toEqual({
      maxBeats: 1,
      allowReentry: true,
      respectEarlyEnd: false,
    });

    stageVM.setStagePlayMode('continuous');
    batchCount = 0;
    await stageVM.runSequentialStage();
    expect(batchCount).toBe(2);
    expect(store.getState().stageAutoPlaying).toBe(false);
    expect(store.getState().stageAutoBeatCount).toBe(4);
  });

  it('canvasVM manages preset templates, custom tabs, and bidirectional widget events cleanly', async () => {
    const campaign = makeCampaign({ widgets: [], activeWidgetId: '' });
    const store = createAppModelStore({ campaign });
    const { repo, calls } = createMockRepo(campaign);
    const tableVM = createTableViewModel(store, repo);
    const canvasVM = createCanvasViewModel(store, repo, tableVM);

    const templates = await canvasVM.loadWidgetTemplates();
    expect(templates.map((t) => t.id)).toContain('exploration-map');
    expect(store.getState().widgetTemplates).toHaveLength(2);

    await canvasVM.installWidgetTemplate('exploration-map');
    expect(store.getState().campaign?.activeWidgetId).toBe('exploration-map');
    expect(store.getState().canvasTab).toBe('exploration-map');

    await canvasVM.createWidget({ id: 'clue-board', title: '线索板' });
    expect(store.getState().canvasTab).toBe('clue-board');

    await canvasVM.handleWidgetEvent({
      widgetId: 'clue-board',
      action: 'broadcast_clue',
      target: 'both',
      payload: { text: '双区事件测试' },
    });
    expect(calls.postWidgetEvent?.[0]).toEqual([
      'clue-board',
      'broadcast_clue',
      { text: '双区事件测试' },
      'both',
      undefined,
    ]);

    await canvasVM.dispatchToWidget({
      targetWidgetId: 'clue-board',
      eventType: 'table_message_push',
      sourcePane: 'table',
      sourceLabel: '林默',
      payload: { body: '推往画布' },
    });
    expect(calls.dispatchWidgetEvent).toHaveLength(1);

    await canvasVM.deleteWidget('exploration-map');
    expect(calls.deleteWidget).toEqual([['exploration-map']]);
  });

  it('tracks current-round new messages in Table and Stage with dot highlights and clean rollover', async () => {
    const base = makeCampaign();
    const store = createAppModelStore({ campaign: base });
    expect(store.getState().roundNewTableMessageIds).toEqual({});
    expect(store.getState().roundNewStageEntryIds).toEqual([]);

    const reply1 = {
      id: 'ooc-r1-ai1',
      channel: 'main',
      authorId: 'pl-ai-1',
      authorName: '阿杰',
      authorKind: 'ai_pl' as const,
      timestamp: '20:40',
      body: '我去看东墙！',
    };
    const reply2 = {
      id: 'ooc-r1-kp',
      channel: 'main',
      authorId: 'kp-core',
      authorName: 'KP',
      authorKind: 'kp' as const,
      timestamp: '20:41',
      body: '东墙后传来低沉的回响。',
    };
    const userEcho1 = {
      id: 'ooc-r1-user',
      channel: 'main',
      authorId: 'pl-human',
      authorName: '你',
      authorKind: 'human_pl' as const,
      timestamp: '20:40',
      body: '大家查一下东墙',
    };
    const stageBeat1 = {
      ...base.stageEntries[0],
      id: 'stage-r1-1',
      speakerName: 'KP 旁白',
      speakerKind: 'narrator' as const,
      swipes: ['东墙石砖微微错动。'],
    };

    const { repo } = createMockRepo(base, {
      sendTableMessage: async () => ({
        campaign: {
          ...base,
          tableMessages: [...base.tableMessages, userEcho1, reply1, reply2],
          stageEntries: [...base.stageEntries, stageBeat1],
        },
      }),
      restoreCheckpoint: async () => ({
        campaign: {
          ...base,
          tableMessages: [
            ...base.tableMessages,
            { ...reply1, id: 'ooc-historic-restored' },
          ],
        },
      }),
    });

    const tableVM = createTableViewModel(store, repo);
    const stageVM = createStageViewModel(store, repo);
    const managementVM = createManagementViewModel(store, repo);

    // Round 1: user message stays anchor (no dot); AI replies + Stage narration light up
    await tableVM.sendMessage('大家查一下东墙', 'main');
    expect(store.getState().roundNewTableMessageIds['main']).toEqual([
      'ooc-r1-ai1',
      'ooc-r1-kp',
    ]);
    expect(store.getState().roundNewStageEntryIds).toEqual(['stage-r1-1']);

    // Individual dot dismiss & clear work
    tableVM.dismissMessageHighlight('main', 'ooc-r1-ai1');
    expect(store.getState().roundNewTableMessageIds['main']).toEqual(['ooc-r1-kp']);

    // Round 2 on Table: old main dots clear automatically; new round replies light up
    // Stage does NOT receive new entries in Round 2, so its unread dot stays intact
    const userEcho2 = {
      ...userEcho1,
      id: 'ooc-r2-user',
      body: '再听一次声音',
    };
    const reply3 = {
      ...reply2,
      id: 'ooc-r2-kp',
      body: '声音已经停了。',
    };
    const r2Camp = {
      ...store.getState().campaign!,
      tableMessages: [...store.getState().campaign!.tableMessages, userEcho2, reply3],
    };
    const { repo: repo2 } = createMockRepo(r2Camp, {
      sendTableMessage: async () => ({ campaign: r2Camp }),
    });
    const tableVM2 = createTableViewModel(store, repo2);
    await tableVM2.sendMessage('再听一次声音', 'main');
    expect(store.getState().roundNewTableMessageIds['main']).toEqual(['ooc-r2-kp']);
    expect(store.getState().roundNewStageEntryIds).toEqual(['stage-r1-1']);

    // Dismissing stage dot clears it cleanly
    stageVM.clearRoundHighlights();
    expect(store.getState().roundNewStageEntryIds).toEqual([]);

    // Restoring checkpoint re-baselines so restored messages never light up as "new"
    await managementVM.restoreCheckpoint('ckpt-1');
    expect(store.getState().roundNewTableMessageIds).toEqual({});
    expect(store.getState().roundNewStageEntryIds).toEqual([]);
  });
});
