import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckSquare,
  Clock,
  Code2,
  Edit3,
  LayoutGrid,
  Map as MapIcon,
  Plus,
  RefreshCw,
  Save,
  ScrollText,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  useAppSelector,
  useCanvasViewModel,
} from '../viewmodels';
import type { WidgetEventTarget, WidgetTemplateMeta } from '../types/trpg';

function injectBaseHref(html: string, origin: string): string {
  if (!origin || /<base\s/i.test(html)) return html;
  const baseTag = `<base href="${origin.replace(/"/g, '&quot;')}/" />`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n${baseTag}`);
  }
  return `<!doctype html><html><head>${baseTag}</head><body>${html}</body></html>`;
}

function renderTemplateIcon(icon: WidgetTemplateMeta['icon']) {
  switch (icon) {
    case 'scroll':
      return <ScrollText size={15} />;
    case 'check-square':
      return <CheckSquare size={15} />;
    case 'clock':
      return <Clock size={15} />;
    case 'map':
      return <MapIcon size={15} />;
    case 'edit':
      return <Edit3 size={15} />;
    case 'code':
    default:
      return <Code2 size={15} />;
  }
}

export const CanvasPane: React.FC = () => {
  const canvasVM = useCanvasViewModel();
  const state = useAppSelector((s) => ({
    campaign: s.campaign,
    canvasTab: s.canvasTab,
    userRole: s.userRole,
    isBusy: s.isBusy,
    widgetTemplates: s.widgetTemplates,
    lastWidgetDispatchEvent: s.lastWidgetDispatchEvent,
  }));

  const [pickerOpen, setPickerOpen] = useState(false);
  const [spawnPromptOpen, setSpawnPromptOpen] = useState(false);
  const [spawnDraft, setSpawnDraft] = useState('');
  const [newWidgetOpen, setNewWidgetOpen] = useState(false);
  const [newWidgetTitle, setNewWidgetTitle] = useState('');
  const [newWidgetId, setNewWidgetId] = useState('');
  const [codeEditorOpen, setCodeEditorOpen] = useState(false);
  const [codeDraft, setCodeDraft] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [savingCode, setSavingCode] = useState(false);
  const [bridgePanelOpen, setBridgePanelOpen] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastTableMsgIdRef = useRef<string>('');
  const lastStageEntryIdRef = useRef<string>('');
  const lastDispatchedEventIdRef = useRef<string>('');

  const campaign = state.campaign;
  const widgets = campaign?.widgets ?? [];
  const activeWidget = useMemo(() => {
    if (widgets.length === 0) return undefined;
    const preferredId = campaign?.activeWidgetId || state.canvasTab;
    return widgets.find((w) => w.id === preferredId) ?? widgets[0];
  }, [widgets, campaign?.activeWidgetId, state.canvasTab]);
  const activeWidgetId = activeWidget?.id ?? '';

  const hostOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const postToIframe = useCallback((message: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(message, '*');
  }, []);

  const pushHostStateToIframe = useCallback(() => {
    if (!campaign || !activeWidgetId) return;
    const puppets = campaign.puppets ?? [];
    const agents = campaign.agents ?? [];
    const humanAgent = agents.find((a) => a.kind === 'human_pl');
    const primaryPuppet =
      (humanAgent?.boundPuppetId && puppets.find((p) => p.id === humanAgent.boundPuppetId)) ||
      puppets.find((p) => p.roleType === 'pc') ||
      puppets[0];

    postToIframe({
      source: 'tttrpge-host',
      type: 'state_sync',
      widgetId: activeWidgetId,
      origin: hostOrigin,
      viewerRole: state.userRole,
      // Legacy flat fields kept for 100% compatibility with existing custom widgets
      puppetId: primaryPuppet?.id || '',
      puppetName: primaryPuppet?.name || '',
      hp: primaryPuppet?.stateProjection.hp ?? 0,
      hpMax: primaryPuppet?.stateProjection.hpMax ?? 0,
      cognition: primaryPuppet?.stateProjection.cognition ?? 0,
      cognitionMax: primaryPuppet?.stateProjection.cognitionMax ?? 0,
      time: campaign.currentTime,
      location: campaign.currentLocation,
      clockProgress: campaign.clockProgress,
      // Full role-projected campaign snapshot for rich programmable widgets & preset templates
      campaign: {
        id: campaign.id,
        title: campaign.title,
        subtitle: campaign.subtitle,
        currentLocation: campaign.currentLocation,
        currentTime: campaign.currentTime,
        clockProgress: campaign.clockProgress,
        phase: campaign.phase,
        rules: campaign.rules,
        quests: campaign.quests,
        zones: campaign.zones,
        mapBoard: campaign.mapBoard,
        puppets: campaign.puppets,
        agents: campaign.agents,
        assets: campaign.assets,
        channels: campaign.channels,
        recentTableMessages: campaign.tableMessages.slice(-20),
        recentStageEntries: campaign.stageEntries.slice(-20),
        bridgeLogs: campaign.bridgeLogs.slice(0, 20),
      },
    });
  }, [campaign, activeWidgetId, hostOrigin, state.userRole, postToIframe]);

  // Ensure preset templates are loaded if not already fetched
  useEffect(() => {
    if (state.widgetTemplates.length === 0) {
      void canvasVM.loadWidgetTemplates().catch(() => {});
    }
  }, [canvasVM, state.widgetTemplates.length]);

  // Listen to Widget -> Host / Left Table / Left Stage postMessage events
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const data = event.data;
      if (!data || data.source !== 'tttrpge-widget' || typeof data.action !== 'string') return;
      const widgetId = String(data.widgetId || activeWidgetId);
      const requestId = typeof data.requestId === 'string' ? data.requestId : undefined;

      if (data.action === 'widget_ready' || data.action === 'request_state') {
        pushHostStateToIframe();
        if (requestId) {
          postToIframe({
            source: 'tttrpge-host',
            type: 'action_ack',
            requestId,
            action: data.action,
            ok: true,
          });
        }
        return;
      }

      const rawTarget = data.target;
      const target: WidgetEventTarget | undefined =
        rawTarget === 'table' ||
        rawTarget === 'stage' ||
        rawTarget === 'both' ||
        rawTarget === 'host'
          ? rawTarget
          : undefined;
      const payload = (
        data.payload && typeof data.payload === 'object' ? data.payload : {}
      ) as Record<string, unknown>;

      void canvasVM
        .handleWidgetEvent({
          action: data.action,
          target,
          payload,
          widgetId,
          requestId,
        })
        .then((ok) => {
          if (requestId) {
            postToIframe({
              source: 'tttrpge-host',
              type: 'action_ack',
              requestId,
              action: data.action,
              ok,
            });
          }
        })
        .catch((err) => {
          if (requestId) {
            postToIframe({
              source: 'tttrpge-host',
              type: 'action_ack',
              requestId,
              action: data.action,
              ok: false,
              error: String(err),
            });
          }
        });
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [canvasVM, activeWidgetId, pushHostStateToIframe, postToIframe]);

  // Push full state sync whenever campaign or active tab changes
  useEffect(() => {
    pushHostStateToIframe();
  }, [pushHostStateToIframe]);

  // Stream incremental new Table messages (Left Chat -> Right Custom Widget)
  useEffect(() => {
    const msgs = campaign?.tableMessages ?? [];
    if (msgs.length === 0) return;
    const latest = msgs[msgs.length - 1];
    if (!lastTableMsgIdRef.current) {
      lastTableMsgIdRef.current = latest.id;
      return;
    }
    if (latest.id !== lastTableMsgIdRef.current) {
      lastTableMsgIdRef.current = latest.id;
      if (activeWidgetId) {
        postToIframe({
          source: 'tttrpge-host',
          type: 'table_message',
          eventType: 'table_message',
          channel: latest.channel,
          message: latest,
        });
      }
    }
  }, [campaign?.tableMessages, activeWidgetId, postToIframe]);

  // Stream incremental new Stage entries (Left Puppet Stage -> Right Custom Widget)
  useEffect(() => {
    const entries = campaign?.stageEntries ?? [];
    if (entries.length === 0) return;
    const latest = entries[entries.length - 1];
    if (!lastStageEntryIdRef.current) {
      lastStageEntryIdRef.current = latest.id;
      return;
    }
    if (latest.id !== lastStageEntryIdRef.current) {
      lastStageEntryIdRef.current = latest.id;
      if (activeWidgetId) {
        postToIframe({
          source: 'tttrpge-host',
          type: 'stage_entry',
          eventType: 'stage_entry',
          entry: latest,
        });
      }
    }
  }, [campaign?.stageEntries, activeWidgetId, postToIframe]);

  // Forward explicit WebSocket `widget_event` dispatches (from Table, Stage, or AI Agents -> Right Widget)
  useEffect(() => {
    const ev = state.lastWidgetDispatchEvent;
    if (!ev || !activeWidgetId) return;
    if (ev.id === lastDispatchedEventIdRef.current) return;
    lastDispatchedEventIdRef.current = ev.id;
    if (ev.targetWidgetId === '*' || ev.targetWidgetId === activeWidgetId) {
      postToIframe({
        source: 'tttrpge-host',
        type: 'widget_event',
        eventType: ev.eventType,
        event: ev,
      });
    }
  }, [state.lastWidgetDispatchEvent, activeWidgetId, postToIframe]);

  // Sync code editor draft when active widget switches
  useEffect(() => {
    if (activeWidget) {
      setCodeDraft(activeWidget.html);
      setTitleDraft(activeWidget.title);
    } else {
      setCodeEditorOpen(false);
    }
  }, [activeWidget?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const preparedSrcDoc = useMemo(() => {
    if (!activeWidget) return '';
    return injectBaseHref(activeWidget.html, hostOrigin);
  }, [activeWidget, hostOrigin]);

  if (!campaign) return null;

  const isReadOnly = state.userRole === 'spectator';

  const handleSpawnSubmit = async () => {
    const trimmed = spawnDraft.trim();
    if (!trimmed || state.isBusy) return;
    setSpawnDraft('');
    setSpawnPromptOpen(false);
    await canvasVM.requestKpWidget(trimmed);
  };

  const handleInstallTemplate = async (templateId: string) => {
    if (isReadOnly || installingId) return;
    setInstallingId(templateId);
    try {
      await canvasVM.installWidgetTemplate(templateId);
      setPickerOpen(false);
    } finally {
      setInstallingId(null);
    }
  };

  const handleCreateCustomWidget = async () => {
    if (isReadOnly) return;
    const title = newWidgetTitle.trim() || '自定义画布';
    await canvasVM.createWidget({
      ...(newWidgetId.trim() ? { id: newWidgetId.trim() } : {}),
      title,
    });
    setNewWidgetTitle('');
    setNewWidgetId('');
    setNewWidgetOpen(false);
    setPickerOpen(false);
  };

  const handleSaveCode = async () => {
    if (!activeWidget || isReadOnly || savingCode) return;
    setSavingCode(true);
    try {
      await canvasVM.updateWidget(activeWidget.id, {
        title: titleDraft.trim() || activeWidget.title,
        html: codeDraft,
      });
      setCodeEditorOpen(false);
    } finally {
      setSavingCode(false);
    }
  };

  const installedTemplateIds = new Set(
    widgets.map((w) => w.templateId || w.id).filter(Boolean)
  );

  return (
    <section className="pane pane-canvas" aria-label="可编程自定义画布区">
      <header className="pane-header">
        <h2 className="pane-title">自定义画布</h2>
        <div className="canvas-header-actions">
          {!isReadOnly && (
            <>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => {
                  setPickerOpen((v) => !v);
                  setSpawnPromptOpen(false);
                }}
                title="从预制模板挂载标签页，或新建空白可编程自定义画布"
              >
                <Plus size={14} />
                模板 / 新建
              </button>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => {
                  setSpawnPromptOpen((v) => !v);
                  setPickerOpen(false);
                }}
                title="向 KP 下达指令，现场热生成一段可交互 HTML/JS 画布并直接注册为标签页"
              >
                <Sparkles size={14} />
                KP 热生成
              </button>
            </>
          )}
        </div>
      </header>

      {/* Quick KP Hot-Generate Bar */}
      {spawnPromptOpen && (
        <div className="canvas-inline-bar">
          <input
            type="text"
            className="composer-textarea"
            style={{ minHeight: 32, padding: '5px 9px', fontSize: 12.5, flex: 1 }}
            placeholder="描述想让 KP 热生成的画布组件（如：密码锁破译器 / 线索关联图 / 战斗先攻表）..."
            value={spawnDraft}
            onChange={(e) => setSpawnDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleSpawnSubmit();
              } else if (e.key === 'Escape') {
                setSpawnPromptOpen(false);
              }
            }}
            autoFocus
          />
          <button
            type="button"
            className="btn-primary"
            style={{ padding: '6px 10px', fontSize: 12 }}
            disabled={!spawnDraft.trim() || state.isBusy}
            onClick={() => void handleSpawnSubmit()}
          >
            <Send size={12} />
            生成
          </button>
          <button
            type="button"
            className="btn-text"
            onClick={() => setSpawnPromptOpen(false)}
            aria-label="关闭组件生成栏"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Preset Template & Blank Canvas Picker Drawer */}
      {pickerOpen && (
        <div className="canvas-template-drawer" role="region" aria-label="预制模板与新建自定义画布">
          <div className="canvas-template-drawer-head">
            <span className="canvas-template-drawer-title">
              <LayoutGrid size={14} />
              预制模板库（点击即注册为右侧标签页）
            </span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button
                type="button"
                className="btn-text bridge-link"
                onClick={() => setNewWidgetOpen((v) => !v)}
              >
                <Code2 size={13} />
                {newWidgetOpen ? '收起空白新建' : '空白 HTML 画布'}
              </button>
              <button
                type="button"
                className="btn-text"
                onClick={() => setPickerOpen(false)}
                aria-label="关闭模板库"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {newWidgetOpen && (
            <div className="canvas-new-form">
              <input
                type="text"
                className="composer-textarea"
                style={{ minHeight: 32, padding: '5px 8px', fontSize: 12.5, flex: 1 }}
                placeholder="标签标题（如：线索板 / 先攻表）"
                value={newWidgetTitle}
                onChange={(e) => setNewWidgetTitle(e.target.value)}
              />
              <input
                type="text"
                className="composer-textarea"
                style={{ minHeight: 32, padding: '5px 8px', fontSize: 12.5, width: 130 }}
                placeholder="英文 ID（可选）"
                value={newWidgetId}
                onChange={(e) => setNewWidgetId(e.target.value)}
              />
              <button
                type="button"
                className="btn-primary"
                style={{ padding: '6px 10px', fontSize: 12 }}
                onClick={() => void handleCreateCustomWidget()}
              >
                创建标签
              </button>
            </div>
          )}

          <div className="canvas-template-grid">
            {state.widgetTemplates.map((tpl) => {
              const isMounted = installedTemplateIds.has(tpl.id) || installedTemplateIds.has(tpl.defaultWidgetId);
              return (
                <button
                  key={tpl.id}
                  type="button"
                  className={`canvas-template-card ${isMounted ? 'is-mounted' : ''}`}
                  disabled={installingId === tpl.id}
                  onClick={() => void handleInstallTemplate(tpl.id)}
                >
                  <div className="canvas-template-card-head">
                    <span className="canvas-template-card-icon">
                      {renderTemplateIcon(tpl.icon)}
                    </span>
                    <span className="canvas-template-card-title">{tpl.title}</span>
                    {isMounted && <span className="canvas-template-badge">已挂载</span>}
                  </div>
                  <span className="canvas-template-card-desc">{tpl.description}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Dynamic Programmable Tab Bar — every registered widget is directly a tab! */}
      {widgets.length > 0 && (
        <div className="canvas-tabs" role="tablist" aria-label="已注册自定义画布标签页">
          {widgets.map((w) => {
            const isActive = w.id === activeWidget?.id;
            return (
              <div
                key={w.id}
                className={`canvas-tab-item ${isActive ? 'is-active' : ''}`}
              >
                <button
                  type="button"
                  role="tab"
                  className="canvas-tab"
                  aria-selected={isActive}
                  onClick={() => void canvasVM.selectWidget(w.id)}
                  title={`${w.title} (widgets/${w.id}.html)`}
                >
                  {w.title}
                </button>
                {!isReadOnly && (
                  <button
                    type="button"
                    className="canvas-tab-close"
                    aria-label={`关闭画布标签 ${w.title}`}
                    title={`关闭并移除「${w.title}」`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void canvasVM.deleteWidget(w.id);
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}
          {!isReadOnly && (
            <button
              type="button"
              className="canvas-tab-add"
              onClick={() => setPickerOpen((v) => !v)}
              title="添加预制模板或新建自定义画布标签页"
              aria-label="添加画布标签页"
            >
              <Plus size={14} />
            </button>
          )}
        </div>
      )}

      {/* Main Canvas Body: Completely Blank Programmable Area OR Active Registered Widget Tab */}
      {!activeWidget ? (
        <div className="pane-scroll">
          <div className="canvas-blank-stage">
            <div className="canvas-blank-hero">
              <div className="canvas-blank-icon">
                <LayoutGrid size={22} />
              </div>
              <h3 className="canvas-blank-title">空白可编程自定义画布区</h3>
              <p className="canvas-blank-desc">
                右侧画板默认完全留空，不再硬编码固定模块。你可以按需安装预制模板、编写自定义 HTML/JS 组件，或让 KP 现场热生成并自动注册为顶部标签页，且支持与左侧聊天区、人偶舞台区的双向实时事件通信。
              </p>
              {!isReadOnly && (
                <div className="canvas-blank-cta">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => setPickerOpen(true)}
                  >
                    <Plus size={14} />
                    打开预制模板库
                  </button>
                  <button
                    type="button"
                    className="btn-quiet"
                    onClick={() => void handleInstallTemplate('blank-canvas')}
                  >
                    <Code2 size={14} />
                    新建空白自定义画布
                  </button>
                  <button
                    type="button"
                    className="btn-quiet"
                    onClick={() => setSpawnPromptOpen(true)}
                  >
                    <Sparkles size={14} />
                    让 KP 热生成组件
                  </button>
                </div>
              )}
            </div>

            {!isReadOnly && state.widgetTemplates.length > 0 && (
              <div className="canvas-blank-presets">
                <div className="canvas-blank-presets-label">快速挂载预制模板</div>
                <div className="canvas-template-grid">
                  {state.widgetTemplates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className="canvas-template-card"
                      disabled={installingId === tpl.id}
                      onClick={() => void handleInstallTemplate(tpl.id)}
                    >
                      <div className="canvas-template-card-head">
                        <span className="canvas-template-card-icon">
                          {renderTemplateIcon(tpl.icon)}
                        </span>
                        <span className="canvas-template-card-title">{tpl.title}</span>
                      </div>
                      <span className="canvas-template-card-desc">{tpl.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="canvas-widget-host">
          <div className="canvas-widget-subbar">
            <span className="canvas-widget-meta" title={activeWidget.description}>
              <code>widgets/{activeWidget.id}.html</code> · {activeWidget.author}
            </span>
            <div className="canvas-widget-actions">
              <button
                type="button"
                className="btn-text"
                onClick={pushHostStateToIframe}
                title="立即向当前画布重新同步完整战役状态"
              >
                <RefreshCw size={12} />
                同步
              </button>
              {!isReadOnly && (
                <button
                  type="button"
                  className={`btn-text ${codeEditorOpen ? 'bridge-link' : ''}`}
                  onClick={() => {
                    setCodeDraft(activeWidget.html);
                    setTitleDraft(activeWidget.title);
                    setCodeEditorOpen((v) => !v);
                  }}
                  title="查看或直接编辑该标签页的 HTML/JS 源码（保存即落盘热重载）"
                >
                  <Code2 size={12} />
                  {codeEditorOpen ? '返回视图' : '源码'}
                </button>
              )}
              <button
                type="button"
                className={`btn-text ${bridgePanelOpen ? 'bridge-link' : ''}`}
                onClick={() => setBridgePanelOpen((v) => !v)}
                title="查看右侧自定义区 ↔ 左侧聊天区/人偶区的双向事件通信日志"
              >
                <Activity size={12} />
                事件 ({campaign.bridgeLogs.length})
              </button>
            </div>
          </div>

          {codeEditorOpen ? (
            <div className="canvas-code-editor">
              <div className="canvas-code-editor-bar">
                <input
                  type="text"
                  className="composer-textarea"
                  style={{ minHeight: 30, padding: '4px 8px', fontSize: 12.5, flex: 1 }}
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  placeholder="标签页标题"
                />
                <button
                  type="button"
                  className="btn-primary"
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  disabled={savingCode}
                  onClick={() => void handleSaveCode()}
                >
                  <Save size={12} />
                  {savingCode ? '保存中...' : '保存并热更新'}
                </button>
              </div>
              <textarea
                className="canvas-code-textarea"
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
                spellCheck={false}
                aria-label="自定义画布 HTML 源码编辑"
              />
            </div>
          ) : (
            <iframe
              ref={iframeRef}
              key={activeWidget.id}
              title={activeWidget.title}
              className="canvas-widget-iframe"
              sandbox="allow-scripts"
              srcDoc={preparedSrcDoc}
              onLoad={pushHostStateToIframe}
            />
          )}

          {bridgePanelOpen && (
            <div className="canvas-bridge-drawer">
              <div className="canvas-bridge-drawer-head">
                <span className="bridge-log-title">
                  双向事件总线日志（自定义区 ↔ 聊天区 / 人偶区）
                </span>
                <button
                  type="button"
                  className="btn-text"
                  onClick={() => setBridgePanelOpen(false)}
                  aria-label="关闭事件日志"
                >
                  <X size={12} />
                </button>
              </div>
              <div className="canvas-bridge-drawer-list">
                {campaign.bridgeLogs.length === 0 ? (
                  <div className="bridge-log-entry">
                    暂无事件记录。在画布中触发交互，或在左侧聊天区/人偶区点击「推往画布」即可观察双向事件流。
                  </div>
                ) : (
                  campaign.bridgeLogs.slice(0, 12).map((item) => (
                    <div key={item.id} className="bridge-log-entry tabular">
                      [{item.time}]{' '}
                      {item.direction === 'widget_to_host' ? '画布 → 左侧' : '左侧 → 画布'}：
                      {item.summary}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
