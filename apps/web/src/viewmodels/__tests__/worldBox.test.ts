import { describe, expect, it } from 'bun:test';
import { createAppModelStore } from '../../models/appStore';
import { createWorldBoxViewModel, type WorldBoxApiAdapter } from '../worldBoxViewModel';
import type { CampaignSnapshot, WorldBoxView } from '../../types/trpg';

function makeMinimalCampaign(): CampaignSnapshot {
  return {
    id: 'camp-wb-ui',
    title: '沧溟测试团',
    subtitle: '',
    currentLocation: '临渊城',
    currentTime: '20:00',
    clockProgress: 0,
    phase: 'ooc_discuss',
    channels: [{ id: 'main', name: '主桌', kind: 'main', memberIds: [], createdBy: 'system', createdAt: '00:00' }],
    puppets: [],
    agents: [],
    lore: [],
    stageEntries: [],
    tableMessages: [],
    rules: [],
    zones: [],
    quests: [],
    assets: [],
    widgets: [],
    activeWidgetId: '',
    bridgeLogs: [],
    modelConfig: {
      puppetLiveEnabled: false,
      puppetBaseUrl: '',
      puppetApiKey: '',
      puppetModel: '',
      agentMode: 'demo',
      agentBaseUrl: '',
      agentApiKey: '',
      agentModel: '',
    },
  };
}

describe('worldBoxViewModel', () => {
  it('clears KP screenshot on switch to player, caches mapOps by revision, and drops stale async responses', async () => {
    const appStore = createAppModelStore();
    appStore.setState((s) => ({ ...s, userRole: 'human_kp', campaign: makeMinimalCampaign() }));

    let mapOpsCalls = 0;
    let resolveSlowKp!: (val: { ok: boolean; worldBox: WorldBoxView }) => void;

    const kpView: WorldBoxView = {
      perspective: 'kp',
      initialized: true,
      connectionStatus: 'ready',
      readOnlyMode: false,
      lastError: null,
      title: '沧溟界',
      blueprintPath: 'worldbox/cangming.json',
      activeSlot: 'save4',
      activeSavePath: null,
      protectedSlots: ['save1', 'save2', 'save3', 'save5'],
      tick: 42,
      paused: true,
      speedId: 'x1',
      mapDimensions: { width: 256, height: 256 },
      uiState: null,
      worldState: null,
      kingdoms: [],
      cities: [],
      speeds: ['x1', 'x2'],
      terrainOpCount: 4991,
      terrainRevision: 'rev-1',
      regions: [],
      landmarks: [],
      bindings: [],
      overlayRules: { calendar: '太玄3047', eraTags: [], activeConditions: [], notes: [] },
      chronicle: [],
      checkpoints: [],
      screenshotMeta: { available: true },
      buildProgress: { running: false, phase: 'idle', completedOps: 0, totalOps: 0 },
      lastSyncedAt: null,
    };

    const fogView: WorldBoxView = {
      perspective: 'player',
      viewerId: 'human_pl',
      initialized: true,
      connected: true,
      title: '沧溟界',
      tick: 42,
      paused: true,
      mapDimensions: { width: 256, height: 256 },
      calendar: '太玄3047',
      eraTags: [],
      activeConditions: [],
      terrainOpCount: 4991,
      terrainRevision: 'rev-1',
      visibleRegions: [],
      visibleLandmarks: [],
      visibleBindings: [],
      visibleChronicle: [],
      lastSyncedAt: null,
    };

    const mockApi: WorldBoxApiAdapter = {
      getWorldBox: (role) => {
        if (role === 'human_kp') {
          return new Promise<{ ok: boolean; worldBox: WorldBoxView }>((resolve) => {
            resolveSlowKp = resolve;
          });
        }
        return Promise.resolve({ ok: true, worldBox: fogView });
      },
      getWorldBoxMapOps: async () => {
        mapOpsCalls++;
        return { ok: true, revision: 'rev-1', width: 256, height: 256, ops: [] };
      },
      getWorldBoxScreenshot: async () => ({
        ok: true,
        screenshot: { mimeType: 'image/png', dataBase64: 'AA==', capturedAt: 'now', tick: 42 },
      }),
      connectWorldBox: async () => ({ ok: true, worldBox: kpView }),
      disconnectWorldBox: async () => ({ ok: true, worldBox: kpView }),
      probeWorldBox: async () => ({ ok: true, worldBox: kpView }),
      syncWorldBox: async () => ({ ok: true, worldBox: kpView, newEvents: [] }),
      controlWorldBox: async () => ({ ok: true, worldBox: kpView }),
      executeWorldBoxAction: async () => ({ ok: true, worldBox: kpView, result: {} }),
      importWorldBoxBlueprint: async () => ({ ok: true, worldBox: kpView }),
      buildWorldBoxBlueprint: async () => ({
        ok: true,
        dryRun: true,
        allocatedSlot: 'save6',
        savedPath: null,
        stats: { terrainOps: 4991, powerOps: 0, spawns: 42, bindingsCreated: 12 },
        worldBox: kpView,
      }),
      loadWorldBoxNativeArchive: async () => ({
        ok: true,
        archiveRelPath: 'worldbox/cangming.wbox',
        sha256: 'a'.repeat(64),
        bindingsAdopted: 12,
        worldBox: kpView,
      }),
      saveOrLoadWorldBox: async () => ({ ok: true, worldBox: kpView }),
      mutateWorldBoxOverlay: async () => ({ ok: true, worldBox: kpView }),
    };

    const vm = createWorldBoxViewModel(appStore, mockApi);

    // Capture KP screenshot first
    await vm.captureScreenshot(true);
    expect(vm.store.getState().screenshot).not.toBeNull();
    expect(vm.store.getState().mapViewMode).toBe('screenshot');

    // Start slow KP load, then immediately switch to human_pl -> stale KP response must be discarded!
    const slowLoad = vm.loadWorld('human_kp');
    await vm.loadWorld('human_pl');
    expect(vm.store.getState().screenshot).toBeNull();
    expect(vm.store.getState().mapViewMode).toBe('blueprint');
    expect(appStore.getState().campaign?.worldBox?.perspective).toBe('player');

    // Now resolve the stale KP promise — must NOT overwrite player fog view!
    resolveSlowKp({ ok: true, worldBox: kpView });
    await slowLoad;
    expect(appStore.getState().campaign?.worldBox?.perspective).toBe('player');

    // Map ops cached for rev-1 -> second ensureMapOps does not re-fetch
    const callsBefore = mapOpsCalls;
    await vm.ensureMapOps('human_pl', false);
    expect(mapOpsCalls).toBe(callsBefore);
  });
});
