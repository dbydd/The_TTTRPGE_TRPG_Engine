import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentUsageCostBreakdown,
  AgentUsageTelemetry,
  CampaignSnapshot,
  PiAgentProfile,
} from '../types';
import { findNewestPiSessionJsonl, resolveAgentPiSessionDir } from './sharedAgentVault';
import {
  lookupCachedUpstreamModelLimits,
  lookupModelPricing,
  lookupPiBuiltinModelMetadata,
  probeUpstreamEndpointLimits,
  type ModelPricingPerMillion,
  UNRESTRICTED_PI_CONTEXT_WINDOW,
} from './upstreamModelLimits';

export interface LiveAgentTelemetryOverride {
  model?: string;
  sessionFile?: string | null;
  contextTokens?: number | null;
  contextWindow?: number | null;
  isCompacting?: boolean;
  lastCompactionAt?: string;
  lastCompactionBeforeTokens?: number;
  lastCompactionAfterTokens?: number;
  /** Optional incremental usage from live session messages not yet flushed or newer than disk mtime */
  liveMessages?: unknown[];
}

interface RawTurnUsageRecord {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  providerCost?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  timestamp?: string;
}

interface ParsedSessionTelemetryRaw {
  mtimeMs: number;
  size: number;
  lastModel: string;
  turns: RawTurnUsageRecord[];
  compactionCount: number;
  lastCompactionAt?: string;
  lastCompactionBeforeTokens?: number;
  /** True if the last entry after compaction has no assistant usage yet */
  compactedAfterLastAssistant: boolean;
  estimatedPostCompactionTokens?: number;
}

const sessionRawCache = new Map<string, ParsedSessionTelemetryRaw>();
const MAX_CACHE_ENTRIES = 64;

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round6(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

export function formatCompactTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}K`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(2)}K`;
  return String(Math.round(tokens));
}

function extractTurnFromMessageObj(
  msg: Record<string, unknown>,
  entryTimestamp?: string
): RawTurnUsageRecord | null {
  if (msg.role !== 'assistant') return null;
  const usage = msg.usage as Record<string, unknown> | undefined;
  if (!usage || typeof usage !== 'object') return null;

  const input = num(usage.input);
  const output = num(usage.output);
  const cacheRead = num(usage.cacheRead);
  const cacheWrite = num(usage.cacheWrite);
  const totalTokens = num(usage.totalTokens) || input + output + cacheRead + cacheWrite;
  if (totalTokens === 0 && input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) {
    return null;
  }

  const rawCost = usage.cost as Record<string, unknown> | undefined;
  let providerCost: RawTurnUsageRecord['providerCost'];
  if (rawCost && typeof rawCost === 'object') {
    const cIn = num(rawCost.input);
    const cOut = num(rawCost.output);
    const cRead = num(rawCost.cacheRead);
    const cWrite = num(rawCost.cacheWrite);
    const cTotal = num(rawCost.total) || cIn + cOut + cRead + cWrite;
    if (cTotal > 0) {
      providerCost = {
        input: cIn,
        output: cOut,
        cacheRead: cRead,
        cacheWrite: cWrite,
        total: cTotal,
      };
    }
  }

  const ts =
    entryTimestamp ||
    (typeof msg.timestamp === 'number' ? new Date(msg.timestamp).toISOString() : undefined);

  return {
    model: typeof msg.model === 'string' ? msg.model : '',
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens,
    ...(providerCost ? { providerCost } : {}),
    ...(ts ? { timestamp: ts } : {}),
  };
}

function parseSessionFileRaw(filePath: string): ParsedSessionTelemetryRaw | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  const cached = sessionRawCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }

  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }

  const turns: RawTurnUsageRecord[] = [];
  let lastModel = '';
  let compactionCount = 0;
  let lastCompactionAt: string | undefined;
  let lastCompactionBeforeTokens: number | undefined;
  let compactedAfterLastAssistant = false;
  let estimatedPostCompactionTokens: number | undefined;

  const lines = rawText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // Fast-path skip lines that definitely cannot be assistant messages, model changes, or compactions
    if (
      !line.includes('"usage"') &&
      !line.includes('"compaction"') &&
      !line.includes('"model_change"')
    ) {
      continue;
    }
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = entry.type;
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : undefined;
    if (type === 'model_change') {
      if (typeof entry.modelId === 'string' && entry.modelId) lastModel = entry.modelId;
      continue;
    }
    if (type === 'compaction') {
      compactionCount += 1;
      if (timestamp) lastCompactionAt = timestamp;
      if (typeof entry.tokensBefore === 'number' && Number.isFinite(entry.tokensBefore)) {
        lastCompactionBeforeTokens = Math.round(entry.tokensBefore);
      }
      compactedAfterLastAssistant = true;
      const summary = typeof entry.summary === 'string' ? entry.summary : '';
      estimatedPostCompactionTokens = summary ? Math.max(500, Math.round(summary.length / 2.2)) : undefined;
      continue;
    }
    if (type === 'message' && entry.message && typeof entry.message === 'object') {
      const msg = entry.message as Record<string, unknown>;
      if (typeof msg.model === 'string' && msg.model) lastModel = msg.model;
      const turn = extractTurnFromMessageObj(msg, timestamp);
      if (turn) {
        turns.push(turn);
        compactedAfterLastAssistant = false;
      }
    }
  }

  const parsed: ParsedSessionTelemetryRaw = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    lastModel,
    turns,
    compactionCount,
    lastCompactionAt,
    lastCompactionBeforeTokens,
    compactedAfterLastAssistant,
    estimatedPostCompactionTokens,
  };

  if (sessionRawCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = sessionRawCache.keys().next().value;
    if (firstKey) sessionRawCache.delete(firstKey);
  }
  sessionRawCache.set(filePath, parsed);
  return parsed;
}

function resolveEffectiveContextWindow(
  agent: PiAgentProfile,
  camp: CampaignSnapshot,
  modelId: string,
  liveContextWindow?: number | null
): number | null {
  if (
    typeof liveContextWindow === 'number' &&
    Number.isFinite(liveContextWindow) &&
    liveContextWindow > 0 &&
    liveContextWindow < UNRESTRICTED_PI_CONTEXT_WINDOW
  ) {
    return Math.round(liveContextWindow);
  }
  const explicitChars = agent.llmConfig?.contextMaxChars;
  if (typeof explicitChars === 'number' && Number.isFinite(explicitChars) && explicitChars > 0) {
    return Math.max(1024, Math.round(explicitChars / 2));
  }
  const baseUrl = agent.llmConfig?.baseUrl || camp.modelConfig.agentBaseUrl || '';
  const cached = lookupCachedUpstreamModelLimits(baseUrl, modelId);
  if (cached?.contextWindow && cached.contextWindow < UNRESTRICTED_PI_CONTEXT_WINDOW) {
    return cached.contextWindow;
  }
  const builtin = lookupPiBuiltinModelMetadata(modelId);
  if (builtin?.contextWindow && builtin.contextWindow < UNRESTRICTED_PI_CONTEXT_WINDOW) {
    return builtin.contextWindow;
  }
  return null;
}

function computeTurnCost(
  turn: RawTurnUsageRecord,
  pricing: ModelPricingPerMillion | null
): {
  cost: AgentUsageCostBreakdown;
  total: number;
  savingsUsd: number;
  source: 'provider' | 'live_catalog' | 'pi_builtin' | 'none';
} {
  if (turn.providerCost && turn.providerCost.total > 0) {
    const savings =
      pricing && turn.cacheRead > 0
        ? (turn.cacheRead * Math.max(0, pricing.input - pricing.cacheRead)) / 1_000_000
        : 0;
    return {
      cost: {
        input: turn.providerCost.input,
        output: turn.providerCost.output,
        cacheRead: turn.providerCost.cacheRead,
        cacheWrite: turn.providerCost.cacheWrite,
      },
      total: turn.providerCost.total,
      savingsUsd: savings,
      source: 'provider',
    };
  }
  if (pricing) {
    const cIn = (turn.input * pricing.input) / 1_000_000;
    const cOut = (turn.output * pricing.output) / 1_000_000;
    const cRead = (turn.cacheRead * pricing.cacheRead) / 1_000_000;
    const cWrite = (turn.cacheWrite * pricing.cacheWrite) / 1_000_000;
    const total = cIn + cOut + cRead + cWrite;
    const savings =
      turn.cacheRead > 0
        ? (turn.cacheRead * Math.max(0, pricing.input - pricing.cacheRead)) / 1_000_000
        : 0;
    return {
      cost: { input: cIn, output: cOut, cacheRead: cRead, cacheWrite: cWrite },
      total,
      savingsUsd: savings,
      source: pricing.source,
    };
  }
  return {
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    total: 0,
    savingsUsd: 0,
    source: 'none',
  };
}

/**
 * Computes real-time usage, prompt-cache hit rate, context window occupancy, compaction stats,
 * and USD cost estimate (via upstream `/v1/models` pricing or Pi AI built-in pricing table) for one Agent.
 */
export function computeAgentUsageTelemetry(params: {
  projectDir: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
  liveOverride?: LiveAgentTelemetryOverride | null;
}): AgentUsageTelemetry | undefined {
  const { projectDir, camp, agent, liveOverride } = params;
  if (agent.kind === 'human_pl') return undefined;

  const baseUrl = agent.llmConfig?.baseUrl || camp.modelConfig.agentBaseUrl || '';
  const configuredModel = agent.llmConfig?.model || camp.modelConfig.agentModel || '';

  const resolvedSess = resolveAgentPiSessionDir(projectDir, camp, agent);
  const candidateFile =
    (liveOverride?.sessionFile && fs.existsSync(liveOverride.sessionFile)
      ? liveOverride.sessionFile
      : null) ||
    findNewestPiSessionJsonl(resolvedSess.sessionDir) ||
    (resolvedSess.isShared
      ? findNewestPiSessionJsonl(path.join(projectDir, 'players', agent.id, '.pi-sessions'))
      : null);

  const raw = candidateFile ? parseSessionFileRaw(candidateFile) : null;
  const activeModel = liveOverride?.model || raw?.lastModel || configuredModel;
  const activePricing = lookupModelPricing(baseUrl, activeModel);

  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let totalSavingsUsd = 0;
  let hasAnyCost = false;
  const costBreakdown: AgentUsageCostBreakdown = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };
  let pricingSource: AgentUsageTelemetry['pricingSource'] = activePricing?.source || 'none';

  const turns = raw?.turns || [];
  let lastTurnSummary: AgentUsageTelemetry['lastTurn'];

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const turnModel = t.model || activeModel;
    const turnPricing =
      turnModel === activeModel ? activePricing : lookupModelPricing(baseUrl, turnModel) || activePricing;
    const computed = computeTurnCost(t, turnPricing);

    totalInput += t.input;
    totalOutput += t.output;
    totalCacheRead += t.cacheRead;
    totalCacheWrite += t.cacheWrite;
    totalTokens += t.totalTokens;

    if (computed.source !== 'none') {
      hasAnyCost = true;
      totalCostUsd += computed.total;
      totalSavingsUsd += computed.savingsUsd;
      costBreakdown.input += computed.cost.input;
      costBreakdown.output += computed.cost.output;
      costBreakdown.cacheRead += computed.cost.cacheRead;
      costBreakdown.cacheWrite += computed.cost.cacheWrite;
      if (computed.source === 'provider') {
        pricingSource = 'provider';
      } else if (pricingSource === 'none') {
        pricingSource = computed.source;
      }
    }

    if (i === turns.length - 1) {
      const promptTok = t.input + t.cacheRead + t.cacheWrite;
      lastTurnSummary = {
        input: t.input,
        output: t.output,
        cacheRead: t.cacheRead,
        cacheWrite: t.cacheWrite,
        totalTokens: t.totalTokens,
        cacheHitRate: promptTok > 0 ? round1((t.cacheRead / promptTok) * 100) : null,
        costUsd: computed.source !== 'none' ? round6(computed.total) : null,
        ...(t.timestamp ? { timestamp: t.timestamp } : {}),
      };
    }
  }

  const lastTurnPromptTokens = lastTurnSummary
    ? lastTurnSummary.input + lastTurnSummary.cacheRead + lastTurnSummary.cacheWrite
    : 0;

  let contextTokens = 0;
  if (
    typeof liveOverride?.contextTokens === 'number' &&
    Number.isFinite(liveOverride.contextTokens) &&
    liveOverride.contextTokens >= 0
  ) {
    contextTokens = Math.round(liveOverride.contextTokens);
  } else if (raw?.compactedAfterLastAssistant && raw.estimatedPostCompactionTokens) {
    contextTokens = raw.estimatedPostCompactionTokens;
  } else {
    contextTokens = lastTurnPromptTokens;
  }

  const contextWindow = resolveEffectiveContextWindow(
    agent,
    camp,
    activeModel,
    liveOverride?.contextWindow
  );
  const contextPercent =
    contextWindow && contextWindow > 0 && contextTokens >= 0
      ? round1((contextTokens / contextWindow) * 100)
      : null;

  const totalPromptTokens = totalInput + totalCacheRead + totalCacheWrite;
  const totalCacheHitRate =
    totalPromptTokens > 0 ? round1((totalCacheRead / totalPromptTokens) * 100) : null;

  const compactionCount = raw?.compactionCount ?? 0;

  return {
    model: activeModel,
    contextTokens,
    contextWindow,
    contextPercent,
    compactionCount,
    ...(liveOverride?.isCompacting ? { isCompacting: true } : {}),
    ...(liveOverride?.lastCompactionAt || raw?.lastCompactionAt
      ? { lastCompactionAt: liveOverride?.lastCompactionAt || raw?.lastCompactionAt }
      : {}),
    ...(typeof liveOverride?.lastCompactionBeforeTokens === 'number'
      ? { lastCompactionBeforeTokens: liveOverride.lastCompactionBeforeTokens }
      : typeof raw?.lastCompactionBeforeTokens === 'number'
        ? { lastCompactionBeforeTokens: raw.lastCompactionBeforeTokens }
        : {}),
    ...(typeof liveOverride?.lastCompactionAfterTokens === 'number'
      ? { lastCompactionAfterTokens: liveOverride.lastCompactionAfterTokens }
      : {}),
    ...(lastTurnSummary ? { lastTurn: lastTurnSummary } : {}),
    totals: {
      turns: turns.length,
      input: totalInput,
      output: totalOutput,
      cacheRead: totalCacheRead,
      cacheWrite: totalCacheWrite,
      totalTokens,
      cacheHitRate: totalCacheHitRate,
      costUsd: hasAnyCost ? round6(totalCostUsd) : null,
      ...(hasAnyCost
        ? {
            costBreakdown: {
              input: round6(costBreakdown.input),
              output: round6(costBreakdown.output),
              cacheRead: round6(costBreakdown.cacheRead),
              cacheWrite: round6(costBreakdown.cacheWrite),
            },
            cacheSavingsUsd: totalSavingsUsd > 0 ? round6(totalSavingsUsd) : 0,
          }
        : {}),
    },
    pricingSource,
    ...(activePricing
      ? {
          pricingPerMillion: {
            input: activePricing.input,
            output: activePricing.output,
            cacheRead: activePricing.cacheRead,
            cacheWrite: activePricing.cacheWrite,
          },
        }
      : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Enriches a campaign snapshot (shallow-cloned agents array) with up-to-date per-agent telemetry.
 */
export function attachCampaignAgentsTelemetry(
  projectDir: string,
  camp: CampaignSnapshot,
  getLiveOverride?: (projectId: string, agentId: string) => LiveAgentTelemetryOverride | null
): CampaignSnapshot {
  const agents = camp.agents.map((agent) => {
    if (agent.kind === 'human_pl') return agent;
    const liveOverride = getLiveOverride ? getLiveOverride(camp.id, agent.id) : null;
    const telemetry = computeAgentUsageTelemetry({
      projectDir,
      camp,
      agent,
      liveOverride,
    });
    return telemetry ? { ...agent, telemetry } : agent;
  });
  return {
    ...camp,
    agents,
  };
}

const warmedCampaignEndpoints = new Set<string>();

/**
 * Non-blocking best-effort probe of configured endpoints so cold-start hover cards
 * immediately show upstream `contextWindow` and pricing (e.g. Magpie / OpenRouter).
 */
export function warmCampaignUpstreamPricing(
  camp: CampaignSnapshot,
  onDiscovered?: () => void
): void {
  const targets = new Map<string, { baseUrl: string; apiKey?: string; api?: PiAgentProfile['llmConfig']['api'] }>();
  for (const ag of camp.agents) {
    if (ag.kind === 'human_pl') continue;
    const baseUrl = (ag.llmConfig?.baseUrl || camp.modelConfig.agentBaseUrl || '').trim();
    const modelId = (ag.llmConfig?.model || camp.modelConfig.agentModel || '').trim();
    if (!baseUrl || !modelId) continue;
    const cached = lookupCachedUpstreamModelLimits(baseUrl, modelId);
    if (cached?.contextWindow && cached?.pricing) continue;
    const key = `${ag.llmConfig?.api || camp.modelConfig.agentApi || 'openai-completions'}::${baseUrl}`;
    if (warmedCampaignEndpoints.has(key)) continue;
    warmedCampaignEndpoints.add(key);
    targets.set(key, {
      baseUrl,
      apiKey: ag.llmConfig?.apiKey || camp.modelConfig.agentApiKey,
      api: ag.llmConfig?.api || camp.modelConfig.agentApi,
    });
  }
  if (targets.size === 0) return;

  void Promise.all(
    [...targets.values()].map((t) =>
      probeUpstreamEndpointLimits({
        baseUrl: t.baseUrl,
        apiKey: t.apiKey,
        api: t.api,
        timeoutMs: 2500,
      })
    )
  )
    .then(() => {
      onDiscovered?.();
    })
    .catch(() => {});
}

export function clearAgentTelemetryCache(): void {
  sessionRawCache.clear();
  warmedCampaignEndpoints.clear();
}
