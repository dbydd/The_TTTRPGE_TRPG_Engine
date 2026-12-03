import React, { useEffect, useRef } from 'react';
import {
  BookOpen,
  Download,
  Eye,
  Images,
  LayoutGrid,
  MessageSquare,
  MoreHorizontal,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import {
  MOBILE_TAB_ORDER,
  deriveAiActivity,
  useAppSelector,
  useAppearanceSelector,
  useAppearanceViewModel,
  useWorkspaceViewModel,
} from './viewmodels';
import { StagePane } from './components/StagePane';
import { TablePane } from './components/TablePane';
import { CanvasPane } from './components/CanvasPane';
import { PaneErrorBoundary } from './components/PaneErrorBoundary';
import { WorkbenchModals } from './components/WorkbenchModals';
import { LiquidBackdrop } from './components/liquid/LiquidBackdrop';
import { AppearancePanel } from './components/liquid/AppearancePanel';
import { NoticeStack, RealtimeDot } from './components/liquid/NoticeStack';
import { AiActivityPill } from './components/liquid/AiActivityPill';
import {
  useAppearanceDocumentSync,
  useLiquidInteractions,
  useSlidingIndicator,
  useSwipeNavigation,
} from './components/liquid/liquidHooks';
import type { MobileTabId } from './types/trpg';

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

function renderPane(tab: MobileTabId): React.ReactNode {
  switch (tab) {
    case 'stage':
      return <StagePane />;
    case 'table':
      return <TablePane />;
    case 'canvas':
      return <CanvasPane />;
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
  const {
    campaignId,
    campaignTitle,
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

  useEffect(() => workspaceVM.init(), [workspaceVM]);
  useEffect(() => appearanceVM.init(), [appearanceVM]);
  useAppearanceDocumentSync({
    prefs,
    effectiveMotion,
    layoutMode,
    hasBackdropImage: Boolean(sceneBackdrop?.imageUrl),
  });
  useLiquidInteractions({ specular: prefs.specular, motion: effectiveMotion });

  const [roleRef, roleRect] = useSlidingIndicator<HTMLDivElement>(
    `${userRole}|${layoutMode}|${campaignId ?? ''}`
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
                  {ROLE_OPTIONS.map(([id, label]) => (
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
          /* LAYOUT 1: Desktop / landscape 3-pane floating glass workbench */
          <main className="workbench-desktop" aria-label="桌面端三区工作台">
            {MOBILE_TAB_ORDER.map((tab) => (
              <PaneErrorBoundary key={tab} paneName={PANE_NAMES[tab]}>
                {renderPane(tab)}
              </PaneErrorBoundary>
            ))}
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
                  </span>
                  <div className="lg-segment is-static" role="group" aria-label="视角切换">
                    {ROLE_OPTIONS.map(([id, label]) => (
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
