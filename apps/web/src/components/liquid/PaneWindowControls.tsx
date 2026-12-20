import React from 'react';
import { Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen } from 'lucide-react';

export interface DesktopPaneLayoutControl {
  isCollapsed: boolean;
  isMaximized: boolean;
  canCollapse: boolean;
  onToggleCollapse: () => void;
  onToggleMaximize: () => void;
}

export const PaneWindowControls: React.FC<{
  layout?: DesktopPaneLayoutControl;
  paneTitle: string;
}> = ({ layout, paneTitle }) => {
  if (!layout) return null;

  if (layout.isCollapsed) {
    return (
      <button
        type="button"
        className="lg-pane-ctrl-btn"
        onClick={layout.onToggleCollapse}
        title={`展开${paneTitle}`}
        aria-label={`展开${paneTitle}`}
      >
        <PanelLeftOpen size={13} />
      </button>
    );
  }

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
      {!layout.isMaximized && (
        <button
          type="button"
          className="lg-pane-ctrl-btn"
          disabled={!layout.canCollapse}
          onClick={layout.onToggleCollapse}
          title={layout.canCollapse ? `折叠${paneTitle}为窄边栏` : '至少需保留一栏展开'}
          aria-label={`折叠${paneTitle}`}
        >
          <PanelLeftClose size={13} />
        </button>
      )}
      <button
        type="button"
        className={`lg-pane-ctrl-btn ${layout.isMaximized ? 'is-active' : ''}`}
        onClick={layout.onToggleMaximize}
        title={layout.isMaximized ? '还原三栏视图' : `${paneTitle}单栏全屏`}
        aria-label={layout.isMaximized ? `还原${paneTitle}` : `全屏${paneTitle}`}
      >
        {layout.isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
      </button>
    </div>
  );
};
