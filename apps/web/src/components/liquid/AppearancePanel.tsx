import React, { useEffect, useRef } from 'react';
import { Droplets, Hand, Orbit, RotateCcw, Sparkles, Vibrate, Waves, X } from 'lucide-react';
import { useAppearanceSelector, useAppearanceViewModel } from '../../viewmodels';
import type {
  AmbientTheme,
  GlassIntensity,
  MotionPreference,
} from '../../models/appearanceRepository';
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

const AMBIENT_OPTIONS: ReadonlyArray<[AmbientTheme, string, string]> = [
  ['aurora', '极光', 'linear-gradient(135deg,#2dd4bf,#818cf8 55%,#f0abfc)'],
  ['ember', '余烬', 'linear-gradient(135deg,#f59e0b,#ef4444 55%,#a855f7)'],
  ['abyss', '深渊', 'linear-gradient(135deg,#0ea5e9,#1e3a8a 55%,#14b8a6)'],
  ['off', '关闭', 'linear-gradient(135deg,#1f2937,#111827)'],
];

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
 * Glass popover (desktop) / bottom sheet (portrait) bound to appearanceVM.
 */
export const AppearancePanel: React.FC = () => {
  const vm = useAppearanceViewModel();
  const { open, prefs, layoutMode } = useAppearanceSelector((s) => ({
    open: s.panelOpen,
    prefs: s.prefs,
    layoutMode: s.layoutMode,
  }));
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') vm.closePanel();
    };
    window.addEventListener('keydown', onKey);
    panelRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [open, vm]);

  if (!open) return null;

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
          <div className="lg-field">
            <span className="lg-field-label">环境光</span>
            <div className="lg-swatches" role="radiogroup" aria-label="环境光">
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
            label="玻璃质感"
            value={prefs.glass}
            options={GLASS_OPTIONS}
            onChange={(v) => vm.setPreference('glass', v)}
          />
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
