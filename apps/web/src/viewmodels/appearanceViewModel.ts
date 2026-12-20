import { createObservableStore, type ObservableStore } from '../mvvm/observableStore';
import {
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  type AppearancePreferences,
  type AppearanceRepository,
} from '../models/appearanceRepository';
import type { AppModelState } from '../models/appStore';
import type { MobileTabId, UserRole } from '../types/trpg';

export type LayoutMode = 'desktop' | 'portrait';

/**
 * Media query that decides when the single-pane portrait shell is used.
 * Covers phones (any orientation below 1024px) AND portrait tablets up to
 * 1400px wide (iPad Pro portrait), where three columns would be cramped.
 */
export const PORTRAIT_LAYOUT_QUERY =
  '(max-width: 1023px), (orientation: portrait) and (max-width: 1400px)';
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Environment port so the VM stays testable without a DOM. */
export interface ViewportProbe {
  isPortraitLayout: () => boolean;
  prefersReducedMotion: () => boolean;
  subscribe: (onChange: () => void) => () => void;
}

export const MOBILE_TAB_ORDER: ReadonlyArray<MobileTabId> = ['stage', 'table', 'canvas'];

export interface AppearanceState {
  prefs: AppearancePreferences;
  loaded: boolean;
  panelOpen: boolean;
  /** Portrait-only glass action sheet (roles, roster, assets, export, settings). */
  menuOpen: boolean;
  layoutMode: LayoutMode;
  systemReducedMotion: boolean;
  /** Resolved motion level after combining preference + OS setting. */
  effectiveMotion: 'full' | 'reduced';
  /** -1 = navigated left, 1 = navigated right, 0 = initial. Drives page transitions. */
  tabDirection: -1 | 0 | 1;
}

export interface AppearanceViewModel {
  store: ObservableStore<AppearanceState>;
  init: () => () => void;
  setPreference: <K extends keyof AppearancePreferences>(
    key: K,
    value: AppearancePreferences[K]
  ) => void;
  resetPreferences: () => void;
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  openMenu: () => void;
  closeMenu: () => void;
  /** Navigate to a portrait tab while recording slide direction. */
  navigateTab: (tab: MobileTabId) => void;
  /** Step to the neighbouring portrait tab (swipe gestures). Returns true if moved. */
  stepTab: (delta: -1 | 1) => boolean;
}

/**
 * Adapts copy written for the desktop three-pane layout to the current shell:
 * drops keyboard-only hints (Shift+Enter) and pane-direction words that make
 * no sense when only one pane is visible.
 */
export function adaptCopyForLayout(text: string, layoutMode: LayoutMode): string {
  if (layoutMode !== 'portrait') return text;
  return text
    .replace(/[（(]\s*Shift\s*\+\s*Enter\s*换行\s*[)）]/g, '')
    .replace(/右侧(自定义)?画布/g, '画布')
    .replace(/左侧聊天区/g, '聊天区');
}

export function resolveEffectiveMotion(
  prefs: AppearancePreferences,
  systemReducedMotion: boolean
): 'full' | 'reduced' {
  if (prefs.motion === 'full') return 'full';
  if (prefs.motion === 'reduced') return 'reduced';
  return systemReducedMotion ? 'reduced' : 'full';
}

export const browserViewportProbe: ViewportProbe = {
  isPortraitLayout: () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(PORTRAIT_LAYOUT_QUERY).matches
      : false,
  prefersReducedMotion: () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(REDUCED_MOTION_QUERY).matches
      : false,
  subscribe: (onChange) => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return () => {};
    }
    const queries = [PORTRAIT_LAYOUT_QUERY, REDUCED_MOTION_QUERY].map((q) => window.matchMedia(q));
    queries.forEach((mql) => mql.addEventListener('change', onChange));
    window.addEventListener('orientationchange', onChange);
    return () => {
      queries.forEach((mql) => mql.removeEventListener('change', onChange));
      window.removeEventListener('orientationchange', onChange);
    };
  },
};

export interface AppearanceViewModelDeps {
  repo: AppearanceRepository;
  viewport?: ViewportProbe;
  appStore: ObservableStore<AppModelState>;
  setMobileTab: (tab: MobileTabId) => void;
  setUserRole?: (role: UserRole) => void;
  vibrate?: (ms: number) => void;
}

export function createAppearanceViewModel(deps: AppearanceViewModelDeps): AppearanceViewModel {
  const viewport = deps.viewport ?? browserViewportProbe;
  const vibrate =
    deps.vibrate ??
    ((ms: number) => {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(ms);
        } catch {
          // unsupported — ignore
        }
      }
    });

  const initialReduced = viewport.prefersReducedMotion();
  const store = createObservableStore<AppearanceState>({
    prefs: { ...DEFAULT_APPEARANCE },
    loaded: false,
    panelOpen: false,
    menuOpen: false,
    layoutMode: viewport.isPortraitLayout() ? 'portrait' : 'desktop',
    systemReducedMotion: initialReduced,
    effectiveMotion: resolveEffectiveMotion(DEFAULT_APPEARANCE, initialReduced),
    tabDirection: 0,
  });

  const enforcePurePlLock = (prefs: AppearancePreferences) => {
    if (!prefs.purePlLock) return;
    if (deps.appStore.getState().userRole === 'human_kp') {
      if (deps.setUserRole) {
        deps.setUserRole('human_pl');
      } else {
        deps.appStore.setState({ userRole: 'human_pl' });
      }
    }
  };

  const applyPrefs = (prefs: AppearancePreferences, loaded = true) => {
    const { systemReducedMotion } = store.getState();
    store.setState({
      prefs,
      loaded,
      effectiveMotion: resolveEffectiveMotion(prefs, systemReducedMotion),
    });
    enforcePurePlLock(prefs);
  };

  const syncViewport = () => {
    const systemReducedMotion = viewport.prefersReducedMotion();
    const layoutMode: LayoutMode = viewport.isPortraitLayout() ? 'portrait' : 'desktop';
    store.setState({
      layoutMode,
      menuOpen: layoutMode === 'portrait' ? store.getState().menuOpen : false,
      systemReducedMotion,
      effectiveMotion: resolveEffectiveMotion(store.getState().prefs, systemReducedMotion),
    });
  };

  let generation = 0;

  const init = (): (() => void) => {
    const myGen = ++generation;
    syncViewport();
    void deps.repo
      .load()
      .then((prefs) => {
        if (myGen !== generation) return;
        applyPrefs(normalizeAppearance(prefs));
      })
      .catch(() => {
        if (myGen !== generation) return;
        store.setState({ loaded: true });
      });

    const unsubViewport = viewport.subscribe(syncViewport);
    const unsubRepo = deps.repo.subscribe?.((prefs) => applyPrefs(normalizeAppearance(prefs)));

    return () => {
      generation += 1;
      unsubViewport();
      unsubRepo?.();
    };
  };

  const persist = (prefs: AppearancePreferences) => {
    void deps.repo.save(prefs).catch(() => {
      // persistence is best-effort; UI already reflects the change
    });
  };

  const setPreference: AppearanceViewModel['setPreference'] = (key, value) => {
    const prefs = { ...store.getState().prefs, [key]: value };
    applyPrefs(prefs);
    persist(prefs);
  };

  const resetPreferences = () => {
    const prefs = { ...DEFAULT_APPEARANCE };
    applyPrefs(prefs);
    persist(prefs);
  };

  const navigateTab = (tab: MobileTabId) => {
    const current = deps.appStore.getState().mobileTab;
    if (current === tab) return;
    const from = MOBILE_TAB_ORDER.indexOf(current);
    const to = MOBILE_TAB_ORDER.indexOf(tab);
    store.setState({ tabDirection: to > from ? 1 : -1 });
    if (store.getState().prefs.haptics) vibrate(8);
    deps.setMobileTab(tab);
  };

  const stepTab = (delta: -1 | 1): boolean => {
    const current = deps.appStore.getState().mobileTab;
    const idx = MOBILE_TAB_ORDER.indexOf(current);
    const next = MOBILE_TAB_ORDER[idx + delta];
    if (!next) return false;
    navigateTab(next);
    return true;
  };

  return {
    store,
    init,
    setPreference,
    resetPreferences,
    openPanel: () => store.setState({ panelOpen: true }),
    closePanel: () => store.setState({ panelOpen: false }),
    togglePanel: () =>
      store.setState({ panelOpen: !store.getState().panelOpen, menuOpen: false }),
    openMenu: () => store.setState({ menuOpen: true, panelOpen: false }),
    closeMenu: () => store.setState({ menuOpen: false }),
    navigateTab,
    stepTab,
  };
}
