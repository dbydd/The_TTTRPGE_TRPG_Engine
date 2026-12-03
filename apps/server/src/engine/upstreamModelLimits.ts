import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { LLMProtocolKnobs, ModelApiProtocol } from '../types';
import { stripBaseUrlVersion } from './providerProtocol';

export interface ModelPricingPerMillion {
  /** USD per 1M uncached input tokens */
  input: number;
  /** USD per 1M output tokens */
  output: number;
  /** USD per 1M prompt-cache read tokens */
  cacheRead: number;
  /** USD per 1M prompt-cache write tokens */
  cacheWrite: number;
  source: 'live_catalog' | 'pi_builtin';
}

export interface UpstreamModelLimits {
  contextWindow?: number;
  maxOutputTokens?: number;
  pricing?: ModelPricingPerMillion;
  source: 'live_catalog' | 'pi_builtin' | 'none';
}

export interface ResolvedModelLimits {
  /** Upstream model's native context window (undefined if not reported by upstream or Pi registry). */
  upstreamContextWindow?: number;
  /** Upstream model's native max output tokens (undefined if not reported by upstream or Pi registry). */
  upstreamMaxOutputTokens?: number;
  /** Resolved per-1M-token USD pricing from upstream catalog or Pi built-in pricing table. */
  pricing?: ModelPricingPerMillion;
  /** Explicit user-configured context window derived from knobs.contextMaxChars. */
  explicitContextWindow?: number;
  /** Explicit user-configured output token cap derived from knobs.maxTokens (> 0). */
  explicitMaxOutputTokens?: number;
  /**
   * Value passed into Pi SDK's Model definition (which requires a positive number).
   * When neither user nor upstream specifies a context window, uses an unrestrictive ceiling
   * so Pi never prematurely compacts or clamps an unknown model while still recovering on
   * real upstream context-overflow errors.
   */
  piContextWindow: number;
  /**
   * Value passed into Pi SDK's Model definition (which requires a positive number).
   * Note: for OpenAI Chat / Responses endpoints, outbound `max_tokens` / `max_completion_tokens` /
   * `max_output_tokens` are still omitted unless `explicitMaxOutputTokens` is set, so the
   * upstream provider applies its native default.
   */
  piMaxTokens: number;
  source: 'user_override' | 'live_catalog' | 'pi_builtin' | 'unrestricted';
}

/**
 * Unrestrictive ceiling used internally by Pi SDK when an unknown custom/proxy model does not
 * advertise a context window. Avoids premature threshold compaction (e.g. falsely compacting a
 * 256K/1M model at 128K) while Pi's explicit upstream overflow detector remains active.
 */
export const UNRESTRICTED_PI_CONTEXT_WINDOW = 10_000_000;

/**
 * Protocol-required fallback max_tokens ONLY used when a protocol strictly mandates max_tokens
 * (such as Anthropic `/v1/messages`) AND neither user nor upstream metadata reports a value.
 */
export const PROTOCOL_REQUIRED_MAX_TOKENS_FALLBACK = 65_536;

interface CachedEntry {
  contextWindow?: number;
  maxOutputTokens?: number;
  pricing?: ModelPricingPerMillion;
  updatedAt: number;
}

const CACHE_TTL_MS = 5 * 60_000;
const FAILED_PROBE_TTL_MS = 60_000;

const limitsByEndpointModel = new Map<string, CachedEntry>();
const limitsByEndpointSlug = new Map<string, CachedEntry>();
const limitsByModelIdOnly = new Map<string, CachedEntry>();
const probedEndpoints = new Map<string, number>();
const inflightProbes = new Map<string, Promise<void>>();

function normalizeRoot(baseUrl?: string): string {
  return stripBaseUrlVersion(baseUrl || '').toLowerCase();
}

function normalizeModelKey(modelId: string): string {
  return modelId.trim().toLowerCase();
}

function extractBaseSlug(modelId: string): string {
  const norm = normalizeModelKey(modelId);
  if (!norm) return '';
  return norm.includes('/') ? norm.slice(norm.lastIndexOf('/') + 1) : norm;
}

function firstPositiveInt(...values: unknown[]): number | undefined {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      return Math.round(v);
    }
  }
  return undefined;
}

function parseNonNegativeNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val.trim());
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return undefined;
}

/**
 * Extracts USD-per-1M-token pricing from an upstream `/v1/models` row.
 * Supports:
 * - OpenRouter / Magpie `pricing: { prompt, completion, input_cache_read, input_cache_write }` (USD per single token -> * 1e6)
 * - Pi / LiteLLM `cost: { input, output, cacheRead, cacheWrite }` (USD per 1M tokens)
 */
export function extractPricingFromModelRecord(
  m: Record<string, unknown>
): ModelPricingPerMillion | undefined {
  const pricingObj =
    m.pricing && typeof m.pricing === 'object' ? (m.pricing as Record<string, unknown>) : undefined;
  if (pricingObj) {
    const promptPerTok = parseNonNegativeNumber(pricingObj.prompt ?? pricingObj.input);
    const compPerTok = parseNonNegativeNumber(pricingObj.completion ?? pricingObj.output);
    const cacheReadPerTok = parseNonNegativeNumber(
      pricingObj.input_cache_read ?? pricingObj.cache_read ?? pricingObj.cacheRead
    );
    const cacheWritePerTok = parseNonNegativeNumber(
      pricingObj.input_cache_write ?? pricingObj.cache_write ?? pricingObj.cacheWrite
    );
    if (promptPerTok !== undefined || compPerTok !== undefined) {
      // OpenRouter / Magpie prices are per-token (e.g. 0.000002 -> $2/1M). Guard against already-per-1M values (> 0.01).
      const scale =
        (promptPerTok ?? 0) > 0.01 || (compPerTok ?? 0) > 0.01 ? 1 : 1_000_000;
      const input = (promptPerTok ?? 0) * scale;
      const output = (compPerTok ?? 0) * scale;
      const cacheRead = (cacheReadPerTok ?? 0) * scale;
      const cacheWrite = (cacheWritePerTok ?? 0) * scale;
      return {
        input: Number(input.toFixed(6)),
        output: Number(output.toFixed(6)),
        cacheRead: Number(cacheRead.toFixed(6)),
        cacheWrite: Number(cacheWrite.toFixed(6)),
        source: 'live_catalog',
      };
    }
  }

  const costObj =
    m.cost && typeof m.cost === 'object' ? (m.cost as Record<string, unknown>) : undefined;
  if (costObj) {
    const input = parseNonNegativeNumber(costObj.input);
    const output = parseNonNegativeNumber(costObj.output);
    if (input !== undefined || output !== undefined) {
      return {
        input: input ?? 0,
        output: output ?? 0,
        cacheRead: parseNonNegativeNumber(costObj.cacheRead ?? costObj.cache_read) ?? 0,
        cacheWrite: parseNonNegativeNumber(costObj.cacheWrite ?? costObj.cache_write) ?? 0,
        source: 'live_catalog',
      };
    }
  }

  return undefined;
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\/[^/\s]+/i.test(url);
}

/**
 * Records discovered upstream model limits and optional pricing (called by ModelCatalogService and lazy probes).
 */
export function recordUpstreamModelLimits(
  baseUrl: string,
  modelId: string,
  limits: { contextWindow?: number; maxOutputTokens?: number; pricing?: ModelPricingPerMillion }
): void {
  const cw = firstPositiveInt(limits.contextWindow);
  const mo = firstPositiveInt(limits.maxOutputTokens);
  const pricing = limits.pricing;
  if (!cw && !mo && !pricing) return;
  const root = normalizeRoot(baseUrl);
  const key = normalizeModelKey(modelId);
  const slug = extractBaseSlug(modelId);
  if (!key) return;
  const now = Date.now();
  const merge = (prev: CachedEntry | undefined): CachedEntry => ({
    contextWindow: cw ?? prev?.contextWindow,
    maxOutputTokens: mo ?? prev?.maxOutputTokens,
    pricing: pricing ?? prev?.pricing,
    updatedAt: now,
  });

  if (root) {
    limitsByEndpointModel.set(`${root}::${key}`, merge(limitsByEndpointModel.get(`${root}::${key}`)));
    if (slug && slug !== key) {
      const prevSlug = limitsByEndpointSlug.get(`${root}::${slug}`);
      // Prefer an entry with non-zero pricing for the slug fallback
      if (!prevSlug || (!prevSlug.pricing && pricing)) {
        limitsByEndpointSlug.set(`${root}::${slug}`, merge(prevSlug));
      }
    }
  }
  limitsByModelIdOnly.set(key, merge(limitsByModelIdOnly.get(key)));
}

export function clearUpstreamModelLimitsCache(): void {
  limitsByEndpointModel.clear();
  limitsByEndpointSlug.clear();
  limitsByModelIdOnly.clear();
  probedEndpoints.clear();
  inflightProbes.clear();
}

export function lookupCachedUpstreamModelLimits(
  baseUrl: string | undefined,
  modelId: string
): UpstreamModelLimits | null {
  const key = normalizeModelKey(modelId);
  if (!key) return null;
  const slug = extractBaseSlug(modelId);
  const now = Date.now();
  const root = normalizeRoot(baseUrl);

  const isFresh = (entry: CachedEntry | undefined): entry is CachedEntry =>
    Boolean(
      entry &&
        now - entry.updatedAt < CACHE_TTL_MS &&
        (entry.contextWindow || entry.maxOutputTokens || entry.pricing)
    );

  if (root) {
    const exact = limitsByEndpointModel.get(`${root}::${key}`);
    if (isFresh(exact)) {
      const slugHit = slug ? limitsByEndpointSlug.get(`${root}::${slug}`) : undefined;
      return {
        contextWindow: exact.contextWindow ?? (isFresh(slugHit) ? slugHit.contextWindow : undefined),
        maxOutputTokens:
          exact.maxOutputTokens ?? (isFresh(slugHit) ? slugHit.maxOutputTokens : undefined),
        pricing: exact.pricing ?? (isFresh(slugHit) ? slugHit.pricing : undefined),
        source: 'live_catalog',
      };
    }
    if (slug) {
      const slugHit = limitsByEndpointSlug.get(`${root}::${slug}`);
      if (isFresh(slugHit)) {
        return {
          contextWindow: slugHit.contextWindow,
          maxOutputTokens: slugHit.maxOutputTokens,
          pricing: slugHit.pricing,
          source: 'live_catalog',
        };
      }
    }
  }

  const globalHit = limitsByModelIdOnly.get(key);
  if (isFresh(globalHit)) {
    return {
      contextWindow: globalHit.contextWindow,
      maxOutputTokens: globalHit.maxOutputTokens,
      pricing: globalHit.pricing,
      source: 'live_catalog',
    };
  }

  return null;
}

// Lazily indexed Pi AI built-in model catalog (1,500+ priced models)
interface PiBuiltinIndexEntry {
  contextWindow?: number;
  maxOutputTokens?: number;
  pricing?: ModelPricingPerMillion;
  providerPriority: number;
}

let piBuiltinByFullId: Map<string, PiBuiltinIndexEntry> | null = null;
let piBuiltinBySlug: Map<string, PiBuiltinIndexEntry> | null = null;

const PROVIDER_PRIORITY: Record<string, number> = {
  openai: 100,
  anthropic: 100,
  google: 100,
  deepseek: 95,
  xai: 95,
  mistral: 90,
  groq: 85,
  openrouter: 80,
  'google-vertex': 75,
  'openai-codex': 75,
};

function ensurePiBuiltinCatalogIndex(): void {
  if (piBuiltinByFullId && piBuiltinBySlug) return;
  piBuiltinByFullId = new Map();
  piBuiltinBySlug = new Map();
  try {
    for (const provider of getBuiltinProviders()) {
      for (const m of getBuiltinModels(provider)) {
        const idLower = normalizeModelKey(m.id || '');
        if (!idLower) continue;
        const slug = extractBaseSlug(idLower);
        const provKey = String(m.provider || provider || '').toLowerCase();
        const hasPaidCost = Boolean(m.cost && (m.cost.input > 0 || m.cost.output > 0));
        const priority = (PROVIDER_PRIORITY[provKey] ?? 40) + (hasPaidCost ? 20 : 0);
        const entry: PiBuiltinIndexEntry = {
          contextWindow: firstPositiveInt(m.contextWindow),
          maxOutputTokens: firstPositiveInt(m.maxTokens),
          pricing: m.cost
            ? {
                input: m.cost.input || 0,
                output: m.cost.output || 0,
                cacheRead: m.cost.cacheRead || 0,
                cacheWrite: m.cost.cacheWrite || 0,
                source: 'pi_builtin',
              }
            : undefined,
          providerPriority: priority,
        };
        const prevFull = piBuiltinByFullId.get(idLower);
        if (!prevFull || entry.providerPriority > prevFull.providerPriority) {
          piBuiltinByFullId.set(idLower, entry);
        }
        if (slug) {
          const prevSlug = piBuiltinBySlug.get(slug);
          if (!prevSlug || entry.providerPriority > prevSlug.providerPriority) {
            piBuiltinBySlug.set(slug, entry);
          }
        }
      }
    }
  } catch {
    // Keep empty maps if builtin catalog unavailable
  }
}

export function lookupPiBuiltinModelMetadata(modelId: string): UpstreamModelLimits | null {
  const raw = normalizeModelKey(modelId);
  if (!raw) return null;
  ensurePiBuiltinCatalogIndex();
  const slug = extractBaseSlug(raw);
  const hit = piBuiltinByFullId?.get(raw) ?? (slug ? piBuiltinBySlug?.get(slug) : undefined);
  if (!hit || (!hit.contextWindow && !hit.maxOutputTokens && !hit.pricing)) return null;
  return {
    contextWindow: hit.contextWindow,
    maxOutputTokens: hit.maxOutputTokens,
    pricing: hit.pricing,
    source: 'pi_builtin',
  };
}

export function lookupModelPricing(
  baseUrl: string | undefined,
  modelId: string
): ModelPricingPerMillion | null {
  const cached = lookupCachedUpstreamModelLimits(baseUrl, modelId);
  if (cached?.pricing) return cached.pricing;
  const builtin = lookupPiBuiltinModelMetadata(modelId);
  if (builtin?.pricing) return builtin.pricing;
  return null;
}

/**
 * Looks up official upstream defaults bundled in Pi SDK's built-in model registry
 * (covering OpenAI, Anthropic, Google Gemini, DeepSeek, Mistral, xAI, OpenRouter, etc.).
 */
export function lookupPiBuiltinModelLimits(
  modelRuntime: ModelRuntime | undefined,
  modelId: string
): UpstreamModelLimits | null {
  const fromCatalog = lookupPiBuiltinModelMetadata(modelId);
  if (fromCatalog) return fromCatalog;
  if (!modelRuntime) return null;
  const raw = normalizeModelKey(modelId);
  if (!raw) return null;
  const stripped = extractBaseSlug(raw);

  let allModels: Array<{
    id?: string;
    contextWindow?: number;
    maxTokens?: number;
    cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  }>;
  try {
    allModels = [...modelRuntime.getModels()] as Array<{
      id?: string;
      contextWindow?: number;
      maxTokens?: number;
      cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
    }>;
  } catch {
    return null;
  }

  const matchBy = (pred: (idLower: string) => boolean) =>
    allModels.find((m) => {
      const idLower = normalizeModelKey(m.id || '');
      return Boolean(idLower) && pred(idLower);
    });

  const matched =
    matchBy((id) => id === raw) ||
    (stripped !== raw ? matchBy((id) => id === stripped) : undefined) ||
    matchBy((id) => id.endsWith(`/${raw}`)) ||
    (stripped !== raw ? matchBy((id) => id.endsWith(`/${stripped}`)) : undefined);

  if (!matched) return null;
  const contextWindow = firstPositiveInt(matched.contextWindow);
  const maxOutputTokens = firstPositiveInt(matched.maxTokens);
  const pricing: ModelPricingPerMillion | undefined = matched.cost
    ? {
        input: matched.cost.input || 0,
        output: matched.cost.output || 0,
        cacheRead: matched.cost.cacheRead || 0,
        cacheWrite: matched.cost.cacheWrite || 0,
        source: 'pi_builtin',
      }
    : undefined;
  if (!contextWindow && !maxOutputTokens && !pricing) return null;
  return {
    contextWindow,
    maxOutputTokens,
    pricing,
    source: 'pi_builtin',
  };
}

function parseModelsList(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.data)) {
      return obj.data.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    }
    if (Array.isArray(obj.models)) {
      return obj.models.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    }
  }
  return [];
}

/**
 * Best-effort lazy probe of an upstream `/v1/models` endpoint to discover its advertised
 * `contextWindow` and `maxOutputTokens` without hardcoding local caps.
 */
export async function probeUpstreamEndpointLimits(params: {
  baseUrl?: string;
  apiKey?: string;
  api?: ModelApiProtocol;
  timeoutMs?: number;
}): Promise<void> {
  const root = stripBaseUrlVersion(params.baseUrl || '');
  if (!root || !isHttpUrl(root)) return;

  const api = params.api || 'openai-completions';
  const probeKey = `${api}::${root.toLowerCase()}`;
  const now = Date.now();
  const lastProbed = probedEndpoints.get(probeKey);
  if (lastProbed && now - lastProbed < FAILED_PROBE_TTL_MS) {
    return;
  }

  const inflight = inflightProbes.get(probeKey);
  if (inflight) {
    await inflight;
    return;
  }

  const task = (async () => {
    try {
      const endpoint = /\/v\d+$/i.test(root) ? `${root}/models` : `${root}/v1/models`;
      const headers: Record<string, string> = { Accept: 'application/json' };
      const cleanKey = (params.apiKey || '').trim();
      if (api === 'anthropic-messages') {
        headers['anthropic-version'] = '2023-06-01';
        if (cleanKey) headers['x-api-key'] = cleanKey;
      } else if (cleanKey && cleanKey !== 'no-key') {
        headers.Authorization = `Bearer ${cleanKey}`;
      }
      const res = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(params.timeoutMs ?? 2000),
      });
      if (!res.ok) {
        probedEndpoints.set(probeKey, Date.now());
        return;
      }
      const json: unknown = await res.json();
      const rows = parseModelsList(json);
      for (const m of rows) {
        const id = String(m.id ?? m.name ?? '').trim();
        if (!id) continue;
        const topProvider =
          m.top_provider && typeof m.top_provider === 'object'
            ? (m.top_provider as Record<string, unknown>)
            : undefined;
        const cw = firstPositiveInt(
          topProvider?.context_length,
          m.context_window,
          m.context_length,
          m.max_model_len,
          m.max_input_tokens
        );
        const mo = firstPositiveInt(
          topProvider?.max_completion_tokens,
          m.max_output_tokens,
          m.max_completion_tokens,
          m.max_tokens
        );
        const pricing = extractPricingFromModelRecord(m);
        if (cw || mo || pricing) {
          recordUpstreamModelLimits(root, id, { contextWindow: cw, maxOutputTokens: mo, pricing });
        }
      }
      probedEndpoints.set(probeKey, Date.now());
    } catch {
      probedEndpoints.set(probeKey, Date.now());
    } finally {
      inflightProbes.delete(probeKey);
    }
  })();

  inflightProbes.set(probeKey, task);
  await task;
}

/**
 * Resolves effective model context window & max output tokens following the strict precedence:
 * 1. Explicit user override (`knobs.contextMaxChars > 0` / `knobs.maxTokens > 0`)
 * 2. Live upstream provider `/v1/models` metadata (cached / lazily probed)
 * 3. Upstream model definitions bundled in Pi SDK's `ModelRuntime`
 * 4. Unrestricted fallback (never hardcoding 4096 / 8192 / 64000 / 128000 limits!)
 */
export async function resolveUpstreamModelLimits(params: {
  modelId: string;
  baseUrl?: string;
  apiKey?: string;
  api?: ModelApiProtocol;
  knobs?: LLMProtocolKnobs;
  modelRuntime?: ModelRuntime;
  probeLive?: boolean;
}): Promise<ResolvedModelLimits> {
  const { modelId, baseUrl, apiKey, api, knobs, modelRuntime, probeLive = true } = params;

  const explicitContextWindow =
    typeof knobs?.contextMaxChars === 'number' &&
    Number.isFinite(knobs.contextMaxChars) &&
    knobs.contextMaxChars > 0
      ? Math.max(1024, Math.round(knobs.contextMaxChars / 2))
      : undefined;

  const explicitMaxOutputTokens =
    typeof knobs?.maxTokens === 'number' && Number.isFinite(knobs.maxTokens) && knobs.maxTokens > 0
      ? Math.round(knobs.maxTokens)
      : undefined;

  let cached = lookupCachedUpstreamModelLimits(baseUrl, modelId);
  if (!cached && probeLive && baseUrl) {
    await probeUpstreamEndpointLimits({ baseUrl, apiKey, api });
    cached = lookupCachedUpstreamModelLimits(baseUrl, modelId);
  }
  const builtin = lookupPiBuiltinModelLimits(modelRuntime, modelId);

  const upstreamContextWindow = cached?.contextWindow ?? builtin?.contextWindow;
  const upstreamMaxOutputTokens = cached?.maxOutputTokens ?? builtin?.maxOutputTokens;
  const pricing = cached?.pricing ?? builtin?.pricing;

  const piContextWindow =
    explicitContextWindow ?? upstreamContextWindow ?? UNRESTRICTED_PI_CONTEXT_WINDOW;
  const piMaxTokens =
    explicitMaxOutputTokens ?? upstreamMaxOutputTokens ?? PROTOCOL_REQUIRED_MAX_TOKENS_FALLBACK;

  let source: ResolvedModelLimits['source'] = 'unrestricted';
  if (explicitContextWindow !== undefined || explicitMaxOutputTokens !== undefined) {
    source = 'user_override';
  } else if (cached) {
    source = 'live_catalog';
  } else if (builtin) {
    source = 'pi_builtin';
  }

  return {
    upstreamContextWindow,
    upstreamMaxOutputTokens,
    ...(pricing ? { pricing } : {}),
    explicitContextWindow,
    explicitMaxOutputTokens,
    piContextWindow,
    piMaxTokens,
    source,
  };
}
