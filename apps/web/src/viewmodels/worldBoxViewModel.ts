import { trpgApi } from '../api/client';
import type { AppModelState } from '../models/appStore';
import { createObservableStore, type ObservableStore } from '../mvvm/observableStore';
import type {
  UserRole,
  WorldBoxChronicleEntry,
  WorldBoxMapOpsPayload,
  WorldBoxScreenshotFrame,
  WorldBoxView,
  WorldBoxVisibility,
} from '../types/trpg';

export type WorldBoxSection = 'overview' | 'regions' | 'factions' | 'chronicle' | 'saves';

export interface WorldBoxState {
  busyAction: string | null;
  error: string | null;
  statusMessage: string | null;
  activeSection: WorldBoxSection;
  mapViewMode: 'blueprint' | 'screenshot';
  mapOps: WorldBoxMapOpsPayload | null;
  screenshot: WorldBoxScreenshotFrame | null;
  lastDiffEvents: WorldBoxChronicleEntry[];
  selectedCoord: { x: number; y: number } | null;
  selectedRegionId: string | null;
}

export interface WorldBoxApiAdapter {
  getWorldBox: typeof trpgApi.getWorldBox;
  getWorldBoxMapOps: typeof trpgApi.getWorldBoxMapOps;
  getWorldBoxScreenshot: typeof trpgApi.getWorldBoxScreenshot;
  connectWorldBox: typeof trpgApi.connectWorldBox;
  disconnectWorldBox: typeof trpgApi.disconnectWorldBox;
  probeWorldBox: typeof trpgApi.probeWorldBox;
  syncWorldBox: typeof trpgApi.syncWorldBox;
  controlWorldBox: typeof trpgApi.controlWorldBox;
  executeWorldBoxAction: typeof trpgApi.executeWorldBoxAction;
  importWorldBoxBlueprint: typeof trpgApi.importWorldBoxBlueprint;
  buildWorldBoxBlueprint: typeof trpgApi.buildWorldBoxBlueprint;
  loadWorldBoxNativeArchive: typeof trpgApi.loadWorldBoxNativeArchive;
  saveOrLoadWorldBox: typeof trpgApi.saveOrLoadWorldBox;
  mutateWorldBoxOverlay: typeof trpgApi.mutateWorldBoxOverlay;
}

export interface WorldBoxViewModel {
  readonly store: ObservableStore<WorldBoxState>;
  setSection(section: WorldBoxSection): void;
  setMapViewMode(mode: 'blueprint' | 'screenshot'): void;
  selectCoord(coord: { x: number; y: number } | null): void;
  selectRegion(regionId: string | null): void;
  clearBanner(): void;
  loadWorld(role?: UserRole): Promise<void>;
  ensureMapOps(role?: UserRole, force?: boolean): Promise<void>;
  connect(): Promise<boolean>;
  disconnect(): Promise<boolean>;
  probe(): Promise<boolean>;
  sync(sampleRegions?: boolean): Promise<boolean>;
  captureScreenshot(fresh?: boolean): Promise<boolean>;
  control(action: 'pause' | 'resume' | 'set_speed' | 'dismiss_window', speedId?: string): Promise<boolean>;
  paintTile(params: { x: number; y: number; tileId?: string; topId?: string; radius?: number }): Promise<boolean>;
  spawnActor(params: { entityId: string; x: number; y: number; count?: number; adult?: boolean }): Promise<boolean>;
  invokePower(params: { powerId: string; x: number; y: number; radius?: number }): Promise<boolean>;
  importBlueprint(sourcePath?: string): Promise<boolean>;
  buildBlueprint(opts?: { preferredSlot?: string; dryRun?: boolean }): Promise<boolean>;
  loadNativeArchive(opts?: { archiveRelPath?: string; bindingsRelPath?: string }): Promise<boolean>;
  saveWorld(opts?: { name?: string; preferredSlot?: string; isolatedCampaignFolder?: boolean }): Promise<boolean>;
  loadSavedWorld(opts: { checkpointName?: string; pathOrSlot?: string }): Promise<boolean>;
  setRegionVisibility(
    regionId: string,
    patch: { visibility?: WorldBoxVisibility; addViewers?: string[]; removeViewers?: string[] }
  ): Promise<boolean>;
  toggleSpotlight(bindingId: string, locked: boolean): Promise<boolean>;
  addChronicleNote(params: {
    title: string;
    detail: string;
    regionId?: string;
    visibility?: WorldBoxVisibility;
  }): Promise<boolean>;
  updateOverlayRules(patch: {
    calendar?: string;
    eraTags?: string[];
    activeConditions?: string[];
  }): Promise<boolean>;
}

const INITIAL_STATE: WorldBoxState = {
  busyAction: null,
  error: null,
  statusMessage: null,
  activeSection: 'overview',
  mapViewMode: 'blueprint',
  mapOps: null,
  screenshot: null,
  lastDiffEvents: [],
  selectedCoord: null,
  selectedRegionId: null,
};

export function createWorldBoxViewModel(
  appStore: ObservableStore<AppModelState>,
  api: WorldBoxApiAdapter = trpgApi
): WorldBoxViewModel {
  const store = createObservableStore<WorldBoxState>(INITIAL_STATE);
  let loadEpoch = 0;

  function applyWorldBoxToAppStore(worldBox: WorldBoxView): void {
    appStore.setState((prev) => {
      if (!prev.campaign) return prev;
      return {
        ...prev,
        campaign: {
          ...prev.campaign,
          worldBox,
        },
      };
    });
  }

  async function ensureMapOps(role?: UserRole, force = false): Promise<void> {
    const effectiveRole = role ?? appStore.getState().userRole;
    const wb = appStore.getState().campaign?.worldBox;
    const targetRevision = wb?.terrainRevision ?? null;
    const cached = store.getState().mapOps;
    if (!force && targetRevision && cached?.revision === targetRevision) {
      return;
    }
    if (!targetRevision && !force) {
      if (cached) store.setState((s) => ({ ...s, mapOps: null }));
      return;
    }
    const epoch = loadEpoch;
    try {
      const res = await api.getWorldBoxMapOps(effectiveRole);
      if (epoch !== loadEpoch) return;
      store.setState((s) => ({
        ...s,
        mapOps: {
          revision: res.revision,
          width: res.width,
          height: res.height,
          ops: res.ops,
        },
      }));
    } catch {
      // non-fatal; map falls back to region boxes
    }
  }

  async function runKpAction(
    actionLabel: string,
    fn: () => Promise<{ worldBox?: WorldBoxView; statusMessage?: string; diffEvents?: WorldBoxChronicleEntry[] }>
  ): Promise<boolean> {
    store.setState((s) => ({ ...s, busyAction: actionLabel, error: null }));
    try {
      const res = await fn();
      if (res.worldBox) {
        applyWorldBoxToAppStore(res.worldBox);
      }
      store.setState((s) => ({
        ...s,
        busyAction: null,
        error: null,
        statusMessage: res.statusMessage ?? s.statusMessage,
        lastDiffEvents: res.diffEvents ?? s.lastDiffEvents,
      }));
      if (res.worldBox?.terrainRevision) {
        void ensureMapOps(appStore.getState().userRole, false);
      }
      return true;
    } catch (err) {
      store.setState((s) => ({
        ...s,
        busyAction: null,
        error: err instanceof Error ? err.message : String(err),
      }));
      return false;
    }
  }

  return {
    store,

    setSection(section) {
      store.setState((s) => ({ ...s, activeSection: section }));
    },

    setMapViewMode(mode) {
      store.setState((s) => ({ ...s, mapViewMode: mode }));
    },

    selectCoord(coord) {
      store.setState((s) => ({ ...s, selectedCoord: coord }));
    },

    selectRegion(regionId) {
      store.setState((s) => ({ ...s, selectedRegionId: regionId }));
    },

    clearBanner() {
      store.setState((s) => ({ ...s, error: null, statusMessage: null, lastDiffEvents: [] }));
    },

    async loadWorld(role) {
      const epoch = ++loadEpoch;
      const effectiveRole = role ?? appStore.getState().userRole;
      const isKp = effectiveRole === 'human_kp';
      // Clear KP-only screenshot immediately when switching to non-KP
      if (!isKp) {
        store.setState((s) => ({ ...s, screenshot: null, mapViewMode: 'blueprint', error: null }));
      }
      try {
        const res = await api.getWorldBox(effectiveRole);
        if (epoch !== loadEpoch) return;
        applyWorldBoxToAppStore(res.worldBox);
        await ensureMapOps(effectiveRole, true);
      } catch (err) {
        if (epoch !== loadEpoch) return;
        store.setState((s) => ({
          ...s,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    },

    ensureMapOps,

    connect() {
      return runKpAction('connect', async () => {
        const res = await api.connectWorldBox();
        return { worldBox: res.worldBox, statusMessage: '已建立 WorldBox MCP 只读握手。' };
      });
    },

    disconnect() {
      return runKpAction('disconnect', async () => {
        const res = await api.disconnectWorldBox();
        store.setState((s) => ({ ...s, screenshot: null, mapViewMode: 'blueprint' }));
        return { worldBox: res.worldBox, statusMessage: '已断开 WorldBox MCP 连接。' };
      });
    },

    probe() {
      return runKpAction('probe', async () => {
        const res = await api.probeWorldBox();
        return { worldBox: res.worldBox, statusMessage: '只读探测完成。' };
      });
    },

    sync(sampleRegions = false) {
      return runKpAction('sync', async () => {
        const res = await api.syncWorldBox(sampleRegions);
        return {
          worldBox: res.worldBox,
          diffEvents: res.newEvents,
          statusMessage:
            res.newEvents.length > 0
              ? `同步完成，捕获 ${res.newEvents.length} 条新涌现编年史！`
              : '快照已同步（本轮无新增重大变故）。',
        };
      });
    },

    async captureScreenshot(fresh = true) {
      store.setState((s) => ({ ...s, busyAction: 'screenshot', error: null }));
      try {
        const res = await api.getWorldBoxScreenshot(fresh);
        store.setState((s) => ({
          ...s,
          busyAction: null,
          screenshot: res.screenshot,
          mapViewMode: 'screenshot',
          statusMessage: `已抓拍实机画面（T=${res.screenshot.tick}）。`,
        }));
        return true;
      } catch (err) {
        store.setState((s) => ({
          ...s,
          busyAction: null,
          error: err instanceof Error ? err.message : String(err),
        }));
        return false;
      }
    },

    control(action, speedId) {
      return runKpAction(`control:${action}`, async () => {
        const res = await api.controlWorldBox({ action, speedId });
        return { worldBox: res.worldBox };
      });
    },

    paintTile(params) {
      return runKpAction('paint_tile', async () => {
        const res = await api.executeWorldBoxAction({ type: 'paint_tile', ...params });
        return {
          worldBox: res.worldBox,
          statusMessage: `已在 (${params.x}, ${params.y}) 绘制地形。`,
        };
      });
    },

    spawnActor(params) {
      return runKpAction('spawn', async () => {
        const res = await api.executeWorldBoxAction({ type: 'spawn', ...params });
        return {
          worldBox: res.worldBox,
          statusMessage: `已在 (${params.x}, ${params.y}) 投放 ${params.entityId} ×${params.count ?? 1}。`,
        };
      });
    },

    invokePower(params) {
      return runKpAction('invoke_power', async () => {
        const res = await api.executeWorldBoxAction({ type: 'invoke_power', ...params });
        return {
          worldBox: res.worldBox,
          statusMessage: `已在 (${params.x}, ${params.y}) 降下神力 ${params.powerId}。`,
        };
      });
    },

    importBlueprint(sourcePath) {
      return runKpAction('import_blueprint', async () => {
        const res = await api.importWorldBoxBlueprint({ sourcePath });
        await ensureMapOps('human_kp', true);
        return {
          worldBox: res.worldBox,
          statusMessage: `已导入蓝图「${res.worldBox.title}」。`,
        };
      });
    },

    buildBlueprint(opts) {
      return runKpAction(opts?.dryRun ? 'build_dryrun' : 'build_blueprint', async () => {
        const res = await api.buildWorldBoxBlueprint(opts);
        return {
          worldBox: res.worldBox,
          statusMessage: res.dryRun
            ? `预演完成：将分配空槽「${res.allocatedSlot}」（地形 ${res.stats.terrainOps} 笔 / 生灵 ${res.stats.spawns} 组），未改动实机。`
            : `已在隔离空槽「${res.allocatedSlot}」重建完成并存盘！`,
        };
      });
    },

    loadNativeArchive(opts) {
      return runKpAction('load_native_archive', async () => {
        const res = await api.loadWorldBoxNativeArchive(opts);
        return {
          worldBox: res.worldBox,
          statusMessage: `已校验并快载原生存档 ${res.archiveRelPath}（接管 ${res.bindingsAdopted} 项绑定）。`,
        };
      });
    },

    saveWorld(opts) {
      return runKpAction('save_world', async () => {
        const res = await api.saveOrLoadWorldBox({ action: 'save', ...opts });
        return {
          worldBox: res.worldBox,
          statusMessage: `已保存世界至隔离存档：${res.slotOrPath ?? ''}`,
        };
      });
    },

    loadSavedWorld(opts) {
      return runKpAction('load_world', async () => {
        const res = await api.saveOrLoadWorldBox({ action: 'load', ...opts });
        return {
          worldBox: res.worldBox,
          statusMessage: '已恢复指定 WorldBox 存档。',
        };
      });
    },

    setRegionVisibility(regionId, patch) {
      return runKpAction('region_visibility', async () => {
        const res = await api.mutateWorldBoxOverlay({
          action: 'region_visibility',
          regionId,
          ...patch,
        });
        return { worldBox: res.worldBox };
      });
    },

    toggleSpotlight(bindingId, locked) {
      return runKpAction('toggle_spotlight', async () => {
        const res = await api.mutateWorldBoxOverlay({
          action: 'toggle_spotlight',
          bindingId,
          locked,
        });
        return { worldBox: res.worldBox };
      });
    },

    addChronicleNote(params) {
      return runKpAction('add_chronicle', async () => {
        const res = await api.mutateWorldBoxOverlay({
          action: 'add_chronicle',
          ...params,
        });
        return { worldBox: res.worldBox, statusMessage: `已记入编年史「${params.title}」。` };
      });
    },

    updateOverlayRules(patch) {
      return runKpAction('update_rules', async () => {
        const res = await api.mutateWorldBoxOverlay({
          action: 'update_rules',
          ...patch,
        });
        return { worldBox: res.worldBox, statusMessage: '已更新世界叠加规则。' };
      });
    },
  };
}
