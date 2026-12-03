import {
  deriveConfiguredProviders,
  inferProviderLabel,
  resolveModelProtocol,
  stripBaseUrlVersion,
} from '../engine/providerProtocol';
import {
  extractPricingFromModelRecord,
  recordUpstreamModelLimits,
} from '../engine/upstreamModelLimits';
import type {
  CampaignSnapshot,
  DiscoveredModel,
  DiscoveredModelCategory,
  DiscoveredProvider,
  ModelApiProtocol,
  ModelCatalogResponse,
} from '../types';

export interface ExtraProviderInput {
  id?: string;
  name?: string;
  api?: ModelApiProtocol;
  baseUrl: string;
  apiKey?: string;
}

interface ProviderCandidate {
  id: string;
  name: string;
  api: ModelApiProtocol;
  monogram: string;
  accentColor: string;
  baseUrl: string;
  apiKey: string;
  order: number;
}

const ACCENT_PALETTE = [
  '#9c7cf4',
  '#e88d5a',
  '#d96b94',
  '#4db6ac',
  '#f0b44c',
  '#64a6e8',
  '#81c784',
];

function isHttpUrl(url: string): boolean {
  return /^https?:\/\/[^/\s]+/i.test(url);
}

function hashString(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pickAccentColor(providerId: string): string {
  return ACCENT_PALETTE[hashString(providerId) % ACCENT_PALETTE.length];
}

function buildProviderMonogram(name: string, baseUrl: string): string {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.replace(/^api\./i, '');
  } catch {
    host = baseUrl;
  }
  const cleanName = name.trim().replace(/^api\./i, '');
  const alnum = (s: string) => s.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '');
  const source = alnum(cleanName) || alnum(host) || 'AI';
  if (source.length >= 2) {
    return source[0].toUpperCase() + source[1].toLowerCase();
  }
  return source.toUpperCase();
}

function deriveExtraProviderId(
  rootUrl: string,
  api: ModelApiProtocol,
  usedIds: Set<string>,
  explicitId?: string
): string {
  let baseSlug = '';
  if (explicitId?.trim()) {
    baseSlug = explicitId.trim();
  } else {
    try {
      const u = new URL(rootUrl);
      const host = u.hostname.toLowerCase();
      const port = u.port;
      if (host === '127.0.0.1' || host === 'localhost') {
        baseSlug = port ? `local-${port}` : 'local';
      } else {
        const cleaned = host
          .replace(/^api\./, '')
          .replace(/\.(com|cn|ai|io|dev|org|net)$/i, '')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');
        baseSlug = cleaned || host.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'provider';
        if (port) baseSlug = `${baseSlug}-${port}`;
      }
    } catch {
      baseSlug = 'provider';
    }
  }

  let candidate = baseSlug;
  if (usedIds.has(candidate) && !explicitId?.trim()) {
    const withApi = `${baseSlug}-${api}`;
    if (!usedIds.has(withApi)) {
      candidate = withApi;
    }
  }
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${baseSlug}-${suffix++}`;
  }
  usedIds.add(candidate);
  return candidate;
}

function firstPositiveNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.round(v);
  }
  return undefined;
}

function parseRawModelsList(payload: unknown): Record<string, unknown>[] {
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

function parseModelRecord(
  m: Record<string, unknown>,
  provider: ProviderCandidate
): DiscoveredModel | null {
  const id = String(m.id ?? m.name ?? '').trim();
  if (!id) return null;

  const displayName = String(m.display_name || m.name || id).trim() || id;
  const ownedBy = typeof m.owned_by === 'string' && m.owned_by.trim() ? m.owned_by.trim() : undefined;

  const topProvider =
    m.top_provider && typeof m.top_provider === 'object'
      ? (m.top_provider as Record<string, unknown>)
      : undefined;
  const contextWindow = firstPositiveNumber(
    topProvider?.context_length,
    m.context_window,
    m.context_length,
    m.max_model_len,
    m.max_input_tokens
  );
  const maxOutputTokens = firstPositiveNumber(
    topProvider?.max_completion_tokens,
    m.max_output_tokens,
    m.max_completion_tokens,
    m.max_tokens
  );
  const pricing = extractPricingFromModelRecord(m);
  if (contextWindow || maxOutputTokens || pricing) {
    recordUpstreamModelLimits(provider.baseUrl, id, { contextWindow, maxOutputTokens, pricing });
  }

  const modalities =
    m.modalities && typeof m.modalities === 'object'
      ? (m.modalities as { input?: unknown; output?: unknown })
      : undefined;
  const inputModalities =
    Array.isArray(modalities?.input) && modalities.input.length > 0
      ? modalities.input.map((x) => String(x))
      : ['text'];
  const outputModalities =
    Array.isArray(modalities?.output) && modalities.output.length > 0
      ? modalities.output.map((x) => String(x))
      : ['text'];

  let reasoningLevels: string[] = [];
  if (Array.isArray(m.reasoning_levels)) {
    reasoningLevels = m.reasoning_levels.map((x) => String(x)).filter(Boolean);
  } else if (Array.isArray(m.supported_reasoning_levels)) {
    reasoningLevels = m.supported_reasoning_levels
      .map((x) =>
        x && typeof x === 'object' && 'effort' in x ? String((x as { effort?: unknown }).effort || '') : ''
      )
      .filter(Boolean);
  }

  const isEmbedding = /embed|rerank/i.test(id);
  const isAudio = /tts|stt|whisper|audio|speech/i.test(id);
  const isChat = !isEmbedding && !isAudio;

  const reasoning =
    Boolean(m.reasoning) ||
    reasoningLevels.length > 0 ||
    (isChat &&
      /reason|think|r1|o1|o3|o4|pro|opus|sonnet|gpt-5|gemini-2\.5|gemini-3|qwen3/i.test(id));

  const toolCall =
    m.tool_call !== undefined
      ? Boolean(m.tool_call)
      : !/embed|tts|stt|whisper|rerank|dall-e|imagen/i.test(id);

  const categories: DiscoveredModelCategory[] = [];
  if (isEmbedding) categories.push('embedding');
  if (isAudio) categories.push('audio');
  if (isChat) categories.push('chat');
  if (reasoning) categories.push('reasoning');
  if (
    inputModalities.includes('image') ||
    (isChat && /vision|vl|4o|gemini|claude|gpt-5/i.test(id))
  ) {
    categories.push('vision');
  }
  if (isChat && /flash|mini|fast|nano|haiku|decider|lite|small|instant/i.test(id)) {
    categories.push('fast');
  }

  return {
    id,
    displayName,
    api: provider.api,
    providerId: provider.id,
    providerName: provider.name,
    providerMonogram: provider.monogram,
    providerAccent: provider.accentColor,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    ownedBy,
    contextWindow,
    maxOutputTokens,
    inputModalities,
    outputModalities,
    reasoning,
    reasoningLevels,
    toolCall,
    categories,
  };
}

function modelSortWeight(m: DiscoveredModel): number {
  const isGroup = m.id.startsWith('group/') ? 0 : 1;
  const isNonChat =
    m.categories.includes('embedding') || m.categories.includes('audio') ? 2 : 0;
  return isNonChat * 10 + isGroup;
}

export class ModelCatalogService {
  private collectCandidates(
    camp: CampaignSnapshot,
    extraProviders?: ExtraProviderInput[]
  ): ProviderCandidate[] {
    const configured = deriveConfiguredProviders(camp);
    const byKey = new Map<string, ProviderCandidate>();
    const usedIds = new Set<string>();
    let orderCounter = 0;

    // 1. Enabled providers derived from campaign config (explicit providers + legacy endpoints)
    for (const provider of configured) {
      if (provider.enabled === false) continue;
      const root = stripBaseUrlVersion(provider.baseUrl);
      if (!root || !isHttpUrl(root)) continue;
      const key = `${provider.api}::${root.toLowerCase()}`;
      if (byKey.has(key)) continue;

      let uniqueId = provider.id.trim() || deriveExtraProviderId(root, provider.api, usedIds);
      if (usedIds.has(uniqueId)) {
        uniqueId = deriveExtraProviderId(root, provider.api, usedIds, uniqueId);
      } else {
        usedIds.add(uniqueId);
      }

      const name = provider.name.trim() || inferProviderLabel(root, provider.api);
      byKey.set(key, {
        id: uniqueId,
        name,
        api: provider.api,
        monogram: buildProviderMonogram(name, root),
        accentColor: pickAccentColor(uniqueId),
        baseUrl: root,
        apiKey: (provider.apiKey || '').trim(),
        order: orderCounter++,
      });
    }

    // 2. Ad-hoc extraProviders supplied via POST /api/models/discover
    if (Array.isArray(extraProviders)) {
      for (const extra of extraProviders) {
        if (!extra || typeof extra.baseUrl !== 'string') continue;
        const root = stripBaseUrlVersion(extra.baseUrl);
        if (!root || !isHttpUrl(root)) continue;
        const api = resolveModelProtocol(extra.api, root, configured);
        const key = `${api}::${root.toLowerCase()}`;
        const cleanKey = (extra.apiKey || '').trim();
        const existing = byKey.get(key);
        if (existing) {
          if (cleanKey) existing.apiKey = cleanKey;
          if (extra.name?.trim()) {
            existing.name = extra.name.trim();
            existing.monogram = buildProviderMonogram(existing.name, root);
          }
          continue;
        }

        const uniqueId = deriveExtraProviderId(root, api, usedIds, extra.id);
        const name = extra.name?.trim() || inferProviderLabel(root, api);
        byKey.set(key, {
          id: uniqueId,
          name,
          api,
          monogram: buildProviderMonogram(name, root),
          accentColor: pickAccentColor(uniqueId),
          baseUrl: root,
          apiKey: cleanKey,
          order: orderCounter++,
        });
      }
    }

    return [...byKey.values()];
  }

  private async fetchModelsResponse(candidate: ProviderCandidate): Promise<Response> {
    const endpoint = /\/v\d+$/i.test(candidate.baseUrl)
      ? `${candidate.baseUrl}/models`
      : `${candidate.baseUrl}/v1/models`;

    if (candidate.api === 'anthropic-messages') {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'anthropic-version': '2023-06-01',
      };
      if (candidate.apiKey) {
        headers['x-api-key'] = candidate.apiKey;
      }

      const res = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(4500),
      });

      // Retry once with Bearer auth for Anthropic-compatible proxies that reject x-api-key
      if ((res.status === 401 || res.status === 403) && candidate.apiKey) {
        const bearerHeaders: Record<string, string> = {
          Accept: 'application/json',
          'anthropic-version': '2023-06-01',
          Authorization: `Bearer ${candidate.apiKey}`,
        };
        return fetch(endpoint, {
          method: 'GET',
          headers: bearerHeaders,
          signal: AbortSignal.timeout(4500),
        });
      }

      return res;
    }

    // openai-completions & openai-responses
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (candidate.apiKey) {
      headers.Authorization = `Bearer ${candidate.apiKey}`;
    }
    return fetch(endpoint, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(4500),
    });
  }

  private async probeProvider(candidate: ProviderCandidate): Promise<{
    provider: DiscoveredProvider;
    models: DiscoveredModel[];
    order: number;
  }> {
    const start = performance.now();

    try {
      const res = await this.fetchModelsResponse(candidate);
      const latencyMs = Math.max(1, Math.round(performance.now() - start));

      if (!res.ok) {
        return {
          provider: {
            id: candidate.id,
            name: candidate.name,
            api: candidate.api,
            monogram: candidate.monogram,
            accentColor: candidate.accentColor,
            baseUrl: candidate.baseUrl,
            apiKey: candidate.apiKey,
            status: 'error',
            latencyMs,
            modelCount: 0,
            error: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`,
          },
          models: [],
          order: candidate.order,
        };
      }

      const payload: unknown = await res.json();
      const rawList = parseRawModelsList(payload);
      const seenModelIds = new Set<string>();
      const models: DiscoveredModel[] = [];
      for (const raw of rawList) {
        const parsed = parseModelRecord(raw, candidate);
        if (!parsed || seenModelIds.has(parsed.id)) continue;
        seenModelIds.add(parsed.id);
        models.push(parsed);
      }

      models.sort((a, b) => {
        const wa = modelSortWeight(a);
        const wb = modelSortWeight(b);
        if (wa !== wb) return wa - wb;
        return a.displayName.localeCompare(b.displayName, 'en', { sensitivity: 'base' });
      });

      return {
        provider: {
          id: candidate.id,
          name: candidate.name,
          api: candidate.api,
          monogram: candidate.monogram,
          accentColor: candidate.accentColor,
          baseUrl: candidate.baseUrl,
          apiKey: candidate.apiKey,
          status: 'online',
          latencyMs,
          modelCount: models.length,
        },
        models,
        order: candidate.order,
      };
    } catch (err) {
      const latencyMs = Math.max(1, Math.round(performance.now() - start));
      const msg = err instanceof Error ? err.message : String(err);
      const isOffline =
        /ECONNREFUSED|ENOTFOUND|Unable to connect|ConnectionRefused|TimeoutError|timed out|aborted|fetch failed/i.test(
          msg
        );
      return {
        provider: {
          id: candidate.id,
          name: candidate.name,
          api: candidate.api,
          monogram: candidate.monogram,
          accentColor: candidate.accentColor,
          baseUrl: candidate.baseUrl,
          apiKey: candidate.apiKey,
          status: isOffline ? 'offline' : 'error',
          latencyMs,
          modelCount: 0,
          error: msg.slice(0, 180),
        },
        models: [],
        order: candidate.order,
      };
    }
  }

  async discoverCatalog(
    camp: CampaignSnapshot,
    extraProviders?: ExtraProviderInput[]
  ): Promise<ModelCatalogResponse> {
    const candidates = this.collectCandidates(camp, extraProviders);
    const settled = await Promise.allSettled(candidates.map((c) => this.probeProvider(c)));

    const results: Array<{
      provider: DiscoveredProvider;
      models: DiscoveredModel[];
      order: number;
    }> = [];

    for (let i = 0; i < settled.length; i++) {
      const item = settled[i];
      if (item.status === 'fulfilled') {
        results.push(item.value);
      } else {
        const c = candidates[i];
        results.push({
          provider: {
            id: c.id,
            name: c.name,
            api: c.api,
            monogram: c.monogram,
            accentColor: c.accentColor,
            baseUrl: c.baseUrl,
            apiKey: c.apiKey,
            status: 'error',
            modelCount: 0,
            error: String(item.reason || 'Unknown error').slice(0, 180),
          },
          models: [],
          order: c.order,
        });
      }
    }

    // Online providers first, preserving insertion order within each status tier
    const statusRank = (s: DiscoveredProvider['status']) =>
      s === 'online' ? 0 : s === 'error' ? 1 : 2;
    results.sort((a, b) => {
      const ra = statusRank(a.provider.status);
      const rb = statusRank(b.provider.status);
      if (ra !== rb) return ra - rb;
      return a.order - b.order;
    });

    return {
      fetchedAt: new Date().toISOString(),
      providers: results.map((r) => r.provider),
      models: results.flatMap((r) => r.models),
    };
  }
}
