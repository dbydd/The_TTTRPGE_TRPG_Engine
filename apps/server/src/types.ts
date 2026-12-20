import type { WorldBoxView } from './worldbox/types';

export type UserRole = 'human_pl' | 'human_kp' | 'spectator';
export type GamePhase = 'ooc_discuss' | 'check_resolve' | 'stage_act' | 'free_banter';
export type PuppetControlMode = 'director' | 'manual' | 'auto';
export type LoreLayer = 'L1_public' | 'L2_discovered' | 'L3_puppet' | 'L4_kp_secret';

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
  constant?: boolean;
  enabled?: boolean;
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
  acpCommand?: string;
  acpArgs?: string[];
  acpModeId?: string;
  api?: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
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
  /** Semantic source tag, e.g. 'attribute:INT', 'skill:侦查', 'trait:夜视', 'condition:暴雨', 'kp_ruling' */
  source: string;
  /** Human-readable display label shown on the Dice Maiden card */
  label: string;
  kind: CheckModifierKind;
  value: number;
  /** Optional list of matching skill/attribute names or '*' for universal traits */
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
  acpCommand?: string;
  acpArgs?: string[];
  acpModeId?: string;
  api?: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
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
  /** Optional pinned directory override; defaults to project/device sharedAgentsDir */
  vaultDir?: string;
  /** Live-read & write-through AGENTS.md directly from the shared directory (default true) */
  syncAgentsMd?: boolean;
  /** Share a stable cross-campaign Hindsight bank `tttrpge-shared-agent-<sharedId>` (default true) */
  syncMemoryBank?: boolean;
  /** Persist & resume the agent's Pi `.pi-sessions/` JSONL tree directly inside the shared directory across campaigns (default true) */
  syncSession?: boolean;
  /** Share agent's signature stickers under `<sharedDir>/stickers/` across campaigns (default true) */
  syncStickers?: boolean;
  /** Mirror/sync shared workspace memory files under workspace/ (default true) */
  syncWorkspace?: boolean;
  /** Sync display profile metadata (bio/titleBadge/archetype/avatar) from shared card on load */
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
  /** Runtime-computed token/cache/context/cost telemetry (not persisted to profile.json) */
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
  source: 'project' | 'builtin';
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
  targetWidgetId: string; // specific widgetId or '*' for active/all mounted widgets
  eventType: string;
  sourcePane: 'table' | 'stage' | 'agent' | 'host';
  sourceLabel?: string;
  payload: Record<string, unknown>;
  timestamp: string;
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
  baseUrl: string; // e.g. 'http://127.0.0.1:8888'
  apiKey?: string;
  enableForPuppets?: boolean; // default true
  decisionRouting?: boolean; // default true (routes banks via System One decider-fast)
  autoRetain?: boolean; // default true
  recallBudget?: 'low' | 'mid' | 'high'; // default 'mid'
  maxRecallTokens?: number; // default 800
}

export interface SystemOneConfig {
  mode: 'typesafe_system_one' | 'openai_decisions' | 'off';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  threshold?: number; // 0..1 calibrated Noul wake threshold, default 0.55
  maxCascadeDepth?: number; // max follow-up agent hops per user turn, default 2
}

export interface ModelRoutingConfig {
  providers?: ModelProviderConfig[];
  puppetLiveEnabled: boolean;
  puppetRunMode?: 'llm_api' | 'acp';
  puppetAcpCommand?: string;
  puppetAcpArgs?: string[];
  puppetAcpModel?: string;
  puppetAcpModeId?: string;
  puppetApi?: ModelApiProtocol;
  puppetBaseUrl: string;
  puppetApiKey: string;
  puppetModel: string;
  agentMode: 'demo' | 'magpie_live' | 'pi_cli_live' | 'acp_live';
  acpCommand?: string;
  acpArgs?: string[];
  acpModel?: string;
  acpModeId?: string;
  agentApi?: ModelApiProtocol;
  agentBaseUrl: string;
  agentApiKey: string;
  agentModel: string;
  fallbackApi?: ModelApiProtocol;
  fallbackBaseUrl?: string;
  fallbackApiKey?: string;
  fallbackModel?: string;
  systemOne?: SystemOneConfig;
  hindsight?: HindsightRagConfig;
  codemodeEnabled?: boolean; // default true for Agent Zone
  codemodeMode?: 'on' | 'only'; // default 'on'
  bashEnabled?: boolean; // default false for Agent Zone (opt-in global toggle; overridable per-agent)
  llmwikiDir?: string; // optional external local LLMWiki vault directory; defaults to <project-dir>/llmwiki
  sharedAgentsDir?: string; // optional device-level shared Agent cards & memories directory; defaults to ~/.tttrpge/shared-agents
  mcpServers?: Record<string, McpServerConfigItem>; // Global project MCP servers
  piExtensions?: string[]; // Global Pi extension paths / directories / npm packages
  piSkills?: string[]; // Global Pi skill directories / SKILL.md paths
  inheritHostPiPlugins?: boolean; // Optional: also discover ~/.pi/agent extensions & skills
}

export type CampaignModelConfig = ModelRoutingConfig;

export interface SceneBackdropConfig {
  imageUrl: string;
  assetId?: string;
  label?: string;
  /** Background image visibility / brightness (0.15 ~ 1.0, default 0.78). */
  imageOpacity?: number;
  /** Soft backdrop blur on the background photo in px (0 ~ 24, default 2). */
  blurPx?: number;
  /** Optional foreground glass opacity (0.12 ~ 0.95) suggested by an agent or preset. */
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
  presentPuppetIds?: string[];
  worldBox?: WorldBoxView;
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

export interface UiAppearancePreferences {
  motion: 'system' | 'full' | 'reduced';
  glass: 'clear' | 'regular' | 'frosted' | 'solid';
  foregroundOpacity: number;
  ambient: 'aurora' | 'ember' | 'abyss' | 'off';
  specular: boolean;
  swipeNavigation: boolean;
  haptics: boolean;
  purePlLock?: boolean;
}

export type DiscoveredModelCategory =
  | 'chat'
  | 'reasoning'
  | 'vision'
  | 'fast'
  | 'embedding'
  | 'audio';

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
  categories: DiscoveredModelCategory[];
}

export interface ModelCatalogResponse {
  fetchedAt: string;
  providers: DiscoveredProvider[];
  models: DiscoveredModel[];
}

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

export interface AgentPiMcpServerDiagnostic {
  name: string;
  enabled: boolean;
  exposure: string;
  transport: 'stdio' | 'http';
  target: string;
  source: string;
  override?: string;
}

export interface AgentPiToolGroups {
  builtin: string[];
  trpg: string[];
  kp: string[];
  hindsight: string[];
  mcp: string[];
  codemode: string[];
  extension: string[];
}

export interface AgentPiCapabilities {
  codemodeEnabled: boolean;
  codemodeMode: 'on' | 'only';
  bashEnabled: boolean;
  assetsUploadsDir?: string;
  llmwikiDir?: string;
  mcpServers: AgentPiMcpServerDiagnostic[];
  mcpErrors: string[];
  configuredExtensionPaths: string[];
  configuredSkillPaths: string[];
  activeTools: string[];
  toolsGrouped: AgentPiToolGroups;
  loadedExtensions: string[];
  loadedSkills: string[];
  extensionErrors: string[];
  hindsightRag:
    | {
        enabled: true;
        baseUrl: string;
        privateBankId: string;
        publicBankId: string;
        publicAccess: 'read-write' | 'read';
      }
    | { enabled: false };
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

export interface AgentExportBundle {
  schema: 'tttrpge-agent-bundle/v1';
  exportedAt: string;
  sourceCampaignId: string;
  sourceCampaignTitle: string;
  sharedId: string;
  agent: {
    id: string;
    name: string;
    kind: 'kp' | 'ai_pl' | 'human_pl';
    avatarUrl: string;
    bio: string;
    titleBadge: string;
    accentColor: string;
    diceColor: string;
    archetype: string;
    allowSelfEdit: boolean;
    plugins: string[];
    codemodeEnabled?: boolean;
    bashEnabled?: boolean;
    model?: string;
  };
  agentsMd: string;
  workspaceFiles: Array<{ path: string; content: string }>;
  selfEditLogs: SelfEditLogItem[];
  boundPuppet?: {
    card: Omit<PuppetCard, 'llmConfig'> & { llmConfig?: Partial<PuppetLLMConfig> };
    puppetMd: string;
  };
  memory: {
    hindsightBankId: string;
    hindsightMemories: Array<Record<string, unknown>>;
    sessionHighlights: Array<{
      timestamp: string;
      role: string;
      text: string;
    }>;
  };
}

export interface AgentPiInspection {

  projectId: string;
  agentId: string;
  agentName: string;
  agentKind: PiAgentProfile['kind'];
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
    activityState: NonNullable<PiAgentProfile['activityState']>;
    status: string;
    totalEntries: number;
    estimatedContextTokens: number;
    usageSummary: {
      input: number;
      output: number;
      cacheRead: number;
    };
    compactionCount: number;
    lastUpdatedAt: string | null;
  };
  live: {
    thinkingText: string;
    draftText: string;
    activeToolName: string | null;
    events: AgentLiveTraceEvent[];
  };
  timeline: AgentTraceItem[];
  systemPrompt: string;
  contextFiles: AgentContextFileItem[];
  capabilities: AgentPiCapabilities;
}
