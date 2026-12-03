import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  LayoutGrid,
  Loader2,
  RotateCw,
  Send,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  deriveStageViewState,
  useAppSelector,
  useCanvasViewModel,
  useStageViewModel,
  useWorkspaceViewModel,
  adaptCopyForLayout,
  useAppearanceSelector,
} from '../viewmodels';
import { RichMarkdown } from './RichMarkdown';

export const StagePane: React.FC = () => {
  const stageVM = useStageViewModel();
  const layoutMode = useAppearanceSelector((s) => s.layoutMode);
  const canvasVM = useCanvasViewModel();
  const workspaceVM = useWorkspaceViewModel();
  const state = useAppSelector((s) => ({
    campaign: s.campaign,
    userRole: s.userRole,
    controlMode: s.controlMode,
    isBusy: s.isBusy,
    stagePlayMode: s.stagePlayMode,
    stageAutoPlaying: s.stageAutoPlaying,
    stageAutoBeatCount: s.stageAutoBeatCount,
    highlightedStageId: s.highlightedStageId,
    roundNewStageEntryIds: s.roundNewStageEntryIds,
  }));

  const [draft, setDraft] = useState('');
  const [kpTargetId, setKpTargetId] = useState<string>('narrator');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const streamContentRef = useRef<HTMLDivElement | null>(null);
  const streamEndRef = useRef<HTMLDivElement | null>(null);
  const campaignId = state.campaign?.id ?? '';
  const entries = state.campaign?.stageEntries ?? [];
  const prevLenRef = useRef<number>(entries.length);
  const highlightedStageRef = useRef<string | null>(state.highlightedStageId);
  highlightedStageRef.current = state.highlightedStageId;

  // Effect 1 (StrictMode-safe): snap immediately to bottom on mount & campaign switch,
  // and keep glued through async image/KaTeX/Mermaid layout settles unless user scrolls.
  useLayoutEffect(() => {
    if (!campaignId) return;
    prevLenRef.current = entries.length;
    if (highlightedStageRef.current) return;

    let userInteracted = false;
    const snapBottom = () => {
      if (userInteracted || highlightedStageRef.current) return;
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    };

    const el = scrollRef.current;
    const stopFollowing = () => {
      userInteracted = true;
    };
    el?.addEventListener('wheel', stopFollowing, { passive: true });
    el?.addEventListener('touchstart', stopFollowing, { passive: true });
    el?.addEventListener('pointerdown', stopFollowing, { passive: true });

    snapBottom();
    const raf = window.requestAnimationFrame(snapBottom);
    const t1 = window.setTimeout(snapBottom, 120);
    const t2 = window.setTimeout(snapBottom, 450);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && streamContentRef.current) {
      ro = new ResizeObserver(snapBottom);
      ro.observe(streamContentRef.current);
    }
    const stopRoTimer = window.setTimeout(() => {
      ro?.disconnect();
    }, 1500);

    return () => {
      el?.removeEventListener('wheel', stopFollowing);
      el?.removeEventListener('touchstart', stopFollowing);
      el?.removeEventListener('pointerdown', stopFollowing);
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(stopRoTimer);
      ro?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignId]);

  // Effect 2: smooth scroll when new stage entries arrive live
  useEffect(() => {
    if (entries.length > prevLenRef.current) {
      const el = scrollRef.current;
      if (el) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      } else {
        streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }
    }
    prevLenRef.current = entries.length;
  }, [entries.length]);

  if (!state.campaign) return null;

  const {
    campaign,
    userRole,
    controlMode,
    isBusy,
    stagePlayMode,
    stageAutoPlaying,
    stageAutoBeatCount,
    highlightedStageId,
  } = state;
  const puppets = campaign.puppets;
  const view = deriveStageViewState(state, draft, kpTargetId);

  const stagePlayLabel =
    stagePlayMode === 'single'
      ? '演 1 拍'
      : stagePlayMode === 'multi_8'
        ? '连演 8 拍'
        : stagePlayMode === 'continuous'
          ? '持续顺演'
          : '连演 4 拍';

  const handleSend = () => {
    if (!view.canSubmit) return;
    const textToSend = draft;
    setDraft('');
    void stageVM.submitOrWake(textToSend, kpTargetId).then((ok) => {
      // 失败时把草稿还给玩家（错误提示由通知中心给出），除非期间已经输入了新内容。
      if (!ok && textToSend.trim()) setDraft((cur) => (cur.trim() ? cur : textToSend));
    });
  };

  // IME-safe Enter handler: never submits while Chinese/Japanese IME composition is active!
  const handleKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement> = (e) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const roundNewStageIds = state.roundNewStageEntryIds;
  const roundNewStageSet = new Set(roundNewStageIds);

  const jumpToFirstNewStageEntry = () => {
    const firstId = roundNewStageIds[0];
    if (!firstId) return;
    const el = document.getElementById(`stage-entry-${firstId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <section className="pane pane-stage" aria-label="人偶舞台区">
      <header className="pane-header">
        <div className="pane-title-group">
          <h2 className="pane-title">人偶舞台区</h2>
          {roundNewStageIds.length > 0 && (
            <div
              className="round-new-pill is-stage"
              role="status"
              aria-label={`当前轮新增 ${roundNewStageIds.length} 段演出`}
            >
              <button
                type="button"
                className="round-new-pill-jump"
                onClick={jumpToFirstNewStageEntry}
                title="点击定位到当前轮第一段新演出"
              >
                <span className="round-new-dot is-stage" aria-hidden="true" />
                <span>本轮 +{roundNewStageIds.length}</span>
              </button>
              <button
                type="button"
                className="round-new-pill-clear"
                onClick={() => stageVM.clearRoundHighlights()}
                title="清除本轮新演出高亮"
                aria-label="清除本轮新演出高亮"
              >
                <X size={11} />
              </button>
            </div>
          )}
        </div>
        {userRole === 'human_pl' ? (
          <div className="segmented" role="group" aria-label="人偶操控方式">
            {(
              [
                ['director', '导演'],
                ['manual', '亲演'],
                ['auto', '托演'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="segmented-item"
                aria-pressed={controlMode === id}
                onClick={() => void stageVM.changeControlMode(id)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : (
          <span className="stage-speaker-meta">
            {userRole === 'human_kp' ? 'KP 旁白与 NPC 调度中' : '观战模式'}
          </span>
        )}
      </header>

      <div className="pane-subbar">
        <div className="scene-meta-line">
          <span className="scene-location">{campaign.currentLocation}</span>
          <span className="tabular">{campaign.currentTime}</span>
          <div className="stage-play-controls" role="group" aria-label="人偶舞台顺演控制">
            {isBusy || stageAutoPlaying ? (
              <button
                type="button"
                className="btn-text bridge-link"
                onClick={() => void stageVM.stopStageCascade()}
                title="立刻中止后续人偶顺演"
              >
                <Square size={12} />
                {stageAutoPlaying && stageAutoBeatCount > 0
                  ? `停止顺演 (已演${stageAutoBeatCount}拍)`
                  : '停止顺演'}
              </button>
            ) : (
              <>
                <select
                  className="stage-mode-select"
                  aria-label="舞台顺演节奏"
                  value={stagePlayMode}
                  onChange={(e) =>
                    stageVM.setStagePlayMode(
                      e.target.value as 'single' | 'multi_4' | 'multi_8' | 'continuous'
                    )
                  }
                  title="选择人偶多轮对戏拍数或持续自由顺演（允许角色往返接戏）"
                >
                  <option value="single">1 拍</option>
                  <option value="multi_4">4 拍</option>
                  <option value="multi_8">8 拍</option>
                  <option value="continuous">持续</option>
                </select>
                <button
                  type="button"
                  className="btn-text bridge-link"
                  onClick={() => void stageVM.runSequentialStage({ mode: stagePlayMode })}
                  disabled={isBusy}
                  title="调度在场人偶多轮往返接戏对演（支持 1/4/8 拍或持续顺演直到手动停止）"
                >
                  <Sparkles size={13} />
                  {stagePlayLabel}
                </button>
              </>
            )}
          </div>
        </div>
        <div className="puppet-cast-bar" aria-label="在场人偶列表">
          {puppets.map((p) => {
            const isMine = p.id === view.myPuppet?.id;
            return (
              <button
                key={p.id}
                type="button"
                className={`cast-link ${isMine ? 'is-mine' : ''}`}
                onClick={() => workspaceVM.inspectPuppet(p.id)}
                title={`配置 ${p.name} 的三视图、换装、数据与独立模型`}
              >
                <img
                  className={`avatar-img avatar-xs ${isMine ? 'avatar-working-ring' : ''}`}
                  src={p.avatarUrl}
                  alt={p.name}
                />
                <span>{isMine ? `${p.name}（我方）` : p.name}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="pane-scroll" ref={scrollRef}>
        <div className="stage-stream" ref={streamContentRef}>
          {view.sceneBannerUrl && (
            <div className="stage-scene-banner">
              <img
                className="stage-scene-banner-img"
                src={view.sceneBannerUrl}
                alt={campaign.currentLocation}
              />
              <div className="stage-scene-banner-scrim">
                <span className="stage-scene-banner-title">{campaign.currentLocation}</span>
                <span className="stage-scene-banner-time tabular">{campaign.currentTime}</span>
              </div>
            </div>
          )}
          {entries.map((entry) => {
            const activeText = entry.swipes[entry.activeSwipe] ?? '';
            const isHighlighted = highlightedStageId === entry.id;
            const isRoundNew = roundNewStageSet.has(entry.id);
            const totalSwipes = entry.swipes.length;
            const puppet = puppets.find((p) => p.id === entry.speakerId);
            const avatarUrl = entry.speakerAvatarUrl || puppet?.avatarUrl;

            return (
              <article
                key={entry.id}
                id={`stage-entry-${entry.id}`}
                className={`stage-entry ${entry.speakerKind === 'narrator' ? 'is-narrator' : ''} ${
                  isHighlighted ? 'is-highlighted' : ''
                } ${isRoundNew ? 'is-round-new' : ''}`}
              >
                <div className="stage-entry-row">
                  {entry.speakerKind !== 'narrator' && avatarUrl && (
                    <button
                      type="button"
                      style={{ padding: 0, border: 'none', background: 'transparent' }}
                      onClick={() => puppet && workspaceVM.inspectPuppet(puppet.id)}
                      title={`打开 ${entry.speakerName} 角色档案、换装与独立模型`}
                    >
                      <img
                        className="avatar-img avatar-md"
                        src={avatarUrl}
                        alt={entry.speakerName}
                      />
                    </button>
                  )}

                  <div className="stage-entry-main">
                    <div className="stage-entry-head">
                      <div className="stage-speaker-group">
                        {isRoundNew && (
                          <button
                            type="button"
                            className="round-new-dot-btn"
                            onClick={() => stageVM.dismissEntryHighlight(entry.id)}
                            title="当前轮新演出（点击清除此圆点）"
                            aria-label="当前轮新演出，点击清除"
                          >
                            <span className="round-new-dot is-stage" aria-hidden="true" />
                          </button>
                        )}
                        <span className="stage-speaker">{entry.speakerName}</span>
                        {entry.outfitName && (
                          <span className="stage-speaker-meta">造型：{entry.outfitName}</span>
                        )}
                        {!entry.outfitName && entry.ownerNote && (
                          <span className="stage-speaker-meta">{entry.ownerNote}</span>
                        )}
                      </div>
                      <span className="stage-speaker-meta tabular">{entry.timestamp}</span>
                    </div>

                    {entry.ephemeralDirection &&
                      (entry.speakerId === view.myPuppet?.id || userRole !== 'human_pl') && (
                        <div className="stage-direction-note">
                          本轮临时导演指令：{entry.ephemeralDirection}
                        </div>
                      )}

                    <RichMarkdown
                      content={activeText}
                      variant="stage"
                      assets={campaign.assets}
                      className="stage-prose"
                    />

                    <div className="stage-entry-foot">
                      <span className="stage-speaker-meta">
                        {entry.modelUsed} · 命中 {entry.triggeredLoreIds.length} 条世界书
                      </span>
                      <div className="swipe-controls">
                        {totalSwipes > 1 && (
                          <>
                            <button
                              type="button"
                              className="btn-text"
                              aria-label="上一版候选台词"
                              onClick={() => void stageVM.swipeEntry(entry.id, -1)}
                            >
                              <ChevronLeft size={14} />
                            </button>
                            <span className="tabular">
                              {entry.activeSwipe + 1}/{totalSwipes}
                            </span>
                            <button
                              type="button"
                              className="btn-text"
                              aria-label="下一版候选台词"
                              onClick={() => void stageVM.swipeEntry(entry.id, 1)}
                            >
                              <ChevronRight size={14} />
                            </button>
                          </>
                        )}
                        {entry.speakerKind !== 'narrator' && (
                          <button
                            type="button"
                            className="btn-text"
                            onClick={() => void stageVM.regenerateEntry(entry.id)}
                            disabled={isBusy}
                          >
                            <RotateCw size={13} />
                            重演
                          </button>
                        )}
                        {campaign.widgets.length > 0 && userRole !== 'spectator' && (
                          <button
                            type="button"
                            className="btn-text"
                            onClick={() =>
                              void canvasVM.dispatchToWidget({
                                targetWidgetId: campaign.activeWidgetId || '*',
                                eventType: 'stage_entry_push',
                                sourcePane: 'stage',
                                sourceLabel: entry.speakerName,
                                payload: {
                                  entryId: entry.id,
                                  speakerId: entry.speakerId,
                                  speakerName: entry.speakerName,
                                  speakerKind: entry.speakerKind,
                                  location: entry.location,
                                  text: activeText,
                                },
                              })
                            }
                            title="将本段舞台演出作为结构化事件推往当前自定义画布"
                          >
                            <LayoutGrid size={13} />
                            推往画布
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-text"
                          onClick={() => workspaceVM.inspectPrompt(entry)}
                        >
                          <Eye size={13} />
                          透视 Prompt
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
          {view.actingAgents.map((ag) => (
            <div key={`stage-act-${ag.id}`} className="live-activity-card" role="status">
              <div className="live-activity-head">
                <div className="live-activity-actor">
                  <Loader2 size={14} className="spin-icon" color="var(--accent)" />
                  <span>{ag.status}</span>
                </div>
              </div>
            </div>
          ))}
          <div ref={streamEndRef} />
        </div>
      </div>

      {userRole === 'spectator' ? (
        <div className="composer">
          <div className="composer-row">
            <span className="stage-speaker-meta">
              观战视角：可选择多轮/持续顺演观看人偶自由对戏，或切回人类 PL 参与推进
            </span>
            <div className="stage-play-controls">
              {isBusy || stageAutoPlaying ? (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void stageVM.stopStageCascade()}
                >
                  <Square size={13} />
                  {stageAutoBeatCount > 0 ? `停止顺演 (${stageAutoBeatCount}拍)` : '停止顺演'}
                </button>
              ) : (
                <>
                  <select
                    className="stage-mode-select"
                    aria-label="观战顺演节奏"
                    value={stagePlayMode}
                    onChange={(e) =>
                      stageVM.setStagePlayMode(
                        e.target.value as 'single' | 'multi_4' | 'multi_8' | 'continuous'
                      )
                    }
                  >
                    <option value="single">1 拍</option>
                    <option value="multi_4">4 拍</option>
                    <option value="multi_8">8 拍</option>
                    <option value="continuous">持续</option>
                  </select>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void stageVM.runSequentialStage({ mode: stagePlayMode })}
                    disabled={isBusy}
                  >
                    <Sparkles size={14} />
                    {stagePlayLabel}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="composer">
          {userRole === 'human_pl' && view.myPuppet && (
            <div className="stage-pilot-bar">
              <div className="stage-pilot-left">
                <img
                  className="avatar-img avatar-xs avatar-working-ring"
                  src={view.myPuppet.avatarUrl}
                  alt={view.myPuppet.name}
                />
                <span>
                  当前操控：<span className="stage-pilot-name">{view.myPuppet.name}</span>
                  {' · '}
                  {view.activeOutfitName}
                </span>
              </div>
              <button
                type="button"
                className="btn-text bridge-link"
                onClick={() => view.myPuppet && workspaceVM.inspectPuppet(view.myPuppet.id)}
              >
                换装 / 档案
              </button>
            </div>
          )}

          {userRole === 'human_kp' && (
            <div className="composer-row">
              <label className="stage-speaker-meta" htmlFor="kp-target-select">
                舞台输出目标
              </label>
              <select
                id="kp-target-select"
                className="sandbox-select"
                value={kpTargetId}
                onChange={(e) => setKpTargetId(e.target.value)}
              >
                <option value="narrator">旁白 · KP (传统 user 视角)</option>
                {puppets.map((p) => (
                  <option key={p.id} value={p.id}>
                    唤起人偶：{p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="composer-input-wrap">
            <textarea
              className="composer-textarea"
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={adaptCopyForLayout(view.composerPlaceholder, layoutMode)}
              aria-label="人偶区输入框"
            />
            <button
              type="button"
              className="btn-primary"
              onClick={handleSend}
              disabled={!view.canSubmit}
              title={view.primaryActionTitle}
            >
              {view.showWakeIcon ? <Sparkles size={14} /> : <Send size={14} />}
              {view.primaryActionLabel}
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
