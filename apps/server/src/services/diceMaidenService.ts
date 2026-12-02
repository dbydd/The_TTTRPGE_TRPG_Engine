import type { ProjectManager } from '../db/projectManager';
import {
  DEFAULT_DICE_RULESET,
  evaluateAndJudgeCheck,
  getDifficultyLabel,
  isValidDiceDifficulty,
  isValidDiceRuleset,
  resolveCheckModifiers,
  type DiceRuleDirection,
  type DiceVerdict,
} from '../engine/dice';
import type { PiSessionHub } from '../engine/piSessionHub';
import type {
  CampaignSnapshot,
  ChatChannel,
  CheckModifier,
  DiceDifficulty,
  DiceRulesetId,
  PuppetCard,
  RollData,
  TableMessage,
} from '../types';
import { buildDefaultAvatarSvg, getKpAgent, nowLabel } from './context';
import type { RealtimeHub } from './realtimeHub';

export const DICE_MAIDEN_ID = 'system-dice-maiden';
export const DICE_MAIDEN_NAME = '骰娘 · 权威判定';
export const DICE_MAIDEN_AVATAR = buildDefaultAvatarSvg('D20', '#dfa12b');

export interface PendingCheckSpec {
  actorName: string;
  skill: string;
  expression?: string;
  target?: number | null;
  ruleDirection?: 'auto' | DiceRuleDirection;
  difficulty?: DiceDifficulty;
  secret?: boolean;
  reason?: string;
  body?: string;
  modifiers?: CheckModifier[];
}

export interface CreatePendingChecksParams {
  projectId: string;
  channelId: string;
  checks: PendingCheckSpec[];
  requestedBy?: string;
  authorNameOverride?: string;
  batchId?: string;
  excludeInjectAgentId?: string;
}

export interface AuthoritativeRollParams {
  projectId: string;
  channelId: string;
  actorName: string;
  skill: string;
  expression: string;
  target?: number | null;
  ruleDirection?: 'auto' | DiceRuleDirection;
  ruleset?: DiceRulesetId;
  difficulty?: DiceDifficulty;
  modifiers?: CheckModifier[];
  batchId?: string;
  secret?: boolean;
  reason?: string;
  requestedBy: string;
  /** If resolving an existing KP-issued pending check card, pass its messageId so the pending card updates in place. */
  pendingMessageId?: string;
  /** Optional agentId to exclude from peer silent injection (e.g. if that agent called the tool and receives the verdict in its tool result). */
  excludeInjectAgentId?: string;
  /** Internal flag used by resolvePendingBatch to broadcast once at end of batch if desired. */
  deferBroadcast?: boolean;
}

export interface AuthoritativeRollOutcome {
  verdict: DiceVerdict;
  noticeMessage: TableMessage;
  rollData: RollData;
  /** Unambiguous plain-text verdict string to return directly to LLM tool callers so they can NEVER hallucinate PASS on a FAIL. */
  llmVerdictPrompt: string;
}

export interface ResolvePendingBatchOutcome {
  outcomes: AuthoritativeRollOutcome[];
  resolvedMessageIds: string[];
  remainingPendingCount: number;
  batchId?: string;
}

function findPuppetByActorName(camp: CampaignSnapshot, actorName: string): PuppetCard | undefined {
  const clean = actorName.trim().toLowerCase();
  if (!clean) return undefined;
  return (
    camp.puppets.find((p) => p.name.trim().toLowerCase() === clean) ||
    camp.puppets.find(
      (p) =>
        clean.includes(p.name.trim().toLowerCase()) ||
        p.name.trim().toLowerCase().includes(clean)
    )
  );
}

/**
 * Authoritative Dice Maiden (`🎲 骰娘`) Service:
 * - Single source of truth for ALL CSPRNG rolls, modifier resolution & tiered pass/fail verdicts.
 * - Supports single & parallel batch pending checks (`batchId`) decoupled from Stage narration.
 * - Enforces secret-roll firewall (public notice hides numbers; full verdict sent ONLY to KP).
 * - Injects the exact authoritative verdict into every eligible Pi session so KP & players share identical ground truth.
 */
export class DiceMaidenService {
  private readonly projects: ProjectManager;
  private readonly realtime: RealtimeHub;
  private readonly getPiHub: () => PiSessionHub;
  private readonly onPendingCheckCreated?: (
    projectId: string,
    params: { messageId: string; channelId: string; actorName: string; skill: string }
  ) => void;
  private readonly onPendingCheckResolved?: (projectId: string, pendingMessageId: string) => void;

  constructor(deps: {
    projects: ProjectManager;
    realtime: RealtimeHub;
    getPiHub: () => PiSessionHub;
    onPendingCheckCreated?: (
      projectId: string,
      params: { messageId: string; channelId: string; actorName: string; skill: string }
    ) => void;
    onPendingCheckResolved?: (projectId: string, pendingMessageId: string) => void;
  }) {
    this.projects = deps.projects;
    this.realtime = deps.realtime;
    this.getPiHub = deps.getPiHub;
    this.onPendingCheckCreated = deps.onPendingCheckCreated;
    this.onPendingCheckResolved = deps.onPendingCheckResolved;
  }

  /**
   * Creates 1 or multiple parallel pending check cards in a channel (usable by both AI KP & Human KP).
   * Pre-computes attribute/skill/trait modifiers & difficulty threshold preview so players see transparent criteria.
   */
  async createPendingCheckCards(
    params: CreatePendingChecksParams
  ): Promise<{ messages: TableMessage[]; batchId: string }> {
    const store = this.projects.getStore(params.projectId);
    const camp = store.load();
    const ch: ChatChannel =
      camp.channels.find((c) => c.id === params.channelId) || camp.channels[0];
    const kpAgent = getKpAgent(camp);
    const ruleset: DiceRulesetId = isValidDiceRuleset(camp.diceRuleset)
      ? camp.diceRuleset
      : DEFAULT_DICE_RULESET;
    const batchId =
      params.batchId?.trim() ||
      `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const ts = nowLabel();
    const created: TableMessage[] = [];

    for (let i = 0; i < params.checks.length; i++) {
      const spec = params.checks[i];
      const actorName = (spec.actorName || '').trim() || '调查员';
      const skill = (spec.skill || '').trim() || '检定';
      const baseExpr = (spec.expression || '1d100').trim();
      const difficulty: DiceDifficulty = isValidDiceDifficulty(spec.difficulty)
        ? spec.difficulty
        : 'regular';
      const puppet = findPuppetByActorName(camp, actorName);

      const resolved = resolveCheckModifiers({
        puppet,
        skill,
        baseExpression: baseExpr,
        baseTarget: spec.target,
        ruleDirection: spec.ruleDirection || 'auto',
        difficulty,
        extraModifiers: spec.modifiers,
      });

      const isD100 = resolved.effectiveExpression.includes('d100');
      const dir: DiceRuleDirection =
        spec.ruleDirection && spec.ruleDirection !== 'auto'
          ? spec.ruleDirection
          : resolved.requiredTarget === null
            ? 'raw'
            : isD100
              ? 'lte'
              : 'gte';

      const targetVal = resolved.requiredTarget ?? (dir === 'raw' ? 0 : 50);
      const opLabel =
        dir === 'raw' ? '' : dir === 'lte' ? ` ≤ ${targetVal}` : ` ≥ ${targetVal}`;
      const diffBadge =
        difficulty !== 'regular' ? `（${getDifficultyLabel(difficulty)}难度）` : '';
      const reasonText = spec.reason?.trim() || '剧情行动检定';
      const msgId = `ooc-check-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 4)}`;

      const msg: TableMessage = {
        id: msgId,
        channel: ch.id,
        authorId: kpAgent?.id || 'kp-core',
        authorName: params.authorNameOverride || kpAgent?.name || 'KP',
        authorAvatarUrl: kpAgent?.avatarUrl,
        authorKind: 'kp',
        roleHint: spec.secret ? '发起暗骰检定' : params.checks.length > 1 ? '发起并行检定' : '发起检定',
        timestamp: ts,
        isWhisper: ch.kind !== 'main',
        body:
          spec.body?.trim() ||
          `请「${actorName}」过一个「${skill}」${spec.secret ? '暗骰' : ''}检定${diffBadge}（\`${resolved.effectiveExpression}${opLabel}\`）：${reasonText}`,
        roll: {
          id: `roll-kp-${Date.now()}-${i}`,
          batchId,
          actorName,
          skill,
          expression: baseExpr,
          target: resolved.effectiveTarget ?? targetVal,
          baseTarget: resolved.baseTarget ?? undefined,
          effectiveTarget: resolved.effectiveTarget ?? undefined,
          ruleset,
          difficulty,
          modifiers: resolved.appliedModifiers.length > 0 ? resolved.appliedModifiers : undefined,
          modifierBreakdown: resolved.modifierBreakdown || undefined,
          ruleDirection: dir,
          adjudicatedBy: 'dice_maiden',
          requestedBy: params.requestedBy || params.authorNameOverride || kpAgent?.name || 'KP',
          secret: Boolean(spec.secret),
          pending: true,
          reason: reasonText,
        },
      };
      camp.tableMessages.push(msg);
      created.push(msg);
    }

    store.save(camp);
    for (const msg of created) {
      this.onPendingCheckCreated?.(params.projectId, {
        messageId: msg.id,
        channelId: ch.id,
        actorName: msg.roll!.actorName,
        skill: msg.roll!.skill,
      });
    }
    const refreshed = store.load();
    this.realtime.broadcastCampaign(refreshed);

    const piHub = this.getPiHub();
    for (const msg of created) {
      await piHub.injectTableMessageToPeers(camp.id, msg, {
        triggerTurn: false,
        excludeAgentIds: params.excludeInjectAgentId ? [params.excludeInjectAgentId] : [],
      });
    }

    return { messages: created, batchId };
  }

  async issueAuthoritativeRoll(
    params: AuthoritativeRollParams
  ): Promise<AuthoritativeRollOutcome> {
    const store = this.projects.getStore(params.projectId);
    const camp = store.load();
    const ch: ChatChannel =
      camp.channels.find((c) => c.id === params.channelId) || camp.channels[0];
    const ts = nowLabel();
    const secret = Boolean(params.secret);

    const pendingMsg = params.pendingMessageId
      ? camp.tableMessages.find((m) => m.id === params.pendingMessageId)
      : undefined;
    const pendingRoll = pendingMsg?.roll;

    const ruleset: DiceRulesetId = isValidDiceRuleset(
      params.ruleset ?? pendingRoll?.ruleset ?? camp.diceRuleset
    )
      ? ((params.ruleset ?? pendingRoll?.ruleset ?? camp.diceRuleset) as DiceRulesetId)
      : DEFAULT_DICE_RULESET;

    const difficulty: DiceDifficulty = isValidDiceDifficulty(
      params.difficulty ?? pendingRoll?.difficulty
    )
      ? ((params.difficulty ?? pendingRoll?.difficulty) as DiceDifficulty)
      : 'regular';

    const puppet = findPuppetByActorName(camp, params.actorName);
    const explicitModifiers = params.modifiers ?? pendingRoll?.modifiers;
    // If pending card already pre-applied puppet traits into `pendingRoll.modifiers`, avoid double-counting traits
    const alreadyBakedModifiers = Boolean(pendingRoll?.modifiers && !params.modifiers);

    const verdict = evaluateAndJudgeCheck({
      expression: params.expression || '1d100',
      target: pendingRoll?.baseTarget ?? params.target,
      ruleDirection: params.ruleDirection || 'auto',
      ruleset,
      difficulty,
      puppet: alreadyBakedModifiers ? undefined : puppet,
      skill: params.skill,
      modifiers: explicitModifiers,
    });

    const batchId = params.batchId ?? pendingRoll?.batchId;
    const rollId = `roll-dm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const fullRollData: RollData = {
      id: rollId,
      batchId,
      actorName: params.actorName,
      skill: params.skill || '检定',
      expression: verdict.evalResult.expression,
      target: verdict.target ?? 0,
      baseTarget: verdict.baseTarget ?? undefined,
      effectiveTarget: verdict.effectiveTarget ?? undefined,
      ruleset: verdict.ruleset,
      difficulty: verdict.difficulty,
      modifiers: verdict.appliedModifiers.length > 0 ? verdict.appliedModifiers : undefined,
      modifierBreakdown: verdict.modifierBreakdown || undefined,
      thresholdScaleText: verdict.thresholdScaleText || undefined,
      achievedTierLabel: verdict.achievedTierLabel,
      margin: verdict.margin ?? undefined,
      rolled: verdict.evalResult.total,
      detailRolls: verdict.evalResult.rolls,
      outcome: verdict.outcome,
      ruleDirection: verdict.ruleDirection,
      passed: verdict.passed,
      comparisonText: verdict.comparisonText,
      verdictText: verdict.verdictBanner,
      adjudicatedBy: 'dice_maiden',
      requestedBy: params.requestedBy,
      secret,
      pending: false,
      reason: params.reason?.trim()
        ? `${params.reason.trim()}（CSPRNG 原始骰面：[${verdict.evalResult.rolls.join(', ')}]）`
        : `CSPRNG 原始骰面：[${verdict.evalResult.rolls.join(', ')}]`,
    };

    // If resolving an existing pending KP check card, update it cleanly in place
    if (pendingMsg?.roll) {
      pendingMsg.roll.expression = fullRollData.expression;
      pendingMsg.roll.target = fullRollData.target;
      pendingMsg.roll.baseTarget = fullRollData.baseTarget;
      pendingMsg.roll.effectiveTarget = fullRollData.effectiveTarget;
      pendingMsg.roll.ruleset = fullRollData.ruleset;
      pendingMsg.roll.difficulty = fullRollData.difficulty;
      pendingMsg.roll.modifiers = fullRollData.modifiers;
      pendingMsg.roll.modifierBreakdown = fullRollData.modifierBreakdown;
      pendingMsg.roll.thresholdScaleText = fullRollData.thresholdScaleText;
      pendingMsg.roll.achievedTierLabel = secret ? undefined : fullRollData.achievedTierLabel;
      pendingMsg.roll.margin = secret ? undefined : fullRollData.margin;
      pendingMsg.roll.rolled = secret ? undefined : fullRollData.rolled;
      pendingMsg.roll.detailRolls = secret ? undefined : fullRollData.detailRolls;
      pendingMsg.roll.outcome = secret ? undefined : fullRollData.outcome;
      pendingMsg.roll.ruleDirection = fullRollData.ruleDirection;
      pendingMsg.roll.passed = secret ? undefined : fullRollData.passed;
      pendingMsg.roll.comparisonText = secret ? '暗骰结果已密送 KP' : fullRollData.comparisonText;
      pendingMsg.roll.verdictText = secret ? '🔒 暗骰已结算（仅 KP 可见）' : fullRollData.verdictText;
      pendingMsg.roll.adjudicatedBy = 'dice_maiden';
      pendingMsg.roll.pending = false;
    }

    // Build unified Dice Maiden authoritative announcement message
    const kpSecretSummary = `${verdict.verdictBanner} ｜ ${verdict.comparisonText} ｜ 原始骰面 [${verdict.evalResult.rolls.join(', ')}]${verdict.modifierBreakdown ? ` ｜ ${verdict.modifierBreakdown}` : ''}`;
    if (pendingMsg?.roll && secret) {
      pendingMsg.roll.kpOnlyVerdict = kpSecretSummary;
    }
    const publicRollData: RollData = secret
      ? {
          ...fullRollData,
          rolled: undefined,
          detailRolls: undefined,
          outcome: undefined,
          passed: undefined,
          margin: undefined,
          achievedTierLabel: undefined,
          comparisonText: '暗骰明细已加密，仅 KP 可见',
          verdictText: '🔒 暗骰已掷出 · 完整点数与成败已密送 KP 裁决',
          kpOnlyVerdict: kpSecretSummary,
          reason: params.reason?.trim() || 'KP 暗骰检定（点数已隐藏）',
        }
      : fullRollData;

    const publicBody = secret
      ? `**【暗骰判定通知】** 角色「${params.actorName}」执行了「${fullRollData.skill}」暗骰（\`${fullRollData.expression}\`），真实点数与成败结论已密送 **KP**，请等待 KP 裁决后续现象。`
      : [
          `**${verdict.verdictBanner}**`,
          `角色：**${params.actorName}** · 检定：**${fullRollData.skill}** · 判据：${verdict.comparisonText} · 原始骰面 \`[${verdict.evalResult.rolls.join(', ')}]\``,
          verdict.modifierBreakdown ? `修正拆解：${verdict.modifierBreakdown}` : '',
          verdict.thresholdScaleText ? `${verdict.thresholdScaleText}` : '',
          verdict.passed === false
            ? `> ⚠️ 权威骰娘已裁定本次检定**失败（${verdict.outcomeLabel}）**，所有玩家严禁改判或口糊为成功；剧情后果请以 **KP** 最终裁决为准。`
            : verdict.passed === true
              ? `> ✓ 权威骰娘已裁定本次检定**通过（${verdict.outcomeLabel}）**；具体剧情进展与线索收益请以 **KP** 最终裁决为准。`
              : `> 🎲 权威点数已锁定，具体结算效果请以 **KP** 裁决为准。`,
        ]
          .filter(Boolean)
          .join('\n');

    const noticeMessage: TableMessage = {
      id: `ooc-dice-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      channel: ch.id,
      authorId: DICE_MAIDEN_ID,
      authorName: DICE_MAIDEN_NAME,
      authorAvatarUrl: DICE_MAIDEN_AVATAR,
      authorKind: 'system',
      roleHint: secret
        ? '🔒 暗骰密送 KP'
        : verdict.passed === true
          ? `✅ ${verdict.outcomeLabel}`
          : verdict.passed === false
            ? `❌ ${verdict.outcomeLabel}`
            : '🎲 纯掷骰',
      timestamp: ts,
      isWhisper: ch.kind !== 'main',
      body: publicBody,
      roll: publicRollData,
      toolTrace: [
        {
          tool: 'dice_maiden_csprng',
          summary: secret
            ? `${params.actorName} 暗骰 ${fullRollData.expression}（结果已密送 KP）`
            : `${params.actorName} · ${fullRollData.skill}：${verdict.verdictBanner}`,
        },
      ],
    };

    camp.tableMessages.push(noticeMessage);
    store.save(camp);
    if (params.pendingMessageId) {
      this.onPendingCheckResolved?.(params.projectId, params.pendingMessageId);
      if (!params.deferBroadcast) {
        const refreshed = store.load();
        this.realtime.broadcastCampaign(refreshed);
      }
    } else if (!params.deferBroadcast) {
      this.realtime.broadcastCampaign(camp);
    }

    const llmVerdictPrompt = this.formatLlmVerdictText(params, fullRollData, verdict, ch);

    // Sync authoritative verdict into Pi sessions (silent observation — never triggers premature Stage landing!)
    const piHub = this.getPiHub();
    const kpAgent = getKpAgent(camp);
    if (secret) {
      const otherAgentIds = camp.agents
        .filter((a) => a.kind !== 'human_pl' && a.id !== kpAgent?.id)
        .map((a) => a.id);

      if (kpAgent && kpAgent.id !== params.excludeInjectAgentId) {
        const kpSecretMsg: TableMessage = {
          ...noticeMessage,
          body: `[🔒 骰娘暗骰密报 · 仅 KP 可见]\n${llmVerdictPrompt}`,
          roll: fullRollData,
        };
        await piHub.injectTableMessageToPeers(camp.id, kpSecretMsg, {
          triggerTurn: false,
          excludeAgentIds: otherAgentIds,
        });
      }
      await piHub.injectTableMessageToPeers(camp.id, noticeMessage, {
        triggerTurn: false,
        excludeAgentIds: [
          ...(kpAgent ? [kpAgent.id] : []),
          ...(params.excludeInjectAgentId ? [params.excludeInjectAgentId] : []),
        ],
      });
    } else {
      const broadcastMsgForAi: TableMessage = {
        ...noticeMessage,
        body: llmVerdictPrompt,
      };
      await piHub.injectTableMessageToPeers(camp.id, broadcastMsgForAi, {
        triggerTurn: false,
        excludeAgentIds: params.excludeInjectAgentId ? [params.excludeInjectAgentId] : [],
      });
    }

    return {
      verdict,
      noticeMessage,
      rollData: fullRollData,
      llmVerdictPrompt,
    };
  }

  /**
   * Resolves multiple pending check cards in one fast parallel sweep without prematurely
   * triggering Stage narration or puppet reactions.
   */
  async resolvePendingBatch(params: {
    projectId: string;
    channelId: string;
    messageIds?: string[];
    batchId?: string;
    requestedBy: string;
  }): Promise<ResolvePendingBatchOutcome> {
    const store = this.projects.getStore(params.projectId);
    const camp = store.load();
    const ch: ChatChannel =
      camp.channels.find((c) => c.id === params.channelId) || camp.channels[0];

    const idFilter = params.messageIds?.length ? new Set(params.messageIds) : null;
    const targets = camp.tableMessages.filter((m) => {
      if (m.channel !== ch.id || !m.roll?.pending) return false;
      if (idFilter && !idFilter.has(m.id)) return false;
      if (params.batchId && m.roll.batchId !== params.batchId) return false;
      return true;
    });

    const outcomes: AuthoritativeRollOutcome[] = [];
    const resolvedMessageIds: string[] = [];
    let resolvedBatchId = params.batchId;

    for (let i = 0; i < targets.length; i++) {
      const msg = targets[i];
      const spec = msg.roll!;
      if (!resolvedBatchId && spec.batchId) resolvedBatchId = spec.batchId;
      const isLast = i === targets.length - 1;
      const outcome = await this.issueAuthoritativeRoll({
        projectId: params.projectId,
        channelId: ch.id,
        actorName: spec.actorName,
        skill: spec.skill,
        expression: spec.expression,
        target: spec.baseTarget ?? (spec.target > 0 ? spec.target : undefined),
        ruleDirection: spec.ruleDirection || 'auto',
        ruleset: spec.ruleset,
        difficulty: spec.difficulty,
        modifiers: spec.modifiers,
        batchId: spec.batchId,
        secret: Boolean(spec.secret),
        reason: spec.reason,
        requestedBy: params.requestedBy,
        pendingMessageId: msg.id,
        deferBroadcast: !isLast,
      });
      outcomes.push(outcome);
      resolvedMessageIds.push(msg.id);
    }

    const finalCamp = store.load();
    if (targets.length === 0) {
      return {
        outcomes: [],
        resolvedMessageIds: [],
        remainingPendingCount: finalCamp.tableMessages.filter(
          (m) => m.channel === ch.id && m.roll?.pending
        ).length,
        batchId: resolvedBatchId,
      };
    }

    this.realtime.broadcastCampaign(finalCamp);
    const remainingPendingCount = finalCamp.tableMessages.filter(
      (m) => m.channel === ch.id && m.roll?.pending
    ).length;

    return {
      outcomes,
      resolvedMessageIds,
      remainingPendingCount,
      batchId: resolvedBatchId,
    };
  }

  private formatLlmVerdictText(
    params: AuthoritativeRollParams,
    roll: RollData,
    verdict: DiceVerdict,
    ch: ChatChannel
  ): string {
    return [
      `[🎲 权威骰娘判定通知 · 频道「${ch.name}」(${ch.id})]`,
      `发起方：${params.requestedBy} ｜ 检定角色：${roll.actorName} ｜ 技能：${roll.skill}`,
      `规则与算式：${verdict.comparisonText} ｜ 原始骰面：[${verdict.evalResult.rolls.join(', ')}]`,
      verdict.modifierBreakdown ? `属性/特质修正：${verdict.modifierBreakdown}` : '',
      verdict.thresholdScaleText ? `等级标尺：${verdict.thresholdScaleText}` : '',
      `权威结论：${verdict.verdictBanner}`,
      params.reason?.trim() ? `检定情境：${params.reason.trim()}` : '',
      verdict.passed === false
        ? `【不可违背铁律】本次检定明确为「❌ ${verdict.outcomeLabel}（未通过）」！绝对禁止任何角色将其改判或口糊为“成功/PASS”；具体后果由 KP 统一裁决。`
        : verdict.passed === true
          ? `【不可违背铁律】本次检定明确为「✅ ${verdict.outcomeLabel}（通过）」！具体收益与舞台演出由 KP 统一裁决。`
          : `【不可违背铁律】以上点数由权威骰娘 CSPRNG 锁定，请 KP 据此裁决效果。`,
    ]
      .filter(Boolean)
      .join('\n');
  }
}
