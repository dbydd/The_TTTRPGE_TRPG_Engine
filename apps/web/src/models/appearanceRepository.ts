/**
 * Appearance / Liquid-Glass UI preference model layer.
 *
 * MVVM contract:
 *  - `AppearancePreferences` is the pure Model.
 *  - `AppearanceRepository` is the persistence port consumed by
 *    `appearanceViewModel`. Views never touch storage directly.
 *
 * Implementations shipped here:
 *  - `localAppearanceRepository`  — browser localStorage (works offline, default).
 *  - `createHttpAppearanceRepository` — talks to the backend contract
 *    `GET/PUT /api/ui/preferences` (NOT implemented server-side yet — see
 *    docs/FRONTEND_LIQUID_GLASS.md for the spec handed to the backend agent).
 *  - `createLayeredAppearanceRepository` — local-first, remote-sync composite.
 *    Remote failures (404 / offline) are swallowed so the UI never blocks.
 */

export type MotionPreference = 'system' | 'full' | 'reduced';
export type GlassIntensity = 'clear' | 'regular' | 'frosted' | 'solid';
export type AmbientTheme = 'aurora' | 'ember' | 'abyss' | 'off';

export interface AppearancePreferences {
  /** Animation level. `system` follows `prefers-reduced-motion`. */
  motion: MotionPreference;
  /** Glass translucency. `solid` disables backdrop blur (performance mode). */
  glass: GlassIntensity;
  /** Foreground glass panel opacity (0.12 ~ 0.95). Lower lets the background artwork show through. */
  foregroundOpacity: number;
  /** Animated ambient backdrop palette behind the glass layers. */
  ambient: AmbientTheme;
  /** Pointer-tracked specular highlight on glass surfaces. */
  specular: boolean;
  /** Horizontal swipe to switch panes in the portrait layout. */
  swipeNavigation: boolean;
  /** Haptic tick (navigator.vibrate) on portrait tab switches, where supported. */
  haptics: boolean;
  /** Anti-spoiler pure player lock: hides KP perspective switch & forces human_pl. */
  purePlLock: boolean;
}

export const DEFAULT_APPEARANCE: AppearancePreferences = {
  motion: 'system',
  glass: 'regular',
  foregroundOpacity: 0.48,
  ambient: 'abyss',
  specular: true,
  swipeNavigation: true,
  haptics: true,
  purePlLock: false,
};

const MOTION_VALUES: ReadonlyArray<MotionPreference> = ['system', 'full', 'reduced'];
const GLASS_VALUES: ReadonlyArray<GlassIntensity> = ['clear', 'regular', 'frosted', 'solid'];
const AMBIENT_VALUES: ReadonlyArray<AmbientTheme> = ['aurora', 'ember', 'abyss', 'off'];

export function clampForegroundOpacity(value: unknown, fallback = DEFAULT_APPEARANCE.foregroundOpacity): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(0.95, Math.max(0.12, value)) * 100) / 100;
}

/** Defensive normalizer: unknown / partial / legacy payloads collapse to defaults. */
export function normalizeAppearance(raw: unknown): AppearancePreferences {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const pick = <T>(value: unknown, allowed: ReadonlyArray<T>, fallback: T): T =>
    allowed.includes(value as T) ? (value as T) : fallback;
  const bool = (value: unknown, fallback: boolean): boolean =>
    typeof value === 'boolean' ? value : fallback;
  return {
    motion: pick(src.motion, MOTION_VALUES, DEFAULT_APPEARANCE.motion),
    glass: pick(src.glass, GLASS_VALUES, DEFAULT_APPEARANCE.glass),
    foregroundOpacity: clampForegroundOpacity(src.foregroundOpacity, DEFAULT_APPEARANCE.foregroundOpacity),
    ambient: pick(src.ambient, AMBIENT_VALUES, DEFAULT_APPEARANCE.ambient),
    specular: bool(src.specular, DEFAULT_APPEARANCE.specular),
    swipeNavigation: bool(src.swipeNavigation, DEFAULT_APPEARANCE.swipeNavigation),
    haptics: bool(src.haptics, DEFAULT_APPEARANCE.haptics),
    purePlLock: bool(src.purePlLock, DEFAULT_APPEARANCE.purePlLock),
  };
}

export interface AppearanceRepository {
  /** Resolve persisted preferences (should never reject; fall back to defaults). */
  load: () => Promise<AppearancePreferences>;
  /** Persist the full preference object. */
  save: (prefs: AppearancePreferences) => Promise<void>;
  /**
   * Optional push channel (e.g. another device / tab changed prefs).
   * Backend agent: wire this to a WS `ui_preferences` event if desired.
   */
  subscribe?: (onChange: (prefs: AppearancePreferences) => void) => () => void;
}

const STORAGE_KEY = 'tttrpge.appearance.v1';

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export const localAppearanceRepository: AppearanceRepository = {
  load: async () => {
    const storage = getStorage();
    if (!storage) return { ...DEFAULT_APPEARANCE };
    try {
      const raw = storage.getItem(STORAGE_KEY);
      return normalizeAppearance(raw ? JSON.parse(raw) : null);
    } catch {
      return { ...DEFAULT_APPEARANCE };
    }
  },
  save: async (prefs) => {
    const storage = getStorage();
    if (!storage) return;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // quota / private mode — ignore
    }
  },
  subscribe: (onChange) => {
    if (typeof window === 'undefined') return () => {};
    const handler = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        onChange(normalizeAppearance(JSON.parse(event.newValue)));
      } catch {
        // ignore malformed cross-tab payloads
      }
    };
    window.addEventListener('storage', handler);
    return () => window.removeEventListener('storage', handler);
  },
};

/**
 * Backend contract (to be implemented server-side):
 *   GET  /api/ui/preferences            -> { preferences: AppearancePreferences }
 *   PUT  /api/ui/preferences  body: { preferences: AppearancePreferences }
 *                                        -> { preferences: AppearancePreferences }
 * Scope: per viewer role (header `X-TTTRPGE-Role`) inside the campaign dir,
 * e.g. persisted to `<project>/ui-preferences.json`.
 */
export type AppearanceFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export function createHttpAppearanceRepository(
  fetcher: AppearanceFetcher = (input, init) => fetch(input, init),
  getRole: () => string = () => 'human_pl'
): AppearanceRepository {
  const headers = () => ({
    'Content-Type': 'application/json',
    'X-TTTRPGE-Role': getRole(),
  });
  return {
    load: async () => {
      const res = await fetcher('/api/ui/preferences', { headers: headers() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { preferences?: unknown };
      return normalizeAppearance(body?.preferences);
    },
    save: async (prefs) => {
      const res = await fetcher('/api/ui/preferences', {
        method: 'PUT',
        headers: headers(),
        body: JSON.stringify({ preferences: prefs }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
  };
}

/**
 * Local-first composite: reads local immediately, then reconciles with the
 * remote when it is available. Writes go to both; remote errors are ignored
 * until the backend endpoint exists.
 */
export function createLayeredAppearanceRepository(
  local: AppearanceRepository,
  remote: AppearanceRepository | null
): AppearanceRepository {
  let remoteAvailable = remote !== null;
  return {
    load: async () => {
      const localPrefs = await local.load();
      if (!remote || !remoteAvailable) return localPrefs;
      try {
        const remotePrefs = await remote.load();
        await local.save(remotePrefs);
        return remotePrefs;
      } catch {
        remoteAvailable = false;
        return localPrefs;
      }
    },
    save: async (prefs) => {
      await local.save(prefs);
      if (!remote || !remoteAvailable) return;
      try {
        await remote.save(prefs);
      } catch {
        remoteAvailable = false;
      }
    },
    subscribe: (onChange) => {
      const unsubs = [local.subscribe?.(onChange), remote?.subscribe?.(onChange)].filter(
        (fn): fn is () => void => typeof fn === 'function'
      );
      return () => unsubs.forEach((fn) => fn());
    },
  };
}
