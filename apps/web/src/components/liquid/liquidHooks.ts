import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { AppearancePreferences } from '../../models/appearanceRepository';

/* -------------------------------------------------------------------------- */
/* Document sync: reflect VM state as data-attributes on <html>                */
/* -------------------------------------------------------------------------- */

export function useAppearanceDocumentSync(opts: {
  prefs: AppearancePreferences;
  effectiveMotion: 'full' | 'reduced';
  layoutMode: 'desktop' | 'portrait';
  hasBackdropImage?: boolean;
}): void {
  const { prefs, effectiveMotion, layoutMode, hasBackdropImage } = opts;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.dataset.motion = effectiveMotion;
    root.dataset.glass = prefs.glass;
    root.dataset.ambient = prefs.ambient;
    root.dataset.specular = prefs.specular ? 'on' : 'off';
    root.dataset.layout = layoutMode;
    root.dataset.backdropImage = hasBackdropImage ? 'on' : 'off';

    if (prefs.glass === 'solid') {
      root.style.removeProperty('--lg-fg-alpha');
      root.style.removeProperty('--lg-fg-alpha-strong');
      root.style.removeProperty('--lg-fg-alpha-panel');
      root.style.removeProperty('--lg-fg-alpha-modal');
    } else {
      const alpha = Math.min(0.95, Math.max(0.12, prefs.foregroundOpacity ?? 0.48));
      root.style.setProperty('--lg-fg-alpha', alpha.toFixed(2));
      root.style.setProperty('--lg-fg-alpha-strong', Math.min(0.96, alpha + 0.22).toFixed(2));
      root.style.setProperty('--lg-fg-alpha-panel', Math.min(0.95, alpha + 0.14).toFixed(2));
      root.style.setProperty(
        '--lg-fg-alpha-modal',
        Math.min(0.97, Math.max(0.68, alpha + 0.38)).toFixed(2)
      );
    }
  }, [
    prefs.glass,
    prefs.foregroundOpacity,
    prefs.ambient,
    prefs.specular,
    effectiveMotion,
    layoutMode,
    hasBackdropImage,
  ]);
}

/* -------------------------------------------------------------------------- */
/* Global liquid interactions: pointer specular sheen + press ripple            */
/* -------------------------------------------------------------------------- */

const SHEEN_SELECTOR = [
  '.pane',
  '.topbar',
  '.modal-sheet',
  '.settings-window',
  '.omp-picker-window',
  '.agent-wb-window',
  '.lg-panel',
  '.lg-sheen',
].join(',');

const RIPPLE_SELECTOR = [
  '.btn-primary',
  '.btn-quiet',
  '.segmented-item',
  '.mobile-nav-btn',
  '.canvas-tab',
  '.lg-chip',
  '.lg-ripple-host',
].join(',');

/**
 * Installs ONE delegated listener set on the document so the ~30k-line legacy
 * component tree gets liquid feedback without per-component changes.
 */
export function useLiquidInteractions(opts: {
  specular: boolean;
  motion: 'full' | 'reduced';
}): void {
  const { specular, motion } = opts;

  useEffect(() => {
    if (typeof document === 'undefined' || motion === 'reduced') return;

    let raf = 0;
    let current: HTMLElement | null = null;
    let px = 0;
    let py = 0;

    const flush = () => {
      raf = 0;
      if (!current) return;
      const rect = current.getBoundingClientRect();
      current.style.setProperty('--lg-mx', `${px - rect.left}px`);
      current.style.setProperty('--lg-my', `${py - rect.top}px`);
    };

    const release = (el: HTMLElement | null) => {
      if (el) el.removeAttribute('data-lg-lit');
    };

    const onMove = (e: PointerEvent) => {
      if (!specular || e.pointerType === 'touch') return;
      const target = (e.target as Element | null)?.closest?.(SHEEN_SELECTOR) as HTMLElement | null;
      if (target !== current) {
        release(current);
        current = target;
        if (current) current.setAttribute('data-lg-lit', '');
      }
      px = e.clientX;
      py = e.clientY;
      if (!raf) raf = requestAnimationFrame(flush);
    };

    const onLeaveWindow = () => {
      release(current);
      current = null;
    };

    const onDown = (e: PointerEvent) => {
      const host = (e.target as Element | null)?.closest?.(RIPPLE_SELECTOR) as HTMLElement | null;
      if (!host || (host as HTMLButtonElement).disabled) return;
      const rect = host.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 2.2;
      const ripple = document.createElement('span');
      ripple.className = 'lg-ripple';
      ripple.style.width = ripple.style.height = `${size}px`;
      ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
      ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
      host.appendChild(ripple);
      const cleanup = () => ripple.remove();
      ripple.addEventListener('animationend', cleanup, { once: true });
      window.setTimeout(cleanup, 900);
    };

    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerdown', onDown, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeaveWindow);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      release(current);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerdown', onDown);
      document.documentElement.removeEventListener('pointerleave', onLeaveWindow);
    };
  }, [specular, motion]);
}

/* -------------------------------------------------------------------------- */
/* Sliding liquid indicator for segmented groups                               */
/* -------------------------------------------------------------------------- */

export interface IndicatorRect {
  x: number;
  width: number;
  ready: boolean;
}

/**
 * Measures the active child (aria-pressed / aria-selected = true) inside
 * `containerRef` and returns its geometry so a glass pill can glide to it.
 */
export function useSlidingIndicator<T extends HTMLElement>(
  activeKey: string | number | null | undefined
): [RefObject<T | null>, IndicatorRect] {
  const containerRef = useRef<T | null>(null);
  const [rect, setRect] = useState<IndicatorRect>({ x: 0, width: 0, ready: false });

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const active = container.querySelector<HTMLElement>(
        '[aria-pressed="true"], [aria-selected="true"]'
      );
      if (!active) {
        setRect((r) => (r.ready ? { ...r, ready: false } : r));
        return;
      }
      const next = { x: active.offsetLeft, width: active.offsetWidth, ready: true };
      setRect((r) => (r.x === next.x && r.width === next.width && r.ready ? r : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, [activeKey]);

  return [containerRef, rect];
}

/* -------------------------------------------------------------------------- */
/* Horizontal swipe navigation for the portrait shell                          */
/* -------------------------------------------------------------------------- */

const SWIPE_IGNORE =
  'input, textarea, select, [contenteditable="true"], iframe, canvas, svg:not(.lucide), .no-swipe, .modal-backdrop';

function hasHorizontalScroll(start: Element | null, stop: Element): boolean {
  let el: Element | null = start;
  while (el && el !== stop) {
    if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 2) {
      const ox = getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Follow-the-finger swipe: writes `--lg-swipe` (px, damped) on the container
 * during the drag, then calls `onSwipe(±1)` when the gesture commits.
 */
export function useSwipeNavigation(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  onSwipe: (delta: -1 | 1) => boolean
): void {
  const onSwipeRef = useRef(onSwipe);
  onSwipeRef.current = onSwipe;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    let startX = 0;
    let startY = 0;
    let startT = 0;
    let tracking = false;
    let locked: 'x' | 'y' | null = null;

    const setDrag = (dx: number) => {
      el.style.setProperty('--lg-swipe', `${dx}px`);
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const target = e.target as Element;
      if (target.closest(SWIPE_IGNORE) || hasHorizontalScroll(target, el)) return;
      tracking = true;
      locked = null;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startT = performance.now();
    };

    const onMove = (e: TouchEvent) => {
      if (!tracking) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (!locked && Math.hypot(dx, dy) > 10) {
        locked = Math.abs(dx) > Math.abs(dy) * 1.3 ? 'x' : 'y';
        if (locked === 'x') el.setAttribute('data-lg-dragging', '');
      }
      if (locked === 'x') {
        // Rubber-band damping so the pane feels viscous.
        const damped = Math.sign(dx) * Math.min(90, Math.pow(Math.abs(dx), 0.82));
        setDrag(damped);
      }
    };

    const onEnd = (e: TouchEvent) => {
      if (!tracking) return;
      tracking = false;
      el.removeAttribute('data-lg-dragging');
      setDrag(0);
      if (locked !== 'x') return;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - startX;
      const dt = performance.now() - startT;
      const velocity = Math.abs(dx) / Math.max(dt, 1);
      if (Math.abs(dx) > 70 || (Math.abs(dx) > 30 && velocity > 0.5)) {
        onSwipeRef.current(dx < 0 ? 1 : -1);
      }
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
      el.removeAttribute('data-lg-dragging');
      setDrag(0);
    };
  }, [ref, enabled]);
}
