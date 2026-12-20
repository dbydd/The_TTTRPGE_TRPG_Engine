import type {
  AcpPresetItem,
  AcpProbeResponse,
  AgentContextFileItem,
  AgentLLMConfig,
  AgentPiInspection,
  AssetCategory,
  CampaignSnapshot,
  ChatChannel,
  CheckModifier,
  CheckpointInfo,
  CustomProviderProbe,
  DiceDifficulty,
  DiceRulesetId,
  ExportFormat,
  LlmWikiOverview,
  MapBoardData,
  MapPin,
  MapPinIcon,
  MapStroke,
  MapTextLabel,
  MapZone,
  ModelCatalogResponse,
  ModelRoutingConfig,
  PuppetControlMode,
  PuppetLLMConfig,
  SandboxWidgetSpec,
  SceneBackdropConfig,
  SharedAgentRef,
  SharedAgentSummary,
  StageEntry,
  StickerItem,
  StorageSummary,
  TableImageAttachment,
  TableMessage,
  UserRole,
  WidgetEventTarget,
  WidgetHostDispatchEvent,
  WidgetTemplateMeta,
  WorldBoxChronicleEntry,
  WorldBoxMapOpsPayload,
  WorldBoxScreenshotFrame,
  WorldBoxView,
  WorldBoxVisibility,
} from '../types/trpg';

export interface PendingCheckRequestItem {
  actorName: string;
  skill: string;
  expression?: string;
  target?: number | null;
  ruleDirection?: 'auto' | 'lte' | 'gte' | 'raw';
  difficulty?: DiceDifficulty;
  secret?: boolean;
  reason?: string;
  body?: string;
  modifiers?: CheckModifier[];
}

let activeViewerRole: UserRole = 'human_pl';

export function setApiViewerRole(role: UserRole): void {
  activeViewerRole = role;
}

export function getApiViewerRole(): UserRole {
  return activeViewerRole;
}

// ---------------------------------------------------------------------------
// Request activity channel
//
// Every `apiJson` call reports its lifecycle to subscribers so the UI layer
// (see `viewmodels/noticeViewModel.ts`) can surface failures and long waits
// instead of swallowing them. The transport never aborts long requests on its
// own: AI turns legitimately take minutes on slow/free models, so we only emit
// a `slow` signal and let the UI explain the wait.
// ---------------------------------------------------------------------------

export type ApiErrorKind = 'http' | 'network';

export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  readonly method: string;
  readonly path: string;

  constructor(opts: {
    message: string;
    status: number;
    kind: ApiErrorKind;
    method: string;
    path: string;
  }) {
    super(opts.message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.kind = opts.kind;
    this.method = opts.method;
    this.path = opts.path;
  }
}

export interface ApiRequestInfo {
  id: number;
  method: string;
  /** Path without query string, e.g. `/api/table/message`. */
  path: string;
  startedAt: number;
}

export type ApiActivityEvent =
  | { type: 'slow'; request: ApiRequestInfo }
  | { type: 'settled'; request: ApiRequestInfo; ok: boolean }
  | { type: 'error'; request: ApiRequestInfo; error: ApiError };

type ApiActivityListener = (event: ApiActivityEvent) => void;

const apiActivityListeners = new Set<ApiActivityListener>();
let apiRequestSeq = 0;
/** Requests slower than this emit a `slow` event (never aborted). */
export const API_SLOW_THRESHOLD_MS = 12_000;

export function subscribeApiActivity(listener: ApiActivityListener): () => void {
  apiActivityListeners.add(listener);
  return () => {
    apiActivityListeners.delete(listener);
  };
}

function emitApiActivity(event: ApiActivityEvent): void {
  for (const listener of apiActivityListeners) {
    try {
      listener(event);
    } catch {
      // listeners must never break the transport
    }
  }
}

/** Extracts a human-readable message from an error response body. */
export function parseApiErrorBody(raw: string, status: number): string {
  const text = (raw || '').trim();
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
      if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    } catch {
      // not JSON
    }
    if (!/^\s*</.test(text)) return text.slice(0, 300);
  }
  return `HTTP ${status}`;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase();
  const request: ApiRequestInfo = {
    id: ++apiRequestSeq,
    method,
    path: url.split('?')[0] || url,
    startedAt: Date.now(),
  };
  const slowTimer = setTimeout(
    () => emitApiActivity({ type: 'slow', request }),
    API_SLOW_THRESHOLD_MS
  );
  let ok = false;
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          'X-TTTRPGE-Role': activeViewerRole,
          ...(init?.headers || {}),
        },
      });
    } catch (cause) {
      const error = new ApiError({
        message: cause instanceof Error && cause.message ? cause.message : '网络请求失败',
        status: 0,
        kind: 'network',
        method,
        path: request.path,
      });
      emitApiActivity({ type: 'error', request, error });
      throw error;
    }
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      const error = new ApiError({
        message: parseApiErrorBody(raw, res.status),
        status: res.status,
        kind: 'http',
        method,
        path: request.path,
      });
      emitApiActivity({ type: 'error', request, error });
      throw error;
    }
    const data = (await res.json()) as T;
    ok = true;
    return data;
  } finally {
    clearTimeout(slowTimer);
    emitApiActivity({ type: 'settled', request, ok });
  }
}

export const trpgApi = {
  getCampaign: (role?: UserRole) => {
    const effective = role ?? activeViewerRole;
    return apiJson<{
      campaign: CampaignSnapshot;
      checkpoints: CheckpointInfo[];
      storage: StorageSummary;
    }>(`/api/campaign?role=${encodeURIComponent(effective)}`);
  },

  createAgent: (payload: {
    name: string;
    archetype?: string;
    titleBadge?: string;
    boundPuppetId?: string;
  }) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/agents', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createPuppet: (payload: {
    name: string;
    roleType: 'pc' | 'npc';
    titleLine?: string;
    description?: string;
    personality?: string;
    ownerPlayerId?: string;
  }) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/puppets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetCampaign: () =>
    apiJson<{
      campaign: CampaignSnapshot;
      checkpoints: CheckpointInfo[];
      storage: StorageSummary;
    }>('/api/reset', { method: 'POST' }),

  updateSettings: (
    patch: Partial<ModelRoutingConfig> & {
      applyToAllAgents?: boolean;
      applyToAllPuppets?: boolean;
    }
  ) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  updateProjectSettings: (patch: {
    maxAutonomousTurns?: number;
    humanControlMode?: PuppetControlMode;
    diceRuleset?: DiceRulesetId;
  }) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/project/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  updateSceneBackdrop: (patch: {
    clear?: boolean;
    assetId?: string;
    imageUrl?: string;
    label?: string;
    imageOpacity?: number;
    blurPx?: number;
    foregroundOpacity?: number;
  }) =>
    apiJson<{ campaign: CampaignSnapshot; sceneBackdrop: SceneBackdropConfig | null }>(
      '/api/campaign/backdrop',
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  retryTableMessage: (messageId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/table/retry', {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    }),

  startFreeChat: (payload: { channel: string; maxTurns?: number }) =>
    apiJson<{ campaign: CampaignSnapshot; completedTurns: number }>('/api/table/free-chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  stopFreeChat: (channel: string) =>
    apiJson<{ stopped: boolean }>('/api/table/free-chat/stop', {
      method: 'POST',
      body: JSON.stringify({ channel }),
    }),

  createChannel: (payload: {
    kind: 'dm' | 'group';
    name?: string;
    memberIds: string[];
    createdBy?: string;
  }) =>
    apiJson<{ channel: ChatChannel; campaign: CampaignSnapshot }>('/api/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteChannel: (channelId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/channels/${channelId}`, {
      method: 'DELETE',
    }),

  saveCheckpoint: (label?: string) =>
    apiJson<{ checkpoint: CheckpointInfo; checkpoints: CheckpointInfo[] }>('/api/checkpoints', {
      method: 'POST',
      body: JSON.stringify({ label }),
    }),

  restoreCheckpoint: (ckptId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/checkpoints/${ckptId}/restore`, {
      method: 'POST',
    }),

  stageDirect: (payload: {
    text?: string;
    targetPuppetId?: string;
    mode: 'director' | 'manual' | 'auto' | 'kp_narrate';
  }) =>
    apiJson<{ campaign: CampaignSnapshot; reactedNames?: string[] }>('/api/stage/direct', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runFreeBanter: (payload?: {
    targetPuppetId?: string;
    maxPuppets?: number;
    maxBeats?: number;
    allowReentry?: boolean;
    respectEarlyEnd?: boolean;
    continuous?: boolean;
  }) =>
    apiJson<{ campaign: CampaignSnapshot; reactedNames?: string[] }>('/api/stage/free-banter', {
      method: 'POST',
      body: payload ? JSON.stringify(payload) : undefined,
    }),

  stopStageCascade: () =>
    apiJson<{ stopped: boolean }>('/api/stage/stop', { method: 'POST' }),

  stageSwipe: (entryId: string, delta: number) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/stage/swipe', {
      method: 'POST',
      body: JSON.stringify({ entryId, delta }),
    }),

  stageRegenerate: (entryId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/stage/regenerate', {
      method: 'POST',
      body: JSON.stringify({ entryId }),
    }),

  editStageEntry: (entryId: string, text: string) =>
    apiJson<{ entry: StageEntry; campaign: CampaignSnapshot }>(
      `/api/stage/entries/${encodeURIComponent(entryId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ text }),
      }
    ),

  deleteStageEntry: (entryId: string, mode: 'single' | 'truncate' = 'single') =>
    apiJson<{ deletedIds: string[]; campaign: CampaignSnapshot }>(
      `/api/stage/entries/${encodeURIComponent(entryId)}?mode=${encodeURIComponent(mode)}`,
      { method: 'DELETE' }
    ),

  updateStageScene: (patch: {
    location?: string;
    currentTime?: string;
    presentPuppetIds?: string[] | null;
  }) =>
    apiJson<{
      scene: { location: string; currentTime: string; presentPuppetIds?: string[] };
      campaign: CampaignSnapshot;
    }>('/api/stage/scene', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),

  getStickers: () =>
    apiJson<{ stickersDir: string; stickers: StickerItem[] }>('/api/stickers'),

  uploadStickers: async (files: FileList) => {
    const fd = new FormData();
    for (let i = 0; i < files.length; i++) {
      fd.append('files', files[i]);
    }
    const res = await fetch('/api/stickers/upload', {
      method: 'POST',
      headers: { 'X-TTTRPGE-Role': activeViewerRole },
      body: fd,
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<{
      savedCount: number;
      stickersDir: string;
      stickers: StickerItem[];
    }>;
  },

  uploadTableImages: async (files: File[] | FileList) => {
    const fd = new FormData();
    for (let i = 0; i < files.length; i++) {
      fd.append('files', files[i]);
    }
    const res = await fetch('/api/table/upload-image', {
      method: 'POST',
      headers: { 'X-TTTRPGE-Role': activeViewerRole },
      body: fd,
    });
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      try {
        const parsed = (await res.json()) as { error?: string };
        if (parsed.error) errMsg = parsed.error;
      } catch {
        errMsg = (await res.text()) || errMsg;
      }
      throw new Error(errMsg);
    }
    return res.json() as Promise<{ images: TableImageAttachment[] }>;
  },

  sendTableMessage: (payload: {
    text: string;
    channel: string;
    asRole: 'human_pl' | 'human_kp';
    aiPaused?: boolean;
    autoActStage?: boolean;
    sticker?: { url: string; name: string };
    images?: TableImageAttachment[];
  }) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/table/message', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  editTableMessage: (messageId: string, body: string) =>
    apiJson<{ message: TableMessage; campaign: CampaignSnapshot }>(
      `/api/table/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ body }),
      }
    ),

  deleteTableMessage: (messageId: string, mode: 'single' | 'truncate' = 'single') =>
    apiJson<{ deletedIds: string[]; campaign: CampaignSnapshot }>(
      `/api/table/messages/${encodeURIComponent(messageId)}?mode=${encodeURIComponent(mode)}`,
      { method: 'DELETE' }
    ),

  preemptTableChannel: (channelId?: string) =>
    apiJson<{ ok: boolean; preempted: boolean }>('/api/table/preempt', {
      method: 'POST',
      body: JSON.stringify(channelId ? { channelId } : {}),
    }),

  requestChecks: (payload: {
    channel: string;
    checks: PendingCheckRequestItem[];
    batchId?: string;
  }) =>
    apiJson<{ campaign: CampaignSnapshot; batchId: string; messageIds: string[] }>(
      '/api/table/request-check',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  executeRoll: (messageId: string) =>
    apiJson<{ campaign: CampaignSnapshot; remainingPendingCount?: number; batchId?: string }>(
      '/api/table/roll',
      {
        method: 'POST',
        body: JSON.stringify({ messageId }),
      }
    ),

  executeRollBatch: (payload: {
    channel: string;
    messageIds?: string[];
    batchId?: string;
  }) =>
    apiJson<{
      campaign: CampaignSnapshot;
      resolvedMessageIds: string[];
      remainingPendingCount: number;
      batchId?: string;
    }>('/api/table/roll-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  adjudicateRolls: (payload: {
    channel: string;
    batchId?: string;
    messageIds?: string[];
    note?: string;
  }) =>
    apiJson<{ campaign: CampaignSnapshot; adjudicatedCount: number }>(
      '/api/table/adjudicate-rolls',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  customRoll: (payload: {
    channel: string;
    expression: string;
    skill?: string;
    target?: number | null;
    ruleDirection?: 'auto' | 'lte' | 'gte' | 'raw';
    difficulty?: DiceDifficulty;
    modifiers?: CheckModifier[];
    actorName?: string;
    reason?: string;
    secret?: boolean;
    asRole?: 'human_pl' | 'human_kp';
  }) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/table/custom-roll', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  switchOutfit: (
    puppetId: string,
    payload: {
      outfitId?: string;
      newOutfit?: { name: string; description: string; avatarUrl: string; visualPromptNote: string };
    }
  ) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/puppets/${puppetId}/outfit`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updatePuppetVisuals: (puppetId: string, payload: { avatarUrl?: string; turnaroundUrl?: string }) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/puppets/${puppetId}/visuals`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updatePuppetConfig: (
    puppetId: string,
    payload: {
      description?: string;
      personality?: string;
      actingContract?: string;
      titleLine?: string;
      hp?: number;
      cognition?: number;
      condition?: string;
      inventory?: string[];
      llmConfig?: Partial<PuppetLLMConfig>;
    }
  ) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/puppets/${puppetId}/config`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateAgentProfile: (
    agentId: string,
    payload: {
      name?: string;
      bio?: string;
      titleBadge?: string;
      avatarUrl?: string;
      accentColor?: string;
      diceColor?: string;
      archetype?: string;
    }
  ) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/agents/${agentId}/profile`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateAgentConfig: (
    agentId: string,
    payload: {
      llmConfig?: Partial<AgentLLMConfig>;
      allowSelfEdit?: boolean;
      plugins?: string[];
      codemodeEnabled?: boolean | null;
      bashEnabled?: boolean | null;
      sharedRef?: SharedAgentRef | null;
      mcpServers?: Record<string, import('../types/trpg').McpServerConfigItem>;
    }
  ) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/agents/${agentId}/config`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  saveAgentWorkspaceFile: (agentId: string, path: string, content: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/agents/${agentId}/workspace`, {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),

  triggerAgentSelfModify: (agentId: string, prompt?: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/agents/${agentId}/self-modify`, {
      method: 'POST',
      body: JSON.stringify({ prompt }),
    }),

  toggleRuleFlag: (ruleId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/rules/toggle', {
      method: 'PATCH',
      body: JSON.stringify({ ruleId }),
    }),

  moveZone: (zoneId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/zones/move', {
      method: 'POST',
      body: JSON.stringify({ zoneId }),
    }),

  updateMapBoard: (
    patch: Partial<
      Pick<
        MapBoardData,
        'title' | 'backgroundUrl' | 'backgroundOpacity' | 'width' | 'height' | 'showGrid' | 'showZones'
      >
    >
  ) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/map/board', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  uploadMapBackground: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/map/background', {
      method: 'POST',
      headers: {
        'X-TTTRPGE-Role': activeViewerRole,
      },
      body: fd,
    });
    if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
    return res.json() as Promise<{ backgroundUrl: string; campaign: CampaignSnapshot }>;
  },

  createMapPin: (payload: {
    x: number;
    y: number;
    label: string;
    note?: string;
    tags?: string[];
    color?: string;
    icon?: MapPinIcon;
    visibility?: 'all' | 'kp_only';
    linkedZoneId?: string;
  }) =>
    apiJson<{ pin: MapPin; campaign: CampaignSnapshot }>('/api/map/pins', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMapPin: (
    pinId: string,
    patch: Partial<
      Pick<MapPin, 'x' | 'y' | 'label' | 'note' | 'tags' | 'color' | 'icon' | 'visibility' | 'linkedZoneId'>
    >
  ) =>
    apiJson<{ pin: MapPin; campaign: CampaignSnapshot }>(
      `/api/map/pins/${encodeURIComponent(pinId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteMapPin: (pinId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/map/pins/${encodeURIComponent(pinId)}`, {
      method: 'DELETE',
    }),

  createMapLabel: (payload: {
    x: number;
    y: number;
    text: string;
    color?: string;
    fontSize?: number;
    badge?: boolean;
    visibility?: 'all' | 'kp_only';
  }) =>
    apiJson<{ label: MapTextLabel; campaign: CampaignSnapshot }>('/api/map/labels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMapLabel: (
    labelId: string,
    patch: Partial<Pick<MapTextLabel, 'x' | 'y' | 'text' | 'color' | 'fontSize' | 'badge' | 'visibility'>>
  ) =>
    apiJson<{ label: MapTextLabel; campaign: CampaignSnapshot }>(
      `/api/map/labels/${encodeURIComponent(labelId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteMapLabel: (labelId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/map/labels/${encodeURIComponent(labelId)}`, {
      method: 'DELETE',
    }),

  createMapStroke: (payload: {
    points: Array<{ x: number; y: number }>;
    color?: string;
    width?: number;
    dashed?: boolean;
    label?: string;
    visibility?: 'all' | 'kp_only';
  }) =>
    apiJson<{ stroke: MapStroke; campaign: CampaignSnapshot }>('/api/map/strokes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteMapStroke: (strokeIdOrSpecial: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(
      `/api/map/strokes/${encodeURIComponent(strokeIdOrSpecial)}`,
      { method: 'DELETE' }
    ),

  createMapZone: (payload: Partial<MapZone>) =>
    apiJson<{ zone: MapZone; campaign: CampaignSnapshot }>('/api/map/zones', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMapZone: (zoneId: string, patch: Partial<MapZone>) =>
    apiJson<{ zone: MapZone; campaign: CampaignSnapshot }>(
      `/api/map/zones/${encodeURIComponent(zoneId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteMapZone: (zoneId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/map/zones/${encodeURIComponent(zoneId)}`, {
      method: 'DELETE',
    }),

  toggleQuestObjective: (questId: string, objectiveId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/quests/toggle', {
      method: 'PATCH',
      body: JSON.stringify({ questId, objectiveId }),
    }),

  getWidgetTemplates: () =>
    apiJson<{ templates: WidgetTemplateMeta[]; templatesDir?: string }>('/api/widget-templates'),

  saveWidgetTemplate: (payload: {
    widgetId?: string;
    id?: string;
    title?: string;
    description?: string;
    html?: string;
  }) =>
    apiJson<{ template: WidgetTemplateMeta; templates: WidgetTemplateMeta[] }>(
      '/api/widget-templates',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deleteWidgetTemplate: (templateId: string) =>
    apiJson<{ ok: boolean; deletedId: string; templates: WidgetTemplateMeta[] }>(
      `/api/widget-templates/${encodeURIComponent(templateId)}`,
      { method: 'DELETE' }
    ),

  healWidget: (
    widgetId: string,
    payload: { error: string; stack?: string; line?: number }
  ) =>
    apiJson<{ queued: boolean; widgetId: string }>(
      `/api/widgets/${encodeURIComponent(widgetId)}/heal`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  installWidgetTemplate: (payload: {
    templateId: string;
    widgetId?: string;
    title?: string;
    duplicate?: boolean;
  }) =>
    apiJson<{
      widget: SandboxWidgetSpec;
      alreadyInstalled?: boolean;
      campaign: CampaignSnapshot;
    }>('/api/widgets/install-template', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createWidget: (payload: {
    id?: string;
    title: string;
    description?: string;
    author?: string;
    html?: string;
  }) =>
    apiJson<{ widget: SandboxWidgetSpec; campaign: CampaignSnapshot }>('/api/widgets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateWidget: (
    widgetId: string,
    patch: { title?: string; description?: string; html?: string }
  ) =>
    apiJson<{ widget: SandboxWidgetSpec; campaign: CampaignSnapshot }>(
      `/api/widgets/${encodeURIComponent(widgetId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }
    ),

  deleteWidget: (widgetId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>(`/api/widgets/${encodeURIComponent(widgetId)}`, {
      method: 'DELETE',
    }),

  dispatchWidgetEvent: (payload: {
    targetWidgetId?: string;
    eventType: string;
    sourcePane: 'table' | 'stage' | 'agent' | 'host';
    sourceLabel?: string;
    payload?: Record<string, unknown>;
  }) =>
    apiJson<{ event: WidgetHostDispatchEvent; campaign: CampaignSnapshot }>(
      '/api/widgets/dispatch',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  postWidgetEvent: (
    widgetId: string,
    action: string,
    payload: Record<string, unknown>,
    target?: WidgetEventTarget,
    requestId?: string
  ) =>
    apiJson<{ ok?: boolean; campaign: CampaignSnapshot }>('/api/widgets/event', {
      method: 'POST',
      body: JSON.stringify({ widgetId, action, payload, ...(target ? { target } : {}), ...(requestId ? { requestId } : {}) }),
    }),

  selectWidget: (widgetId: string) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/widgets/select', {
      method: 'POST',
      body: JSON.stringify({ widgetId }),
    }),

  cycleWidget: () =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/widgets/cycle', { method: 'POST' }),

  uploadAsset: async (params: {
    file: File;
    name: string;
    category: AssetCategory;
    description?: string;
    tags?: string;
  }) => {
    const fd = new FormData();
    fd.append('file', params.file);
    fd.append('name', params.name);
    fd.append('category', params.category);
    if (params.description) fd.append('description', params.description);
    if (params.tags) fd.append('tags', params.tags);
    const res = await fetch('/api/assets/upload', {
      method: 'POST',
      headers: { 'X-TTTRPGE-Role': activeViewerRole },
      body: fd,
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<{ campaign: CampaignSnapshot }>;
  },

  importSillyTavernCard: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/puppets/import-card', {
      method: 'POST',
      headers: { 'X-TTTRPGE-Role': activeViewerRole },
      body: fd,
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<{ campaign: CampaignSnapshot; embeddedLoreCount: number }>;
  },

  importWorldInfo: (
    worldInfo: Record<string, unknown>,
    layer: 'L1_public' | 'L2_discovered' | 'L4_kp_secret'
  ) =>
    apiJson<{ campaign: CampaignSnapshot; importedCount: number }>('/api/lore/import', {
      method: 'POST',
      body: JSON.stringify({ worldInfo, layer }),
    }),

  getExportPreview: (format: ExportFormat, role?: UserRole) => {
    const effective = role ?? activeViewerRole;
    return apiJson<{ filename: string; mime: string; content: string }>(
      `/api/export?format=${encodeURIComponent(format)}&role=${encodeURIComponent(effective)}`
    );
  },

  getPiStatus: () =>
    apiJson<{
      projectId: string;
      projectPiDir: string;
      agents: Array<{
        agentId: string;
        agentName: string;
        sessionActive: boolean;
        codemodeEnabled: boolean;
        codemodeMode: 'on' | 'only';
        bashEnabled?: boolean;
        assetsUploadsDir?: string;
        llmwikiDir?: string;
        mcpServers: Array<{
          name: string;
          enabled: boolean;
          exposure: string;
          transport: 'stdio' | 'http';
          source: string;
          override?: string;
        }>;
        mcpErrors: string[];
        configuredExtensionPaths: string[];
        configuredSkillPaths: string[];
        activeTools: string[];
        loadedExtensions: string[];
        loadedSkills: string[];
        extensionErrors: string[];
        hindsightRag:
          | {
              enabled: true;
              baseUrl: string;
              privateBankId: string;
              publicBankId: string;
              publicAccess: 'read-write' | 'read';
            }
          | { enabled: false };
      }>;
    }>('/api/pi/status'),

  getModelCatalog: () => apiJson<ModelCatalogResponse>('/api/models/catalog'),

  getAcpPresets: () => apiJson<{ ok: boolean; presets: AcpPresetItem[] }>('/api/acp/presets'),

  probeAcp: (payload: { command: string; args?: string[]; authMethodId?: string }) =>
    apiJson<AcpProbeResponse>('/api/acp/probe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  discoverModels: (extraProviders?: CustomProviderProbe[]) =>
    extraProviders && extraProviders.length > 0
      ? apiJson<ModelCatalogResponse>('/api/models/discover', {
          method: 'POST',
          body: JSON.stringify({
            extraProviders: extraProviders.map((provider) => ({
              ...(provider.id ? { id: provider.id } : {}),
              ...(provider.name ? { name: provider.name } : {}),
              ...(provider.api ? { api: provider.api } : {}),
              baseUrl: provider.baseUrl,
              ...(provider.apiKey ? { apiKey: provider.apiKey } : {}),
            })),
          }),
        })
      : apiJson<ModelCatalogResponse>('/api/models/catalog'),

  inspectAgentPi: (agentId: string, viewerRole?: UserRole, limit = 80) => {
    const params = new URLSearchParams();
    if (viewerRole) params.set('viewerRole', viewerRole);
    if (limit !== undefined) params.set('limit', String(limit));
    const qs = params.toString();
    return apiJson<AgentPiInspection>(
      `/api/agents/${encodeURIComponent(agentId)}/pi-inspect${qs ? `?${qs}` : ''}`
    );
  },

  getPuppetContextFiles: (puppetId: string) =>
    apiJson<{ puppetId: string; puppetName: string; contextFiles: AgentContextFileItem[] }>(
      `/api/puppets/${encodeURIComponent(puppetId)}/context-files`
    ),

  savePuppetContextFile: (puppetId: string, path: string, content: string) =>
    apiJson<{ savedPath: string; scope: string; contextFiles: AgentContextFileItem[] }>(
      `/api/puppets/${encodeURIComponent(puppetId)}/context-files`,
      {
        method: 'PUT',
        body: JSON.stringify({ path, content }),
      }
    ),

  popDirector: (frameId?: string, reason?: string) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/directors/pop', {
      method: 'POST',
      body: JSON.stringify({ frameId, reason }),
    }),

  clearDirectors: () =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/directors/clear', {
      method: 'POST',
    }),

  // ---- Local LLMWiki Knowledge Base Entry ----
  getLlmWiki: () => apiJson<LlmWikiOverview>('/api/llmwiki'),

  readLlmWikiPage: (pagePath: string) =>
    apiJson<{ ok: boolean; path: string; content: string; wikiDir: string }>(
      `/api/llmwiki/page?path=${encodeURIComponent(pagePath)}`
    ),

  saveLlmWikiPage: (pagePath: string, content: string) =>
    apiJson<{ ok: boolean; path: string; wikiDir: string; overview: LlmWikiOverview }>(
      '/api/llmwiki/page',
      {
        method: 'PUT',
        body: JSON.stringify({ path: pagePath, content }),
      }
    ),

  deleteLlmWikiPage: (pagePath: string) =>
    apiJson<{ ok: boolean; path: string; wikiDir: string; overview: LlmWikiOverview }>(
      `/api/llmwiki/page?path=${encodeURIComponent(pagePath)}`,
      { method: 'DELETE' }
    ),

  // ---- Agent Card & Memory Export / Import + Shared Agent Vault ----
  exportAgentBundle: (agentId: string, sharedId?: string) =>
    apiJson<{ bundle: Record<string, unknown> }>(
      `/api/agents/${encodeURIComponent(agentId)}/export${sharedId ? `?sharedId=${encodeURIComponent(sharedId)}` : ''}`
    ),

  importAgentBundle: (payload: {
    bundle: Record<string, unknown>;
    boundPuppetId?: string;
    createPuppet?: boolean;
  }) =>
    apiJson<{ campaign: CampaignSnapshot }>('/api/agents/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  publishAgentToSharedVault: (
    agentId: string,
    payload?: { sharedId?: string; vaultDir?: string; linkAsSharedRef?: boolean }
  ) =>
    apiJson<{
      sharedId: string;
      vaultDir: string;
      agentDir: string;
      summary: SharedAgentSummary;
      sharedRef?: SharedAgentRef;
      campaign: CampaignSnapshot;
    }>(`/api/agents/${encodeURIComponent(agentId)}/shared-vault/publish`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  updateAgentSharedRef: (agentId: string, sharedRef: SharedAgentRef | null) =>
    apiJson<{ campaign: CampaignSnapshot }>(
      `/api/agents/${encodeURIComponent(agentId)}/shared-ref`,
      {
        method: 'PATCH',
        body: JSON.stringify({ sharedRef }),
      }
    ),

  listSharedAgents: (vaultDir?: string) =>
    apiJson<{ vaultDir: string; agents: SharedAgentSummary[] }>(
      `/api/shared-agents${vaultDir ? `?vaultDir=${encodeURIComponent(vaultDir)}` : ''}`
    ),

  mountSharedAgent: (
    sharedId: string,
    payload?: {
      mode?: 'reference' | 'copy';
      vaultDir?: string;
      boundPuppetId?: string;
      createPuppet?: boolean;
    }
  ) =>
    apiJson<{ campaign: CampaignSnapshot; vaultDir: string }>(
      `/api/shared-agents/${encodeURIComponent(sharedId)}/mount`,
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    ),

  // ---- WorldBox Live MCP Bridge & Cangming Overlay ----
  getWorldBox: (role?: UserRole) => {
    const effective = role ?? activeViewerRole;
    return apiJson<{ ok: boolean; worldBox: WorldBoxView }>(
      `/api/worldbox?role=${encodeURIComponent(effective)}`
    );
  },

  getWorldBoxMapOps: (role?: UserRole) => {
    const effective = role ?? activeViewerRole;
    return apiJson<{ ok: boolean } & WorldBoxMapOpsPayload>(
      `/api/worldbox/map-ops?role=${encodeURIComponent(effective)}`
    );
  },

  getWorldBoxScreenshot: (fresh = false) =>
    apiJson<{ ok: boolean; screenshot: WorldBoxScreenshotFrame }>(
      `/api/worldbox/screenshot?role=human_kp${fresh ? '&fresh=1' : ''}`
    ),

  connectWorldBox: (launchConfig?: Record<string, unknown>) =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView }>('/api/worldbox/connect', {
      method: 'POST',
      body: JSON.stringify(launchConfig ? { launchConfig } : {}),
    }),

  disconnectWorldBox: () =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView }>('/api/worldbox/disconnect', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  probeWorldBox: () =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView }>('/api/worldbox/probe', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  syncWorldBox: (sampleRegions = false) =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView; newEvents: WorldBoxChronicleEntry[] }>(
      '/api/worldbox/sync',
      {
        method: 'POST',
        body: JSON.stringify({ force: true, sampleRegions }),
      }
    ),

  controlWorldBox: (payload: {
    action: 'pause' | 'resume' | 'set_speed' | 'dismiss_window';
    speedId?: string;
  }) =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView }>('/api/worldbox/control', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  executeWorldBoxAction: (payload: Record<string, unknown>) =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView; result: Record<string, unknown> }>(
      '/api/worldbox/action',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  importWorldBoxBlueprint: (payload: { sourcePath?: string; blueprintJson?: unknown }) =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView }>('/api/worldbox/blueprint/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  buildWorldBoxBlueprint: (payload?: { preferredSlot?: string; dryRun?: boolean }) =>
    apiJson<{
      ok: boolean;
      dryRun: boolean;
      allocatedSlot: string;
      savedPath: string | null;
      stats: { terrainOps: number; powerOps: number; spawns: number; bindingsCreated: number };
      worldBox: WorldBoxView;
    }>('/api/worldbox/blueprint/build', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  loadWorldBoxNativeArchive: (payload?: { archiveRelPath?: string; bindingsRelPath?: string }) =>
    apiJson<{
      ok: boolean;
      archiveRelPath: string;
      sha256: string;
      bindingsAdopted: number;
      worldBox: WorldBoxView;
    }>('/api/worldbox/blueprint/load-archive', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  saveOrLoadWorldBox: (payload: {
    action: 'save' | 'load';
    name?: string;
    preferredSlot?: string;
    checkpointName?: string;
    pathOrSlot?: string;
    isolatedCampaignFolder?: boolean;
  }) =>
    apiJson<{ ok: boolean; slotOrPath?: string; worldBox: WorldBoxView }>('/api/worldbox/saves', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  mutateWorldBoxOverlay: (payload: Record<string, unknown> & { action: string; visibility?: WorldBoxVisibility }) =>
    apiJson<{ ok: boolean; worldBox: WorldBoxView }>('/api/worldbox/overlay', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
