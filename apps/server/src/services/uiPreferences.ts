import fs from 'node:fs';
import path from 'node:path';
import type { UiAppearancePreferences, UserRole } from '../types';

export const UI_PREFERENCES_FILE_NAME = 'ui-preferences.json';

export const DEFAULT_UI_PREFERENCES: UiAppearancePreferences = {
  motion: 'system',
  glass: 'regular',
  foregroundOpacity: 0.48,
  ambient: 'abyss',
  specular: true,
  swipeNavigation: true,
  haptics: true,
  purePlLock: false,
};

const VALID_MOTION = new Set<UiAppearancePreferences['motion']>(['system', 'full', 'reduced']);
const VALID_GLASS = new Set<UiAppearancePreferences['glass']>(['clear', 'regular', 'frosted', 'solid']);
const VALID_AMBIENT = new Set<UiAppearancePreferences['ambient']>(['aurora', 'ember', 'abyss', 'off']);

export function normalizeUiPreferences(raw: unknown): UiAppearancePreferences {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const motion =
    typeof src.motion === 'string' && VALID_MOTION.has(src.motion as UiAppearancePreferences['motion'])
      ? (src.motion as UiAppearancePreferences['motion'])
      : DEFAULT_UI_PREFERENCES.motion;

  const glass =
    typeof src.glass === 'string' && VALID_GLASS.has(src.glass as UiAppearancePreferences['glass'])
      ? (src.glass as UiAppearancePreferences['glass'])
      : DEFAULT_UI_PREFERENCES.glass;

  let foregroundOpacity = DEFAULT_UI_PREFERENCES.foregroundOpacity;
  if (typeof src.foregroundOpacity === 'number' && Number.isFinite(src.foregroundOpacity)) {
    foregroundOpacity = Math.round(Math.max(0.12, Math.min(0.95, src.foregroundOpacity)) * 100) / 100;
  }

  const ambient =
    typeof src.ambient === 'string' && VALID_AMBIENT.has(src.ambient as UiAppearancePreferences['ambient'])
      ? (src.ambient as UiAppearancePreferences['ambient'])
      : DEFAULT_UI_PREFERENCES.ambient;

  const specular =
    typeof src.specular === 'boolean' ? src.specular : DEFAULT_UI_PREFERENCES.specular;
  const swipeNavigation =
    typeof src.swipeNavigation === 'boolean'
      ? src.swipeNavigation
      : DEFAULT_UI_PREFERENCES.swipeNavigation;
  const haptics =
    typeof src.haptics === 'boolean' ? src.haptics : DEFAULT_UI_PREFERENCES.haptics;
  const purePlLock =
    typeof src.purePlLock === 'boolean' ? src.purePlLock : DEFAULT_UI_PREFERENCES.purePlLock;

  return {
    motion,
    glass,
    foregroundOpacity,
    ambient,
    specular,
    swipeNavigation,
    haptics,
    purePlLock,
  };
}

function readAllRolePreferences(projectDir: string): Partial<Record<UserRole, UiAppearancePreferences>> {
  const filePath = path.join(projectDir, UI_PREFERENCES_FILE_NAME);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Partial<Record<UserRole, UiAppearancePreferences>> = {};
    for (const role of ['human_pl', 'human_kp', 'spectator'] as const) {
      if (parsed[role] && typeof parsed[role] === 'object') {
        out[role] = normalizeUiPreferences(parsed[role]);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadUiPreferencesForRole(
  projectDir: string,
  role: UserRole
): UiAppearancePreferences {
  const all = readAllRolePreferences(projectDir);
  return all[role] ?? { ...DEFAULT_UI_PREFERENCES };
}

export function saveUiPreferencesForRole(
  projectDir: string,
  role: UserRole,
  rawPreferences: unknown
): UiAppearancePreferences {
  const normalized = normalizeUiPreferences(rawPreferences);
  const all = readAllRolePreferences(projectDir);
  all[role] = normalized;
  const filePath = path.join(projectDir, UI_PREFERENCES_FILE_NAME);
  fs.mkdirSync(projectDir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(all, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
  return normalized;
}
