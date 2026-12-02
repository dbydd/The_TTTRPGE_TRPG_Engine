import type { ObservableStore } from '../mvvm/observableStore';
import type { AppModelState } from '../models/appStore';
import type { CampaignRepository } from '../models/campaignRepository';
import type { TableViewModel } from './tableViewModel';
import type {
  CanvasTabId,
  MapZone,
  PuppetCard,
  QuestCard,
  RuleClause,
  SandboxWidgetSpec,
} from '../types/trpg';

export interface WidgetEventPayload {
  widgetId: string;
  action: string;
  payload: Record<string, unknown>;
}

export interface CanvasViewState {
  selectedZone: MapZone | undefined;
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
    selectedZone,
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
  selectWidget: (widgetId: string) => Promise<void>;
  cycleWidget: () => Promise<void>;
  requestKpWidget: (requirement: string) => Promise<void>;
  handleWidgetEvent: (payload: WidgetEventPayload) => Promise<void>;
}

export function createCanvasViewModel(
  store: ObservableStore<AppModelState>,
  repo: CampaignRepository,
  tableVM: Pick<TableViewModel, 'sendMessage'>
): CanvasViewModel {
  const setActiveTab = (tab: CanvasTabId): void => {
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

  const selectWidget = async (widgetId: string): Promise<void> => {
    store.setState((prev) =>
      prev.campaign
        ? { ...prev, campaign: { ...prev.campaign, activeWidgetId: widgetId } }
        : prev
    );
    try {
      const res = await repo.selectWidget(widgetId);
      store.setState({ campaign: res.campaign });
    } catch {
      // Keep optimistic selection if offline; next sync will reconcile
    }
  };

  const cycleWidget = async (): Promise<void> => {
    const res = await repo.cycleWidget();
    store.setState({ campaign: res.campaign, canvasTab: 'sandbox' });
  };

  const requestKpWidget = async (requirement: string): Promise<void> => {
    const trimmed = requirement.trim();
    if (!trimmed) return;
    store.setState({ canvasTab: 'sandbox' });
    await tableVM.sendMessage(
      `@KP 请结合当前剧情，直接用 write 工具在 widgets/<自定义英文id>.html 写入一个独立可交互 HTML/JS 沙箱组件（写完即由文件监听自动热挂载到右侧动态画布）：${trimmed}（请在 HTML 中加上 <title>，交互动作请用 window.parent.postMessage({ source: "tttrpge-widget", widgetId: "<同文件名id>", action, payload }, "*") 回传给宿主）。`,
      'main'
    );
  };

  const handleWidgetEvent = async ({
    widgetId,
    action,
    payload,
  }: WidgetEventPayload): Promise<void> => {
    const res = await repo.postWidgetEvent(widgetId, action, payload);
    store.setState({ campaign: res.campaign });
  };

  return {
    setActiveTab,
    toggleRuleFlag,
    questionRule,
    toggleQuestObjective,
    selectZone,
    moveOrInspectZone,
    selectWidget,
    cycleWidget,
    requestKpWidget,
    handleWidgetEvent,
  };
}
