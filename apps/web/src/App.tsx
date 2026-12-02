import React, { useEffect } from 'react';
import {
  BookOpen,
  Download,
  Images,
  LayoutGrid,
  MessageSquare,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import { useAppSelector, useWorkspaceViewModel } from './viewmodels';
import { StagePane } from './components/StagePane';
import { TablePane } from './components/TablePane';
import { CanvasPane } from './components/CanvasPane';
import { PaneErrorBoundary } from './components/PaneErrorBoundary';
import { WorkbenchModals } from './components/WorkbenchModals';

const ROLE_OPTIONS = [
  ['human_pl', '人类 PL'],
  ['human_kp', '人类 KP'],
  ['spectator', '观战'],
] as const;

export const App: React.FC = () => {
  const workspaceVM = useWorkspaceViewModel();
  const {
    campaignId,
    campaignTitle,
    pendingRollCount,
    loadError,
    userRole,
    mobileTab,
    mobileBridgeNotice,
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
  }));

  useEffect(() => workspaceVM.init(), [workspaceVM]);

  if (loadError) {
    return (
      <div className="app-shell" style={{ alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <h1 className="brand-wordmark">TTTRPGE<span>.</span></h1>
        <p className="ooc-body">无法连接到本地后端引擎（127.0.0.1:3490）：{loadError}</p>
      </div>
    );
  }

  if (!campaignId) {
    return (
      <div className="app-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <h1 className="brand-wordmark">TTTRPGE<span>.</span></h1>
        <p className="stage-speaker-meta">正在载入跑团项目目录与 SQLite 运行时...</p>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <h1 className="brand-wordmark">TTTRPGE<span>.</span></h1>
          <div className="topbar-project-bar" title={`当前绑定战役 ID：${campaignId}`}>
            <span className="sandbox-select" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'default' }}>
              <span>{campaignTitle || campaignId}</span>
              <span style={{ opacity: 0.6, fontSize: '0.85em' }}>({campaignId})</span>
            </span>
          </div>
        </div>

        <div className="topbar-right">
          <div className="segmented topbar-desktop-only" role="group" aria-label="视角切换">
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

          <button type="button" className="btn-quiet topbar-desktop-only" onClick={workspaceVM.openRoster}>
            <Users size={14} />成员与模型
          </button>
          <button type="button" className="btn-quiet topbar-desktop-only" onClick={workspaceVM.openAssets}>
            <Images size={14} />素材库
          </button>
          <button type="button" className="btn-quiet topbar-desktop-only" onClick={workspaceVM.openExport}>
            <Download size={14} />导出团录
          </button>
          <button
            type="button"
            className="btn-quiet"
            onClick={workspaceVM.openSettings}
            aria-label="项目设置与存储"
          >
            <SlidersHorizontal size={14} />
            <span className="topbar-desktop-only">项目设置</span>
            <span className="mobile-menu-btn">菜单</span>
          </button>
        </div>
      </header>

      {/* LAYOUT 1: Desktop 3-Pane Split Workbench (>= 1024px) */}
      <main className="workbench-desktop" aria-label="桌面端三区工作台">
        <PaneErrorBoundary paneName="人偶舞台区">
          <StagePane />
        </PaneErrorBoundary>
        <PaneErrorBoundary paneName="玩家聊天室">
          <TablePane />
        </PaneErrorBoundary>
        <PaneErrorBoundary paneName="动态桌面画布">
          <CanvasPane />
        </PaneErrorBoundary>
      </main>

      {/* LAYOUT 2: Dedicated Mobile Portrait Layout (< 1024px) */}
      {mobileBridgeNotice && mobileBridgeNotice.targetTab !== mobileTab && (
        <div className="mobile-bridge-banner" role="status">
          <span>{mobileBridgeNotice.text}</span>
          <button type="button" className="btn-text bridge-link" onClick={workspaceVM.followNotice}>
            前往
          </button>
        </div>
      )}

      <main className="mobile-shell-body" aria-label="移动端单区视图">
        {mobileTab === 'stage' && (
          <PaneErrorBoundary paneName="人偶舞台区">
            <StagePane />
          </PaneErrorBoundary>
        )}
        {mobileTab === 'table' && (
          <PaneErrorBoundary paneName="玩家聊天室">
            <TablePane />
          </PaneErrorBoundary>
        )}
        {mobileTab === 'canvas' && (
          <PaneErrorBoundary paneName="动态桌面画布">
            <CanvasPane />
          </PaneErrorBoundary>
        )}
      </main>

      <nav className="mobile-bottom-nav" aria-label="移动端主区导航">
        <button
          type="button"
          className="mobile-nav-btn"
          aria-selected={mobileTab === 'stage'}
          onClick={() => workspaceVM.setMobileTab('stage')}
        >
          <BookOpen size={18} />
          <span>剧场</span>
        </button>
        <button
          type="button"
          className="mobile-nav-btn"
          aria-selected={mobileTab === 'table'}
          onClick={() => workspaceVM.setMobileTab('table')}
        >
          <MessageSquare size={18} />
          <span>
            桌边
            {pendingRollCount > 0 && (
              <span className="mobile-nav-count tabular">{pendingRollCount}</span>
            )}
          </span>
        </button>
        <button
          type="button"
          className="mobile-nav-btn"
          aria-selected={mobileTab === 'canvas'}
          onClick={() => workspaceVM.setMobileTab('canvas')}
        >
          <LayoutGrid size={18} />
          <span>桌面</span>
        </button>
      </nav>

      <WorkbenchModals />
    </div>
  );
};

export default App;
