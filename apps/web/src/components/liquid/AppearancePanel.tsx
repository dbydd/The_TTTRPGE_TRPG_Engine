import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Droplets,
  Hand,
  Image as ImageIcon,
  Lock,
  Orbit,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Vibrate,
  Waves,
  X,
} from 'lucide-react';
import {
  useAppSelector,
  useAppearanceSelector,
  useAppearanceViewModel,
  useWorkspaceViewModel,
} from '../../viewmodels';
import type {
  AmbientTheme,
  GlassIntensity,
  MotionPreference,
} from '../../models/appearanceRepository';
import type { AssetItem } from '../../types/trpg';
import { useSlidingIndicator } from './liquidHooks';

const MOTION_OPTIONS: ReadonlyArray<[MotionPreference, string]> = [
  ['system', '跟随系统'],
  ['full', '完整动效'],
  ['reduced', '减弱'],
];

const GLASS_OPTIONS: ReadonlyArray<[GlassIntensity, string]> = [
  ['clear', '通透'],
  ['regular', '标准'],
  ['frosted', '磨砂'],
  ['solid', '实色'],
];

const GLASS_PRESET_ALPHA: Record<Exclude<GlassIntensity, 'solid'>, number> = {
  clear: 0.26,
  regular: 0.48,
  frosted: 0.66,
};

const AMBIENT_OPTIONS: ReadonlyArray<[AmbientTheme, string, string]> = [
  ['abyss', '深海', 'linear-gradient(135deg,#0ea5e9,#1e3a8a 55%,#14b8a6)'],
  ['ember', '余烬', 'linear-gradient(135deg,#f59e0b,#ef4444 55%,#a855f7)'],
  ['aurora', '极光', 'linear-gradient(135deg,#2dd4bf,#818cf8 55%,#f0abfc)'],
  ['off', '纯暗', 'linear-gradient(135deg,#1f2937,#111827)'],
];

const CATEGORY_RANK: Record<AssetItem['category'], number> = {
  scene_bg: 0,
  quest_art: 1,
  outfit: 2,
  turnaround: 3,
  puppet_avatar: 4,
  player_avatar: 5,
};

function LiquidSegment<T extends string>(props: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string, ...unknown[]]>;
  onChange: (value: T) => void;
}) {
  const [ref, rect] = useSlidingIndicator<HTMLDivElement>(props.value);
  return (
    <div className="lg-field">
      <span className="lg-field-label">{props.label}</span>
      <div className="lg-segment" role="group" aria-label={props.label} ref={ref}>
        <span
          className="lg-segment-thumb"
          aria-hidden="true"
          style={{
            transform: `translateX(${rect.x}px)`,
            width: rect.width,
            opacity: rect.ready ? 1 : 0,
          }}
        />
        {props.options.map(([id, text]) => (
          <button
            key={id}
            type="button"
            className="lg-segment-item"
            aria-pressed={props.value === id}
            onClick={() => props.onChange(id)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

const LiquidToggle: React.FC<{
  icon: React.ReactNode;
  label: string;
  hint: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}> = ({ icon, label, hint, checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    className="lg-toggle-row lg-ripple-host"
    onClick={() => onChange(!checked)}
  >
    <span className="lg-toggle-icon">{icon}</span>
    <span className="lg-toggle-text">
      <span className="lg-toggle-label">{label}</span>
      <span className="lg-toggle-hint">{hint}</span>
    </span>
    <span className="lg-switch" data-on={checked ? 'true' : 'false'}>
      <span className="lg-switch-knob" />
    </span>
  </button>
);

/**
 * Glass popover (desktop) / bottom sheet (portrait) bound to appearanceVM + workspaceVM.
 */
export const AppearancePanel: React.FC = () => {
  const vm = useAppearanceViewModel();
  const workspaceVM = useWorkspaceViewModel();
  const { open, prefs, layoutMode } = useAppearanceSelector((s) => ({
    open: s.panelOpen,
    prefs: s.prefs,
    layoutMode: s.layoutMode,
  }));
  const { assets, sceneBackdrop, userRole } = useAppSelector((s) => ({
    assets: s.campaign?.assets || [],
    sceneBackdrop: s.campaign?.sceneBackdrop ?? null,
    userRole: s.userRole,
  }));
  const panelRef = useRef<HTMLDivElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [uploadingBackdrop, setUploadingBackdrop] = useState(false);

  const serverImgOpacity = sceneBackdrop?.imageOpacity ?? 0.78;
  const serverBlurPx = sceneBackdrop?.blurPx ?? 2;
  const [localImgOpacity, setLocalImgOpacity] = useState(serverImgOpacity);
  const [localBlurPx, setLocalBlurPx] = useState(serverBlurPx);

  useEffect(() => {
    setLocalImgOpacity(serverImgOpacity);
  }, [serverImgOpacity]);

  useEffect(() => {
    setLocalBlurPx(serverBlurPx);
  }, [serverBlurPx]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') vm.closePanel();
    };
    window.addEventListener('keydown', onKey);
    panelRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, vm]);

  const sortedAssets = useMemo(
    () =>
      [...assets]
        .filter((a) => Boolean(a.url))
        .sort((a, b) => (CATEGORY_RANK[a.category] ?? 9) - (CATEGORY_RANK[b.category] ?? 9)),
    [assets]
  );

  if (!open) return null;

  const hasImage = Boolean(sceneBackdrop?.imageUrl);
  const canEditCampaignBackdrop = userRole !== 'spectator';
  const fgPct = Math.round((prefs.glass === 'solid' ? 1 : prefs.foregroundOpacity) * 100);

  const scheduleBackdropPatch = (patch: { imageOpacity?: number; blurPx?: number }) => {
    if (!canEditCampaignBackdrop) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void workspaceVM.updateSceneBackdrop(patch);
    }, 150);
  };

  const handleUploadFile: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !canEditCampaignBackdrop) return;
    setUploadingBackdrop(true);
    try {
      await workspaceVM.uploadBackdropAsset(file);
    } finally {
      setUploadingBackdrop(false);
    }
  };

  return (
    <div className="lg-panel-scrim" data-layout={layoutMode} onClick={vm.closePanel}>
      <div
        ref={panelRef}
        className="lg-panel lg-appearance-panel"
        role="dialog"
        aria-modal="true"
        aria-label="外观与动效"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="lg-sheet-grabber" aria-hidden="true" />
        <header className="lg-panel-head">
          <span className="lg-panel-title">
            <Sparkles size={16} />
            外观与动效
          </span>
          <button type="button" className="lg-icon-btn" onClick={vm.closePanel} aria-label="关闭">
            <X size={16} />
          </button>
        </header>

        <div className="lg-panel-body">
          {/* 场景背景图片（从素材库挑选 / 上传，支持 Agent 动态修改） */}
          <div className="lg-field">
            <div className="lg-field-head">
              <span className="lg-field-label">
                <ImageIcon size={13} />
                场景背景图片（素材库）
              </span>
              <div className="lg-field-actions">
                {canEditCampaignBackdrop && (
                  <>
                    <button
                      type="button"
                      className="lg-mini-btn"
                      disabled={uploadingBackdrop}
                      onClick={() => uploadInputRef.current?.click()}
                    >
                      <Upload size={12} />
                      {uploadingBackdrop ? '上传中…' : '上传图片'}
                    </button>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                      hidden
                      onChange={handleUploadFile}
                    />
                  </>
                )}
                {hasImage && canEditCampaignBackdrop && (
                  <button
                    type="button"
                    className="lg-mini-btn is-danger"
                    onClick={() => void workspaceVM.updateSceneBackdrop({ clear: true })}
                    title="清除工作台背景图，恢复纯氛围底色"
                  >
                    <Trash2 size={12} />
                    清除
                  </button>
                )}
              </div>
            </div>

            {hasImage && (
              <div className="lg-backdrop-current">
                <img src={sceneBackdrop!.imageUrl} alt={sceneBackdrop?.label || '当前背景'} />
                <div className="lg-backdrop-current-meta">
                  <span className="lg-backdrop-current-name">
                    {sceneBackdrop?.label || '自定义场景背景'}
                  </span>
                  <span className="lg-backdrop-current-by">
                    {sceneBackdrop?.updatedBy?.startsWith('agent:')
                      ? '由 AI Agent 切换'
                      : '当前全团共享背景'}
                  </span>
                </div>
              </div>
            )}

            {sortedAssets.length > 0 ? (
              <div className="lg-asset-picker" role="listbox" aria-label="从素材库选择背景">
                {sortedAssets.map((asset) => {
                  const active =
                    sceneBackdrop?.assetId === asset.id || sceneBackdrop?.imageUrl === asset.url;
                  return (
                    <button
                      key={asset.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      disabled={!canEditCampaignBackdrop}
                      className={`lg-asset-thumb-btn ${active ? 'is-active' : ''}`}
                      onClick={() =>
                        void workspaceVM.updateSceneBackdrop({
                          assetId: asset.id,
                          label: asset.name,
                        })
                      }
                      title={`${asset.name}（点击设为背景）`}
                    >
                      <img src={asset.url} alt={asset.name} loading="lazy" />
                      <span>{asset.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="lg-empty-hint">
                素材库暂无图片，可点右上「上传图片」或在对话中让 KP 生图并切换背景。
              </div>
            )}

            {!canEditCampaignBackdrop && (
              <div className="lg-empty-hint">
                观战视角不可修改全团共享背景，下方的「前景不透明度」可随个人喜好调节。
              </div>
            )}

            {hasImage && (
              <div className="lg-sliders-group">
                <label className="lg-slider-row">
                  <span className="lg-slider-head">
                    <span>背景亮度</span>
                    <span className="tabular">{Math.round(localImgOpacity * 100)}%</span>
                  </span>
                  <input
                    type="range"
                    min={15}
                    max={100}
                    step={5}
                    disabled={!canEditCampaignBackdrop}
                    value={Math.round(localImgOpacity * 100)}
                    onChange={(e) => {
                      const next = Number(e.target.value) / 100;
                      setLocalImgOpacity(next);
                      scheduleBackdropPatch({ imageOpacity: next });
                    }}
                  />
                </label>
                <label className="lg-slider-row">
                  <span className="lg-slider-head">
                    <span>背景柔和模糊</span>
                    <span className="tabular">{Math.round(localBlurPx)} px</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={24}
                    step={1}
                    disabled={!canEditCampaignBackdrop}
                    value={Math.round(localBlurPx)}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setLocalBlurPx(next);
                      scheduleBackdropPatch({ blurPx: next });
                    }}
                  />
                </label>
              </div>
            )}
          </div>

          {/* 前景透明度滑杆：直接控制毛玻璃卡片不透明度 */}
          <div className="lg-field">
            <label className="lg-slider-row">
              <span className="lg-slider-head">
                <span className="lg-field-label">前景玻璃不透明度</span>
                <span className="tabular">{prefs.glass === 'solid' ? '实色 100%' : `${fgPct}%`}</span>
              </span>
              <input
                type="range"
                min={12}
                max={95}
                step={2}
                value={Math.round((prefs.foregroundOpacity ?? 0.48) * 100)}
                onChange={(e) => {
                  const next = Number(e.target.value) / 100;
                  if (prefs.glass === 'solid') {
                    vm.setPreference('glass', 'regular');
                  }
                  vm.setPreference('foregroundOpacity', next);
                }}
              />
            </label>
          </div>

          <LiquidSegment
            label="玻璃质感"
            value={prefs.glass}
            options={GLASS_OPTIONS}
            onChange={(v) => {
              vm.setPreference('glass', v);
              if (v !== 'solid') {
                vm.setPreference('foregroundOpacity', GLASS_PRESET_ALPHA[v]);
              }
            }}
          />

          <div className="lg-field">
            <span className="lg-field-label">
              {hasImage ? '底色氛围（无背景图时显示）' : '底色氛围'}
            </span>
            <div className="lg-swatches" role="radiogroup" aria-label="底色氛围">
              {AMBIENT_OPTIONS.map(([id, label, gradient]) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={prefs.ambient === id}
                  className="lg-swatch lg-ripple-host"
                  onClick={() => vm.setPreference('ambient', id)}
                >
                  <span className="lg-swatch-orb" style={{ background: gradient }} />
                  <span className="lg-swatch-label">{label}</span>
                </button>
              ))}
            </div>
          </div>

          <LiquidSegment
            label="动效强度"
            value={prefs.motion}
            options={MOTION_OPTIONS}
            onChange={(v) => vm.setPreference('motion', v)}
          />

          <div className="lg-toggle-list">
            <LiquidToggle
              icon={<Droplets size={16} />}
              label="高光追踪"
              hint="玻璃表面跟随指针折射高光"
              checked={prefs.specular}
              onChange={(v) => vm.setPreference('specular', v)}
            />
            <LiquidToggle
              icon={<Hand size={16} />}
              label="滑动切换"
              hint="竖屏下左右滑动切换剧场 / 桌边 / 画布"
              checked={prefs.swipeNavigation}
              onChange={(v) => vm.setPreference('swipeNavigation', v)}
            />
            <LiquidToggle
              icon={<Vibrate size={16} />}
              label="触感反馈"
              hint="切换分区时轻微震动（设备支持时）"
              checked={prefs.haptics}
              onChange={(v) => vm.setPreference('haptics', v)}
            />
            <LiquidToggle
              icon={<Lock size={16} />}
              label="纯玩家防剧透锁定"
              hint="隐藏 KP 幕后视角与 L4 秘密，防止手滑切视角剧透"
              checked={prefs.purePlLock}
              onChange={(v) => vm.setPreference('purePlLock', v)}
            />
          </div>
        </div>

        <footer className="lg-panel-foot">
          <span className="lg-panel-foot-note">
            {layoutMode === 'portrait' ? <Waves size={13} /> : <Orbit size={13} />}
            {layoutMode === 'portrait' ? '竖屏单区布局' : '桌面三区布局'}
          </span>
          <button type="button" className="btn-quiet" onClick={vm.resetPreferences}>
            <RotateCcw size={13} />
            恢复默认
          </button>
        </footer>
      </div>
    </div>
  );
};
