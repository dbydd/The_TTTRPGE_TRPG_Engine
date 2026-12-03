import { createAppModelStore, type AppModelState } from '../models/appStore';
import { httpCampaignRepository } from '../models/campaignRepository';
import { shallowEqual, useStoreSelector } from '../mvvm/observableStore';
import { getApiViewerRole } from '../api/client';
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

export const appearanceRepo = createLayeredAppearanceRepository(
  localAppearanceRepository,
  createHttpAppearanceRepository(undefined, getApiViewerRole)
);
export const appearanceVM: AppearanceViewModel = createAppearanceViewModel({
  repo: appearanceRepo,
  appStore,
  setMobileTab: workspaceVM.setMobileTab,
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
  createAppearanceViewModel,
  resolveEffectiveMotion,
  type AppearanceState,
  type AppearanceViewModel,
  type LayoutMode,
  type ViewportProbe,
} from './appearanceViewModel';
