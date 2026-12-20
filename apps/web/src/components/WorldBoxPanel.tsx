import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Compass,
  Crown,
  Download,
  Eye,
  EyeOff,
  Flame,
  FolderOpen,
  Globe,
  Hammer,
  History,
  Layers,
  MapPin,
  Pause,
  Play,
  Plug,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Swords,
  Unplug,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  useAppSelector,
  useWorldBoxSelector,
  useWorldBoxViewModel,
  type WorldBoxSection,
} from '../viewmodels';
import type {
  WorldBoxEffectiveLandmark,
  WorldBoxEffectiveRegion,
  WorldBoxFogBindingView,
  WorldBoxFogLandmarkView,
  WorldBoxFogRegionView,
  WorldBoxFogView,
  WorldBoxKpView,
  WorldBoxMapOpsPayload,
  WorldBoxTerrainOp,
  WorldBoxVisibility,
} from '../types/trpg';

const DEFAULT_BLUEPRINT_PATH = 'worldbox/blueprint.json';

const TILE_PALETTE: Record<string, string> = {
  deep_ocean: '#0d2238',
  close_ocean: '#153a5a',
  shallow_waters: '#236385',
  sand: '#c9b37d',
  soil_low: '#5c814b',
  soil_high: '#496e3b',
  hills: '#6d7569',
  mountains: '#8a9198',
  summit: '#cfd8de',
  lava0: '#e05324',
  lava1: '#ee6e2f',
  lava2: '#f6933a',
  lava3: '#f7b94b',
};

const TOP_PALETTE: Record<string, string> = {
  grass_low: '#5f904c',
  grass_high: '#4c7b3d',
  swamp_low: '#3f6250',
  swamp_high: '#355444',
  snow_low: '#c8d6df',
  snow_high: '#dde8ef',
  snow_hills: '#cad7df',
  snow_block: '#e5eef4',
  permafrost_low: '#7c9aa8',
  permafrost_high: '#94b0be',
  desert_low: '#d5b97d',
  desert_high: '#c8a767',
  savanna_low: '#a89a4d',
  savanna_high: '#968740',
  jungle_low: '#2e6b3e',
  jungle_high: '#255933',
  infernal_low: '#83372c',
  infernal_high: '#6d2a22',
  wasteland_low: '#6e6559',
  wasteland_high: '#5c5449',
  road: '#a5957b',
};

function resolveOpColor(op: WorldBoxTerrainOp): string {
  if (op.topId && TOP_PALETTE[op.topId]) return TOP_PALETTE[op.topId];
  if (op.tile && TILE_PALETTE[op.tile]) return TILE_PALETTE[op.tile];
  if (op.topId) {
    if (op.topId.includes('snow') || op.topId.includes('ice')) return '#d3e1ea';
    if (op.topId.includes('swamp')) return '#3f6250';
    if (op.topId.includes('desert') || op.topId.includes('sand')) return '#cfa86b';
    if (op.topId.includes('road')) return '#a5957b';
    if (op.topId.includes('infernal') || op.topId.includes('lava')) return '#8f3425';
    return '#4b7e47';
  }
  return '#35584a';
}

function visibilityLabel(v: WorldBoxVisibility): { text: string; tone: string } {
  if (v === 'public') return { text: '公开', tone: 'is-safe' };
  if (v === 'discovered') return { text: '探索可见', tone: 'is-info' };
  return { text: 'KP 隐藏', tone: 'is-danger' };
}

interface SandtableMapCanvasProps {
  mapOps: WorldBoxMapOpsPayload | null;
  width: number;
  height: number;
  regions: Array<WorldBoxEffectiveRegion | WorldBoxFogRegionView>;
  landmarks: Array<WorldBoxEffectiveLandmark | WorldBoxFogLandmarkView>;
  bindings: Array<{
    bindingId: string;
    displayName: string;
    lastKnownCoord?: { x: number; y: number };
    spotlightLocked: boolean;
  }>;
  fogMode: boolean;
  selectedCoord: { x: number; y: number } | null;
  selectedRegionId: string | null;
  onSelectCoord?: (coord: { x: number; y: number }) => void;
  onSelectRegion?: (regionId: string | null) => void;
}

/**
 * High-speed HTML5 2D canvas renderer for 256x256 WorldBox blueprints (handles ~5,000 terrain discs
 * via offscreen terrain memoization, bottom-left origin +y North, half-open region overlays,
 * landmark pins, bound NPC markers, and Fog-of-War shroud for players).
 */
const SandtableMapCanvas: React.FC<SandtableMapCanvasProps> = ({
  mapOps,
  width,
  height,
  regions,
  landmarks,
  bindings,
  fogMode,
  selectedCoord,
  selectedRegionId,
  onSelectCoord,
  onSelectRegion,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const terrainBufferRef = useRef<{ revision: string | null; canvas: HTMLCanvasElement } | null>(
    null
  );

  const mapW = Math.max(1, mapOps?.width || width || 256);
  const mapH = Math.max(1, mapOps?.height || height || 256);

  // Rasterize terrain discs into offscreen canvas ONLY when revision changes
  useEffect(() => {
    const rev = mapOps?.revision ?? `empty:${mapW}x${mapH}`;
    if (terrainBufferRef.current?.revision === rev) return;

    const off = document.createElement('canvas');
    off.width = mapW;
    off.height = mapH;
    const ctx = off.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = TILE_PALETTE.deep_ocean;
    ctx.fillRect(0, 0, mapW, mapH);

    if (mapOps?.ops && mapOps.ops.length > 0) {
      for (const op of mapOps.ops) {
        const cx = op.x;
        // Bottom-left origin (+y north) -> canvas top-left (+y south)
        const cy = mapH - 1 - op.y;
        ctx.fillStyle = resolveOpColor(op);
        if (op.r <= 0) {
          ctx.fillRect(cx, cy, 1, 1);
        } else {
          ctx.beginPath();
          ctx.arc(cx + 0.5, cy + 0.5, op.r + 0.35, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    terrainBufferRef.current = { revision: rev, canvas: off };
  }, [mapOps, mapW, mapH]);

  // Composite base terrain + fog shroud + regions + landmarks + bindings + selected crosshair
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const renderSize = 512;
    if (canvas.width !== renderSize || canvas.height !== renderSize) {
      canvas.width = renderSize;
      canvas.height = renderSize;
    }

    const scaleX = renderSize / mapW;
    const scaleY = renderSize / mapH;

    ctx.clearRect(0, 0, renderSize, renderSize);
    ctx.imageSmoothingEnabled = false;
    if (terrainBufferRef.current) {
      ctx.drawImage(terrainBufferRef.current.canvas, 0, 0, renderSize, renderSize);
    } else {
      ctx.fillStyle = TILE_PALETTE.deep_ocean;
      ctx.fillRect(0, 0, renderSize, renderSize);
    }

    // Subtle War Fog vignette in player view
    if (fogMode) {
      ctx.fillStyle = 'rgba(7, 13, 21, 0.34)';
      ctx.fillRect(0, 0, renderSize, renderSize);
    }

    // Draw half-open regions [x, x+w) x [y, y+h)
    for (const r of regions) {
      const rx = r.rect.x * scaleX;
      const ry = (mapH - (r.rect.y + r.rect.h)) * scaleY;
      const rw = r.rect.w * scaleX;
      const rh = r.rect.h * scaleY;
      const isSelected = selectedRegionId === r.id;
      const isSecret = 'visibility' in r && r.visibility === 'kp_only';

      if (fogMode && terrainBufferRef.current) {
        // Punch through fog shroud on visible regions
        ctx.save();
        ctx.beginPath();
        ctx.rect(rx, ry, rw, rh);
        ctx.clip();
        ctx.drawImage(terrainBufferRef.current.canvas, 0, 0, renderSize, renderSize);
        ctx.restore();
      }

      ctx.strokeStyle = isSelected
        ? '#f4c76b'
        : isSecret
          ? 'rgba(240, 108, 108, 0.75)'
          : r.kind === 'province'
            ? 'rgba(244, 199, 107, 0.45)'
            : 'rgba(122, 218, 207, 0.55)';
      ctx.lineWidth = isSelected ? 2 : 1;
      ctx.setLineDash(isSecret ? [4, 3] : r.kind === 'province' ? [3, 3] : []);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);

      if (r.kind === 'province' || r.kind === 'abyss' || isSelected) {
        ctx.font = isSelected ? '600 12px -apple-system, sans-serif' : '500 11px -apple-system, sans-serif';
        ctx.fillStyle = 'rgba(8, 14, 22, 0.72)';
        const textW = ctx.measureText(r.name).width;
        ctx.fillRect(rx + 3, ry + 3, textW + 8, 16);
        ctx.fillStyle = isSelected ? '#fde49e' : '#e4eef2';
        ctx.fillText(r.name, rx + 7, ry + 15);
      }
    }

    // Draw landmarks
    for (const lm of landmarks) {
      const lx = (lm.x + 0.5) * scaleX;
      const ly = (mapH - 1 - lm.y + 0.5) * scaleY;
      const isSecret = 'visibility' in lm && lm.visibility === 'kp_only';
      ctx.beginPath();
      ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = isSecret ? '#f06c6c' : '#7adacf';
      ctx.fill();
      ctx.strokeStyle = '#091118';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Draw bound NPCs
    for (const b of bindings) {
      if (!b.lastKnownCoord) continue;
      const bx = (b.lastKnownCoord.x + 0.5) * scaleX;
      const by = (mapH - 1 - b.lastKnownCoord.y + 0.5) * scaleY;
      ctx.beginPath();
      ctx.arc(bx, by, b.spotlightLocked ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = b.spotlightLocked ? '#f4c76b' : '#b89cff';
      ctx.fill();
      ctx.strokeStyle = '#091118';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    // Selected coordinate crosshair
    if (selectedCoord) {
      const sx = (selectedCoord.x + 0.5) * scaleX;
      const sy = (mapH - 1 - selectedCoord.y + 0.5) * scaleY;
      ctx.strokeStyle = '#f4c76b';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(sx - 8, sy);
      ctx.lineTo(sx + 8, sy);
      ctx.moveTo(sx, sy - 8);
      ctx.lineTo(sx, sy + 8);
      ctx.stroke();
    }
  }, [mapOps, mapW, mapH, regions, landmarks, bindings, fogMode, selectedCoord, selectedRegionId]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const gx = Math.max(0, Math.min(mapW - 1, Math.floor(nx * mapW)));
    const gy = Math.max(0, Math.min(mapH - 1, mapH - 1 - Math.floor(ny * mapH)));
    onSelectCoord?.({ x: gx, y: gy });

    // Pick smallest region containing (gx, gy)
    let hitId: string | null = null;
    let bestArea = Infinity;
    for (const r of regions) {
      if (gx >= r.rect.x && gx < r.rect.x + r.rect.w && gy >= r.rect.y && gy < r.rect.y + r.rect.h) {
        const area = r.rect.w * r.rect.h;
        if (area < bestArea) {
          bestArea = area;
          hitId = r.id;
        }
      }
    }
    onSelectRegion?.(hitId);
  };

  return (
    <div className="wsb-map-stage">
      <canvas
        ref={canvasRef}
        className="wsb-map-canvas"
        onClick={handleClick}
        title="点击地图选择坐标（左下原点，+y 向北）与区域"
      />
      <div className="wsb-map-legend">
        <span>尺寸 {mapW}×{mapH}</span>
        <span>原点 左下 (+y北)</span>
        {selectedCoord && (
          <span className="tabular">
            选中 ({selectedCoord.x}, {selectedCoord.y})
          </span>
        )}
      </div>
    </div>
  );
};

export const WorldBoxPanel: React.FC = () => {
  const vm = useWorldBoxViewModel();
  const appState = useAppSelector((s) => ({
    userRole: s.userRole,
    worldBox: s.campaign?.worldBox,
    campaignId: s.campaign?.id ?? '',
  }));
  const state = useWorldBoxSelector((s) => ({
    busyAction: s.busyAction,
    error: s.error,
    statusMessage: s.statusMessage,
    activeSection: s.activeSection,
    mapViewMode: s.mapViewMode,
    mapOps: s.mapOps,
    screenshot: s.screenshot,
    lastDiffEvents: s.lastDiffEvents,
    selectedCoord: s.selectedCoord,
    selectedRegionId: s.selectedRegionId,
  }));

  const [blueprintPathDraft, setBlueprintPathDraft] = useState(DEFAULT_BLUEPRINT_PATH);
  const [preferredSlotDraft, setPreferredSlotDraft] = useState('save4');
  const [brushMode, setBrushMode] = useState<'paint_tile' | 'spawn' | 'invoke_power'>('spawn');
  const [tileDraft, setTileDraft] = useState('soil_high');
  const [topDraft, setTopDraft] = useState('');
  const [radiusDraft, setRadiusDraft] = useState(4);
  const [entityDraft, setEntityDraft] = useState('human');
  const [countDraft, setCountDraft] = useState(5);
  const [powerDraft, setPowerDraft] = useState('seeds_grass');
  const [regionQuery, setRegionQuery] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteDetail, setNoteDetail] = useState('');
  const [noteVis, setNoteVis] = useState<WorldBoxVisibility>('public');
  const [saveNameDraft, setSaveNameDraft] = useState('');
  const [calendarDraft, setCalendarDraft] = useState('');
  const [conditionsDraft, setConditionsDraft] = useState('');

  const isKp = appState.userRole === 'human_kp';
  const wb = appState.worldBox;
  const isBusy = state.busyAction !== null;

  useEffect(() => {
    void vm.loadWorld(appState.userRole);
  }, [vm, appState.userRole, appState.campaignId]);

  useEffect(() => {
    if (wb?.terrainRevision) {
      void vm.ensureMapOps(appState.userRole, false);
    }
  }, [vm, wb?.terrainRevision, appState.userRole]);

  useEffect(() => {
    if (wb && wb.perspective === 'kp') {
      setCalendarDraft(wb.overlayRules.calendar);
      setConditionsDraft(wb.overlayRules.activeConditions.join('、'));
    }
  }, [wb]);

  const kpView: WorldBoxKpView | null = isKp && wb?.perspective === 'kp' ? wb : null;
  const fogView: WorldBoxFogView | null = !isKp && wb && wb.perspective !== 'kp' ? wb : null;

  const filteredRegions = useMemo(() => {
    if (!kpView) return [];
    const q = regionQuery.trim().toLowerCase();
    if (!q) return kpView.regions;
    return kpView.regions.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        r.kind.toLowerCase().includes(q)
    );
  }, [kpView, regionQuery]);

  // =========================================================================
  // Player / Spectator War-Fog View (Zero KP Controls / Zero Screenshots)
  // =========================================================================
  if (!isKp) {
    if (!fogView || !fogView.initialized) {
      return (
        <div className="pane-scroll wsb-scroll">
          <div className="wsb-empty-card">
            <div className="wsb-empty-icon">
              <Eye size={22} />
            </div>
            <h3>世界见闻录 · 战争迷雾视角</h3>
            <p>当前战役尚未载入 WorldBox 世界沙盘，等待 KP 开启并向你揭示地理与传闻。</p>
          </div>
        </div>
      );
    }

    return (
      <div className="pane-scroll wsb-scroll">
        <div className="wsb-root wsb-fog-root">
          <div className="wsb-command-bar">
            <div className="wsb-command-title-row">
              <div className="wsb-title-cluster">
                <Eye size={15} className="wsb-accent-icon" />
                <span className="wsb-world-title">{fogView.title}</span>
                <span className="wsb-pill is-info">
                  {fogView.perspective === 'spectator' ? '观战迷雾' : '玩家迷雾'}
                </span>
                <span className="wsb-pill is-accent tabular">T={fogView.tick}</span>
              </div>
              <button
                type="button"
                className="btn-quiet wsb-btn-sm"
                disabled={isBusy}
                onClick={() => void vm.loadWorld(appState.userRole)}
                title="刷新迷雾见闻"
              >
                <RefreshCw size={12} />
              </button>
            </div>
            {(fogView.calendar || fogView.eraTags.length > 0 || fogView.activeConditions.length > 0) && (
              <div className="wsb-chip-row">
                {fogView.calendar && <span className="wsb-pill">{fogView.calendar}</span>}
                {fogView.eraTags.map((t) => (
                  <span key={t} className="wsb-pill is-muted">{t}</span>
                ))}
                {fogView.activeConditions.map((c) => (
                  <span key={c} className="wsb-pill is-warn">{c}</span>
                ))}
              </div>
            )}
          </div>

          <SandtableMapCanvas
            mapOps={state.mapOps}
            width={fogView.mapDimensions?.width ?? 256}
            height={fogView.mapDimensions?.height ?? 256}
            regions={fogView.visibleRegions}
            landmarks={fogView.visibleLandmarks}
            bindings={fogView.visibleBindings}
            fogMode={true}
            selectedCoord={state.selectedCoord}
            selectedRegionId={state.selectedRegionId}
            onSelectCoord={vm.selectCoord}
            onSelectRegion={vm.selectRegion}
          />

          <div className="wsb-section-card">
            <div className="wsb-section-head">
              <h4>
                <Compass size={13} />
                已知地域与地标
              </h4>
              <span className="wsb-muted-count">
                {fogView.visibleRegions.length} 区域 · {fogView.visibleLandmarks.length} 地标
              </span>
            </div>
            <div className="wsb-card-list">
              {fogView.visibleRegions.map((r) => (
                <div
                  key={r.id}
                  className={`wsb-card ${state.selectedRegionId === r.id ? 'is-selected' : ''}`}
                  onClick={() => vm.selectRegion(r.id)}
                >
                  <div className="wsb-card-head">
                    <strong>{r.name}</strong>
                    <span className="wsb-pill is-info">{r.kind}</span>
                  </div>
                  {r.description && <p className="wsb-card-desc">{r.description}</p>}
                  {r.overlayTags.length > 0 && (
                    <div className="wsb-chip-row">
                      {r.overlayTags.map((tag) => (
                        <span key={tag} className="wsb-pill is-muted">{tag}</span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {fogView.visibleBindings.length > 0 && (
            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <Users size={13} />
                  已知人物动向
                </h4>
                <span className="wsb-muted-count">{fogView.visibleBindings.length} 位</span>
              </div>
              <div className="wsb-card-list">
                {fogView.visibleBindings.map((b: WorldBoxFogBindingView) => (
                  <div key={b.bindingId} className="wsb-card">
                    <div className="wsb-card-head">
                      <strong>{b.displayName}</strong>
                      {b.semanticFaction && <span className="wsb-pill">{b.semanticFaction}</span>}
                    </div>
                    <div className="wsb-chip-row">
                      {b.regionId && <span className="wsb-pill is-muted">区域：{b.regionId}</span>}
                      {b.overlayTags.map((t) => (
                        <span key={t} className="wsb-pill is-muted">{t}</span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="wsb-section-card">
            <div className="wsb-section-head">
              <h4>
                <History size={13} />
                世界见闻与传闻
              </h4>
              <span className="wsb-muted-count">{fogView.visibleChronicle.length} 条</span>
            </div>
            {fogView.visibleChronicle.length === 0 ? (
              <p className="wsb-muted-empty">暂无公开传闻或已获知见闻。</p>
            ) : (
              <div className="wsb-card-list">
                {[...fogView.visibleChronicle].reverse().map((ev) => (
                  <div key={ev.id} className="wsb-card">
                    <div className="wsb-card-head">
                      <strong>{ev.title}</strong>
                      <span className="wsb-pill is-muted tabular">T={ev.tick}</span>
                    </div>
                    <p className="wsb-card-desc">{ev.detail}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // KP Omniscient View (Live WorldBox MCP Bridge + Cangming Overlay)
  // =========================================================================
  const effectiveCoord = state.selectedCoord ?? { x: 128, y: 128 };
  const isConnected = kpView?.connectionStatus === 'ready';

  const sections: Array<{ id: WorldBoxSection; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'overview', label: '蓝图与神力', icon: <Hammer size={12} /> },
    { id: 'regions', label: '地域与迷雾', icon: <Compass size={12} />, badge: kpView?.regions.length },
    { id: 'factions', label: '势力与绑定', icon: <Crown size={12} />, badge: kpView?.bindings.length },
    { id: 'chronicle', label: '涌现编年史', icon: <History size={12} />, badge: kpView?.chronicle.length },
    { id: 'saves', label: '存档与法则', icon: <Save size={12} />, badge: kpView?.checkpoints.length },
  ];

  return (
    <div className="pane-scroll wsb-scroll">
      <div className="wsb-root">
        {/* Top Live Command Bar */}
        <div className="wsb-command-bar">
          <div className="wsb-command-title-row">
            <div className="wsb-title-cluster">
              <Globe size={15} className="wsb-accent-icon" />
              <span className="wsb-world-title">{kpView?.title ?? 'WorldBox 世界沙盘'}</span>
              <span className={`wsb-pill ${isConnected ? 'is-safe' : 'is-muted'}`}>
                {isConnected ? '实机在线' : '离线蓝图'}
              </span>
              {kpView?.readOnlyMode && <span className="wsb-pill is-warn">只读保护</span>}
              <span className="wsb-pill is-accent tabular">T={kpView?.tick ?? 0}</span>
              {kpView?.worldState && (
                <span className="wsb-pill tabular">
                  {kpView.worldState.populationAlive} 人 · {kpView.worldState.kingdomsAlive} 国 ·{' '}
                  {kpView.worldState.citiesAlive} 城
                </span>
              )}
            </div>

            <div className="wsb-command-actions">
              {!isConnected ? (
                <button
                  type="button"
                  className="btn-primary wsb-btn-sm"
                  disabled={isBusy}
                  onClick={() => void vm.connect()}
                  title="仅执行 health/capabilities/只读探测，绝不改动实机世界"
                >
                  <Plug size={12} />
                  连接探测
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-primary wsb-btn-sm"
                    disabled={isBusy}
                    onClick={() => void vm.control(kpView?.paused ? 'resume' : 'pause')}
                  >
                    {kpView?.paused ? <Play size={12} /> : <Pause size={12} />}
                    {kpView?.paused ? '播放' : '暂停'}
                  </button>
                  <button
                    type="button"
                    className="btn-quiet wsb-btn-sm"
                    disabled={isBusy}
                    onClick={() => void vm.sync(true)}
                    title="同步实机王国/城池/区域采样并计算差分编年史"
                  >
                    <RefreshCw size={12} />
                    同步差分
                  </button>
                  <button
                    type="button"
                    className="btn-quiet wsb-btn-sm"
                    disabled={isBusy}
                    onClick={() => void vm.captureScreenshot(true)}
                    title="抓拍 WorldBox 最新实机帧（仅 KP 可见）"
                  >
                    <Camera size={12} />
                    抓拍帧
                  </button>
                  <button
                    type="button"
                    className="btn-quiet wsb-btn-sm"
                    disabled={isBusy}
                    onClick={() => void vm.disconnect()}
                    title="断开 WorldBox MCP 连接"
                  >
                    <Unplug size={12} />
                  </button>
                </>
              )}
            </div>
          </div>

          {isConnected && (
            <div className="wsb-command-subrow">
              <div className="wsb-chip-row">
                <span className="wsb-pill is-muted">流速：</span>
                {['slow_mo', 'x1', 'x2', 'x5', 'x10', 'x20'].map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    className={`wsb-speed-btn ${kpView?.speedId === sp ? 'is-active' : ''}`}
                    disabled={isBusy}
                    onClick={() => void vm.control('set_speed', sp)}
                  >
                    {sp}
                  </button>
                ))}
              </div>
              {kpView?.uiState?.windowActive && (
                <button
                  type="button"
                  className="btn-quiet wsb-btn-sm"
                  disabled={isBusy}
                  onClick={() => void vm.control('dismiss_window')}
                >
                  关闭游戏弹窗 ({kpView.uiState.currentWindow ?? 'window'})
                </button>
              )}
            </div>
          )}
        </div>

        {/* Status / Error / Diff Banner */}
        {(state.error || state.statusMessage) && (
          <div className={`wsb-banner ${state.error ? 'is-danger' : 'is-safe'}`}>
            <span>{state.error || state.statusMessage}</span>
            <button
              type="button"
              className="wsb-banner-close"
              onClick={vm.clearBanner}
              aria-label="关闭提示"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* Map View Toggle: Interactive Blueprint Vector Canvas vs KP-Only Live Screenshot */}
        {kpView && (kpView.initialized || state.mapOps || state.screenshot) && (
          <div className="wsb-section-card wsb-map-card">
            <div className="wsb-section-head">
              <div className="wsb-chip-row">
                <button
                  type="button"
                  className={`wsb-speed-btn ${state.mapViewMode === 'blueprint' ? 'is-active' : ''}`}
                  onClick={() => vm.setMapViewMode('blueprint')}
                >
                  <Layers size={11} /> 沧溟蓝图沙盘 ({kpView.terrainOpCount} 笔)
                </button>
                <button
                  type="button"
                  className={`wsb-speed-btn ${state.mapViewMode === 'screenshot' ? 'is-active' : ''}`}
                  onClick={() => vm.setMapViewMode('screenshot')}
                >
                  <Camera size={11} /> 实机画面（仅 KP）
                </button>
              </div>
              <span className="wsb-muted-count">
                槽位：{kpView.activeSlot ?? '未分配'} · 禁写：{kpView.protectedSlots.join('/')}
              </span>
            </div>

            {state.mapViewMode === 'screenshot' && state.screenshot ? (
              <div className="wsb-screenshot-box">
                <img
                  src={`data:${state.screenshot.mimeType};base64,${state.screenshot.dataBase64}`}
                  alt="WorldBox 实机画面"
                  className="wsb-screenshot-img"
                />
                <div className="wsb-map-legend">
                  <span>实机帧 T={state.screenshot.tick}</span>
                  <span>
                    {state.screenshot.width ?? '?'}×{state.screenshot.height ?? '?'}
                  </span>
                </div>
              </div>
            ) : (
              <SandtableMapCanvas
                mapOps={state.mapOps}
                width={kpView.mapDimensions?.width ?? 256}
                height={kpView.mapDimensions?.height ?? 256}
                regions={kpView.regions}
                landmarks={kpView.landmarks}
                bindings={kpView.bindings}
                fogMode={false}
                selectedCoord={state.selectedCoord}
                selectedRegionId={state.selectedRegionId}
                onSelectCoord={vm.selectCoord}
                onSelectRegion={vm.selectRegion}
              />
            )}
          </div>
        )}

        {/* Section Tabs */}
        <div className="segmented wsb-subtabs">
          {sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              className={`segmented-item ${state.activeSection === sec.id ? 'is-active' : ''}`}
              onClick={() => vm.setSection(sec.id)}
            >
              {sec.icon}
              <span>{sec.label}</span>
              {typeof sec.badge === 'number' && sec.badge > 0 && (
                <span className="wsb-tab-count tabular">{sec.badge}</span>
              )}
            </button>
          ))}
        </div>

        {/* Section 1: Blueprint Import / Rebuild / God Brush */}
        {state.activeSection === 'overview' && (
          <div className="wsb-stack">
            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <FolderOpen size={13} />
                  沧溟界蓝图导入与隔离槽重建
                </h4>
                <span className="wsb-pill is-safe">
                  <ShieldCheck size={11} /> 绝不覆盖 {kpView?.protectedSlots.join('/') ?? 'save1/2/3/4/5'}
                </span>
              </div>
              <div className="wsb-form-row">
                <input
                  type="text"
                  className="wsb-input"
                  value={blueprintPathDraft}
                  onChange={(e) => setBlueprintPathDraft(e.target.value)}
                  placeholder="worldbox/blueprint.json（项目内相对蓝图路径）"
                />
                <button
                  type="button"
                  className="btn-primary wsb-btn-sm"
                  disabled={isBusy}
                  onClick={() => void vm.importBlueprint(blueprintPathDraft)}
                >
                  <Download size={12} />
                  导入蓝图
                </button>
              </div>
              <div className="wsb-form-row">
                <input
                  type="text"
                  className="wsb-input wsb-input-sm"
                  value={preferredSlotDraft}
                  onChange={(e) => setPreferredSlotDraft(e.target.value)}
                  placeholder="首选空槽 (如 save4)"
                />
                <button
                  type="button"
                  className="btn-quiet wsb-btn-sm"
                  disabled={isBusy || !kpView?.blueprintPath}
                  onClick={() =>
                    void vm.buildBlueprint({ preferredSlot: preferredSlotDraft, dryRun: true })
                  }
                >
                  预演槽位（不碰实机）
                </button>
                <button
                  type="button"
                  className="btn-quiet wsb-btn-sm"
                  disabled={isBusy || !isConnected || !kpView?.blueprintPath}
                  onClick={() => void vm.loadNativeArchive()}
                  title="读取项目 worldbox/ 下的原生存档（.wbox + .bindings.json）校验 SHA-256 并快载"
                >
                  <Zap size={12} />
                  快载原生存档 (.wbox)
                </button>
                <button
                  type="button"
                  className="btn-primary wsb-btn-sm"
                  disabled={isBusy || !isConnected || !kpView?.blueprintPath}
                  onClick={() =>
                    void vm.buildBlueprint({ preferredSlot: preferredSlotDraft, dryRun: false })
                  }
                >
                  <Hammer size={12} />
                  隔离空槽逐笔重建
                </button>
              </div>
              {kpView?.buildProgress.running && (
                <div className="wsb-progress-note">
                  {kpView.buildProgress.message} ({kpView.buildProgress.completedOps}/
                  {kpView.buildProgress.totalOps})
                </div>
              )}
            </div>

            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <Sparkles size={13} />
                  神明画笔（点击上方地图自动填坐标）
                </h4>
                <span className="wsb-pill is-accent tabular">
                  ({effectiveCoord.x}, {effectiveCoord.y})
                </span>
              </div>
              <div className="wsb-chip-row">
                {(
                  [
                    ['spawn', '投放生灵'],
                    ['paint_tile', '地形画笔'],
                    ['invoke_power', '降下神力'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`wsb-speed-btn ${brushMode === mode ? 'is-active' : ''}`}
                    onClick={() => setBrushMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {brushMode === 'spawn' && (
                <div className="wsb-form-row">
                  <input
                    className="wsb-input"
                    value={entityDraft}
                    onChange={(e) => setEntityDraft(e.target.value)}
                    placeholder="asset_id（如 human / civ_fox / crocodile / wolf）"
                  />
                  <input
                    type="number"
                    min={1}
                    max={100}
                    className="wsb-input wsb-input-xs"
                    value={countDraft}
                    onChange={(e) => setCountDraft(Number(e.target.value) || 1)}
                  />
                  <button
                    type="button"
                    className="btn-primary wsb-btn-sm"
                    disabled={isBusy || !isConnected}
                    onClick={() =>
                      void vm.spawnActor({
                        entityId: entityDraft,
                        x: effectiveCoord.x,
                        y: effectiveCoord.y,
                        count: countDraft,
                      })
                    }
                  >
                    投放
                  </button>
                </div>
              )}

              {brushMode === 'paint_tile' && (
                <div className="wsb-form-row">
                  <input
                    className="wsb-input"
                    value={tileDraft}
                    onChange={(e) => setTileDraft(e.target.value)}
                    placeholder="tile_id（soil_high / mountains / shallow_waters）"
                  />
                  <input
                    className="wsb-input wsb-input-sm"
                    value={topDraft}
                    onChange={(e) => setTopDraft(e.target.value)}
                    placeholder="top_id（可选）"
                  />
                  <input
                    type="number"
                    min={0}
                    max={200}
                    className="wsb-input wsb-input-xs"
                    value={radiusDraft}
                    onChange={(e) => setRadiusDraft(Number(e.target.value) || 0)}
                  />
                  <button
                    type="button"
                    className="btn-primary wsb-btn-sm"
                    disabled={isBusy || !isConnected}
                    onClick={() =>
                      void vm.paintTile({
                        x: effectiveCoord.x,
                        y: effectiveCoord.y,
                        tileId: tileDraft.trim() || undefined,
                        topId: topDraft.trim() || undefined,
                        radius: radiusDraft,
                      })
                    }
                  >
                    绘制
                  </button>
                </div>
              )}

              {brushMode === 'invoke_power' && (
                <div className="wsb-form-row">
                  <input
                    className="wsb-input"
                    value={powerDraft}
                    onChange={(e) => setPowerDraft(e.target.value)}
                    placeholder="power_id（如 seeds_grass / seeds_swamp / meteorite）"
                  />
                  <input
                    type="number"
                    min={1}
                    max={50}
                    className="wsb-input wsb-input-xs"
                    value={radiusDraft}
                    onChange={(e) => setRadiusDraft(Number(e.target.value) || 4)}
                  />
                  <button
                    type="button"
                    className="btn-primary wsb-btn-sm"
                    disabled={isBusy || !isConnected}
                    onClick={() =>
                      void vm.invokePower({
                        powerId: powerDraft,
                        x: effectiveCoord.x,
                        y: effectiveCoord.y,
                        radius: radiusDraft,
                      })
                    }
                  >
                    <Flame size={12} /> 触发
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Section 2: Regions & Fog-of-War Controls */}
        {state.activeSection === 'regions' && kpView && (
          <div className="wsb-section-card">
            <div className="wsb-section-head">
              <h4>
                <Compass size={13} />
                地域与战争迷雾控制
              </h4>
              <input
                type="text"
                className="wsb-input wsb-input-sm"
                value={regionQuery}
                onChange={(e) => setRegionQuery(e.target.value)}
                placeholder="筛选地域..."
              />
            </div>
            <div className="wsb-card-list">
              {filteredRegions.map((r) => {
                const badge = visibilityLabel(r.visibility);
                const revealedToPl = r.revealedTo.includes('human_pl');
                return (
                  <div
                    key={r.id}
                    className={`wsb-card ${state.selectedRegionId === r.id ? 'is-selected' : ''}`}
                    onClick={() => vm.selectRegion(r.id)}
                  >
                    <div className="wsb-card-head">
                      <strong>{r.name}</strong>
                      <div className="wsb-chip-row">
                        <span className="wsb-pill is-muted">{r.kind}</span>
                        <span className={`wsb-pill ${badge.tone}`}>{badge.text}</span>
                      </div>
                    </div>
                    <div className="wsb-card-meta tabular">
                      rect=({r.rect.x},{r.rect.y},{r.rect.w}×{r.rect.h})
                      {typeof r.sampledActors === 'number' ? ` · 活跃生灵 ${r.sampledActors}` : ''}
                    </div>
                    <div className="wsb-card-actions">
                      <button
                        type="button"
                        className="btn-quiet wsb-btn-xs"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void vm.setRegionVisibility(r.id, { visibility: 'public' });
                        }}
                      >
                        设为公开
                      </button>
                      <button
                        type="button"
                        className="btn-quiet wsb-btn-xs"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void vm.setRegionVisibility(r.id, {
                            visibility: 'discovered',
                            addViewers: revealedToPl ? [] : ['human_pl'],
                            removeViewers: revealedToPl ? ['human_pl'] : [],
                          });
                        }}
                      >
                        {revealedToPl ? '收回玩家揭雾' : '向玩家揭雾'}
                      </button>
                      <button
                        type="button"
                        className="btn-quiet wsb-btn-xs"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void vm.setRegionVisibility(r.id, { visibility: 'kp_only' });
                        }}
                      >
                        <EyeOff size={11} /> 隐藏
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Section 3: Kingdoms, Cities & Entity Bindings */}
        {state.activeSection === 'factions' && kpView && (
          <div className="wsb-stack">
            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <Swords size={13} />
                  实机王国与城池
                </h4>
                <span className="wsb-muted-count">
                  {kpView.kingdoms.length} 国 · {kpView.cities.length} 城
                </span>
              </div>
              {kpView.kingdoms.length === 0 ? (
                <p className="wsb-muted-empty">连接实机并点「同步差分」后显示实时王国与城池。</p>
              ) : (
                <div className="wsb-card-list">
                  {kpView.kingdoms.map((k) => (
                    <div key={k.id} className="wsb-card">
                      <div className="wsb-card-head">
                        <strong>{k.name}</strong>
                        <span className="wsb-pill is-accent tabular">
                          {k.unitsCount} 人 · {k.citiesCount} 城
                        </span>
                      </div>
                      <div className="wsb-card-meta">
                        #{k.id} · 种族 {k.race ?? '未知'} · 君主 {k.kingName ?? '无'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <Users size={13} />
                  沧溟锚点人物绑定（禁止同名误合）
                </h4>
                <span className="wsb-muted-count">{kpView.bindings.length} 项</span>
              </div>
              <div className="wsb-card-list">
                {kpView.bindings.map((b) => (
                  <div key={b.bindingId} className="wsb-card">
                    <div className="wsb-card-head">
                      <strong>{b.displayName}</strong>
                      <div className="wsb-chip-row">
                        {b.semanticFaction && <span className="wsb-pill">{b.semanticFaction}</span>}
                        <span className="wsb-pill is-muted">{b.matchConfidence}</span>
                      </div>
                    </div>
                    <div className="wsb-card-meta">
                      ID: {b.bindingId} · 区域: {b.regionId ?? '未定'} · 状态: {b.status}
                    </div>
                    <div className="wsb-card-actions">
                      <button
                        type="button"
                        className={`wsb-btn-xs ${b.spotlightLocked ? 'btn-primary' : 'btn-quiet'}`}
                        disabled={isBusy}
                        onClick={() => void vm.toggleSpotlight(b.bindingId, !b.spotlightLocked)}
                      >
                        <MapPin size={11} />
                        {b.spotlightLocked ? '聚光灯已锁' : '锁定聚光灯'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Section 4: Emergent Chronicle */}
        {state.activeSection === 'chronicle' && kpView && (
          <div className="wsb-stack">
            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <History size={13} />
                  记录编年史 / 传闻
                </h4>
              </div>
              <div className="wsb-form-col">
                <div className="wsb-form-row">
                  <input
                    className="wsb-input"
                    value={noteTitle}
                    onChange={(e) => setNoteTitle(e.target.value)}
                    placeholder="事件标题（如：黑水渡封渡告示）"
                  />
                  <select
                    className="wsb-input wsb-input-sm"
                    value={noteVis}
                    onChange={(e) => setNoteVis(e.target.value as WorldBoxVisibility)}
                  >
                    <option value="public">公开</option>
                    <option value="discovered">探索可见</option>
                    <option value="kp_only">KP 隐藏</option>
                  </select>
                </div>
                <div className="wsb-form-row">
                  <input
                    className="wsb-input"
                    value={noteDetail}
                    onChange={(e) => setNoteDetail(e.target.value)}
                    placeholder="事件详情..."
                  />
                  <button
                    type="button"
                    className="btn-primary wsb-btn-sm"
                    disabled={isBusy || !noteTitle.trim() || !noteDetail.trim()}
                    onClick={async () => {
                      const ok = await vm.addChronicleNote({
                        title: noteTitle,
                        detail: noteDetail,
                        regionId: state.selectedRegionId ?? undefined,
                        visibility: noteVis,
                      });
                      if (ok) {
                        setNoteTitle('');
                        setNoteDetail('');
                      }
                    }}
                  >
                    记入编年史
                  </button>
                </div>
              </div>
            </div>

            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>涌现编年史（由 Tick 差分与 KP 记事组成）</h4>
                <span className="wsb-muted-count">{kpView.chronicle.length} 条</span>
              </div>
              <div className="wsb-card-list">
                {[...kpView.chronicle].reverse().map((ev) => {
                  const vis = visibilityLabel(ev.visibility);
                  return (
                    <div key={ev.id} className="wsb-card">
                      <div className="wsb-card-head">
                        <strong>{ev.title}</strong>
                        <div className="wsb-chip-row">
                          <span className={`wsb-pill ${vis.tone}`}>{vis.text}</span>
                          <span className="wsb-pill is-muted tabular">T={ev.tick}</span>
                        </div>
                      </div>
                      <p className="wsb-card-desc">{ev.detail}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* Section 5: Saves & Overlay Rules */}
        {state.activeSection === 'saves' && kpView && (
          <div className="wsb-stack">
            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <Save size={13} />
                  隔离存档管理（受保护槽：{kpView.protectedSlots.join(' / ')}）
                </h4>
              </div>
              <div className="wsb-form-row">
                <input
                  className="wsb-input"
                  value={saveNameDraft}
                  onChange={(e) => setSaveNameDraft(e.target.value)}
                  placeholder="存档节点名（如：cangming_day3）"
                />
                <button
                  type="button"
                  className="btn-primary wsb-btn-sm"
                  disabled={isBusy || !isConnected}
                  onClick={async () => {
                    const ok = await vm.saveWorld({
                      name: saveNameDraft.trim() || undefined,
                      isolatedCampaignFolder: true,
                    });
                    if (ok) setSaveNameDraft('');
                  }}
                >
                  存至战役隔离目录
                </button>
              </div>
              <div className="wsb-card-list">
                {kpView.checkpoints.map((cp) => (
                  <div key={cp.name} className="wsb-card">
                    <div className="wsb-card-head">
                      <strong>{cp.name}</strong>
                      <span className="wsb-pill is-muted tabular">T={cp.tick}</span>
                    </div>
                    <div className="wsb-card-meta">{cp.slotOrPath}</div>
                    <div className="wsb-card-actions">
                      <button
                        type="button"
                        className="btn-quiet wsb-btn-xs"
                        disabled={isBusy || !isConnected}
                        onClick={() => void vm.loadSavedWorld({ checkpointName: cp.name })}
                      >
                        <RotateCcw size={11} /> 读档恢复
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="wsb-section-card">
              <div className="wsb-section-head">
                <h4>
                  <ShieldAlert size={13} />
                  TTTRPGE 沧溟法则叠加层（末法 / 纪年 / 天象）
                </h4>
              </div>
              <div className="wsb-form-col">
                <input
                  className="wsb-input"
                  value={calendarDraft}
                  onChange={(e) => setCalendarDraft(e.target.value)}
                  placeholder="纪年（如：太玄纪年3047 / 自守121）"
                />
                <input
                  className="wsb-input"
                  value={conditionsDraft}
                  onChange={(e) => setConditionsDraft(e.target.value)}
                  placeholder="当前法则/状态（顿号或逗号分隔，如：末法、黑水渡封渡、冬税将至）"
                />
                <button
                  type="button"
                  className="btn-primary wsb-btn-sm"
                  disabled={isBusy}
                  onClick={() =>
                    void vm.updateOverlayRules({
                      calendar: calendarDraft,
                      activeConditions: conditionsDraft
                        .split(/[、,，]/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                >
                  <PlugZap size={12} />
                  保存叠加规则
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
