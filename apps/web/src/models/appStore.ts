import { createObservableStore, type ObservableStore } from '../mvvm/observableStore';
import type {
  AgentLiveTraceEvent,
  AgentLiveTraceState,
  CampaignSnapshot,
  CanvasTabId,
  CheckpointInfo,
  MobileTabId,
  PiAgentProfile,
  PuppetControlMode,
  StageEntry,
  StorageSummary,
  UserRole,
} from '../types/trpg';
import type { CampaignPayload } from './campaignRepository';

export interface MobileBridgeNotice {
  text: string;
  targetTab: MobileTabId;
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
  selectedZoneId: string;
  activeChannelId: string;
  aiPaused: boolean;
  isBusy: boolean;
  freeChatRunning: boolean;
  highlightedStageId: string | null;
  inspectedPromptEntry: StageEntry | null;
  inspectedPuppetId: string | null;
  inspectedAgentId: string | null;
  settingsOpen: boolean;
  assetsOpen: boolean;
  exportOpen: boolean;
  rosterOpen: boolean;
  agentLiveTraces: Record<string, AgentLiveTraceState>;
}

const VALID_MOBILE_TABS: ReadonlyArray<MobileTabId> = ['stage', 'table', 'canvas'];
const VALID_CANVAS_TABS: ReadonlyArray<CanvasTabId> = [
  'rules',
  'quests',
  'map',
  'status',
  'sandbox',
];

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
  const rawCanvas = params?.get('canvasTab') as CanvasTabId | null;

  return {
    mobileTab: rawMobile && VALID_MOBILE_TABS.includes(rawMobile) ? rawMobile : 'stage',
    canvasTab: rawCanvas && VALID_CANVAS_TABS.includes(rawCanvas) ? rawCanvas : 'rules',
  };
}

export function createDefaultAppState(initial?: Partial<AppModelState>): AppModelState {
  const tabs = readInitialTabsFromSearch();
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
    selectedZoneId: '',
    activeChannelId: 'main',
    aiPaused: false,
    isBusy: false,
    freeChatRunning: false,
    highlightedStageId: null,
    inspectedPromptEntry: null,
    inspectedPuppetId: null,
    inspectedAgentId: null,
    settingsOpen: false,
    assetsOpen: false,
    exportOpen: false,
    rosterOpen: false,
    agentLiveTraces: {},
    ...initial,
  };
}

export function createAppModelStore(
  initial?: Partial<AppModelState>
): ObservableStore<AppModelState> {
  return createObservableStore<AppModelState>(createDefaultAppState(initial));
}

export function applyServerPayload(
  store: ObservableStore<AppModelState>,
  payload: CampaignPayload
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

    return {
      ...prev,
      campaign: payload.campaign,
      loadError: null,
      controlMode: payload.campaign.humanControlMode ?? prev.controlMode,
      checkpoints: payload.checkpoints ?? prev.checkpoints,
      storage: payload.storage ?? prev.storage,
      selectedZoneId: nextSelectedZoneId,
      activeChannelId: nextActiveChannelId,
      agentLiveTraces: projectChanged ? {} : prev.agentLiveTraces,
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
