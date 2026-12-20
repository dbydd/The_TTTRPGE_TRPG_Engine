import { createAppModelStore, type AppModelState } from '../models/appStore';
import { httpCampaignRepository } from '../models/campaignRepository';
import { shallowEqual, useStoreSelector } from '../mvvm/observableStore';
import { getApiViewerRole, subscribeApiActivity } from '../api/client';
import {
  createHttpAppearanceRepository,
  createLayeredAppearanceRepository,
  localAppearanceRepository,
} from '../models/appearanceRepository';
import {
  createAppearanceViewModel,
  type AppearanceState,
  type AppearanceViewModel,
} from './appearanceViewModel';
import {
  createAgentWorkbenchViewModel,
  type AgentWorkbenchState,
  type AgentWorkbenchViewModel,
} from './agentWorkbenchViewModel';
import { createCanvasViewModel, type CanvasViewModel } from './canvasViewModel';
import { createManagementViewModel, type ManagementViewModel } from './managementViewModel';
import {
  createModelPickerViewModel,
  type ModelPickerState,
  type ModelPickerViewModel,
} from './modelPickerViewModel';
import { createStageViewModel, type StageViewModel } from './stageViewModel';
import { createTableViewModel, type TableViewModel } from './tableViewModel';
import { createWorkspaceViewModel, type WorkspaceViewModel } from './workspaceViewModel';
import {
  createWorldBoxViewModel,
  type WorldBoxSection,
  type WorldBoxState,
  type WorldBoxViewModel,
} from './worldBoxViewModel';
import {
  createNoticeViewModel,
  describeModelSetupHint,
  type NoticeState,
  type NoticeViewModel,
} from './noticeViewModel';

export const appStore = createAppModelStore();
export const campaignRepo = httpCampaignRepository;

export const workspaceVM: WorkspaceViewModel = createWorkspaceViewModel(appStore, campaignRepo);
export const stageVM: StageViewModel = createStageViewModel(appStore, campaignRepo);
export const tableVM: TableViewModel = createTableViewModel(appStore, campaignRepo);
export const canvasVM: CanvasViewModel = createCanvasViewModel(appStore, campaignRepo, tableVM);
export const modelPickerVM: ModelPickerViewModel = createModelPickerViewModel(campaignRepo);
export const managementVM: ManagementViewModel = createManagementViewModel(
  appStore,
  campaignRepo,
  modelPickerVM
);
export const agentWorkbenchVM: AgentWorkbenchViewModel = createAgentWorkbenchViewModel(
  appStore,
  campaignRepo,
  managementVM
);
export const worldBoxVM: WorldBoxViewModel = createWorldBoxViewModel(appStore);

// ---- Notice centre: transport failures, slow AI turns, realtime drops ----
export const noticeVM: NoticeViewModel = createNoticeViewModel();
subscribeApiActivity(noticeVM.handleApiActivity);
{
  let lastRealtime = appStore.getState().realtimeStatus;
  appStore.subscribe(() => {
    const next = appStore.getState().realtimeStatus;
    if (next === lastRealtime) return;
    lastRealtime = next;
    noticeVM.setConnection(next);
  });
}
// ---- First-run hint: table AI not wired to a real model ----
{
  const hinted = new Set<string>();
  let lastHint: string | null = null;
  appStore.subscribe(() => {
    const campaign = appStore.getState().campaign;
    if (!campaign) return;
    const hint = describeModelSetupHint(campaign.modelConfig);
    if (hint === lastHint) return;
    lastHint = hint;
    if (!hint) {
      noticeVM.dismissKey('setup:model');
      return;
    }
    const key = `${campaign.id}|${hint}`;
    if (hinted.has(key)) return;
    hinted.add(key);
    noticeVM.push({
      key: 'setup:model',
      tone: 'info',
      title: '还没接上真实模型',
      detail: `${hint}可打开 30 秒快速配置向导接入 OpenRouter / 本地模型或 ACP 智能体。`,
      ttlMs: null,
      action: { label: '30秒配置', run: () => workspaceVM.openQuickStart() },
    });
  });
}
// ---- Agent-driven sceneBackdrop.foregroundOpacity live sync ----
{
  let initializedCampId: string | null = null;
  let lastAgentStamp: string | null = null;
  appStore.subscribe(() => {
    const campaign = appStore.getState().campaign;
    if (!campaign) return;
    const sb = campaign.sceneBackdrop;
    const stamp = sb?.updatedAt ? `${sb.updatedAt}|${sb.foregroundOpacity ?? ''}` : null;
    if (initializedCampId !== campaign.id) {
      initializedCampId = campaign.id;
      lastAgentStamp = stamp;
      return;
    }
    if (
      sb &&
      stamp &&
      stamp !== lastAgentStamp &&
      sb.updatedBy?.startsWith('agent:') &&
      typeof sb.foregroundOpacity === 'number'
    ) {
      lastAgentStamp = stamp;
      appearanceVM.setPreference('foregroundOpacity', sb.foregroundOpacity);
    } else if (stamp !== lastAgentStamp) {
      lastAgentStamp = stamp;
    }
  });
}

export function useNoticeSelector<TSelected>(
  selector: (state: NoticeState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  return useStoreSelector(noticeVM.store, selector, isEqual);
}

export function useNoticeViewModel(): NoticeViewModel {
  return noticeVM;
}

export function useAppSelector<TSelected>(
  selector: (state: AppModelState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  return useStoreSelector(appStore, selector, isEqual);
}

export function useModelPickerSelector<TSelected>(
  selector: (state: ModelPickerState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  return useStoreSelector(modelPickerVM.store, selector, isEqual);
}

export function useAgentWorkbenchSelector<TSelected>(
  selector: (state: AgentWorkbenchState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  return useStoreSelector(agentWorkbenchVM.store, selector, isEqual);
}

export function useWorldBoxSelector<TSelected>(
  selector: (state: WorldBoxState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  return useStoreSelector(worldBoxVM.store, selector, isEqual);
}

export const appearanceRepo = createLayeredAppearanceRepository(
  localAppearanceRepository,
  createHttpAppearanceRepository(undefined, getApiViewerRole)
);
export const appearanceVM: AppearanceViewModel = createAppearanceViewModel({
  repo: appearanceRepo,
  appStore,
  setMobileTab: workspaceVM.setMobileTab,
  setUserRole: workspaceVM.setUserRole,
});

export function useAppearanceSelector<TSelected>(
  selector: (state: AppearanceState) => TSelected,
  isEqual: (a: TSelected, b: TSelected) => boolean = shallowEqual
): TSelected {
  return useStoreSelector(appearanceVM.store, selector, isEqual);
}

export function useAppearanceViewModel(): AppearanceViewModel {
  return appearanceVM;
}

export function useWorkspaceViewModel(): WorkspaceViewModel {
  return workspaceVM;
}

export function useStageViewModel(): StageViewModel {
  return stageVM;
}

export function useTableViewModel(): TableViewModel {
  return tableVM;
}

export function useCanvasViewModel(): CanvasViewModel {
  return canvasVM;
}

export function useManagementViewModel(): ManagementViewModel {
  return managementVM;
}

export function useModelPickerViewModel(): ModelPickerViewModel {
  return modelPickerVM;
}

export function useAgentWorkbenchViewModel(): AgentWorkbenchViewModel {
  return agentWorkbenchVM;
}

export function useWorldBoxViewModel(): WorldBoxViewModel {
  return worldBoxVM;
}

export {
  createWorkspaceViewModel,
  type WorkspaceViewModel,
} from './workspaceViewModel';
export {
  createStageViewModel,
  deriveStageViewState,
  type StagePrimaryActionKind,
  type StageViewModel,
  type StageViewState,
} from './stageViewModel';
export {
  applyMentionChoice,
  computeMentionPopoverState,
  createTableViewModel,
  deriveTableViewState,
  dismissMentionPopover,
  type MentionApplyResult,
  type MentionPopoverState,
  type MentionSuggestion,
  type TableViewModel,
  type TableViewState,
} from './tableViewModel';
export {
  createCanvasViewModel,
  deriveCanvasViewState,
  type CanvasViewModel,
  type CanvasViewState,
  type WidgetEventPayload,
} from './canvasViewModel';
export {
  createManagementViewModel,
  type ManagementViewModel,
} from './managementViewModel';
export {
  PROTOCOL_LABELS,
  canonicalEndpointKey,
  createModelPickerViewModel,
  createProviderId,
  deriveGenericProviderName,
  deriveProjectProviders,
  filterModelCatalog,
  formatTokenCount,
  normalizeModelProtocol,
  normalizeProviderBaseUrl,
  type FilteredModelCatalog,
  type ModelApiProtocol,
  type ModelCatalogFilter,
  type ModelCategoryFilter,
  type ModelPickerState,
  type ModelPickerViewModel,
  type ModelProviderConfig,
} from './modelPickerViewModel';
export {
  createAgentWorkbenchViewModel,
  filterAgentTimeline,
  type AgentTimelineFilter,
  type AgentWorkbenchState,
  type AgentWorkbenchViewModel,
} from './agentWorkbenchViewModel';
export {
  MOBILE_TAB_ORDER,
  PORTRAIT_LAYOUT_QUERY,
  adaptCopyForLayout,
  createAppearanceViewModel,
  resolveEffectiveMotion,
  type AppearanceState,
  type AppearanceViewModel,
  type LayoutMode,
  type ViewportProbe,
} from './appearanceViewModel';
export {
  createNoticeViewModel,
  describeApiRequest,
  describeModelSetupHint,
  humanizeApiError,
  type ConnectionState,
  type Notice,
  type NoticeState,
  type NoticeTone,
  type NoticeViewModel,
} from './noticeViewModel';
export { IDLE_AI_ACTIVITY, deriveAiActivity, type AiActivitySummary } from './aiActivity';
export { WORLD_BOX_TAB_ID } from '../types/trpg';
export {
  createWorldBoxViewModel,
  type WorldBoxApiAdapter,
  type WorldBoxSection,
  type WorldBoxState,
  type WorldBoxViewModel,
} from './worldBoxViewModel';
