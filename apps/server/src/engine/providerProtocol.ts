import type { CampaignSnapshot, ModelApiProtocol, ModelProviderConfig } from '../types';

const VALID_PROTOCOLS: ReadonlySet<ModelApiProtocol> = new Set<ModelApiProtocol>([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
]);

export function isValidModelProtocol(v: unknown): v is ModelApiProtocol {
  return typeof v === 'string' && VALID_PROTOCOLS.has(v as ModelApiProtocol);
}

/**
 * Strips trailing slashes and trailing `/v1` for canonical provider key comparison
 * and `/v1/models` endpoint building.
 */
export function stripBaseUrlVersion(raw: string): string {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/\/v1$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -3).replace(/\/+$/, '');
  }
  return trimmed;
}

/**
 * Normalizes a provider base URL for the target Pi AI SDK wire protocol:
 * - `anthropic-messages`: strips trailing `/v1` (Anthropic SDK appends `/v1/messages` automatically)
 * - `openai-completions` & `openai-responses`: appends `/v1` unless already ending in `/v\d+`
 */
export function normalizeProviderBaseUrl(raw: string, api: ModelApiProtocol): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (api === 'anthropic-messages') {
    return trimmed.replace(/\/v1$/i, '').replace(/\/+$/, '');
  }
  return /\/v\d+$/i.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

/**
 * Builds a clean, vendor-neutral display label from host and optional port.
 */
export function inferProviderLabel(baseUrl: string, api: ModelApiProtocol): string {
  const root = stripBaseUrlVersion(baseUrl);
  if (!root) return api;
  try {
    const parsed = new URL(root);
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    return root;
  }
}

/**
 * Resolves the effective Pi AI wire protocol for an endpoint:
 * 1. Explicit valid `explicitApi`
 * 2. Matching configured provider in `providers` (by canonical `stripBaseUrlVersion`)
 * 3. `api.anthropic.com` heuristic -> `'anthropic-messages'`
 * 4. `fallbackDefault` or `'openai-completions'`
 */
export function resolveModelProtocol(
  explicitApi: ModelApiProtocol | undefined,
  baseUrl: string | undefined,
  providers?: ModelProviderConfig[],
  fallbackDefault?: ModelApiProtocol
): ModelApiProtocol {
  if (isValidModelProtocol(explicitApi)) {
    return explicitApi;
  }

  const targetRoot = stripBaseUrlVersion(baseUrl || '').toLowerCase();
  if (targetRoot && Array.isArray(providers) && providers.length > 0) {
    const enabledMatch = providers.find(
      (p) =>
        p &&
        p.enabled !== false &&
        isValidModelProtocol(p.api) &&
        stripBaseUrlVersion(p.baseUrl).toLowerCase() === targetRoot
    );
    if (enabledMatch) return enabledMatch.api;

    const anyMatch = providers.find(
      (p) =>
        p &&
        isValidModelProtocol(p.api) &&
        stripBaseUrlVersion(p.baseUrl).toLowerCase() === targetRoot
    );
    if (anyMatch) return anyMatch.api;
  }

  if (typeof baseUrl === 'string' && baseUrl.toLowerCase().includes('api.anthropic.com')) {
    return 'anthropic-messages';
  }

  return isValidModelProtocol(fallbackDefault) ? fallbackDefault : 'openai-completions';
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\/[^/\s]+/i.test(url);
}

function deriveProviderId(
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

/**
 * Derives the deduplicated list of configured providers for a campaign:
 * - Starts with explicit `camp.modelConfig.providers` (preserving their `enabled` flags)
 * - Deduplicates by `${api}::${stripBaseUrlVersion(baseUrl).toLowerCase()}`
 * - Automatically absorbs any legacy/unlisted endpoints from `modelConfig`, `agents`, and `puppets`
 */
export function deriveConfiguredProviders(camp: CampaignSnapshot): ModelProviderConfig[] {
  const byKey = new Map<string, ModelProviderConfig>();
  const usedIds = new Set<string>();
  const explicitProviders: ModelProviderConfig[] = [];

  const rawExplicit = Array.isArray(camp.modelConfig?.providers) ? camp.modelConfig.providers : [];
  for (const item of rawExplicit) {
    if (!item || typeof item.baseUrl !== 'string') continue;
    const root = stripBaseUrlVersion(item.baseUrl);
    if (!root || !isHttpUrl(root)) continue;
    const api = resolveModelProtocol(item.api, root);
    const key = `${api}::${root.toLowerCase()}`;
    const cleanKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
    const existing = byKey.get(key);
    if (existing) {
      if (cleanKey && !existing.apiKey) existing.apiKey = cleanKey;
      continue;
    }

    const provider: ModelProviderConfig = {
      id: deriveProviderId(root, api, usedIds, item.id),
      name: item.name?.trim() || inferProviderLabel(root, api),
      api,
      baseUrl: root,
      apiKey: cleanKey,
      enabled: item.enabled !== false,
    };
    byKey.set(key, provider);
    explicitProviders.push(provider);
  }

  const absorbLegacy = (
    rawUrl?: string,
    rawKey?: string,
    explicitApi?: ModelApiProtocol
  ) => {
    if (typeof rawUrl !== 'string') return;
    const root = stripBaseUrlVersion(rawUrl);
    if (!root || !isHttpUrl(root)) return;
    const api = resolveModelProtocol(explicitApi, root, explicitProviders);
    const key = `${api}::${root.toLowerCase()}`;
    const cleanKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    const existing = byKey.get(key);
    if (existing) {
      if (cleanKey && !existing.apiKey) {
        existing.apiKey = cleanKey;
      }
      return;
    }

    byKey.set(key, {
      id: deriveProviderId(root, api, usedIds),
      name: inferProviderLabel(root, api),
      api,
      baseUrl: root,
      apiKey: cleanKey,
      enabled: true,
    });
  };

  const mc = camp.modelConfig;
  if (mc) {
    absorbLegacy(mc.agentBaseUrl, mc.agentApiKey, mc.agentApi);
    absorbLegacy(mc.puppetBaseUrl, mc.puppetApiKey, mc.puppetApi);
    absorbLegacy(mc.fallbackBaseUrl, mc.fallbackApiKey, mc.fallbackApi);
    absorbLegacy(mc.systemOne?.baseUrl, mc.systemOne?.apiKey, undefined);
  }

  for (const agent of camp.agents || []) {
    absorbLegacy(agent.llmConfig?.baseUrl, agent.llmConfig?.apiKey, agent.llmConfig?.api);
    absorbLegacy(
      agent.llmConfig?.fallbackBaseUrl,
      agent.llmConfig?.fallbackApiKey,
      agent.llmConfig?.fallbackApi
    );
  }

  for (const puppet of camp.puppets || []) {
    absorbLegacy(puppet.llmConfig?.baseUrl, puppet.llmConfig?.apiKey, puppet.llmConfig?.api);
  }

  return [...byKey.values()];
}
