import { describe, expect, it } from 'bun:test';
import { createAppModelStore } from '../../models/appStore';
import {
  DEFAULT_APPEARANCE,
  createHttpAppearanceRepository,
  createLayeredAppearanceRepository,
  normalizeAppearance,
  type AppearancePreferences,
  type AppearanceRepository,
} from '../../models/appearanceRepository';
import {
  createAppearanceViewModel,
  resolveEffectiveMotion,
  type ViewportProbe,
} from '../appearanceViewModel';
import type { MobileTabId } from '../../types/trpg';

function memoryRepo(initial?: Partial<AppearancePreferences>) {
  let saved: AppearancePreferences = { ...DEFAULT_APPEARANCE, ...initial };
  const saves: AppearancePreferences[] = [];
  const repo: AppearanceRepository = {
    load: async () => saved,
    save: async (prefs) => {
      saved = prefs;
      saves.push(prefs);
    },
  };
  return { repo, saves, get saved() { return saved; } };
}

function fakeViewport(portrait = false, reduced = false) {
  const listeners = new Set<() => void>();
  const state = { portrait, reduced };
  const probe: ViewportProbe = {
    isPortraitLayout: () => state.portrait,
    prefersReducedMotion: () => state.reduced,
    subscribe: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return {
    probe,
    set(next: Partial<typeof state>) {
      Object.assign(state, next);
      listeners.forEach((cb) => cb());
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(opts: { portrait?: boolean; reduced?: boolean; prefs?: Partial<AppearancePreferences> } = {}) {
  const appStore = createAppModelStore();
  const mem = memoryRepo(opts.prefs);
  const vp = fakeViewport(opts.portrait, opts.reduced);
  const tabs: MobileTabId[] = [];
  const vibrations: number[] = [];
  const vm = createAppearanceViewModel({
    repo: mem.repo,
    viewport: vp.probe,
    appStore,
    setMobileTab: (tab) => {
      tabs.push(tab);
      appStore.setState({ mobileTab: tab });
    },
    vibrate: (ms) => vibrations.push(ms),
  });
  return { appStore, mem, vp, vm, tabs, vibrations };
}

describe('appearance model', () => {
  it('normalizes unknown payloads to defaults', () => {
    expect(normalizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(normalizeAppearance({ glass: 'nope', motion: 'full', specular: 'x' })).toEqual({
      ...DEFAULT_APPEARANCE,
      motion: 'full',
    });
    expect(normalizeAppearance({ foregroundOpacity: 0.01 }).foregroundOpacity).toBe(0.12);
    expect(normalizeAppearance({ foregroundOpacity: 2.5 }).foregroundOpacity).toBe(0.95);
    expect(normalizeAppearance({ foregroundOpacity: 'nan' }).foregroundOpacity).toBe(
      DEFAULT_APPEARANCE.foregroundOpacity
    );
  });

  it('resolves motion against the OS preference', () => {
    expect(resolveEffectiveMotion({ ...DEFAULT_APPEARANCE, motion: 'system' }, true)).toBe('reduced');
    expect(resolveEffectiveMotion({ ...DEFAULT_APPEARANCE, motion: 'system' }, false)).toBe('full');
    expect(resolveEffectiveMotion({ ...DEFAULT_APPEARANCE, motion: 'full' }, true)).toBe('full');
    expect(resolveEffectiveMotion({ ...DEFAULT_APPEARANCE, motion: 'reduced' }, false)).toBe('reduced');
  });

  it('layered repo falls back to local when remote endpoint is missing', async () => {
    const local = memoryRepo({ glass: 'frosted' });
    let calls = 0;
    const remote = createHttpAppearanceRepository(async () => {
      calls += 1;
      return new Response('not found', { status: 404 });
    });
    const layered = createLayeredAppearanceRepository(local.repo, remote);
    expect((await layered.load()).glass).toBe('frosted');
    await layered.save({ ...DEFAULT_APPEARANCE, glass: 'clear' });
    expect(local.saved.glass).toBe('clear');
    // remote marked unavailable after first failure: no further requests
    expect(calls).toBe(1);
  });

  it('layered repo prefers remote and mirrors it locally when available', async () => {
    const local = memoryRepo();
    const remote = createHttpAppearanceRepository(
      async () =>
        new Response(JSON.stringify({ preferences: { ambient: 'ember' } }), { status: 200 })
    );
    const prefs = await createLayeredAppearanceRepository(local.repo, remote).load();
    expect(prefs.ambient).toBe('ember');
    expect(local.saved.ambient).toBe('ember');
  });
});

describe('appearanceViewModel', () => {
  it('loads persisted prefs on init and derives effective motion', async () => {
    const { vm } = setup({ reduced: true, prefs: { glass: 'solid' } });
    const dispose = vm.init();
    await flush();
    const s = vm.store.getState();
    expect(s.loaded).toBe(true);
    expect(s.prefs.glass).toBe('solid');
    expect(s.effectiveMotion).toBe('reduced');
    dispose();
  });

  it('persists preference changes', async () => {
    const { vm, mem } = setup();
    vm.setPreference('ambient', 'abyss');
    await flush();
    expect(vm.store.getState().prefs.ambient).toBe('abyss');
    expect(mem.saves.at(-1)?.ambient).toBe('abyss');
    vm.resetPreferences();
    expect(vm.store.getState().prefs).toEqual(DEFAULT_APPEARANCE);
  });

  it('tracks layout mode from the viewport probe', () => {
    const { vm, vp } = setup({ portrait: false });
    const dispose = vm.init();
    expect(vm.store.getState().layoutMode).toBe('desktop');
    vp.set({ portrait: true });
    expect(vm.store.getState().layoutMode).toBe('portrait');
    vm.openMenu();
    expect(vm.store.getState().menuOpen).toBe(true);
    vp.set({ portrait: false });
    expect(vm.store.getState().menuOpen).toBe(false);
    dispose();
  });

  it('navigates tabs with direction + haptics, and steps for swipes', () => {
    const { vm, appStore, tabs, vibrations } = setup({ portrait: true });
    appStore.setState({ mobileTab: 'stage' });
    vm.navigateTab('canvas');
    expect(vm.store.getState().tabDirection).toBe(1);
    expect(tabs).toEqual(['canvas']);
    expect(vibrations).toHaveLength(1);

    expect(vm.stepTab(-1)).toBe(true);
    expect(appStore.getState().mobileTab).toBe('table');
    expect(vm.store.getState().tabDirection).toBe(-1);

    appStore.setState({ mobileTab: 'stage' });
    expect(vm.stepTab(-1)).toBe(false);

    vm.setPreference('haptics', false);
    vm.navigateTab('table');
    expect(vibrations).toHaveLength(2);
  });

  it('panel and menu are mutually exclusive', () => {
    const { vm } = setup({ portrait: true });
    vm.openMenu();
    vm.togglePanel();
    expect(vm.store.getState().panelOpen).toBe(true);
    expect(vm.store.getState().menuOpen).toBe(false);
    vm.openMenu();
    expect(vm.store.getState().panelOpen).toBe(false);
  });
});
