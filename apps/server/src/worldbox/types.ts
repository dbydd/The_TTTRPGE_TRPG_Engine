export type WorldBoxVisibility = 'public' | 'discovered' | 'kp_only';

/**
 * Feature gate for the experimental WorldBox sandbox bridge.
 * Disabled by default; set `TTTRPGE_ENABLE_WORLDBOX=1` to opt in.
 */
export function isWorldBoxEnabled(): boolean {
  return process.env.TTTRPGE_ENABLE_WORLDBOX === '1';
}

export type WorldBoxBindingRole =
  | 'named_npc'
  | 'population'
  | 'wildlife'
  | 'city'
  | 'kingdom';

export type WorldBoxMatchConfidence =
  | 'exact_id'
  | 'spawn_anchor'
  | 'region_proxy'
  | 'campaign_only';

export interface WorldBoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WorldBoxPoint {
  x: number;
  y: number;
}

export interface WorldBoxSizeParam {
  zone_x: number;
  zone_y: number;
}

export interface WorldBoxTerrainOp {
  op: 'disc';
  tile?: string;
  topId?: string;
  x: number;
  y: number;
  r: number;
  note?: string;
}

export interface WorldBoxPowerOp {
  powerId: string;
  x: number;
  y: number;
  radius?: number;
  pulses?: number;
  x2?: number;
  y2?: number;
  note?: string;
}

export interface WorldBoxRegion {
  id: string;
  name: string;
  kind: 'province' | 'abyss' | 'sect' | 'city' | 'zone' | string;
  rect: WorldBoxRect;
  defaultVisibility: WorldBoxVisibility;
  overlayTags?: string[];
  description?: string;
}

export interface WorldBoxLandmark {
  id: string;
  name: string;
  regionId: string;
  x: number;
  y: number;
  kind: string;
  defaultVisibility: WorldBoxVisibility;
  description?: string;
}

export interface WorldBoxSpawnBindSpec {
  role: 'named_npc' | 'population' | 'wildlife';
  displayName?: string;
  campaignEntityId?: string;
  overlayTags?: string[];
}

export interface WorldBoxSpawnSpec {
  spawnKey: string;
  assetId: string;
  x: number;
  y: number;
  count: number;
  adult?: boolean;
  spawnHeight?: number;
  regionId?: string;
  semanticFaction?: string;
  bindAs?: WorldBoxSpawnBindSpec;
}

export interface WorldBoxBlueprintOverlayRules {
  calendar?: string;
  eraTags?: string[];
  cultivationStages?: string[];
  notes?: string[];
  [key: string]: unknown;
}

export interface WorldBoxBlueprint {
  schemaVersion?: string;
  id?: string;
  title?: string;
  description?: string;
  world: {
    sizeParam: WorldBoxSizeParam;
    width: number;
    height: number;
    targetSlot?: string;
    protectedSlots?: string[];
  };
  terrainOps: WorldBoxTerrainOp[];
  powerOps?: WorldBoxPowerOp[];
  regions: WorldBoxRegion[];
  landmarks: WorldBoxLandmark[];
  spawns: WorldBoxSpawnSpec[];
  overlayRules?: WorldBoxBlueprintOverlayRules;
}

export interface WorldBoxLaunchConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  worldboxDir?: string;
  savesDir?: string;
  timeoutMs?: number;
}

export interface WorldBoxHealthInfo {
  ok: boolean;
  gameVersion?: string;
  bridgeVersion?: string;
  tick?: number;
  raw?: Record<string, unknown>;
}

export interface WorldBoxCapabilitiesInfo {
  tools: string[];
  commands: string[];
  raw?: Record<string, unknown>;
}

export interface WorldBoxUiState {
  windowActive: boolean;
  currentWindow: string | null;
  configPaused: boolean;
  effectivePaused: boolean;
  worldLoading: boolean;
  raw?: Record<string, unknown>;
}

export interface WorldBoxWorldState {
  width: number;
  height: number;
  seed?: string | number | null;
  tick: number;
  paused: boolean;
  populationAlive: number;
  populationTotal?: number;
  kingdomsAlive: number;
  citiesAlive: number;
  speedId?: string;
  raw?: Record<string, unknown>;
}

export interface WorldBoxKingdom {
  id: number;
  name: string;
  race?: string;
  kingName?: string | null;
  capitalCityId?: number | null;
  citiesCount: number;
  unitsCount: number;
}

export interface WorldBoxCity {
  id: number;
  name: string;
  kingdomId: number | null;
  kingdomName?: string | null;
  leaderName?: string | null;
  buildingCount: number;
  unitCount: number;
}

export interface WorldBoxActorSample {
  id?: string | number | null;
  name?: string;
  assetId?: string;
  race?: string;
  kingdomId?: number | null;
  cityId?: number | null;
  x?: number;
  y?: number;
  alive?: boolean;
  raw?: Record<string, unknown>;
}

export interface WorldBoxScreenshotFrame {
  mimeType: string;
  dataBase64: string;
  width?: number;
  height?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  bytes?: number;
  capturedAt: string;
  tick: number;
}

export interface WorldBoxScreenshotMeta {
  available: boolean;
  mimeType?: string;
  width?: number;
  height?: number;
  capturedAt?: string;
  tick?: number;
}

export interface WorldBoxEntityBinding {
  bindingId: string;
  spawnKey?: string;
  role: WorldBoxBindingRole;
  displayName: string;
  semanticFaction?: string;
  assetId?: string;
  campaignEntityId?: string;
  externalId?: string | number | null;
  externalCityId?: number | null;
  externalKingdomId?: number | null;
  spawnCoord?: WorldBoxPoint;
  lastKnownCoord?: WorldBoxPoint;
  regionId?: string;
  spawnTick?: number;
  status: 'alive' | 'missing' | 'dead' | 'campaign_only';
  matchConfidence: WorldBoxMatchConfidence;
  spotlightLocked: boolean;
  visibility: WorldBoxVisibility;
  revealedTo: string[];
  overlayTags: string[];
  notes?: string;
}

export type WorldBoxChronicleKind =
  | 'world_built'
  | 'kingdom_founded'
  | 'kingdom_fell'
  | 'city_founded'
  | 'city_fell'
  | 'city_changed_kingdom'
  | 'population_shift'
  | 'binding_event'
  | 'god_action'
  | 'checkpoint'
  | 'kp_note';

export interface WorldBoxChronicleEntry {
  id: string;
  tick: number;
  timestamp: string;
  kind: WorldBoxChronicleKind;
  title: string;
  detail: string;
  regionId?: string;
  visibility: WorldBoxVisibility;
  revealedTo: string[];
  metadata?: Record<string, unknown>;
}

export interface WorldBoxDiffSnapshot {
  tick: number;
  capturedAt: string;
  populationAlive: number;
  kingdoms: Record<string, { id: number; name: string; race?: string; citiesCount: number; unitsCount: number }>;
  cities: Record<string, { id: number; name: string; kingdomId: number | null; kingdomName?: string | null; unitCount: number }>;
  regionSamples?: Record<string, { matched: number; sampleNames: string[] }>;
}

export interface WorldBoxCheckpointBinding {
  name: string;
  slotOrPath: string;
  tick: number;
  savedAt: string;
  mapDimensions: { width: number; height: number } | null;
  bindingCount: number;
  campaignCheckpointId?: string;
}

export interface WorldBoxOverlayRulesState {
  calendar: string;
  eraTags: string[];
  activeConditions: string[];
  notes: string[];
}

export interface WorldBoxRegionOverride {
  visibility: WorldBoxVisibility;
  revealedTo: string[];
  overlayTags?: string[];
  notes?: string;
}

export interface WorldBoxLandmarkOverride {
  visibility: WorldBoxVisibility;
  revealedTo: string[];
}

export interface WorldBoxPersistedState {
  version: 1;
  blueprintPath: string | null;
  blueprintMeta: {
    id: string;
    title: string;
    width: number;
    height: number;
    targetSlot?: string;
    importedFrom?: string;
    importedAt?: string;
  } | null;
  activeSlot: string | null;
  activeSavePath: string | null;
  protectedSlots: string[];
  knownOccupiedSlots: string[];
  lastTick: number;
  lastSyncedAt: string | null;
  mapDimensions: { width: number; height: number } | null;
  bindings: Record<string, WorldBoxEntityBinding>;
  regionOverrides: Record<string, WorldBoxRegionOverride>;
  landmarkOverrides: Record<string, WorldBoxLandmarkOverride>;
  overlayRules: WorldBoxOverlayRulesState;
  chronicle: WorldBoxChronicleEntry[];
  lastSnapshot: WorldBoxDiffSnapshot | null;
  checkpoints: Record<string, WorldBoxCheckpointBinding>;
  connectionConfig?: Partial<WorldBoxLaunchConfig>;
}

export type WorldBoxConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'ready'
  | 'error';

export interface WorldBoxBuildProgress {
  running: boolean;
  phase: 'idle' | 'generating' | 'painting' | 'powers' | 'spawning' | 'saving' | 'done' | 'error';
  completedOps: number;
  totalOps: number;
  allocatedSlot?: string;
  message?: string;
}

export interface WorldBoxEffectiveRegion extends WorldBoxRegion {
  visibility: WorldBoxVisibility;
  revealedTo: string[];
  notes?: string;
  sampledActors?: number;
}

export interface WorldBoxEffectiveLandmark extends WorldBoxLandmark {
  visibility: WorldBoxVisibility;
  revealedTo: string[];
}

export interface WorldBoxLiveCache {
  status: WorldBoxConnectionStatus;
  readOnly: boolean;
  lastError: string | null;
  health: WorldBoxHealthInfo | null;
  capabilities: WorldBoxCapabilitiesInfo | null;
  uiState: WorldBoxUiState | null;
  worldState: WorldBoxWorldState | null;
  kingdoms: WorldBoxKingdom[];
  cities: WorldBoxCity[];
  speeds: string[];
  availableTiles: string[];
  availableActors: string[];
  availablePowers: string[];
  screenshot: WorldBoxScreenshotFrame | null;
  buildProgress: WorldBoxBuildProgress;
  lastPolledAt: number;
}

export interface WorldBoxKpView {
  perspective: 'kp';
  initialized: boolean;
  connectionStatus: WorldBoxConnectionStatus;
  readOnlyMode: boolean;
  lastError: string | null;
  title: string;
  blueprintPath: string | null;
  activeSlot: string | null;
  activeSavePath: string | null;
  protectedSlots: string[];
  tick: number;
  paused: boolean;
  speedId: string | null;
  mapDimensions: { width: number; height: number } | null;
  health: WorldBoxHealthInfo | null;
  capabilities: WorldBoxCapabilitiesInfo | null;
  uiState: WorldBoxUiState | null;
  worldState: WorldBoxWorldState | null;
  kingdoms: WorldBoxKingdom[];
  cities: WorldBoxCity[];
  speeds: string[];
  terrainOpCount: number;
  terrainRevision: string | null;
  regions: WorldBoxEffectiveRegion[];
  landmarks: WorldBoxEffectiveLandmark[];
  bindings: WorldBoxEntityBinding[];
  overlayRules: WorldBoxOverlayRulesState;
  chronicle: WorldBoxChronicleEntry[];
  checkpoints: WorldBoxCheckpointBinding[];
  screenshotMeta: WorldBoxScreenshotMeta;
  buildProgress: WorldBoxBuildProgress;
  lastSyncedAt: string | null;
}

export interface WorldBoxFogRegionView {
  id: string;
  name: string;
  kind: string;
  rect: WorldBoxRect;
  visibility: 'public' | 'discovered';
  overlayTags: string[];
  description?: string;
  sampledActors?: number;
}

export interface WorldBoxFogLandmarkView {
  id: string;
  name: string;
  regionId: string;
  x: number;
  y: number;
  kind: string;
  description?: string;
}

export interface WorldBoxFogBindingView {
  bindingId: string;
  role: WorldBoxBindingRole;
  displayName: string;
  semanticFaction?: string;
  regionId?: string;
  lastKnownCoord?: WorldBoxPoint;
  status: 'alive' | 'missing' | 'dead' | 'campaign_only';
  overlayTags: string[];
  spotlightLocked: boolean;
}

export interface WorldBoxFogChronicleView {
  id: string;
  tick: number;
  timestamp: string;
  kind: WorldBoxChronicleKind;
  title: string;
  detail: string;
  regionId?: string;
}

export interface WorldBoxFogView {
  perspective: 'player' | 'spectator';
  viewerId: string;
  initialized: boolean;
  connected: boolean;
  title: string;
  tick: number;
  paused: boolean;
  mapDimensions: { width: number; height: number } | null;
  calendar: string;
  eraTags: string[];
  activeConditions: string[];
  terrainOpCount: number;
  terrainRevision: string | null;
  visibleRegions: WorldBoxFogRegionView[];
  visibleLandmarks: WorldBoxFogLandmarkView[];
  visibleBindings: WorldBoxFogBindingView[];
  visibleChronicle: WorldBoxFogChronicleView[];
  lastSyncedAt: string | null;
}

export type WorldBoxView = WorldBoxKpView | WorldBoxFogView;

export type WorldBoxRole = 'kp' | 'human_kp' | 'player' | 'human_pl' | 'spectator';

export type WorldBoxErrorCode =
  | 'NOT_CONNECTED'
  | 'READ_ONLY_BLOCKED'
  | 'SLOT_PROTECTED'
  | 'SLOT_OCCUPIED'
  | 'INVALID_BLUEPRINT'
  | 'INVALID_PATH'
  | 'INVALID_ARGS'
  | 'BRIDGE_ERROR'
  | 'FORBIDDEN';

export class WorldBoxError extends Error {
  readonly code: WorldBoxErrorCode;

  constructor(code: WorldBoxErrorCode, message: string) {
    super(message);
    this.name = 'WorldBoxError';
    this.code = code;
  }
}

export interface WorldBoxMcpCallResult {
  data: Record<string, unknown>;
  image?: {
    dataBase64: string;
    mimeType: string;
  };
  rawText?: string;
}

export interface WorldBoxMcpTransport {
  connect(): Promise<{ serverName?: string; tools: string[] }>;
  close(): Promise<void>;
  isConnected(): boolean;
  listTools(): Promise<string[]>;
  callTool(name: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<WorldBoxMcpCallResult>;
}
