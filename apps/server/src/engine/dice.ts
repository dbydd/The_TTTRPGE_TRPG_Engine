import { randomInt } from 'node:crypto';
import type {
  CheckModifier,
  DiceDifficulty,
  DiceRulesetId,
  PuppetCard,
  RollData,
} from '../types';

export interface DiceEvalResult {
  total: number;
  rolls: number[];
  expression: string;
}

export type DiceOutcome = NonNullable<RollData['outcome']>;
export type DiceRuleDirection = NonNullable<RollData['ruleDirection']>;

export const DEFAULT_DICE_RULESET: DiceRulesetId = 'graded_8tier';

export interface ResolvedCheckModifiers {
  effectiveExpression: string;
  baseTarget: number | null;
  effectiveTarget: number | null;
  requiredTarget: number | null;
  rollDelta: number;
  appliedModifiers: CheckModifier[];
  modifierBreakdown: string;
  difficulty: DiceDifficulty;
}

export interface DiceVerdict {
  evalResult: DiceEvalResult;
  target: number | null;
  baseTarget: number | null;
  effectiveTarget: number | null;
  ruleset: DiceRulesetId;
  difficulty: DiceDifficulty;
  ruleDirection: DiceRuleDirection;
  outcome: DiceOutcome;
  outcomeLabel: string;
  achievedTierLabel?: string;
  passed: boolean | null;
  margin: number | null;
  appliedModifiers: CheckModifier[];
  modifierBreakdown: string;
  thresholdScaleText: string;
  comparisonText: string;
  verdictBanner: string;
}

export function isValidDiceRuleset(v: unknown): v is DiceRulesetId {
  return v === 'graded_8tier' || v === 'coc7_classic' || v === 'pf2e_4tier';
}

export function isValidDiceDifficulty(v: unknown): v is DiceDifficulty {
  return v === 'regular' || v === 'hard' || v === 'extreme';
}

export function getDifficultyLabel(difficulty: DiceDifficulty): string {
  switch (difficulty) {
    case 'hard':
      return '困难';
    case 'extreme':
      return '极限';
    default:
      return '普通';
  }
}

export function getRulesetLabel(ruleset: DiceRulesetId): string {
  switch (ruleset) {
    case 'coc7_classic':
      return 'CoC 7th 经典 6 档';
    case 'pf2e_4tier':
      return 'PF2e/D20 暴击 4 档';
    default:
      return '对称 8 档阶梯';
  }
}

/**
 * Cryptographically-backed authoritative TRPG dice engine.
 * Supports: 1d100, 2d6+3, 4d6kh3, 2d20kl1, 1d100b1 (COC bonus), 1d100p1 (COC penalty).
 */
export function evaluateDice(expression: string): DiceEvalResult {
  const clean = expression.trim().toLowerCase().replace(/\s+/g, '');

  // COC 7th bonus/penalty die: 1d100b1 or 1d100p2 (with optional +/-M)
  const cocMatch = clean.match(/^1d100([bp])(\d+)([+-]\d+)?$/);
  if (cocMatch) {
    const mode = cocMatch[1];
    const extra = Math.min(3, Math.max(1, Number(cocMatch[2])));
    const mod = cocMatch[3] ? Number(cocMatch[3]) : 0;
    const ones = randomInt(0, 10);
    const tensPool: number[] = [];
    for (let i = 0; i <= extra; i++) {
      tensPool.push(randomInt(0, 10));
    }
    const candidates = tensPool.map((t) => {
      const val = t * 10 + ones;
      return val === 0 ? 100 : val;
    });
    const baseTotal = mode === 'b' ? Math.min(...candidates) : Math.max(...candidates);
    const total = mod !== 0 ? Math.max(1, Math.min(100, baseTotal + mod)) : baseTotal;
    return { total, rolls: candidates, expression: clean };
  }

  // Keep highest / lowest: e.g. 4d6kh3 or 2d20kl1 or 2d20kh1+4
  const keepMatch = clean.match(/^(\d+)d(\d+)(kh|kl)(\d+)([+-]\d+)?$/);
  if (keepMatch) {
    const count = Math.min(30, Math.max(1, Number(keepMatch[1])));
    const sides = Math.min(1000, Math.max(2, Number(keepMatch[2])));
    const mode = keepMatch[3];
    const keep = Math.min(count, Math.max(1, Number(keepMatch[4])));
    const mod = keepMatch[5] ? Number(keepMatch[5]) : 0;
    const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
    const sorted = [...rolls].sort((a, b) => (mode === 'kh' ? b - a : a - b));
    const total = sorted.slice(0, keep).reduce((acc, n) => acc + n, 0) + mod;
    return { total, rolls, expression: clean };
  }

  // Standard NdS(+/-M)
  const stdMatch = clean.match(/^(\d*)d(\d+)([+-]\d+)?$/);
  if (stdMatch) {
    const count = Math.min(50, Math.max(1, Number(stdMatch[1] || 1)));
    const sides = Math.min(1000, Math.max(2, Number(stdMatch[2])));
    const mod = stdMatch[3] ? Number(stdMatch[3]) : 0;
    const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
    const total = rolls.reduce((acc, n) => acc + n, 0) + mod;
    return { total, rolls, expression: clean };
  }

  // Fallback to 1d100
  const fallback = randomInt(1, 101);
  return { total: fallback, rolls: [fallback], expression: '1d100' };
}

function matchesSkillPattern(skill: string, pattern: string): boolean {
  const s = skill.trim().toLowerCase();
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p === '*' || p === 'all' || p === '全部') return true;
  if (!s) return false;
  if (s === p || s.includes(p) || p.includes(s)) return true;
  const parts = s.split(/[\s/／,，、·]+/).filter(Boolean);
  return parts.some((part) => part === p || part.includes(p) || p.includes(part));
}

function lookupPuppetSkillOrAttribute(
  puppet: PuppetCard | undefined,
  skill: string
): { value: number; source: string; label: string } | null {
  if (!puppet || !skill.trim()) return null;
  const sp = puppet.stateProjection;
  if (sp.skills) {
    for (const [k, v] of Object.entries(sp.skills)) {
      if (typeof v === 'number' && Number.isFinite(v) && matchesSkillPattern(skill, k)) {
        return { value: v, source: `skill:${k}`, label: `技能[${k}]` };
      }
    }
  }
  if (sp.attributes) {
    for (const [k, v] of Object.entries(sp.attributes)) {
      if (typeof v === 'number' && Number.isFinite(v) && matchesSkillPattern(skill, k)) {
        return { value: v, source: `attribute:${k}`, label: `属性[${k}]` };
      }
    }
  }
  return null;
}

function applyExpressionMods(
  baseExpression: string,
  rollDelta: number,
  netBonusDice: number,
  netAdvantage: number
): string {
  let expr = (baseExpression || '1d100').trim().toLowerCase().replace(/\s+/g, '');

  // Apply COC bonus/penalty dice onto plain 1d100
  if (netBonusDice !== 0) {
    const cocExisting = expr.match(/^1d100([bp])(\d+)([+-]\d+)?$/);
    if (cocExisting) {
      const prevSigned = cocExisting[1] === 'b' ? Number(cocExisting[2]) : -Number(cocExisting[2]);
      const combined = Math.max(-3, Math.min(3, prevSigned + netBonusDice));
      const suffix = cocExisting[3] || '';
      expr =
        combined === 0
          ? `1d100${suffix}`
          : `1d100${combined > 0 ? 'b' : 'p'}${Math.abs(combined)}${suffix}`;
    } else if (/^1?d100([+-]\d+)?$/.test(expr)) {
      const m = expr.match(/^1?d100([+-]\d+)?$/);
      const combined = Math.max(-3, Math.min(3, netBonusDice));
      expr = `1d100${combined > 0 ? 'b' : 'p'}${Math.abs(combined)}${m?.[1] || ''}`;
    }
  }

  // Apply D20 advantage/disadvantage onto plain 1d20
  if (netAdvantage !== 0) {
    const d20Match = expr.match(/^1?d20([+-]\d+)?$/);
    if (d20Match) {
      expr = `2d20${netAdvantage > 0 ? 'kh1' : 'kl1'}${d20Match[1] || ''}`;
    }
  }

  // Fold numeric roll_delta into expression trailing (+/-M)
  if (rollDelta !== 0) {
    const modMatch = expr.match(/^(.+?)([+-]\d+)$/);
    if (modMatch) {
      const combined = Number(modMatch[2]) + rollDelta;
      expr = combined === 0 ? modMatch[1] : `${modMatch[1]}${combined > 0 ? `+${combined}` : combined}`;
    } else {
      expr = `${expr}${rollDelta > 0 ? `+${rollDelta}` : rollDelta}`;
    }
  }

  return expr;
}

/**
 * Rule-agnostic modifier & attribute/trait resolver:
 * Collects applicable modifiers from `puppet.stateProjection.{skills, attributes, traits}`
 * plus explicit KP/situational `extraModifiers`, producing an auditable breakdown string.
 */
export function resolveCheckModifiers(params: {
  puppet?: PuppetCard;
  skill?: string;
  baseExpression: string;
  baseTarget?: number | null;
  ruleDirection?: 'auto' | DiceRuleDirection;
  difficulty?: DiceDifficulty;
  extraModifiers?: CheckModifier[];
}): ResolvedCheckModifiers {
  const { puppet, skill = '', baseExpression, extraModifiers = [] } = params;
  const difficulty: DiceDifficulty = isValidDiceDifficulty(params.difficulty)
    ? params.difficulty
    : 'regular';

  const cleanExpr = (baseExpression || '1d100').trim().toLowerCase().replace(/\s+/g, '');
  const isD100 = cleanExpr.includes('d100');
  const inferredDir: DiceRuleDirection =
    params.ruleDirection && params.ruleDirection !== 'auto'
      ? params.ruleDirection
      : isD100
        ? 'lte'
        : 'gte';

  // Auto-resolve base target from puppet's skills/attributes if target omitted for d100 checks
  let baseTarget =
    typeof params.baseTarget === 'number' && Number.isFinite(params.baseTarget) && params.baseTarget > 0
      ? Math.round(params.baseTarget)
      : null;
  let baseTargetLabel = baseTarget !== null ? `基础 ${baseTarget}` : '';

  if (baseTarget === null && inferredDir === 'lte' && puppet && skill) {
    const found = lookupPuppetSkillOrAttribute(puppet, skill);
    if (found && found.value > 0) {
      baseTarget = Math.round(found.value);
      baseTargetLabel = `${found.label} ${baseTarget}`;
    }
  }

  // Collect matching active trait modifiers from puppet.stateProjection.traits
  const collected: CheckModifier[] = [];
  if (puppet?.stateProjection.traits?.length) {
    for (const trait of puppet.stateProjection.traits) {
      if (trait.active === false) continue;
      for (const mod of trait.modifiers || []) {
        const applies =
          !mod.appliesTo ||
          mod.appliesTo.length === 0 ||
          mod.appliesTo.some((pat) => matchesSkillPattern(skill, pat));
        if (!applies) continue;
        collected.push({
          ...mod,
          source: mod.source || `trait:${trait.id}`,
          label: mod.label || `特质[${trait.name}]`,
        });
      }
    }
  }

  // Append explicit KP/situational modifiers
  for (const mod of extraModifiers) {
    if (!mod || typeof mod.value !== 'number' || !Number.isFinite(mod.value)) continue;
    if (mod.value === 0) continue;
    collected.push({
      ...mod,
      source: mod.source || 'kp_ruling',
      label: mod.label || mod.source || '修正',
    });
  }

  let targetDelta = 0;
  let rollDelta = 0;
  let netBonusDice = 0;
  let netAdvantage = 0;
  const targetParts: string[] = [];
  const rollParts: string[] = [];

  for (const mod of collected) {
    const v = Math.round(mod.value);
    if (v === 0) continue;
    switch (mod.kind) {
      case 'target_delta':
        targetDelta += v;
        targetParts.push(`${mod.label} ${v > 0 ? `+${v}` : v}`);
        break;
      case 'roll_delta':
        rollDelta += v;
        rollParts.push(`${mod.label} ${v > 0 ? `+${v}` : v}`);
        break;
      case 'bonus_die':
        netBonusDice += Math.abs(v);
        rollParts.push(`${mod.label} +${Math.abs(v)}奖励骰`);
        break;
      case 'penalty_die':
        netBonusDice -= Math.abs(v);
        rollParts.push(`${mod.label} +${Math.abs(v)}惩罚骰`);
        break;
      case 'advantage':
        netAdvantage += Math.abs(v);
        rollParts.push(`${mod.label} 优势`);
        break;
      case 'disadvantage':
        netAdvantage -= Math.abs(v);
        rollParts.push(`${mod.label} 劣势`);
        break;
    }
  }

  const effectiveTarget =
    baseTarget !== null
      ? Math.max(1, inferredDir === 'lte' ? Math.min(99, baseTarget + targetDelta) : baseTarget + targetDelta)
      : null;

  let requiredTarget = effectiveTarget;
  if (effectiveTarget !== null) {
    if (inferredDir === 'lte') {
      if (difficulty === 'hard') requiredTarget = Math.max(1, Math.floor(effectiveTarget / 2));
      else if (difficulty === 'extreme') requiredTarget = Math.max(1, Math.floor(effectiveTarget / 5));
    } else if (inferredDir === 'gte') {
      if (difficulty === 'hard') requiredTarget = effectiveTarget + 5;
      else if (difficulty === 'extreme') requiredTarget = effectiveTarget + 10;
    }
  }

  const effectiveExpression = applyExpressionMods(
    baseExpression || '1d100',
    rollDelta,
    netBonusDice,
    netAdvantage
  );

  const segments: string[] = [];
  if (baseTarget !== null && (targetParts.length > 0 || difficulty !== 'regular')) {
    const modSeg = targetParts.length > 0 ? ` ${targetParts.map((p) => (p.includes('-') ? p : `+ ${p}`)).join(' ')}` : '';
    const diffSeg =
      difficulty !== 'regular' && requiredTarget !== effectiveTarget
        ? ` → ${getDifficultyLabel(difficulty)}要求 ${requiredTarget}`
        : '';
    segments.push(`${baseTargetLabel}${modSeg} = 有效目标 ${effectiveTarget}${diffSeg}`);
  }
  if (rollParts.length > 0) {
    segments.push(`掷骰修正：${cleanExpr}（${rollParts.join('、')}）→ ${effectiveExpression}`);
  }

  return {
    effectiveExpression,
    baseTarget,
    effectiveTarget,
    requiredTarget,
    rollDelta,
    appliedModifiers: collected,
    modifierBreakdown: segments.join(' ｜ '),
    difficulty,
  };
}

export function getOutcomeLabel(outcome: DiceOutcome): string {
  switch (outcome) {
    case 'critical':
      return '大成功';
    case 'extreme':
      return '极限成功';
    case 'hard':
      return '困难成功';
    case 'success':
      return '普通成功';
    case 'partial_fail':
      return '险败';
    case 'fail':
      return '普通失败';
    case 'severe_fail':
      return '严重失败';
    case 'fumble':
      return '大失败';
    case 'raw':
      return '纯点数';
  }
}

export function isOutcomePassed(outcome: DiceOutcome): boolean | null {
  if (outcome === 'raw') return null;
  return (
    outcome === 'critical' ||
    outcome === 'extreme' ||
    outcome === 'hard' ||
    outcome === 'success'
  );
}

interface PercentileThresholds {
  critMax: number;
  extremeMax: number;
  hardMax: number;
  regularMax: number;
  requiredMax: number;
  partialFailMax: number;
  normalFailMax: number;
  severeFailMax: number;
  fumbleMin: number;
}

function computePercentileThresholds(
  target: number,
  ruleset: DiceRulesetId,
  difficulty: DiceDifficulty = 'regular'
): PercentileThresholds {
  const regularMax = Math.max(1, Math.min(99, Math.round(target)));
  const extremeMax = Math.max(1, Math.floor(regularMax / 5));
  const hardMax = Math.max(1, Math.floor(regularMax / 2));
  const requiredMax =
    difficulty === 'extreme' ? extremeMax : difficulty === 'hard' ? hardMax : regularMax;

  const critMax =
    ruleset === 'coc7_classic'
      ? 1
      : ruleset === 'pf2e_4tier'
        ? Math.max(1, requiredMax - 10)
        : Math.min(5, requiredMax);
  const fumbleMin =
    ruleset === 'coc7_classic'
      ? regularMax < 50
        ? 96
        : 100
      : ruleset === 'pf2e_4tier'
        ? Math.min(100, requiredMax + 10)
        : Math.max(requiredMax + 1, 96);

  const partialFailMax = Math.min(fumbleMin - 1, requiredMax + 10);
  const remainingFail = Math.max(0, fumbleMin - 1 - partialFailMax);
  const normalFailMax = Math.min(fumbleMin - 1, partialFailMax + Math.ceil(remainingFail / 2));
  const severeFailMax = fumbleMin - 1;

  return {
    critMax,
    extremeMax,
    hardMax,
    regularMax,
    requiredMax,
    partialFailMax,
    normalFailMax,
    severeFailMax,
    fumbleMin,
  };
}

function formatPercentileScale(
  th: PercentileThresholds,
  ruleset: DiceRulesetId,
  difficulty: DiceDifficulty
): string {
  const diffNote =
    difficulty !== 'regular'
      ? `（要求：${getDifficultyLabel(difficulty)} ≤ ${th.requiredMax}）`
      : '';
  if (ruleset === 'coc7_classic') {
    return `标尺[CoC7]：大成=${th.critMax} · 极限≤${th.extremeMax} · 困难≤${th.hardMax} · 普通≤${th.regularMax}｜失败>${th.requiredMax} · 大败≥${th.fumbleMin}${diffNote}`;
  }
  if (ruleset === 'pf2e_4tier') {
    return `标尺[PF2e 4档]：大成≤${th.critMax} · 成功≤${th.requiredMax}｜失败<${th.fumbleMin} · 大败≥${th.fumbleMin}${diffNote}`;
  }
  const failSegs: string[] = [];
  if (th.partialFailMax > th.requiredMax) {
    failSegs.push(`险败≤${th.partialFailMax}`);
  }
  if (th.normalFailMax > th.partialFailMax) {
    failSegs.push(`普通失败≤${th.normalFailMax}`);
  }
  if (th.severeFailMax > th.normalFailMax) {
    failSegs.push(`严重失败≤${th.severeFailMax}`);
  }
  failSegs.push(`大败≥${th.fumbleMin}`);
  return `标尺[8档]：大成≤${th.critMax} · 极限≤${th.extremeMax} · 困难≤${th.hardMax} · 普通≤${th.regularMax}｜${failSegs.join(' · ')}${diffNote}`;
}

export function gradePercentileCheck(
  rolled: number,
  target: number,
  ruleset: DiceRulesetId = DEFAULT_DICE_RULESET,
  difficulty: DiceDifficulty = 'regular'
): DiceOutcome {
  const th = computePercentileThresholds(target, ruleset, difficulty);

  // Fumble check first
  if (rolled === 100) return 'fumble';
  if (ruleset === 'pf2e_4tier') {
    if (rolled >= th.fumbleMin) return 'fumble';
  } else {
    if (rolled >= 96 && (th.regularMax < 50 || rolled > th.requiredMax)) return 'fumble';
  }

  // Success side (must beat requiredMax for the requested difficulty!)
  if (rolled <= th.requiredMax) {
    if (ruleset === 'coc7_classic') {
      if (rolled === 1) return 'critical';
      if (rolled <= th.extremeMax) return 'extreme';
      if (rolled <= th.hardMax) return 'hard';
      return 'success';
    }
    if (ruleset === 'pf2e_4tier') {
      if (rolled === 1 || rolled <= th.critMax) return 'critical';
      return 'success';
    }
    // graded_8tier
    if (rolled === 1 || rolled <= th.critMax) return 'critical';
    if (rolled <= th.extremeMax) return 'extreme';
    if (rolled <= th.hardMax) return 'hard';
    return 'success';
  }

  // Failure side
  if (ruleset === 'coc7_classic' || ruleset === 'pf2e_4tier') {
    return 'fail';
  }

  // Symmetric 4-tier failure ladder in `graded_8tier`:
  // partial_fail (险败) -> fail (普通失败) -> severe_fail (严重失败) -> fumble (大失败)
  if (rolled <= th.partialFailMax) return 'partial_fail';
  if (rolled <= th.normalFailMax) return 'fail';
  return 'severe_fail';
}

function gradeRollOverCheck(params: {
  total: number;
  requiredTarget: number;
  nat: number | null;
  ruleset: DiceRulesetId;
}): { outcome: DiceOutcome; scaleText: string } {
  const { total, requiredTarget, nat, ruleset } = params;
  const margin = total - requiredTarget;

  if (ruleset === 'pf2e_4tier') {
    let outcome: DiceOutcome;
    if (nat === 20 || margin >= 10) outcome = 'critical';
    else if (nat === 1 || margin <= -10) outcome = 'fumble';
    else if (margin >= 0) outcome = 'success';
    else outcome = 'fail';
    const scaleText = `标尺[PF2e 4档]：自然20或≥${requiredTarget + 10}大成 · ≥${requiredTarget}成功｜<${requiredTarget}失败 · 自然1或≤${requiredTarget - 10}大败`;
    return { outcome, scaleText };
  }

  if (ruleset === 'coc7_classic') {
    let outcome: DiceOutcome;
    if (nat === 20) outcome = 'critical';
    else if (nat === 1) outcome = 'fumble';
    else if (margin >= 10) outcome = 'extreme';
    else if (margin >= 5) outcome = 'hard';
    else if (margin >= 0) outcome = 'success';
    else outcome = 'fail';
    const scaleText = `标尺[6档]：自然20大成 · ≥${requiredTarget + 10}极限 · ≥${requiredTarget + 5}困难 · ≥${requiredTarget}普通｜<${requiredTarget}失败 · 自然1大败`;
    return { outcome, scaleText };
  }

  // graded_8tier (symmetric 4 success tiers + 4 failure tiers)
  let outcome: DiceOutcome;
  if (nat === 20) outcome = 'critical';
  else if (nat === 1) outcome = 'fumble';
  else if (margin >= 10) outcome = 'extreme';
  else if (margin >= 5) outcome = 'hard';
  else if (margin >= 0) outcome = 'success';
  else if (margin >= -2) outcome = 'partial_fail';
  else if (margin >= -5) outcome = 'fail';
  else outcome = 'severe_fail';

  const scaleText = `标尺[8档]：自然20大成 · ≥${requiredTarget + 10}极限 · ≥${requiredTarget + 5}困难 · ≥${requiredTarget}普通｜${requiredTarget - 2}~${requiredTarget - 1}险败 · ${requiredTarget - 5}~${requiredTarget - 3}失败 · ≤${requiredTarget - 6}重败 · 自然1大败`;
  return { outcome, scaleText };
}

/**
 * Unified, deterministic TRPG Check Judge:
 * - Supports 1d100 roll-under (`lte`), d20/DC roll-over (`gte`), and targetless raw rolls (`raw`).
 * - Supports 3 configurable grading rulesets (`graded_8tier`, `coc7_classic`, `pf2e_4tier`).
 * - Resolves attribute / skill / trait / situational `CheckModifier`s and `difficulty` requirements.
 * - Produces explicit threshold scale & modifier breakdown for transparent UI & zero LLM hallucination.
 */
export function evaluateAndJudgeCheck(params: {
  expression: string;
  target?: number | null;
  ruleDirection?: 'auto' | DiceRuleDirection;
  ruleset?: DiceRulesetId;
  difficulty?: DiceDifficulty;
  puppet?: PuppetCard;
  skill?: string;
  modifiers?: CheckModifier[];
}): DiceVerdict {
  const ruleset: DiceRulesetId = isValidDiceRuleset(params.ruleset)
    ? params.ruleset
    : DEFAULT_DICE_RULESET;

  const resolved = resolveCheckModifiers({
    puppet: params.puppet,
    skill: params.skill,
    baseExpression: params.expression || '1d100',
    baseTarget: params.target,
    ruleDirection: params.ruleDirection,
    difficulty: params.difficulty,
    extraModifiers: params.modifiers,
  });

  const evalResult = evaluateDice(resolved.effectiveExpression);
  const effectiveTarget = resolved.effectiveTarget;
  const requiredTarget = resolved.requiredTarget;
  const isD100 = evalResult.expression.includes('d100');

  let ruleDirection: DiceRuleDirection;
  if (params.ruleDirection && params.ruleDirection !== 'auto') {
    ruleDirection =
      requiredTarget === null && params.ruleDirection !== 'raw' ? 'raw' : params.ruleDirection;
  } else if (requiredTarget === null) {
    ruleDirection = 'raw';
  } else {
    ruleDirection = isD100 ? 'lte' : 'gte';
  }

  if (ruleDirection === 'raw' || requiredTarget === null || effectiveTarget === null) {
    return {
      evalResult,
      target: null,
      baseTarget: resolved.baseTarget,
      effectiveTarget: null,
      ruleset,
      difficulty: resolved.difficulty,
      ruleDirection: 'raw',
      outcome: 'raw',
      outcomeLabel: '纯点数',
      passed: null,
      margin: null,
      appliedModifiers: resolved.appliedModifiers,
      modifierBreakdown: resolved.modifierBreakdown,
      thresholdScaleText: '无阈值纯掷骰',
      comparisonText: `${evalResult.expression} = ${evalResult.total}（无阈值纯掷骰）`,
      verdictBanner: `🎲 掷出 ${evalResult.total}（${evalResult.expression}）`,
    };
  }

  if (ruleDirection === 'lte') {
    const th = computePercentileThresholds(effectiveTarget, ruleset, resolved.difficulty);
    const outcome = gradePercentileCheck(
      evalResult.total,
      effectiveTarget,
      ruleset,
      resolved.difficulty
    );
    const passed = isOutcomePassed(outcome) === true;
    const outcomeLabel = getOutcomeLabel(outcome);
    const margin = th.requiredMax - evalResult.total;
    const op = evalResult.total <= th.requiredMax ? '≤' : '>';

    // When a higher difficulty was demanded and roll beat regular target but missed hard/extreme target, surface it clearly!
    let achievedTierLabel: string | undefined;
    if (!passed && resolved.difficulty !== 'regular' && evalResult.total <= th.regularMax) {
      const rawRegularOutcome = gradePercentileCheck(evalResult.total, effectiveTarget, ruleset, 'regular');
      achievedTierLabel = getOutcomeLabel(rawRegularOutcome);
    }

    const diffHint =
      resolved.difficulty !== 'regular'
        ? `，${getDifficultyLabel(resolved.difficulty)}难度需 ≤ ${th.requiredMax}`
        : `，需 ≤ ${th.requiredMax}`;
    const missedDiffNote = achievedTierLabel
      ? `（仅达${achievedTierLabel}线，未达${getDifficultyLabel(resolved.difficulty)}要求线）`
      : '';
    const comparisonText = `${evalResult.total} ${op} ${th.requiredMax}${missedDiffNote}（${evalResult.expression} 低出成功${diffHint}）`;
    const verdictBanner = passed
      ? `✅ 判定通过 · ${outcomeLabel}（${evalResult.total} ≤ ${th.requiredMax}）`
      : `❌ 判定失败 · ${outcomeLabel}（${evalResult.total} > ${th.requiredMax}${missedDiffNote}）`;

    return {
      evalResult,
      target: th.requiredMax,
      baseTarget: resolved.baseTarget,
      effectiveTarget,
      ruleset,
      difficulty: resolved.difficulty,
      ruleDirection: 'lte',
      outcome,
      outcomeLabel,
      achievedTierLabel,
      passed,
      margin,
      appliedModifiers: resolved.appliedModifiers,
      modifierBreakdown: resolved.modifierBreakdown,
      thresholdScaleText: formatPercentileScale(th, ruleset, resolved.difficulty),
      comparisonText,
      verdictBanner,
    };
  }

  // Roll-over (D20 / DC / 2d6+mod >= requiredTarget)
  const isD20Check = /^(?:1?d20|2d20k[hl]1)(?:[+-]\d+)?$/.test(evalResult.expression);
  let nat: number | null = null;
  if (isD20Check) {
    if (evalResult.rolls.length === 1) {
      nat = evalResult.rolls[0];
    } else if (evalResult.rolls.length === 2) {
      nat = evalResult.expression.includes('kh1')
        ? Math.max(evalResult.rolls[0], evalResult.rolls[1])
        : Math.min(evalResult.rolls[0], evalResult.rolls[1]);
    }
  }

  const { outcome, scaleText } = gradeRollOverCheck({
    total: evalResult.total,
    requiredTarget,
    nat,
    ruleset,
  });
  const passed = isOutcomePassed(outcome) === true;
  const outcomeLabel = getOutcomeLabel(outcome);
  const margin = evalResult.total - requiredTarget;
  const op = evalResult.total >= requiredTarget ? '≥' : '<';
  const natNote = nat === 20 ? ' · 自然20' : nat === 1 ? ' · 自然1' : '';
  const diffHint =
    resolved.difficulty !== 'regular'
      ? `，${getDifficultyLabel(resolved.difficulty)}难度需 ≥ ${requiredTarget}`
      : `，需 ≥ ${requiredTarget}`;
  const comparisonText = `${evalResult.total} ${op} ${requiredTarget}${natNote}（${evalResult.expression} 高出成功${diffHint}）`;
  const verdictBanner = passed
    ? `✅ 判定通过 · ${outcomeLabel}（${evalResult.total} ${op} ${requiredTarget}${natNote}）`
    : `❌ 判定失败 · ${outcomeLabel}（${evalResult.total} ${op} ${requiredTarget}${natNote}）`;

  return {
    evalResult,
    target: requiredTarget,
    baseTarget: resolved.baseTarget,
    effectiveTarget,
    ruleset,
    difficulty: resolved.difficulty,
    ruleDirection: 'gte',
    outcome,
    outcomeLabel,
    passed,
    margin,
    appliedModifiers: resolved.appliedModifiers,
    modifierBreakdown: resolved.modifierBreakdown,
    thresholdScaleText: scaleText,
    comparisonText,
    verdictBanner,
  };
}
