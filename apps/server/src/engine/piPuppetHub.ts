import fs from 'node:fs';
import path from 'node:path';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import {
  resolvePuppetAcpConfig,
  shouldUseAcpForPuppet,
  type AcpSessionHub,
  type TrpgMcpToolDefinition,
} from '../acp';
import type { ProjectStore } from '../db/projectManager';
import type {
  CampaignSnapshot,
  LiveTextStreamEvent,
  LoreEntry,
  PuppetCard,
  StageEntry,
} from '../types';
import {
  loadPuppetStablePrefixFiles,
  type StablePrefixBundle,
} from './contextFiles';
import { DirectorStack } from './directorStack';
import { buildPuppetHindsightExtension } from './hindsightRag';
import { applyProviderRequestKnobs } from './llmParams';
import { resolveUpstreamModelLimits } from './upstreamModelLimits';
import {
  normalizeProviderBaseUrl,
  resolveModelProtocol,
  stripBaseUrlVersion,
} from './providerProtocol';
import { invokePuppetPerformance } from './puppetEngine';
import {
  createPuppetIcGuardDirector,
  type PuppetDirectorContext,
  type PuppetYieldTurn,
} from './sessionDirectors';
import { scanWorldInfo } from './sillytavern';
import { auditPuppetPerformance, selectSemanticLore } from './systemOne';

export interface PiPuppetHostCallbacks {
  getStore: (projectId?: string) => ProjectStore;
  loadCampaign: (projectId: string) => CampaignSnapshot;
  onStageStream?: (camp: CampaignSnapshot, event: LiveTextStreamEvent) => void;
  acpHub?: AcpSessionHub;
  getMcpUrlBase?: () => string;
}

function isPuppetPresentInStageEntry(entry: StageEntry, puppetId: string): boolean {
  if (!entry.presentPuppetIds || entry.presentPuppetIds.length === 0) return true;
  return entry.presentPuppetIds.includes(puppetId);
}

interface PuppetHookSnapshot {
  activeOutfitId: string;
  activeOutfitName: string;
  activeOutfitNote: string;
  hp: number;
  hpMax: number;
  cognition: number;
  cognitionMax: number;
  condition: string;
  inventory: string[];
  skills: Record<string, number>;
  currentLocation: string;
  currentTime: string;
  allowedLoreIds: string[];
}

interface ManagedPuppetSession {
  key: string;
  projectId: string;
  puppetId: string;
  configFingerprint: string;
  session: AgentSession;
  modelRuntime: ModelRuntime;
  modelRegistry: ModelRegistry;
  primaryModelKey: { provider: string; id: string };
  fallbackModelKey?: { provider: string; id: string };
  seenStageIds: Set<string>;
  lastHookState: PuppetHookSnapshot;
  recentToolCalls: string[];
  directorStack: DirectorStack<PuppetDirectorContext, PuppetYieldTurn, Record<string, unknown>>;
  guardrailRewrittenThisTurn: boolean;
  unsubscribe: () => void;
}

function resolvePuppetEndpoints(puppet: PuppetCard, camp: CampaignSnapshot) {
  const cfg = puppet.llmConfig;
  const primaryBaseUrlRaw = cfg?.baseUrl || camp.modelConfig.puppetBaseUrl || '';
  const usesGlobalPuppetUrl =
    !cfg?.baseUrl ||
    stripBaseUrlVersion(cfg.baseUrl).toLowerCase() ===
      stripBaseUrlVersion(camp.modelConfig.puppetBaseUrl || '').toLowerCase();
  const primaryApi = resolveModelProtocol(
    cfg?.api,
    primaryBaseUrlRaw,
    camp.modelConfig.providers,
    usesGlobalPuppetUrl ? camp.modelConfig.puppetApi : undefined
  );
  const primaryBaseUrl = normalizeProviderBaseUrl(primaryBaseUrlRaw, primaryApi);

  const fallbackBaseUrlRaw = camp.modelConfig.fallbackBaseUrl || '';
  const fallbackApi = resolveModelProtocol(
    camp.modelConfig.fallbackApi,
    fallbackBaseUrlRaw,
    camp.modelConfig.providers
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
  effort?: PuppetCard['llmConfig']['reasoningEffort']
): ThinkingLevel {
  if (!effort || effort === 'default') return 'off';
  if (effort === 'none') return 'off';
  if (effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high') {
    return effort;
  }
  return 'off';
}

function getAllowedLoreForPuppet(allLore: LoreEntry[], puppetId: string): LoreEntry[] {
  return allLore.filter((l) => {
    if (l.enabled === false) return false;
    if (l.layer === 'L4_kp_secret') return false;
    if (l.layer === 'L2_discovered' && !l.unlocked) return false;
    if (l.layer === 'L3_puppet' && l.ownerPuppetId !== puppetId) return false;
    return true;
  });
}

function captureHookSnapshot(puppet: PuppetCard, camp: CampaignSnapshot): PuppetHookSnapshot {
  const activeOutfit =
    puppet.outfits.find((o) => o.id === puppet.activeOutfitId) ?? puppet.outfits[0];
  const sp = puppet.stateProjection;
  const allowedLore = getAllowedLoreForPuppet(camp.lore, puppet.id);
  return {
    activeOutfitId: activeOutfit?.id || '',
    activeOutfitName: activeOutfit?.name || '默认常服',
    activeOutfitNote: activeOutfit?.visualPromptNote || '',
    hp: sp.hp,
    hpMax: sp.hpMax,
    cognition: sp.cognition,
    cognitionMax: sp.cognitionMax,
    condition: sp.condition || '',
    inventory: [...(sp.inventory || [])],
    skills: { ...(sp.skills || {}) },
    currentLocation: camp.currentLocation,
    currentTime: camp.currentTime,
    allowedLoreIds: allowedLore.map((l) => l.id).sort(),
  };
}

function diffHookSnapshots(
  prev: PuppetHookSnapshot,
  next: PuppetHookSnapshot,
  camp: CampaignSnapshot
): string[] {
  const changes: string[] = [];

  if (prev.activeOutfitId !== next.activeOutfitId) {
    changes.push(
      `服装造型切换：「${prev.activeOutfitName}」→「${next.activeOutfitName}」` +
        (next.activeOutfitNote ? `（外观描写锚点：${next.activeOutfitNote}）` : '')
    );
  }
  if (prev.currentLocation !== next.currentLocation) {
    changes.push(`所在场景移动：「${prev.currentLocation}」→「${next.currentLocation}」（时间 ${next.currentTime}）`);
  }
  if (prev.hp !== next.hp || prev.hpMax !== next.hpMax) {
    changes.push(`身体状态变化：体力 ${prev.hp}/${prev.hpMax} → ${next.hp}/${next.hpMax}（请通过体感、伤痛或喘息体现，严禁报数字）`);
  }
  if (prev.cognition !== next.cognition || prev.cognitionMax !== next.cognitionMax) {
    changes.push(
      `精神/认知波动：稳定度 ${prev.cognition}/${prev.cognitionMax} → ${next.cognition}/${next.cognitionMax}（请通过感官错位、心悸或警惕体现，严禁报数字）`
    );
  }
  if (prev.condition !== next.condition) {
    changes.push(`即时体感更新：${next.condition}`);
  }

  const prevInv = new Set(prev.inventory);
  const nextInv = new Set(next.inventory);
  const addedItems = next.inventory.filter((x) => !prevInv.has(x));
  const removedItems = prev.inventory.filter((x) => !nextInv.has(x));
  if (addedItems.length > 0) changes.push(`新获得随身物品：${addedItems.join('、')}`);
  if (removedItems.length > 0) changes.push(`失去/交出随身物品：${removedItems.join('、')}`);

  const skillDiffs: string[] = [];
  const allSkillKeys = new Set([...Object.keys(prev.skills), ...Object.keys(next.skills)]);
  for (const k of allSkillKeys) {
    if (prev.skills[k] !== next.skills[k]) {
      if (next.skills[k] === undefined) skillDiffs.push(`移除专长「${k}」`);
      else if (prev.skills[k] === undefined) skillDiffs.push(`新增专长「${k}」`);
      else skillDiffs.push(`专长「${k}」状态调整`);
    }
  }
  if (skillDiffs.length > 0) {
    changes.push(`角色专长与能力更新：${skillDiffs.join('、')}（戏内自然体现，不要说出数值）`);
  }

  const prevLore = new Set(prev.allowedLoreIds);
  const newlyUnlockedIds = next.allowedLoreIds.filter((id) => !prevLore.has(id));
  if (newlyUnlockedIds.length > 0) {
    const loreSummaries = newlyUnlockedIds
      .map((id) => camp.lore.find((l) => l.id === id))
      .filter((l): l is LoreEntry => Boolean(l))
      .map((l) => `《${l.title}》：${l.content.slice(0, 160)}`);
    if (loreSummaries.length > 0) {
      changes.push(`新浮现/获知的场景记忆与线索：\n  - ${loreSummaries.join('\n  - ')}`);
    }
  }

  return changes;
}

function computePuppetConfigFingerprint(
  puppet: PuppetCard,
  camp: CampaignSnapshot,
  stablePrefixFingerprint = ''
): string {
  const cfg = puppet.llmConfig;
  const endpoints = resolvePuppetEndpoints(puppet, camp);
  return JSON.stringify({
    stablePrefixFingerprint,
    liveEnabled: cfg?.liveEnabled || camp.modelConfig.puppetLiveEnabled,
    api: endpoints.primaryApi,
    baseUrl: endpoints.primaryBaseUrl,
    apiKey: cfg?.apiKey || camp.modelConfig.puppetApiKey,
    model: cfg?.model || camp.modelConfig.puppetModel,
    fallbackApi: endpoints.fallbackApi,
    fallbackBaseUrl: endpoints.fallbackBaseUrl,
    fallbackModel: camp.modelConfig.fallbackModel,
    maxTokens: cfg?.maxTokens,
    contextMaxChars: cfg?.contextMaxChars,
    temperature: cfg?.temperature,
    topP: cfg?.topP,
    presencePenalty: cfg?.presencePenalty,
    frequencyPenalty: cfg?.frequencyPenalty,
    reasoningEffort: cfg?.reasoningEffort,
    verbosity: cfg?.verbosity,
    enableThinking: cfg?.enableThinking,
    extraBodyJson: cfg?.extraBodyJson,
    name: puppet.name,
    description: puppet.description,
    personality: puppet.personality,
    actingContract: puppet.actingContract,
    hindsight: camp.modelConfig.hindsight || null,
  });
}

function sanitizeStageOutput(raw: string, puppetName: string): string {
  return raw
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
    .replace(new RegExp(`^(?:\\*{1,2})?${puppetName}(?:\\s*[：:])\\s*(?:\\*{1,2})?\\s*`), '')
    .trim();
}

/**
 * Pi-Native Puppet Zone Session Hub.
 *
 * Every Puppet (PC/NPC on Stage) runs as a persistent, tool-restricted `@earendil-works/pi-coding-agent` `AgentSession`:
 * - Persistent `.jsonl` session trees stored in `<project-dir>/puppets/.pi-sessions/<puppetId>/`
 * - ZERO filesystem / bash / edit tools (`noTools: 'builtin'`) — strictly isolated from `players/`, `table_messages`, and `L4_kp_secret`
 * - Equipped with 3 pure-IC read-only memory tools (`search_stage_history`, `read_stage_window`, `search_my_lore`)
 *   so puppets can freely explore historical Stage scenes and allowed world info on demand
 * - Reactive Listener Hook (`syncPuppetStateHooks`): diffs outfit, HP/cognition, condition, inventory, skills,
 *   location, and unlocked allowed lore, automatically injecting `puppet_state_update` CustomMessages whenever
 *   associated state mutates
 * - Live Stage Beat Injection (`injectStageBeat` + `catchUpStageBeats`): seamlessly streams KP narrations &
 *   co-star performances into each puppet's persistent session without duplication
 * - Integrated with System One semantic World Info selection (`selectSemanticLore`) and OOC/L4 guardrail (`auditPuppetPerformance`)
 */
export class PiPuppetHub {
  private sessions = new Map<string, ManagedPuppetSession>();
  private creating = new Map<string, Promise<ManagedPuppetSession>>();
  private acpSeenStageIds = new Map<string, Set<string>>();
  private host: PiPuppetHostCallbacks;

  constructor(host: PiPuppetHostCallbacks) {
    this.host = host;
  }

  private key(projectId: string, puppetId: string): string {
    return `${projectId}:${puppetId}`;
  }

  disposeProject(projectId: string): void {
    for (const [k, managed] of this.sessions.entries()) {
      if (managed.projectId === projectId) {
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
    for (const k of this.acpSeenStageIds.keys()) {
      if (k.startsWith(`${projectId}:`)) {
        this.acpSeenStageIds.delete(k);
      }
    }
    if (this.host.acpHub) {
      for (const s of this.host.acpHub.listActiveSessions()) {
        if (s.projectId === projectId && s.participantKind === 'puppet') {
          void this.host.acpHub.disposeParticipant(projectId, 'puppet', s.participantId);
        }
      }
    }
  }

  disposePuppet(projectId: string, puppetId: string): void {
    const k = this.key(projectId, puppetId);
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
    this.acpSeenStageIds.delete(k);
    if (this.host.acpHub) {
      void this.host.acpHub.disposeParticipant(projectId, 'puppet', puppetId);
    }
  }

  private buildPuppetSystemPrompt(puppet: PuppetCard, camp: CampaignSnapshot): string {
    const activeOutfit =
      puppet.outfits.find((o) => o.id === puppet.activeOutfitId) ?? puppet.outfits[0];
    const sp = puppet.stateProjection;
    return [
      `[Stage Contract · 人偶舞台区纯粹戏内演绎契约]`,
      `你只负责在《${camp.title}》（${camp.subtitle}）的舞台上扮演角色「${puppet.name}」（${puppet.titleLine}），绝不具备桌边玩家（OOC）视角。`,
      `表演契约：${puppet.actingContract}`,
      `认知红线：仅知晓 ${puppet.knowledgeScope.join('；')}。严禁出现骰子点数、检定术语、HP/SAN 数值、系统提示、模型名称或未解锁的幕后真相。`,
      ``,
      `[角色档案]`,
      `人物描述：${puppet.description}`,
      `性格底色：${puppet.personality}`,
      `开场情境：${puppet.scenario}`,
      `初始服装：「${activeOutfit?.name || '默认常服'}」${activeOutfit?.visualPromptNote ? `（${activeOutfit.visualPromptNote}）` : ''}`,
      `随身物品：${sp.inventory.join('、') || '无'}`,
      ``,
      `[记忆检索与演绎规则]`,
      `1. 你拥有持久化舞台记忆，旁白、同场角色的演出，以及你的换装/状态/线索变更都会自动注入到你的上下文里。`,
      `2. 当你想回溯更早发生的舞台细节、某句说过的话，或回忆你已知的背景/记忆条目时，可以随时调用 \`search_stage_history\`、\`read_stage_window\` 或 \`search_my_lore\` 自主查阅，查阅完毕后再直接输出戏内演绎文本。`,
      `3. 你的最终输出必须是纯中文第三人称文学叙事与角色戏内对白（120~240 字），自然融入当前服装与环境感官细节，不要在开头加「${puppet.name}：」前缀，不要输出任何旁白解释或 OOC 注释。`,
    ].join('\n');
  }

  private buildPuppetMemoryTools(
    projectId: string,
    puppetId: string,
    managedRef: { current?: ManagedPuppetSession }
  ): ToolDefinition[] {
    const record = (name: string) => {
      if (managedRef.current && !managedRef.current.recentToolCalls.includes(name)) {
        managedRef.current.recentToolCalls.push(name);
      }
    };

    return [
      defineTool({
        name: 'search_stage_history',
        label: '检索舞台历史剧情',
        description:
          '按关键词、角色名或地点搜索本场所有已发生的舞台区演出与旁白记录，返回匹配片段及其序号，便于回忆早期剧情细节。',
        promptSnippet: 'search_stage_history: 按关键词检索更早的舞台演出与旁白历史',
        parameters: Type.Object({
          query: Type.String({ description: '要回忆的关键词、物品名、人物名或地点' }),
          limit: Type.Optional(Type.Number({ description: '最多返回条数，默认 6' })),
        }),
        execute: async (_id, params) => {
          record('search_stage_history');
          const camp = this.host.loadCampaign(projectId);
          const q = params.query.trim().toLowerCase();
          const limit = Math.max(1, Math.min(15, Math.round(params.limit || 6)));
          const matches = camp.stageEntries
            .map((e, idx) => ({ e, idx, text: e.swipes[e.activeSwipe] || '' }))
            .filter(({ e, text }) => {
              if (!isPuppetPresentInStageEntry(e, puppetId)) return false;
              if (!q) return true;
              const hay = `${e.speakerName} ${e.location} ${e.outfitName || ''} ${text}`.toLowerCase();
              return hay.includes(q);
            })
            .slice(-limit);

          if (matches.length === 0) {
            return {
              content: [{ type: 'text', text: `舞台历史中未找到包含「${params.query}」的记录（当前共 ${camp.stageEntries.length} 条）。` }],
              details: { count: 0 } as Record<string, unknown>,
            };
          }

          const out = matches
            .map(
              ({ e, idx, text }) =>
                `[#${idx} · ${e.timestamp} · ${e.location}] ${e.speakerName}${e.outfitName ? ` (${e.outfitName})` : ''}：\n${text}`
            )
            .join('\n\n---\n\n');
          return {
            content: [{ type: 'text', text: `共找到 ${matches.length} 条历史片段（舞台总条数 ${camp.stageEntries.length}）：\n\n${out}` }],
            details: { count: matches.length, total: camp.stageEntries.length } as Record<string, unknown>,
          };
        },
      }),

      defineTool({
        name: 'read_stage_window',
        label: '按序号翻阅舞台片段',
        description:
          '按起始序号读取舞台区历史演出窗口（0 表示开场第一幕），用于查看某一段完整的前后文。',
        promptSnippet: 'read_stage_window: 按序号范围翻阅舞台历史前后文',
        parameters: Type.Object({
          fromIndex: Type.Number({ description: '起始序号（0 为开场第一幕）' }),
          count: Type.Optional(Type.Number({ description: '连续读取条数，默认 5，最大 12' })),
        }),
        execute: async (_id, params) => {
          record('read_stage_window');
          const camp = this.host.loadCampaign(projectId);
          const visibleEntries = camp.stageEntries.filter((e) =>
            isPuppetPresentInStageEntry(e, puppetId)
          );
          const start = Math.max(0, Math.floor(params.fromIndex));
          const count = Math.max(1, Math.min(12, Math.round(params.count || 5)));
          const slice = visibleEntries.slice(start, start + count);
          if (slice.length === 0) {
            return {
              content: [{ type: 'text', text: `序号 ${start} 超出范围（当前舞台共有 0~${Math.max(0, visibleEntries.length - 1)} 条你亲历的记录）。` }],
              details: { count: 0 } as Record<string, unknown>,
            };
          }
          const out = slice
            .map(
              (e, offset) =>
                `[#${start + offset} · ${e.timestamp} · ${e.location}] ${e.speakerName}${e.outfitName ? ` (${e.outfitName})` : ''}：\n${e.swipes[e.activeSwipe] || ''}`
            )
            .join('\n\n---\n\n');
          return {
            content: [{ type: 'text', text: out }],
            details: { start, count: slice.length, total: visibleEntries.length } as Record<string, unknown>,
          };
        },
      }),

      defineTool({
        name: 'search_my_lore',
        label: '回忆已知世界观与个人记忆',
        description:
          '检索或列出你当前被允许知晓的背景设定（公开规则 L1、已发现线索 L2 与你自己的私有记忆 L3）。绝不包含未解锁线索或他人秘密。',
        promptSnippet: 'search_my_lore: 查阅自己已知的公开设定、已发现线索和个人私有记忆',
        parameters: Type.Object({
          query: Type.Optional(Type.String({ description: '可选关键词；留空则列出全部你已知的记忆条目' })),
        }),
        execute: async (_id, params) => {
          record('search_my_lore');
          const camp = this.host.loadCampaign(projectId);
          const allowed = getAllowedLoreForPuppet(camp.lore, puppetId);
          const q = (params.query || '').trim().toLowerCase();
          const matched = q
            ? allowed.filter((l) =>
                `${l.title} ${l.keys.join(' ')} ${l.content}`.toLowerCase().includes(q)
              )
            : allowed;

          if (matched.length === 0) {
            return {
              content: [{ type: 'text', text: q ? `在你的已知记忆中未找到与「${params.query}」相关的内容。` : '当前暂无额外记忆条目。' }],
              details: { count: 0 } as Record<string, unknown>,
            };
          }

          const out = matched
            .map((l) => `• [${l.layer}] 《${l.title}》\n  ${l.content}`)
            .join('\n\n');
          return {
            content: [{ type: 'text', text: out }],
            details: { count: matched.length } as Record<string, unknown>,
          };
        },
      }),
    ];
  }

  private async getOrCreateSession(
    projectId: string,
    puppet: PuppetCard,
    camp: CampaignSnapshot
  ): Promise<ManagedPuppetSession> {
    const k = this.key(projectId, puppet.id);
    const store = this.host.getStore(projectId);
    const prefix = loadPuppetStablePrefixFiles(store.getProjectDir(), puppet, camp);
    const fp = computePuppetConfigFingerprint(puppet, camp, prefix.fingerprint);
    const existing = this.sessions.get(k);
    if (existing && existing.configFingerprint === fp) {
      return existing;
    }
    if (existing) {
      this.disposePuppet(projectId, puppet.id);
    }

    const inflight = this.creating.get(k);
    if (inflight) return inflight;

    const promise = this.createManagedSession(projectId, puppet, camp, fp, prefix);
    this.creating.set(k, promise);
    try {
      const managed = await promise;
      this.sessions.set(k, managed);
      return managed;
    } finally {
      this.creating.delete(k);
    }
  }

  private async createManagedSession(
    projectId: string,
    puppet: PuppetCard,
    camp: CampaignSnapshot,
    configFingerprint: string,
    stablePrefix: StablePrefixBundle
  ): Promise<ManagedPuppetSession> {
    const store = this.host.getStore(projectId);
    const sessionDir = path.join(store.getProjectDir(), 'puppets', '.pi-sessions', puppet.id);
    const agentDir = path.join(sessionDir, '.pi-agent');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const cfg = puppet.llmConfig;
    const {
      primaryApi,
      primaryBaseUrl,
      fallbackApi,
      fallbackBaseUrl: fbBase,
    } = resolvePuppetEndpoints(puppet, camp);
    const primaryApiKey = cfg?.apiKey || camp.modelConfig.puppetApiKey || 'no-key';
    const primaryModelId = cfg?.model || camp.modelConfig.puppetModel || '';

    const modelRuntime = await ModelRuntime.create({
      allowModelNetwork: false,
      refreshOnCreate: false,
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
    const primaryProviderId = `tttrpge-puppet-${puppet.id}`;

    modelRegistry.registerProvider(primaryProviderId, {
      baseUrl: primaryBaseUrl,
      apiKey: primaryApiKey,
      api: primaryApi,
      models: [
        {
          id: primaryModelId,
          name: `${puppet.name} (${primaryModelId})`,
          api: primaryApi,
          reasoning: cfg?.enableThinking === 'on' || (cfg?.reasoningEffort !== undefined && cfg.reasoningEffort !== 'default' && cfg.reasoningEffort !== 'none'),
          input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: primaryLimits.piContextWindow,
          maxTokens: primaryLimits.piMaxTokens,
          samplingParams: {
            temperature: cfg?.temperature ?? 0.8,
            ...(typeof cfg?.topP === 'number' ? { topP: cfg.topP } : {}),
          },
        },
      ],
    });

    const fbModelId = (camp.modelConfig.fallbackModel || '').trim();
    const fbApiKey = camp.modelConfig.fallbackApiKey || 'no-key';
    let fallbackModelKey: { provider: string; id: string } | undefined;
    if (
      fbBase &&
      fbModelId &&
      (fbBase !== primaryBaseUrl || fbModelId !== primaryModelId || fallbackApi !== primaryApi)
    ) {
      const fbLimits = await resolveUpstreamModelLimits({
        modelId: fbModelId,
        baseUrl: fbBase,
        apiKey: fbApiKey,
        api: fallbackApi,
        knobs: cfg,
        modelRuntime,
      });
      const fbPid = `tttrpge-puppet-fb-${puppet.id}`;
      modelRegistry.registerProvider(fbPid, {
        baseUrl: fbBase,
        apiKey: fbApiKey,
        api: fallbackApi,
        models: [
          {
            id: fbModelId,
            name: `${puppet.name} Fallback (${fbModelId})`,
            api: fallbackApi,
            reasoning: false,
            input: ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: fbLimits.piContextWindow,
            maxTokens: fbLimits.piMaxTokens,
            samplingParams: { temperature: cfg?.temperature ?? 0.8 },
          },
        ],
      });
      fallbackModelKey = { provider: fbPid, id: fbModelId };
    }

    const primaryModel = modelRuntime.getModel(primaryProviderId, primaryModelId);
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: true },
      retry: { enabled: true, maxRetries: 2, baseDelayMs: 1500 },
    });

    const managedRef: { current?: ManagedPuppetSession } = {};
    const customTools = this.buildPuppetMemoryTools(projectId, puppet.id, managedRef);
    const hindsightExt = buildPuppetHindsightExtension({
      cwd: sessionDir,
      agentDir,
      camp,
      puppet,
    });

    const resourceLoader = new DefaultResourceLoader({
      cwd: sessionDir,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: stablePrefix.systemPromptFile.content,
      agentsFilesOverride: () => ({
        agentsFiles: stablePrefix.agentsFiles.map((f) => ({
          path: f.absPath,
          content: f.content,
        })),
      }),
      extensionFactories: [
        ...(hindsightExt ? [hindsightExt.extensionFactory] : []),
        (pi) => {
          pi.on('before_provider_request', (event) => {
            const p = event.payload as Record<string, unknown> | undefined;
            if (!p || typeof p !== 'object') return;
            const activeApi = managedRef.current?.session.model?.api || primaryApi;
            applyProviderRequestKnobs(p, cfg, activeApi);
            if (managedRef.current && !managedRef.current.directorStack.isEmpty()) {
              managedRef.current.directorStack.prepareInference(p, { projectId });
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
            const rawText = (lastAsst?.content || [])
              .filter((c) => c.type === 'text' && typeof c.text === 'string')
              .map((c) => c.text || '')
              .join('\n');
            const draftText = sanitizeStageOutput(rawText, puppet.name);

            const res = await managed.directorStack.resolveYield(
              {
                puppetId: puppet.id,
                puppetName: puppet.name,
                draftText,
                markGuardrailRewritten: () => {
                  managed.guardrailRewrittenThisTurn = true;
                },
              },
              { projectId }
            );

            if (res.action === 'continue') {
              return {
                entries: res.reminder
                  ? [
                      {
                        type: 'custom_message' as const,
                        customType: res.customType || 'ic_guardrail_rewrite',
                        content: res.reminder,
                        display: true,
                        details: {
                          puppetId: puppet.id,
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
        },
      ],
    });
    await resourceLoader.reload();

    const sessionManager = SessionManager.continueRecent(sessionDir, sessionDir);
    const { session } = await createAgentSession({
      cwd: sessionDir,
      agentDir,
      modelRuntime,
      model: primaryModel,
      thinkingLevel: mapThinkingLevel(cfg?.reasoningEffort),
      noTools: 'builtin',
      customTools,
      resourceLoader,
      sessionManager,
      settingsManager,
    });

    // Always bind Pi extensions so `before_provider_request` & `agent_before_settle` (PuppetIcGuardDirector) fire!
    await session.bindExtensions({});

    // Strictly restrict active tools to the 3 read-only IC memory tools (+ read-only `hindsight_recall` when RAG is enabled)
    const allowedPuppetTools = [...customTools.map((t) => t.name)];
    if (hindsightExt && session.getAllTools().some((t) => t.name === 'hindsight_recall')) {
      allowedPuppetTools.push('hindsight_recall');
    }
    session.setActiveToolsByName(allowedPuppetTools);

    // Recover already-seen stageIds from persisted .jsonl so restarts never duplicate beats
    const seenStageIds = new Set<string>();
    for (const msg of session.messages as Array<{
      role?: string;
      customType?: string;
      details?: Record<string, unknown>;
    }>) {
      if (msg.role === 'custom' && msg.details) {
        if (typeof msg.details.stageId === 'string') {
          seenStageIds.add(msg.details.stageId);
        }
        if (Array.isArray(msg.details.includedStageIds)) {
          for (const id of msg.details.includedStageIds) {
            if (typeof id === 'string') seenStageIds.add(id);
          }
        }
      }
    }

    const managed: ManagedPuppetSession = {
      key: this.key(projectId, puppet.id),
      projectId,
      puppetId: puppet.id,
      configFingerprint,
      session,
      modelRuntime,
      modelRegistry,
      primaryModelKey: { provider: primaryProviderId, id: primaryModelId },
      fallbackModelKey,
      seenStageIds,
      lastHookState: captureHookSnapshot(puppet, camp),
      recentToolCalls: [],
      directorStack: new DirectorStack<
        PuppetDirectorContext,
        PuppetYieldTurn,
        Record<string, unknown>
      >(),
      guardrailRewrittenThisTurn: false,
      unsubscribe: () => {},
    };
    managedRef.current = managed;

    // One-time cold-start hydration of existing stage entries visible to this puppet when the .jsonl is brand-new
    if (session.messages.length === 0 && camp.stageEntries.length > 0) {
      const visibleEntries: StageEntry[] = [];
      for (const e of camp.stageEntries) {
        if (isPuppetPresentInStageEntry(e, puppet.id)) {
          visibleEntries.push(e);
        } else {
          managed.seenStageIds.add(e.id);
        }
      }
      if (visibleEntries.length > 0) {
        const priorText = visibleEntries
          .map(
            (e, idx) =>
              `[#${idx} · ${e.timestamp} · ${e.location}] ${e.speakerName}${e.outfitName ? ` (${e.outfitName})` : ''}：\n${e.swipes[e.activeSwipe]}`
          )
          .join('\n\n');
        const includedIds = visibleEntries.map((e) => e.id);
        await session.sendCustomMessage(
          {
            customType: 'puppet_session_bootstrap',
            content: `[开场舞台记忆初始化 · 仅首次注入一次，后续每幕自动流式同步]\n当前场景：${camp.currentLocation}（${camp.currentTime}）\n\n${priorText}`,
            display: true,
            details: { includedStageIds: includedIds },
          },
          { triggerTurn: false }
        );
        for (const id of includedIds) managed.seenStageIds.add(id);
      }
    }

    return managed;
  }

  /**
   * Catch up any Stage entries not yet seen by this puppet's persistent Pi session.
   */
  private async catchUpStageBeats(
    managed: ManagedPuppetSession,
    camp: CampaignSnapshot
  ): Promise<void> {
    const unseen: StageEntry[] = [];
    for (const e of camp.stageEntries) {
      if (managed.seenStageIds.has(e.id)) continue;
      if (!isPuppetPresentInStageEntry(e, managed.puppetId)) {
        // Strictly shield absent puppets from split-party stage beats they did not witness!
        managed.seenStageIds.add(e.id);
        continue;
      }
      unseen.push(e);
    }
    if (unseen.length === 0) return;

    if (unseen.length === 1) {
      const e = unseen[0];
      await managed.session.sendCustomMessage(
        {
          customType: 'stage_beat',
          content: `[舞台实时推进 · ${e.location} · 剧情时间 ${camp.currentTime}]\n${e.speakerName}${
            e.outfitName ? `（${e.outfitName}）` : ''
          }：\n${e.swipes[e.activeSwipe]}`,
          display: true,
          details: { stageId: e.id, speakerId: e.speakerId },
        },
        { triggerTurn: false }
      );
      managed.seenStageIds.add(e.id);
      return;
    }

    const combined = unseen
      .map(
        (e) =>
          `[${e.location} · 剧情时间 ${camp.currentTime}] ${e.speakerName}${e.outfitName ? `（${e.outfitName}）` : ''}：\n${e.swipes[e.activeSwipe]}`
      )
      .join('\n\n---\n\n');
    const ids = unseen.map((e) => e.id);
    await managed.session.sendCustomMessage(
      {
        customType: 'stage_beat',
        content: `[舞台同步 · 新增 ${unseen.length} 幕演出]\n${combined}`,
        display: true,
        details: { includedStageIds: ids },
      },
      { triggerTurn: false, deliverAs: 'nextTurn' }
    );
    for (const id of ids) managed.seenStageIds.add(id);
  }

  /**
   * Streams a newly published Stage entry to all active puppet sessions immediately.
   */
  async injectStageBeat(
    projectId: string,
    entry: StageEntry,
    excludePuppetId?: string
  ): Promise<void> {
    const liveCamp = this.host.loadCampaign(projectId);
    for (const managed of this.sessions.values()) {
      if (managed.projectId !== projectId) continue;
      if (managed.puppetId === excludePuppetId) {
        managed.seenStageIds.add(entry.id);
        continue;
      }
      if (!isPuppetPresentInStageEntry(entry, managed.puppetId)) {
        managed.seenStageIds.add(entry.id);
        continue;
      }
      if (managed.seenStageIds.has(entry.id)) continue;
      try {
        await managed.session.sendCustomMessage(
          {
            customType: 'stage_beat',
            content: `[舞台实时推进 · ${entry.location} · 剧情时间 ${liveCamp.currentTime}]\n${entry.speakerName}${
              entry.outfitName ? `（${entry.outfitName}）` : ''
            }：\n${entry.swipes[entry.activeSwipe]}`,
            display: true,
            details: { stageId: entry.id, speakerId: entry.speakerId },
          },
          { triggerTurn: false }
        );
        managed.seenStageIds.add(entry.id);
      } catch {
        // ignore background beat push failure; catchUpStageBeats will reconcile next turn
      }
    }
  }

  /**
   * Notifies all active puppet sessions when an existing Stage entry is revised
   * (via Swipe switching or Regenerate), so persistent IC memory reflects the canonical version.
   */
  async injectStageRevision(projectId: string, entry: StageEntry): Promise<void> {
    const liveCamp = this.host.loadCampaign(projectId);
    const activeText = entry.swipes[entry.activeSwipe] || '';
    for (const managed of this.sessions.values()) {
      if (managed.projectId !== projectId) continue;
      if (!isPuppetPresentInStageEntry(entry, managed.puppetId)) continue;
      managed.seenStageIds.add(entry.id);
      try {
        await managed.session.sendCustomMessage(
          {
            customType: 'stage_beat_revision',
            content: `[舞台剧目版本修订 · ${entry.location} · 剧情时间 ${liveCamp.currentTime}]\n以下剧目（stageId=${entry.id}）已切换/重演为新的正式版本，后续演出请严格以此版本为准：\n${entry.speakerName}${
              entry.outfitName ? `（${entry.outfitName}）` : ''
            }：\n${activeText}`,
            display: true,
            details: {
              stageId: entry.id,
              speakerId: entry.speakerId,
              activeSwipe: entry.activeSwipe,
              revision: true,
            },
          },
          { triggerTurn: false }
        );
      } catch {
        // ignore background revision push failure
      }
    }
  }

  /**
   * Reactive State Listener Hook:
   * Inspects every active puppet session against the latest CampaignSnapshot.
   * Whenever outfit, HP/cognition, condition, inventory, skills, location, or allowed lore changes,
   * automatically injects a `puppet_state_update` CustomMessage into that puppet's Pi session!
   */
  async syncPuppetStateHooks(projectId: string, camp: CampaignSnapshot): Promise<number> {
    let injectedCount = 0;
    for (const puppet of camp.puppets) {
      const managed = this.sessions.get(this.key(projectId, puppet.id));
      if (!managed) continue;
      const nextSnap = captureHookSnapshot(puppet, camp);
      const diffs = diffHookSnapshots(managed.lastHookState, nextSnap, camp);
      if (diffs.length === 0) continue;

      managed.lastHookState = nextSnap;
      try {
        await managed.session.sendCustomMessage(
          {
            customType: 'puppet_state_update',
            content: `[角色状态监听自动同步 · ${camp.currentLocation} ${camp.currentTime}]\n${diffs
              .map((d) => `- ${d}`)
              .join('\n')}`,
            display: true,
            details: { diffCount: diffs.length, syncedAt: new Date().toISOString() },
          },
          { triggerTurn: false }
        );
        injectedCount += 1;
      } catch {
        // ignore
      }
    }
    return injectedCount;
  }

  /**
   * Injects an IC-safe environmental / prop / board signal emitted by a right-hand custom widget
   * into active Puppet Pi sessions (strictly framed in-character, zero OOC or meta leakage).
   */
  async injectWidgetEvent(
    projectId: string,
    params: {
      widgetId: string;
      widgetTitle: string;
      action: string;
      summary: string;
      payload?: Record<string, unknown>;
      targetPuppetId?: string;
    }
  ): Promise<number> {
    let injectedCount = 0;
    for (const managed of this.sessions.values()) {
      if (managed.projectId !== projectId) continue;
      if (params.targetPuppetId && managed.puppetId !== params.targetPuppetId) continue;
      try {
        await managed.session.sendCustomMessage(
          {
            customType: 'widget_stage_event',
            content: `[场景道具与环境动态 · 来自「${params.widgetTitle}」]\n${params.summary}`,
            display: true,
            details: {
              widgetId: params.widgetId,
              action: params.action,
              payload: params.payload || {},
              injectedAt: new Date().toISOString(),
            },
          },
          { triggerTurn: false }
        );
        injectedCount += 1;
      } catch {
        // ignore individual session error
      }
    }
    return injectedCount;
  }

  /**
   * Executes one full Puppet performance turn inside its persistent Pi AgentSession.
   * Falls back to `invokePuppetPerformance` when live LLM is disabled (demo mode).
   */
  async performPuppetTurn(params: {
    projectId: string;
    puppet: PuppetCard;
    direction: string;
    camp: CampaignSnapshot;
  }): Promise<{
    swipes: string[];
    modelUsed: string;
    triggeredLoreIds: string[];
    outfitName?: string;
    toolsUsed?: string[];
    guardrailRewritten?: boolean;
  }> {
    const { projectId, puppet, direction, camp } = params;
    const activeOutfit =
      puppet.outfits.find((o) => o.id === puppet.activeOutfitId) ?? puppet.outfits[0];

    // Route ACP-enabled puppets through AcpSessionHub with strict puppet isolation (zero host FS/terminal, 3 read-only stage MCP tools)
    if (this.host.acpHub && shouldUseAcpForPuppet(puppet, camp)) {
      return this.performPuppetTurnViaAcp(params, activeOutfit);
    }

    const effectiveBaseUrl = puppet.llmConfig?.baseUrl || camp.modelConfig.puppetBaseUrl;
    const effectiveModel = puppet.llmConfig?.model || camp.modelConfig.puppetModel;
    const liveEnabled = puppet.llmConfig?.liveEnabled ?? camp.modelConfig.puppetLiveEnabled;

    if (!liveEnabled || !effectiveBaseUrl || !effectiveModel) {
      return invokePuppetPerformance({
        puppet,
        direction,
        allLore: camp.lore,
        recentStage: camp.stageEntries,
        modelConfig: camp.modelConfig,
      });
    }

    try {
      const managed = await this.getOrCreateSession(projectId, puppet, camp);

      // 1. Run reactive hook & catch up any unseen stage beats before acting
      await this.syncPuppetStateHooks(projectId, camp);
      await this.catchUpStageBeats(managed, camp);

      // 2. Hybrid World Info recall: classic SillyTavern keyword match + System One semantic selection
      const scanText = [
        ...camp.stageEntries.slice(-4).map((e) => e.swipes[e.activeSwipe] || ''),
        direction,
        activeOutfit?.visualPromptNote || '',
      ].join('\n');

      const keywordLore = scanWorldInfo({
        allLore: camp.lore,
        scanText,
        puppetId: puppet.id,
        includeKpSecret: false,
      });

      const semanticRes = await selectSemanticLore({
        campaign: camp,
        puppet,
        cueText: direction,
        recentStage: camp.stageEntries,
      }).catch(() => ({ lore: [] as LoreEntry[], engineUsed: 'off' }));

      const mergedLoreMap = new Map<string, LoreEntry>();
      for (const l of keywordLore) mergedLoreMap.set(l.id, l);
      for (const l of semanticRes.lore) mergedLoreMap.set(l.id, l);
      const triggeredLore = [...mergedLoreMap.values()];
      const triggeredLoreIds = triggeredLore.map((l) => l.id);

      const loreHintBlock =
        triggeredLore.length > 0
          ? `\n[本幕相关记忆浮现]\n${triggeredLore.map((l) => `• 《${l.title}》：${l.content}`).join('\n')}`
          : '';

      const cueContent = [
        `[导演提示 · 仅本轮生效]`,
        `当前穿着：「${activeOutfit?.name || '默认常服'}」${activeOutfit?.visualPromptNote ? `（${activeOutfit.visualPromptNote}）` : ''}`,
        `当前地点：${camp.currentLocation}（${camp.currentTime}） · 即时体感：${puppet.stateProjection.condition}`,
        loreHintBlock,
        direction.trim()
          ? `导演意图：${direction.trim()}`
          : `自由接戏：请承接刚刚舞台发生的一切，自然做出符合「${puppet.name}」性格的动作与对白。`,
        `（如需要回忆早期细节或个人记忆，可先调用 search_stage_history / read_stage_window / search_my_lore；随后请直接输出 120~240 字纯中文第三人称文学叙事与戏内台词，严禁 OOC。）`,
      ]
        .filter(Boolean)
        .join('\n');

      managed.recentToolCalls = [];

      const runPrompt = async (customType: string, content: string): Promise<{ ok: boolean; text: string; error?: string; modelId: string }> => {
        const streamId = `stage-stream-${puppet.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
        const speakerKind: 'pc' | 'npc' = puppet.roleType === 'npc' ? 'npc' : 'pc';
        const presentIds =
          camp.presentPuppetIds && camp.presentPuppetIds.length > 0
            ? [...camp.presentPuppetIds]
            : undefined;
        let accumulatedRaw = '';
        let lastSentText = '';
        let lastSentAt = 0;
        let streamedAny = false;

        const emitStream = (fullText: string, done: boolean, delta?: string) => {
          if (!this.host.onStageStream) return;
          this.host.onStageStream(camp, {
            streamType: 'stage',
            streamId,
            speakerId: puppet.id,
            speakerName: puppet.name,
            speakerKind,
            speakerAvatarUrl: puppet.avatarUrl,
            presentPuppetIds: presentIds,
            delta,
            fullText,
            done,
            timestamp: new Date().toISOString(),
          });
        };

        const unsubStream = this.host.onStageStream
          ? managed.session.subscribe((ev) => {
              if (ev.type !== 'message_update') return;
              const ame = ev.assistantMessageEvent;
              if (!ame) return;
              if (ame.type === 'text_start') {
                accumulatedRaw = '';
                return;
              }
              if (ame.type === 'text_delta' && ame.delta) {
                accumulatedRaw += ame.delta;
                const cleaned = sanitizeStageOutput(accumulatedRaw, puppet.name);
                if (!cleaned || cleaned === lastSentText) return;
                const now = Date.now();
                if (now - lastSentAt >= 40) {
                  lastSentAt = now;
                  lastSentText = cleaned;
                  streamedAny = true;
                  emitStream(cleaned, false, ame.delta);
                }
                return;
              }
              if (ame.type === 'text_end') {
                const rawEnd = ame.content || accumulatedRaw;
                const cleaned = sanitizeStageOutput(rawEnd, puppet.name);
                if (cleaned && cleaned !== lastSentText) {
                  lastSentAt = Date.now();
                  lastSentText = cleaned;
                  streamedAny = true;
                  emitStream(cleaned, false);
                }
              }
            })
          : null;

        try {
          await managed.session.sendCustomMessage(
            {
              customType,
              content,
              display: true,
              details: { puppetId: puppet.id, location: camp.currentLocation },
            },
            { triggerTurn: true, deliverAs: 'followUp' }
          );
          await managed.session.waitForIdle();
        } finally {
          unsubStream?.();
          if (streamedAny) {
            emitStream(lastSentText, true);
          }
        }

        const lastAsst = [...managed.session.messages]
          .reverse()
          .find((m) => m.role === 'assistant') as
          | {
              role: 'assistant';
              stopReason?: string;
              errorMessage?: string;
              model?: string;
              content?: Array<{ type: string; text?: string }>;
            }
          | undefined;

        const raw = (lastAsst?.content || [])
          .filter((c) => c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text || '')
          .join('\n');
        const cleaned = sanitizeStageOutput(raw, puppet.name);
        if (lastAsst?.stopReason === 'error') {
          return {
            ok: false,
            text: cleaned,
            error: lastAsst.errorMessage || '模型返回错误',
            modelId: lastAsst.model || effectiveModel,
          };
        }
        return {
          ok: Boolean(cleaned),
          text: cleaned,
          error: cleaned ? undefined : '模型返回空内容',
          modelId: lastAsst?.model || managed.session.model?.id || effectiveModel,
        };
      };

      // Mount composable PuppetIcGuardDirector on Pi's `agent_before_settle` before running the turn!
      managed.directorStack.clear();
      managed.guardrailRewrittenThisTurn = false;
      managed.directorStack.push(
        createPuppetIcGuardDirector({
          puppetName: puppet.name,
          auditDraft: (draftText) =>
            auditPuppetPerformance({
              campaign: camp,
              puppet,
              draftText,
            }),
          maxRetries: 1,
        })
      );

      let result = await runPrompt('director_cue', cueContent);

      // Automatic graceful failover to fallback model if primary fails
      if (!result.ok && managed.fallbackModelKey) {
        const fbModel = managed.modelRuntime.getModel(
          managed.fallbackModelKey.provider,
          managed.fallbackModelKey.id
        );
        if (fbModel) {
          await managed.session.setModel(fbModel);
          managed.directorStack.clear();
          managed.guardrailRewrittenThisTurn = false;
          managed.directorStack.push(
            createPuppetIcGuardDirector({
              puppetName: puppet.name,
              auditDraft: (draftText) =>
                auditPuppetPerformance({
                  campaign: camp,
                  puppet,
                  draftText,
                }),
              maxRetries: 1,
            })
          );
          result = await runPrompt('director_cue', cueContent);
          const primaryModel = managed.modelRuntime.getModel(
            managed.primaryModelKey.provider,
            managed.primaryModelKey.id
          );
          if (primaryModel) {
            await managed.session.setModel(primaryModel).catch(() => {});
          }
        }
      }
      managed.directorStack.clear();

      if (!result.ok) {
        return {
          swipes: [
            `【人偶 Pi 会话调用失败】无法从 ${effectiveBaseUrl} (${effectiveModel}) 获取「${puppet.name}」演出：${result.error}。\n可点击右下角「重演」手动重试，或在人偶配置里核对模型设置。`,
          ],
          modelUsed: `Error · ${effectiveModel}`,
          triggeredLoreIds,
          outfitName: activeOutfit?.name,
        };
      }

      const finalProse = result.text;
      const guardrailRewritten = managed.guardrailRewrittenThisTurn;

      const toolsSuffix =
        managed.recentToolCalls.length > 0 ? ` · 查阅:${managed.recentToolCalls.join('+')}` : '';
      return {
        swipes: [finalProse],
        modelUsed: `Pi Puppet · ${result.modelId}${toolsSuffix}`,
        triggeredLoreIds,
        outfitName: activeOutfit?.name,
        toolsUsed: [...managed.recentToolCalls],
        guardrailRewritten,
      };
    } catch (err) {
      return {
        swipes: [
          `【人偶 Pi 会话异常】「${puppet.name}」演出失败：${String(err)}。可点击「重演」手动重试。`,
        ],
        modelUsed: `Error · ${effectiveModel}`,
        triggeredLoreIds: [],
        outfitName: activeOutfit?.name,
      };
    }
  }

  /**
   * Executes one Stage IC puppet performance via ACP v1 (`participantKind: 'puppet'`),
   * strictly enforcing zero host FS/terminal access and exposing only the 3 read-only
   * stage memory MCP tools (`search_stage_history`, `read_stage_window`, `search_my_lore`).
   */
  private async performPuppetTurnViaAcp(
    params: {
      projectId: string;
      puppet: PuppetCard;
      direction: string;
      camp: CampaignSnapshot;
    },
    activeOutfit: PuppetCard['outfits'][number] | undefined
  ): Promise<{
    swipes: string[];
    modelUsed: string;
    triggeredLoreIds: string[];
    outfitName?: string;
    toolsUsed?: string[];
    guardrailRewritten?: boolean;
  }> {
    const acpHub = this.host.acpHub!;
    const { projectId, puppet, direction, camp } = params;
    const store = this.host.getStore(projectId);
    const projectDir = store.getProjectDir();
    const acpConfig = resolvePuppetAcpConfig(puppet, camp);
    const mcpUrlBase = this.host.getMcpUrlBase?.() || 'http://127.0.0.1:3490';
    const seenKey = this.key(projectId, puppet.id);

    let seenIds = this.acpSeenStageIds.get(seenKey);
    if (!seenIds) {
      seenIds = new Set<string>();
      this.acpSeenStageIds.set(seenKey, seenIds);
    }

    const unseenStage: StageEntry[] = [];
    for (const entry of camp.stageEntries) {
      if (seenIds.has(entry.id)) continue;
      if (!isPuppetPresentInStageEntry(entry, puppet.id)) {
        seenIds.add(entry.id);
        continue;
      }
      unseenStage.push(entry);
    }

    const recentContextEntries =
      unseenStage.length > 0
        ? unseenStage.slice(-8)
        : camp.stageEntries.filter((e) => isPuppetPresentInStageEntry(e, puppet.id)).slice(-4);

    // Hybrid World Info recall: SillyTavern keyword scan + System One semantic selection (strictly no L4 KP secrets)
    const scanText = [
      ...recentContextEntries.slice(-4).map((e) => e.swipes[e.activeSwipe] || ''),
      direction,
      activeOutfit?.visualPromptNote || '',
    ].join('\n');

    const keywordLore = scanWorldInfo({
      allLore: camp.lore,
      scanText,
      puppetId: puppet.id,
      includeKpSecret: false,
    });

    const semanticRes = await selectSemanticLore({
      campaign: camp,
      puppet,
      cueText: direction,
      recentStage: camp.stageEntries,
    }).catch(() => ({ lore: [] as LoreEntry[], engineUsed: 'off' }));

    const mergedLoreMap = new Map<string, LoreEntry>();
    for (const l of keywordLore) mergedLoreMap.set(l.id, l);
    for (const l of semanticRes.lore) mergedLoreMap.set(l.id, l);
    const triggeredLore = [...mergedLoreMap.values()];
    const triggeredLoreIds = triggeredLore.map((l) => l.id);

    const recentStageBlock =
      recentContextEntries.length > 0
        ? `[最新在场舞台片段]\n${recentContextEntries
            .map(
              (e) =>
                `[${e.timestamp} · ${e.location}] ${e.speakerName}${e.outfitName ? `（${e.outfitName}）` : ''}：\n${e.swipes[e.activeSwipe] || ''}`
            )
            .join('\n\n---\n\n')}`
        : '';

    const loreHintBlock =
      triggeredLore.length > 0
        ? `[本幕相关记忆浮现]\n${triggeredLore.map((l) => `• 《${l.title}》：${l.content}`).join('\n')}`
        : '';

    const sp = puppet.stateProjection;
    const stateBlock = [
      `[当前角色状态投影（戏内体感，严禁直接报出数值）]`,
      `角色：「${puppet.name}」（${puppet.titleLine}）`,
      `当前穿着：「${activeOutfit?.name || '默认常服'}」${activeOutfit?.visualPromptNote ? `（${activeOutfit.visualPromptNote}）` : ''}`,
      `地点：${camp.currentLocation}（${camp.currentTime}） · 即时体感：${sp.condition || '平稳'}`,
      `随身物品：${sp.inventory.join('、') || '无'}`,
    ].join('\n');

    const cuePrompt = [
      recentStageBlock,
      stateBlock,
      loreHintBlock,
      `[本轮临时导演提示 · 仅本轮生效]`,
      direction.trim()
        ? `导演意图：${direction.trim()}`
        : `自由接戏：承接刚刚舞台发生的一切，自然做出符合「${puppet.name}」性格的动作与对白。`,
      `（如需回忆更早剧情或个人已知记忆，仅可调用只读工具 search_stage_history / read_stage_window / search_my_lore；最终请直接输出 120~240 字纯中文第三人称文学叙事与戏内对白，不要加「${puppet.name}：」前缀，严禁任何 OOC 或规则/骰子术语。）`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const shim = { recentToolCalls: [] as string[] };
    const shimRef = { current: shim as unknown as ManagedPuppetSession };
    const rawMemoryTools = this.buildPuppetMemoryTools(projectId, puppet.id, shimRef);
    const mcpTools: TrpgMcpToolDefinition[] = rawMemoryTools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: JSON.parse(
        JSON.stringify(t.parameters ?? { type: 'object', properties: {} })
      ) as Record<string, unknown>,
      execute: async (args) => {
        const execResult = await (
          t.execute as (
            id: string,
            toolParams: Record<string, unknown>,
            signal?: AbortSignal,
            onUpdate?: unknown,
            ctx?: unknown
          ) => Promise<{ content?: Array<{ type?: string; text?: string }>; isError?: boolean }>
        )(`acp-puppet-mcp-${Date.now().toString(36)}`, args, undefined, undefined, undefined);
        const blocks = Array.isArray(execResult?.content)
          ? execResult.content
              .filter(
                (b): b is { type: 'text'; text: string } =>
                  b?.type === 'text' && typeof b.text === 'string'
              )
              .map((b) => ({ type: 'text' as const, text: b.text }))
          : [];
        return {
          content: blocks.length > 0 ? blocks : [{ type: 'text' as const, text: '' }],
          ...(execResult?.isError ? { isError: true } : {}),
        };
      },
    }));

    const runOneAcpStagePrompt = async (promptText: string): Promise<string> => {
      const streamId = `stage-acp-${puppet.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const speakerKind: 'pc' | 'npc' = puppet.roleType === 'npc' ? 'npc' : 'pc';
      const presentIds =
        camp.presentPuppetIds && camp.presentPuppetIds.length > 0
          ? [...camp.presentPuppetIds]
          : undefined;
      let lastSentText = '';
      let lastSentAt = 0;

      const emitStream = (fullText: string, done: boolean, delta?: string) => {
        if (!this.host.onStageStream) return;
        this.host.onStageStream(camp, {
          streamType: 'stage',
          streamId,
          speakerId: puppet.id,
          speakerName: puppet.name,
          speakerKind,
          speakerAvatarUrl: puppet.avatarUrl,
          presentPuppetIds: presentIds,
          delta,
          fullText,
          done,
          timestamp: new Date().toISOString(),
        });
      };

      try {
        const res = await acpHub.runParticipantPrompt({
          ctx: {
            projectId,
            projectDir,
            participantKind: 'puppet',
            participantId: puppet.id,
            participantName: puppet.name,
            campaignLoader: () => this.host.loadCampaign(projectId),
            bashEnabled: false,
          },
          config: acpConfig,
          mcpUrlBase,
          tools: mcpTools,
          promptText,
          onTextDelta: (delta, fullText) => {
            const cleaned = sanitizeStageOutput(fullText, puppet.name);
            if (!cleaned || cleaned === lastSentText) return;
            const now = Date.now();
            if (now - lastSentAt >= 40) {
              lastSentAt = now;
              lastSentText = cleaned;
              emitStream(cleaned, false, delta);
            }
          },
        });
        const finalClean = sanitizeStageOutput(res.text, puppet.name);
        if (finalClean) lastSentText = finalClean;
        return finalClean;
      } finally {
        emitStream(lastSentText, true);
      }
    };

    try {
      let draftText = await runOneAcpStagePrompt(cuePrompt);
      if (!draftText) {
        return {
          swipes: [
            `【人偶 ACP 会话返回空内容】「${puppet.name}」(${acpConfig.command}) 未产出戏内台词，可点击「重演」重试。`,
          ],
          modelUsed: `Error · ACP ${acpConfig.model || acpConfig.command}`,
          triggeredLoreIds,
          outfitName: activeOutfit?.name,
        };
      }

      // Reuse System One OOC / L4 spoiler guardrail
      let guardrailRewritten = false;
      const audit = await auditPuppetPerformance({
        campaign: camp,
        puppet,
        draftText,
      }).catch(() => ({ pass: true as const, reason: undefined, engineUsed: 'off' }));

      if (!audit.pass) {
        const rewritePrompt = [
          `[戏内防出戏重演指令]`,
          `你上一稿草稿触发了戏内纯净度守卫：${audit.reason || '包含 OOC/元信息/数值或越界剧透'}。`,
          `请立即彻底改写为纯中文第三人称文学描写与戏内台词（120~240 字），只以「${puppet.name}」在场感官和已知记忆演绎，严禁任何骰子、数值、系统词或未解锁秘密。`,
        ].join('\n');
        const rewritten = await runOneAcpStagePrompt(rewritePrompt);
        if (rewritten) {
          draftText = rewritten;
          guardrailRewritten = true;
        }
      }

      for (const entry of unseenStage) {
        seenIds.add(entry.id);
      }

      const toolsSuffix =
        shim.recentToolCalls.length > 0 ? ` · 查阅:${shim.recentToolCalls.join('+')}` : '';
      return {
        swipes: [draftText],
        modelUsed: `ACP Puppet · ${acpConfig.model || acpConfig.command}${toolsSuffix}`,
        triggeredLoreIds,
        outfitName: activeOutfit?.name,
        toolsUsed: [...shim.recentToolCalls],
        guardrailRewritten,
      };
    } catch (err) {
      return {
        swipes: [
          `【人偶 ACP 会话异常】「${puppet.name}」(${acpConfig.command}) 演出失败：${err instanceof Error ? err.message : String(err)}。可点击「重演」手动重试。`,
        ],
        modelUsed: `Error · ACP ${acpConfig.model || acpConfig.command}`,
        triggeredLoreIds: [],
        outfitName: activeOutfit?.name,
      };
    }
  }
}
