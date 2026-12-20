import fs from 'node:fs';
import path from 'node:path';
import {
  ALWAYS_PROTECTED_SLOTS,
  assertSaveTargetAllowed,
  buildProtectedSlotSet,
  computeBufferSha256,
  findContainingRegionId,
  getDefaultWorldBoxBlueprintPath,
  normalizeSlotName,
  resolveDefaultLaunchConfig,
  resolveImportableBlueprintPath,
  resolveLoadWorldSource,
  resolveProjectRelativeBlueprintPath,
  resolveProjectRelativeWorldBoxFile,
  resolveSafeEmptySaveSlot,
  toWineZPath,
  validateNativeBindingsFile,
  validateWorldBoxBlueprint,
} from '../worldbox/blueprint';
import { buildDiffSnapshot, diffWorldBoxSnapshots } from '../worldbox/chronicleDiff';
import {
  formatWorldBoxContextForAgent,
  projectTerrainOpsForRole,
  projectWorldBoxForRole,
} from '../worldbox/projection';
import { StdioWorldBoxMcpClient } from '../worldbox/stdioMcpClient';
import type {
  WorldBoxBlueprint,
  WorldBoxBuildProgress,
  WorldBoxCapabilitiesInfo,
  WorldBoxChronicleEntry,
  WorldBoxChronicleKind,
  WorldBoxCity,
  WorldBoxEntityBinding,
  WorldBoxFogView,
  WorldBoxHealthInfo,
  WorldBoxKingdom,
  WorldBoxKpView,
  WorldBoxLaunchConfig,
  WorldBoxLiveCache,
  WorldBoxMcpTransport,
  WorldBoxOverlayRulesState,
  WorldBoxPersistedState,
  WorldBoxRole,
  WorldBoxScreenshotFrame,
  WorldBoxUiState,
  WorldBoxView,
  WorldBoxVisibility,
  WorldBoxWorldState,
} from '../worldbox/types';
import { WorldBoxError } from '../worldbox/types';

export interface WorldBoxServiceOptions {
  resolveProjectDir: (projectId: string) => string | null;
  onWorldChanged?: (projectId: string) => void;
  launchConfig?: Partial<WorldBoxLaunchConfig>;
  transportFactory?: (config: WorldBoxLaunchConfig) => WorldBoxMcpTransport;
  readOnlyMode?: boolean;
  readCacheTtlMs?: number;
  pollIntervalMs?: number;
}

interface ProjectWorldBoxEntry {
  projectDir: string;
  state: WorldBoxPersistedState;
  blueprint: WorldBoxBlueprint | null;
}

const WORLDBOX_DIR_NAME = 'worldbox';
const STATE_FILE_NAME = 'state.json';
const DEFAULT_BLUEPRINT_FILE_NAME = 'blueprint.json';
const LEGACY_BLUEPRINT_FILE_NAME = 'cangming.json';
const DEFAULT_ARCHIVE_FILE_NAME = 'blueprint.wbox';
const LEGACY_ARCHIVE_FILE_NAME = 'cangming.wbox';
const MAX_CHRONICLE_ITEMS = 500;

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function asNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function asString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function asBool(val: unknown, fallback = false): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function createEmptyLiveCache(readOnly: boolean): WorldBoxLiveCache {
  return {
    status: 'disconnected',
    readOnly,
    lastError: null,
    health: null,
    capabilities: null,
    uiState: null,
    worldState: null,
    kingdoms: [],
    cities: [],
    speeds: ['slow_mo', 'x1', 'x2', 'x3', 'x4', 'x5', 'x10', 'x15', 'x20', 'x40', 'x50'],
    availableTiles: [],
    availableActors: [],
    availablePowers: [],
    screenshot: null,
    buildProgress: {
      running: false,
      phase: 'idle',
      completedOps: 0,
      totalOps: 0,
    },
    lastPolledAt: 0,
  };
}

function createEmptyPersistedState(): WorldBoxPersistedState {
  return {
    version: 1,
    blueprintPath: null,
    blueprintMeta: null,
    activeSlot: null,
    activeSavePath: null,
    protectedSlots: [...ALWAYS_PROTECTED_SLOTS],
    knownOccupiedSlots: [],
    lastTick: 0,
    lastSyncedAt: null,
    mapDimensions: null,
    bindings: {},
    regionOverrides: {},
    landmarkOverrides: {},
    overlayRules: {
      calendar: '',
      eraTags: [],
      activeConditions: [],
      notes: [],
    },
    chronicle: [],
    lastSnapshot: null,
    checkpoints: {},
  };
}

/**
 * Singleton TTTRPGE owner for the local WorldBox MCP stdio server.
 * - Serializes all mutating RPCs so concurrent KP actions never race Unity main thread.
 * - Coalesces low-frequency reads and produces deterministic tick-diff chronicle events.
 * - Enforces hard save-slot protection (save1/save2/save3 & existing slots NEVER overwritten).
 * - Projects full KP view vs strictly Fog-of-War filtered Player/Spectator view.
 */
export class WorldBoxService {
  private readonly resolveProjectDir: (projectId: string) => string | null;
  private readonly onWorldChanged?: (projectId: string) => void;
  private readonly launchOverride?: Partial<WorldBoxLaunchConfig>;
  private readonly transportFactory: (config: WorldBoxLaunchConfig) => WorldBoxMcpTransport;
  private readonly readCacheTtlMs: number;
  private readonly pollIntervalMs: number;
  private readOnlyMode: boolean;

  private transport: WorldBoxMcpTransport | null = null;
  private activeLaunchConfig: WorldBoxLaunchConfig;
  private live: WorldBoxLiveCache;

  private writeChain: Promise<unknown> = Promise.resolve();
  private inFlightSync: Promise<void> | null = null;
  private readonly projects = new Map<string, ProjectWorldBoxEntry>();

  constructor(options: WorldBoxServiceOptions) {
    this.resolveProjectDir = options.resolveProjectDir;
    this.onWorldChanged = options.onWorldChanged;
    this.launchOverride = options.launchConfig;
    this.transportFactory =
      options.transportFactory ?? ((cfg) => new StdioWorldBoxMcpClient(cfg));
    this.readOnlyMode =
      options.readOnlyMode ?? process.env.TTTRPGE_WORLDBOX_READONLY === '1';
    this.readCacheTtlMs = options.readCacheTtlMs ?? 1500;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.activeLaunchConfig = resolveDefaultLaunchConfig(this.launchOverride);
    this.live = createEmptyLiveCache(this.readOnlyMode);
  }

  setReadOnlyMode(readOnly: boolean): void {
    this.readOnlyMode = readOnly;
    this.live.readOnly = readOnly;
  }

  getReadOnlyMode(): boolean {
    return this.readOnlyMode;
  }

  getLaunchConfig(): WorldBoxLaunchConfig {
    return { ...this.activeLaunchConfig };
  }

  // ---------------------------------------------------------------------------
  // Project State Persistence
  // ---------------------------------------------------------------------------

  private getStateFilePath(projectDir: string): string {
    return path.join(projectDir, WORLDBOX_DIR_NAME, STATE_FILE_NAME);
  }

  private ensureEntry(projectId: string): ProjectWorldBoxEntry {
    const existing = this.projects.get(projectId);
    const projectDir = this.resolveProjectDir(projectId);
    if (!projectDir) {
      throw new WorldBoxError('INVALID_PATH', `未找到战役项目目录：${projectId}`);
    }
    if (existing && existing.projectDir === projectDir) {
      return existing;
    }

    const loaded = this.loadEntryFromDisk(projectDir);
    this.projects.set(projectId, loaded);
    return loaded;
  }

  private loadEntryFromDisk(projectDir: string): ProjectWorldBoxEntry {
    const statePath = this.getStateFilePath(projectDir);
    let state = createEmptyPersistedState();

    if (fs.existsSync(statePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(statePath, 'utf-8')) as Partial<WorldBoxPersistedState>;
        state = {
          ...createEmptyPersistedState(),
          ...raw,
          version: 1,
          protectedSlots: Array.from(buildProtectedSlotSet(raw.protectedSlots)),
          knownOccupiedSlots: Array.isArray(raw.knownOccupiedSlots) ? raw.knownOccupiedSlots : [],
          bindings: raw.bindings && typeof raw.bindings === 'object' ? raw.bindings : {},
          regionOverrides:
            raw.regionOverrides && typeof raw.regionOverrides === 'object' ? raw.regionOverrides : {},
          landmarkOverrides:
            raw.landmarkOverrides && typeof raw.landmarkOverrides === 'object'
              ? raw.landmarkOverrides
              : {},
          overlayRules: {
            calendar: raw.overlayRules?.calendar ?? '',
            eraTags: Array.isArray(raw.overlayRules?.eraTags) ? raw.overlayRules.eraTags : [],
            activeConditions: Array.isArray(raw.overlayRules?.activeConditions)
              ? raw.overlayRules.activeConditions
              : [],
            notes: Array.isArray(raw.overlayRules?.notes) ? raw.overlayRules.notes : [],
          },
          chronicle: Array.isArray(raw.chronicle) ? raw.chronicle.slice(-MAX_CHRONICLE_ITEMS) : [],
          checkpoints:
            raw.checkpoints && typeof raw.checkpoints === 'object' ? raw.checkpoints : {},
        };
      } catch (err) {
        console.warn(`[WorldBoxService] 读取 ${statePath} 失败，已回退为空状态:`, err);
      }
    }

    let blueprint: WorldBoxBlueprint | null = null;
    const candidateRels = state.blueprintPath
      ? [state.blueprintPath]
      : [
          `${WORLDBOX_DIR_NAME}/${DEFAULT_BLUEPRINT_FILE_NAME}`,
          `${WORLDBOX_DIR_NAME}/${LEGACY_BLUEPRINT_FILE_NAME}`,
        ];
    for (const candidateRel of candidateRels) {
      try {
        const resolved = resolveProjectRelativeBlueprintPath(projectDir, candidateRel);
        if (fs.existsSync(resolved.absPath)) {
          const parsed = JSON.parse(fs.readFileSync(resolved.absPath, 'utf-8'));
          blueprint = validateWorldBoxBlueprint(parsed);
          state.blueprintPath = resolved.relPath;
          state.protectedSlots = Array.from(
            buildProtectedSlotSet([...state.protectedSlots, ...(blueprint.world.protectedSlots ?? [])]),
          );
          if (!state.blueprintMeta) {
            state.blueprintMeta = {
              id: blueprint.id ?? 'worldbox_blueprint',
              title: blueprint.title ?? 'WorldBox 沙盘蓝图',
              width: blueprint.world.width,
              height: blueprint.world.height,
              targetSlot: blueprint.world.targetSlot,
            };
          }
          if (!state.mapDimensions) {
            state.mapDimensions = {
              width: blueprint.world.width,
              height: blueprint.world.height,
            };
          }
          break;
        }
      } catch (err) {
        console.warn(`[WorldBoxService] 加载项目蓝图 ${candidateRel} 失败:`, err);
      }
    }

    return { projectDir, state, blueprint };
  }

  private persistEntry(entry: ProjectWorldBoxEntry): void {
    const dir = path.join(entry.projectDir, WORLDBOX_DIR_NAME);
    fs.mkdirSync(dir, { recursive: true });
    if (entry.state.chronicle.length > MAX_CHRONICLE_ITEMS) {
      entry.state.chronicle = entry.state.chronicle.slice(-MAX_CHRONICLE_ITEMS);
    }
    entry.state.protectedSlots = Array.from(buildProtectedSlotSet(entry.state.protectedSlots));
    const filePath = this.getStateFilePath(entry.projectDir);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(entry.state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, filePath);
  }

  private notifyChanged(projectId: string): void {
    try {
      this.onWorldChanged?.(projectId);
    } catch {
      // ignore broadcast hook errors
    }
  }

  reloadFromDisk(projectId: string): void {
    const projectDir = this.resolveProjectDir(projectId);
    if (!projectDir) return;
    const loaded = this.loadEntryFromDisk(projectDir);
    this.projects.set(projectId, loaded);
    this.notifyChanged(projectId);
  }

  onProjectCheckpointRestored(projectId: string): void {
    this.reloadFromDisk(projectId);
  }

  resetProject(projectId: string): void {
    this.projects.delete(projectId);
    this.notifyChanged(projectId);
  }

  // ---------------------------------------------------------------------------
  // Projections & Context Helpers
  // ---------------------------------------------------------------------------

  getView(projectId: string, role: WorldBoxRole | string, viewerId?: string): WorldBoxView {
    const entry = this.ensureEntry(projectId);
    return projectWorldBoxForRole({
      state: entry.state,
      live: this.live,
      blueprint: entry.blueprint,
      role,
      viewerId,
    });
  }

  getKpView(projectId: string): WorldBoxKpView {
    return this.getView(projectId, 'kp', 'human_kp') as WorldBoxKpView;
  }

  getFogView(projectId: string, viewerId = 'human_pl', spectator = false): WorldBoxFogView {
    return this.getView(
      projectId,
      spectator ? 'spectator' : 'player',
      viewerId,
    ) as WorldBoxFogView;
  }

  getPromptContext(projectId: string, role: WorldBoxRole | string, viewerId?: string): string {
    try {
      const view = this.getView(projectId, role, viewerId);
      return formatWorldBoxContextForAgent(view);
    } catch {
      return '';
    }
  }

  getLatestScreenshot(projectId: string): WorldBoxScreenshotFrame | null {
    this.ensureEntry(projectId);
    return this.live.screenshot;
  }

  getMapTerrainOps(projectId: string, role: WorldBoxRole | string) {
    const entry = this.ensureEntry(projectId);
    return projectTerrainOpsForRole({
      state: entry.state,
      blueprint: entry.blueprint,
      role,
    });
  }

  // ---------------------------------------------------------------------------
  // Serialized Write Queue & Transport Lifecycle
  // ---------------------------------------------------------------------------

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task, task);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private assertWritable(actionName: string): void {
    if (this.readOnlyMode) {
      throw new WorldBoxError(
        'READ_ONLY_BLOCKED',
        `WorldBox 桥接当前处于只读保护模式，已拦截写操作「${actionName}」。`,
      );
    }
  }

  private assertConnected(): WorldBoxMcpTransport {
    if (!this.transport || !this.transport.isConnected()) {
      throw new WorldBoxError('NOT_CONNECTED', 'WorldBox MCP 尚未连接，请先点击「连接探测」。');
    }
    return this.transport;
  }

  /**
   * Connects to WorldBox MCP and runs ONLY read-only discovery RPCs:
   * health -> capabilities -> get_ui_state -> get_world_state -> list_speeds.
   * Zero writes to the running game!
   */
  async connect(
    projectId: string,
    overrideConfig?: Partial<WorldBoxLaunchConfig>,
  ): Promise<WorldBoxKpView> {
    return this.enqueueWrite(async () => {
      const entry = this.ensureEntry(projectId);
      if (overrideConfig) {
        entry.state.connectionConfig = {
          ...(entry.state.connectionConfig ?? {}),
          ...overrideConfig,
        };
        this.persistEntry(entry);
      }

      const merged = resolveDefaultLaunchConfig({
        ...this.launchOverride,
        ...(entry.state.connectionConfig ?? {}),
        ...(overrideConfig ?? {}),
      });
      this.activeLaunchConfig = merged;

      if (this.transport) {
        await this.transport.close();
        this.transport = null;
      }

      this.live.status = 'connecting';
      this.live.lastError = null;
      this.notifyChanged(projectId);

      const transport = this.transportFactory(merged);
      try {
        const init = await transport.connect();
        this.transport = transport;
        this.live.status = 'ready';
        await this.probeReadOnlyInternal(projectId, init.tools);
        return this.getKpView(projectId);
      } catch (err) {
        this.live.status = 'error';
        this.live.lastError = err instanceof Error ? err.message : String(err);
        await transport.close().catch(() => undefined);
        this.transport = null;
        this.notifyChanged(projectId);
        throw err;
      }
    });
  }

  async disconnect(projectId: string): Promise<WorldBoxKpView> {
    return this.enqueueWrite(async () => {
      this.ensureEntry(projectId);
      if (this.transport) {
        await this.transport.close();
        this.transport = null;
      }
      this.live = createEmptyLiveCache(this.readOnlyMode);
      this.notifyChanged(projectId);
      return this.getKpView(projectId);
    });
  }

  /**
   * Read-only live probe (health + capabilities + ui_state + world_state + speeds).
   */
  async probeReadOnly(projectId: string): Promise<WorldBoxKpView> {
    this.ensureEntry(projectId);
    const transport = this.assertConnected();
    const tools = await transport.listTools();
    await this.probeReadOnlyInternal(projectId, tools);
    return this.getKpView(projectId);
  }

  private async probeReadOnlyInternal(projectId: string, tools: string[]): Promise<void> {
    const transport = this.assertConnected();
    const entry = this.ensureEntry(projectId);
    const toolSet = new Set(tools);

    const healthRes = toolSet.has('worldbox_health')
      ? await transport.callTool('worldbox_health')
      : { data: { ok: true } };
    const healthData = healthRes.data;
    const health: WorldBoxHealthInfo = {
      ok: healthData.ok !== false && healthData.status !== 'error',
      gameVersion: asString(healthData.game_version ?? healthData.gameVersion),
      bridgeVersion: asString(healthData.bridge_version ?? healthData.bridgeVersion ?? healthData.version),
      tick: healthData.tick !== undefined ? asNumber(healthData.tick) : undefined,
      raw: healthData,
    };

    let commands: string[] = [];
    let capRaw: Record<string, unknown> = {};
    if (toolSet.has('worldbox_capabilities')) {
      try {
        const capRes = await transport.callTool('worldbox_capabilities');
        capRaw = capRes.data;
        const rawCmds = capRaw.commands ?? capRaw.capabilities ?? [];
        if (Array.isArray(rawCmds)) {
          commands = rawCmds
            .map((c) => (typeof c === 'string' ? c : c && typeof c === 'object' && 'name' in c ? String(c.name) : ''))
            .filter(Boolean);
        }
      } catch {
        // first-run settings-only mode has no capabilities tool or game not ready yet
      }
    }

    const capabilities: WorldBoxCapabilitiesInfo = {
      tools,
      commands,
      raw: capRaw,
    };

    this.live.health = health;
    this.live.capabilities = capabilities;

    if (toolSet.has('worldbox_list_speeds')) {
      try {
        const speedsRes = await transport.callTool('worldbox_list_speeds');
        const items = speedsRes.data.items ?? speedsRes.data.speeds;
        if (Array.isArray(items)) {
          const parsed = items
            .map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' && 'id' in x ? String(x.id) : ''))
            .filter(Boolean);
          if (parsed.length > 0) this.live.speeds = parsed;
        }
      } catch {
        // keep defaults
      }
    }

    if (toolSet.has('worldbox_get_ui_state')) {
      try {
        const uiRes = await transport.callTool('worldbox_get_ui_state');
        this.live.uiState = this.parseUiState(uiRes.data);
      } catch {
        // ignore if world not open yet
      }
    }

    if (toolSet.has('worldbox_get_world_state')) {
      try {
        const wsRes = await transport.callTool('worldbox_get_world_state');
        const ws = this.parseWorldState(wsRes.data);
        this.live.worldState = ws;
        entry.state.lastTick = ws.tick;
        if (ws.width > 0 && ws.height > 0) {
          entry.state.mapDimensions = { width: ws.width, height: ws.height };
        }
        this.persistEntry(entry);
      } catch {
        // ignore if world not loaded yet
      }
    }

    this.live.lastError = null;
    this.live.lastPolledAt = Date.now();
    this.notifyChanged(projectId);
  }

  /**
   * Coalesced read sync: refreshes world_state, ui_state, kingdoms, cities, optional region samples,
   * and runs deterministic snapshot diffing to record genuine emergent chronicle events.
   */
  async syncSnapshot(
    projectId: string,
    opts?: { force?: boolean; sampleRegions?: boolean },
  ): Promise<{ view: WorldBoxKpView; newEvents: WorldBoxChronicleEntry[] }> {
    const entry = this.ensureEntry(projectId);
    const now = Date.now();
    if (!opts?.force && now - this.live.lastPolledAt < this.readCacheTtlMs && this.live.worldState) {
      return { view: this.getKpView(projectId), newEvents: [] };
    }

    if (this.inFlightSync) {
      await this.inFlightSync;
      return { view: this.getKpView(projectId), newEvents: [] };
    }

    const newEvents: WorldBoxChronicleEntry[] = [];
    const syncJob = (async () => {
      const transport = this.assertConnected();
      const [uiRes, wsRes, kRes, cRes] = await Promise.all([
        transport.callTool('worldbox_get_ui_state').catch(() => null),
        transport.callTool('worldbox_get_world_state'),
        transport.callTool('worldbox_list_kingdoms', { include_wild: false }).catch(() => null),
        transport.callTool('worldbox_list_cities', {}).catch(() => null),
      ]);

      if (uiRes) {
        this.live.uiState = this.parseUiState(uiRes.data);
      }
      const ws = this.parseWorldState(wsRes.data);
      this.live.worldState = ws;
      if (kRes) {
        this.live.kingdoms = this.parseKingdoms(kRes.data);
      }
      if (cRes) {
        this.live.cities = this.parseCities(cRes.data);
      }

      let regionSamples: Record<string, { matched: number; sampleNames: string[] }> | undefined;
      if (opts?.sampleRegions && entry.blueprint && entry.blueprint.regions.length > 0) {
        regionSamples = {};
        for (const region of entry.blueprint.regions.slice(0, 16)) {
          try {
            const qRes = await transport.callTool('worldbox_query_actors', {
              in_rect: {
                x: region.rect.x,
                y: region.rect.y,
                w: region.rect.w,
                h: region.rect.h,
              },
              alive: true,
              limit: 20,
              offset: 0,
            });
            const matched = asNumber(qRes.data.matched, 0);
            const rawItems = Array.isArray(qRes.data.items) ? qRes.data.items : [];
            const sampleNames = rawItems
              .map((it) =>
                it && typeof it === 'object' && 'name' in it && typeof it.name === 'string'
                  ? it.name
                  : '',
              )
              .filter(Boolean)
              .slice(0, 5);
            regionSamples[region.id] = { matched, sampleNames };
          } catch {
            // graceful fallback if bridge in_rect format differs
          }
        }
      }

      const capturedAt = new Date().toISOString();
      const snapshot = buildDiffSnapshot({
        worldState: ws,
        kingdoms: this.live.kingdoms,
        cities: this.live.cities,
        regionSamples,
        capturedAt,
      });

      const diffEvents = diffWorldBoxSnapshots(entry.state.lastSnapshot, snapshot);
      if (diffEvents.length > 0) {
        entry.state.chronicle.push(...diffEvents);
        newEvents.push(...diffEvents);
      }

      entry.state.lastSnapshot = snapshot;
      entry.state.lastTick = ws.tick;
      entry.state.lastSyncedAt = capturedAt;
      if (ws.width > 0 && ws.height > 0) {
        entry.state.mapDimensions = { width: ws.width, height: ws.height };
      }
      this.persistEntry(entry);
      this.live.lastPolledAt = Date.now();
      this.live.lastError = null;
      this.notifyChanged(projectId);
    })();

    this.inFlightSync = syncJob;
    try {
      await syncJob;
    } finally {
      this.inFlightSync = null;
    }

    return { view: this.getKpView(projectId), newEvents };
  }

  /**
   * KP-only live screenshot capture (never sent to players or spectators).
   */
  async captureScreenshot(
    projectId: string,
    opts?: { maxDimension?: number; format?: 'jpg' | 'png'; quality?: number },
  ): Promise<WorldBoxScreenshotFrame> {
    this.ensureEntry(projectId);
    const transport = this.assertConnected();
    const res = await transport.callTool('worldbox_screenshot', {
      max_dimension: opts?.maxDimension ?? 1280,
      format: opts?.format ?? 'jpg',
      quality: opts?.quality ?? 80,
    });

    if (!res.image?.dataBase64) {
      throw new WorldBoxError('BRIDGE_ERROR', 'WorldBox 未返回截图图像数据。');
    }

    const frame: WorldBoxScreenshotFrame = {
      mimeType: res.image.mimeType,
      dataBase64: res.image.dataBase64,
      width: res.data.width !== undefined ? asNumber(res.data.width) : undefined,
      height: res.data.height !== undefined ? asNumber(res.data.height) : undefined,
      sourceWidth: res.data.source_width !== undefined ? asNumber(res.data.source_width) : undefined,
      sourceHeight: res.data.source_height !== undefined ? asNumber(res.data.source_height) : undefined,
      bytes: res.data.bytes !== undefined ? asNumber(res.data.bytes) : undefined,
      capturedAt: new Date().toISOString(),
      tick: this.live.worldState?.tick ?? this.ensureEntry(projectId).state.lastTick,
    };

    this.live.screenshot = frame;
    this.notifyChanged(projectId);
    return frame;
  }

  // ---------------------------------------------------------------------------
  // Simulation Controls & God Actions (Strictly Serialized Writes)
  // ---------------------------------------------------------------------------

  async controlSimulation(
    projectId: string,
    command:
      | { action: 'pause' }
      | { action: 'resume' }
      | { action: 'set_speed'; speedId: string }
      | { action: 'dismiss_window' },
  ): Promise<WorldBoxKpView> {
    return this.enqueueWrite(async () => {
      this.ensureEntry(projectId);
      this.assertWritable(command.action);
      const transport = this.assertConnected();

      if (command.action === 'pause') {
        await transport.callTool('worldbox_pause');
      } else if (command.action === 'resume') {
        await transport.callTool('worldbox_resume');
      } else if (command.action === 'set_speed') {
        if (!command.speedId.trim()) {
          throw new WorldBoxError('INVALID_ARGS', 'speedId 不能为空。');
        }
        await transport.callTool('worldbox_set_speed', { speed_id: command.speedId.trim() });
      } else if (command.action === 'dismiss_window') {
        await transport.callTool('worldbox_dismiss_window');
      }

      await this.syncSnapshot(projectId, { force: true });
      return this.getKpView(projectId);
    });
  }

  async executeGodAction(
    projectId: string,
    action:
      | { type: 'paint_tile'; x: number; y: number; tileId?: string; topId?: string; radius?: number }
      | {
          type: 'spawn';
          entityId: string;
          x: number;
          y: number;
          count?: number;
          adult?: boolean;
          spawnHeight?: number;
          bindAs?: {
            role: 'named_npc' | 'population' | 'wildlife';
            displayName: string;
            semanticFaction?: string;
            campaignEntityId?: string;
            overlayTags?: string[];
            visibility?: WorldBoxVisibility;
          };
        }
      | {
          type: 'invoke_power';
          powerId: string;
          x: number;
          y: number;
          radius?: number;
          pulses?: number;
          x2?: number;
          y2?: number;
        },
  ): Promise<{ view: WorldBoxKpView; result: Record<string, unknown> }> {
    return this.enqueueWrite(async () => {
      const entry = this.ensureEntry(projectId);
      this.assertWritable(action.type);
      const transport = this.assertConnected();

      let result: Record<string, unknown> = {};
      const tick = this.live.worldState?.tick ?? entry.state.lastTick;

      if (action.type === 'paint_tile') {
        const radius = action.radius ?? 0;
        if (!Number.isInteger(radius) || radius < 0 || radius > 200) {
          throw new WorldBoxError('INVALID_ARGS', 'paint_tile radius 必须为 0..200 的整数。');
        }
        if (!action.tileId && !action.topId) {
          throw new WorldBoxError('INVALID_ARGS', 'paint_tile 至少需要 tileId 或 topId。');
        }
        const args: Record<string, unknown> = {
          x: Math.trunc(action.x),
          y: Math.trunc(action.y),
          radius,
        };
        if (action.tileId) args.tile_id = action.tileId;
        if (action.topId) args.top_id = action.topId;
        const res = await transport.callTool('worldbox_paint_tile', args);
        result = res.data;
        entry.state.chronicle.push({
          id: `wb_god_${Date.now()}`,
          tick,
          timestamp: new Date().toISOString(),
          kind: 'god_action',
          title: `地形塑形 (${args.x}, ${args.y})`,
          detail: `绘制 ${action.tileId ?? ''}${action.topId ? `/${action.topId}` : ''}，半径 ${radius}。`,
          regionId: entry.blueprint
            ? findContainingRegionId({ x: Number(args.x), y: Number(args.y) }, entry.blueprint.regions)
            : undefined,
          visibility: 'kp_only',
          revealedTo: [],
        });
      } else if (action.type === 'spawn') {
        const count = action.count ?? 1;
        if (!Number.isInteger(count) || count < 1 || count > 100) {
          throw new WorldBoxError('INVALID_ARGS', 'spawn count 必须为 1..100 的整数。');
        }
        const res = await transport.callTool('worldbox_spawn', {
          entity_id: action.entityId.trim(),
          x: Math.trunc(action.x),
          y: Math.trunc(action.y),
          count,
          adult: action.adult ?? false,
          spawn_height: action.spawnHeight ?? 6.0,
        });
        result = res.data;

        if (action.bindAs) {
          const extId = this.extractFirstSpawnId(res.data);
          const bindingId = `bind_manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const regionId = entry.blueprint
            ? findContainingRegionId({ x: Math.trunc(action.x), y: Math.trunc(action.y) }, entry.blueprint.regions)
            : undefined;
          entry.state.bindings[bindingId] = {
            bindingId,
            role: action.bindAs.role,
            displayName: action.bindAs.displayName,
            semanticFaction: action.bindAs.semanticFaction,
            assetId: action.entityId.trim(),
            campaignEntityId: action.bindAs.campaignEntityId,
            externalId: extId,
            spawnCoord: { x: Math.trunc(action.x), y: Math.trunc(action.y) },
            lastKnownCoord: { x: Math.trunc(action.x), y: Math.trunc(action.y) },
            regionId,
            spawnTick: tick,
            status: 'alive',
            matchConfidence: extId !== null ? 'exact_id' : 'spawn_anchor',
            spotlightLocked: false,
            visibility: action.bindAs.visibility ?? 'discovered',
            revealedTo: [],
            overlayTags: action.bindAs.overlayTags ?? [],
          };
        }

        entry.state.chronicle.push({
          id: `wb_sp_${Date.now()}`,
          tick,
          timestamp: new Date().toISOString(),
          kind: 'god_action',
          title: `投放生灵：${action.bindAs?.displayName ?? action.entityId} ×${count}`,
          detail: `在 (${Math.trunc(action.x)}, ${Math.trunc(action.y)}) 投放 ${action.entityId} ×${count}。`,
          regionId: entry.blueprint
            ? findContainingRegionId({ x: Math.trunc(action.x), y: Math.trunc(action.y) }, entry.blueprint.regions)
            : undefined,
          visibility: 'kp_only',
          revealedTo: [],
        });
      } else if (action.type === 'invoke_power') {
        const args: Record<string, unknown> = {
          power_id: action.powerId.trim(),
          x: Math.trunc(action.x),
          y: Math.trunc(action.y),
        };
        if (action.radius !== undefined) args.radius = Math.trunc(action.radius);
        if (action.pulses !== undefined) args.pulses = Math.trunc(action.pulses);
        if (action.x2 !== undefined) args.x2 = Math.trunc(action.x2);
        if (action.y2 !== undefined) args.y2 = Math.trunc(action.y2);
        const res = await transport.callTool('worldbox_invoke_power', args);
        result = res.data;
        entry.state.chronicle.push({
          id: `wb_pw_${Date.now()}`,
          tick,
          timestamp: new Date().toISOString(),
          kind: 'god_action',
          title: `降下神力：${action.powerId}`,
          detail: `在 (${args.x}, ${args.y}) 触发神力 ${action.powerId}${action.radius ? `（半径 ${action.radius}）` : ''}。`,
          regionId: entry.blueprint
            ? findContainingRegionId({ x: Number(args.x), y: Number(args.y) }, entry.blueprint.regions)
            : undefined,
          visibility: 'kp_only',
          revealedTo: [],
        });
      }

      this.persistEntry(entry);
      await this.syncSnapshot(projectId, { force: true });
      return { view: this.getKpView(projectId), result };
    });
  }

  // ---------------------------------------------------------------------------
  // Blueprint Import & Isolated Rebuild Pipeline
  // ---------------------------------------------------------------------------

  async importBlueprint(
    projectId: string,
    params: {
      sourcePath?: string;
      blueprintJson?: unknown;
      allowExternalAbsolute?: boolean;
      targetRelPath?: string;
    },
  ): Promise<WorldBoxKpView> {
    const entry = this.ensureEntry(projectId);

    let rawObj: unknown;
    let importedFrom: string | undefined;

    if (params.blueprintJson !== undefined) {
      rawObj = params.blueprintJson;
      importedFrom = 'inline_json';
    } else {
      const sourcePath = params.sourcePath?.trim() || getDefaultWorldBoxBlueprintPath();
      const resolved = resolveImportableBlueprintPath({
        projectDir: entry.projectDir,
        sourcePath,
        allowExternalAbsolute: params.allowExternalAbsolute ?? true,
      });
      if (!fs.existsSync(resolved.absPath) || !fs.statSync(resolved.absPath).isFile()) {
        throw new WorldBoxError('INVALID_PATH', `蓝图文件不存在：${resolved.absPath}`);
      }
      try {
        rawObj = JSON.parse(fs.readFileSync(resolved.absPath, 'utf-8'));
      } catch (err) {
        throw new WorldBoxError(
          'INVALID_BLUEPRINT',
          `解析蓝图 JSON 失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      importedFrom = resolved.absPath;
    }

    const blueprint = validateWorldBoxBlueprint(rawObj);
    const targetRel = params.targetRelPath?.trim() || `${WORLDBOX_DIR_NAME}/${DEFAULT_BLUEPRINT_FILE_NAME}`;
    const dest = resolveProjectRelativeBlueprintPath(entry.projectDir, targetRel);
    fs.mkdirSync(path.dirname(dest.absPath), { recursive: true });
    fs.writeFileSync(dest.absPath, JSON.stringify(blueprint, null, 2), 'utf-8');

    // If importing from a directory containing companion <stem>.wbox and <stem>.bindings.json, copy & validate them into project worldbox/ too!
    if (importedFrom && importedFrom !== 'inline_json' && path.isAbsolute(importedFrom)) {
      const srcDir = path.dirname(importedFrom);
      const srcStem = path.basename(importedFrom, '.json');
      const dstDir = path.dirname(dest.absPath);
      const dstStem = path.basename(dest.absPath, '.json');
      const companionWbox = path.join(srcDir, `${srcStem}.wbox`);
      const companionBindings = path.join(srcDir, `${srcStem}.bindings.json`);
      if (fs.existsSync(companionWbox) && fs.statSync(companionWbox).isFile()) {
        const dstWbox = path.join(dstDir, `${dstStem}.wbox`);
        if (path.resolve(companionWbox) !== path.resolve(dstWbox)) {
          fs.copyFileSync(companionWbox, dstWbox);
        }
      }
      if (fs.existsSync(companionBindings) && fs.statSync(companionBindings).isFile()) {
        const parsedBindings = validateNativeBindingsFile(
          JSON.parse(fs.readFileSync(companionBindings, 'utf-8')),
        );
        const dstBindings = path.join(dstDir, `${dstStem}.bindings.json`);
        if (path.resolve(companionBindings) !== path.resolve(dstBindings)) {
          fs.writeFileSync(dstBindings, JSON.stringify(parsedBindings, null, 2), 'utf-8');
        }
      }
    }

    entry.blueprint = blueprint;
    entry.state.blueprintPath = dest.relPath;
    entry.state.blueprintMeta = {
      id: blueprint.id ?? 'worldbox_blueprint',
      title: blueprint.title ?? 'WorldBox 沙盘',
      width: blueprint.world.width,
      height: blueprint.world.height,
      targetSlot: blueprint.world.targetSlot,
      importedFrom,
      importedAt: new Date().toISOString(),
    };
    entry.state.mapDimensions = {
      width: blueprint.world.width,
      height: blueprint.world.height,
    };
    entry.state.protectedSlots = Array.from(
      buildProtectedSlotSet([...entry.state.protectedSlots, ...(blueprint.world.protectedSlots ?? [])]),
    );

    // Sync public overlay rules from blueprint without clobbering existing activeConditions
    if (blueprint.overlayRules) {
      if (typeof blueprint.overlayRules.calendar === 'string') {
        entry.state.overlayRules.calendar = blueprint.overlayRules.calendar;
      }
      if (Array.isArray(blueprint.overlayRules.eraTags)) {
        entry.state.overlayRules.eraTags = blueprint.overlayRules.eraTags.map(String);
      }
      if (Array.isArray(blueprint.overlayRules.notes)) {
        entry.state.overlayRules.notes = blueprint.overlayRules.notes.map(String);
      }
    }

    // Pre-register blueprint named NPC bindings in 'campaign_only' state until live rebuild runs
    for (const sp of blueprint.spawns) {
      if (!sp.bindAs || sp.bindAs.role !== 'named_npc') continue;
      const bindingId = `bind_${sp.spawnKey}`;
      if (!entry.state.bindings[bindingId]) {
        const region = blueprint.regions.find((r) => r.id === sp.regionId);
        entry.state.bindings[bindingId] = {
          bindingId,
          spawnKey: sp.spawnKey,
          role: 'named_npc',
          displayName: sp.bindAs.displayName ?? sp.spawnKey,
          semanticFaction: sp.semanticFaction,
          assetId: sp.assetId,
          campaignEntityId: sp.bindAs.campaignEntityId,
          externalId: null,
          spawnCoord: { x: sp.x, y: sp.y },
          lastKnownCoord: { x: sp.x, y: sp.y },
          regionId: sp.regionId,
          status: 'campaign_only',
          matchConfidence: 'campaign_only',
          spotlightLocked: false,
          visibility: region?.defaultVisibility ?? 'public',
          revealedTo: [],
          overlayTags: sp.bindAs.overlayTags ?? [],
        };
      }
    }

    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  /**
   * Executes blueprint reconstruction on live WorldBox in a guaranteed empty non-protected slot.
   * Supports `dryRun: true` to inspect the slot allocation & op counts without touching live game.
   */
  async buildFromBlueprint(
    projectId: string,
    opts?: { preferredSlot?: string; dryRun?: boolean },
  ): Promise<{
    dryRun: boolean;
    allocatedSlot: string;
    savedPath: string | null;
    stats: {
      terrainOps: number;
      powerOps: number;
      spawns: number;
      bindingsCreated: number;
    };
    view: WorldBoxKpView;
  }> {
    const entry = this.ensureEntry(projectId);
    if (!entry.blueprint) {
      throw new WorldBoxError('INVALID_BLUEPRINT', '当前战役尚未导入 WorldBox 蓝图，请先导入蓝图 JSON。');
    }
    const blueprint = entry.blueprint;

    const allocatedSlot = resolveSafeEmptySaveSlot({
      preferredSlot: opts?.preferredSlot ?? blueprint.world.targetSlot,
      protectedSlots: [...entry.state.protectedSlots, ...(blueprint.world.protectedSlots ?? [])],
      savesDir: this.activeLaunchConfig.savesDir,
      knownOccupiedSlots: entry.state.knownOccupiedSlots,
    });

    const stats = {
      terrainOps: blueprint.terrainOps.length,
      powerOps: blueprint.powerOps?.length ?? 0,
      spawns: blueprint.spawns.length,
      bindingsCreated: 0,
    };

    if (opts?.dryRun) {
      return {
        dryRun: true,
        allocatedSlot,
        savedPath: null,
        stats,
        view: this.getKpView(projectId),
      };
    }

    return this.enqueueWrite(async () => {
      this.assertWritable('buildFromBlueprint');
      const transport = this.assertConnected();

      // Re-verify slot is still clean & non-protected inside the write lock
      const safeSlot = resolveSafeEmptySaveSlot({
        preferredSlot: opts?.preferredSlot ?? blueprint.world.targetSlot,
        protectedSlots: [...entry.state.protectedSlots, ...(blueprint.world.protectedSlots ?? [])],
        savesDir: this.activeLaunchConfig.savesDir,
        knownOccupiedSlots: entry.state.knownOccupiedSlots,
      });

      const totalOps =
        blueprint.terrainOps.length +
        (blueprint.powerOps?.length ?? 0) +
        blueprint.spawns.length +
        2;
      let completedOps = 0;

      const updateProgress = (
        phase: WorldBoxBuildProgress['phase'],
        message: string,
      ) => {
        this.live.buildProgress = {
          running: phase !== 'idle' && phase !== 'done' && phase !== 'error',
          phase,
          completedOps,
          totalOps,
          allocatedSlot: safeSlot,
          message,
        };
        this.notifyChanged(projectId);
      };

      try {
        updateProgress('generating', `准备在隔离空槽 ${safeSlot} 生成新地图...`);
        const ui = await transport.callTool('worldbox_get_ui_state').catch(() => null);
        if (ui && asBool(ui.data.window_active)) {
          await transport.callTool('worldbox_dismiss_window').catch(() => undefined);
        }
        await transport.callTool('worldbox_pause').catch(() => undefined);

        const preGenState = await transport.callTool('worldbox_get_world_state').catch(() => null);
        const preGenSeed = preGenState ? preGenState.data.seed : undefined;
        await transport.callTool('worldbox_generate_world', {
          zone_x: blueprint.world.sizeParam.zone_x,
          zone_y: blueprint.world.sizeParam.zone_y,
        });
        await this.waitForWorldTransition(transport, {
          previousSeed: preGenSeed,
          expectedDimensions: { width: blueprint.world.width, height: blueprint.world.height },
        });
        await transport.callTool('worldbox_pause').catch(() => undefined);
        completedOps++;

        // Paint terrainOps serially (strict disc order; later writes overwrite earlier ones)
        updateProgress('painting', `正在绘制地形（0/${blueprint.terrainOps.length}）...`);
        for (let i = 0; i < blueprint.terrainOps.length; i++) {
          const op = blueprint.terrainOps[i]!;
          const args: Record<string, unknown> = {
            x: op.x,
            y: op.y,
            radius: op.r,
          };
          if (op.tile) args.tile_id = op.tile;
          if (op.topId) args.top_id = op.topId;
          await transport.callTool('worldbox_paint_tile', args);
          completedOps++;
          if (i % 15 === 0 || i === blueprint.terrainOps.length - 1) {
            updateProgress('painting', `正在绘制地形（${i + 1}/${blueprint.terrainOps.length}）...`);
          }
        }

        // Apply optional biome / power ops
        if (blueprint.powerOps && blueprint.powerOps.length > 0) {
          updateProgress('powers', `正在铺设生态群系（0/${blueprint.powerOps.length}）...`);
          for (let i = 0; i < blueprint.powerOps.length; i++) {
            const p = blueprint.powerOps[i]!;
            const args: Record<string, unknown> = {
              power_id: p.powerId,
              x: p.x,
              y: p.y,
            };
            if (p.radius !== undefined) args.radius = p.radius;
            if (p.pulses !== undefined) args.pulses = p.pulses;
            if (p.x2 !== undefined) args.x2 = p.x2;
            if (p.y2 !== undefined) args.y2 = p.y2;
            await transport.callTool('worldbox_invoke_power', args);
            completedOps++;
          }
        }

        // Spawn actors & bind by provenance (NEVER auto-merge by name!)
        const wsNow = this.parseWorldState((await transport.callTool('worldbox_get_world_state')).data);
        const spawnTick = wsNow.tick;
        updateProgress('spawning', `正在投放生灵与锚点人物（0/${blueprint.spawns.length}）...`);
        let bindingsCreated = 0;
        for (let i = 0; i < blueprint.spawns.length; i++) {
          const sp = blueprint.spawns[i]!;
          const spawnRes = await transport.callTool('worldbox_spawn', {
            entity_id: sp.assetId,
            x: sp.x,
            y: sp.y,
            count: sp.count,
            adult: sp.adult ?? (sp.bindAs?.role === 'named_npc'),
            spawn_height: sp.spawnHeight ?? 6.0,
          });
          completedOps++;

          if (sp.bindAs) {
            const bindingId = `bind_${sp.spawnKey}`;
            const extId = this.extractFirstSpawnId(spawnRes.data);
            const spawnedNames = Array.isArray(spawnRes.data.names)
              ? spawnRes.data.names.filter((n): n is string => typeof n === 'string' && n.length > 0)
              : [];
            const region = blueprint.regions.find((r) => r.id === sp.regionId);
            entry.state.bindings[bindingId] = {
              bindingId,
              spawnKey: sp.spawnKey,
              role: sp.bindAs.role,
              displayName: sp.bindAs.displayName ?? sp.spawnKey,
              semanticFaction: sp.semanticFaction,
              assetId: sp.assetId,
              campaignEntityId: sp.bindAs.campaignEntityId,
              externalId: extId,
              spawnCoord: { x: sp.x, y: sp.y },
              lastKnownCoord: { x: sp.x, y: sp.y },
              regionId: sp.regionId,
              spawnTick,
              status: 'alive',
              matchConfidence: extId !== null ? 'exact_id' : 'spawn_anchor',
              spotlightLocked: entry.state.bindings[bindingId]?.spotlightLocked ?? false,
              visibility:
                entry.state.bindings[bindingId]?.visibility ??
                region?.defaultVisibility ??
                'public',
              revealedTo: entry.state.bindings[bindingId]?.revealedTo ?? [],
              overlayTags: sp.bindAs.overlayTags ?? [],
              notes:
                spawnedNames.length > 0
                  ? `spawn names: ${spawnedNames.slice(0, 5).join(', ')}`
                  : entry.state.bindings[bindingId]?.notes,
            };
            bindingsCreated++;
          }
        }
        stats.bindingsCreated = bindingsCreated;

        // Save immediately to the allocated empty slot (double-checked against protected & occupied slots)
        updateProgress('saving', `正在保存至隔离空槽 ${safeSlot}...`);
        assertSaveTargetAllowed({
          folder: safeSlot,
          protectedSlots: entry.state.protectedSlots,
          savesDir: this.activeLaunchConfig.savesDir,
          knownOccupiedSlots: entry.state.knownOccupiedSlots,
        });

        const saveRes = await transport.callTool('worldbox_save_world', {
          folder: safeSlot,
          compress: true,
        });
        completedOps++;

        const savedPath = asString(saveRes.data.path) ?? safeSlot;
        entry.state.activeSlot = safeSlot;
        entry.state.activeSavePath = savedPath;
        const normSlot = normalizeSlotName(safeSlot);
        if (!entry.state.knownOccupiedSlots.includes(normSlot)) {
          entry.state.knownOccupiedSlots.push(normSlot);
        }

        entry.state.checkpoints[`build_${safeSlot}`] = {
          name: `build_${safeSlot}`,
          slotOrPath: savedPath,
          tick: wsNow.tick,
          savedAt: new Date().toISOString(),
          mapDimensions: { width: wsNow.width, height: wsNow.height },
          bindingCount: Object.keys(entry.state.bindings).length,
        };

        entry.state.chronicle.push({
          id: `wb_build_${Date.now()}`,
          tick: wsNow.tick,
          timestamp: new Date().toISOString(),
          kind: 'world_built',
          title: `沙盘重建完成：${blueprint.title ?? 'WorldBox 沙盘'}`,
          detail: `已在隔离空槽「${safeSlot}」完成重建（地形 ${stats.terrainOps} 笔、生灵批次 ${stats.spawns} 组、绑定锚点 ${bindingsCreated} 项）。`,
          visibility: 'public',
          revealedTo: [],
          metadata: { slot: safeSlot, savedPath, ...stats },
        });

        entry.state.lastSnapshot = null; // reset diff baseline to freshly built world
        this.persistEntry(entry);
        await this.syncSnapshot(projectId, { force: true });
        updateProgress('done', `重建完成，已保存至 ${safeSlot}`);

        return {
          dryRun: false,
          allocatedSlot: safeSlot,
          savedPath,
          stats,
          view: this.getKpView(projectId),
        };
      } catch (err) {
        this.live.buildProgress = {
          running: false,
          phase: 'error',
          completedOps,
          totalOps,
          allocatedSlot: safeSlot,
          message: err instanceof Error ? err.message : String(err),
        };
        this.notifyChanged(projectId);
        throw err;
      }
    });
  }

  /**
   * Fast (~1.3s) KP-explicit native .wbox archive loader via worldbox_load_world({ bytes_b64 }).
   * Reads project-local worldbox/<name>.wbox + <name>.bindings.json, verifies SHA-256 strictly,
   * waits for world_loading === false + valid content (not tick increment alone), and adopts native bindings.
   */
  async loadNativeArchive(
    projectId: string,
    params?: {
      archiveRelPath?: string;
      bindingsRelPath?: string;
      requireBindings?: boolean;
      expectedSha256?: string;
    },
  ): Promise<{
    archiveRelPath: string;
    sha256: string;
    bindingsAdopted: number;
    view: WorldBoxKpView;
  }> {
    return this.enqueueWrite(async () => {
      const entry = this.ensureEntry(projectId);
      this.assertWritable('loadNativeArchive');
      const transport = this.assertConnected();

      let archiveRel = params?.archiveRelPath?.trim();
      if (!archiveRel) {
        const defaultArch = `${WORLDBOX_DIR_NAME}/${DEFAULT_ARCHIVE_FILE_NAME}`;
        const legacyArch = `${WORLDBOX_DIR_NAME}/${LEGACY_ARCHIVE_FILE_NAME}`;
        const defaultAbs = path.join(entry.projectDir, defaultArch);
        const legacyAbs = path.join(entry.projectDir, legacyArch);
        archiveRel = !fs.existsSync(defaultAbs) && fs.existsSync(legacyAbs) ? legacyArch : defaultArch;
      }
      const resolvedArchive = resolveProjectRelativeWorldBoxFile(entry.projectDir, archiveRel, ['.wbox']);
      if (!fs.existsSync(resolvedArchive.absPath) || !fs.statSync(resolvedArchive.absPath).isFile()) {
        throw new WorldBoxError('INVALID_PATH', `原生存档文件不存在：${resolvedArchive.relPath}`);
      }

      const rawBytes = fs.readFileSync(resolvedArchive.absPath);
      if (rawBytes.length === 0) {
        throw new WorldBoxError('INVALID_BLUEPRINT', `原生存档文件为空：${resolvedArchive.relPath}`);
      }
      const actualSha256 = computeBufferSha256(rawBytes);

      const defaultBindingsRel = resolvedArchive.relPath.replace(/\.wbox$/, '.bindings.json');
      const bindingsRel = params?.bindingsRelPath?.trim() || defaultBindingsRel;
      const resolvedBindings = resolveProjectRelativeWorldBoxFile(entry.projectDir, bindingsRel, ['.json']);
      let adoptedBindings: WorldBoxEntityBinding[] = [];

      if (fs.existsSync(resolvedBindings.absPath) && fs.statSync(resolvedBindings.absPath).isFile()) {
        let parsedRaw: unknown;
        try {
          parsedRaw = JSON.parse(fs.readFileSync(resolvedBindings.absPath, 'utf-8'));
        } catch (err) {
          throw new WorldBoxError(
            'INVALID_BLUEPRINT',
            `解析原生绑定文件失败 (${resolvedBindings.relPath}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        const bindingsDoc = validateNativeBindingsFile(parsedRaw);
        if (bindingsDoc.sha256 !== actualSha256) {
          throw new WorldBoxError(
            'INVALID_BLUEPRINT',
            `原生存档 SHA-256 校验失败：期望 ${bindingsDoc.sha256}，实际 ${actualSha256}（拒绝加载不匹配的 .wbox 与 bindings）。`,
          );
        }
        if (
          bindingsDoc.blueprintId &&
          entry.blueprint?.id &&
          bindingsDoc.blueprintId !== entry.blueprint.id
        ) {
          throw new WorldBoxError(
            'INVALID_BLUEPRINT',
            `原生绑定蓝图 ID 不匹配：绑定声明 ${bindingsDoc.blueprintId}，当前蓝图为 ${entry.blueprint.id}。`,
          );
        }
        adoptedBindings = bindingsDoc.bindings;
      } else if (params?.requireBindings !== false) {
        throw new WorldBoxError(
          'INVALID_PATH',
          `未找到配套的原生绑定与校验文件：${resolvedBindings.relPath}`,
        );
      }

      if (params?.expectedSha256 && params.expectedSha256.trim().toLowerCase() !== actualSha256) {
        throw new WorldBoxError(
          'INVALID_BLUEPRINT',
          `原生存档 SHA-256 与预期不符：期望 ${params.expectedSha256}，实际 ${actualSha256}。`,
        );
      }

      const ui = await transport.callTool('worldbox_get_ui_state').catch(() => null);
      if (ui && asBool(ui.data.window_active)) {
        await transport.callTool('worldbox_dismiss_window').catch(() => undefined);
      }
      await transport.callTool('worldbox_pause').catch(() => undefined);

      const expectedDims = entry.blueprint
        ? { width: entry.blueprint.world.width, height: entry.blueprint.world.height }
        : undefined;
      const expectedCityChecks = adoptedBindings
        .filter((b) => b.role === 'city' && (b.externalCityId !== null && b.externalCityId !== undefined))
        .map((b) => ({ id: b.externalCityId!, name: b.displayName }));
      const preLoadState = await transport.callTool('worldbox_get_world_state').catch(() => null);
      const preLoadSeed = preLoadState ? preLoadState.data.seed : undefined;
      const preLoadTick = preLoadState ? asNumber(preLoadState.data.tick, -1) : -1;

      await transport.callTool('worldbox_load_world', {
        bytes_b64: rawBytes.toString('base64'),
      });
      await this.waitForWorldTransition(transport, {
        previousSeed: preLoadSeed,
        previousTick: preLoadTick,
        expectedDimensions: expectedDims,
        expectedCities: expectedCityChecks,
      });
      await transport.callTool('worldbox_pause').catch(() => undefined);

      // Adopt verified native bindings ONLY after load transition & city verification succeed!
      // Replace stale campaign_only pre-bindings (matched by bindingId or spawnKey/campaignEntityId)
      // while preserving KP spotlight locks, revealedTo lists, and exact_id confidence without ever fuzzy-merging by name.
      if (adoptedBindings.length > 0) {
        const prevList = Object.values(entry.state.bindings);
        const prevById = new Map(prevList.map((p) => [p.bindingId, p]));
        const prevBySpawnKey = new Map(
          prevList.filter((p) => Boolean(p.spawnKey)).map((p) => [p.spawnKey!, p]),
        );

        const nextBindings: Record<string, WorldBoxEntityBinding> = {};
        // Keep manual non-campaign_only bindings that are not superseded by the archive
        for (const prev of prevList) {
          if (prev.status !== 'campaign_only' && prev.bindingId.startsWith('bind_manual_')) {
            nextBindings[prev.bindingId] = prev;
          }
        }

        for (const b of adoptedBindings) {
          const prev =
            prevById.get(b.bindingId) ??
            (b.spawnKey ? prevBySpawnKey.get(b.spawnKey) : undefined);
          nextBindings[b.bindingId] = {
            ...b,
            matchConfidence:
              prev?.matchConfidence === 'exact_id' && b.matchConfidence !== 'exact_id'
                ? 'exact_id'
                : b.matchConfidence,
            spotlightLocked: prev?.spotlightLocked ?? b.spotlightLocked,
            revealedTo: prev?.revealedTo.length ? prev.revealedTo : b.revealedTo,
          };
        }
        entry.state.bindings = nextBindings;
      }

      entry.state.activeSavePath = resolvedArchive.absPath;
      entry.state.lastSnapshot = null;
      const wsNow = this.parseWorldState((await transport.callTool('worldbox_get_world_state')).data);
      entry.state.chronicle.push({
        id: `wb_wbox_${Date.now()}`,
        tick: wsNow.tick,
        timestamp: new Date().toISOString(),
        kind: 'world_built',
        title: `原生存档快速加载：${path.basename(resolvedArchive.relPath)}`,
        detail: `已通过 bytes_b64 校验并加载 ${resolvedArchive.relPath}（sha256=${actualSha256.slice(0, 12)}…，接管原生绑定 ${adoptedBindings.length} 项，尺寸 ${wsNow.width}×${wsNow.height}）。`,
        visibility: 'public',
        revealedTo: [],
        metadata: {
          archiveRelPath: resolvedArchive.relPath,
          sha256: actualSha256,
          bindingsAdopted: adoptedBindings.length,
        },
      });

      this.persistEntry(entry);
      await this.syncSnapshot(projectId, { force: true });
      return {
        archiveRelPath: resolvedArchive.relPath,
        sha256: actualSha256,
        bindingsAdopted: adoptedBindings.length,
        view: this.getKpView(projectId),
      };
    });
  }

  // ---------------------------------------------------------------------------
  // Protected Saves & Checkpoint Sync
  // ---------------------------------------------------------------------------

  async saveWorld(
    projectId: string,
    params?: {
      name?: string;
      preferredSlot?: string;
      isolatedCampaignFolder?: boolean;
      campaignCheckpointId?: string;
    },
  ): Promise<{ slotOrPath: string; view: WorldBoxKpView }> {
    return this.enqueueWrite(async () => {
      const entry = this.ensureEntry(projectId);
      this.assertWritable('save_world');
      const transport = this.assertConnected();

      let targetFolder: string;
      if (params?.isolatedCampaignFolder) {
        const safeName = (params.name || `cp_${Date.now()}`).replace(/[^A-Za-z0-9._-]/g, '_');
        targetFolder = path.join(entry.projectDir, WORLDBOX_DIR_NAME, 'saves', safeName);
        fs.mkdirSync(path.dirname(targetFolder), { recursive: true });
      } else if (params?.preferredSlot?.trim()) {
        // Explicit slot request MUST fail closed if protected or already occupied — never silently write a different slot!
        targetFolder = params.preferredSlot.trim();
        assertSaveTargetAllowed({
          folder: targetFolder,
          protectedSlots: entry.state.protectedSlots,
          savesDir: this.activeLaunchConfig.savesDir,
          knownOccupiedSlots: entry.state.knownOccupiedSlots,
        });
      } else {
        targetFolder = resolveSafeEmptySaveSlot({
          protectedSlots: entry.state.protectedSlots,
          savesDir: this.activeLaunchConfig.savesDir,
          knownOccupiedSlots: entry.state.knownOccupiedSlots,
        });
      }

      assertSaveTargetAllowed({
        folder: targetFolder,
        protectedSlots: entry.state.protectedSlots,
        savesDir: this.activeLaunchConfig.savesDir,
        knownOccupiedSlots: entry.state.knownOccupiedSlots,
      });

      const wireFolder =
        params?.isolatedCampaignFolder && process.platform === 'darwin'
          ? toWineZPath(targetFolder)
          : targetFolder;
      const res = await transport.callTool('worldbox_save_world', {
        folder: wireFolder,
        compress: true,
      });

      const resolvedPath = asString(res.data.path) ?? targetFolder;
      const tick = this.live.worldState?.tick ?? entry.state.lastTick;
      const saveName = params?.name?.trim() || path.basename(targetFolder);

      if (!params?.isolatedCampaignFolder) {
        entry.state.activeSlot = targetFolder;
        const norm = normalizeSlotName(targetFolder);
        if (!entry.state.knownOccupiedSlots.includes(norm)) {
          entry.state.knownOccupiedSlots.push(norm);
        }
      }
      entry.state.activeSavePath = resolvedPath;
      entry.state.checkpoints[saveName] = {
        name: saveName,
        slotOrPath: resolvedPath,
        tick,
        savedAt: new Date().toISOString(),
        mapDimensions: entry.state.mapDimensions,
        bindingCount: Object.keys(entry.state.bindings).length,
        campaignCheckpointId: params?.campaignCheckpointId,
      };
      entry.state.chronicle.push({
        id: `wb_save_${Date.now()}`,
        tick,
        timestamp: new Date().toISOString(),
        kind: 'checkpoint',
        title: `保存世界存档：${saveName}`,
        detail: `已将 T=${tick} 世界状态保存至独立存档「${targetFolder}」。`,
        visibility: 'kp_only',
        revealedTo: [],
        metadata: { saveName, slotOrPath: resolvedPath },
      });

      this.persistEntry(entry);
      this.notifyChanged(projectId);
      return { slotOrPath: resolvedPath, view: this.getKpView(projectId) };
    });
  }

  async loadWorld(
    projectId: string,
    params: { checkpointName?: string; pathOrSlot?: string },
  ): Promise<WorldBoxKpView> {
    return this.enqueueWrite(async () => {
      const entry = this.ensureEntry(projectId);
      this.assertWritable('load_world');
      const transport = this.assertConnected();

      if (params.checkpointName && !entry.state.checkpoints[params.checkpointName]) {
        throw new WorldBoxError('INVALID_ARGS', `未找到已登记的存档节点：${params.checkpointName}`);
      }
      const target =
        (params.checkpointName && entry.state.checkpoints[params.checkpointName]?.slotOrPath) ||
        params.pathOrSlot?.trim();
      if (!target) {
        throw new WorldBoxError('INVALID_ARGS', '请提供有效的存档节点名或存档路径。');
      }

      const recordedCheckpointPaths = Object.values(entry.state.checkpoints).map((cp) => cp.slotOrPath);
      const loadSource = resolveLoadWorldSource({
        projectDir: entry.projectDir,
        rawTarget: target,
        recordedCheckpointPaths,
      });

      const ui = await transport.callTool('worldbox_get_ui_state').catch(() => null);
      if (ui && asBool(ui.data.window_active)) {
        await transport.callTool('worldbox_dismiss_window').catch(() => undefined);
      }
      await transport.callTool('worldbox_pause').catch(() => undefined);

      const preLoadState = await transport.callTool('worldbox_get_world_state').catch(() => null);
      if (loadSource.mode === 'bytes_b64') {
        const rawBytes = fs.readFileSync(loadSource.archiveFile);
        await transport.callTool('worldbox_load_world', {
          bytes_b64: rawBytes.toString('base64'),
        });
      } else {
        await transport.callTool('worldbox_load_world', { path: loadSource.slot });
      }
      await this.waitForWorldTransition(transport, {
        previousSeed: preLoadState?.data.seed,
        previousTick: preLoadState ? asNumber(preLoadState.data.tick, -1) : -1,
      });
      await transport.callTool('worldbox_pause').catch(() => undefined);

      entry.state.activeSavePath =
        loadSource.mode === 'bytes_b64' ? loadSource.archiveFile : loadSource.slot;
      entry.state.lastSnapshot = null; // reset diff baseline after load
      const tick = this.live.worldState?.tick ?? entry.state.lastTick;
      entry.state.chronicle.push({
        id: `wb_load_${Date.now()}`,
        tick,
        timestamp: new Date().toISOString(),
        kind: 'checkpoint',
        title: `读取世界存档：${params.checkpointName ?? path.basename(loadSource.displayTarget)}`,
        detail: `已通过 ${loadSource.mode === 'bytes_b64' ? 'bytes_b64' : '槽位'} 从「${loadSource.displayTarget}」恢复 WorldBox 实机世界。`,
        visibility: 'kp_only',
        revealedTo: [],
        metadata: { loadMode: loadSource.mode, source: loadSource.displayTarget },
      });
      this.persistEntry(entry);
      await this.syncSnapshot(projectId, { force: true });
      return this.getKpView(projectId);
    });
  }

  // ---------------------------------------------------------------------------
  // Overlay, Fog-of-War & Entity Binding Mutations (Local TTTRPGE State)
  // ---------------------------------------------------------------------------

  setRegionVisibility(
    projectId: string,
    regionId: string,
    patch: {
      visibility?: WorldBoxVisibility;
      revealedTo?: string[];
      addViewers?: string[];
      removeViewers?: string[];
      overlayTags?: string[];
      notes?: string;
    },
  ): WorldBoxKpView {
    const entry = this.ensureEntry(projectId);
    const region = entry.blueprint?.regions.find((r) => r.id === regionId);
    if (!region) {
      throw new WorldBoxError('INVALID_ARGS', `未知区域 ID：${regionId}`);
    }
    const prev = entry.state.regionOverrides[regionId] ?? {
      visibility: region.defaultVisibility,
      revealedTo: [],
      overlayTags: region.overlayTags ?? [],
    };
    const viewers = new Set<string>(patch.revealedTo ?? prev.revealedTo);
    for (const v of patch.addViewers ?? []) {
      if (v.trim()) viewers.add(v.trim());
    }
    for (const v of patch.removeViewers ?? []) {
      viewers.delete(v.trim());
    }

    entry.state.regionOverrides[regionId] = {
      visibility: patch.visibility ?? prev.visibility,
      revealedTo: Array.from(viewers).sort(),
      overlayTags: patch.overlayTags ?? prev.overlayTags,
      notes: patch.notes !== undefined ? patch.notes : prev.notes,
    };
    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  setLandmarkVisibility(
    projectId: string,
    landmarkId: string,
    patch: { visibility?: WorldBoxVisibility; addViewers?: string[]; removeViewers?: string[] },
  ): WorldBoxKpView {
    const entry = this.ensureEntry(projectId);
    const lm = entry.blueprint?.landmarks.find((item) => item.id === landmarkId);
    if (!lm) {
      throw new WorldBoxError('INVALID_ARGS', `未知地标 ID：${landmarkId}`);
    }
    const prev = entry.state.landmarkOverrides[landmarkId] ?? {
      visibility: lm.defaultVisibility,
      revealedTo: [],
    };
    const viewers = new Set<string>(prev.revealedTo);
    for (const v of patch.addViewers ?? []) {
      if (v.trim()) viewers.add(v.trim());
    }
    for (const v of patch.removeViewers ?? []) {
      viewers.delete(v.trim());
    }
    entry.state.landmarkOverrides[landmarkId] = {
      visibility: patch.visibility ?? prev.visibility,
      revealedTo: Array.from(viewers).sort(),
    };
    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  upsertBinding(
    projectId: string,
    binding: Partial<WorldBoxEntityBinding> & { bindingId: string; displayName?: string },
  ): WorldBoxKpView {
    const entry = this.ensureEntry(projectId);
    const id = binding.bindingId.trim();
    if (!id) {
      throw new WorldBoxError('INVALID_ARGS', 'bindingId 不能为空。');
    }
    const prev = entry.state.bindings[id];
    const next: WorldBoxEntityBinding = {
      bindingId: id,
      spawnKey: binding.spawnKey ?? prev?.spawnKey,
      role: binding.role ?? prev?.role ?? 'named_npc',
      displayName: binding.displayName?.trim() || prev?.displayName || id,
      semanticFaction: binding.semanticFaction ?? prev?.semanticFaction,
      assetId: binding.assetId ?? prev?.assetId,
      campaignEntityId:
        binding.campaignEntityId !== undefined ? binding.campaignEntityId : prev?.campaignEntityId,
      externalId: binding.externalId !== undefined ? binding.externalId : (prev?.externalId ?? null),
      externalCityId:
        binding.externalCityId !== undefined ? binding.externalCityId : (prev?.externalCityId ?? null),
      externalKingdomId:
        binding.externalKingdomId !== undefined
          ? binding.externalKingdomId
          : (prev?.externalKingdomId ?? null),
      spawnCoord: binding.spawnCoord ?? prev?.spawnCoord,
      lastKnownCoord: binding.lastKnownCoord ?? prev?.lastKnownCoord,
      regionId: binding.regionId ?? prev?.regionId,
      spawnTick: binding.spawnTick ?? prev?.spawnTick,
      status: binding.status ?? prev?.status ?? 'campaign_only',
      matchConfidence: binding.matchConfidence ?? prev?.matchConfidence ?? 'campaign_only',
      spotlightLocked: binding.spotlightLocked ?? prev?.spotlightLocked ?? false,
      visibility: binding.visibility ?? prev?.visibility ?? 'discovered',
      revealedTo: binding.revealedTo ?? prev?.revealedTo ?? [],
      overlayTags: binding.overlayTags ?? prev?.overlayTags ?? [],
      notes: binding.notes !== undefined ? binding.notes : prev?.notes,
    };
    entry.state.bindings[id] = next;
    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  toggleSpotlight(projectId: string, bindingId: string, locked: boolean): WorldBoxKpView {
    const entry = this.ensureEntry(projectId);
    const existing = entry.state.bindings[bindingId];
    if (!existing) {
      throw new WorldBoxError('INVALID_ARGS', `未找到绑定实体：${bindingId}`);
    }
    existing.spotlightLocked = locked;
    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  addChronicleNote(
    projectId: string,
    params: {
      title: string;
      detail: string;
      regionId?: string;
      visibility?: WorldBoxVisibility;
      revealedTo?: string[];
      kind?: WorldBoxChronicleKind;
    },
  ): WorldBoxKpView {
    const entry = this.ensureEntry(projectId);
    if (!params.title.trim() || !params.detail.trim()) {
      throw new WorldBoxError('INVALID_ARGS', '编年史标题与正文不能为空。');
    }
    const tick = this.live.worldState?.tick ?? entry.state.lastTick;
    entry.state.chronicle.push({
      id: `wb_note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      tick,
      timestamp: new Date().toISOString(),
      kind: params.kind ?? 'kp_note',
      title: params.title.trim(),
      detail: params.detail.trim(),
      regionId: params.regionId?.trim() || undefined,
      visibility: params.visibility ?? 'public',
      revealedTo: params.revealedTo ?? [],
    });
    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  updateChronicleVisibility(
    projectId: string,
    entryId: string,
    patch: { visibility?: WorldBoxVisibility; addViewers?: string[] },
  ): WorldBoxKpView {
    const entry = this.ensureEntry(projectId);
    const item = entry.state.chronicle.find((c) => c.id === entryId);
    if (!item) {
      throw new WorldBoxError('INVALID_ARGS', `未找到编年史条目：${entryId}`);
    }
    if (patch.visibility) item.visibility = patch.visibility;
    if (patch.addViewers?.length) {
      const set = new Set(item.revealedTo);
      for (const v of patch.addViewers) {
        if (v.trim()) set.add(v.trim());
      }
      item.revealedTo = Array.from(set).sort();
    }
    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  updateOverlayRules(
    projectId: string,
    patch: Partial<WorldBoxOverlayRulesState>,
  ): WorldBoxKpView {
    const entry = this.ensureEntry(projectId);
    if (patch.calendar !== undefined) entry.state.overlayRules.calendar = patch.calendar;
    if (Array.isArray(patch.eraTags)) entry.state.overlayRules.eraTags = patch.eraTags.map(String);
    if (Array.isArray(patch.activeConditions)) {
      entry.state.overlayRules.activeConditions = patch.activeConditions.map(String);
    }
    if (Array.isArray(patch.notes)) entry.state.overlayRules.notes = patch.notes.map(String);
    this.persistEntry(entry);
    this.notifyChanged(projectId);
    return this.getKpView(projectId);
  }

  async shutdown(): Promise<void> {
    if (this.transport) {
      await this.transport.close();
      this.transport = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Parsers & Helpers
  // ---------------------------------------------------------------------------

  /**
   * Waits reliably for an async generate_world / load_world transition to actually complete.
   * Because WorldBox can still report world_loading=false (and same dimensions) immediately after
   * returning "scheduled", and tick increments even while paused, we require observing EITHER:
   *  1. a real world_loading: true -> false transition, OR
   *  2. seed change / tick reset, OR
   *  3. expected city ID/name verification via list_cities (plus a settle grace pass).
   */
  private async waitForWorldTransition(
    transport: WorldBoxMcpTransport,
    opts?: {
      timeoutMs?: number;
      previousSeed?: unknown;
      previousTick?: number;
      expectedDimensions?: { width: number; height: number };
      expectedCities?: Array<{ id: number; name: string }>;
    },
  ): Promise<void> {
    const timeoutMs = opts?.timeoutMs ?? 25_000;
    const deadline = Date.now() + timeoutMs;
    let sawLoading = false;
    let pollsWithoutTransition = 0;

    while (Date.now() < deadline) {
      const ui = await transport.callTool('worldbox_get_ui_state').catch(() => null);
      const loading = ui ? asBool(ui.data.world_loading, false) : false;
      if (loading) {
        sawLoading = true;
        await sleep(this.pollIntervalMs);
        continue;
      }

      const ws = await transport.callTool('worldbox_get_world_state').catch(() => null);
      const w = ws ? asNumber(ws.data.width, 0) : 0;
      const h = ws ? asNumber(ws.data.height, 0) : 0;
      const dimsMatch =
        w > 0 &&
        h > 0 &&
        (!opts?.expectedDimensions ||
          (w === opts.expectedDimensions.width && h === opts.expectedDimensions.height));

      if (!dimsMatch) {
        await sleep(this.pollIntervalMs);
        continue;
      }

      const currSeed = ws?.data.seed;
      const currTick = ws ? asNumber(ws.data.tick, -1) : -1;
      const seedChanged =
        opts?.previousSeed !== undefined &&
        currSeed !== undefined &&
        String(currSeed) !== String(opts.previousSeed);
      const tickReset =
        opts?.previousTick !== undefined &&
        opts.previousTick > 0 &&
        currTick >= 0 &&
        currTick < opts.previousTick;

      let citiesVerified = false;
      if (opts?.expectedCities && opts.expectedCities.length > 0) {
        const cRes = await transport.callTool('worldbox_list_cities', {}).catch(() => null);
        if (cRes) {
          const liveCities = this.parseCities(cRes.data);
          const allMatched = opts.expectedCities.every((exp) =>
            liveCities.some((c) => c.id === exp.id || (exp.name && c.name === exp.name)),
          );
          if (allMatched) {
            citiesVerified = true;
          } else {
            // Keep waiting until the loaded archive's expected cities appear
            await sleep(this.pollIntervalMs);
            continue;
          }
        }
      }

      if (sawLoading || seedChanged || tickReset || citiesVerified) {
        return;
      }

      // If reloading an archive with identical seed/dimensions and no expectedCities, wait at least 2 polls
      // so we don't return before Unity starts & finishes loading on the next frame
      pollsWithoutTransition++;
      if (pollsWithoutTransition >= 2 && (!opts?.expectedCities || opts.expectedCities.length === 0)) {
        return;
      }
      await sleep(this.pollIntervalMs);
    }

    throw new WorldBoxError(
      'BRIDGE_ERROR',
      '等待 WorldBox 世界加载/生成完成超时（未观测到 loading 完成、seed 变化或预期城邦校验通过）。',
    );
  }

  private extractFirstSpawnId(data: Record<string, unknown>): string | number | null {
    if (typeof data.id === 'number' || typeof data.id === 'string') return data.id;
    if (typeof data.actor_id === 'number' || typeof data.actor_id === 'string') return data.actor_id;
    if (Array.isArray(data.ids) && data.ids.length > 0) {
      const first = data.ids[0];
      if (typeof first === 'number' || typeof first === 'string') return first;
    }
    if (Array.isArray(data.actor_ids) && data.actor_ids.length > 0) {
      const first = data.actor_ids[0];
      if (typeof first === 'number' || typeof first === 'string') return first;
    }
    return null;
  }

  private parseUiState(data: Record<string, unknown>): WorldBoxUiState {
    return {
      windowActive: asBool(data.window_active ?? data.windowActive),
      currentWindow: asString(data.current_window ?? data.currentWindow) ?? null,
      configPaused: asBool(data.config_paused ?? data.configPaused),
      effectivePaused: asBool(data.effective_paused ?? data.effectivePaused),
      worldLoading: asBool(data.world_loading ?? data.worldLoading),
      raw: data,
    };
  }

  private parseWorldState(data: Record<string, unknown>): WorldBoxWorldState {
    const pops = data.populations && typeof data.populations === 'object'
      ? (data.populations as Record<string, unknown>)
      : null;
    return {
      width: asNumber(data.width, 0),
      height: asNumber(data.height, 0),
      seed: typeof data.seed === 'string' || typeof data.seed === 'number' ? data.seed : null,
      tick: asNumber(data.tick, 0),
      paused: asBool(data.paused),
      populationAlive: asNumber(
        data.population_alive ?? data.populationAlive ?? pops?.alive ?? data.population,
        0,
      ),
      populationTotal:
        data.population_total !== undefined || pops?.lifetime !== undefined
          ? asNumber(data.population_total ?? pops?.lifetime, 0)
          : undefined,
      kingdomsAlive: asNumber(data.kingdoms_alive ?? data.kingdomsAlive ?? data.kingdoms, 0),
      citiesAlive: asNumber(data.cities_alive ?? data.citiesAlive ?? data.cities, 0),
      speedId: asString(data.speed_id ?? data.speedId ?? data.speed),
      raw: data,
    };
  }

  private parseKingdoms(data: Record<string, unknown>): WorldBoxKingdom[] {
    const rawItems = Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.kingdoms)
        ? data.kingdoms
        : [];
    const list: WorldBoxKingdom[] = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      list.push({
        id: asNumber(r.id, 0),
        name: asString(r.name) ?? `Kingdom #${asNumber(r.id, 0)}`,
        race: asString(r.race),
        kingName: asString(r.king_name ?? r.kingName ?? r.king) ?? null,
        capitalCityId:
          r.capital_city_id !== undefined && r.capital_city_id !== null
            ? asNumber(r.capital_city_id)
            : null,
        citiesCount: asNumber(r.cities_count ?? r.citiesCount, 0),
        unitsCount: asNumber(r.units_count ?? r.unitsCount ?? r.population, 0),
      });
    }
    return list;
  }

  private parseCities(data: Record<string, unknown>): WorldBoxCity[] {
    const rawItems = Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.cities)
        ? data.cities
        : [];
    const list: WorldBoxCity[] = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      list.push({
        id: asNumber(r.id, 0),
        name: asString(r.name) ?? `City #${asNumber(r.id, 0)}`,
        kingdomId:
          r.kingdom_id !== undefined && r.kingdom_id !== null ? asNumber(r.kingdom_id) : null,
        kingdomName: asString(r.kingdom_name ?? r.kingdomName) ?? null,
        leaderName: asString(r.leader_name ?? r.leaderName) ?? null,
        buildingCount: asNumber(r.building_count ?? r.buildingCount, 0),
        unitCount: asNumber(r.unit_count ?? r.unitCount ?? r.population, 0),
      });
    }
    return list;
  }
}
