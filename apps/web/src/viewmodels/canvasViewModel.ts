import type { ObservableStore } from '../mvvm/observableStore';
import type { AppModelState } from '../models/appStore';
import type { CampaignRepository } from '../models/campaignRepository';
import type { TableViewModel } from './tableViewModel';
import {
  WORLD_BOX_TAB_ID,
  type CanvasTabId,
  type MapBoardData,
  type MapPin,
  type MapPinIcon,
  type MapTextLabel,
  type MapZone,
  type PuppetCard,
  type QuestCard,
  type RuleClause,
  type SandboxWidgetSpec,
  type WidgetEventTarget,
  type WidgetTemplateMeta,
} from '../types/trpg';

export interface WidgetEventPayload {
  widgetId: string;
  action: string;
  target?: WidgetEventTarget;
  payload: Record<string, unknown>;
  requestId?: string;
}

export interface CanvasViewState {
  hasWorldBox: boolean;
  selectedZone: MapZone | undefined;
  mapBoard: MapBoardData;
  allMapTags: string[];
  activeWidget: SandboxWidgetSpec | undefined;
  pcPuppets: PuppetCard[];
  visibleQuests: QuestCard[];
}

export function deriveCanvasViewState(
  state: Pick<AppModelState, 'campaign' | 'userRole' | 'selectedZoneId'>
): CanvasViewState {
  const zones = state.campaign?.zones ?? [];
  const widgets = state.campaign?.widgets ?? [];
  const puppets = state.campaign?.puppets ?? [];
  const quests = state.campaign?.quests ?? [];

  const selectedZone = zones.find((z) => z.id === state.selectedZoneId) ?? zones[0];
  const fallbackWidth = Math.max(1200, ...zones.map((z) => z.x + z.w + 80));
  const fallbackHeight = Math.max(780, ...zones.map((z) => z.y + z.h + 80));
  const rawBoard = state.campaign?.mapBoard;
  const safePins: MapPin[] = Array.isArray(rawBoard?.pins)
    ? rawBoard.pins
        .filter((p): p is MapPin => Boolean(p && typeof p === 'object'))
        .map((p, idx) => ({
          ...p,
          id: p.id || `pin-${idx + 1}`,
          x: Number.isFinite(p.x) ? p.x : 120,
          y: Number.isFinite(p.y) ? p.y : 120,
          label: p.label || `图钉 #${idx + 1}`,
          tags: Array.isArray(p.tags)
            ? p.tags.map((t) => String(t ?? '').trim()).filter(Boolean)
            : [],
          color: p.color || '#dfa12b',
          authorId: p.authorId || 'kp-core',
          authorName: p.authorName || 'KP',
          authorRole: p.authorRole || 'kp',
          visibility: p.visibility === 'kp_only' ? 'kp_only' : 'all',
          createdAt: p.createdAt || '',
          updatedAt: p.updatedAt || '',
        }))
    : [];
  const safeStrokes = Array.isArray(rawBoard?.strokes)
    ? rawBoard.strokes
        .filter((s) => Boolean(s && typeof s === 'object' && Array.isArray(s.points) && s.points.length >= 2))
        .map((s, idx) => ({
          ...s,
          id: s.id || `stroke-${idx + 1}`,
          color: s.color || '#dfa12b',
          width: Number.isFinite(s.width) ? s.width : 3,
          authorId: s.authorId || 'kp-core',
          authorName: s.authorName || 'KP',
          visibility: s.visibility === 'kp_only' ? ('kp_only' as const) : ('all' as const),
          createdAt: s.createdAt || '',
        }))
    : [];
  const safeLabels: MapTextLabel[] = Array.isArray(rawBoard?.labels)
    ? rawBoard.labels
        .filter((l): l is MapTextLabel => Boolean(l && typeof l === 'object'))
        .map((l, idx) => ({
          ...l,
          id: l.id || `label-${idx + 1}`,
          x: Number.isFinite(l.x) ? l.x : 120,
          y: Number.isFinite(l.y) ? l.y : 120,
          text: l.text || '标注',
          color: l.color || '#dfa12b',
          authorId: l.authorId || 'kp-core',
          authorName: l.authorName || 'KP',
          visibility: l.visibility === 'kp_only' ? 'kp_only' : 'all',
          createdAt: l.createdAt || '',
        }))
    : [];

  const mapBoard: MapBoardData = {
    title: rawBoard?.title || (state.campaign?.title ? `${state.campaign.title} · 交互舆图` : '交互探索地图'),
    backgroundUrl: rawBoard?.backgroundUrl || '',
    backgroundOpacity: rawBoard?.backgroundOpacity ?? 0.92,
    width: rawBoard?.width || fallbackWidth,
    height: rawBoard?.height || fallbackHeight,
    showGrid: rawBoard?.showGrid ?? true,
    showZones: rawBoard?.showZones ?? true,
    pins: safePins,
    strokes: safeStrokes,
    labels: safeLabels,
  };

  const tagSet = new Set<string>();
  for (const p of mapBoard.pins) {
    for (const t of p.tags || []) {
      if (t.trim()) tagSet.add(t.trim());
    }
  }
  const allMapTags = [...tagSet];

  const activeWidget =
    widgets.find((w) => w.id === state.campaign?.activeWidgetId) ?? widgets[0];
  const pcPuppets = puppets.filter((p) => p.roleType === 'pc');

  const visibleQuests = quests.filter((q) => {
    if (state.userRole === 'human_kp') return true;
    if (q.visibleTo === 'all') return true;
    if (q.visibleTo === 'pl-human' && state.userRole === 'human_pl') return true;
    return false;
  });

  return {
    hasWorldBox: Boolean(state.campaign?.worldBox),
    selectedZone,
    mapBoard,
    allMapTags,
    activeWidget,
    pcPuppets,
    visibleQuests,
  };
}

export interface CanvasViewModel {
  setActiveTab: (tab: CanvasTabId) => void;
  toggleRuleFlag: (ruleId: string) => Promise<void>;
  questionRule: (rule: RuleClause) => Promise<void>;
  toggleQuestObjective: (questId: string, objectiveId: string) => Promise<void>;
  selectZone: (zoneId: string) => void;
  moveOrInspectZone: (zone: MapZone) => Promise<void>;
  updateMapBoard: (
    patch: Partial<
      Pick<
        MapBoardData,
        'title' | 'backgroundUrl' | 'backgroundOpacity' | 'width' | 'height' | 'showGrid' | 'showZones'
      >
    >
  ) => Promise<void>;
  uploadMapBackground: (file: File) => Promise<void>;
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
  }) => Promise<MapPin>;
  updateMapPin: (
    pinId: string,
    patch: Partial<
      Pick<MapPin, 'x' | 'y' | 'label' | 'note' | 'tags' | 'color' | 'icon' | 'visibility' | 'linkedZoneId'>
    >
  ) => Promise<void>;
  deleteMapPin: (pinId: string) => Promise<void>;
  discussMapPin: (pin: MapPin) => Promise<void>;
  createMapLabel: (payload: {
    x: number;
    y: number;
    text: string;
    color?: string;
    fontSize?: number;
    badge?: boolean;
    visibility?: 'all' | 'kp_only';
  }) => Promise<MapTextLabel>;
  updateMapLabel: (
    labelId: string,
    patch: Partial<Pick<MapTextLabel, 'x' | 'y' | 'text' | 'color' | 'fontSize' | 'badge' | 'visibility'>>
  ) => Promise<void>;
  deleteMapLabel: (labelId: string) => Promise<void>;
  createMapStroke: (payload: {
    points: Array<{ x: number; y: number }>;
    color?: string;
    width?: number;
    dashed?: boolean;
    label?: string;
    visibility?: 'all' | 'kp_only';
  }) => Promise<void>;
  deleteMapStroke: (strokeIdOrSpecial: string) => Promise<void>;
  createMapZone: (payload: Partial<MapZone>) => Promise<MapZone>;
  updateMapZone: (zoneId: string, patch: Partial<MapZone>) => Promise<void>;
  deleteMapZone: (zoneId: string) => Promise<void>;
  selectWidget: (widgetId: string) => Promise<void>;
  cycleWidget: () => Promise<void>;
  loadWidgetTemplates: () => Promise<WidgetTemplateMeta[]>;
  saveWidgetTemplate: (payload: {
    widgetId?: string;
    id?: string;
    title?: string;
    description?: string;
    html?: string;
  }) => Promise<WidgetTemplateMeta>;
  deleteWidgetTemplate: (templateId: string) => Promise<void>;
  healWidget: (
    widgetId: string,
    payload: { error: string; stack?: string; line?: number }
  ) => Promise<boolean>;
  installWidgetTemplate: (
    templateId: string,
    options?: { widgetId?: string; title?: string; duplicate?: boolean }
  ) => Promise<SandboxWidgetSpec | undefined>;
  createWidget: (payload: {
    id?: string;
    title: string;
    description?: string;
    html?: string;
  }) => Promise<SandboxWidgetSpec>;
  updateWidget: (
    widgetId: string,
    patch: { title?: string; description?: string; html?: string }
  ) => Promise<void>;
  deleteWidget: (widgetId: string) => Promise<void>;
  dispatchToWidget: (payload: {
    targetWidgetId?: string;
    eventType: string;
    sourcePane: 'table' | 'stage' | 'agent' | 'host';
    sourceLabel?: string;
    payload?: Record<string, unknown>;
  }) => Promise<void>;
  requestKpWidget: (requirement: string) => Promise<void>;
  handleWidgetEvent: (payload: WidgetEventPayload) => Promise<boolean>;
}

export function createCanvasViewModel(
  store: ObservableStore<AppModelState>,
  repo: CampaignRepository,
  tableVM: Pick<TableViewModel, 'sendMessage'>
): CanvasViewModel {
  const setActiveTab = (tab: CanvasTabId): void => {
    if (tab === WORLD_BOX_TAB_ID && !store.getState().campaign?.worldBox) {
      return;
    }
    store.setState({ canvasTab: tab });
  };

  const toggleRuleFlag = async (ruleId: string): Promise<void> => {
    const res = await repo.toggleRuleFlag(ruleId);
    store.setState({ campaign: res.campaign });
  };

  const questionRule = async (rule: RuleClause): Promise<void> => {
    store.setState({ activeChannelId: 'main', mobileTab: 'table' });
    await tableVM.sendMessage(
      `【来自桌面手账】KP，我把「${rule.clauseNo}」标红了：“${rule.text}”，这和眼前状况存在冲突，请裁决。`,
      'main'
    );
  };

  const toggleQuestObjective = async (
    questId: string,
    objectiveId: string
  ): Promise<void> => {
    const res = await repo.toggleQuestObjective(questId, objectiveId);
    store.setState({ campaign: res.campaign });
  };

  const selectZone = (zoneId: string): void => {
    store.setState({ selectedZoneId: zoneId });
  };

  const moveOrInspectZone = async (zone: MapZone): Promise<void> => {
    const res = await repo.moveZone(zone.id);
    store.setState({ campaign: res.campaign });
    await tableVM.sendMessage(
      `【来自探索地图】我提议小队移步侦查「${zone.name.replace('（当前位置）', '')}」。`,
      'main'
    );
  };

  const updateMapBoard: CanvasViewModel['updateMapBoard'] = async (patch) => {
    const res = await repo.updateMapBoard(patch);
    store.setState({ campaign: res.campaign });
  };

  const uploadMapBackground: CanvasViewModel['uploadMapBackground'] = async (file) => {
    const res = await repo.uploadMapBackground(file);
    store.setState({ campaign: res.campaign });
  };

  const createMapPin: CanvasViewModel['createMapPin'] = async (payload) => {
    const res = await repo.createMapPin(payload);
    store.setState({ campaign: res.campaign });
    return res.pin;
  };

  const updateMapPin: CanvasViewModel['updateMapPin'] = async (pinId, patch) => {
    const res = await repo.updateMapPin(pinId, patch);
    store.setState({ campaign: res.campaign });
  };

  const deleteMapPin: CanvasViewModel['deleteMapPin'] = async (pinId) => {
    const res = await repo.deleteMapPin(pinId);
    store.setState({ campaign: res.campaign });
  };

  const discussMapPin: CanvasViewModel['discussMapPin'] = async (pin) => {
    const tagsPart = pin.tags.length > 0 ? ` [${pin.tags.map((t) => `#${t}`).join(' ')}]` : '';
    const notePart = pin.note ? `：${pin.note}` : '';
    store.setState({ activeChannelId: 'main', mobileTab: 'table' });
    await tableVM.sendMessage(
      `【地图图钉标注】「${pin.label}」(${pin.x}, ${pin.y})${tagsPart}${notePart} —— 大家怎么看这个点？`,
      'main'
    );
  };

  const createMapLabel: CanvasViewModel['createMapLabel'] = async (payload) => {
    const res = await repo.createMapLabel(payload);
    store.setState({ campaign: res.campaign });
    return res.label;
  };

  const updateMapLabel: CanvasViewModel['updateMapLabel'] = async (labelId, patch) => {
    const res = await repo.updateMapLabel(labelId, patch);
    store.setState({ campaign: res.campaign });
  };

  const deleteMapLabel: CanvasViewModel['deleteMapLabel'] = async (labelId) => {
    const res = await repo.deleteMapLabel(labelId);
    store.setState({ campaign: res.campaign });
  };

  const createMapStroke: CanvasViewModel['createMapStroke'] = async (payload) => {
    const res = await repo.createMapStroke(payload);
    store.setState({ campaign: res.campaign });
  };

  const deleteMapStroke: CanvasViewModel['deleteMapStroke'] = async (strokeIdOrSpecial) => {
    const res = await repo.deleteMapStroke(strokeIdOrSpecial);
    store.setState({ campaign: res.campaign });
  };

  const createMapZone: CanvasViewModel['createMapZone'] = async (payload) => {
    const res = await repo.createMapZone(payload);
    store.setState({ campaign: res.campaign, selectedZoneId: res.zone.id });
    return res.zone;
  };

  const updateMapZone: CanvasViewModel['updateMapZone'] = async (zoneId, patch) => {
    const res = await repo.updateMapZone(zoneId, patch);
    store.setState({ campaign: res.campaign });
  };

  const deleteMapZone: CanvasViewModel['deleteMapZone'] = async (zoneId) => {
    const res = await repo.deleteMapZone(zoneId);
    store.setState({ campaign: res.campaign });
  };

  const selectWidget = async (widgetId: string): Promise<void> => {
    store.setState((prev) =>
      prev.campaign
        ? {
            ...prev,
            canvasTab: widgetId,
            campaign: { ...prev.campaign, activeWidgetId: widgetId },
          }
        : { ...prev, canvasTab: widgetId }
    );
    try {
      const res = await repo.selectWidget(widgetId);
      store.setState({
        campaign: res.campaign,
        canvasTab: res.campaign.activeWidgetId || widgetId,
      });
    } catch {
      // Keep optimistic selection if offline; next sync will reconcile
    }
  };

  const cycleWidget = async (): Promise<void> => {
    const res = await repo.cycleWidget();
    store.setState({
      campaign: res.campaign,
      canvasTab: res.campaign.activeWidgetId || '',
    });
  };

  const loadWidgetTemplates = async (): Promise<WidgetTemplateMeta[]> => {
    const res = await repo.getWidgetTemplates();
    const list = res.templates || [];
    store.setState({ widgetTemplates: list });
    return list;
  };

  const saveWidgetTemplate: CanvasViewModel['saveWidgetTemplate'] = async (payload) => {
    const res = await repo.saveWidgetTemplate(payload);
    store.setState({ widgetTemplates: res.templates || [] });
    return res.template;
  };

  const deleteWidgetTemplate: CanvasViewModel['deleteWidgetTemplate'] = async (templateId) => {
    const res = await repo.deleteWidgetTemplate(templateId);
    store.setState({ widgetTemplates: res.templates || [] });
  };

  const healWidget: CanvasViewModel['healWidget'] = async (widgetId, payload) => {
    const res = await repo.healWidget(widgetId, payload);
    return Boolean(res.queued);
  };

  const installWidgetTemplate: CanvasViewModel['installWidgetTemplate'] = async (
    templateId,
    options
  ) => {
    const res = await repo.installWidgetTemplate({
      templateId,
      ...options,
    });
    store.setState({
      campaign: res.campaign,
      canvasTab: res.widget?.id || res.campaign.activeWidgetId || '',
      mobileTab: 'canvas',
    });
    return res.widget;
  };

  const createWidget: CanvasViewModel['createWidget'] = async (payload) => {
    const res = await repo.createWidget(payload);
    store.setState({
      campaign: res.campaign,
      canvasTab: res.widget.id,
      mobileTab: 'canvas',
    });
    return res.widget;
  };

  const updateWidget: CanvasViewModel['updateWidget'] = async (widgetId, patch) => {
    const res = await repo.updateWidget(widgetId, patch);
    store.setState({ campaign: res.campaign });
  };

  const deleteWidget: CanvasViewModel['deleteWidget'] = async (widgetId) => {
    const res = await repo.deleteWidget(widgetId);
    store.setState({
      campaign: res.campaign,
      canvasTab: res.campaign.activeWidgetId || res.campaign.widgets[0]?.id || '',
    });
  };

  const dispatchToWidget: CanvasViewModel['dispatchToWidget'] = async (payload) => {
    const res = await repo.dispatchWidgetEvent(payload);
    store.setState({
      campaign: res.campaign,
      lastWidgetDispatchEvent: res.event,
    });
  };

  const requestKpWidget = async (requirement: string): Promise<void> => {
    const trimmed = requirement.trim();
    if (!trimmed) return;
    await tableVM.sendMessage(
      `@KP 请结合当前剧情，直接用 write 工具在 widgets/<自定义英文id>.html 写入一个独立可交互 HTML/JS 自定义画布组件（写完即直接注册为右侧画布的新标签页并热挂载）：${trimmed}（请在 HTML 中加上 <title>，支持 window.parent.postMessage({ source: "tttrpge-widget", widgetId: "<同文件名id>", action, target: "table"|"stage"|"both"|"host", payload }, "*") 向左侧聊天区或人偶舞台发消息，也可监听 window.addEventListener("message") 接收 source==="tttrpge-host" 的 state_sync / table_message / stage_entry / widget_event 实时推送）。`,
      'main'
    );
  };

  const handleWidgetEvent = async ({
    widgetId,
    action,
    target,
    payload,
    requestId,
  }: WidgetEventPayload): Promise<boolean> => {
    if (action === 'inspect_puppet' && typeof payload.puppetId === 'string') {
      store.setState({ inspectedPuppetId: payload.puppetId });
      return true;
    }
    const res = await repo.postWidgetEvent(widgetId, action, payload, target, requestId);
    store.setState({ campaign: res.campaign });
    return res.ok !== false;
  };

  return {
    setActiveTab,
    toggleRuleFlag,
    questionRule,
    toggleQuestObjective,
    selectZone,
    moveOrInspectZone,
    updateMapBoard,
    uploadMapBackground,
    createMapPin,
    updateMapPin,
    deleteMapPin,
    discussMapPin,
    createMapLabel,
    updateMapLabel,
    deleteMapLabel,
    createMapStroke,
    deleteMapStroke,
    createMapZone,
    updateMapZone,
    deleteMapZone,
    selectWidget,
    cycleWidget,
    loadWidgetTemplates,
    saveWidgetTemplate,
    deleteWidgetTemplate,
    healWidget,
    installWidgetTemplate,
    createWidget,
    updateWidget,
    deleteWidget,
    dispatchToWidget,
    requestKpWidget,
    handleWidgetEvent,
  };
}
