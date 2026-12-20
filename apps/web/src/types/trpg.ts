export type UserRole = 'human_pl' | 'human_kp' | 'spectator';
export type GamePhase = 'ooc_discuss' | 'check_resolve' | 'stage_act' | 'free_banter';
export type PuppetControlMode = 'director' | 'manual' | 'auto';
export type StagePlayMode = 'single' | 'multi_4' | 'multi_8' | 'continuous';
export type CanvasTabId = string;
export const WORLD_BOX_TAB_ID = '__worldbox__';
export type MobileTabId = 'stage' | 'table' | 'canvas';
export type LoreLayer = 'L1_public' | 'L2_discovered' | 'L3_puppet' | 'L4_kp_secret';
export type ExportFormat = 'novel' | 'screenplay' | 'full_md' | 'json';

export type AssetCategory =
  | 'player_avatar'
  | 'puppet_avatar'
  | 'turnaround'
  | 'outfit'
  | 'quest_art'
  | 'scene_bg';

export interface AssetItem {
  id: string;
  name: string;
  category: AssetCategory;
  url: string;
  tags: string[];
  boundEntityId?: string;
  description?: string;
  createdAt: string;
}

export interface ChatChannel {
  id: string;
  name: string;
  kind: 'main' | 'dm' | 'group';
  memberIds: string[];
  createdBy: string;
  description?: string;
  createdAt: string;
}

export interface PuppetOutfit {
  id: string;
  name: string;
  description: string;
  avatarUrl: string;
  visualPromptNote: string;
  unlocked: boolean;
}

export interface QuestCard {
  id: string;
  title: string;
  kind: 'main' | 'side' | 'secret';
  status: 'active' | 'completed' | 'failed';
  summary: string;
  objectives: { id: string; text: string; done: boolean }[];
  artUrl?: string;
  visibleTo: 'all' | 'kp_only' | string;
}

export interface LoreEntry {
  id: string;
  title: string;
  layer: LoreLayer;
  keys: string[];
  secondaryKeys?: string[];
  logic?: 'AND_ANY' | 'NOT_ALL' | 'NOT_ANY' | 'AND_ALL';
  unlocked: boolean;
  ownerPuppetId?: string;
  insertionDepth: number;
  content: string;
}

export type ModelApiProtocol =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages';

export interface ModelProviderConfig {
  id: string;
  name: string;
  api: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  enabled?: boolean;
}

export interface LLMProtocolKnobs {
  maxTokens?: number;
  contextWindowMessages?: number;
  contextMaxChars?: number;
  topP?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  reasoningEffort?: 'default' | 'none' | 'minimal' | 'low' | 'medium' | 'high';
  verbosity?: 'default' | 'low' | 'medium' | 'high';
  enableThinking?: 'default' | 'on' | 'off';
  extraBodyJson?: string;
}

export interface PuppetLLMConfig extends LLMProtocolKnobs {
  liveEnabled: boolean;
  runMode?: 'llm_api' | 'acp';
  api?: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  acpCommand?: string;
  acpArgs?: string[];
  acpModeId?: string;
}

export type DiceRulesetId = 'graded_8tier' | 'coc7_classic' | 'pf2e_4tier';
export type DiceDifficulty = 'regular' | 'hard' | 'extreme';
export type CheckModifierKind =
  | 'target_delta'
  | 'roll_delta'
  | 'bonus_die'
  | 'penalty_die'
  | 'advantage'
  | 'disadvantage';

export interface CheckModifier {
  id?: string;
  source: string;
  label: string;
  kind: CheckModifierKind;
  value: number;
  appliesTo?: string[];
}

export interface PuppetTrait {
  id: string;
  name: string;
  description?: string;
  active?: boolean;
  tags?: string[];
  modifiers?: CheckModifier[];
}

export interface PuppetCard {
  id: string;
  name: string;
  roleType: 'pc' | 'npc' | 'narrator';
  ownerPlayerId: string;
  ownerDisplayName: string;
  modelLabel: string;
  llmConfig: PuppetLLMConfig;
  titleLine: string;
  avatarUrl: string;
  turnaroundUrl?: string;
  activeOutfitId: string;
  outfits: PuppetOutfit[];
  description: string;
  personality: string;
  scenario: string;
  actingContract: string;
  knowledgeScope: string[];
  stateProjection: {
    hp: number;
    hpMax: number;
    cognition: number;
    cognitionMax: number;
    condition: string;
    inventory: string[];
    skills?: Record<string, number>;
    attributes?: Record<string, number>;
    traits?: PuppetTrait[];
  };
}

export interface AgentLLMConfig extends LLMProtocolKnobs {
  mode: 'demo' | 'openai_live' | 'pi_cli_live' | 'acp_live';
  api?: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  acpCommand?: string;
  acpArgs?: string[];
  acpModeId?: string;
  fallbackApi?: ModelApiProtocol;
  fallbackBaseUrl?: string;
  fallbackApiKey?: string;
  fallbackModel?: string;
}

export interface SelfEditLogItem {
  id: string;
  time: string;
  summary: string;
}

export interface SharedAgentRef {
  sharedId: string;
  vaultDir?: string;
  syncAgentsMd?: boolean;
  syncMemoryBank?: boolean;
  syncSession?: boolean;
  syncStickers?: boolean;
  syncWorkspace?: boolean;
  syncProfile?: boolean;
}

export interface AgentUsageCostBreakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface AgentUsageTelemetry {
  model: string;
  contextTokens: number;
  contextWindow: number | null;
  contextPercent: number | null;
  compactionCount: number;
  isCompacting?: boolean;
  lastCompactionAt?: string;
  lastCompactionBeforeTokens?: number;
  lastCompactionAfterTokens?: number;
  lastTurn?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cacheHitRate: number | null;
    costUsd: number | null;
    timestamp?: string;
  };
  totals: {
    turns: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cacheHitRate: number | null;
    costUsd: number | null;
    costBreakdown?: AgentUsageCostBreakdown;
    cacheSavingsUsd?: number | null;
  };
  pricingSource?: 'provider' | 'live_catalog' | 'pi_builtin' | 'none';
  pricingPerMillion?: AgentUsageCostBreakdown;
  updatedAt: string;
}

export interface PiAgentProfile {
  id: string;
  name: string;
  kind: 'kp' | 'ai_pl' | 'human_pl';
  avatarUrl: string;
  bio: string;
  titleBadge: string;
  accentColor: string;
  diceColor: string;
  boundPuppetId: string;
  boundPuppetName: string;
  archetype: string;
  model: string;
  llmConfig: AgentLLMConfig;
  allowSelfEdit: boolean;
  selfEditLogs: SelfEditLogItem[];
  status: string;
  activityState?: 'idle' | 'thinking' | 'tool_calling' | 'acting' | 'error';
  activityChannelId?: string;
  activitySteps?: { label: string; done: boolean }[];
  activityStartedAt?: number;
  telemetry?: AgentUsageTelemetry;
  sessionCheckpoint: string;
  plugins: string[];
  codemodeEnabled?: boolean;
  bashEnabled?: boolean;
  sharedRef?: SharedAgentRef;
  mcpServers?: Record<string, McpServerConfigItem>;
  workspaceFiles: { path: string; content: string }[];
}

export interface StageEntry {
  id: string;
  speakerId: string;
  speakerName: string;
  speakerKind: 'narrator' | 'pc' | 'npc';
  speakerAvatarUrl?: string;
  outfitName?: string;
  ownerNote?: string;
  timestamp: string;
  swipes: string[];
  activeSwipe: number;
  ephemeralDirection?: string;
  triggeredLoreIds: string[];
  modelUsed: string;
  location: string;
  presentPuppetIds?: string[];
}

export interface LiveTextStreamEvent {
  streamType: 'stage' | 'table';
  streamId: string;
  channelId?: string;
  speakerId: string;
  speakerName: string;
  speakerKind: 'narrator' | 'pc' | 'npc' | 'kp' | 'ai_pl';
  speakerAvatarUrl?: string;
  presentPuppetIds?: string[];
  delta?: string;
  fullText: string;
  done: boolean;
  timestamp: string;
}

export interface ToolTraceStep {
  tool: string;
  summary: string;
}

export interface RollData {
  id: string;
  batchId?: string;
  actorName: string;
  skill: string;
  expression: string;
  target: number;
  baseTarget?: number;
  effectiveTarget?: number;
  ruleset?: DiceRulesetId;
  difficulty?: DiceDifficulty;
  modifiers?: CheckModifier[];
  modifierBreakdown?: string;
  thresholdScaleText?: string;
  achievedTierLabel?: string;
  margin?: number;
  rolled?: number;
  detailRolls?: number[];
  outcome?:
    | 'critical'
    | 'extreme'
    | 'hard'
    | 'success'
    | 'partial_fail'
    | 'fail'
    | 'severe_fail'
    | 'fumble'
    | 'raw';
  ruleDirection?: 'lte' | 'gte' | 'raw';
  passed?: boolean | null;
  comparisonText?: string;
  verdictText?: string;
  adjudicatedBy?: 'dice_maiden';
  requestedBy?: string;
  kpOnlyVerdict?: string;
  secret?: boolean;
  pending?: boolean;
  reason: string;
}

export interface StickerItem {
  id: string;
  name: string;
  url: string;
  caption?: string;
  source: 'project' | 'shared' | 'builtin';
}

export interface TableImageAttachment {
  url: string;
  name: string;
  mimeType?: string;
}

export interface TableMessage {
  id: string;
  channel: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl?: string;
  authorKind: 'kp' | 'ai_pl' | 'human_pl' | 'system';
  roleHint?: string;
  timestamp: string;
  body: string;
  sticker?: { url: string; name: string };
  images?: TableImageAttachment[];
  toolTrace?: ToolTraceStep[];
  roll?: RollData;
  stageJumpId?: string;
  isWhisper?: boolean;
  failed?: boolean;
  retryContext?: {
    promptText: string;
    responderId: string;
    sticker?: { url: string; name: string };
  };
}

export interface RuleClause {
  id: string;
  clauseNo: string;
  text: string;
  anomalyNote?: string;
  flagged: boolean;
  linkedZoneId?: string;
}

export interface MapZone {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  status: 'current' | 'explored' | 'fog' | 'hazard';
  summary: string;
  rulesHint: string;
}

export type MapPinIcon = 'pin' | 'flag' | 'skull' | 'star' | 'eye' | 'camp' | 'quest' | 'note';

export interface MapPin {
  id: string;
  x: number;
  y: number;
  label: string;
  note?: string;
  tags: string[];
  color: string;
  icon?: MapPinIcon;
  authorId: string;
  authorName: string;
  authorRole: 'kp' | 'pl';
  visibility: 'all' | 'kp_only';
  linkedZoneId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MapStroke {
  id: string;
  points: Array<{ x: number; y: number }>;
  color: string;
  width: number;
  dashed?: boolean;
  label?: string;
  authorId: string;
  authorName: string;
  visibility: 'all' | 'kp_only';
  createdAt: string;
}

export interface MapTextLabel {
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize?: number;
  badge?: boolean;
  authorId: string;
  authorName: string;
  visibility: 'all' | 'kp_only';
  createdAt: string;
}

export interface MapBoardData {
  title?: string;
  backgroundUrl?: string;
  backgroundOpacity?: number;
  width: number;
  height: number;
  showGrid?: boolean;
  showZones?: boolean;
  pins: MapPin[];
  strokes: MapStroke[];
  labels: MapTextLabel[];
}

export interface SandboxWidgetSpec {
  id: string;
  title: string;
  author: string;
  description: string;
  html: string;
  templateId?: string;
}

export type WidgetEventTarget = 'table' | 'stage' | 'both' | 'host';

export interface WidgetHostDispatchEvent {
  id: string;
  targetWidgetId: string;
  eventType: string;
  sourcePane: 'table' | 'stage' | 'agent' | 'host';
  sourceLabel?: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface WidgetTemplateMeta {
  id: string;
  defaultWidgetId: string;
  title: string;
  category: 'trpg_core' | 'map' | 'custom';
  icon: 'scroll' | 'check-square' | 'clock' | 'map' | 'edit' | 'code';
  author: string;
  description: string;
  isCustomTemplate?: boolean;
}

export interface BridgeLogItem {
  id: string;
  time: string;
  direction: 'widget_to_host' | 'host_to_widget';
  summary: string;
}

export interface DirectorFrameSnapshot {
  id: string;
  kind: string;
  label: string;
  scope: 'session' | 'campaign';
  status: 'active' | 'paused' | 'completed' | 'failed';
  channelId?: string;
  step?: number;
  maxSteps?: number;
  detail?: string;
  meta?: Record<string, unknown>;
  createdAt: string;
}

export type McpExposureMode = 'codemode' | 'deferred' | 'direct' | 'hidden';

export interface McpServerConfigItem {
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  exposure?: McpExposureMode;
  description?: string;
  timeout?: number;
  toolExposure?: Record<string, McpExposureMode>;
}

export interface HindsightRagConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey?: string;
  enableForPuppets?: boolean;
  decisionRouting?: boolean;
  autoRetain?: boolean;
  recallBudget?: 'low' | 'mid' | 'high';
  maxRecallTokens?: number;
}

export interface SystemOneConfig {
  mode: 'typesafe_system_one' | 'openai_decisions' | 'off';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  threshold?: number;
  maxCascadeDepth?: number;
}

export interface AcpPresetItem {
  id: string;
  label: string;
  command: string;
  args: string[];
  available: boolean;
}

export interface AcpProbeResponse {
  ok: boolean;
  command: string;
  args: string[];
  agentInfo?: { name: string; title?: string; version?: string };
  models: Array<{ value: string; name: string; description?: string }>;
  currentModel?: string;
  modes: Array<{ value: string; name: string; description?: string }>;
  currentMode?: string;
  latencyMs: number;
  error?: string;
}

export interface QuickStartConfigPayload {
  connectionKind: 'llm_api' | 'acp';
  providerName: string;
  baseUrl: string;
  apiKey: string;
  api: ModelApiProtocol;
  primaryModel: string;
  puppetModel: string;
  purePlLock: boolean;
  acpCommand?: string;
  acpArgs?: string[];
  acpModeId?: string;
}

export interface ModelRoutingConfig {
  providers?: ModelProviderConfig[];
  puppetLiveEnabled: boolean;
  puppetRunMode?: 'llm_api' | 'acp';
  puppetApi?: ModelApiProtocol;
  puppetBaseUrl: string;
  puppetApiKey: string;
  puppetModel: string;
  puppetAcpCommand?: string;
  puppetAcpArgs?: string[];
  puppetAcpModel?: string;
  puppetAcpModeId?: string;
  agentMode: 'demo' | 'magpie_live' | 'pi_cli_live' | 'acp_live';
  agentApi?: ModelApiProtocol;
  agentBaseUrl: string;
  agentApiKey: string;
  agentModel: string;
  acpCommand?: string;
  acpArgs?: string[];
  acpModel?: string;
  acpModeId?: string;
  fallbackApi?: ModelApiProtocol;
  fallbackBaseUrl?: string;
  fallbackApiKey?: string;
  fallbackModel?: string;
  systemOne?: SystemOneConfig;
  hindsight?: HindsightRagConfig;
  codemodeEnabled?: boolean;
  codemodeMode?: 'on' | 'only';
  bashEnabled?: boolean;
  llmwikiDir?: string;
  sharedAgentsDir?: string;
  mcpServers?: Record<string, McpServerConfigItem>;
  piExtensions?: string[];
  piSkills?: string[];
  inheritHostPiPlugins?: boolean;
}

export interface CheckpointRecoveryScope {
  campaignState: boolean;
  managedFiles: boolean;
  piSessions: 'tree_branch' | 'snapshot' | 'none';
  deploymentConfig: 'preserved';
  hindsightMemory: 'not_rewound';
}

export interface CheckpointInfo {
  id: string;
  parentId?: string | null;
  label: string;
  createdAt: string;
  fileCount?: number;
  recoveryScope?: CheckpointRecoveryScope;
}

export interface StorageSummary {
  campaignDir: string;
  sqlitePath: string;
  assetsUploadsDir?: string;
  llmwikiDir?: string;
  sharedAgentsDir?: string;
  fileMappedDirs: string[];
  sqliteTables: string[];
}

export interface LlmWikiPageSummary {
  path: string;
  title: string;
  sizeBytes: number;
  updatedAt: string;
  excerpt: string;
}

export interface LlmWikiOverview {
  wikiDir: string;
  isExternal: boolean;
  relLabel: string;
  pageCount: number;
  pages: LlmWikiPageSummary[];
}

export interface SharedAgentSummary {
  sharedId: string;
  dirPath: string;
  name: string;
  kind: 'kp' | 'ai_pl';
  titleBadge: string;
  archetype: string;
  bio: string;
  avatarUrl: string;
  accentColor: string;
  diceColor: string;
  hasAgentsMd: boolean;
  hasPuppetCard: boolean;
  hasPiSession?: boolean;
  sessionFileCount?: number;
  hasStickers?: boolean;
  stickerCount?: number;
  puppetName?: string;
  workspaceFileCount: number;
  memoryEntryCount: number;
  sharedHindsightBankId: string;
  updatedAt: string;
}

export interface ProjectListItem {
  id: string;
  title: string;
  subtitle: string;
  dirPath: string;
  updatedAt: string;
}

export interface SceneBackdropConfig {
  imageUrl: string;
  assetId?: string;
  label?: string;
  imageOpacity?: number;
  blurPx?: number;
  foregroundOpacity?: number;
  updatedBy?: string;
  updatedAt?: string;
}

export interface CampaignSnapshot {
  id: string;
  title: string;
  subtitle: string;
  currentLocation: string;
  currentTime: string;
  presentPuppetIds?: string[];
  clockProgress: number;
  phase: GamePhase;
  channels: ChatChannel[];
  puppets: PuppetCard[];
  agents: PiAgentProfile[];
  lore: LoreEntry[];
  stageEntries: StageEntry[];
  tableMessages: TableMessage[];
  rules: RuleClause[];
  zones: MapZone[];
  mapBoard?: MapBoardData;
  quests: QuestCard[];
  assets: AssetItem[];
  widgets: SandboxWidgetSpec[];
  activeWidgetId: string;
  bridgeLogs: BridgeLogItem[];
  directorStack?: DirectorFrameSnapshot[];
  modelConfig: ModelRoutingConfig;
  maxAutonomousTurns?: number;
  humanControlMode?: PuppetControlMode;
  diceRuleset?: DiceRulesetId;
  sceneBackdrop?: SceneBackdropConfig | null;
  worldBox?: WorldBoxView;
}

/* ============================================================================
   Live Model Catalog & OMP Model Picker Contracts
   ============================================================================ */

export type ModelCategory = 'chat' | 'reasoning' | 'vision' | 'fast' | 'embedding' | 'audio';
export type ModelCategoryFilter = 'all' | 'chat' | 'reasoning' | 'vision' | 'fast' | 'other';

export interface CustomProviderProbe {
  id?: string;
  name?: string;
  api?: ModelApiProtocol;
  baseUrl: string;
  apiKey?: string;
}

export interface DiscoveredProvider {
  id: string;
  name: string;
  api: ModelApiProtocol;
  monogram: string;
  accentColor: string;
  baseUrl: string;
  apiKey: string;
  status: 'online' | 'offline' | 'error';
  latencyMs?: number;
  modelCount: number;
  error?: string;
}

export interface DiscoveredModel {
  id: string;
  displayName: string;
  api: ModelApiProtocol;
  providerId: string;
  providerName: string;
  providerMonogram: string;
  providerAccent: string;
  baseUrl: string;
  apiKey: string;
  ownedBy?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities: string[];
  outputModalities: string[];
  reasoning: boolean;
  reasoningLevels: string[];
  toolCall: boolean;
  categories: ModelCategory[];
}

export interface ModelCatalogResponse {
  fetchedAt: string;
  providers: DiscoveredProvider[];
  models: DiscoveredModel[];
}

/* ============================================================================
   Pi Agent Deep Inspection & Live Trace Contracts
   ============================================================================ */

export interface AgentLiveTraceEvent {
  id: string;
  timestamp: string;
  kind:
    | 'turn_start'
    | 'thinking'
    | 'text'
    | 'tool_start'
    | 'tool_end'
    | 'compaction'
    | 'retry'
    | 'settled';
  summary: string;
  detail?: string;
  toolName?: string;
  isError?: boolean;
}

export interface AgentLiveTraceState {
  thinkingText: string;
  draftText: string;
  activeToolName: string | null;
  events: AgentLiveTraceEvent[];
}

export interface AgentTraceItem {
  id: string;
  timestamp: string;
  kind:
    | 'trigger'
    | 'thinking'
    | 'tool_call'
    | 'tool_result'
    | 'assistant'
    | 'compaction'
    | 'system';
  title: string;
  customType?: string;
  channelName?: string;
  model?: string;
  thinking?: string;
  text?: string;
  toolName?: string;
  toolCallId?: string;
  toolArgs?: string;
  toolResultText?: string;
  isError?: boolean;
  usage?: { input?: number; output?: number; cacheRead?: number };
  stopReason?: string;
}

export interface AgentContextFileItem {
  path: string;
  label: string;
  category: 'stable_prefix' | 'system_prompt' | 'profile' | 'workspace' | 'pi_config' | 'project_file';
  loadingMode?: 'stable_prefix' | 'on_demand' | 'runtime_preview';
  editable: boolean;
  sizeBytes: number;
  content: string;
}

export interface AgentPiInspection {
  agentId: string;
  agentName: string;
  agentKind: 'kp' | 'ai_pl' | 'human_pl';
  firewallBlocked: boolean;
  process: {
    sessionActive: boolean;
    sessionId: string | null;
    sessionFile: string | null;
    cwd: string;
    model: string;
    baseUrl: string;
    thinkingLevel: string;
    isStreaming: boolean;
    activityState: 'idle' | 'thinking' | 'tool_calling' | 'acting' | 'error';
    status: string;
    totalEntries: number;
    estimatedContextTokens: number;
    usageSummary: { input: number; output: number; cacheRead: number };
    compactionCount: number;
    lastUpdatedAt: string | null;
  };
  live: AgentLiveTraceState;
  timeline: AgentTraceItem[];
  systemPrompt: string;
  contextFiles: AgentContextFileItem[];
  capabilities: {
    codemodeEnabled: boolean;
    codemodeMode: 'on' | 'only';
    bashEnabled?: boolean;
    assetsUploadsDir?: string;
    llmwikiDir?: string;
    mcpServers: Array<{
      name: string;
      enabled: boolean;
      exposure: string;
      transport: 'stdio' | 'http';
      source: string;
      override?: string;
      target?: string;
    }>;
    mcpErrors: string[];
    activeTools: string[];
    toolsGrouped: {
      builtin: string[];
      trpg: string[];
      kp: string[];
      hindsight: string[];
      mcp: string[];
      codemode: string[];
      extension: string[];
    };
    loadedExtensions: string[];
    loadedSkills: string[];
    extensionErrors: string[];
    configuredExtensionPaths: string[];
    configuredSkillPaths: string[];
    hindsightRag:
      | {
          enabled: true;
          baseUrl: string;
          privateBankId: string;
          publicBankId: string;
          publicAccess: 'read-write' | 'read';
        }
      | { enabled: false };
  };
}

/* ============================================================================
   WorldBox Live MCP Bridge & Cangming Overlay Contracts
   ============================================================================ */

export type WorldBoxVisibility = 'public' | 'discovered' | 'kp_only';
export type WorldBoxBindingRole = 'named_npc' | 'population' | 'wildlife' | 'city' | 'kingdom';
export type WorldBoxMatchConfidence = 'exact_id' | 'spawn_anchor' | 'region_proxy' | 'campaign_only';
export type WorldBoxConnectionStatus = 'disconnected' | 'connecting' | 'ready' | 'error';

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

export interface WorldBoxTerrainOp {
  op: 'disc';
  tile?: string;
  topId?: string;
  x: number;
  y: number;
  r: number;
  note?: string;
}

export interface WorldBoxMapOpsPayload {
  revision: string | null;
  width: number;
  height: number;
  ops: WorldBoxTerrainOp[];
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
}

export interface WorldBoxUiState {
  windowActive: boolean;
  currentWindow: string | null;
  configPaused: boolean;
  effectivePaused: boolean;
  worldLoading: boolean;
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

export interface WorldBoxEffectiveRegion {
  id: string;
  name: string;
  kind: string;
  rect: WorldBoxRect;
  defaultVisibility: WorldBoxVisibility;
  visibility: WorldBoxVisibility;
  revealedTo: string[];
  overlayTags?: string[];
  description?: string;
  notes?: string;
  sampledActors?: number;
}

export interface WorldBoxEffectiveLandmark {
  id: string;
  name: string;
  regionId: string;
  x: number;
  y: number;
  kind: string;
  defaultVisibility: WorldBoxVisibility;
  visibility: WorldBoxVisibility;
  revealedTo: string[];
  description?: string;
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

export interface WorldBoxChronicleEntry {
  id: string;
  tick: number;
  timestamp: string;
  kind: string;
  title: string;
  detail: string;
  regionId?: string;
  visibility: WorldBoxVisibility;
  revealedTo: string[];
}

export interface WorldBoxCheckpointBinding {
  name: string;
  slotOrPath: string;
  tick: number;
  savedAt: string;
  mapDimensions: { width: number; height: number } | null;
  bindingCount: number;
}

export interface WorldBoxOverlayRulesState {
  calendar: string;
  eraTags: string[];
  activeConditions: string[];
  notes: string[];
}

export interface WorldBoxScreenshotFrame {
  mimeType: string;
  dataBase64: string;
  width?: number;
  height?: number;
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

export interface WorldBoxBuildProgress {
  running: boolean;
  phase: 'idle' | 'generating' | 'painting' | 'powers' | 'spawning' | 'saving' | 'done' | 'error';
  completedOps: number;
  totalOps: number;
  allocatedSlot?: string;
  message?: string;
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
  kind: string;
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
