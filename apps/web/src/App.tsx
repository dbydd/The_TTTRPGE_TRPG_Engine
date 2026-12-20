import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  Eye,
  Images,
  LayoutGrid,
  Lock,
  MessageSquare,
  MoreHorizontal,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  MOBILE_TAB_ORDER,
  deriveAiActivity,
  describeModelSetupHint,
  useAppSelector,
  useAppearanceSelector,
  useAppearanceViewModel,
  useNoticeViewModel,
  useWorkspaceViewModel,
} from './viewmodels';
import { StagePane } from './components/StagePane';
import { TablePane } from './components/TablePane';
import { CanvasPane } from './components/CanvasPane';
import { PaneErrorBoundary } from './components/PaneErrorBoundary';
import { WorkbenchModals, isQuickStartDismissed } from './components/WorkbenchModals';
import { LiquidBackdrop } from './components/liquid/LiquidBackdrop';
import { AppearancePanel } from './components/liquid/AppearancePanel';
import { NoticeStack, RealtimeDot } from './components/liquid/NoticeStack';
import { AiActivityPill } from './components/liquid/AiActivityPill';
import type { DesktopPaneLayoutControl } from './components/liquid/PaneWindowControls';
import {
  useAppearanceDocumentSync,
  useLiquidInteractions,
  useSlidingIndicator,
  useSwipeNavigation,
} from './components/liquid/liquidHooks';
import type { MobileTabId } from './types/trpg';

const DESKTOP_LAYOUT_STORAGE_KEY = 'tttrpge.desktopLayout.v1';
const DEFAULT_PANE_WEIGHTS: Record<MobileTabId, number> = {
  stage: 1.05,
  table: 1.15,
  canvas: 1,
};

interface PersistedDesktopLayout {
  weights: Record<MobileTabId, number>;
  collapsed: Record<MobileTabId, boolean>;
}

function readDesktopLayout(): PersistedDesktopLayout {
  const fallback: PersistedDesktopLayout = {
    weights: { ...DEFAULT_PANE_WEIGHTS },
    collapsed: { stage: false, table: false, canvas: false },
  };
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(DESKTOP_LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedDesktopLayout>;
    const w = parsed.weights;
    const c = parsed.collapsed;
    const clampWeight = (val: unknown, def: number) =>
      typeof val === 'number' && Number.isFinite(val) ? Math.min(4, Math.max(0.35, val)) : def;
    const collapsed: Record<MobileTabId, boolean> = {
      stage: Boolean(c?.stage),
      table: Boolean(c?.table),
      canvas: Boolean(c?.canvas),
    };
    if (collapsed.stage && collapsed.table && collapsed.canvas) {
      collapsed.table = false;
    }
    return {
      weights: {
        stage: clampWeight(w?.stage, DEFAULT_PANE_WEIGHTS.stage),
        table: clampWeight(w?.table, DEFAULT_PANE_WEIGHTS.table),
        canvas: clampWeight(w?.canvas, DEFAULT_PANE_WEIGHTS.canvas),
      },
      collapsed,
    };
  } catch {
    return fallback;
  }
}

function saveDesktopLayout(layout: PersistedDesktopLayout): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(DESKTOP_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    }
  } catch {
    // ignore quota errors
  }
}

const ROLE_OPTIONS = [
  ['human_pl', '人类 PL'],
  ['human_kp', '人类 KP'],
  ['spectator', '观战'],
] as const;

const MOBILE_TABS: ReadonlyArray<{ id: MobileTabId; label: string; icon: React.ReactNode }> = [
  { id: 'stage', label: '剧场', icon: <BookOpen size={19} /> },
  { id: 'table', label: '桌边', icon: <MessageSquare size={19} /> },
  { id: 'canvas', label: '画布', icon: <LayoutGrid size={19} /> },
];

const PANE_NAMES: Record<MobileTabId, string> = {
  stage: '人偶舞台区',
  table: '玩家聊天室',
  canvas: '动态桌面画布',
};

function renderPane(tab: MobileTabId, paneLayout?: DesktopPaneLayoutControl): React.ReactNode {
  switch (tab) {
    case 'stage':
      return <StagePane paneLayout={paneLayout} />;
    case 'table':
      return <TablePane paneLayout={paneLayout} />;
    case 'canvas':
      return <CanvasPane paneLayout={paneLayout} />;
    default:
      return null;
  }
}

/** Splash used for both loading + connection error states. */
const LiquidSplash: React.FC<{ error?: string | null }> = ({ error }) => (
  <div className="app-shell lg-splash" data-state={error ? 'error' : 'loading'}>
    <div className="lg-splash-orb" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
    <h1 className="brand-wordmark lg-splash-wordmark">
      TTTRPGE<span>.</span>
    </h1>
    {error ? (
      <p className="lg-splash-text is-error">无法连接到本地后端引擎（127.0.0.1:3490）：{error}</p>
    ) : (
      <p className="lg-splash-text">正在载入跑团项目目录与 SQLite 运行时…</p>
    )}
  </div>
);

export const App: React.FC = () => {
  const workspaceVM = useWorkspaceViewModel();
  const appearanceVM = useAppearanceViewModel();
  const noticeVM = useNoticeViewModel();
  const {
    campaignId,
    campaignTitle,
    modelConfig,
    pendingRollCount,
    loadError,
    userRole,
    mobileTab,
    mobileBridgeNotice,
    realtimeStatus,
    sceneBackdrop,
  } = useAppSelector((s) => ({
    campaignId: s.campaign?.id ?? null,
    campaignTitle: s.campaign?.title ?? '',
    modelConfig: s.campaign?.modelConfig ?? null,
    pendingRollCount: s.campaign
      ? s.campaign.tableMessages.filter((m) => m.roll?.pending).length
      : 0,
    loadError: s.loadError,
    userRole: s.userRole,
    mobileTab: s.mobileTab,
    mobileBridgeNotice: s.mobileBridgeNotice,
    realtimeStatus: s.realtimeStatus,
    sceneBackdrop: s.campaign?.sceneBackdrop ?? null,
  }));
  const aiActivity = useAppSelector((s) => deriveAiActivity(s.campaign));
  const { prefs, effectiveMotion, layoutMode, tabDirection, menuOpen, panelOpen } =
    useAppearanceSelector((s) => ({
      prefs: s.prefs,
      effectiveMotion: s.effectiveMotion,
      layoutMode: s.layoutMode,
      tabDirection: s.tabDirection,
      menuOpen: s.menuOpen,
      panelOpen: s.panelOpen,
    }));

  // Desktop 3-pane resizable / collapsible / maximizable state
  const [desktopLayout, setDesktopLayout] = useState<PersistedDesktopLayout>(() =>
    readDesktopLayout()
  );
  const [maximizedPane, setMaximizedPane] = useState<MobileTabId | null>(null);
  const [draggingSplitter, setDraggingSplitter] = useState<0 | 1 | null>(null);
  const desktopGridRef = useRef<HTMLElement | null>(null);
  const autoOpenedQuickStartRef = useRef<Set<string>>(new Set());

  useEffect(() => workspaceVM.init(), [workspaceVM]);
  useEffect(() => appearanceVM.init(), [appearanceVM]);
  useAppearanceDocumentSync({
    prefs,
    effectiveMotion,
    layoutMode,
    hasBackdropImage: Boolean(sceneBackdrop?.imageUrl),
  });
  useLiquidInteractions({ specular: prefs.specular, motion: effectiveMotion });

  // Enforce anti-spoiler Pure PL Lock if userRole is human_kp
  useEffect(() => {
    if (prefs.purePlLock && userRole === 'human_kp') {
      workspaceVM.setUserRole('human_pl');
    }
  }, [prefs.purePlLock, userRole, workspaceVM]);

  // Auto-open 30s QuickStartModal once on first visit when no live model/ACP is configured
  const needsModelSetup = Boolean(describeModelSetupHint(modelConfig));
  useEffect(() => {
    if (!campaignId || !needsModelSetup) return;
    if (autoOpenedQuickStartRef.current.has(campaignId)) return;
    autoOpenedQuickStartRef.current.add(campaignId);
    if (!isQuickStartDismissed(campaignId)) {
      workspaceVM.openQuickStart();
    }
  }, [campaignId, needsModelSetup, workspaceVM]);

  useEffect(() => {
    saveDesktopLayout(desktopLayout);
  }, [desktopLayout]);

  const resetDesktopLayout = useCallback(() => {
    setMaximizedPane(null);
    setDesktopLayout({
      weights: { ...DEFAULT_PANE_WEIGHTS },
      collapsed: { stage: false, table: false, canvas: false },
    });
  }, []);

  const toggleCollapsePane = useCallback((tab: MobileTabId) => {
    setMaximizedPane((cur) => (cur === tab ? null : cur));
    setDesktopLayout((prev) => {
      const nextCollapsed = { ...prev.collapsed, [tab]: !prev.collapsed[tab] };
      const openCount = MOBILE_TAB_ORDER.filter((id) => !nextCollapsed[id]).length;
      if (openCount === 0) return prev;
      return { ...prev, collapsed: nextCollapsed };
    });
  }, []);

  const toggleMaximizePane = useCallback((tab: MobileTabId) => {
    setDesktopLayout((prev) =>
      prev.collapsed[tab]
        ? { ...prev, collapsed: { ...prev.collapsed, [tab]: false } }
        : prev
    );
    setMaximizedPane((cur) => (cur === tab ? null : tab));
  }, []);

  const startSplitterDrag = useCallback(
    (splitterIdx: 0 | 1, e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      const gridEl = desktopGridRef.current;
      if (!gridEl) return;
      const leftTab: MobileTabId = splitterIdx === 0 ? 'stage' : 'table';
      const rightTab: MobileTabId = splitterIdx === 0 ? 'table' : 'canvas';
      const startX = e.clientX;
      const rect = gridEl.getBoundingClientRect();
      const collapsedCount = MOBILE_TAB_ORDER.filter((t) => desktopLayout.collapsed[t]).length;
      const availablePx = Math.max(480, rect.width - 20 - collapsedCount * 44 - 24);
      const startWeights = { ...desktopLayout.weights };
      const totalOpenWeight = MOBILE_TAB_ORDER.reduce(
        (sum, t) => sum + (desktopLayout.collapsed[t] ? 0 : startWeights[t]),
        0
      );
      const pxPerWeight = availablePx / Math.max(0.5, totalOpenWeight);
      const minWeight = Math.max(0.35, 240 / pxPerWeight);

      setDraggingSplitter(splitterIdx);

      const onMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - startX;
        const deltaWeight = dx / pxPerWeight;
        setDesktopLayout((prev) => {
          if (prev.collapsed[leftTab] || prev.collapsed[rightTab]) return prev;
          const pairSum = startWeights[leftTab] + startWeights[rightTab];
          const clampedLeft = Math.max(
            minWeight,
            Math.min(pairSum - minWeight, startWeights[leftTab] + deltaWeight)
          );
          const clampedRight = Math.max(minWeight, pairSum - clampedLeft);
          return {
            ...prev,
            weights: {
              ...prev.weights,
              [leftTab]: clampedLeft,
              [rightTab]: clampedRight,
            },
          };
        });
      };

      const onUp = () => {
        setDraggingSplitter(null);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [desktopLayout]
  );

  const visibleRoleOptions = prefs.purePlLock
    ? ROLE_OPTIONS.filter(([id]) => id !== 'human_kp')
    : ROLE_OPTIONS;

  const [roleRef, roleRect] = useSlidingIndicator<HTMLDivElement>(
    `${userRole}|${layoutMode}|${campaignId ?? ''}|${prefs.purePlLock ? 'locked' : 'free'}`
  );
  const mobileBodyRef = useRef<HTMLElement | null>(null);
  useSwipeNavigation(
    mobileBodyRef,
    layoutMode === 'portrait' && prefs.swipeNavigation && !!campaignId,
    appearanceVM.stepTab
  );

  if (loadError) {
    return (
      <>
        <LiquidBackdrop sceneBackdrop={sceneBackdrop} />
        <LiquidSplash error={loadError} />
      </>
    );
  }

  if (!campaignId) {
    return (
      <>
        <LiquidBackdrop sceneBackdrop={sceneBackdrop} />
        <LiquidSplash />
      </>
    );
  }

  const isPortrait = layoutMode === 'portrait';
  const activeTabIndex = Math.max(0, MOBILE_TAB_ORDER.indexOf(mobileTab));
  const runMenuAction = (fn: () => void) => () => {
    appearanceVM.closeMenu();
    fn();
  };

  return (
    <>
      <LiquidBackdrop sceneBackdrop={sceneBackdrop} />
      <div className="app-shell" data-layout={layoutMode}>
        <header className="topbar">
          <div className="topbar-left">
            <h1 className="brand-wordmark">
              TTTRPGE<span>.</span>
            </h1>
            <div
              className="topbar-project-bar"
              title={`当前绑定战役 ID：${campaignId}`}
              data-ai-busy={aiActivity.busy ? '' : undefined}
            >
              <span className="lg-campaign-chip">
                <RealtimeDot status={realtimeStatus} />
                <span className="lg-campaign-title">{campaignTitle || campaignId}</span>
                <span className="lg-campaign-id">{campaignId}</span>
              </span>
              <AiActivityPill
                activity={aiActivity}
                onActivate={
                  isPortrait ? () => appearanceVM.navigateTab(aiActivity.targetTab) : undefined
                }
              />
            </div>
          </div>

          <div className="topbar-right">
            {!isPortrait && (
              <>
                {needsModelSetup && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={workspaceVM.openQuickStart}
                    title="打开 30 秒开团向导，接入 OpenRouter / 本地 Ollama 或 ACP 智能体"
                  >
                    <Zap size={13} />
                    30秒配置模型 / ACP
                  </button>
                )}

                <div
                  className="segmented lg-segmented-live"
                  role="group"
                  aria-label="视角切换"
                  ref={roleRef}
                >
                  <span
                    className="lg-segment-thumb is-accent"
                    aria-hidden="true"
                    style={{
                      transform: `translateX(${roleRect.x}px)`,
                      width: roleRect.width,
                      opacity: roleRect.ready ? 1 : 0,
                    }}
                  />
                  {visibleRoleOptions.map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className="segmented-item accent-active"
                      aria-pressed={userRole === id}
                      onClick={() => workspaceVM.setUserRole(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {prefs.purePlLock && (
                  <button
                    type="button"
                    className="btn-quiet"
                    onClick={() =>
                      noticeVM.push({
                        key: 'pure-pl-lock-hint',
                        tone: 'info',
                        title: '纯玩家防剧透已锁定',
                        detail:
                          '已隐藏 KP 幕后视角与绝密剧透；如需解锁，可在「项目设置 → 常规」或「外观与动效 ✨」中关闭。',
                      })
                    }
                    title="纯玩家防剧透锁已开启，点击查看解锁方式"
                  >
                    <Lock size={13} />
                    纯玩家防剧透
                  </button>
                )}

                <button type="button" className="btn-quiet" onClick={workspaceVM.openRoster}>
                  <Users size={14} />
                  成员与模型
                </button>
                <button type="button" className="btn-quiet" onClick={workspaceVM.openAssets}>
                  <Images size={14} />
                  素材库
                </button>
                <button type="button" className="btn-quiet" onClick={workspaceVM.openExport}>
                  <Download size={14} />
                  导出团录
                </button>
              </>
            )}

            <button
              type="button"
              className="btn-quiet lg-icon-only"
              onClick={appearanceVM.togglePanel}
              aria-label="外观与动效"
              aria-expanded={panelOpen}
              title="外观与动效"
            >
              <Sparkles size={15} />
            </button>

            {isPortrait ? (
              <button
                type="button"
                className="btn-quiet lg-icon-only"
                onClick={appearanceVM.openMenu}
                aria-label="更多操作"
                aria-expanded={menuOpen}
              >
                <MoreHorizontal size={16} />
              </button>
            ) : (
              <button
                type="button"
                className="btn-quiet"
                onClick={workspaceVM.openSettings}
                aria-label="项目设置与存储"
              >
                <SlidersHorizontal size={14} />
                项目设置
              </button>
            )}
          </div>
        </header>

        {!isPortrait ? (
          /* LAYOUT 1: Desktop / landscape 3-pane resizable / collapsible / maximizable floating glass workbench */
          <main
            ref={desktopGridRef}
            className={`workbench-desktop is-resizable ${
              draggingSplitter !== null ? 'is-resizing' : ''
            } ${maximizedPane ? 'has-maximized-pane' : ''}`}
            aria-label="桌面端三区工作台"
            style={
              {
                '--lg-col-stage': desktopLayout.collapsed.stage
                  ? '44px'
                  : `minmax(240px, ${desktopLayout.weights.stage.toFixed(3)}fr)`,
                '--lg-col-table': desktopLayout.collapsed.table
                  ? '44px'
                  : `minmax(260px, ${desktopLayout.weights.table.toFixed(3)}fr)`,
                '--lg-col-canvas': desktopLayout.collapsed.canvas
                  ? '44px'
                  : `minmax(240px, ${desktopLayout.weights.canvas.toFixed(3)}fr)`,
              } as React.CSSProperties
            }
          >
            {MOBILE_TAB_ORDER.map((tab, idx) => {
              const openCount = MOBILE_TAB_ORDER.filter((t) => !desktopLayout.collapsed[t]).length;
              const paneControl: DesktopPaneLayoutControl = {
                isCollapsed: desktopLayout.collapsed[tab],
                isMaximized: maximizedPane === tab,
                canCollapse: desktopLayout.collapsed[tab] || openCount > 1,
                onToggleCollapse: () => toggleCollapsePane(tab),
                onToggleMaximize: () => toggleMaximizePane(tab),
              };
              return (
                <React.Fragment key={tab}>
                  <PaneErrorBoundary paneName={PANE_NAMES[tab]}>
                    {renderPane(tab, paneControl)}
                  </PaneErrorBoundary>
                  {idx < MOBILE_TAB_ORDER.length - 1 && (
                    <button
                      type="button"
                      className={`lg-pane-splitter ${
                        draggingSplitter === idx ? 'is-dragging' : ''
                      }`}
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={
                        idx === 0
                          ? '拖拽调整人偶舞台区与玩家聊天室宽度（双击重置）'
                          : '拖拽调整玩家聊天室与自定义画布宽度（双击重置）'
                      }
                      title="拖拽调整栏宽 · 双击恢复默认均分"
                      onPointerDown={(e) => startSplitterDrag(idx as 0 | 1, e)}
                      onDoubleClick={resetDesktopLayout}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </main>
        ) : (
          /* LAYOUT 2: Portrait single-pane shell with swipe + floating tab dock */
          <>
            {mobileBridgeNotice && mobileBridgeNotice.targetTab !== mobileTab && (
              <div className="mobile-bridge-banner" role="status">
                <span>{mobileBridgeNotice.text}</span>
                <button
                  type="button"
                  className="btn-text bridge-link"
                  onClick={workspaceVM.followNotice}
                >
                  前往
                </button>
              </div>
            )}

            <main className="mobile-shell-body" aria-label="移动端单区视图" ref={mobileBodyRef}>
              <div
                key={mobileTab}
                className="lg-page"
                data-direction={tabDirection > 0 ? 'next' : tabDirection < 0 ? 'prev' : 'none'}
              >
                <PaneErrorBoundary paneName={PANE_NAMES[mobileTab]}>
                  {renderPane(mobileTab)}
                </PaneErrorBoundary>
              </div>
            </main>

            <nav
              className="mobile-bottom-nav"
              aria-label="移动端主区导航"
              style={{ '--lg-tab-index': activeTabIndex } as React.CSSProperties}
            >
              <span className="lg-dock-thumb" aria-hidden="true">
                <span key={mobileTab} className="lg-dock-thumb-goo" />
              </span>
              {MOBILE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className="mobile-nav-btn"
                  aria-selected={mobileTab === tab.id}
                  onClick={() => appearanceVM.navigateTab(tab.id)}
                >
                  <span className="lg-dock-icon">{tab.icon}</span>
                  <span className="lg-dock-label">
                    {tab.label}
                    {tab.id === 'table' && pendingRollCount > 0 && (
                      <span key={pendingRollCount} className="mobile-nav-count tabular">
                        {pendingRollCount}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </nav>
          </>
        )}

        {isPortrait && menuOpen && (
          <div className="lg-panel-scrim" data-layout="portrait" onClick={appearanceVM.closeMenu}>
            <div
              className="lg-panel lg-action-sheet"
              role="dialog"
              aria-modal="true"
              aria-label="更多操作"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="lg-sheet-grabber" aria-hidden="true" />
              <header className="lg-panel-head">
                <span className="lg-panel-title">
                  <RealtimeDot status={realtimeStatus} />
                  {campaignTitle || campaignId}
                </span>
                <button
                  type="button"
                  className="lg-icon-btn"
                  onClick={appearanceVM.closeMenu}
                  aria-label="关闭"
                >
                  <X size={16} />
                </button>
              </header>
              <div className="lg-panel-body">
                <div className="lg-field">
                  <span className="lg-field-label">
                    <Eye size={13} /> 视角
                    {prefs.purePlLock && (
                      <span
                        style={{
                          marginLeft: 8,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          color: 'var(--safe)',
                          fontSize: '0.75rem',
                        }}
                      >
                        <Lock size={11} /> 纯玩家防剧透已锁
                      </span>
                    )}
                  </span>
                  <div className="lg-segment is-static" role="group" aria-label="视角切换">
                    {visibleRoleOptions.map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className="lg-segment-item"
                        aria-pressed={userRole === id}
                        onClick={() => workspaceVM.setUserRole(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="lg-action-grid">
                  <button
                    type="button"
                    className="lg-action-tile lg-ripple-host"
                    onClick={runMenuAction(workspaceVM.openQuickStart)}
                  >
                    <Zap size={20} />
                    <span>30秒快速配置</span>
                  </button>
                  <button
                    type="button"
                    className="lg-action-tile lg-ripple-host"
                    onClick={runMenuAction(workspaceVM.openRoster)}
                  >
                    <Users size={20} />
                    <span>成员与模型</span>
                  </button>
                  <button
                    type="button"
                    className="lg-action-tile lg-ripple-host"
                    onClick={runMenuAction(workspaceVM.openAssets)}
                  >
                    <Images size={20} />
                    <span>素材库</span>
                  </button>
                  <button
                    type="button"
                    className="lg-action-tile lg-ripple-host"
                    onClick={runMenuAction(workspaceVM.openExport)}
                  >
                    <Download size={20} />
                    <span>导出团录</span>
                  </button>
                  <button
                    type="button"
                    className="lg-action-tile lg-ripple-host"
                    onClick={runMenuAction(workspaceVM.openSettings)}
                  >
                    <SlidersHorizontal size={20} />
                    <span>项目设置</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <AppearancePanel />
        <NoticeStack />
        <WorkbenchModals />
      </div>
    </>
  );
};

export default App;
