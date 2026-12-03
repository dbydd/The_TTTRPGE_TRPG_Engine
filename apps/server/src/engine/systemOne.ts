import type {
  ClassifierBoolQuestion,
  ClassifierChoiceQuestion,
  ClassifierContext,
  ClassifierQuestion,
  JsonObject,
} from '@earendil-works/pi-ai';
import { openAIDecisionsApi } from '@earendil-works/pi-ai/api/openai-decisions.lazy';
import { typesafeSystemOneApi } from '@earendil-works/pi-ai/api/typesafe-system-one.lazy';
import { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent';
import type {
  CampaignSnapshot,
  ChatChannel,
  LoreEntry,
  PiAgentProfile,
  PuppetCard,
  QuestCard,
  StageEntry,
  TableMessage,
} from '../types';
import { parseMentionDirectives } from './mentions';
import { normalizeProviderBaseUrl, resolveModelProtocol } from './providerProtocol';
import { resolveUpstreamModelLimits } from './upstreamModelLimits';

export interface WakeDecision {
  agent: PiAgentProfile;
  probability: number;
  wake: boolean;
  source:
    | 'mention'
    | 'excluded'
    | 'dm'
    | 'typesafe_system_one'
    | 'openai_decisions'
    | 'pi_chat_noul'
    | 'fallback';
}

export interface StageReactDecision {
  puppet: PuppetCard;
  probability: number;
  react: boolean;
}

export interface NextStagePuppetDecision {
  nextPuppet: PuppetCard | null;
  probability: number;
  endSceneBeat: boolean;
  endProbability: number;
  allScores: StageReactDecision[];
  reason: string;
  engineUsed: string;
}

export type TableIntentChoice = 'pure_ooc_chat' | 'in_character_action' | 'kp_ruling_request';

let cachedRuntime: ModelRuntime | null = null;
let cachedRegistry: ModelRegistry | null = null;
const unsupportedDecisionsEndpoints = new Set<string>();

async function getClassifierRuntime(): Promise<{
  runtime: ModelRuntime;
  registry: ModelRegistry;
}> {
  if (!cachedRuntime || !cachedRegistry) {
    cachedRuntime = await ModelRuntime.create({
      allowModelNetwork: false,
      refreshOnCreate: false,
      modelsPath: null,
    });
    cachedRegistry = new ModelRegistry(cachedRuntime);
  }
  return { runtime: cachedRuntime, registry: cachedRegistry };
}

function normalizeOpenAiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}

/**
 * Core unified System One evaluator powered by `@earendil-works/pi-ai`:
 * 1. TypeSafe System One (`typesafe-system-one` / `jev-latest`) when configured or `TYPESAFE_API_KEY` present
 * 2. OpenAI Decisions (`openai-decisions` / `/v1/decisions`) when endpoint supports it
 * 3. Universal structured Noul/Choice fallback via Pi-AI `completeSimple` on the configured chat model
 */
async function runSystemOneBatch(params: {
  campaign: CampaignSnapshot;
  state: JsonObject;
  questions: Record<string, ClassifierQuestion>;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  engineUsed: string;
  source: 'typesafe_system_one' | 'openai_decisions' | 'pi_chat_noul';
  bools: Record<string, number>;
  choices: Record<string, { choice: string; confidence: number }>;
}> {
  const { campaign, state, questions, timeoutMs = 25000 } = params;
  const s1 = campaign.modelConfig.systemOne;
  const envTypesafeKey = process.env.TYPESAFE_API_KEY || '';
  const mode = s1?.mode || 'typesafe_system_one';

  if (mode === 'off' || Object.keys(questions).length === 0) {
    return { ok: false, engineUsed: 'off', source: 'pi_chat_noul', bools: {}, choices: {} };
  }

  try {
    const { runtime, registry } = await getClassifierRuntime();
    const context: ClassifierContext = { state, questions };

    // Path 1 & 2: Native Pi-AI Classifier API (`typesafe-system-one` via `/v1/systemone` or TypeSafe Cloud, or `openai-decisions` via `/v1/decisions`)
    let classifierModel =
      mode === 'typesafe_system_one' && !s1?.baseUrl?.trim() && envTypesafeKey
        ? runtime.getModelOfType('classifier', 'typesafe', s1?.model || 'jev-latest')
        : undefined;
    let apiKeyOverride: string | undefined;
    let usedSource: 'typesafe_system_one' | 'openai_decisions' = 'typesafe_system_one';

    if (mode === 'typesafe_system_one' && !classifierModel) {
      const customBase = normalizeOpenAiBaseUrl(
        s1?.baseUrl || campaign.modelConfig.agentBaseUrl || ''
      );
      const customModelId = s1?.model?.trim() || 'decider-fast';
      apiKeyOverride = s1?.apiKey || campaign.modelConfig.agentApiKey || envTypesafeKey || '';
      if (customBase) {
        const s1Limits = await resolveUpstreamModelLimits({
          modelId: customModelId,
          baseUrl: customBase,
          apiKey: apiKeyOverride,
          modelRuntime: runtime,
        });
        const pid = 'tttrpge-typesafe-custom';
        registry.registerProvider(pid, {
          baseUrl: customBase,
          apiKey: apiKeyOverride,
          classifiers: { 'typesafe-system-one': typesafeSystemOneApi() },
          models: [
            {
              type: 'classifier',
              id: customModelId,
              name: `System One (${customModelId})`,
              api: 'typesafe-system-one',
              input: ['text', 'image'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: s1Limits.piContextWindow,
            },
          ],
        });
        classifierModel = runtime.getModelOfType('classifier', pid, customModelId);
      }
    } else if (mode === 'typesafe_system_one' && classifierModel) {
      apiKeyOverride = s1?.apiKey || envTypesafeKey;
    }

    if (!classifierModel && mode === 'openai_decisions') {
      usedSource = 'openai_decisions';
      const baseUrl = normalizeOpenAiBaseUrl(
        s1?.baseUrl || campaign.modelConfig.agentBaseUrl || ''
      );
      const modelId = s1?.model || campaign.modelConfig.agentModel || '';
      if (baseUrl && modelId && !unsupportedDecisionsEndpoints.has(baseUrl)) {
        apiKeyOverride = s1?.apiKey || campaign.modelConfig.agentApiKey || 'no-key';
        const oaiLimits = await resolveUpstreamModelLimits({
          modelId,
          baseUrl,
          apiKey: apiKeyOverride,
          modelRuntime: runtime,
        });
        const pid = 'tttrpge-system-one-oai';
        registry.registerProvider(pid, {
          baseUrl,
          apiKey: apiKeyOverride,
          classifiers: { 'openai-decisions': openAIDecisionsApi() },
          models: [
            {
              type: 'classifier',
              id: modelId,
              name: `System One (${modelId})`,
              api: 'openai-decisions',
              input: ['text'],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: oaiLimits.piContextWindow,
            },
          ],
        });
        classifierModel = runtime.getModelOfType('classifier', pid, modelId);
      }
    }

    if (classifierModel) {
      try {
        const res = await runtime.classify(classifierModel, context, {
          apiKey: apiKeyOverride,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.stopReason === 'stop') {
          const bools: Record<string, number> = {};
          const choices: Record<string, { choice: string; confidence: number }> = {};
          for (const [k, ans] of Object.entries(res.answers)) {
            if (ans.type === 'bool') bools[k] = Number(ans.probability.toFixed(3));
            else if (ans.type === 'choice') {
              choices[k] = { choice: ans.choice, confidence: Number(ans.confidence.toFixed(3)) };
            }
          }
          return {
            ok: true,
            engineUsed: `${usedSource}:${classifierModel.id}`,
            source: usedSource,
            bools,
            choices,
          };
        }
        // Gateway rejected /v1/decisions (e.g. 400/404) — cache it and fall through to Path 3
        if (usedSource === 'openai_decisions' && classifierModel.baseUrl) {
          unsupportedDecisionsEndpoints.add(classifierModel.baseUrl);
        }
      } catch {
        if (usedSource === 'openai_decisions' && classifierModel.baseUrl) {
          unsupportedDecisionsEndpoints.add(classifierModel.baseUrl);
        }
      }
    }

    // Path 3: Universal Pi-AI `completeSimple` structured Noul/Choice evaluator
    const chatBaseRaw = s1?.baseUrl || campaign.modelConfig.agentBaseUrl || '';
    const chatModelId = s1?.model || campaign.modelConfig.agentModel || '';
    const chatApi = resolveModelProtocol(
      undefined,
      chatBaseRaw,
      campaign.modelConfig.providers,
      !s1?.baseUrl ? campaign.modelConfig.agentApi : undefined
    );
    const chatBaseUrl = normalizeProviderBaseUrl(chatBaseRaw, chatApi);
    if (!chatBaseUrl || !chatModelId) {
      return { ok: false, engineUsed: 'none', source: 'pi_chat_noul', bools: {}, choices: {} };
    }
    const chatApiKey = s1?.apiKey || campaign.modelConfig.agentApiKey || 'no-key';
    const chatLimits = await resolveUpstreamModelLimits({
      modelId: chatModelId,
      baseUrl: chatBaseUrl,
      apiKey: chatApiKey,
      api: chatApi,
      modelRuntime: runtime,
    });
    const chatPid = 'tttrpge-s1-chat-router';
    registry.registerProvider(chatPid, {
      baseUrl: chatBaseUrl,
      apiKey: chatApiKey,
      api: chatApi,
      models: [
        {
          id: chatModelId,
          name: `System One Chat (${chatModelId})`,
          api: chatApi,
          reasoning: false,
          input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: chatLimits.piContextWindow,
          maxTokens: chatLimits.piMaxTokens,
        },
      ],
    });
    const chatModel = runtime.getModel(chatPid, chatModelId);
    if (!chatModel) {
      return { ok: false, engineUsed: 'none', source: 'pi_chat_noul', bools: {}, choices: {} };
    }

    const qSpecLines = Object.entries(questions).map(([k, q]) => {
      if (q.type === 'bool') {
        return `- "${k}" (bool 0.00~1.00): ${q.instructions} | TRUE=${q.criteria.true} | FALSE=${q.criteria.false}`;
      }
      if (q.type === 'choice') {
        const opts = Object.entries(q.criteria)
          .map(([opt, desc]) => `${opt}(${desc})`)
          .join(' / ');
        return `- "${k}" (choice 字符串，只能从 [${Object.keys(q.criteria).join(', ')}] 选一): ${q.instructions} | 选项：${opts}`;
      }
      return `- "${k}" (score 0~1): ${q.instructions}`;
    });

    const comp = await runtime.completeSimple(
      chatModel,
      {
        systemPrompt:
          'You are a fast, calibrated System One decision model. Output ONLY a strict JSON object answering every question key (0.0~1.0 float for bool questions, exact option key string for choice questions). No prose, no markdown fences.',
        messages: [
          {
            role: 'user',
            content: `[需要并行评估的 System One 问题]\n${qSpecLines.join('\n')}\n\n[当前系统状态]\n${JSON.stringify(state)}`,
            timestamp: Date.now(),
          },
        ],
      },
      {
        apiKey: chatApiKey,
        temperature: 0.1,
        signal: AbortSignal.timeout(timeoutMs),
        onPayload: (payload) => {
          if (chatApi !== 'anthropic-messages' && payload && typeof payload === 'object') {
            const p = payload as Record<string, unknown>;
            delete p.max_tokens;
            delete p.max_completion_tokens;
            delete p.max_output_tokens;
          }
          return payload;
        },
      }
    );

    const rawText = comp.content
      .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
      .map((c) => c.text)
      .join('')
      .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
      .trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { ok: false, engineUsed: 'parse_fail', source: 'pi_chat_noul', bools: {}, choices: {} };
    }

    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    const bools: Record<string, number> = {};
    const choices: Record<string, { choice: string; confidence: number }> = {};

    for (const [k, q] of Object.entries(questions)) {
      const val = parsed[k];
      if (q.type === 'bool') {
        const n = typeof val === 'boolean' ? (val ? 0.9 : 0.1) : Number(val);
        bools[k] = Number.isFinite(n) ? Number(Math.max(0, Math.min(1, n)).toFixed(3)) : 0;
      } else if (q.type === 'choice') {
        const str = typeof val === 'string' ? val.trim() : '';
        if (str && Object.prototype.hasOwnProperty.call(q.criteria, str)) {
          choices[k] = { choice: str, confidence: 0.85 };
        }
      }
    }

    return {
      ok: true,
      engineUsed: `pi_chat_noul:${chatModelId}`,
      source: 'pi_chat_noul',
      bools,
      choices,
    };
  } catch (err) {
    console.warn('[SystemOne] batch failed:', String(err));
    return { ok: false, engineUsed: 'error', source: 'pi_chat_noul', bools: {}, choices: {} };
  }
}

/**
 * 1. Table Chatroom Multi-Agent Wake & Floor-Control (`yield_to_human`).
 */
export async function decideAgentsToWake(params: {
  campaign: CampaignSnapshot;
  channel: ChatChannel;
  latestMsg: TableMessage;
  alreadySpokeIds?: Set<string>;
}): Promise<{
  toWake: WakeDecision[];
  allDecisions: WakeDecision[];
  excludedIds: string[];
  yieldToHuman: boolean;
  yieldProbability: number;
  engineUsed: string;
}> {
  const { campaign, channel, latestMsg, alreadySpokeIds = new Set() } = params;
  const eligible = campaign.agents.filter(
    (a) =>
      a.kind !== 'human_pl' &&
      a.id !== latestMsg.authorId &&
      !alreadySpokeIds.has(a.id) &&
      channel.memberIds.includes(a.id)
  );
  if (eligible.length === 0) {
    return {
      toWake: [],
      allDecisions: [],
      excludedIds: [],
      yieldToHuman: true,
      yieldProbability: 1,
      engineUsed: 'none',
    };
  }

  const mentions = parseMentionDirectives(latestMsg.body || '', eligible);
  const excludedIds = [...mentions.excludedIds];
  const decisions: WakeDecision[] = [];
  const undecided: PiAgentProfile[] = [];

  for (const ag of eligible) {
    if (mentions.excludedIds.has(ag.id)) {
      decisions.push({ agent: ag, probability: 0, wake: false, source: 'excluded' });
    } else if (mentions.targetIds.has(ag.id)) {
      decisions.push({ agent: ag, probability: 1, wake: true, source: 'mention' });
    } else if (channel.kind === 'dm') {
      decisions.push({ agent: ag, probability: 1, wake: true, source: 'dm' });
    } else {
      undecided.push(ag);
    }
  }

  const threshold = campaign.modelConfig.systemOne?.threshold ?? 0.55;
  const isAiCascade = latestMsg.authorKind !== 'human_pl';

  // When a speaker explicitly @mentions specific individual member(s) (not @all), respect the directed mention
  // and wake ONLY those targeted member(s) in this wave instead of dogpiling unmentioned peers!
  const hasDirectedIndividualMention = mentions.targetIds.size > 0 && !mentions.hasBroadcast;

  if (undecided.length === 0 || hasDirectedIndividualMention) {
    if (hasDirectedIndividualMention) {
      for (const ag of undecided) {
        decisions.push({ agent: ag, probability: 0, wake: false, source: 'mention' });
      }
    }
    return {
      toWake: decisions.filter((d) => d.wake),
      allDecisions: decisions,
      excludedIds,
      yieldToHuman: false,
      yieldProbability: 0,
      engineUsed: mentions.hasBroadcast
        ? excludedIds.length > 0
          ? 'broadcast_filtered'
          : 'broadcast_all'
        : 'direct_mention',
    };
  }

  const questions: Record<string, ClassifierQuestion> = {};
  for (const ag of undecided) {
    const isKpAgent = ag.kind === 'kp';
    const roleDesc = isKpAgent
      ? `主持人 KP「${ag.name}」（全桌唯一的规则裁决、检定判定、权威骰娘调度与舞台同步者）`
      : `AI 玩家「${ag.name}」（${ag.archetype}，控「${ag.boundPuppetName}」）`;
    questions[`wake_${ag.id}`] = {
      type: 'bool',
      instructions: `判断 ${roleDesc} 在看到频道「${channel.name}」最新消息后，现在是否应该被唤醒回应或调用工具。`,
      criteria: isKpAgent
        ? {
            true: `消息提出了行动宣言需要裁决、询问是否应该过检定/掷骰/判定/暗骰（如“过判定”“骰一下”“算过吗”“检定”）、向全员或 KP 提问，或需要 KP 推进舞台剧情与发检定卡。`,
            false: `消息明确只是普通玩家之间的闲聊、吐槽或私下讨论，暂未需要 KP 裁决或推进剧情。`,
          }
        : {
            true: `消息面向全员讨论、提及了 ${ag.name}/「${ag.boundPuppetName}」、抛出了需要队友接话的话题，或前一位发言者把话茬递给了 TA（且不是专属 KP 的检定裁决请求）。`,
            false: `消息是在要求过判定/掷骰/规则裁决/等待 KP 判成败（这类归 KP 专管，普通玩家不要抢答或自骰）、明确只针对别人，或话题已自然收尾无需刷屏。`,
          },
    } satisfies ClassifierBoolQuestion;
  }

  if (isAiCascade) {
    questions.yield_to_human = {
      type: 'bool',
      instructions: '判断当前桌边对话是否已经抛出明确抉择或告一段落，应该把麦权交还给人类玩家，而不再继续 AI 内部接龙。',
      criteria: {
        true: '刚刚的 AI 已经问了人类玩家意见、发出了待人类点击的检定卡，或大家都表态完毕正在等人类拍板。',
        false: '刚刚的 AI 明确把话递给了另一位 AI 队友或 KP，或者大家正在自然热聊尚未收尾。',
      },
    } satisfies ClassifierBoolQuestion;
  }

  const recentMsgs = campaign.tableMessages
    .filter((m) => m.channel === channel.id && !m.failed)
    .slice(-8)
    .map((m) => ({
      author: m.authorName,
      role: m.roleHint || m.authorKind,
      body: m.body,
      sticker: m.sticker?.name || null,
      images: m.images?.length ? m.images.map((img) => img.name) : null,
    }));

  const batch = await runSystemOneBatch({
    campaign,
    state: {
      channelName: channel.name,
      channelKind: channel.kind,
      currentLocation: campaign.currentLocation,
      latestMessage: {
        author: latestMsg.authorName,
        authorKind: latestMsg.authorKind,
        body: latestMsg.body,
        sticker: latestMsg.sticker?.name || null,
        images: latestMsg.images?.length ? latestMsg.images.map((img) => img.name) : null,
      },
      recentMessages: recentMsgs,
    },
    questions,
  });

  if (batch.ok) {
    const yieldProb = isAiCascade ? (batch.bools.yield_to_human ?? 0) : 0;
    const yieldToHuman = isAiCascade && yieldProb >= 0.65 && decisions.length === 0;

    for (const ag of undecided) {
      const prob = batch.bools[`wake_${ag.id}`] ?? 0;
      decisions.push({
        agent: ag,
        probability: prob,
        wake: !yieldToHuman && prob >= threshold,
        source: batch.source,
      });
    }
    decisions.sort((a, b) => b.probability - a.probability);
    const toWake = decisions.filter((d) => d.wake);

    if (toWake.length === 0 && !isAiCascade && decisions[0] && decisions[0].probability >= 0.35) {
      decisions[0].wake = true;
      toWake.push(decisions[0]);
    }
    return {
      toWake,
      allDecisions: decisions,
      excludedIds,
      yieldToHuman,
      yieldProbability: yieldProb,
      engineUsed: batch.engineUsed,
    };
  }

  // Deterministic fallback when System One is off or unreachable
  if (decisions.filter((d) => d.wake).length === 0 && !isAiCascade && undecided.length > 0) {
    const bodyText = latestMsg.body || '';
    const kpInUndecided = undecided.find((a) => a.kind === 'kp');
    if (kpInUndecided && /判定|检定|掷骰|骰一[下个]|过一[下个]|过个|暗骰|裁决|算过吗/.test(bodyText)) {
      decisions.push({ agent: kpInUndecided, probability: 0.85, wake: true, source: 'fallback' });
    } else if (/你们|大家|各位|全员/.test(bodyText)) {
      for (const ag of undecided) {
        decisions.push({ agent: ag, probability: 0.75, wake: true, source: 'fallback' });
      }
    } else {
      decisions.push({ agent: undecided[0], probability: 0.65, wake: true, source: 'fallback' });
    }
  }
  return {
    toWake: decisions.filter((d) => d.wake),
    allDecisions: decisions,
    excludedIds,
    yieldToHuman: false,
    yieldProbability: 0,
    engineUsed: 'fallback',
  };
}

/**
 * 2A. Sequential Stage Cast Director (Beat-by-Beat):
 * Given an originating KP announcement (or stage trigger), the immediately preceding beat,
 * and the list of in-scene puppets who have NOT yet reacted in this sequence, decides:
 *   1) Whether this scene beat has naturally concluded (`end_scene_beat`), and
 *   2) Which single un-acted puppet should take the stage NEXT in dramatic order.
 */
export async function decideNextStagePuppet(params: {
  campaign: CampaignSnapshot;
  originBeat: string;
  latestBeat: string;
  alreadyActedPuppetIds?: string[];
  excludePuppetIds?: string[];
  primaryActorName?: string;
  stepIndex: number;
  /** When true (e.g. direct KP announcement or user-triggered stage sequence), beat 0 strongly prefers waking at least 1 character if plausible. */
  requireFirstActor?: boolean;
  /** When true, puppets may re-enter across multiple beats for back-and-forth dramatic interplay instead of being locked out after speaking once. */
  allowReentry?: boolean;
  /** Immediate previous speaker ID to avoid back-to-back self-monologue when >= 2 candidates exist. */
  lastSpeakerId?: string;
  /** Per-puppet speak count in the current run to balance screen time during multi-round play. */
  speakCounts?: Record<string, number>;
  /** When false (explicit multi-beat / continuous stage play), avoids prematurely ending before the requested beats finish. */
  respectEarlyEnd?: boolean;
}): Promise<NextStagePuppetDecision> {
  const {
    campaign,
    originBeat,
    latestBeat,
    alreadyActedPuppetIds = [],
    excludePuppetIds = [],
    primaryActorName,
    stepIndex,
    requireFirstActor = true,
    allowReentry = false,
    lastSpeakerId,
    speakCounts = {},
    respectEarlyEnd = true,
  } = params;

  const hardExcluded = allowReentry
    ? new Set(excludePuppetIds)
    : new Set([...alreadyActedPuppetIds, ...excludePuppetIds]);
  const baseCandidates = campaign.puppets.filter((p) => !hardExcluded.has(p.id));
  // Avoid immediate back-to-back self-monologue when at least one other eligible puppet exists
  const nonRepeatCandidates =
    lastSpeakerId && baseCandidates.length > 1
      ? baseCandidates.filter((p) => p.id !== lastSpeakerId)
      : baseCandidates;
  const candidates = nonRepeatCandidates.length > 0 ? nonRepeatCandidates : baseCandidates;

  if (candidates.length === 0) {
    return {
      nextPuppet: null,
      probability: 0,
      endSceneBeat: true,
      endProbability: 1,
      allScores: [],
      reason: '当前没有可登台接戏的在场人偶',
      engineUsed: 'exhausted',
    };
  }

  // On step 0, if KP/user explicitly named a primary actor who is in candidates, prioritize them first
  if (stepIndex === 0 && primaryActorName?.trim()) {
    const q = primaryActorName.trim();
    const directPrimary = candidates.find(
      (p) => p.name === q || q.includes(p.name) || p.name.includes(q)
    );
    if (directPrimary) {
      return {
        nextPuppet: directPrimary,
        probability: 0.99,
        endSceneBeat: false,
        endProbability: 0,
        allScores: candidates.map((p) => ({
          puppet: p,
          probability: p.id === directPrimary.id ? 0.99 : 0,
          react: p.id === directPrimary.id,
        })),
        reason: `指定主焦点角色「${directPrimary.name}」率先接戏`,
        engineUsed: 'primary_actor_hint',
      };
    }
  }

  const alreadyActedNames = alreadyActedPuppetIds
    .map((id) => campaign.puppets.find((p) => p.id === id)?.name)
    .filter((n): n is string => Boolean(n));

  const questions: Record<string, ClassifierQuestion> = {};

  for (const p of candidates) {
    const count = speakCounts[p.id] ?? 0;
    questions[`react_${p.id}`] = {
      type: 'bool',
      instructions: allowReentry
        ? `判断在场角色「${p.name}」（${p.roleType === 'npc' ? 'NPC' : 'PC'}，${p.titleLine}，本轮已演 ${count} 拍）承接上一拍台词与动作后，此刻是否适合紧接着接戏互动。`
        : `判断尚未在本幕发言的在场角色「${p.name}」（${p.roleType === 'npc' ? 'NPC' : 'PC'}，${p.titleLine}）承接刚刚的 KP 公告与前序演出后，此刻是否应该接着上台做出戏内反应。`,
      criteria: {
        true: `刚刚的舞台推进或前一位角色的话茬/动作直接涉及「${p.name}」、面向全体，或需要「${p.name}」自然接话、反驳、观察细节或推进互动。`,
        false: `该事件与「${p.name}」无关、TA 不在物理感知范围内（如私下耳语/昏迷/离场），或此时由其他人接戏更合适。`,
      },
    } satisfies ClassifierBoolQuestion;
  }

  if (candidates.length > 1) {
    const choiceCriteria: Record<string, string> = {};
    for (const p of candidates) {
      const count = speakCounts[p.id] ?? 0;
      choiceCriteria[p.id] = `让「${p.name}」（${p.roleType === 'npc' ? 'NPC' : 'PC'}，${p.titleLine}${
        allowReentry ? `，本轮已演 ${count} 拍` : ''
      }）紧接着登台接戏——当 TA 最直接被点名/直面冲突，或在戏剧顺序上最自然承接上一句台词时选此项。`;
    }
    questions.next_speaker = {
      type: 'choice',
      instructions:
        stepIndex === 0
          ? '在候选在场角色中，紧接当前舞台画面，谁在戏剧节奏与站位上最应该【第一个】开口或行动？'
          : `已有演出顺序（${alreadyActedNames.slice(-6).join(' → ')}），在下一拍候选角色中，谁最应该紧接着承接上一幕行动与台词？`,
      criteria: choiceCriteria,
    } satisfies ClassifierChoiceQuestion;
  }

  if (stepIndex > 0 && respectEarlyEnd) {
    questions.end_scene_beat = {
      type: 'bool',
      instructions: `当前已有 ${alreadyActedNames.length} 拍演出（${alreadyActedNames.slice(-6).join(' → ')}）。判断本幕人偶接戏是否已经充分完整、应当自然收尾把节奏交回玩家/KP。`,
      criteria: {
        true: '直接相关的人偶都已给出充分反应，或局势已停在悬念/等待玩家决策与检定的节点，继续发言会显得拖沓抢戏。',
        false: '同场还有关键在场同伴或 NPC 尚未对刚刚的突发异变/直接质问/对话表态，需要继续按顺序接戏。',
      },
    } satisfies ClassifierBoolQuestion;
  }

  const recentStage = campaign.stageEntries.slice(-6).map((e) => ({
    speaker: e.speakerName,
    kind: e.speakerKind,
    text: (e.swipes[e.activeSwipe] || '').slice(0, 260),
  }));

  const batch = await runSystemOneBatch({
    campaign,
    state: {
      location: campaign.currentLocation,
      time: campaign.currentTime,
      stepIndex,
      allowReentry,
      originKpAnnouncement: originBeat.slice(0, 500),
      latestStageBeat: latestBeat.slice(0, 420),
      alreadyActedOrder: alreadyActedNames.slice(-8),
      remainingCandidates: candidates.map((c) => ({
        id: c.id,
        name: c.name,
        roleType: c.roleType,
        titleLine: c.titleLine,
        condition: c.stateProjection.condition,
        spokenCount: speakCounts[c.id] ?? 0,
      })),
      recentStage,
    },
    questions,
  });

  const baseThreshold = campaign.modelConfig.systemOne?.threshold ?? 0.55;
  // Slightly gentler bar on step 0 after KP's announcement so in-scene PCs don't stay awkwardly silent
  const effectiveThreshold = stepIndex === 0 ? Math.max(0.4, baseThreshold - 0.1) : baseThreshold;

  if (batch.ok) {
    const endProb = stepIndex > 0 && respectEarlyEnd ? (batch.bools.end_scene_beat ?? 0) : 0;
    const scored: StageReactDecision[] = candidates
      .map((p) => {
        const prob = batch.bools[`react_${p.id}`] ?? 0;
        return { puppet: p, probability: prob, react: prob >= effectiveThreshold };
      })
      .sort((a, b) => b.probability - a.probability);

    // Check explicit stop condition on follow-up steps (unless a remaining puppet has overwhelming urgency >= 0.82)
    const topScored = scored[0];
    if (
      stepIndex > 0 &&
      respectEarlyEnd &&
      endProb >= 0.65 &&
      (!topScored || topScored.probability < 0.82)
    ) {
      return {
        nextPuppet: null,
        probability: 0,
        endSceneBeat: true,
        endProbability: endProb,
        allScores: scored,
        reason: `System One 判定本幕已自然收尾 (end=${Math.round(endProb * 100)}%)`,
        engineUsed: batch.engineUsed,
      };
    }

    // Honor `next_speaker` choice when it is plausibly reactive, otherwise pick highest calibrated bool
    const chosenId = batch.choices.next_speaker?.choice;
    const chosenEntry = chosenId ? scored.find((s) => s.puppet.id === chosenId) : undefined;
    let picked: StageReactDecision | undefined;

    if (chosenEntry && chosenEntry.probability >= effectiveThreshold) {
      picked = chosenEntry;
    } else if (topScored && topScored.probability >= effectiveThreshold) {
      picked = topScored;
    } else if (!respectEarlyEnd) {
      // Explicit multi-round / continuous stage play: keep the dramatic rhythm moving with the strongest next responder
      const best = chosenEntry || topScored;
      if (best) picked = { ...best, react: true };
    } else if (stepIndex === 0 && requireFirstActor) {
      // On beat 0 right after KP announcement / user stage trigger, pick the best candidate if non-trivial
      const floorCandidate =
        chosenEntry && chosenEntry.probability >= 0.25
          ? chosenEntry
          : topScored && topScored.probability >= 0.25
            ? topScored
            : undefined;
      if (floorCandidate) {
        picked = { ...floorCandidate, react: true };
      }
    }

    if (!picked) {
      return {
        nextPuppet: null,
        probability: topScored?.probability ?? 0,
        endSceneBeat: true,
        endProbability: Math.max(endProb, 1 - (topScored?.probability ?? 0)),
        allScores: scored,
        reason: `剩余在场人偶均无需继续接戏（最高意愿 ${Math.round((topScored?.probability ?? 0) * 100)}%）`,
        engineUsed: batch.engineUsed,
      };
    }

    return {
      nextPuppet: picked.puppet,
      probability: picked.probability,
      endSceneBeat: false,
      endProbability: endProb,
      allScores: scored,
      reason: `System One 顺序选角「${picked.puppet.name}」(${Math.round(picked.probability * 100)}%)`,
      engineUsed: batch.engineUsed,
    };
  }

  // Deterministic fallback when System One is off or unreachable:
  // In single-pass mode (`!allowReentry`), cap at 2 turns; in multi-round mode (`allowReentry`),
  // rotate fairly across all eligible puppets prioritizing least-recently-spoken & directly mentioned!
  if (!allowReentry && respectEarlyEnd && stepIndex >= 2) {
    return {
      nextPuppet: null,
      probability: 0,
      endSceneBeat: true,
      endProbability: 1,
      allScores: [],
      reason: 'Fallback 顺演达到默认 2 拍上限',
      engineUsed: 'fallback',
    };
  }
  const byLeastSpoken = [...candidates].sort(
    (a, b) => (speakCounts[a.id] ?? 0) - (speakCounts[b.id] ?? 0)
  );
  const mentioned = byLeastSpoken.find((p) => latestBeat.includes(p.name));
  const fallbackTarget = mentioned || byLeastSpoken[0];
  return {
    nextPuppet: fallbackTarget,
    probability: mentioned ? 0.8 : 0.65,
    endSceneBeat: false,
    endProbability: 0,
    allScores: candidates.map((p) => ({
      puppet: p,
      probability: p.id === fallbackTarget.id ? 0.75 : 0.4,
      react: p.id === fallbackTarget.id,
    })),
    reason: `Fallback 顺演选角「${fallbackTarget.name}」`,
    engineUsed: 'fallback',
  };
}

/**
 * 3. Auto-Act (`托演`) Table Intent Router: prevents pure OOC banter from leaking onto Stage.
 */
export async function decideTableAutoActIntent(params: {
  campaign: CampaignSnapshot;
  userText: string;
}): Promise<{ intent: TableIntentChoice; engineUsed: string }> {
  const { campaign, userText } = params;
  const q: ClassifierChoiceQuestion = {
    type: 'choice',
    instructions: '判断人类玩家在桌边聊天室发的这句话属于哪种意图，以决定是否需要在托演模式下同步驱动其角色在舞台区演出。',
    criteria: {
      pure_ooc_chat: '纯场外闲聊、吐槽、发表情包、讨论框架/测试/现实琐事，不涉及角色在戏内的具体行动。',
      in_character_action: '明确描述了角色在当前场景里的物理行动、移动、对话或调查行为，应当同步演到舞台区。',
      kp_ruling_request: '纯向 KP 询问规则、要检定、搓卡或问系统机制，本身还不算角色已演出的台词。',
    },
  };

  const batch = await runSystemOneBatch({
    campaign,
    state: { location: campaign.currentLocation, userText },
    questions: { intent: q },
  });

  if (batch.ok && batch.choices.intent) {
    return {
      intent: batch.choices.intent.choice as TableIntentChoice,
      engineUsed: batch.engineUsed,
    };
  }
  // Safe fallback
  if (/^@kp/i.test(userText.trim()) || /测试|框架|哈哈|笑死|喝水/.test(userText)) {
    return { intent: 'pure_ooc_chat', engineUsed: 'fallback' };
  }
  return { intent: 'in_character_action', engineUsed: 'fallback' };
}

/**
 * 4. Story Progression Evaluator: accurately determines which locked L2 Lore & Quest Objectives
 * were substantively achieved by the latest Stage narration / roll result (replaces brittle regex!).
 */
export async function evaluateStageProgression(params: {
  campaign: CampaignSnapshot;
  stageSummary: string;
  rollSummary?: string;
}): Promise<{
  unlockLoreIds: string[];
  completeObjectives: Array<{ questId: string; objectiveId: string; text: string }>;
  engineUsed: string;
}> {
  const { campaign, stageSummary, rollSummary } = params;
  const lockedL2 = campaign.lore.filter((l) => l.layer === 'L2_discovered' && !l.unlocked);
  const openObjectives: Array<{ quest: QuestCard; objId: string; text: string }> = [];
  for (const q of campaign.quests) {
    if (q.status === 'completed') continue;
    for (const o of q.objectives) {
      if (!o.done) openObjectives.push({ quest: q, objId: o.id, text: o.text });
    }
  }

  if (lockedL2.length === 0 && openObjectives.length === 0) {
    return { unlockLoreIds: [], completeObjectives: [], engineUsed: 'none' };
  }

  const questions: Record<string, ClassifierQuestion> = {};
  for (const l of lockedL2.slice(0, 6)) {
    questions[`lore_${l.id}`] = {
      type: 'bool',
      instructions: `判断根据刚刚发生的舞台剧情与检定结果，调查员是否已经实质性地发现、目击或获取了线索《${l.title}》（${l.content.slice(0, 120)}）。`,
      criteria: {
        true: '舞台剧情明确发生了与该线索内容吻合的发现、搜查或目击事实。',
        false: '刚刚的动作与该线索无关（例如只是打架或闲聊，并未实际接触到该物品或信息）。',
      },
    } satisfies ClassifierBoolQuestion;
  }
  for (const item of openObjectives.slice(0, 8)) {
    questions[`obj_${item.quest.id}__${item.objId}`] = {
      type: 'bool',
      instructions: `判断任务《${item.quest.title}》的子目标「${item.text}」是否已经在刚刚的舞台剧情中明确达成。`,
      criteria: {
        true: '剧情事实明确显示该目标已经完成。',
        false: '尚未完成、仅停留在计划阶段，或本轮行动与该目标无关。',
      },
    } satisfies ClassifierBoolQuestion;
  }

  const batch = await runSystemOneBatch({
    campaign,
    state: {
      location: campaign.currentLocation,
      rollSummary: rollSummary || null,
      stageSummary: stageSummary.slice(0, 800),
    },
    questions,
  });

  if (!batch.ok) {
    return { unlockLoreIds: [], completeObjectives: [], engineUsed: 'fallback_noop' };
  }

  const unlockLoreIds: string[] = [];
  for (const l of lockedL2.slice(0, 6)) {
    if ((batch.bools[`lore_${l.id}`] ?? 0) >= 0.72) {
      unlockLoreIds.push(l.id);
    }
  }
  const completeObjectives: Array<{ questId: string; objectiveId: string; text: string }> = [];
  for (const item of openObjectives.slice(0, 8)) {
    if ((batch.bools[`obj_${item.quest.id}__${item.objId}`] ?? 0) >= 0.75) {
      completeObjectives.push({ questId: item.quest.id, objectiveId: item.objId, text: item.text });
    }
  }
  return { unlockLoreIds, completeObjectives, engineUsed: batch.engineUsed };
}

/**
 * 5. Semantic World Info Selector: picks genuinely relevant L1 / unlocked L2 / own L3 lore
 * even when exact keywords don't literally match (e.g. "glowing lantern" -> "ritual lamp").
 */
export async function selectSemanticLore(params: {
  campaign: CampaignSnapshot;
  puppet: PuppetCard;
  cueText: string;
  recentStage: StageEntry[];
}): Promise<{ lore: LoreEntry[]; engineUsed: string }> {
  const { campaign, puppet, cueText, recentStage } = params;
  const allowed = campaign.lore.filter((l) => {
    if (l.enabled === false) return false;
    if (l.layer === 'L4_kp_secret') return false;
    if (l.layer === 'L2_discovered' && !l.unlocked) return false;
    if (l.layer === 'L3_puppet' && l.ownerPuppetId !== puppet.id) return false;
    return true;
  });
  if (allowed.length === 0) return { lore: [], engineUsed: 'none' };

  const questions: Record<string, ClassifierQuestion> = {};
  for (const entry of allowed.slice(0, 10)) {
    questions[`wi_${entry.id}`] = {
      type: 'bool',
      instructions: `判断世界书条目《${entry.title}》（${entry.content.slice(0, 100)}）对角色「${puppet.name}」接下来的这一幕戏内表演是否真正相关。`,
      criteria: {
        true: '当前镜头、地点、对白或行动明显涉及该背景设定、人物关系或环境细节。',
        false: '与当前镜头无关，注入只会干扰表演。',
      },
    } satisfies ClassifierBoolQuestion;
  }

  const batch = await runSystemOneBatch({
    campaign,
    state: {
      puppet: puppet.name,
      location: campaign.currentLocation,
      cue: cueText.slice(0, 300),
      recentStage: recentStage.slice(-3).map((e) => `${e.speakerName}：${e.swipes[e.activeSwipe].slice(0, 180)}`),
    },
    questions,
    timeoutMs: 15000,
  });

  if (!batch.ok) {
    return { lore: [], engineUsed: 'fallback' };
  }

  const selected = allowed
    .filter((e) => (batch.bools[`wi_${e.id}`] ?? 0) >= 0.58)
    .sort((a, b) => (batch.bools[`wi_${b.id}`] ?? 0) - (batch.bools[`wi_${a.id}`] ?? 0));
  return { lore: selected, engineUsed: batch.engineUsed };
}

/**
 * 6. Stage OOC & Secret Leakage Guardrail: audits a puppet's draft performance before publishing.
 */
export async function auditPuppetPerformance(params: {
  campaign: CampaignSnapshot;
  puppet: PuppetCard;
  draftText: string;
}): Promise<{ pass: boolean; reason?: string; engineUsed: string }> {
  const { campaign, puppet, draftText } = params;
  const kpSecrets = campaign.lore
    .filter((l) => l.layer === 'L4_kp_secret')
    .map((l) => `${l.title}: ${l.content.slice(0, 80)}`);

  const batch = await runSystemOneBatch({
    campaign,
    state: {
      puppet: puppet.name,
      draftText: draftText.slice(0, 800),
      forbiddenKpSecrets: kpSecrets,
    },
    questions: {
      has_ooc_leak: {
        type: 'bool',
        instructions: '判断这段人偶舞台表演文本是否包含出戏的 OOC 术语（如提及骰子点数、检定、技能数值、系统提示、玩家名字、模型或规则框架）。',
        criteria: {
          true: '明确出现了 OOC 桌边术语、检定/骰子数值或打破第四面墙的系统说明。',
          false: '纯粹的第三人称文学叙事与角色戏内对白。',
        },
      } satisfies ClassifierBoolQuestion,
      leaks_forbidden_secret: {
        type: 'bool',
        instructions: '判断这段表演是否剧透了角色不该知道的 forbiddenKpSecrets（L4 KP 绝密真相）。',
        criteria: {
          true: '直接说破了角色按理无从知晓的 L4 幕后真相。',
          false: '严守了角色限知视角。',
        },
      } satisfies ClassifierBoolQuestion,
    },
    timeoutMs: 15000,
  });

  if (!batch.ok) return { pass: true, engineUsed: 'fallback_pass' };

  const oocProb = batch.bools.has_ooc_leak ?? 0;
  const secretProb = batch.bools.leaks_forbidden_secret ?? 0;
  if (oocProb >= 0.78) {
    return { pass: false, reason: `检测到 OOC 术语泄漏（概率 ${oocProb}）`, engineUsed: batch.engineUsed };
  }
  if (secretProb >= 0.78) {
    return { pass: false, reason: `检测到 L4 绝密超游剧透（概率 ${secretProb}）`, engineUsed: batch.engineUsed };
  }
  return { pass: true, engineUsed: batch.engineUsed };
}
