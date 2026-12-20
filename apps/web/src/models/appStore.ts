import { createObservableStore, type ObservableStore } from '../mvvm/observableStore';
import { WORLD_BOX_TAB_ID } from '../types/trpg';
import type {
  AgentLiveTraceEvent,
  AgentLiveTraceState,
  CampaignSnapshot,
  CanvasTabId,
  CheckpointInfo,
  LiveTextStreamEvent,
  MobileTabId,
  PiAgentProfile,
  PuppetControlMode,
  StageEntry,
  StagePlayMode,
  StorageSummary,
  UserRole,
  WidgetHostDispatchEvent,
  WidgetTemplateMeta,
} from '../types/trpg';
import type { CampaignPayload } from './campaignRepository';

export interface MobileBridgeNotice {
  text: string;
  targetTab: MobileTabId;
}

export interface PendingUserTableTrigger {
  channelId: string;
  authorId: string;
  body: string;
}

export interface AppModelState {
  campaign: CampaignSnapshot | null;
  checkpoints: CheckpointInfo[];
  storage: StorageSummary | null;
  loadError: string | null;
  userRole: UserRole;
  controlMode: PuppetControlMode;
  canvasTab: CanvasTabId;
  mobileTab: MobileTabId;
  mobileBridgeNotice: MobileBridgeNotice | null;
  /** Realtime socket lifecycle (drives the connection dot + reconnect notice). */
  realtimeStatus: 'connecting' | 'online' | 'reconnecting';
  selectedZoneId: string;
  activeChannelId: string;
  aiPaused: boolean;
  isBusy: boolean;
  freeChatRunning: boolean;
  stagePlayMode: StagePlayMode;
  stageAutoPlaying: boolean;
  stageAutoBeatCount: number;
  highlightedStageId: string | null;
  /** Message IDs newly produced in the current round, keyed by channelId */
  roundNewTableMessageIds: Record<string, string[]>;
  /** Stage entry IDs newly produced in the current round */
  roundNewStageEntryIds: string[];
  /** Baseline IDs already observed so only newly arriving messages trigger current-round dots */
  knownTableMessageIds: string[];
  knownStageEntryIds: string[];
  /** When true, the next new Stage arrival clears previous Stage round dots before lighting up */
  stageRoundRolloverArmed: boolean;
  /** Matches the server-echoed copy of the user's own sendMessage so it stays an anchor without a dot */
  pendingUserTableTrigger: PendingUserTableTrigger | null;
  inspectedPromptEntry: StageEntry | null;
  inspectedPuppetId: string | null;
  inspectedAgentId: string | null;
  settingsOpen: boolean;
  assetsOpen: boolean;
  exportOpen: boolean;
  rosterOpen: boolean;
  quickStartOpen: boolean;
  agentLiveTraces: Record<string, AgentLiveTraceState>;
  activeStageStreams: Record<string, LiveTextStreamEvent>;
  activeTableStreams: Record<string, LiveTextStreamEvent>;
  widgetTemplates: WidgetTemplateMeta[];
  lastWidgetDispatchEvent: WidgetHostDispatchEvent | null;
}

const VALID_MOBILE_TABS: ReadonlyArray<MobileTabId> = ['stage', 'table', 'canvas'];

export function readInitialTabsFromSearch(search?: string): {
  mobileTab: MobileTabId;
  canvasTab: CanvasTabId;
} {
  const query =
    search !== undefined
      ? search
      : typeof window !== 'undefined' && window.location
        ? window.location.search
        : '';
  const params = query ? new URLSearchParams(query) : null;
  const rawMobile = params?.get('mobileTab') as MobileTabId | null;
  const rawCanvas = params?.get('canvasTab') ?? params?.get('widget') ?? '';

  return {
    mobileTab: rawMobile && VALID_MOBILE_TABS.includes(rawMobile) ? rawMobile : 'stage',
    canvasTab: rawCanvas.trim(),
  };
}

function isOptimisticMessageId(id: string): boolean {
  return id.startsWith('ooc-opt-');
}

function collectKnownTableIds(campaign: CampaignSnapshot | null | undefined): string[] {
  if (!campaign) return [];
  return campaign.tableMessages
    .map((m) => m.id)
    .filter((id) => !isOptimisticMessageId(id));
}

function collectKnownStageIds(campaign: CampaignSnapshot | null | undefined): string[] {
  if (!campaign) return [];
  return campaign.stageEntries.map((e) => e.id);
}

export function reconcileRoundHighlights(
  prev: AppModelState,
  next: AppModelState
): AppModelState {
  if (Object.is(prev.campaign, next.campaign)) return next;
  const nextCamp = next.campaign;
  if (!nextCamp) {
    return {
      ...next,
      roundNewTableMessageIds: {},
      roundNewStageEntryIds: [],
      knownTableMessageIds: [],
      knownStageEntryIds: [],
      stageRoundRolloverArmed: false,
      pendingUserTableTrigger: null,
    };
  }

  const isInitialOrProjectSwitch =
    prev.campaign === null || prev.campaign.id !== nextCamp.id;
  if (isInitialOrProjectSwitch) {
    return {
      ...next,
      roundNewTableMessageIds: {},
      roundNewStageEntryIds: [],
      knownTableMessageIds: collectKnownTableIds(nextCamp),
      knownStageEntryIds: collectKnownStageIds(nextCamp),
      stageRoundRolloverArmed: false,
      pendingUserTableTrigger: null,
    };
  }

  // ---- Table messages reconciliation ----
  const knownTableSet = new Set(next.knownTableMessageIds);
  const currentTableIdSet = new Set<string>();
  const nextKnownTable = [...next.knownTableMessageIds];
  let pendingTrigger = next.pendingUserTableTrigger;

  const addedTableByChannel = new Map<string, string[]>();
  for (const msg of nextCamp.tableMessages) {
    if (isOptimisticMessageId(msg.id)) continue;
    currentTableIdSet.add(msg.id);
    if (knownTableSet.has(msg.id)) continue;

    knownTableSet.add(msg.id);
    nextKnownTable.push(msg.id);

    if (
      pendingTrigger &&
      msg.channel === pendingTrigger.channelId &&
      msg.authorId === pendingTrigger.authorId &&
      msg.body.trim() === pendingTrigger.body
    ) {
      pendingTrigger = null;
      continue;
    }

    const bucket = addedTableByChannel.get(msg.channel) ?? [];
    bucket.push(msg.id);
    addedTableByChannel.set(msg.channel, bucket);
  }

  let tableRoundChanged =
    nextKnownTable.length !== next.knownTableMessageIds.length ||
    pendingTrigger !== next.pendingUserTableTrigger;

  const nextRoundTable: Record<string, string[]> = {};
  const validChannelIds = new Set(nextCamp.channels.map((c) => c.id));
  const allChannels = new Set<string>([
    ...Object.keys(next.roundNewTableMessageIds),
    ...addedTableByChannel.keys(),
  ]);
  for (const chId of allChannels) {
    if (!validChannelIds.has(chId)) {
      tableRoundChanged = true;
      continue;
    }
    const existing = (next.roundNewTableMessageIds[chId] ?? []).filter((id) =>
      currentTableIdSet.has(id)
    );
    const added = addedTableByChannel.get(chId) ?? [];
    const merged = added.length > 0 ? [...existing, ...added] : existing;
    if (merged.length > 0) {
      nextRoundTable[chId] = merged;
    }
    const prevList = next.roundNewTableMessageIds[chId] ?? [];
    if (
      merged.length !== prevList.length ||
      merged.some((id, idx) => prevList[idx] !== id)
    ) {
      tableRoundChanged = true;
    }
  }

  // ---- Stage entries reconciliation ----
  const knownStageSet = new Set(next.knownStageEntryIds);
  const currentStageIdSet = new Set<string>();
  const nextKnownStage = [...next.knownStageEntryIds];
  const addedStageIds: string[] = [];

  for (const entry of nextCamp.stageEntries) {
    currentStageIdSet.add(entry.id);
    if (knownStageSet.has(entry.id)) continue;
    knownStageSet.add(entry.id);
    nextKnownStage.push(entry.id);
    if (entry.modelUsed === 'Human Manual IC') continue;
    addedStageIds.push(entry.id);
  }

  let stageRolloverArmed = next.stageRoundRolloverArmed;
  let baseRoundStage = next.roundNewStageEntryIds.filter((id) => currentStageIdSet.has(id));
  if (stageRolloverArmed && addedStageIds.length > 0) {
    baseRoundStage = [];
    stageRolloverArmed = false;
  }
  const nextRoundStage =
    addedStageIds.length > 0 ? [...baseRoundStage, ...addedStageIds] : baseRoundStage;

  const stageRoundChanged =
    nextKnownStage.length !== next.knownStageEntryIds.length ||
    stageRolloverArmed !== next.stageRoundRolloverArmed ||
    nextRoundStage.length !== next.roundNewStageEntryIds.length ||
    nextRoundStage.some((id, idx) => next.roundNewStageEntryIds[idx] !== id);

  if (!tableRoundChanged && !stageRoundChanged) return next;

  return {
    ...next,
    roundNewTableMessageIds: tableRoundChanged ? nextRoundTable : next.roundNewTableMessageIds,
    roundNewStageEntryIds: stageRoundChanged ? nextRoundStage : next.roundNewStageEntryIds,
    knownTableMessageIds:
      nextKnownTable.length !== next.knownTableMessageIds.length
        ? nextKnownTable
        : next.knownTableMessageIds,
    knownStageEntryIds:
      nextKnownStage.length !== next.knownStageEntryIds.length
        ? nextKnownStage
        : next.knownStageEntryIds,
    stageRoundRolloverArmed: stageRolloverArmed,
    pendingUserTableTrigger: pendingTrigger,
  };
}

export function createDefaultAppState(initial?: Partial<AppModelState>): AppModelState {
  const tabs = readInitialTabsFromSearch();
  const initialCampaign = initial?.campaign ?? null;
  return {
    campaign: null,
    checkpoints: [],
    storage: null,
    loadError: null,
    userRole: 'human_pl',
    controlMode: 'director',
    canvasTab: tabs.canvasTab,
    mobileTab: tabs.mobileTab,
    mobileBridgeNotice: null,
    realtimeStatus: 'connecting',
    selectedZoneId: '',
    activeChannelId: 'main',
    aiPaused: false,
    isBusy: false,
    freeChatRunning: false,
    stagePlayMode: 'multi_4',
    stageAutoPlaying: false,
    stageAutoBeatCount: 0,
    highlightedStageId: null,
    roundNewTableMessageIds: {},
    roundNewStageEntryIds: [],
    knownTableMessageIds: collectKnownTableIds(initialCampaign),
    knownStageEntryIds: collectKnownStageIds(initialCampaign),
    stageRoundRolloverArmed: false,
    pendingUserTableTrigger: null,
    inspectedPromptEntry: null,
    inspectedPuppetId: null,
    inspectedAgentId: null,
    settingsOpen: false,
    assetsOpen: false,
    exportOpen: false,
    rosterOpen: false,
    quickStartOpen: false,
    agentLiveTraces: {},
    activeStageStreams: {},
    activeTableStreams: {},
    widgetTemplates: [],
    lastWidgetDispatchEvent: null,
    ...initial,
  };
}

export function createAppModelStore(
  initial?: Partial<AppModelState>
): ObservableStore<AppModelState> {
  const baseStore = createObservableStore<AppModelState>(createDefaultAppState(initial));
  return {
    getState: baseStore.getState,
    subscribe: baseStore.subscribe,
    setState: (updater) => {
      baseStore.setState((prev) => {
        let candidate: AppModelState;
        if (typeof updater === 'function') {
          candidate = updater(prev);
        } else {
          const keys = Object.keys(updater) as Array<keyof AppModelState>;
          let changed = false;
          for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (!Object.is(prev[key], updater[key])) {
              changed = true;
              break;
            }
          }
          if (!changed) return prev;
          candidate = { ...prev, ...updater };
        }
        if (Object.is(candidate, prev)) return prev;
        return reconcileRoundHighlights(prev, candidate);
      });
    },
  };
}

export function beginTableRound(
  store: ObservableStore<AppModelState>,
  channelId: string,
  userTrigger?: PendingUserTableTrigger | null
): void {
  store.setState((prev) => {
    const nextRoundTable = { ...prev.roundNewTableMessageIds };
    delete nextRoundTable[channelId];
    return {
      ...prev,
      roundNewTableMessageIds: nextRoundTable,
      stageRoundRolloverArmed: true,
      pendingUserTableTrigger: userTrigger ?? null,
    };
  });
}

export function beginStageRound(store: ObservableStore<AppModelState>): void {
  store.setState((prev) => ({
    ...prev,
    roundNewStageEntryIds: [],
    stageRoundRolloverArmed: false,
  }));
}

export function resetRoundHighlights(
  store: ObservableStore<AppModelState>,
  campaign: CampaignSnapshot | null
): void {
  store.setState((prev) => ({
    ...prev,
    roundNewTableMessageIds: {},
    roundNewStageEntryIds: [],
    knownTableMessageIds: collectKnownTableIds(campaign),
    knownStageEntryIds: collectKnownStageIds(campaign),
    stageRoundRolloverArmed: false,
    pendingUserTableTrigger: null,
  }));
}

export function clearTableRoundHighlights(
  store: ObservableStore<AppModelState>,
  channelId: string
): void {
  store.setState((prev) => {
    if (!prev.roundNewTableMessageIds[channelId]?.length) return prev;
    const nextRoundTable = { ...prev.roundNewTableMessageIds };
    delete nextRoundTable[channelId];
    return { ...prev, roundNewTableMessageIds: nextRoundTable };
  });
}

export function dismissTableMessageHighlight(
  store: ObservableStore<AppModelState>,
  channelId: string,
  messageId: string
): void {
  store.setState((prev) => {
    const cur = prev.roundNewTableMessageIds[channelId];
    if (!cur || !cur.includes(messageId)) return prev;
    const filtered = cur.filter((id) => id !== messageId);
    const nextRoundTable = { ...prev.roundNewTableMessageIds };
    if (filtered.length > 0) {
      nextRoundTable[channelId] = filtered;
    } else {
      delete nextRoundTable[channelId];
    }
    return { ...prev, roundNewTableMessageIds: nextRoundTable };
  });
}

export function clearStageRoundHighlights(store: ObservableStore<AppModelState>): void {
  store.setState((prev) =>
    prev.roundNewStageEntryIds.length > 0 ? { ...prev, roundNewStageEntryIds: [] } : prev
  );
}

export function dismissStageEntryHighlight(
  store: ObservableStore<AppModelState>,
  entryId: string
): void {
  store.setState((prev) => {
    if (!prev.roundNewStageEntryIds.includes(entryId)) return prev;
    return {
      ...prev,
      roundNewStageEntryIds: prev.roundNewStageEntryIds.filter((id) => id !== entryId),
    };
  });
}

const STREAM_STALE_MS = 90_000;

function isStreamStale(ev: LiveTextStreamEvent, nowMs: number): boolean {
  if (!ev.timestamp) return false;
  const parsed = Date.parse(ev.timestamp);
  if (!Number.isFinite(parsed)) return false;
  return nowMs - parsed > STREAM_STALE_MS;
}

function pruneResolvedStreams(
  prev: AppModelState,
  nextCampaign: CampaignSnapshot,
  projectChanged: boolean
): {
  activeStageStreams: Record<string, LiveTextStreamEvent>;
  activeTableStreams: Record<string, LiveTextStreamEvent>;
} {
  if (projectChanged) {
    return { activeStageStreams: {}, activeTableStreams: {} };
  }
  const nowMs = Date.now();
  const prevStageIds = new Set((prev.campaign?.stageEntries ?? []).map((e) => e.id));
  const newStageEntries = nextCampaign.stageEntries.filter((e) => !prevStageIds.has(e.id));

  let stageChanged = false;
  const nextStageStreams: Record<string, LiveTextStreamEvent> = {};
  for (const [id, ev] of Object.entries(prev.activeStageStreams)) {
    const matchedNew = newStageEntries.some(
      (entry) => entry.id === id || entry.speakerId === ev.speakerId
    );
    if (ev.done || matchedNew || isStreamStale(ev, nowMs)) {
      stageChanged = true;
      continue;
    }
    nextStageStreams[id] = ev;
  }

  const prevTableIds = new Set(
    (prev.campaign?.tableMessages ?? [])
      .map((m) => m.id)
      .filter((id) => !isOptimisticMessageId(id))
  );
  const newTableMessages = nextCampaign.tableMessages.filter(
    (m) => !isOptimisticMessageId(m.id) && !prevTableIds.has(m.id)
  );

  let tableChanged = false;
  const nextTableStreams: Record<string, LiveTextStreamEvent> = {};
  for (const [id, ev] of Object.entries(prev.activeTableStreams)) {
    const streamCh = ev.channelId || 'main';
    const matchedNew = newTableMessages.some(
      (msg) => msg.id === id || (msg.channel === streamCh && msg.authorId === ev.speakerId)
    );
    if (ev.done || matchedNew || isStreamStale(ev, nowMs)) {
      tableChanged = true;
      continue;
    }
    nextTableStreams[id] = ev;
  }

  return {
    activeStageStreams: stageChanged ? nextStageStreams : prev.activeStageStreams,
    activeTableStreams: tableChanged ? nextTableStreams : prev.activeTableStreams,
  };
}

export function applyLiveTextStreamEvent(
  store: ObservableStore<AppModelState>,
  event: LiveTextStreamEvent,
  projectId?: string
): void {
  if (!event || !event.streamId) return;
  store.setState((prev) => {
    if (projectId && prev.campaign && prev.campaign.id !== projectId) {
      return prev;
    }
    const isStage = event.streamType === 'stage';
    const currentMap = isStage ? prev.activeStageStreams : prev.activeTableStreams;

    if (event.done) {
      if (!(event.streamId in currentMap)) return prev;
      const nextMap = { ...currentMap };
      delete nextMap[event.streamId];
      return isStage
        ? { ...prev, activeStageStreams: nextMap }
        : { ...prev, activeTableStreams: nextMap };
    }

    const existing = currentMap[event.streamId];
    const resolvedText =
      event.fullText !== undefined && event.fullText !== ''
        ? event.fullText
        : event.delta
          ? `${existing?.fullText ?? ''}${event.delta}`
          : existing?.fullText ?? '';

    const merged: LiveTextStreamEvent = {
      ...existing,
      ...event,
      fullText: resolvedText,
    };

    const nextMap = {
      ...currentMap,
      [event.streamId]: merged,
    };
    return isStage
      ? { ...prev, activeStageStreams: nextMap }
      : { ...prev, activeTableStreams: nextMap };
  });
}

export function applyServerPayload(
  store: ObservableStore<AppModelState>,
  payload: CampaignPayload,
  options?: { resetRoundBaseline?: boolean }
): void {
  store.setState((prev) => {
    const nextZones = payload.campaign.zones;
    const nextChannels = payload.campaign.channels;
    const nextSelectedZoneId = nextZones.some((z) => z.id === prev.selectedZoneId)
      ? prev.selectedZoneId
      : nextZones[0]?.id || '';
    const nextActiveChannelId = nextChannels.some((c) => c.id === prev.activeChannelId)
      ? prev.activeChannelId
      : nextChannels[0]?.id || 'main';
    const projectChanged =
      prev.campaign !== null && prev.campaign.id !== payload.campaign.id;

    const nextWidgets = payload.campaign.widgets ?? [];
    const hasWorldBox = Boolean(payload.campaign.worldBox);
    const nextCanvasTab =
      !projectChanged && hasWorldBox && prev.canvasTab === WORLD_BOX_TAB_ID
        ? WORLD_BOX_TAB_ID
        : payload.campaign.activeWidgetId &&
          nextWidgets.some((w) => w.id === payload.campaign.activeWidgetId)
          ? payload.campaign.activeWidgetId
          : prev.canvasTab && nextWidgets.some((w) => w.id === prev.canvasTab)
            ? prev.canvasTab
            : nextWidgets[0]?.id || '';

    const shouldResetBaseline = Boolean(options?.resetRoundBaseline);
    const prunedStreams = pruneResolvedStreams(prev, payload.campaign, projectChanged);

    return {
      ...prev,
      campaign: payload.campaign,
      loadError: null,
      controlMode: payload.campaign.humanControlMode ?? prev.controlMode,
      checkpoints: payload.checkpoints ?? prev.checkpoints,
      storage: payload.storage ?? prev.storage,
      selectedZoneId: nextSelectedZoneId,
      activeChannelId: nextActiveChannelId,
      canvasTab: nextCanvasTab,
      agentLiveTraces: projectChanged ? {} : prev.agentLiveTraces,
      activeStageStreams: prunedStreams.activeStageStreams,
      activeTableStreams: prunedStreams.activeTableStreams,
      ...(shouldResetBaseline
        ? {
            roundNewTableMessageIds: {},
            roundNewStageEntryIds: [],
            knownTableMessageIds: collectKnownTableIds(payload.campaign),
            knownStageEntryIds: collectKnownStageIds(payload.campaign),
            stageRoundRolloverArmed: false,
            pendingUserTableTrigger: null,
          }
        : {}),
    };
  });
}

const MAX_LIVE_TRACE_EVENTS = 60;

export function applyAgentLiveTraceEvent(
  store: ObservableStore<AppModelState>,
  payload: { projectId?: string; agentId: string; event: AgentLiveTraceEvent }
): void {
  const { projectId, agentId, event } = payload;
  store.setState((prev) => {
    if (projectId && prev.campaign && prev.campaign.id !== projectId) {
      return prev;
    }
    const existing: AgentLiveTraceState = prev.agentLiveTraces[agentId] || {
      thinkingText: '',
      draftText: '',
      activeToolName: null,
      events: [],
    };

    let thinkingText = existing.thinkingText;
    let draftText = existing.draftText;
    let activeToolName = existing.activeToolName;

    switch (event.kind) {
      case 'turn_start':
        thinkingText = '';
        draftText = '';
        activeToolName = null;
        break;
      case 'thinking':
        thinkingText = event.detail !== undefined ? event.detail : event.summary;
        break;
      case 'text':
        draftText = event.detail !== undefined ? event.detail : event.summary;
        break;
      case 'tool_start':
        activeToolName = event.toolName || event.summary || null;
        break;
      case 'tool_end':
        activeToolName = null;
        break;
      case 'settled':
        activeToolName = null;
        break;
      default:
        break;
    }

    const idx = existing.events.findIndex((e) => e.id === event.id);
    const nextEvents =
      idx >= 0
        ? existing.events.map((e, i) => (i === idx ? event : e))
        : [...existing.events, event].slice(-MAX_LIVE_TRACE_EVENTS);

    return {
      ...prev,
      agentLiveTraces: {
        ...prev.agentLiveTraces,
        [agentId]: {
          thinkingText,
          draftText,
          activeToolName,
          events: nextEvents,
        },
      },
    };
  });
}

export function seedAgentLiveTrace(
  store: ObservableStore<AppModelState>,
  agentId: string,
  live: AgentLiveTraceState
): void {
  store.setState((prev) => {
    const existing = prev.agentLiveTraces[agentId];
    if (existing && existing.events.length > live.events.length) {
      return prev;
    }
    return {
      ...prev,
      agentLiveTraces: {
        ...prev.agentLiveTraces,
        [agentId]: live,
      },
    };
  });
}

export function getHumanAgent(campaign: CampaignSnapshot | null): PiAgentProfile | undefined {
  if (!campaign) return undefined;
  return campaign.agents.find((a) => a.kind === 'human_pl') || campaign.agents[0];
}

export function getMyBoundPuppetId(campaign: CampaignSnapshot | null): string {
  if (!campaign) return '';
  const humanAgent = getHumanAgent(campaign);
  return (
    humanAgent?.boundPuppetId ||
    campaign.puppets.find((p) => p.roleType === 'pc')?.id ||
    campaign.puppets[0]?.id ||
    ''
  );
}
