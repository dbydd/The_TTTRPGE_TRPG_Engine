import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  Eye,
  EyeOff,
  Grid,
  Image as ImageIcon,
  Layers,
  Lock,
  MapPin as MapPinIconSvg,
  Maximize2,
  Minimize2,
  MousePointer2,
  Pencil,
  Plus,
  Send,
  SquareDashed,
  Tag,
  Trash2,
  Undo2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AssetItem,
  MapBoardData,
  MapPin,
  MapPinIcon,
  MapTextLabel,
  MapZone,
  UserRole,
} from '../types/trpg';
import type { CanvasViewModel } from '../viewmodels';

type MapTool = 'select' | 'pin' | 'label' | 'draw' | 'zone';

const MAP_COLORS = [
  { hex: '#dfa12b', name: '琥珀金' },
  { hex: '#e25c5c', name: '警示红' },
  { hex: '#44b5ad', name: '青碧' },
  { hex: '#57bc85', name: '松针绿' },
  { hex: '#7eb7ff', name: '天青' },
  { hex: '#c58af9', name: '绛紫' },
];

const PIN_ICONS: Array<{ id: MapPinIcon; glyph: string; label: string }> = [
  { id: 'pin', glyph: '📌', label: '图钉' },
  { id: 'flag', glyph: '🚩', label: '旗帜' },
  { id: 'skull', glyph: '💀', label: '高危' },
  { id: 'star', glyph: '⭐', label: '关键' },
  { id: 'eye', glyph: '👁', label: '侦查' },
  { id: 'camp', glyph: '⛺', label: '营地' },
  { id: 'quest', glyph: '📜', label: '任务' },
  { id: 'note', glyph: '📝', label: '便签' },
];

const QUICK_TAGS = ['线索', '高危', '机关', 'NPC', '已探索', '待核实'];

function glyphForIcon(icon?: MapPinIcon): string {
  return PIN_ICONS.find((i) => i.id === icon)?.glyph || '📌';
}

function simplifyPoints(pts: Array<{ x: number; y: number }>, minDist = 4): Array<{ x: number; y: number }> {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1];
    const dx = pts[i].x - prev.x;
    const dy = pts[i].y - prev.y;
    if (dx * dx + dy * dy >= minDist * minDist) {
      out.push(pts[i]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

function resolveBackgroundUrl(rawUrl: string | undefined, assets: AssetItem[]): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('asset:')) {
    const key = trimmed.slice('asset:'.length).trim();
    const matched = assets.find((a) => a.id === key || a.name === key);
    return matched?.url || '';
  }
  return trimmed;
}

export interface InteractiveMapBoardProps {
  board: MapBoardData;
  zones: MapZone[];
  assets: AssetItem[];
  allTags: string[];
  selectedZone: MapZone | undefined;
  userRole: UserRole;
  canvasVM: CanvasViewModel;
}

export const InteractiveMapBoard: React.FC<InteractiveMapBoardProps> = ({
  board,
  zones,
  assets,
  allTags,
  selectedZone,
  userRole,
  canvasVM,
}) => {
  const isReadOnly = userRole === 'spectator';
  const isKp = userRole === 'human_kp';

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [tool, setTool] = useState<MapTool>('select');
  const [activeColor, setActiveColor] = useState('#dfa12b');
  const [activePinIcon, setActivePinIcon] = useState<MapPinIcon>('pin');
  const [strokeWidth, setStrokeWidth] = useState(3);
  const [strokeDashed, setStrokeDashed] = useState(false);
  const [strokeLabelDraft, setStrokeLabelDraft] = useState('');
  const [kpSecretDraft, setKpSecretDraft] = useState(false);

  // Selection state (mutually exclusive focus in inspector)
  const [selectedPinId, setSelectedPinId] = useState<string>('');
  const [selectedLabelId, setSelectedLabelId] = useState<string>('');
  const [activeTagFilter, setActiveTagFilter] = useState<string>('');

  // Background settings drawer
  const [bgDrawerOpen, setBgDrawerOpen] = useState(false);
  const [bgUrlInput, setBgUrlInput] = useState(board.backgroundUrl || '');
  const [uploadingBg, setUploadingBg] = useState(false);

  // Camera pan & zoom (in logical board pixels)
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [hoverCoord, setHoverCoord] = useState<{ x: number; y: number } | null>(null);

  // Live drag / draw preview states
  const [draftStroke, setDraftStroke] = useState<Array<{ x: number; y: number }> | null>(null);
  const [draftZoneRect, setDraftZoneRect] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [dragEntity, setDragEntity] = useState<{
    kind: 'pin' | 'label' | 'zone';
    id: string;
    startBoardX: number;
    startBoardY: number;
    origX: number;
    origY: number;
    currX: number;
    currY: number;
    moved: boolean;
  } | null>(null);
  const [panDrag, setPanDrag] = useState<{
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);

  // Inspector inline edit drafts
  const [pinLabelDraft, setPinLabelDraft] = useState('');
  const [pinNoteDraft, setPinNoteDraft] = useState('');
  const [pinTagInput, setPinTagInput] = useState('');
  const [labelTextDraft, setLabelTextDraft] = useState('');
  const [zoneNameDraft, setZoneNameDraft] = useState('');
  const [zoneSummaryDraft, setZoneSummaryDraft] = useState('');
  const [zoneHintDraft, setZoneHintDraft] = useState('');

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const hasFittedRef = useRef(false);

  const resolvedBgUrl = useMemo(
    () => resolveBackgroundUrl(board.backgroundUrl, assets),
    [board.backgroundUrl, assets]
  );

  const selectedPin = useMemo(
    () => board.pins.find((p) => p.id === selectedPinId),
    [board.pins, selectedPinId]
  );
  const selectedLabel = useMemo(
    () => board.labels.find((l) => l.id === selectedLabelId),
    [board.labels, selectedLabelId]
  );

  const visiblePins = useMemo(() => {
    if (!activeTagFilter) return board.pins;
    return board.pins.filter((p) => (p.tags || []).includes(activeTagFilter));
  }, [board.pins, activeTagFilter]);

  useEffect(() => {
    setBgUrlInput(board.backgroundUrl || '');
  }, [board.backgroundUrl]);

  useEffect(() => {
    if (selectedPin) {
      setPinLabelDraft(selectedPin.label);
      setPinNoteDraft(selectedPin.note || '');
      setPinTagInput('');
    }
  }, [selectedPin?.id, selectedPin?.label, selectedPin?.note]);

  useEffect(() => {
    if (selectedLabel) {
      setLabelTextDraft(selectedLabel.text);
    }
  }, [selectedLabel?.id, selectedLabel?.text]);

  useEffect(() => {
    if (selectedZone) {
      setZoneNameDraft(selectedZone.name);
      setZoneSummaryDraft(selectedZone.summary);
      setZoneHintDraft(selectedZone.rulesHint);
    }
  }, [selectedZone?.id, selectedZone?.name, selectedZone?.summary, selectedZone?.rulesHint]);

  const fitToViewport = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pad = 20;
    const scaleX = (rect.width - pad * 2) / board.width;
    const scaleY = (rect.height - pad * 2) / board.height;
    const nextZoom = Math.max(0.25, Math.min(2.0, Math.min(scaleX, scaleY)));
    const nextPanX = (rect.width - board.width * nextZoom) / 2;
    const nextPanY = (rect.height - board.height * nextZoom) / 2;
    setZoom(nextZoom);
    setPan({ x: nextPanX, y: nextPanY });
  }, [board.width, board.height]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      fitToViewport();
      hasFittedRef.current = true;
    }, 30);
    return () => window.clearTimeout(timer);
  }, [fitToViewport, isFullscreen]);

  // Escape closes fullscreen modal
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  const clientToBoard = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const el = viewportRef.current;
      if (!el) return { x: 0, y: 0 };
      const rect = el.getBoundingClientRect();
      const x = (clientX - rect.left - pan.x) / zoom;
      const y = (clientY - rect.top - pan.y) / zoom;
      return {
        x: Math.max(0, Math.min(board.width, Math.round(x))),
        y: Math.max(0, Math.min(board.height, Math.round(y))),
      };
    },
    [pan.x, pan.y, zoom, board.width, board.height]
  );

  const handleWheel: React.WheelEventHandler<HTMLDivElement> = (e) => {
    e.preventDefault();
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.14 : 0.88;
    const nextZoom = Math.max(0.25, Math.min(4.0, zoom * factor));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const zoomAtCenter = (factor: number) => {
    const el = viewportRef.current;
    if (!el) {
      setZoom((z) => Math.max(0.25, Math.min(4.0, z * factor)));
      return;
    }
    const rect = el.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const nextZoom = Math.max(0.25, Math.min(4.0, zoom * factor));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const handleBoardPointerDown: React.PointerEventHandler<HTMLDivElement> = async (e) => {
    // Middle mouse button always pans
    if (e.button === 1) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setPanDrag({
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      });
      return;
    }
    if (e.button !== 0) return;

    const pt = clientToBoard(e.clientX, e.clientY);

    if (tool === 'select' || isReadOnly) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setPanDrag({
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      });
      return;
    }

    if (tool === 'pin') {
      const created = await canvasVM.createMapPin({
        x: pt.x,
        y: pt.y,
        label: `图钉 #${board.pins.length + 1}`,
        color: activeColor,
        icon: activePinIcon,
        tags: activeTagFilter ? [activeTagFilter] : [],
        visibility: isKp && kpSecretDraft ? 'kp_only' : 'all',
      });
      setSelectedPinId(created.id);
      setSelectedLabelId('');
      setTool('select');
      return;
    }

    if (tool === 'label') {
      const created = await canvasVM.createMapLabel({
        x: pt.x,
        y: pt.y,
        text: '新标注标签',
        color: activeColor,
        fontSize: 15,
        badge: true,
        visibility: isKp && kpSecretDraft ? 'kp_only' : 'all',
      });
      setSelectedLabelId(created.id);
      setSelectedPinId('');
      setTool('select');
      return;
    }

    if (tool === 'draw') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraftStroke([pt]);
      return;
    }

    if (tool === 'zone') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraftZoneRect({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
    }
  };

  const handleBoardPointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    const pt = clientToBoard(e.clientX, e.clientY);
    setHoverCoord(pt);

    if (panDrag) {
      setPan({
        x: panDrag.origPanX + (e.clientX - panDrag.startClientX),
        y: panDrag.origPanY + (e.clientY - panDrag.startClientY),
      });
      return;
    }

    if (dragEntity) {
      const dx = pt.x - dragEntity.startBoardX;
      const dy = pt.y - dragEntity.startBoardY;
      setDragEntity({
        ...dragEntity,
        currX: Math.max(0, Math.min(board.width, Math.round(dragEntity.origX + dx))),
        currY: Math.max(0, Math.min(board.height, Math.round(dragEntity.origY + dy))),
        moved: dragEntity.moved || Math.abs(dx) > 3 || Math.abs(dy) > 3,
      });
      return;
    }

    if (draftStroke) {
      setDraftStroke((prev) => (prev ? [...prev, pt] : [pt]));
      return;
    }

    if (draftZoneRect) {
      setDraftZoneRect((prev) => (prev ? { ...prev, x1: pt.x, y1: pt.y } : null));
    }
  };

  const handleBoardPointerUp: React.PointerEventHandler<HTMLDivElement> = async () => {
    if (panDrag) {
      setPanDrag(null);
      return;
    }

    if (dragEntity) {
      const finished = dragEntity;
      setDragEntity(null);
      if (finished.moved) {
        if (finished.kind === 'pin') {
          await canvasVM.updateMapPin(finished.id, { x: finished.currX, y: finished.currY });
        } else if (finished.kind === 'label') {
          await canvasVM.updateMapLabel(finished.id, { x: finished.currX, y: finished.currY });
        } else if (finished.kind === 'zone') {
          await canvasVM.updateMapZone(finished.id, { x: finished.currX, y: finished.currY });
        }
      }
      return;
    }

    if (draftStroke) {
      const pts = simplifyPoints(draftStroke, 4);
      setDraftStroke(null);
      if (pts.length >= 2) {
        await canvasVM.createMapStroke({
          points: pts,
          color: activeColor,
          width: strokeWidth,
          dashed: strokeDashed,
          label: strokeLabelDraft.trim() || undefined,
          visibility: isKp && kpSecretDraft ? 'kp_only' : 'all',
        });
      }
      return;
    }

    if (draftZoneRect) {
      const x = Math.min(draftZoneRect.x0, draftZoneRect.x1);
      const y = Math.min(draftZoneRect.y0, draftZoneRect.y1);
      const w = Math.max(110, Math.abs(draftZoneRect.x1 - draftZoneRect.x0));
      const h = Math.max(66, Math.abs(draftZoneRect.y1 - draftZoneRect.y0));
      setDraftZoneRect(null);
      await canvasVM.createMapZone({
        name: `新区域 ${zones.length + 1}`,
        x,
        y,
        w,
        h,
        status: 'explored',
        summary: '通过大地图框选创建的新区域节点。',
      });
      setSelectedPinId('');
      setSelectedLabelId('');
      setTool('select');
    }
  };

  const startDragEntity = (
    e: React.PointerEvent,
    kind: 'pin' | 'label' | 'zone',
    id: string,
    origX: number,
    origY: number
  ) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    if (kind === 'pin') {
      setSelectedPinId(id);
      setSelectedLabelId('');
    } else if (kind === 'label') {
      setSelectedLabelId(id);
      setSelectedPinId('');
    } else {
      canvasVM.selectZone(id);
      setSelectedPinId('');
      setSelectedLabelId('');
    }
    if (isReadOnly) return;
    const pt = clientToBoard(e.clientX, e.clientY);
    setDragEntity({
      kind,
      id,
      startBoardX: pt.x,
      startBoardY: pt.y,
      origX,
      origY,
      currX: origX,
      currY: origY,
      moved: false,
    });
  };

  const handleUploadBg: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingBg(true);
    try {
      await canvasVM.uploadMapBackground(file);
    } finally {
      setUploadingBg(false);
      e.target.value = '';
    }
  };

  const handleAddPinTag = async (rawTag: string) => {
    if (!selectedPin) return;
    const currentTags = selectedPin.tags || [];
    const tag = rawTag.trim().replace(/^#/, '');
    if (!tag || currentTags.includes(tag)) {
      setPinTagInput('');
      return;
    }
    await canvasVM.updateMapPin(selectedPin.id, { tags: [...currentTags, tag] });
    setPinTagInput('');
  };

  const handleRemovePinTag = async (tag: string) => {
    if (!selectedPin) return;
    await canvasVM.updateMapPin(selectedPin.id, {
      tags: (selectedPin.tags || []).filter((t) => t !== tag),
    });
  };

  const imageAssets = useMemo(
    () => assets.filter((a) => Boolean(a.url)),
    [assets]
  );

  const renderToolbar = () => (
    <div className="imap-toolbar" role="toolbar" aria-label="交互地图工具栏">
      <div className="imap-toolbar-group">
        {!isReadOnly && (
          <>
            <button
              type="button"
              className={`imap-tool-btn ${tool === 'select' ? 'is-active' : ''}`}
              onClick={() => setTool('select')}
              title="选择、拖拽图钉/标签/区域或拖动画布"
            >
              <MousePointer2 size={14} />
              <span>选择</span>
            </button>
            <button
              type="button"
              className={`imap-tool-btn ${tool === 'pin' ? 'is-active' : ''}`}
              onClick={() => setTool('pin')}
              title="点击地图任意处钉下图钉（可写备注、贴多标签）"
            >
              <MapPinIconSvg size={14} />
              <span>钉图钉</span>
            </button>
            <button
              type="button"
              className={`imap-tool-btn ${tool === 'label' ? 'is-active' : ''}`}
              onClick={() => setTool('label')}
              title="点击地图任意处直接贴浮动标签"
            >
              <Tag size={14} />
              <span>贴标签</span>
            </button>
            <button
              type="button"
              className={`imap-tool-btn ${tool === 'draw' ? 'is-active' : ''}`}
              onClick={() => setTool('draw')}
              title="在地图上实时手绘路线或圈注标记"
            >
              <Pencil size={14} />
              <span>标注画笔</span>
            </button>
            <button
              type="button"
              className={`imap-tool-btn ${tool === 'zone' ? 'is-active' : ''}`}
              onClick={() => setTool('zone')}
              title="拖拽框选新增探索区域块"
            >
              <SquareDashed size={14} />
              <span>框区域</span>
            </button>
          </>
        )}
      </div>

      <div className="imap-toolbar-group">
        {!isReadOnly && (
          <button
            type="button"
            className={`imap-tool-btn ${bgDrawerOpen ? 'is-active' : ''}`}
            onClick={() => setBgDrawerOpen((v) => !v)}
            title="上传水墨/自定义底图、从素材库选用或调透明度"
          >
            <ImageIcon size={14} />
            <span>底图</span>
          </button>
        )}
        <button
          type="button"
          className={`imap-tool-btn ${board.showZones !== false ? 'is-active' : ''}`}
          onClick={() => void canvasVM.updateMapBoard({ showZones: board.showZones === false })}
          title="显示 / 隐藏区域方框图层"
        >
          <Layers size={14} />
          <span>区域框</span>
        </button>
        <button
          type="button"
          className={`imap-tool-btn ${board.showGrid !== false ? 'is-active' : ''}`}
          onClick={() => void canvasVM.updateMapBoard({ showGrid: board.showGrid === false })}
          title="显示 / 隐藏战术参考网格"
        >
          <Grid size={14} />
        </button>
        <button
          type="button"
          className="imap-tool-btn"
          onClick={() => zoomAtCenter(1.22)}
          title="放大"
          aria-label="放大地图"
        >
          <ZoomIn size={14} />
        </button>
        <span className="imap-zoom-badge tabular">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="imap-tool-btn"
          onClick={() => zoomAtCenter(0.82)}
          title="缩小"
          aria-label="缩小地图"
        >
          <ZoomOut size={14} />
        </button>
        <button
          type="button"
          className="imap-tool-btn"
          onClick={fitToViewport}
          title="缩放适应当前画布"
          aria-label="适应画布"
        >
          <Crosshair size={14} />
        </button>
        <button
          type="button"
          className="imap-tool-btn is-accent"
          onClick={() => setIsFullscreen((v) => !v)}
          title={isFullscreen ? '退出全屏大地图 (Esc)' : '全屏展开大尺寸交互舆图'}
        >
          {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          <span>{isFullscreen ? '收起' : '大图展开'}</span>
        </button>
      </div>
    </div>
  );

  const renderToolSubbar = () => {
    if (isReadOnly) return null;
    if (tool === 'select' && !bgDrawerOpen) return null;

    return (
      <div className="imap-subbar">
        {bgDrawerOpen ? (
          <div className="imap-bg-panel">
            <div className="imap-bg-row">
              <label className="btn-quiet" style={{ cursor: 'pointer' }}>
                <Upload size={13} />
                {uploadingBg ? '上传中...' : '上传本地底图'}
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={handleUploadBg}
                />
              </label>
              <input
                type="text"
                className="composer-textarea"
                style={{ minHeight: 30, flex: 1, fontSize: 12 }}
                placeholder="输入底图路径（如 /assets/uploads/ink_map.png 或图片 URL）..."
                value={bgUrlInput}
                onChange={(e) => setBgUrlInput(e.target.value)}
              />
              <button
                type="button"
                className="btn-primary"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => void canvasVM.updateMapBoard({ backgroundUrl: bgUrlInput.trim() })}
              >
                应用
              </button>
              {board.backgroundUrl && (
                <button
                  type="button"
                  className="btn-text"
                  onClick={() => {
                    setBgUrlInput('');
                    void canvasVM.updateMapBoard({ backgroundUrl: '' });
                  }}
                >
                  清除底图
                </button>
              )}
              <button
                type="button"
                className="btn-text"
                onClick={() => setBgDrawerOpen(false)}
                aria-label="关闭底图设置"
              >
                <X size={14} />
              </button>
            </div>
            <div className="imap-bg-row">
              <span className="stage-speaker-meta">
                底图不透明度：{Math.round((board.backgroundOpacity ?? 0.92) * 100)}%
              </span>
              <input
                type="range"
                min={15}
                max={100}
                value={Math.round((board.backgroundOpacity ?? 0.92) * 100)}
                onChange={(e) =>
                  void canvasVM.updateMapBoard({ backgroundOpacity: Number(e.target.value) / 100 })
                }
                style={{ width: 120, accentColor: 'var(--accent)' }}
              />
              <span className="stage-speaker-meta" style={{ marginLeft: 8 }}>
                画布尺寸：{board.width}×{board.height}
              </span>
              {imageAssets.length > 0 && (
                <select
                  className="composer-textarea"
                  style={{ minHeight: 28, width: 170, fontSize: 12, padding: '0 6px' }}
                  value=""
                  onChange={(e) => {
                    if (!e.target.value) return;
                    setBgUrlInput(e.target.value);
                    void canvasVM.updateMapBoard({ backgroundUrl: e.target.value });
                  }}
                  aria-label="从素材库选择底图"
                >
                  <option value="">从素材库一键选底图...</option>
                  {imageAssets.map((a) => (
                    <option key={a.id} value={a.url}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        ) : (
          <div className="imap-tool-options">
            <div className="imap-color-row">
              {MAP_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  className={`imap-swatch ${activeColor === c.hex ? 'is-selected' : ''}`}
                  style={{ background: c.hex }}
                  onClick={() => setActiveColor(c.hex)}
                  title={c.name}
                  aria-label={c.name}
                />
              ))}
            </div>

            {tool === 'pin' && (
              <div className="imap-icon-row">
                {PIN_ICONS.map((ic) => (
                  <button
                    key={ic.id}
                    type="button"
                    className={`imap-icon-chip ${activePinIcon === ic.id ? 'is-selected' : ''}`}
                    onClick={() => setActivePinIcon(ic.id)}
                    title={ic.label}
                  >
                    {ic.glyph}
                  </button>
                ))}
                <span className="stage-speaker-meta">点击地图任意位置钉下图钉</span>
              </div>
            )}

            {tool === 'label' && (
              <span className="stage-speaker-meta">点击地图任意位置贴上浮动标签（贴完可拖拽移位与改字）</span>
            )}

            {tool === 'draw' && (
              <div className="imap-draw-controls">
                <select
                  className="composer-textarea"
                  style={{ minHeight: 26, width: 72, fontSize: 12, padding: '0 4px' }}
                  value={strokeWidth}
                  onChange={(e) => setStrokeWidth(Number(e.target.value))}
                  aria-label="画笔粗细"
                >
                  <option value={2}>细线</option>
                  <option value={3}>中线</option>
                  <option value={5}>粗线</option>
                </select>
                <label className="imap-check-inline">
                  <input
                    type="checkbox"
                    checked={strokeDashed}
                    onChange={(e) => setStrokeDashed(e.target.checked)}
                  />
                  虚线路径
                </label>
                <input
                  type="text"
                  className="composer-textarea"
                  style={{ minHeight: 26, width: 120, fontSize: 12 }}
                  value={strokeLabelDraft}
                  onChange={(e) => setStrokeLabelDraft(e.target.value)}
                  placeholder="路线标注名(选填)"
                />
                {board.strokes.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="btn-text"
                      onClick={() => void canvasVM.deleteMapStroke('last')}
                      title="撤销最后一笔标注"
                    >
                      <Undo2 size={13} />
                      撤销
                    </button>
                    <button
                      type="button"
                      className="btn-text"
                      onClick={() => void canvasVM.deleteMapStroke('all')}
                      title="清空全部可见画笔笔迹"
                    >
                      <Trash2 size={13} />
                      清笔迹
                    </button>
                  </>
                )}
              </div>
            )}

            {tool === 'zone' && (
              <span className="stage-speaker-meta">在地图上按住拖拽框出一个新的探索区域</span>
            )}

            {isKp && (tool === 'pin' || tool === 'label' || tool === 'draw') && (
              <label className="imap-check-inline" style={{ marginLeft: 'auto', color: 'var(--accent)' }}>
                <input
                  type="checkbox"
                  checked={kpSecretDraft}
                  onChange={(e) => setKpSecretDraft(e.target.checked)}
                />
                <Lock size={12} />
                仅 KP 可见
              </label>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderViewport = () => (
    <div
      ref={viewportRef}
      className={`imap-viewport tool-${tool} ${isFullscreen ? 'is-fullscreen' : ''}`}
      onWheel={handleWheel}
      onPointerDown={handleBoardPointerDown}
      onPointerMove={handleBoardPointerMove}
      onPointerUp={handleBoardPointerUp}
      onPointerLeave={() => setHoverCoord(null)}
    >
      <div
        className="imap-stage"
        style={{
          width: board.width,
          height: board.height,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
        }}
      >
        {/* Optional Mounted Background Image (e.g., Ink Map / Battlemap / Blueprint) */}
        {resolvedBgUrl && (
          <img
            src={resolvedBgUrl}
            alt={board.title || '地图底图'}
            className="imap-bg-img"
            style={{ opacity: board.backgroundOpacity ?? 0.92 }}
            draggable={false}
          />
        )}

        {/* Vector Layer: Grid, Zone Links, Zone Boxes, Freehand Route Strokes, Drafts */}
        <svg
          className="imap-svg-layer"
          width={board.width}
          height={board.height}
          viewBox={`0 0 ${board.width} ${board.height}`}
        >
          {board.showGrid !== false && (
            <defs>
              <pattern id="imap-grid-pat" width="48" height="48" patternUnits="userSpaceOnUse">
                <path
                  d="M 48 0 L 0 0 0 48"
                  fill="none"
                  stroke="rgba(218, 232, 224, 0.06)"
                  strokeWidth="1"
                />
              </pattern>
            </defs>
          )}
          {board.showGrid !== false && (
            <rect width={board.width} height={board.height} fill="url(#imap-grid-pat)" />
          )}

          {/* Zone link lines */}
          {board.showZones !== false &&
            zones.slice(1).map((z, idx) => {
              const prev = zones[idx];
              const px = dragEntity?.kind === 'zone' && dragEntity.id === prev.id ? dragEntity.currX : prev.x;
              const py = dragEntity?.kind === 'zone' && dragEntity.id === prev.id ? dragEntity.currY : prev.y;
              const cx = dragEntity?.kind === 'zone' && dragEntity.id === z.id ? dragEntity.currX : z.x;
              const cy = dragEntity?.kind === 'zone' && dragEntity.id === z.id ? dragEntity.currY : z.y;
              return (
                <line
                  key={`link-${prev.id}-${z.id}`}
                  x1={px + prev.w / 2}
                  y1={py + prev.h / 2}
                  x2={cx + z.w / 2}
                  y2={cy + z.h / 2}
                  stroke="rgba(218, 232, 224, 0.24)"
                  strokeWidth="1.5"
                  strokeDasharray="5 5"
                />
              );
            })}

          {/* Interactive Zone Boxes */}
          {board.showZones !== false &&
            zones.map((z) => {
              const zx = dragEntity?.kind === 'zone' && dragEntity.id === z.id ? dragEntity.currX : z.x;
              const zy = dragEntity?.kind === 'zone' && dragEntity.id === z.id ? dragEntity.currY : z.y;
              const isSelected = !selectedPinId && !selectedLabelId && selectedZone?.id === z.id;
              const fill =
                z.status === 'current'
                  ? 'rgba(223, 161, 43, 0.20)'
                  : z.status === 'hazard'
                    ? 'rgba(226, 92, 92, 0.22)'
                    : z.status === 'explored'
                      ? 'rgba(68, 181, 173, 0.16)'
                      : 'rgba(18, 28, 24, 0.68)';
              const stroke = isSelected
                ? '#edf3ef'
                : z.status === 'current'
                  ? '#dfa12b'
                  : z.status === 'hazard'
                    ? '#e25c5c'
                    : 'rgba(218, 232, 224, 0.34)';

              return (
                <g
                  key={z.id}
                  onPointerDown={(e) => startDragEntity(e, 'zone', z.id, z.x, z.y)}
                  style={{ cursor: tool === 'select' ? 'grab' : 'crosshair' }}
                >
                  <rect
                    x={zx}
                    y={zy}
                    width={z.w}
                    height={z.h}
                    rx={6}
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={isSelected ? 2.4 : 1.4}
                  />
                  <text
                    x={zx + 10}
                    y={zy + 24}
                    fill="#edf3ef"
                    fontSize="14"
                    fontWeight="600"
                    style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)', pointerEvents: 'none' }}
                  >
                    {z.name.replace('（当前位置）', '')}
                  </text>
                  <text
                    x={zx + 10}
                    y={zy + 44}
                    fill={
                      z.status === 'current'
                        ? '#f4c55b'
                        : z.status === 'hazard'
                          ? '#ff8585'
                          : '#b7cbc2'
                    }
                    fontSize="12"
                    style={{ textShadow: '0 1px 4px rgba(0,0,0,0.85)', pointerEvents: 'none' }}
                  >
                    {z.status === 'current'
                      ? '● 小队在此'
                      : z.status === 'hazard'
                        ? '▲ 高危异常'
                        : z.status === 'explored'
                          ? '◆ 已探明'
                          : '◇ 迷雾未探'}
                  </text>
                </g>
              );
            })}

          {/* Saved Freehand / Route Strokes */}
          {(board.strokes || []).map((stk) => {
            const pts = stk.points || [];
            if (pts.length < 2) return null;
            const ptsStr = pts.map((p) => `${p.x},${p.y}`).join(' ');
            const mid = pts[Math.floor(pts.length / 2)];
            return (
              <g key={stk.id}>
                <polyline
                  points={ptsStr}
                  fill="none"
                  stroke={stk.color}
                  strokeWidth={stk.width}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={stk.dashed ? '8 6' : undefined}
                  opacity={stk.visibility === 'kp_only' ? 0.72 : 0.94}
                />
                {stk.label && mid && (
                  <text
                    x={mid.x + 6}
                    y={mid.y - 6}
                    fill={stk.color}
                    fontSize="12"
                    fontWeight="600"
                    style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)', pointerEvents: 'none' }}
                  >
                    {stk.visibility === 'kp_only' ? '🔒 ' : ''}
                    {stk.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* Live Drawing Stroke Preview */}
          {draftStroke && draftStroke.length >= 2 && (
            <polyline
              points={draftStroke.map((p) => `${p.x},${p.y}`).join(' ')}
              fill="none"
              stroke={activeColor}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={strokeDashed ? '8 6' : undefined}
              opacity={0.9}
            />
          )}

          {/* Live New Zone Rectangle Preview */}
          {draftZoneRect && (
            <rect
              x={Math.min(draftZoneRect.x0, draftZoneRect.x1)}
              y={Math.min(draftZoneRect.y0, draftZoneRect.y1)}
              width={Math.abs(draftZoneRect.x1 - draftZoneRect.x0)}
              height={Math.abs(draftZoneRect.y1 - draftZoneRect.y0)}
              rx={6}
              fill="rgba(68, 181, 173, 0.16)"
              stroke="#44b5ad"
              strokeWidth={2}
              strokeDasharray="6 4"
            />
          )}
        </svg>

        {/* Floating Text / Sticker Labels Layer */}
        {board.labels.map((lbl) => {
          const lx = dragEntity?.kind === 'label' && dragEntity.id === lbl.id ? dragEntity.currX : lbl.x;
          const ly = dragEntity?.kind === 'label' && dragEntity.id === lbl.id ? dragEntity.currY : lbl.y;
          const isSelected = selectedLabelId === lbl.id;
          return (
            <div
              key={lbl.id}
              className={`imap-label-node ${lbl.badge !== false ? 'is-badge' : ''} ${
                isSelected ? 'is-selected' : ''
              } ${lbl.visibility === 'kp_only' ? 'is-secret' : ''}`}
              style={{
                left: lx,
                top: ly,
                fontSize: lbl.fontSize || 14,
                borderColor: lbl.color,
                color: lbl.badge !== false ? '#f4f7f5' : lbl.color,
                backgroundColor: lbl.badge !== false ? `${lbl.color}2e` : 'transparent',
              }}
              onPointerDown={(e) => startDragEntity(e, 'label', lbl.id, lbl.x, lbl.y)}
              title={`${lbl.text}（由 ${lbl.authorName} 标注，拖拽可移动）`}
            >
              {lbl.visibility === 'kp_only' && <Lock size={11} style={{ marginRight: 3 }} />}
              {lbl.text}
            </div>
          );
        })}

        {/* Interactive Draggable Pins Layer */}
        {visiblePins.map((pin) => {
          const px = dragEntity?.kind === 'pin' && dragEntity.id === pin.id ? dragEntity.currX : pin.x;
          const py = dragEntity?.kind === 'pin' && dragEntity.id === pin.id ? dragEntity.currY : pin.y;
          const isSelected = selectedPinId === pin.id;
          return (
            <div
              key={pin.id}
              className={`imap-pin-node ${isSelected ? 'is-selected' : ''} ${
                pin.visibility === 'kp_only' ? 'is-secret' : ''
              }`}
              style={{ left: px, top: py }}
              onPointerDown={(e) => startDragEntity(e, 'pin', pin.id, pin.x, pin.y)}
              title={`${pin.label}${pin.note ? `\n${pin.note}` : ''}`}
            >
              <div className="imap-pin-head" style={{ background: pin.color }}>
                <span>{glyphForIcon(pin.icon)}</span>
              </div>
              <div className="imap-pin-stem" style={{ background: pin.color }} />
              <div className="imap-pin-caption">
                {pin.visibility === 'kp_only' && <Lock size={10} />}
                <span>{pin.label}</span>
                {(pin.tags || []).length > 0 && (
                  <span className="imap-pin-mini-tags">
                    {(pin.tags || []).slice(0, 2).map((t) => `#${t}`).join(' ')}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Bottom Floating HUD: Coordinates + Quick Hints */}
      <div className="imap-hud-bottom">
        <span className="tabular">
          {hoverCoord ? `坐标 (${hoverCoord.x}, ${hoverCoord.y})` : `画布 ${board.width}×${board.height}`}
        </span>
        <span>
          图钉 {board.pins.length} · 标签 {board.labels.length} · 标注 {board.strokes.length}
        </span>
        {!resolvedBgUrl && !isReadOnly && (
          <button
            type="button"
            className="imap-hud-link"
            onClick={(e) => {
              e.stopPropagation();
              setBgDrawerOpen(true);
            }}
          >
            + 挂载水墨/自定义底图
          </button>
        )}
      </div>
    </div>
  );

  const renderTagFilterBar = () =>
    allTags.length > 0 ? (
      <div className="imap-tag-filter-bar">
        <span className="stage-speaker-meta">标签筛选：</span>
        <button
          type="button"
          className={`dice-actor-chip ${activeTagFilter === '' ? 'is-selected' : ''}`}
          onClick={() => setActiveTagFilter('')}
        >
          全部 ({board.pins.length})
        </button>
        {allTags.map((tag) => (
          <button
            key={tag}
            type="button"
            className={`dice-actor-chip ${activeTagFilter === tag ? 'is-selected' : ''}`}
            onClick={() => setActiveTagFilter((prev) => (prev === tag ? '' : tag))}
          >
            #{tag}
          </button>
        ))}
      </div>
    ) : null;

  const renderInspector = () => {
    if (selectedPin) {
      return (
        <div className="imap-inspector">
          <div className="imap-inspector-head">
            <span className="imap-inspector-badge" style={{ borderColor: selectedPin.color, color: selectedPin.color }}>
              {glyphForIcon(selectedPin.icon)} 图钉标注
            </span>
            <span className="stage-speaker-meta tabular">
              ({selectedPin.x}, {selectedPin.y}) · {selectedPin.authorName}
            </span>
            {!isReadOnly && (
              <button
                type="button"
                className="btn-text"
                style={{ marginLeft: 'auto', color: 'var(--hazard)' }}
                onClick={async () => {
                  await canvasVM.deleteMapPin(selectedPin.id);
                  setSelectedPinId('');
                }}
                title="删除此图钉"
              >
                <Trash2 size={13} />
                删除
              </button>
            )}
          </div>

          <div className="imap-inspector-fields">
            <input
              type="text"
              className="composer-textarea"
              style={{ minHeight: 32, fontWeight: 600 }}
              disabled={isReadOnly}
              value={pinLabelDraft}
              onChange={(e) => setPinLabelDraft(e.target.value)}
              onBlur={() => {
                if (pinLabelDraft.trim() && pinLabelDraft.trim() !== selectedPin.label) {
                  void canvasVM.updateMapPin(selectedPin.id, { label: pinLabelDraft.trim() });
                }
              }}
              placeholder="图钉标题"
            />
            <textarea
              className="composer-textarea"
              rows={3}
              disabled={isReadOnly}
              value={pinNoteDraft}
              onChange={(e) => setPinNoteDraft(e.target.value)}
              onBlur={() => {
                if (pinNoteDraft.trim() !== (selectedPin.note || '')) {
                  void canvasVM.updateMapPin(selectedPin.id, { note: pinNoteDraft.trim() });
                }
              }}
              placeholder="记录此处线索、陷阱、NPC 动向或战术批注（失焦自动同步）..."
            />

            {!isReadOnly && (
              <div className="imap-inspector-row">
                <div className="imap-icon-row">
                  {PIN_ICONS.map((ic) => (
                    <button
                      key={ic.id}
                      type="button"
                      className={`imap-icon-chip ${selectedPin.icon === ic.id ? 'is-selected' : ''}`}
                      onClick={() => void canvasVM.updateMapPin(selectedPin.id, { icon: ic.id })}
                      title={ic.label}
                    >
                      {ic.glyph}
                    </button>
                  ))}
                </div>
                <div className="imap-color-row">
                  {MAP_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      className={`imap-swatch ${selectedPin.color === c.hex ? 'is-selected' : ''}`}
                      style={{ background: c.hex }}
                      onClick={() => void canvasVM.updateMapPin(selectedPin.id, { color: c.hex })}
                      title={c.name}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Tag chips + add tag */}
            <div className="imap-tags-editor">
              <div className="imap-tags-list">
                {(selectedPin.tags || []).map((tag) => (
                  <span key={tag} className="imap-tag-pill">
                    #{tag}
                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={() => void handleRemovePinTag(tag)}
                        aria-label={`移除标签 ${tag}`}
                      >
                        <X size={10} />
                      </button>
                    )}
                  </span>
                ))}
              </div>
              {!isReadOnly && (
                <>
                  <div className="imap-tag-add-row">
                    <input
                      type="text"
                      className="composer-textarea"
                      style={{ minHeight: 28, fontSize: 12, flex: 1 }}
                      value={pinTagInput}
                      onChange={(e) => setPinTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleAddPinTag(pinTagInput);
                        }
                      }}
                      placeholder="贴自定义标签（回车添加）..."
                    />
                    <button
                      type="button"
                      className="btn-quiet"
                      onClick={() => void handleAddPinTag(pinTagInput)}
                    >
                      <Plus size={12} />
                      贴标签
                    </button>
                  </div>
                  <div className="imap-quick-tags">
                    {QUICK_TAGS.filter((t) => !(selectedPin.tags || []).includes(t)).map((qt) => (
                      <button
                        key={qt}
                        type="button"
                        className="imap-quick-tag-btn"
                        onClick={() => void handleAddPinTag(qt)}
                      >
                        +{qt}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="imap-inspector-actions">
              {isKp && (
                <button
                  type="button"
                  className="btn-quiet"
                  onClick={() =>
                    void canvasVM.updateMapPin(selectedPin.id, {
                      visibility: selectedPin.visibility === 'kp_only' ? 'all' : 'kp_only',
                    })
                  }
                >
                  {selectedPin.visibility === 'kp_only' ? <Eye size={13} /> : <EyeOff size={13} />}
                  {selectedPin.visibility === 'kp_only' ? '公开给玩家' : '转为 KP 暗钉'}
                </button>
              )}
              {!isReadOnly && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setIsFullscreen(false);
                    void canvasVM.discussMapPin(selectedPin);
                  }}
                >
                  <Send size={13} />
                  发至桌边讨论此图钉
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (selectedLabel) {
      return (
        <div className="imap-inspector">
          <div className="imap-inspector-head">
            <span className="imap-inspector-badge" style={{ borderColor: selectedLabel.color, color: selectedLabel.color }}>
              🏷 浮动标签
            </span>
            <span className="stage-speaker-meta tabular">
              ({selectedLabel.x}, {selectedLabel.y}) · {selectedLabel.authorName}
            </span>
            {!isReadOnly && (
              <button
                type="button"
                className="btn-text"
                style={{ marginLeft: 'auto', color: 'var(--hazard)' }}
                onClick={async () => {
                  await canvasVM.deleteMapLabel(selectedLabel.id);
                  setSelectedLabelId('');
                }}
              >
                <Trash2 size={13} />
                删除
              </button>
            )}
          </div>
          <div className="imap-inspector-fields">
            <input
              type="text"
              className="composer-textarea"
              style={{ minHeight: 32 }}
              disabled={isReadOnly}
              value={labelTextDraft}
              onChange={(e) => setLabelTextDraft(e.target.value)}
              onBlur={() => {
                if (labelTextDraft.trim() && labelTextDraft.trim() !== selectedLabel.text) {
                  void canvasVM.updateMapLabel(selectedLabel.id, { text: labelTextDraft.trim() });
                }
              }}
              placeholder="输入标签文字..."
            />
            {!isReadOnly && (
              <div className="imap-inspector-row">
                <div className="imap-color-row">
                  {MAP_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      className={`imap-swatch ${selectedLabel.color === c.hex ? 'is-selected' : ''}`}
                      style={{ background: c.hex }}
                      onClick={() => void canvasVM.updateMapLabel(selectedLabel.id, { color: c.hex })}
                    />
                  ))}
                </div>
                <label className="imap-check-inline">
                  <input
                    type="checkbox"
                    checked={selectedLabel.badge !== false}
                    onChange={(e) =>
                      void canvasVM.updateMapLabel(selectedLabel.id, { badge: e.target.checked })
                    }
                  />
                  胶囊底框
                </label>
                <select
                  className="composer-textarea"
                  style={{ minHeight: 26, width: 72, fontSize: 12, padding: '0 4px' }}
                  value={selectedLabel.fontSize || 14}
                  onChange={(e) =>
                    void canvasVM.updateMapLabel(selectedLabel.id, {
                      fontSize: Number(e.target.value),
                    })
                  }
                >
                  <option value={12}>小字</option>
                  <option value={14}>标准</option>
                  <option value={18}>大号</option>
                  <option value={24}>标题</option>
                </select>
              </div>
            )}
          </div>
        </div>
      );
    }

    if (selectedZone) {
      return (
        <div className="imap-inspector">
          <div className="imap-inspector-head">
            <span className="imap-inspector-badge">🗺 探索区域</span>
            <span className="stage-speaker-meta tabular">
              ({selectedZone.x}, {selectedZone.y}) {selectedZone.w}×{selectedZone.h}
            </span>
            {!isReadOnly && zones.length > 1 && (
              <button
                type="button"
                className="btn-text"
                style={{ marginLeft: 'auto', color: 'var(--hazard)' }}
                onClick={() => void canvasVM.deleteMapZone(selectedZone.id)}
              >
                <Trash2 size={13} />
                删除区域
              </button>
            )}
          </div>
          {isKp ? (
            <div className="imap-inspector-fields">
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="composer-textarea"
                  style={{ minHeight: 30, flex: 1, fontWeight: 600 }}
                  value={zoneNameDraft}
                  onChange={(e) => setZoneNameDraft(e.target.value)}
                  onBlur={() => {
                    if (zoneNameDraft.trim() && zoneNameDraft.trim() !== selectedZone.name) {
                      void canvasVM.updateMapZone(selectedZone.id, { name: zoneNameDraft.trim() });
                    }
                  }}
                />
                <select
                  className="composer-textarea"
                  style={{ minHeight: 30, width: 100, padding: '0 6px' }}
                  value={selectedZone.status}
                  onChange={(e) =>
                    void canvasVM.updateMapZone(selectedZone.id, {
                      status: e.target.value as MapZone['status'],
                    })
                  }
                >
                  <option value="current">小队在此</option>
                  <option value="explored">已探明</option>
                  <option value="hazard">高危异常</option>
                  <option value="fog">迷雾未探</option>
                </select>
              </div>
              <textarea
                className="composer-textarea"
                rows={2}
                value={zoneSummaryDraft}
                onChange={(e) => setZoneSummaryDraft(e.target.value)}
                onBlur={() => {
                  if (zoneSummaryDraft.trim() !== selectedZone.summary) {
                    void canvasVM.updateMapZone(selectedZone.id, {
                      summary: zoneSummaryDraft.trim(),
                    });
                  }
                }}
              />
              <input
                type="text"
                className="composer-textarea"
                style={{ minHeight: 28, fontSize: 12 }}
                value={zoneHintDraft}
                onChange={(e) => setZoneHintDraft(e.target.value)}
                onBlur={() => {
                  if (zoneHintDraft.trim() !== selectedZone.rulesHint) {
                    void canvasVM.updateMapZone(selectedZone.id, {
                      rulesHint: zoneHintDraft.trim(),
                    });
                  }
                }}
                placeholder="区域线索/注意事项..."
              />
            </div>
          ) : (
            <>
              <h3 className="map-zone-title">{selectedZone.name}</h3>
              <p className="map-zone-desc">{selectedZone.summary}</p>
              {selectedZone.rulesHint && <p className="rule-sheet-sub">{selectedZone.rulesHint}</p>}
            </>
          )}
          {!isReadOnly && (
            <div className="imap-inspector-actions">
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setIsFullscreen(false);
                  void canvasVM.moveOrInspectZone(selectedZone);
                }}
              >
                <Send size={13} />
                向桌边提议前往 / 侦查此处
              </button>
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="imap-inspector">
        <p className="rule-sheet-sub" style={{ margin: 0 }}>
          点击上方工具栏即可<strong>挂载底图</strong>、<strong>钉图钉</strong>、<strong>贴标签</strong>或<strong>实时手绘路线</strong>；滚轮缩放、拖动画布自由浏览。点击「大图展开」可全屏查看与编辑。
        </p>
      </div>
    );
  };

  if (isFullscreen) {
    return (
      <div
        className="imap-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="全屏交互大地图"
        onClick={() => setIsFullscreen(false)}
      >
        <div className="imap-modal-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="imap-modal-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <h3 className="modal-title">{board.title || '交互探索大地图'}</h3>
              <span className="stage-speaker-meta">
                滚轮缩放 · 空白处拖拽平移 · 图钉/标签可自由拖动（自动热同步给全桌与 AI）
              </span>
            </div>
            <button
              type="button"
              className="btn-text"
              onClick={() => setIsFullscreen(false)}
              aria-label="关闭全屏地图"
            >
              <X size={18} />
            </button>
          </div>
          {renderToolbar()}
          {renderToolSubbar()}
          {renderTagFilterBar()}
          <div className="imap-modal-body">
            <div className="imap-modal-canvas">{renderViewport()}</div>
            <aside className="imap-modal-sidebar">
              {renderInspector()}
              {board.pins.length > 0 && (
                <div className="imap-pin-list">
                  <div className="inspector-label">全部图钉 ({visiblePins.length})</div>
                  {visiblePins.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`imap-pin-list-item ${selectedPinId === p.id ? 'is-selected' : ''}`}
                      onClick={() => {
                        setSelectedPinId(p.id);
                        setSelectedLabelId('');
                      }}
                    >
                      <span style={{ color: p.color }}>{glyphForIcon(p.icon)}</span>
                      <span className="imap-pin-list-title">{p.label}</span>
                      {(p.tags || []).length > 0 && (
                        <span className="stage-speaker-meta">#{(p.tags || [])[0]}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </aside>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="imap-root">
      {renderToolbar()}
      {renderToolSubbar()}
      {renderTagFilterBar()}
      {renderViewport()}
      {renderInspector()}
    </div>
  );
};
