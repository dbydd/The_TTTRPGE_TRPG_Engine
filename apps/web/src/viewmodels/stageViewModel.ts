import type { ObservableStore } from '../mvvm/observableStore';
import { applyServerPayload, getMyBoundPuppetId, type AppModelState } from '../models/appStore';
import type { CampaignRepository } from '../models/campaignRepository';
import type { PiAgentProfile, PuppetCard, PuppetControlMode } from '../types/trpg';

export type StagePrimaryActionKind = 'wake' | 'micro_direct' | 'manual' | 'kp_narrate';

export type StageViewStateInput = Pick<
  AppModelState,
  'campaign' | 'userRole' | 'controlMode' | 'isBusy'
>;

export interface StageViewState {
  myBoundPuppetId: string;
  myPuppet: PuppetCard | undefined;
  myPuppetName: string;
  activeOutfitName: string;
  canAutonomousWake: boolean;
  canSubmit: boolean;
  showWakeIcon: boolean;
  primaryActionKind: StagePrimaryActionKind;
  primaryActionLabel: string;
  primaryActionTitle: string | undefined;
  composerPlaceholder: string;
  actingAgents: PiAgentProfile[];
  sceneBannerUrl: string | undefined;
}

export function deriveStageViewState(
  state: StageViewStateInput,
  draft: string,
  kpTargetId = 'narrator'
): StageViewState {
  const puppets = state.campaign?.puppets ?? [];
  const agents = state.campaign?.agents ?? [];
  const myBoundPuppetId = getMyBoundPuppetId(state.campaign);
  const myPuppet = puppets.find((p) => p.id === myBoundPuppetId) || puppets[0];
  const myPuppetName = myPuppet?.name || '主角';
  const activeOutfitName =
    myPuppet?.outfits.find((o) => o.id === myPuppet.activeOutfitId)?.name || '默认造型';

  const hasDraft = draft.trim().length > 0;
  const canAutonomousWake =
    (state.userRole === 'human_pl' && state.controlMode !== 'manual') ||
    (state.userRole === 'human_kp' && kpTargetId !== 'narrator');
  const canSubmit = !state.isBusy && (hasDraft || canAutonomousWake);
  const showWakeIcon = !hasDraft && canAutonomousWake;

  const primaryActionKind: StagePrimaryActionKind =
    state.userRole === 'human_kp'
      ? kpTargetId === 'narrator'
        ? 'kp_narrate'
        : hasDraft
          ? 'micro_direct'
          : 'wake'
      : state.controlMode === 'manual'
        ? 'manual'
        : hasDraft
          ? 'micro_direct'
          : 'wake';

  const primaryActionLabel = state.isBusy
    ? '演出中'
    : state.userRole === 'human_kp'
      ? kpTargetId === 'narrator'
        ? '公告并顺演'
        : hasDraft
          ? '微操唤醒'
          : '唤醒演出'
      : state.controlMode === 'manual'
        ? '演出'
        : hasDraft
          ? '微操导演'
          : `唤醒${myPuppetName}`;

  const kpTargetName = puppets.find((p) => p.id === kpTargetId)?.name || '人偶';
  const primaryActionTitle = showWakeIcon
    ? `无需手写私有导演意图，直接唤醒「${state.userRole === 'human_kp' ? kpTargetName : myPuppetName}」承接最新舞台自主演绎`
    : undefined;

  const composerPlaceholder =
    state.userRole === 'human_kp'
      ? kpTargetId === 'narrator'
        ? '以 KP 旁白公告推进场景，发送后 System One 将自动按顺序唤醒在场人偶依次接戏（Shift+Enter 换行）...'
        : '可选：给该人偶下达微操指令，留空直接点右侧即可立刻唤醒自主接戏...'
      : state.controlMode === 'director'
        ? `可选微操：给「${myPuppetName}」下达私有导演意图（KP 公告后会自动顺演；留空直接点右侧即可唤醒 TA 自主接戏）...`
        : state.controlMode === 'manual'
          ? `亲演模式（自动顺演会跳过「${myPuppetName}」等你亲写）：亲自输入戏内动作与台词...`
          : `托演已开启：主桌戏内发言会同步驱动「${myPuppetName}」，留空点右侧也可直接唤醒 TA 自主接戏...`;

  const actingAgents = agents.filter((a) => a.activityState === 'acting');
  const sceneBannerUrl = state.campaign?.assets.find((a) => a.category === 'scene_bg')?.url;

  return {
    myBoundPuppetId,
    myPuppet,
    myPuppetName,
    activeOutfitName,
    canAutonomousWake,
    canSubmit,
    showWakeIcon,
    primaryActionKind,
    primaryActionLabel,
    primaryActionTitle,
    composerPlaceholder,
    actingAgents,
    sceneBannerUrl,
  };
}

export interface StageViewModel {
  changeControlMode: (mode: PuppetControlMode) => Promise<void>;
  submitOrWake: (draft: string, kpTargetId?: string) => Promise<boolean>;
  runSequentialStage: (targetPuppetId?: string) => Promise<void>;
  stopStageCascade: () => Promise<void>;
  swipeEntry: (entryId: string, delta: number) => Promise<void>;
  regenerateEntry: (entryId: string) => Promise<void>;
}

export function createStageViewModel(
  store: ObservableStore<AppModelState>,
  repo: CampaignRepository
): StageViewModel {
  const changeControlMode = async (mode: PuppetControlMode): Promise<void> => {
    store.setState({ controlMode: mode });
    try {
      const res = await repo.updateProjectSettings({ humanControlMode: mode });
      store.setState((prev) => ({
        ...prev,
        campaign: res.campaign,
        controlMode: res.campaign.humanControlMode ?? prev.controlMode,
      }));
    } catch {
      // optimistic UI already updated
    }
  };

  const submitOrWake = async (draft: string, kpTargetId = 'narrator'): Promise<boolean> => {
    const state = store.getState();
    const view = deriveStageViewState(state, draft, kpTargetId);
    if (!view.canSubmit) return false;

    const trimmed = draft.trim();
    const targetPuppetId = state.userRole === 'human_kp' ? kpTargetId : view.myPuppet?.id;
    const mode: 'director' | 'manual' | 'auto' | 'kp_narrate' =
      state.userRole === 'human_kp' && (!targetPuppetId || targetPuppetId === 'narrator')
        ? 'kp_narrate'
        : state.userRole === 'human_pl'
          ? state.controlMode
          : 'director';

    store.setState({ isBusy: true });
    try {
      const res = await repo.stageDirect({
        text: trimmed,
        targetPuppetId,
        mode,
      });
      store.setState({ campaign: res.campaign });
      return true;
    } catch {
      try {
        const latest = await repo.getCampaign();
        applyServerPayload(store, latest);
      } catch {
        // ignore
      }
      return false;
    } finally {
      store.setState({ isBusy: false });
    }
  };

  const runSequentialStage = async (targetPuppetId?: string): Promise<void> => {
    store.setState({ isBusy: true });
    try {
      const res = await repo.runFreeBanter(targetPuppetId ? { targetPuppetId } : undefined);
      store.setState({ campaign: res.campaign });
    } catch {
      try {
        const latest = await repo.getCampaign();
        applyServerPayload(store, latest);
      } catch {
        // ignore
      }
    } finally {
      store.setState({ isBusy: false });
    }
  };

  const stopStageCascade = async (): Promise<void> => {
    try {
      await repo.stopStageCascade();
    } catch {
      // ignore
    }
  };

  const swipeEntry = async (entryId: string, delta: number): Promise<void> => {
    const res = await repo.stageSwipe(entryId, delta);
    store.setState({ campaign: res.campaign });
  };

  const regenerateEntry = async (entryId: string): Promise<void> => {
    store.setState({ isBusy: true });
    try {
      const res = await repo.stageRegenerate(entryId);
      store.setState({ campaign: res.campaign });
    } finally {
      store.setState({ isBusy: false });
    }
  };

  return {
    changeControlMode,
    submitOrWake,
    runSequentialStage,
    stopStageCascade,
    swipeEntry,
    regenerateEntry,
  };
}
