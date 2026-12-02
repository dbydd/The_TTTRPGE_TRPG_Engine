import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckSquare, RefreshCw, Send, Shirt, Sparkles, Square, X } from 'lucide-react';
import {
  deriveCanvasViewState,
  useAppSelector,
  useCanvasViewModel,
  useWorkspaceViewModel,
} from '../viewmodels';

export const CanvasPane: React.FC = () => {
  const canvasVM = useCanvasViewModel();
  const workspaceVM = useWorkspaceViewModel();
  const state = useAppSelector((s) => ({
    campaign: s.campaign,
    canvasTab: s.canvasTab,
    userRole: s.userRole,
    selectedZoneId: s.selectedZoneId,
    isBusy: s.isBusy,
  }));

  const [selectedRuleId, setSelectedRuleId] = useState<string>('');
  const [spawnPromptOpen, setSpawnPromptOpen] = useState(false);
  const [spawnDraft, setSpawnDraft] = useState('');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const activeWidgetId = state.campaign?.activeWidgetId ?? '';
  const puppets = state.campaign?.puppets ?? [];
  const agents = state.campaign?.agents ?? [];
  const currentTime = state.campaign?.currentTime ?? '';
  const currentLocation = state.campaign?.currentLocation ?? '';
  const clockProgress = state.campaign?.clockProgress ?? 0;

  const pushHostStateToIframe = useCallback(() => {
    const humanAgent = agents.find((a) => a.kind === 'human_pl');
    const primaryPuppet =
      (humanAgent?.boundPuppetId && puppets.find((p) => p.id === humanAgent.boundPuppetId)) ||
      puppets.find((p) => p.roleType === 'pc') ||
      puppets[0];
    if (iframeRef.current?.contentWindow && primaryPuppet) {
      iframeRef.current.contentWindow.postMessage(
        {
          source: 'tttrpge-host',
          type: 'state_sync',
          puppetId: primaryPuppet.id,
          puppetName: primaryPuppet.name,
          hp: primaryPuppet.stateProjection.hp,
          hpMax: primaryPuppet.stateProjection.hpMax,
          cognition: primaryPuppet.stateProjection.cognition,
          cognitionMax: primaryPuppet.stateProjection.cognitionMax,
          time: currentTime,
          location: currentLocation,
          clockProgress,
        },
        '*'
      );
    }
  }, [agents, puppets, currentTime, currentLocation, clockProgress]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const data = event.data;
      if (data && data.source === 'tttrpge-widget' && typeof data.action === 'string') {
        void canvasVM.handleWidgetEvent({
          action: data.action,
          payload: (data.payload && typeof data.payload === 'object' ? data.payload : {}) as Record<
            string,
            unknown
          >,
          widgetId: String(data.widgetId || activeWidgetId),
        });
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [canvasVM, activeWidgetId]);

  useEffect(() => {
    pushHostStateToIframe();
  }, [pushHostStateToIframe, activeWidgetId]);

  const mapViewBox = useMemo(() => {
    const zs = state.campaign?.zones || [];
    if (zs.length === 0) return '0 0 432 268';
    const minX = Math.min(0, ...zs.map((z) => z.x - 16));
    const minY = Math.min(0, ...zs.map((z) => z.y - 16));
    const maxX = Math.max(432, ...zs.map((z) => z.x + z.w + 16));
    const maxY = Math.max(268, ...zs.map((z) => z.y + z.h + 16));
    return `${minX} ${minY} ${maxX - minX} ${maxY - minY}`;
  }, [state.campaign?.zones]);

  if (!state.campaign) return null;

  const { campaign, canvasTab: activeTab, isBusy } = state;
  const { selectedZone, activeWidget, pcPuppets, visibleQuests } = deriveCanvasViewState(state);
  const effectiveSelectedRuleId =
    selectedRuleId && campaign.rules.some((r) => r.id === selectedRuleId)
      ? selectedRuleId
      : campaign.rules.find((r) => r.flagged)?.id || campaign.rules[0]?.id || '';

  const handleSpawnSubmit = async () => {
    const trimmed = spawnDraft.trim();
    if (!trimmed || isBusy) return;
    setSpawnDraft('');
    setSpawnPromptOpen(false);
    await canvasVM.requestKpWidget(trimmed);
  };

  return (
    <section className="pane pane-canvas" aria-label="动态组件画布区">
      <header className="pane-header">
        <h2 className="pane-title">动态桌面画布</h2>
        <button
          type="button"
          className="btn-quiet"
          onClick={() => setSpawnPromptOpen((v) => !v)}
          title="向 KP 下达指令，现场热生成一段可交互 HTML/JS 沙箱小组件"
        >
          <Sparkles size={14} />
          KP 热生成组件
        </button>
      </header>

      {spawnPromptOpen && (
        <div
          style={{
            padding: '8px 12px',
            borderBottom: '1px solid var(--border-subtle)',
            background: 'rgba(223, 161, 43, 0.06)',
            display: 'flex',
            gap: 6,
            alignItems: 'center',
          }}
        >
          <input
            type="text"
            className="composer-textarea"
            style={{ minHeight: 32, padding: '5px 9px', fontSize: 12.5, flex: 1 }}
            placeholder="描述想让 KP 热生成的沙箱组件（如：密码锁破译器 / 线索关联图 / 倒计时仪）..."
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
            disabled={!spawnDraft.trim() || isBusy}
            onClick={() => void handleSpawnSubmit()}
          >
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

      <div className="canvas-tabs" role="tablist" aria-label="动态桌面组件切换">
        {(
          [
            ['rules', '规则手账'],
            ['quests', '任务卡'],
            ['map', '探索地图'],
            ['status', '状态与换装'],
            ['sandbox', '可编程沙箱'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="canvas-tab"
            aria-selected={activeTab === id}
            onClick={() => canvasVM.setActiveTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="pane-scroll">
        <div className="canvas-body">
          {activeTab === 'rules' && (
            <div>
              <div className="rule-sheet-header">
                <h3 className="rule-sheet-title">{campaign.title} · 规则与线索手账</h3>
                <p className="rule-sheet-sub">
                  点击条款排查矛盾或标记存疑，支持经由 Widget Bridge 直接发往桌边质询 KP
                </p>
              </div>
              {campaign.rules.length === 0 ? (
                <p className="rule-sheet-sub">
                  当前团本暂无规则条款，可编辑 handouts/rules.json 或让 KP 动态写入。
                </p>
              ) : (
                <ol className="rule-list">
                  {campaign.rules.map((rule) => {
                    const isSelected = effectiveSelectedRuleId === rule.id;
                    return (
                      <li
                        key={rule.id}
                        className={`rule-item ${rule.flagged ? 'is-anomaly' : ''} ${
                          isSelected ? 'is-selected' : ''
                        }`}
                        onClick={() => setSelectedRuleId(rule.id)}
                      >
                      <p className="rule-item-text">
                        <strong>{rule.clauseNo}：</strong>
                        {rule.text}
                      </p>
                      {rule.anomalyNote && (
                        <div className="rule-item-note">{rule.anomalyNote}</div>
                      )}
                      {isSelected && (
                        <div className="rule-item-actions">
                          <button
                            type="button"
                            className="btn-text"
                            onClick={(e) => {
                              e.stopPropagation();
                              void canvasVM.toggleRuleFlag(rule.id);
                            }}
                          >
                            {rule.flagged ? '取消异常标红' : '标记为矛盾条款'}
                          </button>
                          <button
                            type="button"
                            className="btn-text bridge-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              void canvasVM.questionRule(rule);
                            }}
                          >
                            <Send size={13} />
                            发至桌边质询 KP
                          </button>
                        </div>
                      )}
                    </li>
                  );
                  })}
                </ol>
              )}
            </div>
          )}

          {activeTab === 'quests' && (
            <div className="quest-list">
              {visibleQuests.length === 0 && (
                <p className="rule-sheet-sub">
                  当前暂无公开任务卡，KP 可直接编辑或写入 quests/*.json 热同步任务目标。
                </p>
              )}
              {visibleQuests.map((q) => (
                <article key={q.id} className="quest-block">
                  {q.artUrl && (
                    <img className="quest-cover" src={q.artUrl} alt={q.title} />
                  )}
                  <div className="quest-head">
                    <h3 className="quest-title">{q.title}</h3>
                    <span
                      className={`quest-kind ${q.status === 'completed' ? 'is-completed' : ''}`}
                    >
                      {q.status === 'completed'
                        ? '已完成'
                        : q.kind === 'main'
                          ? '主线任务'
                          : q.kind === 'secret'
                            ? '私密任务'
                            : '支线调查'}
                    </span>
                  </div>
                  <p className="quest-summary">{q.summary}</p>
                  <ul className="quest-objectives">
                    {q.objectives.map((obj) => (
                      <li key={obj.id}>
                        <button
                          type="button"
                          className={`quest-obj-btn ${obj.done ? 'is-done' : ''}`}
                          onClick={() => void canvasVM.toggleQuestObjective(q.id, obj.id)}
                        >
                          {obj.done ? (
                            <CheckSquare
                              size={16}
                              color="#57bc85"
                              style={{ flexShrink: 0, marginTop: 3 }}
                            />
                          ) : (
                            <Square
                              size={16}
                              color="#91a69d"
                              style={{ flexShrink: 0, marginTop: 3 }}
                            />
                          )}
                          <span>{obj.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          )}

          {activeTab === 'map' && !selectedZone && (
            <p className="rule-sheet-sub">
              当前团本尚未配置探索区域节点，可编辑 map/zones.json 或让 KP 写入地图坐标。
            </p>
          )}

          {activeTab === 'map' && selectedZone && (
            <div className="stage-map-wrap">
              <svg
                className="stage-map-svg"
                viewBox={mapViewBox}
                role="img"
                aria-label="区域探索平面图"
              >
                {campaign.zones.slice(1).map((z, idx) => {
                  const prev = campaign.zones[idx];
                  const x1 = prev.x + prev.w / 2;
                  const y1 = prev.y + prev.h / 2;
                  const x2 = z.x + z.w / 2;
                  const y2 = z.y + z.h / 2;
                  return (
                    <line
                      key={`link-${prev.id}-${z.id}`}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="rgba(218, 232, 224, 0.2)"
                      strokeWidth="1.5"
                      strokeDasharray="4 4"
                    />
                  );
                })}

                {campaign.zones.map((z) => {
                  const isSelected = z.id === selectedZone.id;
                  const fill =
                    z.status === 'current'
                      ? 'rgba(223, 161, 43, 0.16)'
                      : z.status === 'hazard'
                        ? 'rgba(226, 92, 92, 0.16)'
                        : z.status === 'explored'
                          ? 'rgba(68, 181, 173, 0.12)'
                          : 'rgba(25, 36, 32, 0.72)';
                  const stroke = isSelected
                    ? '#edf3ef'
                    : z.status === 'current'
                      ? '#dfa12b'
                      : z.status === 'hazard'
                        ? '#e25c5c'
                        : 'rgba(218, 232, 224, 0.24)';

                  return (
                    <g
                      key={z.id}
                      onClick={() => canvasVM.selectZone(z.id)}
                      style={{ cursor: 'pointer' }}
                    >
                      <rect
                        x={z.x}
                        y={z.y}
                        width={z.w}
                        height={z.h}
                        rx={4}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={isSelected ? 2 : 1.2}
                      />
                      <text x={z.x + 10} y={z.y + 24} fill="#edf3ef" fontSize="13" fontWeight="600">
                        {z.name.replace('（当前位置）', '')}
                      </text>
                      <text
                        x={z.x + 10}
                        y={z.y + 44}
                        fill={
                          z.status === 'current'
                            ? '#dfa12b'
                            : z.status === 'hazard'
                              ? '#e25c5c'
                              : '#91a69d'
                        }
                        fontSize="13"
                      >
                        {z.status === 'current'
                          ? '小队在此'
                          : z.status === 'hazard'
                            ? '高危异常'
                            : z.status === 'explored'
                              ? '已探明'
                              : '迷雾未探'}
                      </text>
                    </g>
                  );
                })}
              </svg>

              <div className="map-zone-detail">
                <h3 className="map-zone-title">{selectedZone.name}</h3>
                <p className="map-zone-desc">{selectedZone.summary}</p>
                <p className="rule-sheet-sub">{selectedZone.rulesHint}</p>
                <div>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void canvasVM.moveOrInspectZone(selectedZone)}
                  >
                    通过地图向桌边提议前往 / 侦查此处
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'status' && (
            <div>
              <div className="clock-block">
                <div className="clock-row">
                  <span className="pc-stat-name">剧情进度时钟</span>
                  <span className="stage-speaker-meta tabular">
                    当前 {campaign.currentTime} · 进度 {campaign.clockProgress}/6
                  </span>
                </div>
                <div className="clock-segments" aria-label={`时间进度 ${campaign.clockProgress} / 6`}>
                  {Array.from({ length: 6 }).map((_, idx) => (
                    <div
                      key={idx}
                      className={`clock-seg ${
                        idx < campaign.clockProgress
                          ? campaign.clockProgress >= 5
                            ? 'is-danger'
                            : 'is-filled'
                          : ''
                      }`}
                    />
                  ))}
                </div>
                <span className="rule-sheet-sub">
                  当前场景：{campaign.currentLocation}（由 KP 叙事与沙箱事件实时推进）
                </span>
              </div>

              {pcPuppets.map((pc) => {
                const sp = pc.stateProjection;
                const hpPct = Math.round((sp.hp / sp.hpMax) * 100);
                const cogPct = Math.round((sp.cognition / sp.cognitionMax) * 100);
                const activeOutfit = pc.outfits.find((o) => o.id === pc.activeOutfitId);
                return (
                  <div key={pc.id} className="pc-stat-row">
                    <div className="stage-entry-row">
                      <img className="avatar-img avatar-md" src={pc.avatarUrl} alt={pc.name} />
                      <div className="stage-entry-main">
                        <div className="pc-stat-head">
                          <span className="pc-stat-name">{pc.name}</span>
                          <button
                            type="button"
                            className="btn-text bridge-link"
                            onClick={() => workspaceVM.inspectPuppet(pc.id)}
                          >
                            <Shirt size={13} />
                            三视图与换装
                          </button>
                        </div>
                        <span className="pc-stat-owner">
                          当前服装：{activeOutfit?.name || '默认'} · {pc.ownerDisplayName}
                        </span>
                      </div>
                    </div>

                    <div className="meter-grid">
                      <div className="meter-item">
                        <div className="meter-label-row tabular">
                          <span>体力</span>
                          <span>
                            {sp.hp}/{sp.hpMax}
                          </span>
                        </div>
                        <div className="meter-track">
                          <div
                            className={`meter-fill ${hpPct < 45 ? 'is-low' : ''}`}
                            style={{ width: `${hpPct}%` }}
                          />
                        </div>
                      </div>
                      <div className="meter-item">
                        <div className="meter-label-row tabular">
                          <span>认知稳定</span>
                          <span>
                            {sp.cognition}/{sp.cognitionMax}
                          </span>
                        </div>
                        <div className="meter-track">
                          <div
                            className={`meter-fill is-cognition ${cogPct < 55 ? 'is-low' : ''}`}
                            style={{ width: `${cogPct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="pc-inventory">状态：{sp.condition}</div>
                    <div className="pc-inventory">持物：{sp.inventory.join(' · ')}</div>
                    {sp.skills && Object.keys(sp.skills).length > 0 && (
                      <div className="pc-inventory tabular">
                        技能：
                        {Object.entries(sp.skills)
                          .map(([k, v]) => `${k} ${v}`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {activeTab === 'sandbox' && !activeWidget && (
            <p className="rule-sheet-sub">
              当前暂无挂载的沙箱组件，点右上角「KP 热生成组件」即可让 KP 现场编写并挂载交互面板。
            </p>
          )}

          {activeTab === 'sandbox' && activeWidget && (
            <div className="stage-map-wrap">
              <div className="sandbox-toolbar">
                <select
                  className="sandbox-select"
                  value={activeWidget.id}
                  onChange={(e) => canvasVM.selectWidget(e.target.value)}
                  aria-label="选择已挂载的沙箱组件"
                >
                  {campaign.widgets.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.title}
                    </option>
                  ))}
                </select>
                {campaign.widgets.length > 1 && (
                  <button
                    type="button"
                    className="btn-text"
                    onClick={() => void canvasVM.cycleWidget()}
                    title="轮换到下一个已挂载组件"
                  >
                    <RefreshCw size={12} />
                    切换
                  </button>
                )}
                <span className="rule-sheet-sub">{activeWidget.author}</span>
              </div>

              <p className="rule-sheet-sub" style={{ margin: 0 }}>
                {activeWidget.description}
              </p>

              <iframe
                ref={iframeRef}
                key={activeWidget.id}
                title={activeWidget.title}
                className="sandbox-frame"
                sandbox="allow-scripts"
                srcDoc={activeWidget.html}
                onLoad={pushHostStateToIframe}
              />

              <div className="bridge-log">
                <h3 className="bridge-log-title">Widget Bridge 双向通信日志 (postMessage)</h3>
                {campaign.bridgeLogs.length === 0 ? (
                  <div className="bridge-log-entry">
                    在上方沙箱组件内拖动滑块或点击按钮，即可观察事件回传至宿主与 KP Agent
                  </div>
                ) : (
                  campaign.bridgeLogs.slice(0, 4).map((item) => (
                    <div key={item.id} className="bridge-log-entry tabular">
                      [{item.time}]{' '}
                      {item.direction === 'widget_to_host' ? '组件 → 宿主' : '宿主 → 组件'}：
                      {item.summary}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
