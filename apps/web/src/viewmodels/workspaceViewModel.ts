import type { ObservableStore } from '../mvvm/observableStore';
import {
  applyAgentLiveTraceEvent,
  applyLiveTextStreamEvent,
  applyServerPayload,
  type AppModelState,
} from '../models/appStore';
import type { CampaignRepository } from '../models/campaignRepository';
import type { MobileTabId, StageEntry, UserRole } from '../types/trpg';

export interface WorkspaceViewModel {
  init: () => () => void;
  dispose: () => void;
  resetCampaign: () => Promise<void>;
  setUserRole: (role: UserRole) => void;
  setMobileTab: (tab: MobileTabId) => void;
  dismissNotice: () => void;
  followNotice: () => void;
  jumpToStage: (entryId: string) => void;
  openSettings: () => void;
  closeSettings: () => void;
  openAssets: () => void;
  closeAssets: () => void;
  openExport: () => void;
  closeExport: () => void;
  openRoster: () => void;
  closeRoster: () => void;
  openQuickStart: () => void;
  closeQuickStart: () => void;
  closeModals: () => void;
  inspectPuppet: (puppetId: string | null) => void;
  inspectAgent: (agentId: string | null) => void;
  inspectPrompt: (entry: StageEntry | null) => void;
  popDirector: (frameId?: string) => Promise<void>;
  clearDirectors: () => Promise<void>;
  updateSceneBackdrop: (patch: {
    clear?: boolean;
    assetId?: string;
    imageUrl?: string;
    label?: string;
    imageOpacity?: number;
    blurPx?: number;
    foregroundOpacity?: number;
  }) => Promise<void>;
  uploadBackdropAsset: (file: File, name?: string) => Promise<void>;
}

export function createWorkspaceViewModel(
  store: ObservableStore<AppModelState>,
  repo: CampaignRepository
): WorkspaceViewModel {
  let unsubscribeRealtime: (() => void) | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let initGeneration = 0;
  let roleRequestGeneration = 0;

  const clearJumpTimers = () => {
    if (scrollTimer !== null) {
      clearTimeout(scrollTimer);
      scrollTimer = null;
    }
    if (highlightTimer !== null) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
  };

  const dispose = (): void => {
    initGeneration += 1;
    if (unsubscribeRealtime) {
      unsubscribeRealtime();
      unsubscribeRealtime = null;
    }
    clearJumpTimers();
  };

  const init = (): (() => void) => {
    dispose();
    const myGen = ++initGeneration;
    let active = true;
    const initialRole = store.getState().userRole;
    repo.setViewerRole?.(initialRole);

    repo
      .getCampaign(initialRole)
      .then((res) => {
        if (!active || initGeneration !== myGen) return;
        applyServerPayload(store, res);
      })
      .catch((err) => {
        if (!active || initGeneration !== myGen) return;
        store.setState({ loadError: String(err) });
      });

    if (typeof repo.getWidgetTemplates === 'function') {
      void repo
        .getWidgetTemplates()
        .then((res) => {
          if (!active || initGeneration !== myGen) return;
          store.setState({ widgetTemplates: res.templates || [] });
        })
        .catch(() => {
          // ignore if offline or mocked
        });
    }

    const unsub = repo.connectRealtime(
      (event) => {
        if (!active || initGeneration !== myGen) return;
        applyServerPayload(store, event);
        if (event.notice) {
          store.setState({ mobileBridgeNotice: event.notice });
        }
      },
      (tracePayload) => {
        if (!active || initGeneration !== myGen) return;
        applyAgentLiveTraceEvent(store, tracePayload);
      },
      (widgetEvent) => {
        if (!active || initGeneration !== myGen) return;
        store.setState({ lastWidgetDispatchEvent: widgetEvent });
      },
      (status) => {
        if (!active || initGeneration !== myGen) return;
        store.setState({ realtimeStatus: status });
      },
      (streamEvent, projectId) => {
        if (!active || initGeneration !== myGen) return;
        applyLiveTextStreamEvent(store, streamEvent, projectId);
      }
    );
    unsubscribeRealtime = unsub;

    return () => {
      active = false;
      if (unsubscribeRealtime === unsub) {
        unsubscribeRealtime();
        unsubscribeRealtime = null;
      } else {
        unsub();
      }
      clearJumpTimers();
    };
  };

  const resetCampaign = async (): Promise<void> => {
    const res = await repo.resetCampaign();
    applyServerPayload(store, res, { resetRoundBaseline: true });
    store.setState({ settingsOpen: false });
  };

  const setUserRole = (role: UserRole): void => {
    store.setState({ userRole: role });
    repo.setViewerRole?.(role);
    const reqGen = ++roleRequestGeneration;
    void repo
      .getCampaign(role)
      .then((res) => {
        if (reqGen !== roleRequestGeneration) return;
        if (store.getState().userRole !== role) return;
        applyServerPayload(store, res, { resetRoundBaseline: true });
      })
      .catch(() => {
        // realtime sync will reconcile once online
      });
  };

  const setMobileTab = (tab: MobileTabId): void => {
    store.setState({ mobileTab: tab });
  };

  const dismissNotice = (): void => {
    store.setState({ mobileBridgeNotice: null });
  };

  const followNotice = (): void => {
    const notice = store.getState().mobileBridgeNotice;
    if (!notice) return;
    store.setState({
      mobileTab: notice.targetTab,
      mobileBridgeNotice: null,
    });
  };

  const jumpToStage = (entryId: string): void => {
    clearJumpTimers();
    store.setState({
      mobileTab: 'stage',
      highlightedStageId: entryId,
    });

    if (typeof document !== 'undefined') {
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        document
          .getElementById(`stage-entry-${entryId}`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }

    highlightTimer = setTimeout(() => {
      highlightTimer = null;
      if (store.getState().highlightedStageId === entryId) {
        store.setState({ highlightedStageId: null });
      }
    }, 2200);
  };

  const openSettings = (): void => store.setState({ settingsOpen: true });
  const closeSettings = (): void => store.setState({ settingsOpen: false });
  const openAssets = (): void => store.setState({ assetsOpen: true });
  const closeAssets = (): void => store.setState({ assetsOpen: false });
  const openExport = (): void => store.setState({ exportOpen: true });
  const closeExport = (): void => store.setState({ exportOpen: false });
  const openRoster = (): void => store.setState({ rosterOpen: true });
  const closeRoster = (): void => store.setState({ rosterOpen: false });
  const openQuickStart = (): void => store.setState({ quickStartOpen: true });
  const closeQuickStart = (): void => store.setState({ quickStartOpen: false });

  const closeModals = (): void => {
    store.setState({
      settingsOpen: false,
      assetsOpen: false,
      exportOpen: false,
      rosterOpen: false,
      quickStartOpen: false,
      inspectedPromptEntry: null,
      inspectedPuppetId: null,
      inspectedAgentId: null,
    });
  };

  const inspectPuppet = (puppetId: string | null): void => {
    store.setState({ inspectedPuppetId: puppetId });
  };

  const inspectAgent = (agentId: string | null): void => {
    store.setState({ inspectedAgentId: agentId });
  };

  const inspectPrompt = (entry: StageEntry | null): void => {
    store.setState({ inspectedPromptEntry: entry });
  };

  const popDirector = async (frameId?: string): Promise<void> => {
    const res = await repo.popDirector(frameId, 'user_ui_pop');
    store.setState({ campaign: res.campaign });
  };

  const clearDirectors = async (): Promise<void> => {
    const res = await repo.clearDirectors();
    store.setState({ campaign: res.campaign });
  };

  const updateSceneBackdrop: WorkspaceViewModel['updateSceneBackdrop'] = async (patch) => {
    const res = await repo.updateSceneBackdrop(patch);
    store.setState({ campaign: res.campaign });
  };

  const uploadBackdropAsset: WorkspaceViewModel['uploadBackdropAsset'] = async (file, name) => {
    const beforeIds = new Set((store.getState().campaign?.assets || []).map((a) => a.id));
    const stem = (name || file.name.replace(/\.[^.]+$/, '') || '场景背景').trim();
    const uploaded = await repo.uploadAsset({
      file,
      name: stem,
      category: 'scene_bg',
      tags: '工作台背景',
      description: '从外观面板上传的场景背景图片',
    });
    const added =
      uploaded.campaign.assets.find((a) => !beforeIds.has(a.id)) ||
      uploaded.campaign.assets.find((a) => a.name === stem && a.category === 'scene_bg') ||
      uploaded.campaign.assets[0];
    if (!added) {
      store.setState({ campaign: uploaded.campaign });
      return;
    }
    const res = await repo.updateSceneBackdrop({
      assetId: added.id,
      label: added.name,
    });
    store.setState({ campaign: res.campaign });
  };

  return {
    init,
    dispose,
    resetCampaign,
    setUserRole,
    setMobileTab,
    dismissNotice,
    followNotice,
    jumpToStage,
    openSettings,
    closeSettings,
    openAssets,
    closeAssets,
    openExport,
    closeExport,
    openRoster,
    closeRoster,
    openQuickStart,
    closeQuickStart,
    closeModals,
    inspectPuppet,
    inspectAgent,
    inspectPrompt,
    popDirector,
    clearDirectors,
    updateSceneBackdrop,
    uploadBackdropAsset,
  };
}
