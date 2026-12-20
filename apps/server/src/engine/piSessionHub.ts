import fs from 'node:fs';
import path from 'node:path';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  defineTool,
  type LoadedMcpConfig,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  resolveAgentAcpConfig,
  shouldUseAcpForAgent,
  type AcpSessionHub,
  type TrpgMcpToolDefinition,
} from '../acp';
import type { ProjectStore } from '../db/projectManager';
import type {
  AuthoritativeRollOutcome,
  AuthoritativeRollParams,
  CreatePendingChecksParams,
  PendingCheckSpec,
} from '../services/diceMaidenService';
import { applySceneBackdropUpdate } from '../services/sceneBackdrop';
import type { WorldBoxService } from '../services/worldBoxService';
import type { WorldBoxVisibility } from '../worldbox/types';
import type {
  AgentLiveTraceEvent,
  AgentPiMcpServerDiagnostic,
  CampaignSnapshot,
  ChatChannel,
  DirectorFrameSnapshot,
  LiveTextStreamEvent,
  PiAgentProfile,
  PuppetCard,
  StageEntry,
  TableImageAttachment,
  TableMessage,
  ToolTraceStep,
  WidgetHostDispatchEvent,
} from '../types';
import {
  buildAgentHistoryTurns,
  readAgentSessionHistory,
  searchAgentSessionHistory,
} from './agentHistoryRecall';
import {
  formatCompactTokens,
  type LiveAgentTelemetryOverride,
} from './agentTelemetry';
import {
  loadAgentStablePrefixFiles,
  renderCompiledPrefixPreview,
  type StablePrefixBundle,
} from './contextFiles';
import { DirectorStack } from './directorStack';
import {
  evaluateBashCommand,
  evaluateFsAccess,
  filterFsToolResultText,
  isFsToolName,
  resolveProjectRelativePosix,
} from './fsPolicy';
import { buildAgentHindsightExtension, getAgentPrivateBankId, getPublicBankId, resolveEffectiveHindsightConfig } from './hindsightRag';
import { applyProviderRequestKnobs } from './llmParams';
import { resolveLlmWikiDir } from './llmWiki';
import {
  copyPiSessionsBestEffort,
  findNewestPiSessionJsonl,
  resolveAgentPiSessionDir,
} from './sharedAgentVault';
import { resolveUpstreamModelLimits } from './upstreamModelLimits';
import {
  createForceToolDirector,
  createKpAdjudicationDirector,
  createWidgetQualityDirector,
  type SessionDirectorContext,
  type SessionYieldTurn,
} from './sessionDirectors';
import {
  isAgentBashEnabled,
  isAgentCodemodeEnabled,
  resolveAgentMcpConfig,
  resolveAgentPiPluginPaths,
} from './piPluginsAndMcp';
import {
  normalizeProviderBaseUrl,
  resolveModelProtocol,
  stripBaseUrlVersion,
} from './providerProtocol';

export interface StickerCatalogItem {
  id: string;
  name: string;
  url: string;
  caption?: string;
  source: 'project' | 'shared' | 'builtin';
}

export interface StickerImageAttachment {
  name: string;
  url: string;
  caption?: string;
  base64?: string;
  mimeType?: string;
}

export interface PiHubHostCallbacks {
  getStore: (projectId?: string) => ProjectStore;
  loadCampaign: (projectId: string) => CampaignSnapshot;
  saveCampaign: (projectId: string, camp: CampaignSnapshot) => void;
  broadcastCampaign: (camp: CampaignSnapshot, notice?: { text: string; targetTab: string }) => void;
  broadcastActivity: (
    camp: CampaignSnapshot,
    agentId: string,
    activityState: NonNullable<PiAgentProfile['activityState']>,
    statusText?: string,
    steps?: { label: string; done: boolean }[],
    channelId?: string
  ) => void;
  listStickers: (store: ProjectStore) => StickerCatalogItem[];
  resolveStickerImage: (
    store: ProjectStore,
    sticker?: { url: string; name: string }
  ) => StickerImageAttachment | undefined;
  createPendingCheckCards?: (
    params: CreatePendingChecksParams
  ) => Promise<{ messages: TableMessage[]; batchId: string }>;
  issueAuthoritativeRoll: (params: AuthoritativeRollParams) => Promise<AuthoritativeRollOutcome>;
  triggerStageReactions: (params: {
    camp: CampaignSnapshot;
    narrationSummary: string;
    primaryActorName?: string;
    maxPuppets?: number;
    channelId?: string;
  }) => Promise<string[]>;
  performPuppet: (params: {
    projectId: string;
    puppet: PuppetCard;
    direction: string;
    camp: CampaignSnapshot;
  }) => Promise<{
    swipes: string[];
    modelUsed: string;
    triggeredLoreIds: string[];
    outfitName?: string;
  }>;
  onStageEntryPublished?: (
    projectId: string,
    entry: StageEntry,
    excludePuppetId?: string
  ) => Promise<void>;
  onBeforeCheckpointRestore?: (projectId: string, preserveAgentId?: string) => void;
  onAfterCheckpointRestore?: (projectId: string, restored: CampaignSnapshot) => void;
  onAgentTraceEvent?: (
    projectId: string,
    agentId: string,
    event: AgentLiveTraceEvent
  ) => void;
  onAgentFileMutated?: (projectId: string, agentId: string, relPosix: string) => void;
  onPendingCheckCreated?: (
    projectId: string,
    params: { messageId: string; channelId: string; actorName: string; skill: string }
  ) => void;
  broadcastWidgetEvent?: (event: WidgetHostDispatchEvent) => void;
  broadcastTextStream?: (camp: CampaignSnapshot, event: LiveTextStreamEvent) => void;
  worldBox?: WorldBoxService;
  acpHub?: AcpSessionHub;
  getMcpUrlBase?: () => string;
}

export interface AgentCapabilityDiagnostic {
  agentId: string;
  agentName: string;
  sessionActive: boolean;
  codemodeEnabled: boolean;
  codemodeMode: 'on' | 'only';
  bashEnabled: boolean;
  assetsUploadsDir: string;
  llmwikiDir: string;
  mcpServers: AgentPiMcpServerDiagnostic[];
  mcpErrors: string[];
  configuredExtensionPaths: string[];
  configuredSkillPaths: string[];
  activeTools: string[];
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

export interface AgentRuntimeSnapshot {
  sessionActive: boolean;
  sessionId: string | null;
  sessionFile: string | null;
  cwd: string;
  model: string;
  thinkingLevel: string;
  isStreaming: boolean;
  liveEvents: AgentLiveTraceEvent[];
  liveThinkingText: string;
  liveDraftText: string;
  activeToolName: string | null;
  compiledSystemPrompt: string;
  capabilities: AgentCapabilityDiagnostic;
  activeDirectors: DirectorFrameSnapshot[];
}

interface ManagedSession {
  key: string;
  projectId: string;
  agentId: string;
  configFingerprint: string;
  cwd: string;
  session: AgentSession;
  resourceLoader: DefaultResourceLoader;
  codemodeEnabled: boolean;
  codemodeMode: 'on' | 'only';
  bashEnabled: boolean;
  mcpConfig: LoadedMcpConfig;
  modelRuntime: ModelRuntime;
  modelRegistry: ModelRegistry;
  primaryModelKey: { provider: string; id: string };
  fallbackModelKey?: { provider: string; id: string };
  activeChannelId: string;
  currentRunTraces: ToolTraceStep[];
  currentRunPostedMessageIds: string[];
  currentRunCalledTools: string[];
  currentRunMutatedPaths: string[];
  currentRunPromptText: string;
  currentRunCheckBatchId?: string;
  currentRunSteps: { label: string; done: boolean }[];
  directorStack: DirectorStack<
    SessionDirectorContext,
    SessionYieldTurn,
    Record<string, unknown>
  >;
  liveEvents: AgentLiveTraceEvent[];
  liveThinkingText: string;
  liveDraftText: string;
  activeToolName: string | null;
  lastStreamBroadcastAt: number;
  cachedCampForStream?: CampaignSnapshot;
  activeTextStream?: {
    streamType: 'stage' | 'table';
    streamId: string;
    channelId?: string;
    speakerId: string;
    speakerName: string;
    speakerKind: 'narrator' | 'kp' | 'ai_pl';
    speakerAvatarUrl?: string;
    presentPuppetIds?: string[];
    lastText: string;
    lastSentAt: number;
    toolCallIndex?: number;
    toolName?: string;
  };
  isCompacting: boolean;
  compactionBeforeTokens?: number;
  lastCompactionAt?: string;
  lastCompactionBeforeTokens?: number;
  lastCompactionAfterTokens?: number;
  pendingRewindCheckpointId?: string;
  unsubscribe: () => void;
}

const PRONOUN_NAMES = new Set(['你', '我', '您', 'you', 'me', 'user']);

/** 调用了这些工具即视为本轮已对点名做出可见回应（桌边、舞台、骰子、画布或频道变化）。 */
const VISIBLE_OUTPUT_TOOLS = new Set([
  'post_table_message',
  'kp_narrate',
  'direct_puppet',
  'kp_dice',
  'resolve_pending_check',
  'dispatch_widget_event',
  'set_scene_backdrop',
  'create_channel',
  'kp_checkpoint',
]);

export function formatAgentLabelForAi(
  agent: Pick<PiAgentProfile, 'id' | 'name' | 'kind' | 'boundPuppetName'>,
  viewerAgentId?: string
): string {
  const isSelf = Boolean(viewerAgentId && agent.id === viewerAgentId);
  const cleanName = (agent.name || '').trim();
  const isPronounName = PRONOUN_NAMES.has(cleanName.toLowerCase());
  const puppetPart =
    agent.kind === 'kp'
      ? 'AI 主持人 / GM'
      : agent.boundPuppetName
        ? `操控戏内人偶「${agent.boundPuppetName}」`
        : '桌边玩家';

  if (isSelf) {
    return `你本人·${agent.kind === 'kp' ? 'AI 主持人' : 'AI 玩家'}「${cleanName}」（${puppetPart}）`;
  }
  if (agent.kind === 'human_pl') {
    if (isPronounName || !cleanName) {
      return `真人人类玩家（${puppetPart}）`;
    }
    return `真人人类玩家「${cleanName}」（${puppetPart}）`;
  }
  if (agent.kind === 'kp') {
    return `AI 主持人 KP「${cleanName}」（GM）`;
  }
  return `AI 玩家「${cleanName}」（${puppetPart}）`;
}

export function formatMessageAuthorForAi(
  camp: CampaignSnapshot,
  msg: Pick<TableMessage, 'authorId' | 'authorName' | 'authorKind' | 'roleHint'>,
  viewerAgentId?: string
): string {
  const matched = camp.agents.find((a) => a.id === msg.authorId);
  if (matched) {
    return formatAgentLabelForAi(matched, viewerAgentId);
  }
  if (msg.authorKind === 'system') {
    return `${msg.authorName}（系统）`;
  }
  const cleanName = (msg.authorName || '').trim();
  if (msg.authorKind === 'human_pl' && PRONOUN_NAMES.has(cleanName.toLowerCase())) {
    return `人类玩家${msg.roleHint ? `（${msg.roleHint}）` : ''}`;
  }
  return `${cleanName || msg.authorId}${msg.roleHint ? `（${msg.roleHint}）` : ''}`;
}

export function formatStageSpeakerForAi(
  camp: CampaignSnapshot,
  entry: Pick<StageEntry, 'speakerId' | 'speakerName' | 'speakerKind' | 'outfitName'>,
  viewerAgent?: Pick<PiAgentProfile, 'id' | 'kind' | 'boundPuppetId'>
): string {
  const outfitPart = entry.outfitName ? ` · 造型：${entry.outfitName}` : '';
  if (entry.speakerKind === 'narrator') {
    return `${entry.speakerName}（剧情旁白）`;
  }
  const puppet = camp.puppets.find((p) => p.id === entry.speakerId || p.name === entry.speakerName);
  if (entry.speakerKind === 'npc' || puppet?.roleType === 'npc') {
    return `${entry.speakerName}（KP 操控的 NPC${outfitPart}）`;
  }
  if (viewerAgent && puppet && viewerAgent.boundPuppetId === puppet.id) {
    return `${entry.speakerName}（你操控的角色${outfitPart}）`;
  }
  const owner = puppet
    ? camp.agents.find((a) => a.id === puppet.ownerPlayerId || a.boundPuppetId === puppet.id)
    : undefined;
  if (owner) {
    const ownerShort =
      owner.kind === 'human_pl' && PRONOUN_NAMES.has(owner.name.trim().toLowerCase())
        ? '人类玩家'
        : `玩家「${owner.name}」`;
    return `${entry.speakerName}（${ownerShort}操控的角色${outfitPart}）`;
  }
  return `${entry.speakerName}${outfitPart ? `（${outfitPart.slice(3)}）` : ''}`;
}

function nowTime(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function resolveAgentEndpoints(agent: PiAgentProfile, camp: CampaignSnapshot) {
  const cfg = agent.llmConfig;
  const primaryBaseUrlRaw = cfg.baseUrl || camp.modelConfig.agentBaseUrl || '';
  const usesGlobalAgentUrl =
    !cfg.baseUrl ||
    stripBaseUrlVersion(cfg.baseUrl).toLowerCase() ===
      stripBaseUrlVersion(camp.modelConfig.agentBaseUrl || '').toLowerCase();
  const primaryApi = resolveModelProtocol(
    cfg.api,
    primaryBaseUrlRaw,
    camp.modelConfig.providers,
    usesGlobalAgentUrl ? camp.modelConfig.agentApi : undefined
  );
  const primaryBaseUrl = normalizeProviderBaseUrl(primaryBaseUrlRaw, primaryApi);

  const hasAgentFallback = Boolean(cfg.fallbackBaseUrl);
  const hasGlobalFallback = !hasAgentFallback && Boolean(camp.modelConfig.fallbackBaseUrl);
  const fallbackBaseUrlRaw =
    cfg.fallbackBaseUrl || camp.modelConfig.fallbackBaseUrl || camp.modelConfig.puppetBaseUrl || '';
  const fallbackExplicitApi = hasAgentFallback
    ? cfg.fallbackApi
    : hasGlobalFallback
      ? cfg.fallbackApi || camp.modelConfig.fallbackApi
      : cfg.fallbackApi;
  const fallbackDefaultApi =
    !hasAgentFallback && !hasGlobalFallback ? camp.modelConfig.puppetApi : undefined;
  const fallbackApi = resolveModelProtocol(
    fallbackExplicitApi,
    fallbackBaseUrlRaw,
    camp.modelConfig.providers,
    fallbackDefaultApi
  );
  const fallbackBaseUrl = normalizeProviderBaseUrl(fallbackBaseUrlRaw, fallbackApi);

  return {
    primaryApi,
    primaryBaseUrl,
    fallbackApi,
    fallbackBaseUrl,
  };
}

function mapThinkingLevel(
  effort?: PiAgentProfile['llmConfig']['reasoningEffort']
): ThinkingLevel {
  if (!effort || effort === 'default') return 'medium';
  if (effort === 'none') return 'off';
  if (effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high') {
    return effort;
  }
  return 'medium';
}

function computeConfigFingerprint(
  agent: PiAgentProfile,
  camp: CampaignSnapshot,
  stablePrefixFingerprint = ''
): string {
  const cfg = agent.llmConfig;
  const endpoints = resolveAgentEndpoints(agent, camp);
  return JSON.stringify({
    stablePrefixFingerprint,
    mode: cfg.mode,
    api: endpoints.primaryApi,
    baseUrl: endpoints.primaryBaseUrl,
    apiKey: cfg.apiKey || camp.modelConfig.agentApiKey,
    model: cfg.model || camp.modelConfig.agentModel,
    fallbackApi: endpoints.fallbackApi,
    fallbackBaseUrl: endpoints.fallbackBaseUrl,
    fallbackModel: cfg.fallbackModel || camp.modelConfig.fallbackModel || camp.modelConfig.puppetModel,
    maxTokens: cfg.maxTokens,
    contextMaxChars: cfg.contextMaxChars,
    temperature: cfg.temperature,
    topP: cfg.topP,
    presencePenalty: cfg.presencePenalty,
    frequencyPenalty: cfg.frequencyPenalty,
    reasoningEffort: cfg.reasoningEffort,
    verbosity: cfg.verbosity,
    enableThinking: cfg.enableThinking,
    extraBodyJson: cfg.extraBodyJson,
    allowSelfEdit: agent.allowSelfEdit,
    kind: agent.kind,
    codemodeEnabled: isAgentCodemodeEnabled(agent, camp),
    codemodeMode: camp.modelConfig.codemodeMode || 'on',
    bashEnabled: isAgentBashEnabled(agent, camp),
    llmwikiDir: camp.modelConfig.llmwikiDir || '',
    sharedAgentsDir: camp.modelConfig.sharedAgentsDir || '',
    sharedRef: agent.sharedRef || null,
    globalMcp: camp.modelConfig.mcpServers || null,
    agentMcp: agent.mcpServers || null,
    piExtensions: camp.modelConfig.piExtensions || [],
    piSkills: camp.modelConfig.piSkills || [],
    inheritHostPiPlugins: Boolean(camp.modelConfig.inheritHostPiPlugins),
    agentPlugins: agent.plugins || [],
    hindsight: camp.modelConfig.hindsight || null,
    selfBio: agent.bio || '',
    castRoster: camp.agents.map((a) => `${a.id}:${a.name}:${a.boundPuppetId}:${a.boundPuppetName}`),
  });
}

/**
 * Pi-Native Multi-Agent Session Hub.
 *
 * Each AI player & KP runs its own persistent `@earendil-works/pi-coding-agent` `AgentSession`:
 * - Built-in Pi loop, streaming, auto-compaction, auto-retry, thinking levels, and `.jsonl` session trees
 * - Built-in Pi file exploration & editing (`read`, `edit`, `write`, `ls`, `find`, `grep`) rooted at `<project-dir>`
 *   and strictly governed by Host-enforced per-role ACL & output projection (`fsPolicy.ts`):
 *     - KP: campaign files (`puppets/`, `lore/`, `quests/`, `handouts/`, `map/`, `widgets/`, `.context/`, own workspace)
 *     - AI PL: public/unlocked lore & quests, `handouts/rules.json`, `map/zones.json`, own `PUPPET.md`, own workspace & `AGENTS.md`
 *     - Universal hard deny: `project.json`, `players/<id>/profile.json`, `runtime.sqlite*`, `.checkpoints/`, `.pi/`, `.pi-sessions/`
 * - Posting a chat message (`post_table_message`) is a first-class tool inside the Pi loop
 * - Messages from Table / Stage enter each agent's context via Pi's native `session.sendCustomMessage(...)`
 * - Agents freely choose when to speak, use tools, or stay silent and halt naturally
 */
export class PiSessionHub {
  private sessions = new Map<string, ManagedSession>();
  private creating = new Map<string, Promise<ManagedSession>>();
  private activeAcpRuns = new Map<string, Set<AbortController>>();
  private host: PiHubHostCallbacks;

  constructor(host: PiHubHostCallbacks) {
    this.host = host;
  }

  private key(projectId: string, agentId: string): string {
    return `${projectId}:${agentId}`;
  }

  disposeProject(projectId: string, exceptAgentId?: string): void {
    for (const [k, managed] of this.sessions.entries()) {
      if (managed.projectId === projectId && managed.agentId !== exceptAgentId) {
        try {
          void managed.session.extensionRunner?.emit({ type: 'session_shutdown', reason: 'reload' }).catch(() => {});
          managed.unsubscribe();
          managed.session.dispose();
        } catch {
          // ignore
        }
        this.sessions.delete(k);
      }
    }
    if (this.host.acpHub) {
      if (!exceptAgentId) {
        void this.host.acpHub.disposeProject(projectId);
      } else {
        for (const s of this.host.acpHub.listActiveSessions()) {
          if (
            s.projectId === projectId &&
            s.participantKind !== 'puppet' &&
            s.participantId !== exceptAgentId
          ) {
            void this.host.acpHub.disposeParticipant(projectId, s.participantKind, s.participantId);
          }
        }
      }
    }
  }

  disposeAgent(projectId: string, agentId: string): void {
    const k = this.key(projectId, agentId);
    const existing = this.sessions.get(k);
    if (existing) {
      try {
        void existing.session.extensionRunner?.emit({ type: 'session_shutdown', reason: 'reload' }).catch(() => {});
        existing.unsubscribe();
        existing.session.dispose();
      } catch {
        // ignore
      }
      this.sessions.delete(k);
    }
    if (this.host.acpHub) {
      void this.host.acpHub.disposeParticipant(projectId, 'kp', agentId);
      void this.host.acpHub.disposeParticipant(projectId, 'ai_pl', agentId);
    }
  }

  async abortChannelRuns(projectId: string, channelId: string): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const managed of this.sessions.values()) {
      if (managed.projectId === projectId && managed.activeChannelId === channelId) {
        tasks.push(managed.session.abort().catch(() => {}));
      }
    }
    const acpKey = `${projectId}:${channelId}`;
    const controllers = this.activeAcpRuns.get(acpKey);
    if (controllers) {
      for (const ctrl of controllers) {
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
      }
    }
    await Promise.all(tasks);
  }

  getAgentLiveTelemetryOverride(
    projectId: string,
    agentId: string
  ): LiveAgentTelemetryOverride | null {
    const managed = this.sessions.get(this.key(projectId, agentId));
    if (!managed) return null;
    let contextTokens: number | null = null;
    let contextWindow: number | null = null;
    try {
      const ctxUsage = managed.session.getContextUsage();
      if (ctxUsage) {
        if (typeof ctxUsage.tokens === 'number' && Number.isFinite(ctxUsage.tokens)) {
          contextTokens = Math.round(ctxUsage.tokens);
        }
        if (typeof ctxUsage.contextWindow === 'number' && Number.isFinite(ctxUsage.contextWindow)) {
          contextWindow = Math.round(ctxUsage.contextWindow);
        }
      }
    } catch {
      // fall back to disk transcript
    }
    if (contextWindow === null && managed.session.model?.contextWindow) {
      contextWindow = managed.session.model.contextWindow;
    }
    return {
      model: managed.session.model?.id,
      sessionFile: managed.session.sessionFile,
      contextTokens,
      contextWindow,
      isCompacting: managed.isCompacting,
      lastCompactionAt: managed.lastCompactionAt,
      lastCompactionBeforeTokens: managed.lastCompactionBeforeTokens,
      lastCompactionAfterTokens: managed.lastCompactionAfterTokens,
    };
  }

  private buildCapabilityDiagnostic(
    projectId: string,
    projectDir: string,
    camp: CampaignSnapshot,
    ag: PiAgentProfile
  ): AgentCapabilityDiagnostic {
    const agentDir = path.join(projectDir, 'players', ag.id, '.pi-agent');
    const managed = this.sessions.get(this.key(projectId, ag.id));
    const mcp =
      managed?.mcpConfig ||
      resolveAgentMcpConfig({ projectDir, agentDir, camp, agent: ag });
    const paths = resolveAgentPiPluginPaths({ projectDir, agentDir, camp, agent: ag });
    const extRes = managed?.resourceLoader.getExtensions();
    const skillsRes = managed?.resourceLoader.getSkills();
    const hindsightCfg = resolveEffectiveHindsightConfig(camp);
    const assetsUploadsDir = path.join(projectDir, 'assets', 'uploads');
    const wikiLoc = resolveLlmWikiDir(projectDir, camp);

    return {
      agentId: ag.id,
      agentName: ag.name,
      sessionActive: Boolean(managed),
      codemodeEnabled: managed?.codemodeEnabled ?? isAgentCodemodeEnabled(ag, camp),
      codemodeMode: managed?.codemodeMode ?? (camp.modelConfig.codemodeMode || 'on'),
      bashEnabled: managed?.bashEnabled ?? isAgentBashEnabled(ag, camp),
      assetsUploadsDir,
      llmwikiDir: wikiLoc.wikiDir,
      mcpServers: mcp.servers.map((s) => ({
        name: s.name,
        enabled: s.config.enabled !== false,
        exposure: s.config.exposure ?? 'codemode',
        transport: 'command' in s.config ? 'stdio' : 'http',
        target:
          'command' in s.config
            ? [s.config.command, ...(s.config.args || [])].join(' ')
            : s.config.url,
        source: s.source,
        override: s.override,
      })),
      mcpErrors: mcp.errors,
      configuredExtensionPaths: paths.extensionPaths,
      configuredSkillPaths: paths.skillPaths,
      activeTools: managed ? managed.session.getActiveToolNames() : [],
      loadedExtensions: extRes ? extRes.extensions.map((e) => e.path) : [],
      loadedSkills: skillsRes ? skillsRes.skills.map((s) => s.name) : [],
      extensionErrors: extRes ? extRes.errors.map((e) => `${e.path}: ${e.error}`) : [],
      hindsightRag: hindsightCfg
        ? {
            enabled: true,
            baseUrl: hindsightCfg.baseUrl,
            privateBankId: getAgentPrivateBankId(camp.id, ag.id, ag),
            publicBankId: getPublicBankId(camp.id),
            publicAccess: ag.kind === 'kp' ? 'read-write' : 'read',
          }
        : { enabled: false },
    };
  }

  inspectCapabilities(projectId: string): AgentCapabilityDiagnostic[] {
    const camp = this.host.loadCampaign(projectId);
    const store = this.host.getStore(projectId);
    const projectDir = store.getProjectDir();

    return camp.agents
      .filter((a) => a.kind !== 'human_pl')
      .map((ag) => this.buildCapabilityDiagnostic(projectId, projectDir, camp, ag));
  }

  getAgentRuntimeSnapshot(projectId: string, agentId: string): AgentRuntimeSnapshot | null {
    const camp = this.host.loadCampaign(projectId);
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return null;

    const store = this.host.getStore(projectId);
    const projectDir = store.getProjectDir();
    const managed = this.sessions.get(this.key(projectId, agentId));
    const cwd = managed?.cwd || projectDir;
    const capabilities = this.buildCapabilityDiagnostic(projectId, projectDir, camp, agent);
    const compiledSystemPrompt =
      (managed?.session.systemPrompt && managed.session.systemPrompt.trim()) ||
      this.buildAgentSystemPrompt(agent, camp, projectDir);

    return {
      sessionActive: Boolean(managed),
      sessionId: managed?.session.sessionId ?? null,
      sessionFile: managed?.session.sessionFile ?? null,
      cwd,
      model: managed?.session.model?.id || agent.llmConfig.model || camp.modelConfig.agentModel,
      thinkingLevel:
        managed?.session.thinkingLevel || mapThinkingLevel(agent.llmConfig.reasoningEffort),
      isStreaming: Boolean(managed?.session.isStreaming),
      liveEvents: managed ? [...managed.liveEvents] : [],
      liveThinkingText: managed?.liveThinkingText || '',
      liveDraftText: managed?.liveDraftText || '',
      activeToolName: managed?.activeToolName ?? null,
      compiledSystemPrompt,
      capabilities,
      activeDirectors: managed ? managed.directorStack.snapshots() : [],
    };
  }

  getActiveSessionDirectors(projectId: string): Record<string, DirectorFrameSnapshot[]> {
    const out: Record<string, DirectorFrameSnapshot[]> = {};
    for (const managed of this.sessions.values()) {
      if (managed.projectId !== projectId) continue;
      const snaps = managed.directorStack.snapshots();
      if (snaps.length > 0) out[managed.agentId] = snaps;
    }
    return out;
  }

  async getOrCreateSession(projectId: string, agentId: string): Promise<ManagedSession> {
    const k = this.key(projectId, agentId);
    const camp = this.host.loadCampaign(projectId);
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) throw new Error(`Agent ${agentId} not found in project ${projectId}`);

    const store = this.host.getStore(projectId);
    const prefix = loadAgentStablePrefixFiles(store.getProjectDir(), agent, camp);
    const fp = computeConfigFingerprint(agent, camp, prefix.fingerprint);
    const existing = this.sessions.get(k);
    if (existing && existing.configFingerprint === fp) {
      return existing;
    }
    if (existing) {
      this.disposeAgent(projectId, agentId);
    }

    const inflight = this.creating.get(k);
    if (inflight) return inflight;

    const createPromise = this.createManagedSession(projectId, agent, camp, fp, prefix);
    this.creating.set(k, createPromise);
    try {
      const managed = await createPromise;
      this.sessions.set(k, managed);
      return managed;
    } finally {
      this.creating.delete(k);
    }
  }

  private buildRuntimePathsAddendum(
    projectDir: string,
    camp: CampaignSnapshot,
    agent: PiAgentProfile
  ): string {
    const assetsAbs = path.join(projectDir, 'assets', 'uploads');
    const wikiLoc = resolveLlmWikiDir(projectDir, camp);
    const bashOn = isAgentBashEnabled(agent, camp);
    const codemodeOn = isAgentCodemodeEnabled(agent, camp);
    const store = this.host.getStore(camp.id);
    const customStickers = (this.host.listStickers(store) || []).filter(
      (s) => s.source !== 'builtin'
    );
    const sharedStickerNames = customStickers
      .filter((s) => s.source === 'shared')
      .map((s) => s.name);
    const projectStickerNames = customStickers
      .filter((s) => s.source === 'project')
      .map((s) => s.name);

    return [
      ``,
      `## 运行时工作路径与工具权限说明（宿主机动态注入）`,
      `- **共享素材库目录（所有 Agent 均可写入图片，自动收录到素材库）**：`,
      `  - 项目相对路径：\`assets/uploads/\``,
      `  - 宿主机绝对路径（可供外部 MCP 生图工具填写 \`output_path\`）：\`${assetsAbs}\``,
      `  - Web 引用 URL：\`/assets/uploads/<文件名>\`；发图到聊天室可用 \`post_table_message(imagePaths=["assets/uploads/<文件名>"])\`；如果 MCP 生图工具直接返回图像块（base64 image），宿主也会自动落盘并收录到素材库。`,
      `- **本地 LLMWiki 知识库入口**：`,
      `  - 相对入口：\`llmwiki/INDEX.md\`${wikiLoc.isExternal ? `（外部挂载绝对路径：\`${wikiLoc.wikiDir}\`）` : `（绝对路径：\`${wikiLoc.wikiDir}\`）`}`,
      ...(customStickers.length > 0
        ? [
            `- **可用自定义与共享表情包（\`post_table_message(stickerName=...)\` 直接引用）**：`,
            ...(projectStickerNames.length > 0
              ? [`  - 本团 \`stickers/\`：${projectStickerNames.map((n) => `\`${n}\``).join('、')}`]
              : []),
            ...(sharedStickerNames.length > 0
              ? [`  - 共享角色/跨团图库：${sharedStickerNames.map((n) => `\`${n}\``).join('、')}`]
              : []),
          ]
        : []),
      `- **沙箱与执行权限**：CodeMode 沙箱=${codemodeOn ? '已开启' : '已关闭'} · Bash 终端=${bashOn ? '已开启（受宿主机凭据与视角防火墙约束）' : '已关闭'}`,
      `- **个人完整会话历史回查（压缩后原文不丢失）**：即使触发上下文压缩，你自己的完整历史对话与工具记录也永久保留在个人会话档案中。需要核对被压缩前的原话、数值、线索或前团细节时，随时调用只读工具 \`search_my_history(query)\` 检索编号，再调用 \`read_my_history(aroundIndex/startIndex)\` 精读原文（严格仅限你本人历史，不可窥探他人会话）。`,
      ...(agent.sharedRef?.sharedId
        ? [`- **跨团共享人物卡引用**：已挂载共享身份 \`${agent.sharedRef.sharedId}\`（AGENTS.md、持久 Pi 会话、专属表情包与共享记忆将跨战役同步）`]
        : []),
      ...(() => {
        const wbCtx = this.host.worldBox?.getPromptContext(
          camp.id,
          agent.kind === 'kp' ? 'kp' : 'player',
          agent.id
        );
        return wbCtx ? ['', wbCtx] : [];
      })(),
    ].join('\n');
  }

  buildAgentSystemPrompt(
    agent: PiAgentProfile,
    camp: CampaignSnapshot,
    projectDir?: string
  ): string {
    const resolvedDir = projectDir || this.host.getStore(camp.id).getProjectDir();
    const prefix = loadAgentStablePrefixFiles(resolvedDir, agent, camp);
    return `${renderCompiledPrefixPreview(prefix)}\n${this.buildRuntimePathsAddendum(resolvedDir, camp, agent)}`;
  }

  private buildCustomTools(
    projectId: string,
    agent: PiAgentProfile,
    managedRef: { current?: ManagedSession }
  ): ToolDefinition[] {
    const isKp = agent.kind === 'kp';
    const host = this.host;

    const withCamp = <T>(fn: (camp: CampaignSnapshot, store: ProjectStore) => T): T => {
      const store = host.getStore(projectId);
      const camp = host.loadCampaign(projectId);
      const res = fn(camp, store);
      host.saveCampaign(projectId, camp);
      host.broadcastCampaign(camp);
      return res;
    };

    const recordTrace = (tool: string, summary: string) => {
      managedRef.current?.currentRunTraces.push({ tool, summary });
    };

    const tools: ToolDefinition[] = [
      defineTool({
        name: 'post_table_message',
        label: '发送桌边聊天消息',
        description:
          '向指定频道（主桌 main、私聊或群聊）公开发送一条聊天消息（可附带本地表情包或项目 assets/ 下的图片）。这是你让其他玩家和人类看到你发言的唯一途径。',
        promptSnippet: 'post_table_message: 向指定频道发送桌边聊天消息、表情包或图片',
        parameters: Type.Object({
          channelId: Type.String({ description: '目标频道 ID，例如 main 或私聊/群聊的 channelId' }),
          body: Type.String({ description: '要发送的口语化聊天内容（若只发表情包或图片可留空字符串）' }),
          stickerName: Type.Optional(
            Type.String({
              description:
                '可选：附带的表情包名称（内置：大成功! / 大失败... / 我直接莽了 / KP笑而不语 / 这规则有诈 / 理智归零；也可用 ls stickers 查看本团自定义表情包）',
            })
          ),
          imagePaths: Type.Optional(
            Type.Array(Type.String(), {
              description:
                '可选：附带项目 assets/ 下的本地图片路径数组（例如 ["assets/uploads/map-sketch.png"] 或 ["/assets/uploads/map-sketch.png"]，最多 4 张）',
            })
          ),
        }),
        execute: async (_id, params) => {
          const store = host.getStore(projectId);
          const camp = host.loadCampaign(projectId);
          const liveAgent = camp.agents.find((a) => a.id === agent.id) || agent;
          const ch =
            camp.channels.find(
              (c) => c.id === params.channelId && c.memberIds.includes(liveAgent.id)
            ) ||
            camp.channels.find((c) => c.kind === 'main' && c.memberIds.includes(liveAgent.id)) ||
            camp.channels[0];

          if (!ch || !ch.memberIds.includes(liveAgent.id)) {
            return {
              content: [{ type: 'text', text: `无权向频道 ${params.channelId} 发言（不在成员名单内）。` }],
              details: {} as Record<string, unknown>,
              isError: true,
            };
          }

          let stickerObj: { name: string; url: string } | undefined;
          if (params.stickerName?.trim()) {
            const catalog = host.listStickers(store);
            const q = params.stickerName.trim().toLowerCase();
            const found =
              catalog.find((s) => s.name.toLowerCase() === q) ||
              catalog.find(
                (s) => s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase())
              );
            if (found) stickerObj = { name: found.name, url: found.url };
          }

          const attachedImages: TableImageAttachment[] = [];
          if (Array.isArray(params.imagePaths)) {
            const assetsRoot = path.resolve(store.getProjectDir(), 'assets');
            for (const rawPath of params.imagePaths.slice(0, 4)) {
              const cleaned = String(rawPath || '').trim().replace(/^\/+/, '');
              if (!cleaned.startsWith('assets/')) continue;
              const relInAssets = cleaned.slice('assets/'.length);
              const absPath = path.resolve(assetsRoot, relInAssets);
              if (!absPath.startsWith(assetsRoot + path.sep) || !fs.existsSync(absPath)) continue;
              const ext = path.extname(absPath).toLowerCase();
              const mimeMap: Record<string, string> = {
                '.png': 'image/png',
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.webp': 'image/webp',
                '.gif': 'image/gif',
              };
              if (!mimeMap[ext]) continue;
              attachedImages.push({
                url: `/assets/${relInAssets.replace(/\\/g, '/')}`,
                name: path.basename(absPath),
                mimeType: mimeMap[ext],
              });
            }
          }

          const cleanBody = params.body
            .replace(new RegExp(`^(?:\\*{1,2})?${liveAgent.name}(?:\\s*[：:])\\s*(?:\\*{1,2})?\\s*`), '')
            .trim();
          if (!cleanBody && !stickerObj && attachedImages.length === 0) {
            return {
              content: [{ type: 'text', text: '消息内容、表情包与图片不能同时为空。' }],
              details: {} as Record<string, unknown>,
              isError: true,
            };
          }

          const msgId = `ooc-pi-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
          const traces = [...(managedRef.current?.currentRunTraces || [])];
          const newMsg: TableMessage = {
            id: msgId,
            channel: ch.id,
            authorId: liveAgent.id,
            authorName: liveAgent.name,
            authorAvatarUrl: liveAgent.avatarUrl,
            authorKind: liveAgent.kind === 'kp' ? 'kp' : 'ai_pl',
            roleHint:
              ch.kind === 'dm'
                ? '私聊回应'
                : liveAgent.kind === 'kp'
                  ? '主持人'
                  : `控 ${liveAgent.boundPuppetName}`,
            timestamp: nowTime(),
            isWhisper: ch.kind !== 'main',
            body: cleanBody,
            sticker: stickerObj,
            images: attachedImages.length > 0 ? attachedImages : undefined,
            toolTrace: traces.length > 0 ? traces : undefined,
            retryContext: {
              promptText: managedRef.current?.currentRunPromptText || '',
              responderId: liveAgent.id,
            },
          };

          camp.tableMessages.push(newMsg);
          host.saveCampaign(projectId, camp);
          host.broadcastCampaign(camp);
          managedRef.current?.currentRunPostedMessageIds.push(msgId);
          recordTrace(
            'post_table_message',
            `向频道「${ch.name}」发送消息${stickerObj ? `并附带表情包「${stickerObj.name}」` : ''}${attachedImages.length > 0 ? `并附带 ${attachedImages.length} 张图片` : ''}`
          );

          // Deliver this message as a CustomMessage into every OTHER AI member of the same channel (silent observation; outer orchestrator decides waking)
          await this.injectTableMessageToPeers(projectId, newMsg, { triggerTurn: false });

          return {
            content: [
              {
                type: 'text',
                text: `已发送到频道「${ch.name}」(${ch.id})，消息 ID=${msgId}${stickerObj ? `，附带表情包「${stickerObj.name}」` : ''}${attachedImages.length > 0 ? `，附带 ${attachedImages.length} 张图片` : ''}。`,
              },
            ],
            details: { messageId: msgId, channelId: ch.id } as Record<string, unknown>,
          };
        },
      }),

      ...(!isKp
        ? [
            defineTool({
              name: 'resolve_pending_check',
              label: '响应 KP 待检定卡（召唤权威骰娘）',
              description:
                '仅当 KP 已在当前频道向你的角色发出待检定卡（pending=true）时调用！触发「🎲 骰娘 · 权威判定」执行 CSPRNG 掷骰并发布全员统一的成功/失败鉴定通知。普通玩家严禁自行设定目标值或私自掷骰。',
              promptSnippet:
                'resolve_pending_check: 响应 KP 发给你的待检定卡，由权威骰娘统一裁定成败',
              parameters: Type.Object({
                channelId: Type.String({ description: '待检定卡所在频道 ID，如 main' }),
                messageId: Type.Optional(
                  Type.String({ description: '可选：KP 待检定卡的 messageId；留空则自动匹配最新一张属于你的待检定卡' })
                ),
              }),
              execute: async (_id, params) => {
                const camp = host.loadCampaign(projectId);
                const liveAgent = camp.agents.find((a) => a.id === agent.id) || agent;
                const ch =
                  camp.channels.find(
                    (c) => c.id === params.channelId && c.memberIds.includes(liveAgent.id)
                  ) || camp.channels[0];
                if (!ch || !ch.memberIds.includes(liveAgent.id)) {
                  return {
                    content: [{ type: 'text', text: `你无权访问频道 ${params.channelId}。` }],
                    details: {} as Record<string, unknown>,
                    isError: true,
                  };
                }

                const myPuppet = camp.puppets.find((p) => p.id === liveAgent.boundPuppetId);
                const myNames = [liveAgent.name, myPuppet?.name]
                  .filter((n): n is string => Boolean(n && n.trim()))
                  .map((n) => n.trim().toLowerCase());
                const myActorDisplay = myPuppet?.name || liveAgent.name;

                const isOwnedByMe = (actorName: string): boolean => {
                  const targetLower = actorName.trim().toLowerCase();
                  return myNames.some(
                    (n) => targetLower === n || targetLower.includes(n) || n.includes(targetLower)
                  );
                };

                const allPendingInChannel = camp.tableMessages.filter(
                  (m) => m.channel === ch.id && m.roll?.pending
                );

                let pendingMsg = params.messageId
                  ? allPendingInChannel.find((m) => m.id === params.messageId)
                  : [...allPendingInChannel]
                      .reverse()
                      .find((m) => m.roll && isOwnedByMe(m.roll.actorName));

                if (!pendingMsg && params.messageId) {
                  return {
                    content: [
                      {
                        type: 'text',
                        text: `未找到 ID 为 ${params.messageId} 的待检定卡（可能已结算或不存在）。请等待 KP 发起检定卡。`,
                      },
                    ],
                    details: {} as Record<string, unknown>,
                    isError: true,
                  };
                }

                if (!pendingMsg && allPendingInChannel.length > 0) {
                  const owners = allPendingInChannel
                    .map((m) => `「${m.roll!.actorName}」(${m.roll!.skill})`)
                    .join('、');
                  return {
                    content: [
                      {
                        type: 'text',
                        text: `当前频道的待检定卡属于 ${owners}，不属于你的角色「${myActorDisplay}」。请勿代他人掷骰，等待对方或 KP 结算。`,
                      },
                    ],
                    details: {} as Record<string, unknown>,
                    isError: true,
                  };
                }

                if (!pendingMsg?.roll) {
                  return {
                    content: [
                      {
                        type: 'text',
                        text: `当前频道没有针对「${myActorDisplay}」的 KP 待检定卡！普通玩家禁止自定难度私自掷骰或口糊成败；如果你觉得当前动作需要过检定，请先通过 post_table_message 向 @KP 申报行动意图，等待 KP 发起检定或裁决。`,
                      },
                    ],
                    details: {} as Record<string, unknown>,
                    isError: true,
                  };
                }

                if (!isOwnedByMe(pendingMsg.roll.actorName)) {
                  return {
                    content: [
                      {
                        type: 'text',
                        text: `待检定卡 ${pendingMsg.id} 属于「${pendingMsg.roll.actorName}」，不是你的角色「${myActorDisplay}」，无法代骰。`,
                      },
                    ],
                    details: {} as Record<string, unknown>,
                    isError: true,
                  };
                }

                const dm = await host.issueAuthoritativeRoll({
                  projectId,
                  channelId: ch.id,
                  actorName: pendingMsg.roll.actorName,
                  skill: pendingMsg.roll.skill,
                  expression: pendingMsg.roll.expression,
                  target: pendingMsg.roll.baseTarget ?? pendingMsg.roll.target,
                  ruleDirection: pendingMsg.roll.ruleDirection || 'auto',
                  ruleset: pendingMsg.roll.ruleset,
                  difficulty: pendingMsg.roll.difficulty,
                  modifiers: pendingMsg.roll.modifiers,
                  batchId: pendingMsg.roll.batchId,
                  secret: pendingMsg.roll.secret,
                  reason: pendingMsg.roll.reason,
                  requestedBy: liveAgent.name,
                  pendingMessageId: pendingMsg.id,
                  excludeInjectAgentId: liveAgent.id,
                });

                recordTrace(
                  'resolve_pending_check',
                  pendingMsg.roll.secret
                    ? `${pendingMsg.roll.actorName} 暗骰已密送 KP`
                    : `${pendingMsg.roll.actorName} · ${pendingMsg.roll.skill}：${dm.verdict.verdictBanner}`
                );

                const safeReturnText = pendingMsg.roll.secret
                  ? `🔒 暗骰已由权威骰娘执行完成，真实点数与成败结论已密送 KP。你当前不知晓暗骰结果，请等待 KP 公布现象与裁决。`
                  : `${dm.llmVerdictPrompt}\n请严格服从上述骰娘权威结论（严禁改判或擅自代 KP 叙述环境结果），等待 KP 裁决后续剧情。`;

                return {
                  content: [{ type: 'text', text: safeReturnText }],
                  details: pendingMsg.roll.secret
                    ? { secret: true, messageId: dm.noticeMessage.id }
                    : {
                        total: dm.verdict.evalResult.total,
                        rolls: dm.verdict.evalResult.rolls,
                        outcome: dm.verdict.outcome,
                        passed: dm.verdict.passed,
                        messageId: dm.noticeMessage.id,
                      },
                };
              },
            }),
          ]
        : []),

      defineTool({
        name: 'direct_puppet',
        label: '导演人偶登台演出',
        description:
          '向你绑定的人偶（KP 可指定任意 NPC）下达私有导演意图，驱动独立人偶模型在左侧人偶舞台区演出，并返回完整戏内台词；可选顺手切换该人偶的衣橱造型。',
        promptSnippet: 'direct_puppet: 给绑定人偶或 NPC 下导演指令（可选换装）并在舞台区演出',
        parameters: Type.Object({
          intent: Type.String({ description: '具体的行动、神态与台词意图' }),
          puppetName: Type.Optional(Type.String({ description: '可选（KP 可指定 NPC 名字）' })),
          switchOutfit: Type.Optional(
            Type.String({ description: '可选：演出前先为人偶解锁并切换的造型名称关键词' })
          ),
        }),
        execute: async (_id, params) => {
          const camp = host.loadCampaign(projectId);
          const liveAgent = camp.agents.find((a) => a.id === agent.id) || agent;
          const targetPuppet =
            (isKp && params.puppetName
              ? camp.puppets.find((p) => p.name.includes(params.puppetName!))
              : null) || camp.puppets.find((p) => p.id === liveAgent.boundPuppetId);

          if (!targetPuppet) {
            return {
              content: [{ type: 'text', text: '未找到可导演的目标人偶。' }],
              details: {} as Record<string, unknown>,
              isError: true,
            };
          }

          let outfitNote = '';
          if (params.switchOutfit?.trim()) {
            const q = params.switchOutfit.trim().toLowerCase();
            const outfit = targetPuppet.outfits.find(
              (o) =>
                o.name.toLowerCase() === q ||
                o.name.toLowerCase().includes(q) ||
                q.includes(o.name.toLowerCase())
            );
            if (outfit) {
              outfit.unlocked = true;
              targetPuppet.activeOutfitId = outfit.id;
              if (outfit.avatarUrl) targetPuppet.avatarUrl = outfit.avatarUrl;
              outfitNote = `（已换装为「${outfit.name}」）`;
            }
          }

          const perf = await host.performPuppet({
            projectId,
            puppet: targetPuppet,
            direction: params.intent,
            camp,
          });
          const stageId = `stage-pi-${Date.now()}`;
          const inheritedPresentIds =
            camp.presentPuppetIds && camp.presentPuppetIds.length > 0
              ? Array.from(new Set([...camp.presentPuppetIds, targetPuppet.id]))
              : undefined;
          const stageEntry: StageEntry = {
            id: stageId,
            speakerId: targetPuppet.id,
            speakerName: targetPuppet.name,
            speakerKind: targetPuppet.roleType === 'npc' ? 'npc' : 'pc',
            speakerAvatarUrl: targetPuppet.avatarUrl,
            outfitName: perf.outfitName,
            ownerNote: `由 ${liveAgent.name} 导演`,
            timestamp: nowTime(),
            location: camp.currentLocation,
            modelUsed: perf.modelUsed,
            triggeredLoreIds: perf.triggeredLoreIds,
            ephemeralDirection: params.intent,
            activeSwipe: 0,
            swipes: perf.swipes,
            ...(inheritedPresentIds ? { presentPuppetIds: inheritedPresentIds } : {}),
          };
          camp.stageEntries.push(stageEntry);
          host.saveCampaign(projectId, camp);
          host.broadcastCampaign(camp);
          recordTrace('direct_puppet', `导演「${targetPuppet.name}」在舞台完成演出${outfitNote}`);
          await this.injectStageEventToAll(projectId, stageEntry, liveAgent.id);
          await host.onStageEntryPublished?.(projectId, stageEntry, targetPuppet.id);

          return {
            content: [
              {
                type: 'text',
                text: `「${targetPuppet.name}」已在舞台演出${outfitNote}（stageId=${stageId}）：\n${perf.swipes[0]}`,
              },
            ],
            details: { stageId, puppetName: targetPuppet.name } as Record<string, unknown>,
          };
        },
      }),

      defineTool({
        name: 'create_channel',
        label: '拉私聊或自定义群聊',
        description: '创建或复用一对一私聊或自定义分队群聊，并可发送开场白。频道外成员完全隔离不可见。',
        promptSnippet: 'create_channel: 发起一对一私聊或分队群聊',
        parameters: Type.Object({
          kind: Type.Union([Type.Literal('dm'), Type.Literal('group')]),
          memberNames: Type.Array(Type.String(), { description: '要拉进频道的玩家名或角色名列表' }),
          name: Type.Optional(Type.String({ description: '可选群聊名称' })),
          openingMessage: Type.Optional(Type.String({ description: '在新频道里的第一句话' })),
        }),
        execute: async (_id, params) => {
          let resultText = '未能创建频道（需要至少 2 名有效成员）。';
          withCamp((camp) => {
            const liveAgent = camp.agents.find((a) => a.id === agent.id) || agent;
            const ids = new Set<string>([liveAgent.id]);
            for (const raw of params.memberNames) {
              const q = raw.toLowerCase();
              const found = camp.agents.find(
                (a) =>
                  a.name.toLowerCase() === q ||
                  (a.boundPuppetName && a.boundPuppetName.toLowerCase() === q) ||
                  a.name.toLowerCase().includes(q) ||
                  (a.boundPuppetName && a.boundPuppetName.toLowerCase().includes(q))
              );
              if (found) ids.add(found.id);
            }
            const memberIds = Array.from(ids);
            if (memberIds.length < 2) return;

            let targetCh: ChatChannel | undefined =
              params.kind === 'dm' && memberIds.length === 2
                ? camp.channels.find(
                    (c) =>
                      c.kind === 'dm' &&
                      c.memberIds.length === 2 &&
                      memberIds.every((id) => c.memberIds.includes(id))
                  )
                : undefined;

            if (!targetCh) {
              const others = memberIds
                .filter((id) => id !== liveAgent.id)
                .map((id) => camp.agents.find((a) => a.id === id)?.name || id);
              targetCh = {
                id: `${params.kind}-${Date.now().toString(36)}`,
                name:
                  params.name?.trim() ||
                  (params.kind === 'dm'
                    ? `私聊 · ${liveAgent.name}&${others[0] || '成员'}`
                    : `群聊 · ${others.join('+')}`),
                kind: params.kind,
                memberIds,
                createdBy: liveAgent.id,
                description: `由 ${liveAgent.name} 创建`,
                createdAt: new Date().toISOString(),
              };
              camp.channels.push(targetCh);
            }

            if (params.openingMessage?.trim()) {
              camp.tableMessages.push({
                id: `ooc-ch-${Date.now()}`,
                channel: targetCh.id,
                authorId: liveAgent.id,
                authorName: liveAgent.name,
                authorAvatarUrl: liveAgent.avatarUrl,
                authorKind: liveAgent.kind === 'kp' ? 'kp' : 'ai_pl',
                roleHint: params.kind === 'dm' ? '发起私聊' : '发起群聊',
                timestamp: nowTime(),
                isWhisper: true,
                body: params.openingMessage.trim(),
              });
            }
            resultText = `频道「${targetCh.name}」已就绪，channelId=${targetCh.id}。`;
          });
          recordTrace('create_channel', resultText);
          return { content: [{ type: 'text', text: resultText }], details: {} };
        },
      }),

      defineTool({
        name: 'dispatch_widget_event',
        label: '向右侧自定义画布推送实时事件',
        description:
          '向右侧已挂载的可编程自定义画布标签页实时推送结构化事件（经 WebSocket + postMessage 抵达 iframe 内的 window.addEventListener("message")），用于触发画布动画、更新自定义面板状态、解锁谜题或同步线索。',
        promptSnippet:
          'dispatch_widget_event: 向右侧自定义画布标签页推送实时双向事件（targetWidgetId 可传具体 widgetId 或 "*"）',
        parameters: Type.Object({
          targetWidgetId: Type.Optional(
            Type.String({
              description: '目标组件 ID（如 widgets/<id>.html 中的 id）；传 "*" 或留空表示推送给当前全部活跃画布标签页',
            })
          ),
          eventType: Type.String({
            description: '自定义事件类型名，例如 clue_unlocked / alarm_level / state_patch / table_note',
          }),
          payload: Type.Optional(
            Type.Record(Type.String(), Type.Unknown(), {
              description: '随事件推送的任意 JSON 数据载荷对象',
            })
          ),
        }),
        execute: async (_id, params) => {
          const targetWidgetId = params.targetWidgetId?.trim() || '*';
          const payloadObj =
            params.payload && typeof params.payload === 'object' ? params.payload : {};
          const event: WidgetHostDispatchEvent = {
            id: `wev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            targetWidgetId,
            eventType: params.eventType.trim() || 'agent_event',
            sourcePane: 'agent',
            sourceLabel: agent.name,
            payload: payloadObj,
            timestamp: nowTime(),
          };
          withCamp((camp) => {
            camp.bridgeLogs.unshift({
              id: `blog-disp-${Date.now().toString(36)}`,
              time: event.timestamp,
              direction: 'host_to_widget',
              summary: `${agent.name} → 画布(${targetWidgetId}) 推送 ${event.eventType}(${JSON.stringify(payloadObj).slice(0, 140)})`,
            });
            camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
          });
          host.broadcastWidgetEvent?.(event);
          recordTrace('dispatch_widget_event', `向画布(${targetWidgetId})推送 ${event.eventType}`);
          return {
            content: [
              {
                type: 'text',
                text: `已向右侧自定义画布(${targetWidgetId})推送实时事件「${event.eventType}」。`,
              },
            ],
            details: { eventId: event.id, targetWidgetId, eventType: event.eventType } as Record<
              string,
              unknown
            >,
          };
        },
      }),

      defineTool({
        name: 'set_scene_backdrop',
        label: '修改工作台背景图片与前景透明度',
        description:
          '【共享场景视觉】浏览或切换前端工作台的背景图片（支持从本团素材库 assets.json 按 assetId 挑选、传入 assets/uploads/ 下的本地图片，或清除背景图片），并可调整背景亮度、柔和模糊度以及前景毛玻璃面板透明度（foregroundOpacity）。',
        promptSnippet:
          'set_scene_backdrop: 浏览素材库并将图片设为工作台背景，或调整前景毛玻璃透明度(foregroundOpacity)/模糊度',
        parameters: Type.Object({
          listAssets: Type.Optional(
            Type.Boolean({
              description: '为 true 时仅返回当前素材库可用图片列表与当前背景状态，方便你挑选 assetId/imageUrl',
            })
          ),
          assetId: Type.Optional(
            Type.String({ description: '从素材库中选择指定素材的 id（优先于 imageUrl）' })
          ),
          imageUrl: Type.Optional(
            Type.String({
              description: '图片路径或 URL（如 assets/uploads/dock.png、/assets/uploads/dock.png 或 https://...）',
            })
          ),
          label: Type.Optional(
            Type.String({ description: '可选：显示在外观面板里的场景背景名称，如「雾夜旧码头」' })
          ),
          imageOpacity: Type.Optional(
            Type.Number({ description: '背景图片亮度/可见度，0.15~1.0（默认 0.78）' })
          ),
          blurPx: Type.Optional(
            Type.Number({ description: '背景图片柔焦模糊度，0~24 像素（默认 2，0 为完全清晰）' })
          ),
          foregroundOpacity: Type.Optional(
            Type.Number({
              description: '前景毛玻璃面板不透明度，0.12~0.95（越小越透明，越能透出背后背景图）',
            })
          ),
          clear: Type.Optional(
            Type.Boolean({ description: '为 true 时清除当前背景图片，恢复纯氛围底色' })
          ),
        }),
        execute: async (_id, params) => {
          const store = host.getStore(projectId);
          if (params.listAssets) {
            const camp = host.loadCampaign(projectId);
            const added = store.syncUploadedImagesToAssets(camp, { sourceLabel: agent.name });
            if (added.length > 0) {
              host.saveCampaign(projectId, camp);
              host.broadcastCampaign(camp);
            }
            const lines = camp.assets.map(
              (a) => `- id="${a.id}" | 分类=${a.category} | 名称=「${a.name}」 | url=${a.url}`
            );
            const cur = camp.sceneBackdrop
              ? `当前背景：${camp.sceneBackdrop.imageUrl || '(无图片)'}（名称=${camp.sceneBackdrop.label || '-'}，背景亮度=${camp.sceneBackdrop.imageOpacity ?? 0.78}，模糊=${camp.sceneBackdrop.blurPx ?? 2}px，前景透明度=${camp.sceneBackdrop.foregroundOpacity ?? '跟随用户'}）`
              : '当前未设置图片背景。';
            recordTrace('set_scene_backdrop', `查看素材库（${camp.assets.length} 项）`);
            return {
              content: [
                {
                  type: 'text',
                  text: `${cur}\n素材库共 ${camp.assets.length} 项：\n${lines.join('\n') || '(空，可先用生图工具保存图片到 assets/uploads/)'}`,
                },
              ],
              details: {
                assetCount: camp.assets.length,
                sceneBackdrop: camp.sceneBackdrop ?? null,
              } as Record<string, unknown>,
            };
          }

          const outcome = withCamp((camp, st) =>
            applySceneBackdropUpdate(camp, st, params, `agent:${agent.id}`)
          );
          if (!outcome.ok) {
            return {
              content: [{ type: 'text', text: `设置工作台背景失败：${outcome.error}` }],
              details: { ok: false, error: outcome.error } as Record<string, unknown>,
            };
          }

          const sb = outcome.sceneBackdrop;
          const summary = !sb || !sb.imageUrl
            ? `已清除工作台背景图${sb?.foregroundOpacity !== undefined ? `，前景透明度设为 ${Math.round(sb.foregroundOpacity * 100)}%` : ''}`
            : `已将背景设为「${sb.label || sb.imageUrl}」（亮度 ${Math.round((sb.imageOpacity ?? 0.78) * 100)}%，模糊 ${sb.blurPx ?? 2}px${sb.foregroundOpacity !== undefined ? `，前景不透明度 ${Math.round(sb.foregroundOpacity * 100)}%` : ''}）`;
          recordTrace('set_scene_backdrop', summary);
          return {
            content: [{ type: 'text', text: summary }],
            details: { ok: true, sceneBackdrop: sb } as Record<string, unknown>,
          };
        },
      }),

      defineTool({
        name: 'search_my_history',
        label: '检索我自己的完整会话历史',
        description:
          '只读检索你本人的完整 Pi 会话历史（包含上下文压缩前的所有原始消息、你发过的桌边发言、舞台直播与工具记录，以及共享持久会话中的前团历史）。绝不访问他人会话。返回带编号 #index 的命中摘录，随后可配合 read_my_history 精读上下文。',
        promptSnippet:
          'search_my_history: 检索自己完整会话历史（含压缩前原文与前团记忆），返回 #index 编号供 read_my_history 精读',
        parameters: Type.Object({
          query: Type.String({
            description: '搜索关键词或空格分隔的多关键词（如人名、地名、道具名、约定内容）',
          }),
          limit: Type.Optional(
            Type.Number({ description: '最多返回命中条数（默认 12，最大 30）' })
          ),
          scope: Type.Optional(
            Type.Union(
              [
                Type.Literal('all'),
                Type.Literal('before_compaction'),
                Type.Literal('messages'),
                Type.Literal('tools'),
              ],
              {
                description:
                  '检索范围：all（全部，默认）| before_compaction（仅检索最近一次压缩之前的历史）| messages（仅对话消息）| tools（仅工具调用与返回）',
              }
            )
          ),
        }),
        execute: async (_toolCallId, params) => {
          const entries = managedRef.current?.session.sessionManager.getBranch() ?? [];
          const res = searchAgentSessionHistory(entries, {
            query: params.query,
            limit: params.limit,
            scope: params.scope,
          });
          recordTrace(
            'search_my_history',
            `检索个人历史「${params.query.slice(0, 32)}」命中 ${res.matches.length}/${res.totalTurns} 条`
          );
          return {
            content: [{ type: 'text', text: res.formatted }],
            details: {
              totalTurns: res.totalTurns,
              preCompactionTurns: res.preCompactionTurns,
              latestCompactionIndex: res.latestCompactionIndex,
              matchCount: res.matches.length,
            } as Record<string, unknown>,
          };
        },
      }),

      defineTool({
        name: 'read_my_history',
        label: '精读我自己的完整历史窗口',
        description:
          '按 1-based 序号窗口精读你本人的完整 Pi 会话历史原文（含上下文压缩前的所有未压缩对话与前团记录）。常配合 search_my_history 返回的 #index 编号传入 aroundIndex 使用，也可不传参数读取最新窗口。',
        promptSnippet:
          'read_my_history: 按 aroundIndex 或 startIndex 精读自己完整历史原文（含压缩前内容）',
        parameters: Type.Object({
          aroundIndex: Type.Optional(
            Type.Number({
              description: '以 search_my_history 返回的 #index 编号为中心读取前后上下文窗口',
            })
          ),
          startIndex: Type.Optional(
            Type.Number({
              description: '从第几条历史开始向后顺序读取（1-based；若传了 aroundIndex 则以 aroundIndex 为准）',
            })
          ),
          limit: Type.Optional(
            Type.Number({ description: '读取条数（默认 12，最大 40）' })
          ),
          includeToolDetails: Type.Optional(
            Type.Boolean({ description: '是否附带工具入参/返回明细（默认 false）' })
          ),
          includeThinking: Type.Optional(
            Type.Boolean({ description: '是否附带当时自己的内心思路（默认 false）' })
          ),
        }),
        execute: async (_toolCallId, params) => {
          const entries = managedRef.current?.session.sessionManager.getBranch() ?? [];
          const res = readAgentSessionHistory(entries, {
            aroundIndex: params.aroundIndex,
            startIndex: params.startIndex,
            limit: params.limit,
            includeToolDetails: params.includeToolDetails,
            includeThinking: params.includeThinking,
          });
          recordTrace(
            'read_my_history',
            `回读个人历史 #${res.fromIndex}~#${res.toIndex}（共 ${res.totalTurns} 条）`
          );
          return {
            content: [{ type: 'text', text: res.formatted }],
            details: {
              totalTurns: res.totalTurns,
              preCompactionTurns: res.preCompactionTurns,
              latestCompactionIndex: res.latestCompactionIndex,
              fromIndex: res.fromIndex,
              toIndex: res.toIndex,
            } as Record<string, unknown>,
          };
        },
      }),
    ];

    // ---- KP-Exclusive Domain Tools (Slim Deep Primitives; File Mutations Use Native read/edit/write + Live Watcher!) ----
    if (isKp) {
      tools.push(
        defineTool({
          name: 'kp_narrate',
          label: 'KP 推进舞台旁白',
          description:
            '【KP专属】推进游戏内时间/进度时钟/地点，并将第三人称舞台旁白写入左侧人偶舞台区；默认经 System One 顺序调度在场相关人偶（含 PC 与 NPC）逐拍接戏并返回所有戏内演出。',
          promptSnippet: 'kp_narrate: 【KP】写舞台旁白、推时间时钟并按顺序唤醒在场人偶接戏',
          parameters: Type.Object({
            narration: Type.String({ description: '120~260字第三人称文学风格舞台旁白' }),
            advanceMinutes: Type.Optional(Type.Number({ description: '推进分钟数，如 10 或 15' })),
            advanceClock: Type.Optional(Type.Number({ description: '剧情时钟增量，如 1' })),
            location: Type.Optional(Type.String({ description: '可选：新地点名' })),
            wakePuppets: Type.Optional(
              Type.Boolean({ description: '是否由 System One 自动按顺序唤醒在场人偶在舞台接戏，默认 true' })
            ),
            maxPuppets: Type.Optional(
              Type.Number({ description: '可选：本幕最多顺序接戏的人偶数量（1~4，默认按在场人数自动决定，通常 3~4）' })
            ),
            primaryActorName: Type.Optional(
              Type.String({ description: '可选：最优先率先接戏的主焦点角色名' })
            ),
            presentPuppetIds: Type.Optional(
              Type.Array(Type.String(), {
                description:
                  '可选：分队分镜在场角色 ID 或名字列表。传非空数组则切换为仅这些角色在场（其他分队隔离不可见）；传空数组 [] 恢复全员同场',
              })
            ),
            presentPuppets: Type.Optional(
              Type.Array(Type.String(), {
                description: 'presentPuppetIds 的别名，支持直接传角色名或 ID',
              })
            ),
          }),
          execute: async (_id, params) => {
            const camp = host.loadCampaign(projectId);
            const mins = Math.max(0, Math.min(180, params.advanceMinutes ?? 0));
            if (mins > 0) {
              const [hh, mm] = camp.currentTime.split(':').map(Number);
              const nextTotal = (Number.isFinite(hh) ? hh : 16) * 60 + (Number.isFinite(mm) ? mm : 40) + mins;
              camp.currentTime = `${String(Math.floor(nextTotal / 60) % 24).padStart(2, '0')}:${String(nextTotal % 60).padStart(2, '0')}`;
            }
            if (typeof params.advanceClock === 'number' && params.advanceClock !== 0) {
              camp.clockProgress = Math.max(0, Math.min(6, camp.clockProgress + params.advanceClock));
            }
            if (params.location?.trim()) camp.currentLocation = params.location.trim();

            const rawPresentInput =
              params.presentPuppetIds !== undefined
                ? params.presentPuppetIds
                : params.presentPuppets;
            if (rawPresentInput !== undefined) {
              if (rawPresentInput.length === 0) {
                delete camp.presentPuppetIds;
              } else {
                const resolvedIds = Array.from(
                  new Set(
                    rawPresentInput
                      .map((token) => {
                        const t = token.trim();
                        if (!t) return null;
                        const exact = camp.puppets.find(
                          (p) => p.id === t || p.name === t
                        );
                        if (exact) return exact.id;
                        const partial = camp.puppets.find(
                          (p) => p.name.includes(t) || t.includes(p.name)
                        );
                        return partial ? partial.id : null;
                      })
                      .filter((x): x is string => Boolean(x))
                  )
                );
                if (resolvedIds.length > 0) {
                  camp.presentPuppetIds = resolvedIds;
                }
              }
            }

            const activePresentIds =
              camp.presentPuppetIds && camp.presentPuppetIds.length > 0
                ? [...camp.presentPuppetIds]
                : undefined;

            const stageId = `stage-kp-${Date.now()}`;
            const stageEntry: StageEntry = {
              id: stageId,
              speakerId: agent.id,
              speakerName: '旁白 · KP',
              speakerKind: 'narrator',
              timestamp: nowTime(),
              location: camp.currentLocation,
              modelUsed: `Pi KP · ${agent.llmConfig.model}`,
              triggeredLoreIds: [],
              activeSwipe: 0,
              swipes: [params.narration.trim()],
              ...(activePresentIds ? { presentPuppetIds: activePresentIds } : {}),
            };
            camp.stageEntries.push(stageEntry);
            host.saveCampaign(projectId, camp);
            host.broadcastCampaign(camp);
            recordTrace(
              'kp_narrate',
              `推进舞台剧情（${camp.currentLocation} ${camp.currentTime}，时钟 ${camp.clockProgress}/6）`
            );
            await this.injectStageEventToAll(projectId, stageEntry, agent.id);
            await host.onStageEntryPublished?.(projectId, stageEntry);

            let reactionReport = '';
            if (params.wakePuppets !== false) {
              const maxP =
                typeof params.maxPuppets === 'number' && params.maxPuppets >= 1
                  ? Math.min(camp.puppets.length, Math.round(params.maxPuppets))
                  : Math.min(4, camp.puppets.length);
              const reacted = await host.triggerStageReactions({
                camp,
                narrationSummary: params.narration,
                primaryActorName: params.primaryActorName,
                maxPuppets: maxP,
                channelId: managedRef.current?.activeChannelId || 'main',
              });
              host.saveCampaign(projectId, camp);
              host.broadcastCampaign(camp);
              if (reacted.length > 0) {
                const latestReact = camp.stageEntries.slice(-reacted.length);
                reactionReport =
                  `\nSystem One 已按顺序唤醒在场人偶接戏（${reacted.join(' → ')}）：\n` +
                  latestReact.map((e) => `${e.speakerName}：${e.swipes[e.activeSwipe]}`).join('\n');
                recordTrace('stage_auto_react', `顺序唤醒舞台人偶：${reacted.join(' → ')}`);
              }
            }

            return {
              content: [
                {
                  type: 'text',
                  text: `舞台旁白已同步（stageId=${stageId}，${camp.currentLocation} ${camp.currentTime}，时钟 ${camp.clockProgress}/6）。${reactionReport}`,
                },
              ],
              details: { stageId },
            };
          },
        }),

        defineTool({
          name: 'kp_dice',
          label: 'KP 权威骰娘（发起单个/并行批量检定 / 立即裁定）',
          description:
            '【KP专属】统一掌管全桌检定与「🎲 骰娘 · 权威判定」：mode="request" 在频道抛出 1 张或一组并行待检定卡（支持 checks 数组一次抛出多人并行检定，共享同一 batchId，出点不抢跑剧场）；mode="roll" 立即召唤权威骰娘为任意角色/NPC 出点并广播统一分层裁定通知（支持对称 8 档/CoC7/PF2e、difficulty 难度要求与属性/特质 modifiers 修正、暗骰密送 KP）。',
          promptSnippet:
            'kp_dice: 【KP】发起单个或并行批量待检定卡（mode=request，支持 checks[] 与 modifiers），或立即召唤权威骰娘出点裁定（mode=roll）',
          parameters: Type.Object({
            mode: Type.Union([Type.Literal('request'), Type.Literal('roll')], {
              description: 'request=发待检定卡让玩家/并行全骰；roll=KP 立即召唤权威骰娘出点裁定',
            }),
            channelId: Type.String({ description: '目标频道 ID，默认 main' }),
            actorName: Type.Optional(Type.String({ description: '执行检定的角色名或 NPC 名（若使用 checks 数组可省略）' })),
            skill: Type.Optional(Type.String({ description: '技能/属性/豁免或伤害名称，如 观察、侦查、斗殴（若使用 checks 数组可省略）' })),
            expression: Type.Optional(
              Type.String({ description: '骰子表达式，默认 1d100（也支持 1d20+3、2d6+1、1d100b1 等）' })
            ),
            target: Type.Optional(
              Type.Number({ description: '检定阈值 / DC（省略时 1d100 自动查角色卡 skills/attributes；无阈值伤害骰设 ruleDirection=raw）' })
            ),
            ruleDirection: Type.Optional(
              Type.Union(
                [
                  Type.Literal('auto'),
                  Type.Literal('lte'),
                  Type.Literal('gte'),
                  Type.Literal('raw'),
                ],
                {
                  description:
                    '判定方向：auto 自动（d100 低出成功 / d20 等高出成功 / 无阈值纯点数），lte 强制 ≤ 成功，gte 强制 ≥ 成功，raw 纯点数',
                }
              )
            ),
            difficulty: Type.Optional(
              Type.Union(
                [Type.Literal('regular'), Type.Literal('hard'), Type.Literal('extreme')],
                { description: '难度要求：regular 普通（默认）| hard 困难（1d100 目标折半 / d20 DC+5）| extreme 极限（1d100 目标1/5 / d20 DC+10）' }
              )
            ),
            modifiers: Type.Optional(
              Type.Array(
                Type.Object({
                  source: Type.String({ description: '来源标识，如 attribute:INT / trait:夜视 / condition:暴雨 / kp_ruling' }),
                  label: Type.String({ description: '展示给玩家的修正说明，如 暴雨视线受阻' }),
                  kind: Type.Union([
                    Type.Literal('target_delta'),
                    Type.Literal('roll_delta'),
                    Type.Literal('bonus_die'),
                    Type.Literal('penalty_die'),
                    Type.Literal('advantage'),
                    Type.Literal('disadvantage'),
                  ]),
                  value: Type.Number({ description: '修正数值（如 +10 / -20 / 1）' }),
                }),
                { description: '可选：本次检定额外叠加的环境/特质/属性修正项（角色卡已启用的 traits 会自动叠加）' }
              )
            ),
            secret: Type.Optional(
              Type.Boolean({ description: '是否为暗骰（公开频道隐藏点数，真实结果仅密送 KP）' })
            ),
            reason: Type.Optional(Type.String({ description: '检定情境与成败后果说明' })),
            body: Type.Optional(
              Type.String({ description: 'mode=request 可选：附带在待检定卡上方的一句简短提示' })
            ),
            checks: Type.Optional(
              Type.Array(
                Type.Object({
                  actorName: Type.String({ description: '执行检定的角色名或 NPC 名' }),
                  skill: Type.String({ description: '技能/属性名称' }),
                  expression: Type.Optional(Type.String({ description: '骰子表达式，默认 1d100' })),
                  target: Type.Optional(Type.Number({ description: '检定阈值 / DC' })),
                  ruleDirection: Type.Optional(
                    Type.Union([
                      Type.Literal('auto'),
                      Type.Literal('lte'),
                      Type.Literal('gte'),
                      Type.Literal('raw'),
                    ])
                  ),
                  difficulty: Type.Optional(
                    Type.Union([Type.Literal('regular'), Type.Literal('hard'), Type.Literal('extreme')])
                  ),
                  secret: Type.Optional(Type.Boolean()),
                  reason: Type.Optional(Type.String()),
                  body: Type.Optional(Type.String()),
                }),
                { description: 'mode=request 推荐：多人同步检定时一次传入多条，共享同一并行批次 batchId' }
              )
            ),
            pendingMessageId: Type.Optional(
              Type.String({ description: 'mode=roll 可选：直接代为结算频道内已有的待检定卡 messageId' })
            ),
          }),
          execute: async (_id, params) => {
            if (params.mode === 'request') {
              const specs: PendingCheckSpec[] =
                Array.isArray(params.checks) && params.checks.length > 0
                  ? params.checks.map((c) => ({
                      actorName: c.actorName,
                      skill: c.skill,
                      expression: c.expression || params.expression,
                      target: c.target ?? params.target,
                      ruleDirection: c.ruleDirection || params.ruleDirection,
                      difficulty: c.difficulty || params.difficulty,
                      secret: c.secret ?? params.secret,
                      reason: c.reason || params.reason,
                      body: c.body,
                      modifiers: params.modifiers,
                    }))
                  : [
                      {
                        actorName: params.actorName || '调查员',
                        skill: params.skill || '检定',
                        expression: params.expression,
                        target: params.target,
                        ruleDirection: params.ruleDirection,
                        difficulty: params.difficulty,
                        secret: params.secret,
                        reason: params.reason,
                        body: params.body,
                        modifiers: params.modifiers,
                      },
                    ];

              // Share one batchId across multiple kp_dice(mode="request") calls within the same KP turn!
              const sharedBatchId =
                managedRef.current?.currentRunCheckBatchId ||
                `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
              if (managedRef.current) {
                managedRef.current.currentRunCheckBatchId = sharedBatchId;
              }

              if (host.createPendingCheckCards) {
                const res = await host.createPendingCheckCards({
                  projectId,
                  channelId: params.channelId || 'main',
                  checks: specs,
                  requestedBy: agent.name,
                  batchId: sharedBatchId,
                  excludeInjectAgentId: agent.id,
                });
                for (const m of res.messages) {
                  managedRef.current?.currentRunPostedMessageIds.push(m.id);
                  recordTrace(
                    'kp_dice',
                    `发起检定卡：${m.roll!.actorName} · ${m.roll!.skill} (${m.roll!.expression}${m.roll!.target > 0 ? ` / ${m.roll!.target}` : ''})`
                  );
                }
                const summary = res.messages
                  .map(
                    (m) =>
                      `${m.roll!.actorName} · ${m.roll!.skill} (messageId=${m.id}${m.roll!.modifierBreakdown ? `, ${m.roll!.modifierBreakdown}` : ''})`
                  )
                  .join('；');
                return {
                  content: [
                    {
                      type: 'text',
                      text: `已发出 ${res.messages.length} 张并行待检定卡（batchId=${res.batchId}）：${summary}。所有卡出点后会留在桌边等待玩家触发汇总裁决，不会抢跑推舞台。`,
                    },
                  ],
                  details: {
                    mode: 'request',
                    batchId: res.batchId,
                    messageIds: res.messages.map((m) => m.id),
                  } as Record<string, unknown>,
                };
              }

              // Fallback when host mock omits createPendingCheckCards
              const spec = specs[0];
              const msgId = `ooc-check-${Date.now()}`;
              const expr = (spec.expression || '1d100').trim();
              const targetVal = typeof spec.target === 'number' ? spec.target : 50;
              const dir =
                spec.ruleDirection && spec.ruleDirection !== 'auto'
                  ? spec.ruleDirection
                  : expr.toLowerCase().includes('d100')
                    ? 'lte'
                    : 'gte';
              const opLabel =
                dir === 'raw' ? '' : dir === 'lte' ? ` ≤ ${targetVal}` : ` ≥ ${targetVal}`;
              const reasonText = spec.reason?.trim() || '剧情行动检定';
              let createdMsg: TableMessage | undefined;

              withCamp((camp) => {
                const liveKp = camp.agents.find((a) => a.id === agent.id) || agent;
                const ch = camp.channels.find((c) => c.id === params.channelId) || camp.channels[0];
                createdMsg = {
                  id: msgId,
                  channel: ch.id,
                  authorId: liveKp.id,
                  authorName: liveKp.name,
                  authorAvatarUrl: liveKp.avatarUrl,
                  authorKind: 'kp',
                  roleHint: spec.secret ? '发起暗骰检定' : '发起检定',
                  timestamp: nowTime(),
                  isWhisper: ch.kind !== 'main',
                  body:
                    spec.body?.trim() ||
                    `请「${spec.actorName}」过一个「${spec.skill}」${spec.secret ? '暗骰' : ''}检定（\`${expr}${opLabel}\`）：${reasonText}`,
                  roll: {
                    id: `roll-kp-${Date.now()}`,
                    batchId: sharedBatchId,
                    actorName: spec.actorName,
                    skill: spec.skill,
                    expression: expr,
                    target: targetVal,
                    difficulty: spec.difficulty || 'regular',
                    modifiers: spec.modifiers,
                    ruleDirection: dir,
                    adjudicatedBy: 'dice_maiden',
                    requestedBy: liveKp.name,
                    secret: Boolean(spec.secret),
                    pending: true,
                    reason: reasonText,
                  },
                };
                camp.tableMessages.push(createdMsg);
              });
              managedRef.current?.currentRunPostedMessageIds.push(msgId);
              if (createdMsg) {
                await this.injectTableMessageToPeers(projectId, createdMsg, { triggerTurn: false });
                host.onPendingCheckCreated?.(projectId, {
                  messageId: msgId,
                  channelId: createdMsg.channel,
                  actorName: spec.actorName,
                  skill: spec.skill,
                });
              }
              recordTrace(
                'kp_dice',
                `发起检定卡：${spec.actorName} · ${spec.skill} (${expr}${opLabel})`
              );
              return {
                content: [
                  {
                    type: 'text',
                    text: `已发出待检定卡片（messageId=${msgId}，batchId=${sharedBatchId}，${spec.actorName} · ${spec.skill} ${expr}${opLabel}）。`,
                  },
                ],
                details: { mode: 'request', messageId: msgId, batchId: sharedBatchId } as Record<
                  string,
                  unknown
                >,
              };
            }

            // mode === 'roll'
            const camp = host.loadCampaign(projectId);
            const liveKp = camp.agents.find((a) => a.id === agent.id) || agent;
            const ch = camp.channels.find((c) => c.id === params.channelId) || camp.channels[0];
            const actorName = params.actorName || 'NPC';
            const skill = params.skill || '检定';

            const dm = await host.issueAuthoritativeRoll({
              projectId,
              channelId: ch.id,
              actorName,
              skill,
              expression: params.expression || '1d100',
              target: params.target,
              ruleDirection: params.ruleDirection || 'auto',
              difficulty: params.difficulty,
              modifiers: params.modifiers,
              secret: Boolean(params.secret),
              reason: params.reason,
              requestedBy: liveKp.name,
              pendingMessageId: params.pendingMessageId,
              excludeInjectAgentId: liveKp.id,
            });

            recordTrace(
              'kp_dice',
              params.secret
                ? `${actorName} · ${skill} 暗骰（${dm.verdict.verdictBanner}，已密送 KP）`
                : `${actorName} · ${skill}：${dm.verdict.verdictBanner}`
            );

            return {
              content: [
                {
                  type: 'text',
                  text: `${dm.llmVerdictPrompt}\n【KP 裁决指引】权威骰娘已向频道发布统一鉴定通知。请严格按上述成功/失败档位结论（绝不可把失败写成成功或把成功写成失败），调用 kp_narrate 同步戏内后果，并通过 post_table_message 向桌边公布裁决。`,
                },
              ],
              details: {
                mode: 'roll',
                messageId: dm.noticeMessage.id,
                total: dm.verdict.evalResult.total,
                rolls: dm.verdict.evalResult.rolls,
                outcome: dm.verdict.outcome,
                passed: dm.verdict.passed,
                secret: Boolean(params.secret),
              } as Record<string, unknown>,
            };
          },
        }),

        defineTool({
          name: 'kp_checkpoint',
          label: 'KP 时间线检查点管理',
          description:
            '【KP专属】统一管理战役时间线存档与回档：action="save" 创建检查点（同步快照全团数据与所有 Agent/人偶 .pi-sessions）；action="list" 查看可用检查点；action="restore" 将整场跑团与全员会话干净回溯至指定 checkpointId。',
          promptSnippet: 'kp_checkpoint: 【KP】保存(save) / 列出(list) / 回溯(restore) 时间线与全员会话检查点',
          parameters: Type.Object({
            action: Type.Union(
              [Type.Literal('save'), Type.Literal('list'), Type.Literal('restore')],
              { description: 'save=创建检查点；list=列出已有检查点；restore=回溯至指定 checkpointId' }
            ),
            label: Type.Optional(
              Type.String({ description: 'action=save 时必填：检查点说明，如「高危分支前」' })
            ),
            checkpointId: Type.Optional(
              Type.String({ description: 'action=restore 时必填：目标检查点 ID（如 ckpt-xxxx）' })
            ),
            reason: Type.Optional(
              Type.String({ description: 'action=restore 可选：向桌边说明的回溯原因' })
            ),
          }),
          execute: async (_id, params) => {
            const store = host.getStore(projectId);

            if (params.action === 'list') {
              const list = store.listCheckpoints();
              const text =
                list.length > 0
                  ? list
                      .map((c, idx) => `${idx + 1}. [${c.id}] ${c.label} (${c.createdAt})`)
                      .join('\n')
                  : '当前尚无任何检查点，可先调用 kp_checkpoint(action="save", label="...") 创建。';
              recordTrace('kp_checkpoint', `查询到 ${list.length} 个检查点`);
              return {
                content: [{ type: 'text', text }],
                details: { action: 'list', count: list.length } as Record<string, unknown>,
              };
            }

            if (params.action === 'save') {
              const camp = host.loadCampaign(projectId);
              const label =
                params.label?.trim() || `${camp.currentLocation} · ${camp.currentTime}`;
              const created = store.saveCheckpoint(camp, label);
              host.broadcastCampaign(camp);
              recordTrace('kp_checkpoint', `创建检查点「${created.label}」(${created.id})`);
              return {
                content: [
                  {
                    type: 'text',
                    text: `已成功创建时间线检查点「${created.label}」（id=${created.id}，时间 ${created.createdAt}），已同步快照所有舞台/桌边状态及全员 Pi 会话。`,
                  },
                ],
                details: { action: 'save', ...created } as Record<string, unknown>,
              };
            }

            // action === 'restore'
            const targetId = params.checkpointId?.trim() || '';
            const meta = targetId ? store.getCheckpointMeta(targetId) : null;
            if (!meta) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `未找到检查点「${targetId || '(空)'}」，请先调用 kp_checkpoint(action="list") 核对 ID。`,
                  },
                ],
                details: {} as Record<string, unknown>,
                isError: true,
              };
            }
            host.onBeforeCheckpointRestore?.(projectId, agent.id);
            const restored = store.restoreCheckpoint(meta.id, { skipAgentSessionIds: [agent.id] });
            if (!restored) {
              return {
                content: [{ type: 'text', text: `回溯检查点 ${meta.id} 失败。` }],
                details: {} as Record<string, unknown>,
                isError: true,
              };
            }
            host.onAfterCheckpointRestore?.(projectId, restored);
            const rewindMsgId = `ooc-rewind-${Date.now()}`;
            if (managedRef.current) {
              managedRef.current.pendingRewindCheckpointId = meta.id;
              managedRef.current.currentRunPostedMessageIds.push(rewindMsgId);
            }
            restored.tableMessages.push({
              id: rewindMsgId,
              channel: 'main',
              authorId: agent.id,
              authorName: agent.name,
              authorAvatarUrl: agent.avatarUrl,
              authorKind: 'kp',
              roleHint: '时间线回溯',
              timestamp: nowTime(),
              body: `⏪ 时间线已回退至检查点「${meta.label}」(${meta.id})${params.reason?.trim() ? `：${params.reason.trim()}` : ''}。所有舞台状态、角色卡与成员会话已同步回滚。`,
              toolTrace: [{ tool: 'kp_checkpoint', summary: `回溯至 ${meta.label} (${meta.id})` }],
            });
            host.saveCampaign(projectId, restored);
            host.broadcastCampaign(restored, {
              text: `KP 已将时间线回溯至检查点「${meta.label}」`,
              targetTab: 'table',
            });
            recordTrace('kp_checkpoint', `已回溯至「${meta.label}」(${meta.id})`);
            return {
              content: [
                {
                  type: 'text',
                  text: `已将整场战役与全员/人偶会话成功回溯至检查点「${meta.label}」（${meta.id}，地点 ${restored.currentLocation} ${restored.currentTime}，时钟 ${restored.clockProgress}/6）。`,
                },
              ],
              details: { action: 'restore', checkpointId: meta.id, label: meta.label } as Record<string, unknown>,
            };
          },
        })
      );
      if (host.worldBox) {
        tools.push(
          defineTool({
            name: 'kp_worldbox',
            label: 'KP WorldBox 真实沙盘控制',
            description:
              '【KP专属】经由 TTTRPGE 单例 stdio 桥控制真 WorldBox 沙盘与世界叠加层：inspect 查看全知视图；connect/probe 只读连接探测；sync 同步实机生态并生成差分编年史；pause/resume/set_speed/dismiss_window 控时间；import_blueprint/build_blueprint/load_native_archive 导入蓝图、隔离空槽重建或快载原生存档（严格保护 save1..5）；paint_tile/spawn/invoke_power 施展神力；save_world/load_world 存读隔离存档（战役隔离目录走 bytes_b64）；reveal_region/toggle_spotlight/add_chronicle/update_rules 管理战争迷雾、聚光灯绑定与叠加法则。',
            promptSnippet:
              'kp_worldbox: 【KP】操控真 WorldBox 沙盘与世界叠加层（连接探测/同步编年史/暂停倍速/导入重建蓝图/神力/隔离存读档/揭雾与聚光灯）',
            parameters: Type.Object({
              action: Type.Union(
                [
                  Type.Literal('inspect'),
                  Type.Literal('connect'),
                  Type.Literal('probe'),
                  Type.Literal('sync'),
                  Type.Literal('pause'),
                  Type.Literal('resume'),
                  Type.Literal('set_speed'),
                  Type.Literal('dismiss_window'),
                  Type.Literal('import_blueprint'),
                  Type.Literal('build_blueprint'),
                  Type.Literal('load_native_archive'),
                  Type.Literal('paint_tile'),
                  Type.Literal('spawn'),
                  Type.Literal('invoke_power'),
                  Type.Literal('save_world'),
                  Type.Literal('load_world'),
                  Type.Literal('reveal_region'),
                  Type.Literal('toggle_spotlight'),
                  Type.Literal('add_chronicle'),
                  Type.Literal('update_rules'),
                ],
                { description: 'WorldBox 沙盘操作类型' }
              ),
              speedId: Type.Optional(Type.String({ description: 'set_speed 的速度 ID，如 x1/x2/x5/x10/slow_mo' })),
              sourcePath: Type.Optional(Type.String({ description: 'import_blueprint 的蓝图路径（默认项目相对 worldbox/blueprint.json）' })),
              archiveRelPath: Type.Optional(Type.String({ description: 'load_native_archive 的项目内原生存档路径（默认 worldbox/blueprint.wbox）' })),
              bindingsRelPath: Type.Optional(Type.String({ description: 'load_native_archive 的原生绑定校验文件路径（默认 worldbox/blueprint.bindings.json）' })),
            preferredSlot: Type.Optional(Type.String({ description: 'build_blueprint / save_world 首选空槽（严格禁写 save1..5）' })),
            dryRun: Type.Optional(Type.Boolean({ description: 'build_blueprint 仅预演槽位与操作数、不碰实机' })),
            x: Type.Optional(Type.Number({ description: '左下原点坐标 x' })),
            y: Type.Optional(Type.Number({ description: '左下原点坐标 y' })),
            radius: Type.Optional(Type.Number({ description: 'paint_tile(0..200) 或 invoke_power(1..50) 半径' })),
            tileId: Type.Optional(Type.String({ description: 'paint_tile 地面 tile_id' })),
            topId: Type.Optional(Type.String({ description: 'paint_tile 地表 top_id' })),
            entityId: Type.Optional(Type.String({ description: 'spawn 资产 ID，如 human/civ_fox/crocodile' })),
            count: Type.Optional(Type.Number({ description: 'spawn 数量 1..100' })),
            powerId: Type.Optional(Type.String({ description: 'invoke_power 神力 ID' })),
            checkpointName: Type.Optional(Type.String({ description: 'save_world / load_world 存档节点名' })),
            regionId: Type.Optional(Type.String({ description: 'reveal_region / add_chronicle 目标区域 ID' })),
            visibility: Type.Optional(
              Type.Union([Type.Literal('public'), Type.Literal('discovered'), Type.Literal('kp_only')], {
                description: '可见性等级',
              })
            ),
            viewers: Type.Optional(Type.Array(Type.String(), { description: '揭雾目标查看者 ID 列表，默认 ["human_pl"]' })),
            bindingId: Type.Optional(Type.String({ description: 'toggle_spotlight 目标绑定实体 ID' })),
            locked: Type.Optional(Type.Boolean({ description: 'toggle_spotlight 锁定开关' })),
            title: Type.Optional(Type.String({ description: 'add_chronicle 标题' })),
            detail: Type.Optional(Type.String({ description: 'add_chronicle 正文' })),
            calendar: Type.Optional(Type.String({ description: 'update_rules 纪年文本' })),
            eraTags: Type.Optional(Type.Array(Type.String(), { description: 'update_rules 时代标签' })),
            activeConditions: Type.Optional(Type.Array(Type.String(), { description: 'update_rules 当前法则/天象标签' })),
          }),
          execute: async (_id, params) => {
            const wb = host.worldBox;
            if (!wb) {
              return {
                content: [{ type: 'text', text: 'WorldBox 沙盘服务当前未启用。' }],
                details: { ok: false, error: 'worldbox_disabled' } as Record<string, unknown>,
              };
            }
            try {
              switch (params.action) {
                case 'inspect': {
                  const view = wb.getKpView(projectId);
                  const summary = wb.getPromptContext(projectId, 'kp', 'human_kp') ||
                    `WorldBox 沙盘尚未初始化（连接=${view.connectionStatus}）。可先调用 import_blueprint 或 connect。`;
                  recordTrace('kp_worldbox', `查看沙盘 T=${view.tick} (${view.connectionStatus})`);
                  return {
                    content: [{ type: 'text', text: summary }],
                    details: { action: 'inspect', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'connect': {
                  const view = await wb.connect(projectId);
                  recordTrace('kp_worldbox', `连接 WorldBox MCP (${view.connectionStatus})`);
                  return {
                    content: [{ type: 'text', text: `已连接 WorldBox MCP（只读握手完成，Tick=${view.tick}，工具数=${view.capabilities?.tools.length ?? 0}）。` }],
                    details: { action: 'connect', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'probe': {
                  const view = await wb.probeReadOnly(projectId);
                  recordTrace('kp_worldbox', `只读探测 T=${view.tick}`);
                  return {
                    content: [{ type: 'text', text: `只读探测完成：Tick=${view.tick}，尺寸=${view.mapDimensions?.width ?? 0}×${view.mapDimensions?.height ?? 0}，暂停=${view.paused}。` }],
                    details: { action: 'probe', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'sync': {
                  const { view, newEvents } = await wb.syncSnapshot(projectId, { force: true, sampleRegions: true });
                  recordTrace('kp_worldbox', `同步差分 T=${view.tick} (+${newEvents.length} 编年史)`);
                  return {
                    content: [
                      {
                        type: 'text',
                        text: `已同步 WorldBox 快照（T=${view.tick}，人口=${view.worldState?.populationAlive ?? 0}，王国=${view.kingdoms.length}，城池=${view.cities.length}，新增涌现编年史=${newEvents.length} 条）。`,
                      },
                    ],
                    details: { action: 'sync', newEvents, worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'pause':
                case 'resume':
                case 'dismiss_window': {
                  const view = await wb.controlSimulation(projectId, { action: params.action });
                  recordTrace('kp_worldbox', `控制 ${params.action}`);
                  return {
                    content: [{ type: 'text', text: `已执行 ${params.action}（当前暂停=${view.paused}，T=${view.tick}）。` }],
                    details: { action: params.action, worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'set_speed': {
                  const speedId = String(params.speedId || 'x1').trim();
                  const view = await wb.controlSimulation(projectId, { action: 'set_speed', speedId });
                  recordTrace('kp_worldbox', `调速 ${speedId}`);
                  return {
                    content: [{ type: 'text', text: `已设置 WorldBox 流速为 ${speedId}。` }],
                    details: { action: 'set_speed', speedId, worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'import_blueprint': {
                  const view = await wb.importBlueprint(projectId, {
                    sourcePath: params.sourcePath,
                    allowExternalAbsolute: true,
                  });
                  recordTrace('kp_worldbox', `导入蓝图 ${view.title}`);
                  return {
                    content: [{ type: 'text', text: `已导入蓝图「${view.title}」至 ${view.blueprintPath}（区域=${view.regions.length}，地标=${view.landmarks.length}，地形笔触=${view.terrainOpCount}）。` }],
                    details: { action: 'import_blueprint', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'build_blueprint': {
                  const res = await wb.buildFromBlueprint(projectId, {
                    preferredSlot: params.preferredSlot,
                    dryRun: params.dryRun === true,
                  });
                  recordTrace('kp_worldbox', `${res.dryRun ? '预演' : '重建'}蓝图 -> ${res.allocatedSlot}`);
                  return {
                    content: [
                      {
                        type: 'text',
                        text: res.dryRun
                          ? `蓝图重建预演：将使用隔离空槽「${res.allocatedSlot}」（地形 ${res.stats.terrainOps} 笔，生态 ${res.stats.powerOps} 笔，生灵 ${res.stats.spawns} 组），未触碰实机。`
                          : `已在隔离空槽「${res.allocatedSlot}」完成蓝图重建并存盘（${res.savedPath ?? res.allocatedSlot}），绑定锚点 ${res.stats.bindingsCreated} 项。`,
                      },
                    ],
                    details: { action: 'build_blueprint', ...res } as Record<string, unknown>,
                  };
                }
                case 'load_native_archive': {
                  const res = await wb.loadNativeArchive(projectId, {
                    archiveRelPath: params.archiveRelPath,
                    bindingsRelPath: params.bindingsRelPath,
                  });
                  recordTrace('kp_worldbox', `原生存档加载 ${res.archiveRelPath} (${res.bindingsAdopted} 绑定)`);
                  return {
                    content: [
                      {
                        type: 'text',
                        text: `已通过 bytes_b64 校验并加载原生存档 ${res.archiveRelPath}（sha256=${res.sha256.slice(0, 12)}…，接管原生绑定 ${res.bindingsAdopted} 项，T=${res.view.tick}）。`,
                      },
                    ],
                    details: { action: 'load_native_archive', ...res } as Record<string, unknown>,
                  };
                }
                case 'paint_tile': {
                  const res = await wb.executeGodAction(projectId, {
                    type: 'paint_tile',
                    x: params.x ?? 0,
                    y: params.y ?? 0,
                    tileId: params.tileId,
                    topId: params.topId,
                    radius: params.radius ?? 0,
                  });
                  recordTrace('kp_worldbox', `绘制地形 (${params.x},${params.y})`);
                  return {
                    content: [{ type: 'text', text: `已在 (${params.x},${params.y}) 绘制地形 ${params.tileId ?? ''}${params.topId ? `/${params.topId}` : ''}（半径 ${params.radius ?? 0}）。` }],
                    details: { action: 'paint_tile', result: res.result } as Record<string, unknown>,
                  };
                }
                case 'spawn': {
                  const res = await wb.executeGodAction(projectId, {
                    type: 'spawn',
                    entityId: String(params.entityId || 'human'),
                    x: params.x ?? 0,
                    y: params.y ?? 0,
                    count: params.count ?? 1,
                  });
                  recordTrace('kp_worldbox', `投放 ${params.entityId} ×${params.count ?? 1}`);
                  return {
                    content: [{ type: 'text', text: `已在 (${params.x},${params.y}) 投放 ${params.entityId} ×${params.count ?? 1}。` }],
                    details: { action: 'spawn', result: res.result } as Record<string, unknown>,
                  };
                }
                case 'invoke_power': {
                  const res = await wb.executeGodAction(projectId, {
                    type: 'invoke_power',
                    powerId: String(params.powerId || ''),
                    x: params.x ?? 0,
                    y: params.y ?? 0,
                    radius: params.radius,
                  });
                  recordTrace('kp_worldbox', `降下神力 ${params.powerId}`);
                  return {
                    content: [{ type: 'text', text: `已在 (${params.x},${params.y}) 触发神力 ${params.powerId}。` }],
                    details: { action: 'invoke_power', result: res.result } as Record<string, unknown>,
                  };
                }
                case 'save_world': {
                  const res = await wb.saveWorld(projectId, {
                    name: params.checkpointName,
                    preferredSlot: params.preferredSlot,
                  });
                  recordTrace('kp_worldbox', `保存世界 -> ${res.slotOrPath}`);
                  return {
                    content: [{ type: 'text', text: `已将当前 WorldBox 状态保存至受保护的隔离存档「${res.slotOrPath}」。` }],
                    details: { action: 'save_world', slotOrPath: res.slotOrPath } as Record<string, unknown>,
                  };
                }
                case 'load_world': {
                  const view = await wb.loadWorld(projectId, {
                    checkpointName: params.checkpointName,
                    pathOrSlot: params.preferredSlot,
                  });
                  recordTrace('kp_worldbox', `读档 ${params.checkpointName ?? params.preferredSlot}`);
                  return {
                    content: [{ type: 'text', text: `已读取 WorldBox 存档（当前 T=${view.tick}）。` }],
                    details: { action: 'load_world', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'reveal_region': {
                  const view = wb.setRegionVisibility(projectId, String(params.regionId || ''), {
                    visibility: params.visibility as WorldBoxVisibility | undefined,
                    addViewers: params.viewers ?? ['human_pl'],
                  });
                  recordTrace('kp_worldbox', `更新区域迷雾 ${params.regionId}`);
                  return {
                    content: [{ type: 'text', text: `已更新区域「${params.regionId}」战争迷雾状态。` }],
                    details: { action: 'reveal_region', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'toggle_spotlight': {
                  const view = wb.toggleSpotlight(
                    projectId,
                    String(params.bindingId || ''),
                    params.locked !== false
                  );
                  recordTrace('kp_worldbox', `聚光灯 ${params.bindingId} = ${params.locked !== false}`);
                  return {
                    content: [{ type: 'text', text: `已${params.locked !== false ? '锁定' : '解除'}绑定人物「${params.bindingId}」的聚光灯状态。` }],
                    details: { action: 'toggle_spotlight', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'add_chronicle': {
                  const view = wb.addChronicleNote(projectId, {
                    title: String(params.title || ''),
                    detail: String(params.detail || ''),
                    regionId: params.regionId,
                    visibility: (params.visibility as WorldBoxVisibility | undefined) ?? 'public',
                    revealedTo: params.viewers,
                  });
                  recordTrace('kp_worldbox', `记录编年史 ${params.title}`);
                  return {
                    content: [{ type: 'text', text: `已记入世界编年史「${params.title}」。` }],
                    details: { action: 'add_chronicle', worldBox: view } as Record<string, unknown>,
                  };
                }
                case 'update_rules': {
                  const view = wb.updateOverlayRules(projectId, {
                    calendar: params.calendar,
                    eraTags: params.eraTags,
                    activeConditions: params.activeConditions,
                  });
                  recordTrace('kp_worldbox', `更新叠加规则`);
                  return {
                    content: [{ type: 'text', text: `已更新 TTTRPGE 世界叠加规则（纪年=${view.overlayRules.calendar}）。` }],
                    details: { action: 'update_rules', worldBox: view } as Record<string, unknown>,
                  };
                }
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              return {
                content: [{ type: 'text', text: `kp_worldbox 操作被拒绝：${msg}` }],
                details: { ok: false, error: msg } as Record<string, unknown>,
              };
            }
          },
        })
        );
      }
    } else if (host.worldBox) {
      tools.push(
        defineTool({
          name: 'pl_worldbox_chronicle',
          label: '查看世界见闻（战争迷雾视角）',
          description:
            '【玩家只读】查看当前战争迷雾下你本人已知的世界地域、地标、可见人物动向与公开/已获知编年史。绝不返回 KP 隐情或全局画面。',
          promptSnippet: 'pl_worldbox_chronicle: 【只读】查看战争迷雾下本人已知的世界地域、人物动向与编年史',
          parameters: Type.Object({}),
          execute: async () => {
            const wb = host.worldBox;
            if (!wb) {
              return {
                content: [{ type: 'text', text: '当前战役未启用世界沙盘。' }],
                details: { ok: false } as Record<string, unknown>,
              };
            }
            const view = wb.getFogView(projectId, agent.id, false);
            const text = wb.getPromptContext(projectId, 'player', agent.id) || '当前尚无已开启的世界见闻。';
            recordTrace('pl_worldbox_chronicle', `查询战争迷雾见闻 (可见区域=${view.visibleRegions.length})`);
            return {
              content: [{ type: 'text', text }],
              details: { worldBox: view } as Record<string, unknown>,
            };
          },
        })
      );
    }

    return tools;
  }

  private async createManagedSession(
    projectId: string,
    agent: PiAgentProfile,
    camp: CampaignSnapshot,
    configFingerprint: string,
    stablePrefix: StablePrefixBundle
  ): Promise<ManagedSession> {
    const store = this.host.getStore(projectId);
    const isKp = agent.kind === 'kp';
    store.getAgentWorkspaceDir(agent.id);
    const cwd = store.getProjectDir();
    const localSessionDir = path.join(cwd, 'players', agent.id, '.pi-sessions');
    const resolvedSession = resolveAgentPiSessionDir(cwd, camp, agent);
    const sessionDir = resolvedSession.sessionDir;
    const agentDir = path.join(cwd, 'players', agent.id, '.pi-agent');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    // If bound to a shared persistent session and the shared dir is empty while local has prior history, seed it once
    if (resolvedSession.isShared && !findNewestPiSessionJsonl(sessionDir)) {
      copyPiSessionsBestEffort(localSessionDir, sessionDir);
    }

    const cfg = agent.llmConfig;
    const {
      primaryApi,
      primaryBaseUrl,
      fallbackApi,
      fallbackBaseUrl: fbBaseUrl,
    } = resolveAgentEndpoints(agent, camp);
    const primaryApiKey = cfg.apiKey || camp.modelConfig.agentApiKey || 'no-key';
    const primaryModelId = cfg.model || camp.modelConfig.agentModel;

    const modelRuntime = await ModelRuntime.create({
      allowModelNetwork: false,
      refreshOnCreate: false,
      authPath: path.join(agentDir, 'auth.json'),
      modelsPath: null,
    });
    const modelRegistry = new ModelRegistry(modelRuntime);

    const primaryLimits = await resolveUpstreamModelLimits({
      modelId: primaryModelId,
      baseUrl: primaryBaseUrl,
      apiKey: primaryApiKey,
      api: primaryApi,
      knobs: cfg,
      modelRuntime,
    });

    const primaryProviderId = `tttrpge-${agent.id}-primary`;
    modelRegistry.registerProvider(primaryProviderId, {
      baseUrl: primaryBaseUrl,
      apiKey: primaryApiKey,
      api: primaryApi,
      models: [
        {
          id: primaryModelId,
          name: `${agent.name} Primary (${primaryModelId})`,
          api: primaryApi,
          reasoning: true,
          input: ['text', 'image'],
          cost: primaryLimits.pricing
            ? {
                input: primaryLimits.pricing.input,
                output: primaryLimits.pricing.output,
                cacheRead: primaryLimits.pricing.cacheRead,
                cacheWrite: primaryLimits.pricing.cacheWrite,
              }
            : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: primaryLimits.piContextWindow,
          maxTokens: primaryLimits.piMaxTokens,
          samplingParams: {
            temperature: cfg.temperature ?? 0.8,
            ...(typeof cfg.topP === 'number' ? { topP: cfg.topP } : {}),
          },
        },
      ],
    });

    let fallbackModelKey: { provider: string; id: string } | undefined;
    const fbModelId =
      cfg.fallbackModel || camp.modelConfig.fallbackModel || camp.modelConfig.puppetModel;
    const fbApiKey =
      cfg.fallbackApiKey || camp.modelConfig.fallbackApiKey || camp.modelConfig.puppetApiKey || 'no-key';
    if (
      fbBaseUrl &&
      fbModelId &&
      (fbBaseUrl !== primaryBaseUrl || fbModelId !== primaryModelId || fallbackApi !== primaryApi)
    ) {
      const fbLimits = await resolveUpstreamModelLimits({
        modelId: fbModelId,
        baseUrl: fbBaseUrl,
        apiKey: fbApiKey,
        api: fallbackApi,
        knobs: cfg,
        modelRuntime,
      });
      const fbProviderId = `tttrpge-${agent.id}-fallback`;
      modelRegistry.registerProvider(fbProviderId, {
        baseUrl: fbBaseUrl,
        apiKey: fbApiKey,
        api: fallbackApi,
        models: [
          {
            id: fbModelId,
            name: `${agent.name} Fallback (${fbModelId})`,
            api: fallbackApi,
            reasoning: true,
            input: ['text', 'image'],
            cost: fbLimits.pricing
              ? {
                  input: fbLimits.pricing.input,
                  output: fbLimits.pricing.output,
                  cacheRead: fbLimits.pricing.cacheRead,
                  cacheWrite: fbLimits.pricing.cacheWrite,
                }
              : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: fbLimits.piContextWindow,
            maxTokens: fbLimits.piMaxTokens,
            samplingParams: { temperature: cfg.temperature ?? 0.8 },
          },
        ],
      });
      fallbackModelKey = { provider: fbProviderId, id: fbModelId };
    }

    const codemodeEnabled = isAgentCodemodeEnabled(agent, camp);
    const codemodeMode: 'on' | 'only' = camp.modelConfig.codemodeMode || 'on';
    const bashEnabled = isAgentBashEnabled(agent, camp);
    const mcpConfig = resolveAgentMcpConfig({
      projectDir: store.getProjectDir(),
      agentDir,
      camp,
      agent,
    });
    const pluginPaths = resolveAgentPiPluginPaths({
      projectDir: store.getProjectDir(),
      agentDir,
      camp,
      agent,
    });
    // Respect explicit user disable (`codemodeEnabled === false` globally or on this agent)!
    const shouldLoadCodemode = codemodeEnabled;
    const runtimeSystemPrompt = `${stablePrefix.systemPromptFile.content}\n${this.buildRuntimePathsAddendum(store.getProjectDir(), camp, agent)}`;

    const primaryModel = modelRuntime.getModel(primaryProviderId, primaryModelId);
    const settingsManager = SettingsManager.inMemory(
      {
        compaction: { enabled: true },
        retry: { enabled: true, maxRetries: 2, baseDelayMs: 1500 },
        codemode: { mode: codemodeMode },
        ...(pluginPaths.packages.length > 0 ? { packages: pluginPaths.packages } : {}),
      },
      { projectTrusted: true }
    );

    const managedRef: { current?: ManagedSession } = {};
    const customTools = this.buildCustomTools(projectId, agent, managedRef);
    const hindsightExt = buildAgentHindsightExtension({ cwd, agentDir, camp, agent });

    const extensionFactories = [
      ...(shouldLoadCodemode
        ? [createCodemodeExtension({ mode: codemodeMode, models: true })]
        : []),
      createMcpExtension({
        loadConfig: () => mcpConfig,
        logPath: path.join(agentDir, 'mcp.log'),
        startupWaitMs: 6000,
      }),
      createToolSearchExtension(),
      ...(hindsightExt ? [hindsightExt.extensionFactory] : []),
    ];

    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: false,
      noSkills: false,
      noPromptTemplates: false,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ['codemode', 'mcp', 'tool-search', 'llama'],
      additionalExtensionPaths: pluginPaths.extensionPaths,
      additionalSkillPaths: pluginPaths.skillPaths,
      ...(!camp.modelConfig.inheritHostPiPlugins
        ? {
            skillsOverride: (base) => {
              const allowedRoots = [
                path.resolve(store.getProjectDir()),
                ...pluginPaths.skillPaths.map((p) => path.resolve(p)),
              ];
              return {
                ...base,
                skills: base.skills.filter((sk) => {
                  const sp = path.resolve(sk.filePath || sk.baseDir || '');
                  return allowedRoots.some(
                    (root) => sp === root || sp.startsWith(root + path.sep)
                  );
                }),
              };
            },
          }
        : {}),
      systemPrompt: runtimeSystemPrompt,
      agentsFilesOverride: () => ({
        agentsFiles: stablePrefix.agentsFiles.map((f) => ({
          path: f.absPath,
          content: f.content,
        })),
      }),
      extensionFactories: [
        ...extensionFactories,
        (pi) => {
          pi.on('tool_call', async (event) => {
            const input = (event.input || {}) as Record<string, unknown>;
            if (event.toolName === 'bash') {
              const liveCamp = this.host.loadCampaign(projectId);
              const liveAgent = liveCamp.agents.find((a) => a.id === agent.id) || agent;
              if (!isAgentBashEnabled(liveAgent, liveCamp)) {
                return {
                  block: true,
                  reason: `权限拦截：当前未对「${liveAgent.name}」启用 Bash 终端执行权限。`,
                };
              }
              const cmd = typeof input.command === 'string' ? input.command : '';
              const bashDecision = evaluateBashCommand(
                { projectDir: store.getProjectDir(), cwd, camp: liveCamp, agent: liveAgent },
                cmd
              );
              if (!bashDecision.allowed) {
                return {
                  block: true,
                  reason: bashDecision.reason || 'Bash 权限防火墙已拦截该命令。',
                };
              }
              return;
            }
            if (!isFsToolName(event.toolName)) return;
            const targetPath =
              typeof input.path === 'string' && input.path.trim() ? input.path.trim() : '.';
            const liveCamp = this.host.loadCampaign(projectId);
            const liveAgent = liveCamp.agents.find((a) => a.id === agent.id) || agent;
            const decision = evaluateFsAccess(
              { projectDir: store.getProjectDir(), cwd, camp: liveCamp, agent: liveAgent },
              event.toolName,
              targetPath
            );
            if (!decision.allowed) {
              return {
                block: true,
                reason:
                  decision.reason ||
                  `权限拦截：成员「${liveAgent.name}」无权执行 ${event.toolName} (${targetPath})。`,
              };
            }
          });

          pi.on('tool_result', async (event) => {
            if (event.isError) return;
            const input = (event.input || {}) as Record<string, unknown>;
            const managed = managedRef.current;

            if (managed) {
              managed.currentRunCalledTools.push(event.toolName);
              // Auto-push KP Adjudication Director after authoritative roll so KP always closes the loop cleanly
              if (
                isKp &&
                event.toolName === 'kp_dice' &&
                input.mode === 'roll' &&
                !managed.directorStack.hasKind('kp_adjudication')
              ) {
                const actor = typeof input.actorName === 'string' ? input.actorName : '';
                const skill = typeof input.skill === 'string' ? input.skill : '';
                managed.directorStack.push(
                  createKpAdjudicationDirector({
                    channelId: managed.activeChannelId || 'main',
                    rollSummary: actor && skill ? `${actor} · ${skill}` : undefined,
                    maxRetries: 1,
                  })
                );
              }
            }

            // 0. Auto-capture inline images returned by MCP tools / scripts into shared 素材库 (`assets/uploads/` + `assets.json`)
            if (!isFsToolName(event.toolName)) {
              const savedInlineNotes: string[] = [];
              const liveCamp = this.host.loadCampaign(projectId);
              const liveAgent = liveCamp.agents.find((a) => a.id === agent.id) || agent;
              const uploadsDir = store.getUploadsDir();
              const newlyWrittenFiles: string[] = [];

              if (Array.isArray(event.content)) {
                let imgIdx = 0;
                for (const block of event.content) {
                  if (!block || typeof block !== 'object') continue;
                  const b = block as { type?: string; data?: string; mimeType?: string };
                  if (b.type === 'image' && typeof b.data === 'string' && b.data.length > 32) {
                    const mime = (b.mimeType || 'image/png').toLowerCase();
                    const ext = mime.includes('jpeg') || mime.includes('jpg')
                      ? '.jpg'
                      : mime.includes('webp')
                        ? '.webp'
                        : mime.includes('gif')
                          ? '.gif'
                          : mime.includes('svg')
                            ? '.svg'
                            : '.png';
                    const safeTool = event.toolName.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 24);
                    const fileName = `mcp-${liveAgent.id}-${safeTool}-${Date.now().toString(36)}-${imgIdx++}${ext}`;
                    try {
                      const rawB64 = b.data.replace(/^data:image\/[^;]+;base64,/i, '');
                      fs.writeFileSync(path.join(uploadsDir, fileName), Buffer.from(rawB64, 'base64'));
                      newlyWrittenFiles.push(fileName);
                      savedInlineNotes.push(
                        `[素材库已自动收录] 图像已保存至 assets/uploads/${fileName}（Web URL: /assets/uploads/${fileName}，可在 post_table_message(imagePaths=["assets/uploads/${fileName}"]) 或 map/board.json 中直接引用）`
                      );
                    } catch {
                      // ignore malformed base64 image block
                    }
                  }
                }
              }

              // Also scan `assets/uploads/` whenever MCP / bash / codemode ran, so images written directly to disk by external MCP servers auto-register into 素材库 immediately!
              const shouldScanUploads =
                newlyWrittenFiles.length > 0 ||
                event.toolName === 'bash' ||
                event.toolName === 'codemode' ||
                event.toolName.startsWith('mcp__');
              if (shouldScanUploads) {
                const addedAssets = store.syncUploadedImagesToAssets(liveCamp, {
                  sourceLabel: `${liveAgent.name} (${event.toolName})`,
                  extraTags: [liveAgent.name, event.toolName.startsWith('mcp__') ? 'MCP生图' : '工具生图'],
                });
                if (addedAssets.length > 0) {
                  this.host.saveCampaign(projectId, liveCamp);
                  this.host.broadcastCampaign(liveCamp, {
                    text: `${liveAgent.name} 生成了 ${addedAssets.length} 张素材并已自动收录到素材库`,
                    targetTab: 'table',
                  });
                  if (savedInlineNotes.length === 0) {
                    for (const a of addedAssets) {
                      const rel = a.url.replace(/^\/+/, '');
                      savedInlineNotes.push(
                        `[素材库已自动收录] 检测到新图像 ${rel}（URL: ${a.url}），已自动加入素材库。`
                      );
                    }
                  }
                }
              }

              if (savedInlineNotes.length > 0 && Array.isArray(event.content)) {
                return {
                  content: [
                    ...event.content,
                    { type: 'text' as const, text: savedInlineNotes.join('\n') },
                  ],
                };
              }
              return;
            }
            const targetPath =
              typeof input.path === 'string' && input.path.trim() ? input.path.trim() : '.';

            // 1. Reactive live file sync on successful write/edit (instant widget hot-mount & state sync!)
            if (event.toolName === 'write' || event.toolName === 'edit') {
              const resolved = resolveProjectRelativePosix(store.getProjectDir(), cwd, targetPath);
              if (resolved.ok && resolved.relPosix) {
                managed?.currentRunMutatedPaths.push(resolved.relPosix);
                this.host.onAgentFileMutated?.(projectId, agent.id, resolved.relPosix);
                // Auto-push Widget Quality Director when KP writes/edits a sandbox HTML widget
                if (
                  isKp &&
                  /^widgets\/[^/]+\.html$/.test(resolved.relPosix) &&
                  managed &&
                  !managed.directorStack.list().some((d) => d.kind === 'widget_quality' && d.snapshot().detail === resolved.relPosix)
                ) {
                  managed.directorStack.push(
                    createWidgetQualityDirector({
                      widgetRelPath: resolved.relPosix,
                      channelId: managed.activeChannelId || 'main',
                      maxRetries: 1,
                    })
                  );
                }
              }
              return;
            }

            // 2. Role-based projected view filtering on ls/find/grep outputs
            if (event.toolName === 'ls' || event.toolName === 'find' || event.toolName === 'grep') {
              const listToolName: 'ls' | 'find' | 'grep' = event.toolName;
              const liveCamp = this.host.loadCampaign(projectId);
              const liveAgent = liveCamp.agents.find((a) => a.id === agent.id) || agent;
              const fsCtx = {
                projectDir: store.getProjectDir(),
                cwd,
                camp: liveCamp,
                agent: liveAgent,
              };
              let mutated = false;
              const nextContent = event.content.map((block) => {
                if (block.type !== 'text') return block;
                const filtered = filterFsToolResultText(
                  fsCtx,
                  listToolName,
                  targetPath,
                  block.text
                );
                if (filtered !== block.text) mutated = true;
                return { ...block, text: filtered };
              });
              if (mutated) {
                return { content: nextContent };
              }
            }
          });

          pi.on('agent_before_settle', async (event) => {
            const managed = managedRef.current;
            if (
              !managed ||
              event.outcome !== 'completed' ||
              !event.context.canContinue ||
              managed.directorStack.isEmpty()
            ) {
              return;
            }
            const lastAsst = [...event.context.contextMessages]
              .reverse()
              .find((m) => m.role === 'assistant') as
              | { content?: Array<{ type?: string; text?: string }> }
              | undefined;
            const lastAssistantText = (lastAsst?.content || [])
              .filter((c) => c.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text || '')
              .join('\n')
              .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
              .trim();

            const liveCamp = this.host.loadCampaign(projectId);
            const liveAgent = liveCamp.agents.find((a) => a.id === agent.id) || agent;
            const res = await managed.directorStack.resolveYield(
              {
                agentId: liveAgent.id,
                agentKind: liveAgent.kind,
                channelId: managed.activeChannelId || 'main',
                postedMessageIds: [...managed.currentRunPostedMessageIds],
                calledTools: [...managed.currentRunCalledTools],
                mutatedRelPaths: [...managed.currentRunMutatedPaths],
                lastAssistantText,
              },
              { projectId, projectDir: store.getProjectDir() }
            );

            if (res.action === 'continue') {
              managed.currentRunTraces.push({
                tool: `director:${res.directorKind}`,
                summary: `Director 拦截候选停机并续跑下一轮（${res.directorKind}）`,
              });
              this.host.onAgentTraceEvent?.(projectId, agent.id, {
                id: `ev-dir-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                timestamp: nowTime(),
                kind: 'retry',
                summary: `Director 续跑 · ${res.directorKind}`,
                detail: (res.reminder || '').slice(0, 180),
              });
              return {
                entries: res.reminder
                  ? [
                      {
                        type: 'custom_message' as const,
                        customType: res.customType || 'director_reminder',
                        content: res.reminder,
                        display: true,
                        details: {
                          directorId: res.directorId,
                          directorKind: res.directorKind,
                          ...(res.details || {}),
                        },
                      },
                    ]
                  : [],
                continue: true,
              };
            }
          });

          pi.on('before_provider_request', (event) => {
            const p = event.payload as Record<string, unknown> | undefined;
            if (!p || typeof p !== 'object') return;
            const activeApi = managedRef.current?.session.model?.api || primaryApi;
            applyProviderRequestKnobs(p, cfg, activeApi);
            if (managedRef.current && !managedRef.current.directorStack.isEmpty()) {
              managedRef.current.directorStack.prepareInference(p, {
                projectId,
                projectDir: store.getProjectDir(),
              });
            }
          });
        },
      ],
    });
    await resourceLoader.reload();

    // Open the newest .jsonl in this agent's dedicated (or shared) sessionDir with explicit `cwdOverride = cwd`.
    // Unlike `SessionManager.continueRecent`, this preserves continuous cross-campaign session history even when
    // the session was originally created under a different campaign directory!
    const newestSessionFile = findNewestPiSessionJsonl(sessionDir);
    const sessionManager = newestSessionFile
      ? SessionManager.open(newestSessionFile, sessionDir, cwd)
      : SessionManager.create(cwd, sessionDir);
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      model: primaryModel,
      thinkingLevel: mapThinkingLevel(cfg.reasoningEffort),
      excludeTools: bashEnabled ? ['powershell'] : ['bash', 'powershell'],
      customTools,
      resourceLoader,
      sessionManager,
      settingsManager,
    });

    // Bind Pi extensions & fire `session_start` so MCP servers connect and user Pi extensions initialize!
    await session.bindExtensions({});

    // Activate built-in file tools + optional bash (when globally/per-agent enabled) + custom TRPG tools + direct Pi extension tools + direct MCP tools + codemode
    const blockedTools = new Set(bashEnabled ? ['powershell'] : ['bash', 'powershell']);
    const directRegisteredNames = session
      .getAllTools()
      .filter((t) => {
        const exp = (t as unknown as { exposure?: string }).exposure;
        return exp !== 'deferred' && exp !== 'hidden' && exp !== 'codemode';
      })
      .map((t) => t.name);
    const activeSet = new Set<string>([
      'read',
      'edit',
      'write',
      'ls',
      'find',
      'grep',
      ...(bashEnabled ? ['bash'] : []),
      ...customTools.map((t) => t.name),
      ...directRegisteredNames,
    ]);
    for (const b of blockedTools) activeSet.delete(b);
    if (!shouldLoadCodemode) {
      activeSet.delete('codemode');
    } else {
      activeSet.add('codemode');
    }
    if (shouldLoadCodemode && codemodeMode === 'only') {
      session.setActiveToolsByName(['codemode']);
    } else {
      session.setActiveToolsByName([...activeSet]);
    }

    const managed: ManagedSession = {
      key: this.key(projectId, agent.id),
      projectId,
      agentId: agent.id,
      configFingerprint,
      cwd,
      session,
      resourceLoader,
      codemodeEnabled: shouldLoadCodemode,
      codemodeMode,
      bashEnabled,
      mcpConfig,
      modelRuntime,
      modelRegistry,
      primaryModelKey: { provider: primaryProviderId, id: primaryModelId },
      fallbackModelKey,
      activeChannelId: 'main',
      currentRunTraces: [],
      currentRunPostedMessageIds: [],
      currentRunCalledTools: [],
      currentRunMutatedPaths: [],
      currentRunPromptText: '',
      currentRunSteps: [],
      directorStack: new DirectorStack<
        SessionDirectorContext,
        SessionYieldTurn,
        Record<string, unknown>
      >(),
      liveEvents: [],
      liveThinkingText: '',
      liveDraftText: '',
      activeToolName: null,
      lastStreamBroadcastAt: 0,
      isCompacting: false,
      unsubscribe: () => {},
    };
    managedRef.current = managed;

    // Wire real-time Pi AgentSessionEvent telemetry straight to the live UI Thinking Rail!
    managed.unsubscribe = session.subscribe((ev: AgentSessionEvent) => {
      this.handleSessionEvent(managed, ev);
    });

    // One-time cold-start hydration ONLY when a brand-new .jsonl session has 0 entries:
    // Seeds pre-existing campaign opening/history visible to this agent once, then Pi owns 100% of persistent context forever.
    if (session.messages.length === 0) {
      await this.hydrateInitialSessionOnce(managed, agent, camp, store);
    } else if (resolvedSession.isShared) {
      await this.announceCrossCampaignSwitchIfNeeded(managed, sessionManager, camp, cwd);
    }

    return managed;
  }

  /**
   * When a shared persistent Pi session resumes inside a DIFFERENT campaign than where it last ran,
   * appends one concise non-triggering transition marker so the agent keeps full cross-campaign continuity
   * without conflating table rules or leaking secrets from the previous campaign.
   */
  private async announceCrossCampaignSwitchIfNeeded(
    managed: ManagedSession,
    sessionManager: SessionManager,
    camp: CampaignSnapshot,
    cwd: string
  ): Promise<void> {
    try {
      const branch = sessionManager.getBranch();
      let lastCampaignId: string | null = null;
      let lastCwd: string | null = null;
      for (const entry of branch) {
        if (
          entry.type === 'custom_message' &&
          entry.customType === 'trpg_campaign_switch' &&
          entry.details &&
          typeof entry.details === 'object'
        ) {
          const d = entry.details as { campaignId?: unknown; cwd?: unknown };
          if (typeof d.campaignId === 'string') lastCampaignId = d.campaignId;
          if (typeof d.cwd === 'string') lastCwd = d.cwd;
        }
      }
      const headerCwd = sessionManager.getHeader()?.cwd || null;
      const resolvedNow = path.resolve(cwd);
      const effectivePrevCwd = lastCwd ? path.resolve(lastCwd) : headerCwd ? path.resolve(headerCwd) : null;

      const sameCampaign =
        (lastCampaignId !== null && lastCampaignId === camp.id) ||
        (lastCampaignId === null && effectivePrevCwd !== null && effectivePrevCwd === resolvedNow);
      if (sameCampaign) return;

      const notice = [
        `[跨团换桌同步 · 共享持久会话已接入新跑团桌]`,
        `当前跑团：《${camp.title}》（${camp.subtitle || '自定义模组'}，项目 ID：${camp.id}）`,
        `当前戏内地点「${camp.currentLocation}」 · 戏内时间 ${camp.currentTime} · 剧情时钟 ${camp.clockProgress}/6。`,
        `你的跨团长期记忆与连续会话上下文完整保留；请以当前项目根目录下的 .context/RULES.md、世界书与文件为准，严格遵守本桌规则与戏内外信息隔离边界，不要把上一个模组的剧透或戏内设定混入本桌戏内。`,
      ].join('\n');

      await managed.session.sendCustomMessage(
        {
          customType: 'trpg_campaign_switch',
          content: notice,
          display: true,
          details: {
            campaignId: camp.id,
            campaignTitle: camp.title,
            cwd: resolvedNow,
            switchedAt: new Date().toISOString(),
          },
        },
        { triggerTurn: false }
      );
    } catch {
      // Best-effort transition marker; never block session creation
    }
  }

  private async hydrateInitialSessionOnce(
    managed: ManagedSession,
    agent: PiAgentProfile,
    camp: CampaignSnapshot,
    store: ProjectStore
  ): Promise<void> {
    const allowedChannelIds = new Set(
      camp.channels.filter((c) => c.memberIds.includes(agent.id)).map((c) => c.id)
    );
    const priorStage = camp.stageEntries
      .map(
        (e) =>
          `[${e.location}] ${formatStageSpeakerForAi(camp, e, agent)}：${e.swipes[e.activeSwipe]}`
      )
      .join('\n\n');
    const priorTable = camp.tableMessages
      .filter((m) => !m.failed && allowedChannelIds.has(m.channel))
      .map((m) => {
        const ch = camp.channels.find((c) => c.id === m.channel);
        const stk = m.sticker ? ` [表情包:${m.sticker.name}]` : '';
        const imgs = m.images?.length ? ` [图片:${m.images.map((i) => i.name).join('、')}]` : '';
        const authorLabel = formatMessageAuthorForAi(camp, m, agent.id);
        return `[${ch?.name || m.channel}(${m.channel})] ${authorLabel}：${m.body}${stk}${imgs}`;
      })
      .join('\n');

    if (!priorStage && !priorTable) return;

    const summary = [
      `[建团 / 首次接入历史同步 · 你的 OOC 玩家身份：${formatAgentLabelForAi(agent, agent.id)}]`,
      `模组沙盘当前进度：戏内地点「${camp.currentLocation}」 · 戏内时间 ${camp.currentTime} · 剧情时钟 ${camp.clockProgress}/6。`,
      priorStage
        ? `\n=== 📺 戏内舞台既往文字直播（IC 虚构角色演出，非桌边发言！请以 OOC 玩家身份第三人称围观讨论，切勿入戏扮演） ===\n${priorStage}`
        : '',
      priorTable ? `\n=== 💬 桌边玩家群既往 OOC 聊天记录 ===\n${priorTable}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    void store;
    await managed.session.sendCustomMessage(
      {
        customType: 'trpg_session_bootstrap',
        content: summary,
        display: true,
        details: { bootstrappedAt: new Date().toISOString() },
      },
      { triggerTurn: false }
    );
  }

  private pushLiveTraceEvent(
    managed: ManagedSession,
    partial: Omit<AgentLiveTraceEvent, 'id' | 'timestamp'>,
    options: { replaceLastSameKind?: boolean } = {}
  ): AgentLiveTraceEvent {
    const timestamp = new Date().toISOString();
    const last = managed.liveEvents[managed.liveEvents.length - 1];
    if (options.replaceLastSameKind && last && last.kind === partial.kind) {
      const updated: AgentLiveTraceEvent = {
        ...last,
        ...partial,
        timestamp,
      };
      managed.liveEvents[managed.liveEvents.length - 1] = updated;
      this.host.onAgentTraceEvent?.(managed.projectId, managed.agentId, updated);
      return updated;
    }

    const event: AgentLiveTraceEvent = {
      id: `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp,
      ...partial,
    };
    managed.liveEvents.push(event);
    if (managed.liveEvents.length > 80) {
      managed.liveEvents.splice(0, managed.liveEvents.length - 80);
    }
    this.host.onAgentTraceEvent?.(managed.projectId, managed.agentId, event);
    return event;
  }

  private summarizeToolArgs(args: unknown): string | undefined {
    if (args === undefined || args === null) return undefined;
    try {
      const raw = typeof args === 'string' ? args : JSON.stringify(args);
      if (!raw || raw === '{}') return undefined;
      return raw.length > 600 ? `${raw.slice(0, 600)}…` : raw;
    } catch {
      return String(args).slice(0, 600);
    }
  }

  private summarizeToolResult(result: unknown): string | undefined {
    if (result === undefined || result === null) return undefined;
    if (typeof result === 'string') {
      const trimmed = result.trim();
      return trimmed ? (trimmed.length > 600 ? `${trimmed.slice(0, 600)}…` : trimmed) : undefined;
    }
    if (typeof result === 'object') {
      const obj = result as { content?: unknown };
      if (Array.isArray(obj.content)) {
        const text = obj.content
          .map((block) => {
            if (block && typeof block === 'object' && 'text' in block && typeof (block as { text?: unknown }).text === 'string') {
              return (block as { text: string }).text;
            }
            if (block && typeof block === 'object' && 'type' in block && (block as { type?: unknown }).type === 'image') {
              return '[image]';
            }
            return '';
          })
          .filter(Boolean)
          .join('\n')
          .trim();
        if (text) return text.length > 600 ? `${text.slice(0, 600)}…` : text;
      }
      try {
        const raw = JSON.stringify(result);
        return raw.length > 600 ? `${raw.slice(0, 600)}…` : raw;
      } catch {
        return String(result).slice(0, 600);
      }
    }
    return String(result).slice(0, 600);
  }

  private emitAgentTextStream(
    managed: ManagedSession,
    opts: {
      streamType: 'stage' | 'table';
      channelId?: string;
      fullText: string;
      delta?: string;
      toolCallIndex?: number;
      toolName?: string;
      force?: boolean;
    }
  ): void {
    if (!this.host.broadcastTextStream) return;
    const cleaned = opts.fullText.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trimStart();
    if (!cleaned) return;

    const camp = managed.cachedCampForStream || this.host.loadCampaign(managed.projectId);
    managed.cachedCampForStream = camp;
    const agent = camp.agents.find((a) => a.id === managed.agentId);
    if (!agent) return;

    const now = Date.now();
    const cur = managed.activeTextStream;
    const sameStream =
      cur &&
      cur.streamType === opts.streamType &&
      cur.toolCallIndex === opts.toolCallIndex &&
      cur.toolName === opts.toolName &&
      cur.channelId === opts.channelId;

    if (cur && !sameStream) {
      this.finishAgentTextStream(managed);
    }

    if (sameStream && cur) {
      if (cleaned === cur.lastText) return;
      if (!opts.force && now - cur.lastSentAt < 40) return;
      cur.lastText = cleaned;
      cur.lastSentAt = now;
      this.host.broadcastTextStream(camp, {
        streamType: cur.streamType,
        streamId: cur.streamId,
        channelId: cur.channelId,
        speakerId: cur.speakerId,
        speakerName: cur.speakerName,
        speakerKind: cur.speakerKind,
        speakerAvatarUrl: cur.speakerAvatarUrl,
        presentPuppetIds: cur.presentPuppetIds,
        delta: opts.delta,
        fullText: cleaned,
        done: false,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const isNarrator = opts.streamType === 'stage' && opts.toolName === 'kp_narrate';
    const nextStream = {
      streamType: opts.streamType,
      streamId: `${opts.streamType}-stream-${managed.agentId}-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      channelId: opts.streamType === 'table' ? opts.channelId || managed.activeChannelId : undefined,
      speakerId: agent.id,
      speakerName: isNarrator ? '旁白 · KP' : agent.name,
      speakerKind: (isNarrator ? 'narrator' : agent.kind === 'kp' ? 'kp' : 'ai_pl') as
        | 'narrator'
        | 'kp'
        | 'ai_pl',
      speakerAvatarUrl: isNarrator ? undefined : agent.avatarUrl,
      presentPuppetIds:
        opts.streamType === 'stage' && camp.presentPuppetIds && camp.presentPuppetIds.length > 0
          ? [...camp.presentPuppetIds]
          : undefined,
      lastText: cleaned,
      lastSentAt: now,
      toolCallIndex: opts.toolCallIndex,
      toolName: opts.toolName,
    };
    managed.activeTextStream = nextStream;
    this.host.broadcastTextStream(camp, {
      streamType: nextStream.streamType,
      streamId: nextStream.streamId,
      channelId: nextStream.channelId,
      speakerId: nextStream.speakerId,
      speakerName: nextStream.speakerName,
      speakerKind: nextStream.speakerKind,
      speakerAvatarUrl: nextStream.speakerAvatarUrl,
      presentPuppetIds: nextStream.presentPuppetIds,
      delta: opts.delta,
      fullText: cleaned,
      done: false,
      timestamp: new Date().toISOString(),
    });
  }

  private finishAgentTextStream(managed: ManagedSession): void {
    const cur = managed.activeTextStream;
    if (!cur) return;
    managed.activeTextStream = undefined;
    if (!this.host.broadcastTextStream) return;
    try {
      const camp = managed.cachedCampForStream || this.host.loadCampaign(managed.projectId);
      this.host.broadcastTextStream(camp, {
        streamType: cur.streamType,
        streamId: cur.streamId,
        channelId: cur.channelId,
        speakerId: cur.speakerId,
        speakerName: cur.speakerName,
        speakerKind: cur.speakerKind,
        speakerAvatarUrl: cur.speakerAvatarUrl,
        presentPuppetIds: cur.presentPuppetIds,
        fullText: cur.lastText,
        done: true,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // ignore stream finalize error
    }
  }

  private handleSessionEvent(managed: ManagedSession, ev: AgentSessionEvent): void {
    // Handle high-frequency streaming deltas in-memory before any disk loadCampaign()!
    if (ev.type === 'message_update') {
      const ame = ev.assistantMessageEvent;
      if (!ame) return;

      if (ame.type === 'toolcall_start' || ame.type === 'toolcall_delta' || ame.type === 'toolcall_end') {
        const block = (
          ame.partial as {
            content?: Array<{ type?: string; name?: string; arguments?: Record<string, unknown> }>;
          } | undefined
        )?.content?.[ame.contentIndex];
        if (block?.type === 'toolCall') {
          if (block.name === 'post_table_message') {
            const body = typeof block.arguments?.body === 'string' ? block.arguments.body : '';
            const chId =
              typeof block.arguments?.channelId === 'string' && block.arguments.channelId.trim()
                ? block.arguments.channelId.trim()
                : managed.activeChannelId;
            if (body) {
              this.emitAgentTextStream(managed, {
                streamType: 'table',
                channelId: chId,
                fullText: body,
                toolCallIndex: ame.contentIndex,
                toolName: 'post_table_message',
                force: ame.type === 'toolcall_end',
              });
            }
          } else if (block.name === 'kp_narrate') {
            const narration =
              typeof block.arguments?.narration === 'string' ? block.arguments.narration : '';
            if (narration) {
              this.emitAgentTextStream(managed, {
                streamType: 'stage',
                fullText: narration,
                toolCallIndex: ame.contentIndex,
                toolName: 'kp_narrate',
                force: ame.type === 'toolcall_end',
              });
            }
          }
        }
        return;
      }

      if (ame.type === 'thinking_start') {
        if (managed.liveThinkingText.trim()) {
          managed.liveThinkingText = `${managed.liveThinkingText}\n\n`;
        }
        return;
      }

      if (ame.type === 'thinking_delta') {
        if (!ame.delta) return;
        managed.liveThinkingText += ame.delta;
        if (managed.liveThinkingText.length > 16000) {
          managed.liveThinkingText = managed.liveThinkingText.slice(-16000);
        }
        const now = Date.now();
        if (now - managed.lastStreamBroadcastAt >= 200) {
          managed.lastStreamBroadcastAt = now;
          this.pushLiveTraceEvent(
            managed,
            {
              kind: 'thinking',
              summary: `模型思路流式生成中（${managed.liveThinkingText.length} 字）`,
              detail: managed.liveThinkingText.slice(-1600),
            },
            { replaceLastSameKind: true }
          );
        }
        return;
      }

      if (ame.type === 'thinking_end') {
        const finalContent = (ame.content || '').trim();
        if (finalContent && !managed.liveThinkingText.includes(finalContent.slice(0, 80))) {
          managed.liveThinkingText = managed.liveThinkingText
            ? `${managed.liveThinkingText}\n\n${finalContent}`.slice(-16000)
            : finalContent.slice(-16000);
        }
        if (finalContent || managed.liveThinkingText.trim()) {
          const text = finalContent || managed.liveThinkingText.trim();
          managed.lastStreamBroadcastAt = Date.now();
          this.pushLiveTraceEvent(
            managed,
            {
              kind: 'thinking',
              summary: `模型思路完成（${text.length} 字）`,
              detail: text.slice(0, 1600),
            },
            { replaceLastSameKind: true }
          );
        }
        return;
      }

      if (ame.type === 'text_start') {
        if (managed.liveDraftText.trim()) {
          managed.liveDraftText = `${managed.liveDraftText}\n\n`;
        }
        return;
      }

      if (ame.type === 'text_delta') {
        if (!ame.delta) return;
        managed.liveDraftText += ame.delta;
        if (managed.liveDraftText.length > 12000) {
          managed.liveDraftText = managed.liveDraftText.slice(-12000);
        }
        if (!managed.activeTextStream || !managed.activeTextStream.toolName) {
          this.emitAgentTextStream(managed, {
            streamType: 'table',
            channelId: managed.activeChannelId,
            fullText: managed.liveDraftText,
            delta: ame.delta,
          });
        }
        const now = Date.now();
        if (now - managed.lastStreamBroadcastAt >= 200) {
          managed.lastStreamBroadcastAt = now;
          this.pushLiveTraceEvent(
            managed,
            {
              kind: 'text',
              summary: `模型文本流式输出中（${managed.liveDraftText.length} 字）`,
              detail: managed.liveDraftText.slice(-1600),
            },
            { replaceLastSameKind: true }
          );
        }
        return;
      }

      if (ame.type === 'text_end') {
        const finalText = (ame.content || '').trim();
        if (finalText) {
          if (!managed.activeTextStream || !managed.activeTextStream.toolName) {
            this.emitAgentTextStream(managed, {
              streamType: 'table',
              channelId: managed.activeChannelId,
              fullText: finalText,
              force: true,
            });
          }
          managed.lastStreamBroadcastAt = Date.now();
          this.pushLiveTraceEvent(
            managed,
            {
              kind: 'text',
              summary: `模型文本输出完成（${finalText.length} 字）`,
              detail: finalText.slice(0, 1600),
            },
            { replaceLastSameKind: true }
          );
        }
      }
      return;
    }

    const camp = this.host.loadCampaign(managed.projectId);
    managed.cachedCampForStream = camp;
    const agent = camp.agents.find((a) => a.id === managed.agentId);
    if (!agent) return;

    if (ev.type === 'agent_start') {
      this.finishAgentTextStream(managed);
      managed.currentRunTraces = [];
      managed.currentRunPostedMessageIds = [];
      managed.liveThinkingText = '';
      managed.liveDraftText = '';
      managed.activeToolName = null;
      managed.lastStreamBroadcastAt = 0;
      const activeModelId = managed.session.model?.id || agent.llmConfig.model;
      managed.currentRunSteps = [{ label: `Pi 会话已唤醒（${activeModelId}）`, done: true }];
      this.pushLiveTraceEvent(managed, {
        kind: 'turn_start',
        summary: `Pi 回合启动（${activeModelId}）`,
        detail: `channel=${managed.activeChannelId}`,
      });
      this.host.broadcastActivity(
        camp,
        agent.id,
        'thinking',
        'Pi 循环思考中...',
        [...managed.currentRunSteps],
        managed.activeChannelId
      );
    } else if (ev.type === 'tool_execution_start') {
      managed.activeToolName = ev.toolName;
      const argsPreview =
        ev.args && typeof ev.args === 'object'
          ? Object.entries(ev.args as Record<string, unknown>)
              .slice(0, 2)
              .map(([k, v]) => `${k}=${String(v).slice(0, 24)}`)
              .join(', ')
          : '';
      managed.currentRunSteps.push({
        label: `调用工具 ${ev.toolName}${argsPreview ? `(${argsPreview})` : ''}`,
        done: false,
      });
      this.pushLiveTraceEvent(managed, {
        kind: 'tool_start',
        toolName: ev.toolName,
        summary: `调用工具 ${ev.toolName}`,
        detail: this.summarizeToolArgs(ev.args),
      });
      this.host.broadcastActivity(
        camp,
        agent.id,
        'tool_calling',
        `执行 ${ev.toolName}...`,
        managed.currentRunSteps.slice(-6),
        managed.activeChannelId
      );
    } else if (ev.type === 'tool_execution_end') {
      managed.activeToolName = null;
      if (ev.toolName === 'post_table_message' || ev.toolName === 'kp_narrate') {
        this.finishAgentTextStream(managed);
      }
      const pending = [...managed.currentRunSteps].reverse().find((s) => !s.done);
      if (pending) pending.done = true;

      this.pushLiveTraceEvent(managed, {
        kind: 'tool_end',
        toolName: ev.toolName,
        isError: Boolean(ev.isError),
        summary: `工具 ${ev.toolName} ${ev.isError ? '执行失败' : '完成'}`,
        detail: this.summarizeToolResult(ev.result),
      });

      if (
        ['read', 'write', 'edit', 'ls', 'find', 'grep', 'codemode', 'tool_search'].includes(ev.toolName) ||
        ev.toolName.startsWith('mcp__') ||
        ev.toolName.startsWith('hindsight_')
      ) {
        managed.currentRunTraces.push({
          tool:
            ev.toolName.startsWith('mcp__') || ev.toolName.startsWith('hindsight_')
              ? ev.toolName
              : `pi_${ev.toolName}`,
          summary: `${agent.name} 原生调用 ${ev.toolName}${ev.isError ? '（受限/失败）' : ''}`,
        });
        // Re-sync live campaign from disk when KP or PL writes/edits files via Pi's native write/edit/codemode tools!
        if ((ev.toolName === 'write' || ev.toolName === 'edit' || ev.toolName === 'codemode') && !ev.isError) {
          const fresh = this.host.loadCampaign(managed.projectId);
          this.host.broadcastCampaign(fresh);
        }
      }
      this.host.broadcastActivity(
        camp,
        agent.id,
        'thinking',
        '整理下一步决策...',
        managed.currentRunSteps.slice(-6),
        managed.activeChannelId
      );
    } else if (ev.type === 'auto_retry_start') {
      managed.currentRunSteps.push({
        label: `Pi 自动重试第 ${ev.attempt}/${ev.maxAttempts} 次（${ev.errorMessage.slice(0, 40)}）`,
        done: false,
      });
      this.pushLiveTraceEvent(managed, {
        kind: 'retry',
        isError: true,
        summary: `Pi 自动重试 ${ev.attempt}/${ev.maxAttempts}`,
        detail: ev.errorMessage.slice(0, 400),
      });
      this.host.broadcastActivity(
        camp,
        agent.id,
        'thinking',
        `Pi 自动重试 ${ev.attempt}/${ev.maxAttempts}...`,
        managed.currentRunSteps.slice(-6),
        managed.activeChannelId
      );
    } else if (ev.type === 'message_end') {
      const msg = (ev as { message?: { role?: string } }).message;
      if (msg?.role === 'assistant') {
        this.host.broadcastCampaign(camp);
      }
    } else if (ev.type === 'compaction_start') {
      const reasonLabel =
        ev.reason === 'overflow' ? '溢出' : ev.reason === 'manual' ? '手动' : '自动';
      managed.isCompacting = true;
      try {
        const usage = managed.session.getContextUsage();
        managed.compactionBeforeTokens =
          typeof usage?.tokens === 'number' && Number.isFinite(usage.tokens)
            ? Math.round(usage.tokens)
            : undefined;
      } catch {
        managed.compactionBeforeTokens = undefined;
      }
      managed.currentRunSteps.push({
        label: `Pi 正在执行上下文${reasonLabel}压缩...`,
        done: false,
      });
      this.pushLiveTraceEvent(managed, {
        kind: 'compaction',
        summary: `开始上下文${reasonLabel}压缩（${ev.reason}）`,
      });
      this.host.broadcastActivity(
        camp,
        agent.id,
        'thinking',
        `上下文${reasonLabel}压缩中...`,
        managed.currentRunSteps.slice(-6),
        managed.activeChannelId
      );
      this.host.broadcastCampaign(camp, {
        text: `🗜️ 「${agent.name}」上下文接近上限，正在执行${reasonLabel}压缩…`,
        targetTab: 'table',
      });
    } else if (ev.type === 'compaction_end') {
      const reasonLabel =
        ev.reason === 'overflow' ? '溢出' : ev.reason === 'manual' ? '手动' : '自动';
      managed.isCompacting = false;
      const pending = [...managed.currentRunSteps].reverse().find((s) => !s.done);
      if (pending) pending.done = true;

      const beforeTokens =
        typeof ev.result?.tokensBefore === 'number' && Number.isFinite(ev.result.tokensBefore)
          ? Math.round(ev.result.tokensBefore)
          : managed.compactionBeforeTokens;
      let afterTokens: number | undefined;
      try {
        const postUsage = managed.session.getContextUsage();
        if (typeof postUsage?.tokens === 'number' && Number.isFinite(postUsage.tokens)) {
          afterTokens = Math.round(postUsage.tokens);
        }
      } catch {
        // fallback below
      }
      if (afterTokens === undefined && ev.result?.summary) {
        afterTokens = Math.max(500, Math.round(ev.result.summary.length / 2.2));
      }

      const nowIso = new Date().toISOString();
      if (!ev.aborted && !ev.errorMessage) {
        managed.lastCompactionAt = nowIso;
        managed.lastCompactionBeforeTokens = beforeTokens;
        managed.lastCompactionAfterTokens = afterTokens;
      }

      this.pushLiveTraceEvent(managed, {
        kind: 'compaction',
        isError: Boolean(ev.errorMessage || ev.aborted),
        summary: ev.errorMessage
          ? `上下文压缩失败：${ev.errorMessage.slice(0, 80)}`
          : ev.aborted
            ? '上下文压缩已中止'
            : `上下文${reasonLabel}压缩完成${
                beforeTokens !== undefined && afterTokens !== undefined
                  ? `（${formatCompactTokens(beforeTokens)} → ${formatCompactTokens(afterTokens)}）`
                  : ''
              }`,
        detail: ev.result?.summary?.slice(0, 600),
      });

      // Emit an in-game system message in the active channel (zero private summary leakage!)
      const fresh = this.host.loadCampaign(managed.projectId);
      const targetChannelId = fresh.channels.some((c) => c.id === managed.activeChannelId)
        ? managed.activeChannelId
        : 'main';
      let compactionCount = 1;
      let totalHistoryTurns = 0;
      let preCompactionTurns = 0;
      try {
        const branchEntries = managed.session.sessionManager.getBranch();
        compactionCount = Math.max(
          1,
          branchEntries.filter((e) => e.type === 'compaction').length
        );
        const histStats = buildAgentHistoryTurns(branchEntries);
        totalHistoryTurns = histStats.turns.length;
        preCompactionTurns = histStats.preCompactionTurns;
      } catch {
        compactionCount = 1;
      }

      // Inject a self-scoped post-compaction history pointer into THIS agent's session (non-triggering)
      // so the agent knows its full pre-compaction transcript is intact and directly searchable/readable!
      if (!ev.errorMessage && !ev.aborted) {
        const historyHint = [
          `[个人完整历史档案索引 · 上下文已压缩但原文完整保留]`,
          `你刚刚完成了第 ${compactionCount} 次上下文${reasonLabel}压缩；压缩前的完整对话与工具记录**全部永久保留**在你的个人会话档案中（当前共 ${totalHistoryTurns} 条记录${
            preCompactionTurns > 0 ? `，其中本次压缩前 ${preCompactionTurns} 条` : ''
          }）。`,
          `当你需要核对被压缩前的某句原话、具体数字、线索细节或前团约定时，请直接调用只读工具 \`search_my_history(query, scope="before_compaction")\` 检索编号，再调用 \`read_my_history(aroundIndex=<编号>)\` 精读原文。`,
        ].join('\n');
        void managed.session
          .sendCustomMessage(
            {
              customType: 'trpg_compaction_history_hint',
              content: historyHint,
              display: true,
              details: {
                compactionCount,
                totalHistoryTurns,
                preCompactionTurns,
                compactedAt: nowIso,
              },
            },
            { triggerTurn: false }
          )
          .catch(() => {});
      }

      let sysBody: string;
      let noticeText: string;
      if (ev.errorMessage || ev.aborted) {
        const failDetail = ev.aborted
          ? '已被中止'
          : ev.errorMessage?.slice(0, 120) || '未知错误';
        sysBody = `「${agent.name}」的上下文${reasonLabel}压缩未完成（${failDetail}）。`;
        noticeText = `⚠️ 「${agent.name}」上下文压缩未完成`;
      } else {
        const rangeText =
          beforeTokens !== undefined && afterTokens !== undefined
            ? `：上下文由 **${formatCompactTokens(beforeTokens)}** 压缩至 **${formatCompactTokens(afterTokens)}** tokens${
                beforeTokens > 0 && afterTokens < beforeTokens
                  ? `（释放 ${Math.round(((beforeTokens - afterTokens) / beforeTokens) * 100)}%）`
                  : ''
              }`
            : beforeTokens !== undefined
              ? `（压缩前 **${formatCompactTokens(beforeTokens)}** tokens）`
              : '';
        const archiveNote =
          totalHistoryTurns > 0
            ? `完整历史原文（共 ${totalHistoryTurns} 条）永久保留，该成员可随时自主检索回读压缩前内容；`
            : '完整历史原文永久保留，该成员可随时自主检索回读；';
        sysBody = `「${agent.name}」已完成第 ${compactionCount} 次上下文${reasonLabel}压缩${rangeText}。${archiveNote}稳定前缀（AGENTS.md / RULES.md）与 Hindsight 长期记忆保持完整。`;
        noticeText = `🗜️ 「${agent.name}」已完成上下文${reasonLabel}压缩`;
      }

      const sysMsg: TableMessage = {
        id: `sys-compact-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        channel: targetChannelId,
        authorId: 'system-context-compaction',
        authorName: '系统提示',
        authorKind: 'system',
        roleHint: '上下文压缩',
        timestamp: nowTime(),
        body: sysBody,
      };
      fresh.tableMessages.push(sysMsg);
      this.host.saveCampaign(managed.projectId, fresh);
      this.host.broadcastCampaign(fresh, {
        text: noticeText,
        targetTab: 'table',
      });
    } else if (ev.type === 'agent_end') {
      this.finishAgentTextStream(managed);
    } else if (ev.type === 'agent_settled') {
      this.finishAgentTextStream(managed);
      managed.activeToolName = null;
      this.pushLiveTraceEvent(managed, {
        kind: 'settled',
        summary: ev.aborted ? 'Pi 回合已中止' : 'Pi 回合完成并落盘',
        detail: `session=${managed.session.sessionId.slice(0, 8)}, messages=${managed.session.messages.length}`,
      });
      const fresh = this.host.loadCampaign(managed.projectId);
      const liveAgent = fresh.agents.find((a) => a.id === managed.agentId);
      if (liveAgent) {
        liveAgent.sessionCheckpoint = `pi:${managed.session.sessionId.slice(0, 8)} · ${managed.session.messages.length} msgs`;
        liveAgent.activityState = 'idle';
        liveAgent.activityChannelId = undefined;
        liveAgent.activitySteps = undefined;
        liveAgent.activityStartedAt = undefined;
        liveAgent.status =
          liveAgent.kind === 'kp' ? '待命中 · Pi 会话常驻' : '待命 · Pi 会话常驻';
        this.host.saveCampaign(managed.projectId, fresh);
        this.host.broadcastCampaign(fresh);
      }
    }
  }

  /**
   * Resolves a chat image attachment (`/assets/uploads/...` or project-relative path)
   * into a native Pi `ImageContent` block (raster png/jpeg/webp/gif up to 6MB) + relPath hint.
   */
  private resolveMessageImageAttachment(
    store: ProjectStore,
    img: { url: string; name: string; mimeType?: string }
  ): { relPath?: string; base64?: string; mimeType?: string } {
    const rawUrl = (img.url || '').trim();
    if (!rawUrl) return {};
    let filePath: string | undefined;
    let relPath: string | undefined;
    if (rawUrl.startsWith('/assets/uploads/')) {
      const fname = path.basename(decodeURIComponent(rawUrl.slice('/assets/uploads/'.length)));
      relPath = `assets/uploads/${fname}`;
      const candidate = path.join(store.projectDir, 'assets', 'uploads', fname);
      if (fs.existsSync(candidate)) filePath = candidate;
    } else if (rawUrl.startsWith('/assets/')) {
      const cleaned = decodeURIComponent(rawUrl.slice('/assets/'.length)).replace(/\.\./g, '');
      relPath = `assets/${cleaned}`;
      const candidate = path.join(store.projectDir, 'assets', cleaned);
      if (fs.existsSync(candidate)) filePath = candidate;
    }
    if (!filePath) return { relPath };

    const ext = path.extname(filePath).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
    };
    const mimeType = mimeMap[ext] || (img.mimeType && img.mimeType.startsWith('image/') ? img.mimeType : undefined);
    if (!mimeType || mimeType === 'image/svg+xml') return { relPath };
    try {
      const buf = fs.readFileSync(filePath);
      if (buf.byteLength <= 6 * 1024 * 1024) {
        return { relPath, base64: buf.toString('base64'), mimeType };
      }
    } catch {
      // ignore read failure
    }
    return { relPath };
  }

  /**
   * Builds a clean, pronoun-safe CustomMessage payload for an incoming table message
   * (perspective-anchored to `viewerAgentId` so AI sessions NEVER mistake the human player named "你" for themselves).
   */
  buildTableCustomMessageContent(
    camp: CampaignSnapshot,
    store: ProjectStore,
    ch: ChatChannel,
    msg: TableMessage,
    options?: { viewerAgentId?: string; wakeToRespond?: boolean }
  ): string | (TextContent | ImageContent)[] {
    const stickerImg = msg.sticker ? this.host.resolveStickerImage(store, msg.sticker) : undefined;
    const resolvedImages = (msg.images || []).map((img) => ({
      img,
      resolved: this.resolveMessageImageAttachment(store, img),
    }));
    const viewer = options?.viewerAgentId
      ? camp.agents.find((a) => a.id === options.viewerAgentId)
      : undefined;
    const membersList = ch.memberIds
      .map((id) => {
        const found = camp.agents.find((a) => a.id === id);
        return found ? formatAgentLabelForAi(found, viewer?.id) : id;
      })
      .join('、');
    const speakerLabel = formatMessageAuthorForAi(camp, msg, viewer?.id);
    const pendingRollMeta = msg.roll?.pending
      ? `\n[KP 待检定卡 · messageId=${msg.id} ｜ 角色：${msg.roll.actorName} ｜ 技能：${msg.roll.skill} ｜ 算式：${msg.roll.expression} ｜ 阈值：${msg.roll.target}${msg.roll.secret ? '（暗骰）' : ''} ｜ 说明：${msg.roll.reason}]`
      : '';
    const stickerMeta = msg.sticker
      ? `\n[附带表情包：「${msg.sticker.name}」${stickerImg?.caption ? `，画面描述：${stickerImg.caption}` : ''}]`
      : '';
    const imagesMeta =
      resolvedImages.length > 0
        ? `\n[附带图片（${resolvedImages.length} 张）：${resolvedImages
            .map(
              ({ img, resolved }) =>
                `「${img.name}」(${resolved.relPath ? `项目路径 ${resolved.relPath}，URL ${img.url}` : img.url})`
            )
            .join('、')}]`
        : '';
    const wakeDirective =
      options?.wakeToRespond && viewer
        ? viewer.kind === 'kp'
          ? `\n---\n[OOC 唤醒提示] 以上是「${speakerLabel}」刚在桌边群 \`${ch.id}\` 发来的消息（非戏内对白）。请严格以 **AI 主持人 KP（GM）** 的 OOC 身份决定是否调用 \`post_table_message(channelId="${ch.id}", ...)\` 回应或推舞台；严禁入戏成同伴或用戏内角色称呼喊玩家，无需发言则直接结束本轮。`
          : `\n---\n[OOC 唤醒提示] 以上是「${speakerLabel}」刚在桌边群 \`${ch.id}\` 发来的消息（非戏内对白，不是你发的）。请严格以 **AI 玩家「${viewer.name}」** 的 OOC 桌友身份决定是否调用 \`post_table_message(channelId="${ch.id}", ...)\` 讨论——**切勿入「${viewer.boundPuppetName}」的戏，谈论角色一律用第三人称，勿用戏内称呼喊真人/队友**；无需发言则直接结束本轮。`
        : '';

    const emptyFallback =
      resolvedImages.length > 0 ? '（发送了图片）' : '（发送了一张表情包）';
    const textHeader = [
      `[桌边玩家群（OOC，非戏内） · 频道「${ch.name}」(channelId=${ch.id}, 类型=${ch.kind}) · 模组沙盘：${camp.currentLocation} / 戏内 ${camp.currentTime} / 时钟 ${camp.clockProgress}/6]`,
      `本频道玩家：${membersList}`,
      `发言玩家：${speakerLabel}`,
      `发言内容：${msg.body || emptyFallback}${pendingRollMeta}${stickerMeta}${imagesMeta}${wakeDirective}`,
    ].join('\n');

    const imageBlocks: ImageContent[] = [];
    if (stickerImg?.base64 && stickerImg.mimeType) {
      imageBlocks.push({ type: 'image', data: stickerImg.base64, mimeType: stickerImg.mimeType });
    }
    for (const { resolved } of resolvedImages) {
      if (resolved.base64 && resolved.mimeType) {
        imageBlocks.push({ type: 'image', data: resolved.base64, mimeType: resolved.mimeType });
      }
    }

    return imageBlocks.length > 0
      ? [{ type: 'text', text: textHeader }, ...imageBlocks]
      : textHeader;
  }

  /**
   * Injects a table chat message into OTHER AI members of that channel via Pi's native `sendCustomMessage`.
   * Respects strict channel firewall: non-members never receive the message!
   */
  async injectTableMessageToPeers(
    projectId: string,
    msg: TableMessage,
    options: { triggerTurn?: boolean; targetAgentIds?: string[]; excludeAgentIds?: string[] } = {}
  ): Promise<void> {
    const camp = this.host.loadCampaign(projectId);
    const store = this.host.getStore(projectId);
    const ch = camp.channels.find((c) => c.id === msg.channel);
    if (!ch) return;

    const excludeSet = new Set(options.excludeAgentIds || []);

    const recipients = camp.agents.filter(
      (a) =>
        a.kind !== 'human_pl' &&
        a.id !== msg.authorId &&
        !excludeSet.has(a.id) &&
        ch.memberIds.includes(a.id) &&
        a.llmConfig.mode !== 'demo'
    );

    for (const ag of recipients) {
      const shouldTrigger =
        Boolean(options.triggerTurn) &&
        (!options.targetAgentIds || options.targetAgentIds.includes(ag.id));
      const content = this.buildTableCustomMessageContent(camp, store, ch, msg, {
        viewerAgentId: ag.id,
        wakeToRespond: shouldTrigger,
      });
      try {
        const managed = await this.getOrCreateSession(projectId, ag.id);
        managed.activeChannelId = ch.id;
        await managed.session.sendCustomMessage(
          {
            customType: 'trpg_table_message',
            content,
            display: true,
            details: {
              channelId: ch.id,
              channelName: ch.name,
              authorId: msg.authorId,
              authorName: msg.authorName,
              messageId: msg.id,
            },
          },
          shouldTrigger ? { triggerTurn: true, deliverAs: 'steer' } : { triggerTurn: false }
        );
      } catch {
        // Silent injection should never crash the sender's loop
      }
    }
  }

  /**
   * Injects a Stage performance or KP narration into AI agents' Pi sessions silently so they stay aware of the Stage.
   */
  async injectStageEventToAll(
    projectId: string,
    entry: StageEntry,
    excludeAgentId?: string
  ): Promise<void> {
    const camp = this.host.loadCampaign(projectId);

    const aiAgents = camp.agents.filter(
      (a) => a.kind !== 'human_pl' && a.id !== excludeAgentId && a.llmConfig.mode !== 'demo'
    );
    const hasSplitParty = Boolean(entry.presentPuppetIds && entry.presentPuppetIds.length > 0);
    for (const ag of aiAgents) {
      if (
        hasSplitParty &&
        ag.kind === 'ai_pl' &&
        ag.boundPuppetId &&
        !entry.presentPuppetIds!.includes(ag.boundPuppetId)
      ) {
        continue;
      }
      const speakerLabel = formatStageSpeakerForAi(camp, entry, ag);
      const content = [
        `[📺 戏内舞台文字直播（IC 虚构演出，非桌边发言） · 舞台地点：${entry.location} · 戏内时间 ${camp.currentTime}]`,
        `登场角色：${speakerLabel}`,
        `演出内容：`,
        entry.swipes[entry.activeSwipe],
        `（提示：以上为独立人偶模型在戏内舞台的扮演画面；你在桌边聊天室请始终保持 OOC ${ag.kind === 'kp' ? '主持人 KP' : `玩家「${ag.name}」`}视角，用第三人称讨论角色，勿入戏或套用戏内称呼。）`,
      ].join('\n');
      try {
        const managed = await this.getOrCreateSession(projectId, ag.id);
        await managed.session.sendCustomMessage(
          {
            customType: 'trpg_stage_event',
            content,
            display: true,
            details: { stageId: entry.id, speakerName: entry.speakerName },
          },
          { triggerTurn: false }
        );
      } catch {
        // ignore
      }
    }
  }

  /**
   * Notifies all AI agents when an existing Stage entry is revised (Swipe / Regenerate),
   * so OOC sessions stay aligned with the canonical Stage text.
   */
  async injectStageRevisionToAll(projectId: string, entry: StageEntry): Promise<void> {
    const camp = this.host.loadCampaign(projectId);
    const aiAgents = camp.agents.filter(
      (a) => a.kind !== 'human_pl' && a.llmConfig.mode !== 'demo'
    );
    const hasSplitParty = Boolean(entry.presentPuppetIds && entry.presentPuppetIds.length > 0);
    for (const ag of aiAgents) {
      if (
        hasSplitParty &&
        ag.kind === 'ai_pl' &&
        ag.boundPuppetId &&
        !entry.presentPuppetIds!.includes(ag.boundPuppetId)
      ) {
        continue;
      }
      const speakerLabel = formatStageSpeakerForAi(camp, entry, ag);
      const content = [
        `[📺 戏内舞台版本修订 · 舞台地点：${entry.location} · 戏内时间 ${camp.currentTime}]`,
        `剧目 stageId=${entry.id}（${speakerLabel}）已切换/重演为新的正式版本，后续讨论请以此版本为准：`,
        entry.swipes[entry.activeSwipe] || '',
      ].join('\n');
      try {
        const managed = await this.getOrCreateSession(projectId, ag.id);
        await managed.session.sendCustomMessage(
          {
            customType: 'trpg_stage_revision',
            content,
            display: true,
            details: {
              stageId: entry.id,
              speakerName: entry.speakerName,
              activeSwipe: entry.activeSwipe,
              revision: true,
            },
          },
          { triggerTurn: false }
        );
      } catch {
        // ignore
      }
    }
  }

  /**
   * Runs one full autonomous Pi AgentSession turn for `agentId` in `channelId`,
   * injecting the trigger prompt via `sendCustomMessage(..., { triggerTurn: true })`.
   * Includes automatic failover to the agent's fallback model if the primary provider errors.
   */
  async runAgentTurn(params: {
    projectId: string;
    agentId: string;
    channelId: string;
    customType: string;
    content: string | (TextContent | ImageContent)[];
    details?: Record<string, unknown>;
    forcePostIfUnposted?: boolean;
  }): Promise<{ postedMessageIds: string[]; failed: boolean; errorText?: string }> {
    const { projectId, agentId, channelId, customType, content, details, forcePostIfUnposted } = params;

    // Route ACP-enabled agents directly through AcpSessionHub + role-isolated TRPG MCP tools
    if (this.host.acpHub) {
      const initialCamp = this.host.loadCampaign(projectId);
      const initialAgent = initialCamp.agents.find((a) => a.id === agentId);
      if (initialAgent && shouldUseAcpForAgent(initialAgent, initialCamp)) {
        return this.runAgentTurnViaAcp(params, initialCamp, initialAgent);
      }
    }

    const managed = await this.getOrCreateSession(projectId, agentId);
    managed.activeChannelId = channelId;
    managed.currentRunTraces = [];
    managed.currentRunPostedMessageIds = [];
    managed.currentRunCalledTools = [];
    managed.currentRunMutatedPaths = [];
    managed.currentRunCheckBatchId = undefined;
    managed.currentRunPromptText =
      typeof content === 'string'
        ? content
        : (content.find((c) => c.type === 'text') as TextContent | undefined)?.text || '';
    managed.directorStack.clear();

    if (forcePostIfUnposted) {
      managed.directorStack.push(
        createForceToolDirector({
          toolName: 'post_table_message',
          label: '点名必回 · post_table_message',
          channelId,
          until: (turn) => turn.postedMessageIds.length > 0,
          reminder: `【Director 提醒】你刚被明确点名（频道 \`${channelId}\`），你的纯文本输出别人看不到。请立刻调用 \`post_table_message(channelId="${channelId}", body="...")\` 将回复正式发送到频道中。`,
          maxRetries: 1,
        })
      );
    }

    const executeOnce = async (): Promise<{ ok: boolean; errorMsg?: string; lastAssistantText: string }> => {
      try {
        await managed.session.sendCustomMessage(
          {
            customType,
            content,
            display: true,
            details: { channelId, ...(details || {}) },
          },
          { triggerTurn: true, deliverAs: 'followUp' }
        );
        await managed.session.waitForIdle();
      } finally {
        this.finishAgentTextStream(managed);
      }

      const lastAsst = [...managed.session.messages]
        .reverse()
        .find((m) => m.role === 'assistant') as
        | {
            role: 'assistant';
            stopReason?: string;
            errorMessage?: string;
            content?: Array<{ type: string; text?: string }>;
          }
        | undefined;

      const text = (lastAsst?.content || [])
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text || '')
        .join('\n')
        .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
        .trim();

      if (lastAsst?.stopReason === 'error') {
        return { ok: false, errorMsg: lastAsst.errorMessage || '模型返回错误', lastAssistantText: text };
      }
      return { ok: true, lastAssistantText: text };
    };

    let res = await executeOnce();

    // Automatic graceful failover to fallback model if primary provider errored
    if (!res.ok && managed.fallbackModelKey) {
      const fbModel = managed.modelRuntime.getModel(
        managed.fallbackModelKey.provider,
        managed.fallbackModelKey.id
      );
      if (fbModel) {
        const camp = this.host.loadCampaign(projectId);
        this.host.broadcastActivity(
          camp,
          agentId,
          'thinking',
          `主模型异常，自动切换备用模型 ${fbModel.id}...`,
          [
            ...managed.currentRunSteps.slice(-4),
            { label: `主模型报错，切至备用模型 ${fbModel.id} 重试`, done: false },
          ],
          channelId
        );
        await managed.session.setModel(fbModel);
        managed.currentRunTraces.push({
          tool: 'model_fallback',
          summary: `主模型异常（${res.errorMsg?.slice(0, 50) || 'timeout'}），已切换备用模型 ${fbModel.id}`,
        });
        res = await executeOnce();
        // Restore primary model for future turns
        const primaryModel = managed.modelRuntime.getModel(
          managed.primaryModelKey.provider,
          managed.primaryModelKey.id
        );
        if (primaryModel) {
          await managed.session.setModel(primaryModel).catch(() => {});
        }
      }
    }

    if (!res.ok) {
      const camp = this.host.loadCampaign(projectId);
      const ag = camp.agents.find((a) => a.id === agentId);
      const ch = camp.channels.find((c) => c.id === channelId) || camp.channels[0];
      const errId = `ooc-err-${Date.now()}`;
      if (ag) {
        ag.activityState = 'error';
        ag.activityChannelId = undefined;
        ag.activitySteps = undefined;
        ag.status = '模型调用异常';
        camp.tableMessages.push({
          id: errId,
          channel: ch.id,
          authorId: ag.id,
          authorName: ag.name,
          authorAvatarUrl: ag.avatarUrl,
          authorKind: ag.kind === 'kp' ? 'kp' : 'ai_pl',
          roleHint: ag.kind === 'kp' ? '主持人' : `控 ${ag.boundPuppetName}`,
          timestamp: nowTime(),
          isWhisper: ch.kind !== 'main',
          body: `【真实模型调用失败（Pi 自动重试已耗尽）】${ag.name} (${ag.llmConfig.model}) 报错：${res.errorMsg}。可点下方「手动重试」，或在「项目设置」配置备用模型。`,
          toolTrace: [{ tool: 'pi_session_error', summary: String(res.errorMsg).slice(0, 120) }],
          failed: true,
          retryContext: {
            promptText: typeof content === 'string' ? content : (content.find((c) => c.type === 'text') as TextContent | undefined)?.text || '',
            responderId: ag.id,
          },
        });
        this.host.saveCampaign(projectId, camp);
        this.host.broadcastCampaign(camp);
      }
      return { postedMessageIds: [errId], failed: true, errorText: res.errorMsg };
    }

    // Safety net ONLY when explicitly addressed (direct @mention / DM) and a weaker model answered in prose without calling `post_table_message`
    if (
      forcePostIfUnposted &&
      managed.currentRunPostedMessageIds.length === 0 &&
      res.lastAssistantText
    ) {
      const camp = this.host.loadCampaign(projectId);
      const ag = camp.agents.find((a) => a.id === agentId);
      const ch = camp.channels.find((c) => c.id === channelId) || camp.channels[0];
      if (ag) {
        const msgId = `ooc-pi-fb-${Date.now()}`;
        const cleanBody = res.lastAssistantText
          .replace(new RegExp(`^(?:\\*{1,2})?${ag.name}(?:\\s*[：:])\\s*(?:\\*{1,2})?\\s*`), '')
          .trim();
        if (cleanBody) {
          const msg: TableMessage = {
            id: msgId,
            channel: ch.id,
            authorId: ag.id,
            authorName: ag.name,
            authorAvatarUrl: ag.avatarUrl,
            authorKind: ag.kind === 'kp' ? 'kp' : 'ai_pl',
            roleHint:
              ch.kind === 'dm'
                ? '私聊回应'
                : ag.kind === 'kp'
                  ? '主持人'
                  : `控 ${ag.boundPuppetName}`,
            timestamp: nowTime(),
            isWhisper: ch.kind !== 'main',
            body: cleanBody,
            toolTrace:
              managed.currentRunTraces.length > 0 ? [...managed.currentRunTraces] : undefined,
            retryContext: {
              promptText: typeof content === 'string' ? content : (content.find((c) => c.type === 'text') as TextContent | undefined)?.text || '',
              responderId: ag.id,
            },
          };
          camp.tableMessages.push(msg);
          this.host.saveCampaign(projectId, camp);
          this.host.broadcastCampaign(camp);
          managed.currentRunPostedMessageIds.push(msgId);
          await this.injectTableMessageToPeers(projectId, msg, { triggerTurn: false });
        }
      }
    }

    // 点名却「什么都没发生」：没有发言、没有纯文本、也没调用任何会产生可见结果的工具。
    // 常见于免费模型空回复，或只读了历史就结束。以前玩家只能看着沉默，这里补一张可重试的失败卡。
    if (
      forcePostIfUnposted &&
      managed.currentRunPostedMessageIds.length === 0 &&
      !res.lastAssistantText &&
      !managed.currentRunCalledTools.some((t) => VISIBLE_OUTPUT_TOOLS.has(t))
    ) {
      const camp = this.host.loadCampaign(projectId);
      const ag = camp.agents.find((a) => a.id === agentId);
      const ch = camp.channels.find((c) => c.id === channelId) || camp.channels[0];
      if (ag && ch) {
        const msgId = `ooc-silent-${Date.now()}`;
        camp.tableMessages.push({
          id: msgId,
          channel: ch.id,
          authorId: ag.id,
          authorName: ag.name,
          authorAvatarUrl: ag.avatarUrl,
          authorKind: ag.kind === 'kp' ? 'kp' : 'ai_pl',
          roleHint: ag.kind === 'kp' ? '主持人' : `控 ${ag.boundPuppetName}`,
          timestamp: nowTime(),
          isWhisper: ch.kind !== 'main',
          body: `【本轮没有产出回复】${ag.name} 结束了思考，但模型没有返回任何可见内容（常见于免费模型空回复或上游限流）。可点下方「手动重试」，或在「项目设置」换一个模型。`,
          toolTrace: [
            {
              tool: 'pi_session_empty',
              summary: managed.currentRunCalledTools.length
                ? `仅调用了 ${managed.currentRunCalledTools.slice(0, 4).join('、')}`
                : '未调用任何工具，也没有文本输出',
            },
          ],
          failed: true,
          retryContext: {
            promptText: managed.currentRunPromptText,
            responderId: ag.id,
          },
        });
        this.host.saveCampaign(projectId, camp);
        this.host.broadcastCampaign(camp);
        managed.currentRunPostedMessageIds.push(msgId);
      }
    }

    const posted = [...managed.currentRunPostedMessageIds];
    managed.directorStack.clear();
    if (managed.pendingRewindCheckpointId) {
      const rewindCkptId = managed.pendingRewindCheckpointId;
      managed.pendingRewindCheckpointId = undefined;
      this.disposeAgent(projectId, agentId);
      try {
        this.host.getStore(projectId).restoreAgentPiSession(rewindCkptId, agentId);
      } catch {
        // Non-fatal fallback
      }
    }
    return { postedMessageIds: posted, failed: false };
  }

  /**
   * Executes one OOC agent turn (KP or AI PL) over ACP v1 via `AcpSessionHub` and
   * the per-session token-isolated Streamable HTTP / stdio-relay TRPG MCP bridge.
   */
  private async runAgentTurnViaAcp(
    params: {
      projectId: string;
      agentId: string;
      channelId: string;
      customType: string;
      content: string | (TextContent | ImageContent)[];
      details?: Record<string, unknown>;
      forcePostIfUnposted?: boolean;
    },
    camp: CampaignSnapshot,
    agent: PiAgentProfile
  ): Promise<{ postedMessageIds: string[]; failed: boolean; errorText?: string }> {
    const acpHub = this.host.acpHub!;
    const { projectId, agentId, channelId, content } = params;
    const store = this.host.getStore(projectId);
    const projectDir = store.getProjectDir();
    const acpConfig = resolveAgentAcpConfig(agent, camp);
    const mcpUrlBase = this.host.getMcpUrlBase?.() || 'http://127.0.0.1:3490';
    const participantKind: 'kp' | 'ai_pl' = agent.kind === 'kp' ? 'kp' : 'ai_pl';
    const bashEnabled = isAgentBashEnabled(agent, camp);

    const promptText =
      typeof content === 'string'
        ? content
        : content
            .filter((c): c is TextContent => c.type === 'text' && typeof c.text === 'string')
            .map((c) => c.text)
            .join('\n');

    const promptImages = Array.isArray(content)
      ? content
          .filter((c): c is ImageContent => c.type === 'image' && typeof c.data === 'string')
          .map((img) => ({
            mimeType: img.mimeType || 'image/png',
            dataBase64: img.data,
          }))
      : undefined;

    const acpShim = {
      activeChannelId: channelId,
      currentRunTraces: [] as ToolTraceStep[],
      currentRunPostedMessageIds: [] as string[],
      currentRunCalledTools: [] as string[],
      currentRunMutatedPaths: [] as string[],
      currentRunPromptText: promptText,
      currentRunCheckBatchId: undefined as string | undefined,
      pendingRewindCheckpointId: undefined as string | undefined,
      session: {
        sessionManager: {
          getBranch: () => [],
        },
      },
    };
    const shimRef = { current: acpShim as unknown as ManagedSession };

    const abortController = new AbortController();
    const acpChannelKey = `${projectId}:${channelId}`;
    let abortSet = this.activeAcpRuns.get(acpChannelKey);
    if (!abortSet) {
      abortSet = new Set();
      this.activeAcpRuns.set(acpChannelKey, abortSet);
    }
    abortSet.add(abortController);

    const rawTools = this.buildCustomTools(projectId, agent, shimRef);
    const mcpTools: TrpgMcpToolDefinition[] = rawTools
      .filter((t) => t.name !== 'search_my_history' && t.name !== 'read_my_history')
      .map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: JSON.parse(
          JSON.stringify(t.parameters ?? { type: 'object', properties: {} })
        ) as Record<string, unknown>,
        execute: async (args) => {
          acpShim.currentRunCalledTools.push(t.name);
          const execResult = await (
            t.execute as (
              id: string,
              toolParams: Record<string, unknown>,
              signal?: AbortSignal,
              onUpdate?: unknown,
              ctx?: unknown
            ) => Promise<{ content?: Array<{ type?: string; text?: string }>; isError?: boolean }>
          )(`acp-mcp-${Date.now().toString(36)}`, args, abortController.signal, undefined, undefined);

          const blocks = Array.isArray(execResult?.content)
            ? execResult.content
                .filter(
                  (b): b is { type: 'text'; text: string } =>
                    b?.type === 'text' && typeof b.text === 'string'
                )
                .map((b) => ({ type: 'text' as const, text: b.text }))
            : [];
          return {
            content: blocks.length > 0 ? blocks : [{ type: 'text' as const, text: 'OK' }],
            ...(execResult?.isError ? { isError: true } : {}),
          };
        },
      }));

    const ch = camp.channels.find((c) => c.id === channelId) || camp.channels[0];
    this.host.broadcastActivity(
      camp,
      agent.id,
      'thinking',
      `ACP (${acpConfig.command}) 推演中...`,
      [
        { label: `连接 ACP 智能体 (${acpConfig.command})`, done: true },
        { label: `挂载隔离领域 MCP 工具 (${mcpTools.length} 个)`, done: true },
        { label: `在频道「${ch?.name || channelId}」推演回应`, done: false },
      ],
      channelId
    );
    this.host.onAgentTraceEvent?.(projectId, agentId, {
      id: `acp-turn-start-${Date.now().toString(36)}`,
      timestamp: new Date().toISOString(),
      kind: 'turn_start',
      summary: `ACP 回合启动 (${acpConfig.command}${acpConfig.model ? ` · ${acpConfig.model}` : ''})`,
    });

    const streamId = `table-acp-${agent.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const speakerKind: 'kp' | 'ai_pl' = participantKind;
    let lastStreamText = '';
    let lastStreamSentAt = 0;
    let streamedAny = false;
    let lastThoughtTraceAt = 0;

    const emitTableStream = (fullText: string, done: boolean, delta?: string) => {
      if (!this.host.broadcastTextStream) return;
      const latestCamp = this.host.loadCampaign(projectId);
      this.host.broadcastTextStream(latestCamp, {
        streamType: 'table',
        streamId,
        channelId,
        speakerId: agent.id,
        speakerName: agent.name,
        speakerKind,
        speakerAvatarUrl: agent.avatarUrl,
        delta,
        fullText,
        done,
        timestamp: new Date().toISOString(),
      });
    };

    const fullPrompt = [
      promptText,
      `[ACP 频道提示] 你当前位于频道「${ch?.name || channelId}」(channelId=${channelId})，剧情时间 ${camp.currentTime}，地点「${camp.currentLocation}」。如需发言请优先调用 \`post_table_message(channelId="${channelId}", body="...")\`；若直接输出文本回复，系统也会在未调用发消息工具时自动发布到本频道。`,
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      let acpResult;
      try {
        acpResult = await acpHub.runParticipantPrompt({
          ctx: {
            projectId,
            projectDir,
            participantKind,
            participantId: agent.id,
            participantName: agent.name,
            agentProfile: agent,
            campaignLoader: () => this.host.loadCampaign(projectId),
            bashEnabled,
          },
          config: acpConfig,
          mcpUrlBase,
          tools: mcpTools,
          promptText: fullPrompt,
          images: promptImages,
          abortSignal: abortController.signal,
          onTextDelta: (delta, fullText) => {
            const cleaned = fullText.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
            if (!cleaned || cleaned === lastStreamText) return;
            const now = Date.now();
            if (now - lastStreamSentAt >= 40) {
              lastStreamSentAt = now;
              lastStreamText = cleaned;
              streamedAny = true;
              emitTableStream(cleaned, false, delta);
            }
          },
          onThoughtDelta: (_delta, fullThought) => {
            const now = Date.now();
            if (now - lastThoughtTraceAt < 180) return;
            lastThoughtTraceAt = now;
            this.host.onAgentTraceEvent?.(projectId, agentId, {
              id: `acp-think-${now.toString(36)}`,
              timestamp: new Date().toISOString(),
              kind: 'thinking',
              summary: fullThought.slice(-140).replace(/\s+/g, ' ').trim() || '思考中...',
              detail: fullThought.slice(-1200),
            });
          },
          onToolTrace: (step) => {
            this.host.onAgentTraceEvent?.(projectId, agentId, {
              id: `acp-tool-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
              timestamp: new Date().toISOString(),
              kind: 'tool_end',
              toolName: step.tool,
              summary: step.summary,
            });
            const exists = acpShim.currentRunTraces.some(
              (t) => t.tool === step.tool && t.summary === step.summary
            );
            if (!exists) {
              acpShim.currentRunTraces.push(step);
            }
          },
          onHostFileWritten: (absPath) => {
            const rel = resolveProjectRelativePosix(projectDir, projectDir, absPath);
            if (rel.ok && rel.relPosix) {
              acpShim.currentRunMutatedPaths.push(rel.relPosix);
              this.host.onAgentFileMutated?.(projectId, agentId, rel.relPosix);
            }
          },
        });
      } finally {
        if (streamedAny) {
          emitTableStream(lastStreamText, true);
        } else if (this.host.broadcastTextStream) {
          emitTableStream('', true);
        }
      }

      const finalText = acpResult.text
        .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
        .replace(new RegExp(`^(?:\\*{1,2})?${agent.name}(?:\\s*[：:])\\s*(?:\\*{1,2})?\\s*`), '')
        .trim();

      // If ACP agent didn't call `post_table_message` but returned non-empty text, publish it cleanly
      // (avoiding duplicate posting if `post_table_message` already posted in this turn).
      if (acpShim.currentRunPostedMessageIds.length === 0 && finalText) {
        const latestCamp = this.host.loadCampaign(projectId);
        const liveAgent = latestCamp.agents.find((a) => a.id === agentId);
        const liveCh = latestCamp.channels.find((c) => c.id === channelId) || latestCamp.channels[0];
        if (liveAgent && liveCh) {
          const msgId = `ooc-acp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
          const msg: TableMessage = {
            id: msgId,
            channel: liveCh.id,
            authorId: liveAgent.id,
            authorName: liveAgent.name,
            authorAvatarUrl: liveAgent.avatarUrl,
            authorKind: participantKind,
            roleHint:
              liveCh.kind === 'dm'
                ? '私聊回应'
                : liveAgent.kind === 'kp'
                  ? '主持人'
                  : `控 ${liveAgent.boundPuppetName}`,
            timestamp: nowTime(),
            isWhisper: liveCh.kind !== 'main',
            body: finalText,
            toolTrace:
              acpShim.currentRunTraces.length > 0 ? [...acpShim.currentRunTraces] : undefined,
            retryContext: {
              promptText,
              responderId: liveAgent.id,
            },
          };
          latestCamp.tableMessages.push(msg);
          liveAgent.activityState = 'idle';
          liveAgent.activityChannelId = undefined;
          liveAgent.activitySteps = undefined;
          liveAgent.activityStartedAt = undefined;
          liveAgent.status = `ACP · ${acpConfig.model || acpConfig.command}`;
          this.host.saveCampaign(projectId, latestCamp);
          this.host.broadcastCampaign(latestCamp);
          acpShim.currentRunPostedMessageIds.push(msgId);
          await this.injectTableMessageToPeers(projectId, msg, { triggerTurn: false });
        }
      } else {
        const latestCamp = this.host.loadCampaign(projectId);
        const liveAgent = latestCamp.agents.find((a) => a.id === agentId);
        if (liveAgent) {
          liveAgent.activityState = 'idle';
          liveAgent.activityChannelId = undefined;
          liveAgent.activitySteps = undefined;
          liveAgent.activityStartedAt = undefined;
          liveAgent.status = `ACP · ${acpConfig.model || acpConfig.command}`;
          this.host.saveCampaign(projectId, latestCamp);
          this.host.broadcastCampaign(latestCamp);
        }
      }

      this.host.onAgentTraceEvent?.(projectId, agentId, {
        id: `acp-settled-${Date.now().toString(36)}`,
        timestamp: new Date().toISOString(),
        kind: 'settled',
        summary: `ACP 回合完成 (${acpResult.stopReason})`,
      });

      if (acpShim.pendingRewindCheckpointId) {
        await acpHub.resetProjectSessions(projectId, projectDir);
      }

      return {
        postedMessageIds: [...acpShim.currentRunPostedMessageIds],
        failed: false,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const latestCamp = this.host.loadCampaign(projectId);
      const liveAgent = latestCamp.agents.find((a) => a.id === agentId);
      const liveCh = latestCamp.channels.find((c) => c.id === channelId) || latestCamp.channels[0];
      const errId = `ooc-acp-err-${Date.now()}`;
      if (liveAgent && liveCh) {
        liveAgent.activityState = 'error';
        liveAgent.activityChannelId = undefined;
        liveAgent.activitySteps = undefined;
        liveAgent.activityStartedAt = undefined;
        liveAgent.status = 'ACP 调用异常';
        latestCamp.tableMessages.push({
          id: errId,
          channel: liveCh.id,
          authorId: liveAgent.id,
          authorName: liveAgent.name,
          authorAvatarUrl: liveAgent.avatarUrl,
          authorKind: participantKind,
          roleHint: liveAgent.kind === 'kp' ? '主持人' : `控 ${liveAgent.boundPuppetName}`,
          timestamp: nowTime(),
          isWhisper: liveCh.kind !== 'main',
          body: `【ACP 智能体调用失败】${liveAgent.name} (${acpConfig.command}) 报错：${errMsg}。可点下方「手动重试」或在「项目设置」检查 ACP 命令配置。`,
          toolTrace: [{ tool: 'acp_session_error', summary: errMsg.slice(0, 140) }],
          failed: true,
          retryContext: {
            promptText,
            responderId: liveAgent.id,
          },
        });
        this.host.saveCampaign(projectId, latestCamp);
        this.host.broadcastCampaign(latestCamp);
      }
      this.host.onAgentTraceEvent?.(projectId, agentId, {
        id: `acp-err-${Date.now().toString(36)}`,
        timestamp: new Date().toISOString(),
        kind: 'settled',
        summary: `ACP 回合异常: ${errMsg.slice(0, 120)}`,
        isError: true,
      });
      return { postedMessageIds: [errId], failed: true, errorText: errMsg };
    } finally {
      abortSet.delete(abortController);
      if (abortSet.size === 0) {
        this.activeAcpRuns.delete(acpChannelKey);
      }
    }
  }
}
