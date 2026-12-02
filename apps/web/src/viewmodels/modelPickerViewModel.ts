import { createObservableStore, type ObservableStore } from '../mvvm/observableStore';
import type { CampaignRepository } from '../models/campaignRepository';
import type {
  CustomProviderProbe,
  DiscoveredModel,
  ModelApiProtocol,
  ModelCatalogResponse,
  ModelCategoryFilter,
  ModelProviderConfig,
  ModelRoutingConfig,
} from '../types/trpg';

export type { ModelApiProtocol, ModelCategoryFilter, ModelProviderConfig } from '../types/trpg';

export const PROTOCOL_LABELS: Record<ModelApiProtocol, { short: string; full: string }> = {
  'openai-completions': {
    short: 'OpenAI Chat',
    full: 'OpenAI Compatible (/v1/chat/completions)',
  },
  'openai-responses': {
    short: 'OpenAI Responses',
    full: 'OpenAI Responses (/v1/responses)',
  },
  'anthropic-messages': {
    short: 'Anthropic',
    full: 'Anthropic Messages (/v1/messages)',
  },
};

export function normalizeModelProtocol(api?: string): ModelApiProtocol {
  if (api === 'openai-responses' || api === 'anthropic-messages' || api === 'openai-completions') {
    return api;
  }
  return 'openai-completions';
}

export function canonicalEndpointKey(url?: string): string {
  return (url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')
    .toLowerCase();
}

export function deriveGenericProviderName(baseUrl: string): string {
  const normalized = normalizeProviderBaseUrl(baseUrl);
  if (!normalized) return 'Custom Provider';
  try {
    const parsed = new URL(normalized);
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      return `Local (${parsed.host})`;
    }
    return parsed.host || normalized;
  } catch {
    return normalized.replace(/^https?:\/\//i, '').slice(0, 32) || 'Custom Provider';
  }
}

function slugifyProviderToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
}

export function createProviderId(
  name: string,
  baseUrl: string,
  api: ModelApiProtocol = 'openai-completions',
  existingIds?: ReadonlySet<string>
): string {
  const baseSlug = slugifyProviderToken(name) || slugifyProviderToken(baseUrl) || 'provider';
  const protoSuffix =
    api === 'anthropic-messages' ? 'anthropic' : api === 'openai-responses' ? 'responses' : '';
  const initial = `prov-${baseSlug}`;
  if (!existingIds || !existingIds.has(initial)) {
    return initial;
  }
  if (protoSuffix) {
    const withProto = `${initial}-${protoSuffix}`;
    if (!existingIds.has(withProto)) return withProto;
  }
  let n = 2;
  while (existingIds.has(`${initial}-${n}`)) {
    n += 1;
  }
  return `${initial}-${n}`;
}

export function deriveProjectProviders(modelConfig?: ModelRoutingConfig | null): ModelProviderConfig[] {
  if (!modelConfig) return [];

  if (Array.isArray(modelConfig.providers) && modelConfig.providers.length > 0) {
    const seenIds = new Set<string>();
    const normalizedList: ModelProviderConfig[] = [];
    for (const raw of modelConfig.providers) {
      if (!raw || typeof raw.baseUrl !== 'string' || !raw.baseUrl.trim()) continue;
      const baseUrl = normalizeProviderBaseUrl(raw.baseUrl);
      const api = normalizeModelProtocol(raw.api);
      const name = raw.name?.trim() || deriveGenericProviderName(baseUrl);
      const id =
        raw.id?.trim() && !seenIds.has(raw.id.trim())
          ? raw.id.trim()
          : createProviderId(name, baseUrl, api, seenIds);
      seenIds.add(id);
      normalizedList.push({
        id,
        name,
        api,
        baseUrl,
        apiKey: raw.apiKey || '',
        enabled: raw.enabled !== false,
      });
    }
    if (normalizedList.length > 0) {
      return normalizedList;
    }
  }

  const candidates: Array<{
    baseUrl?: string;
    apiKey?: string;
    api?: ModelApiProtocol;
  }> = [
    {
      baseUrl: modelConfig.agentBaseUrl,
      apiKey: modelConfig.agentApiKey,
      api: modelConfig.agentApi,
    },
    {
      baseUrl: modelConfig.puppetBaseUrl,
      apiKey: modelConfig.puppetApiKey,
      api: modelConfig.puppetApi,
    },
    {
      baseUrl: modelConfig.fallbackBaseUrl,
      apiKey: modelConfig.fallbackApiKey,
      api: modelConfig.fallbackApi,
    },
    {
      baseUrl: modelConfig.systemOne?.baseUrl,
      apiKey: modelConfig.systemOne?.apiKey,
      api: undefined,
    },
  ];

  const byKey = new Map<string, ModelProviderConfig>();
  const usedIds = new Set<string>();

  for (const item of candidates) {
    const rawUrl = item.baseUrl?.trim();
    if (!rawUrl) continue;
    const baseUrl = normalizeProviderBaseUrl(rawUrl);
    const api = normalizeModelProtocol(item.api);
    const dedupKey = `${canonicalEndpointKey(baseUrl)}::${api}`;
    const cleanKey = (item.apiKey || '').trim();
    const existing = byKey.get(dedupKey);
    if (existing) {
      if (!existing.apiKey && cleanKey) {
        existing.apiKey = cleanKey;
      }
      continue;
    }
    const name = deriveGenericProviderName(baseUrl);
    const id = createProviderId(name, baseUrl, api, usedIds);
    usedIds.add(id);
    byKey.set(dedupKey, {
      id,
      name,
      api,
      baseUrl,
      apiKey: cleanKey,
      enabled: true,
    });
  }

  return Array.from(byKey.values());
}

export interface ModelCatalogFilter {
  providerId: string;
  category: ModelCategoryFilter;
  query: string;
}

export interface FilteredModelCatalog {
  models: DiscoveredModel[];
  categoryCounts: Record<ModelCategoryFilter, number>;
  totalInProvider: number;
}

export interface ModelPickerState {
  catalog: ModelCatalogResponse | null;
  loading: boolean;
  probing: boolean;
  error: string | null;
  extraProviders: CustomProviderProbe[];
  lastFetchedAt: string | null;
}

export interface ModelPickerViewModel {
  store: ObservableStore<ModelPickerState>;
  loadCatalog: (force?: boolean) => Promise<ModelCatalogResponse | null>;
  probeCustomProvider: (
    baseUrl: string,
    apiKey?: string,
    name?: string,
    api?: ModelApiProtocol
  ) => Promise<ModelCatalogResponse | null>;
  removeCustomProvider: (
    baseUrl: string,
    api?: ModelApiProtocol
  ) => Promise<ModelCatalogResponse | null>;
  invalidateCatalog: () => void;
  clearError: () => void;
}

const STORAGE_KEY = 'tttrpge.customModelProviders.v1';
const CACHE_TTL_MS = 30_000;

export function normalizeProviderBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function formatTokenCount(n?: number): string {
  if (n === undefined || n === null || !Number.isFinite(n) || n <= 0) {
    return '—';
  }
  if (n >= 1_000_000) {
    const val =
      n % 1_000_000 !== 0 && n % 1_048_576 === 0 ? n / 1_048_576 : n / 1_000_000;
    return `${val.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const val = n % 1_000 !== 0 && n % 1_024 === 0 ? n / 1_024 : n / 1_000;
    return `${Math.round(val)}K`;
  }
  return String(Math.round(n));
}

function modelMatchesCategory(model: DiscoveredModel, category: ModelCategoryFilter): boolean {
  if (category === 'all') return true;
  const cats = model.categories || [];
  const hasChat = cats.includes('chat');
  const hasReasoning = Boolean(model.reasoning) || cats.includes('reasoning');
  const hasVision =
    cats.includes('vision') ||
    (model.inputModalities || []).some((m) => {
      const low = m.toLowerCase();
      return low === 'image' || low === 'vision';
    });
  const hasFast = cats.includes('fast');

  switch (category) {
    case 'chat':
      return hasChat;
    case 'reasoning':
      return hasReasoning;
    case 'vision':
      return hasVision;
    case 'fast':
      return hasFast;
    case 'other':
      return (
        cats.includes('embedding') ||
        cats.includes('audio') ||
        (!hasChat && !hasReasoning && !hasVision && !hasFast)
      );
    default:
      return true;
  }
}

function modelMatchesQuery(model: DiscoveredModel, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const proto = normalizeModelProtocol(model.api);
  const haystack = [
    model.id,
    model.displayName,
    model.providerId,
    model.providerName,
    proto,
    PROTOCOL_LABELS[proto].short,
    model.ownedBy || '',
    model.baseUrl,
    ...(model.categories || []),
    ...(model.inputModalities || []),
  ]
    .join(' ')
    .toLowerCase();

  for (let i = 0; i < tokens.length; i++) {
    if (!haystack.includes(tokens[i])) return false;
  }
  return true;
}

export function filterModelCatalog(
  catalog: ModelCatalogResponse | null,
  filter: ModelCatalogFilter
): FilteredModelCatalog {
  const emptyCounts: Record<ModelCategoryFilter, number> = {
    all: 0,
    chat: 0,
    reasoning: 0,
    vision: 0,
    fast: 0,
    other: 0,
  };

  if (!catalog || !Array.isArray(catalog.models)) {
    return { models: [], categoryCounts: emptyCounts, totalInProvider: 0 };
  }

  const providerId = filter.providerId?.trim() || 'all';
  const providerScoped =
    providerId === 'all'
      ? catalog.models
      : catalog.models.filter((m) => m.providerId === providerId);

  const tokens = filter.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const queryScoped =
    tokens.length === 0
      ? providerScoped
      : providerScoped.filter((m) => modelMatchesQuery(m, tokens));

  const categoryCounts: Record<ModelCategoryFilter, number> = {
    all: queryScoped.length,
    chat: 0,
    reasoning: 0,
    vision: 0,
    fast: 0,
    other: 0,
  };

  for (let i = 0; i < queryScoped.length; i++) {
    const m = queryScoped[i];
    if (modelMatchesCategory(m, 'chat')) categoryCounts.chat += 1;
    if (modelMatchesCategory(m, 'reasoning')) categoryCounts.reasoning += 1;
    if (modelMatchesCategory(m, 'vision')) categoryCounts.vision += 1;
    if (modelMatchesCategory(m, 'fast')) categoryCounts.fast += 1;
    if (modelMatchesCategory(m, 'other')) categoryCounts.other += 1;
  }

  const models =
    filter.category === 'all'
      ? queryScoped
      : queryScoped.filter((m) => modelMatchesCategory(m, filter.category));

  return {
    models,
    categoryCounts,
    totalInProvider: providerScoped.length,
  };
}

function readStoredProviders(): CustomProviderProbe[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (p): p is CustomProviderProbe =>
          Boolean(p && typeof p === 'object' && typeof p.baseUrl === 'string' && p.baseUrl.trim())
      )
      .map((p) => ({
        ...(p.id ? { id: p.id } : {}),
        ...(p.name ? { name: p.name } : {}),
        api: normalizeModelProtocol(p.api),
        baseUrl: normalizeProviderBaseUrl(p.baseUrl),
        ...(p.apiKey ? { apiKey: p.apiKey } : {}),
      }));
  } catch {
    return [];
  }
}

function writeStoredProviders(providers: CustomProviderProbe[]): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(providers));
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function createModelPickerViewModel(
  repo: Pick<CampaignRepository, 'discoverModels'>
): ModelPickerViewModel {
  const store = createObservableStore<ModelPickerState>({
    catalog: null,
    loading: false,
    probing: false,
    error: null,
    extraProviders: readStoredProviders(),
    lastFetchedAt: null,
  });

  let requestGen = 0;
  let lastFetchEpoch = 0;

  const fetchCatalog = async (
    providers: CustomProviderProbe[],
    isProbe: boolean
  ): Promise<ModelCatalogResponse | null> => {
    const myGen = ++requestGen;
    store.setState(
      isProbe ? { probing: true, error: null } : { loading: true, error: null }
    );
    try {
      const catalog = await repo.discoverModels(providers.length > 0 ? providers : undefined);
      if (myGen !== requestGen) return null;
      lastFetchEpoch = Date.now();
      store.setState({
        catalog,
        loading: false,
        probing: false,
        error: null,
        extraProviders: providers,
        lastFetchedAt: catalog.fetchedAt || new Date().toISOString(),
      });
      return catalog;
    } catch (err) {
      if (myGen !== requestGen) return null;
      store.setState({
        loading: false,
        probing: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  const loadCatalog: ModelPickerViewModel['loadCatalog'] = async (force = false) => {
    const current = store.getState();
    if (
      !force &&
      current.catalog &&
      lastFetchEpoch > 0 &&
      Date.now() - lastFetchEpoch < CACHE_TTL_MS
    ) {
      return current.catalog;
    }
    return fetchCatalog(current.extraProviders, false);
  };

  const probeCustomProvider: ModelPickerViewModel['probeCustomProvider'] = async (
    baseUrl,
    apiKey = '',
    name,
    api = 'openai-completions'
  ) => {
    const normalized = normalizeProviderBaseUrl(baseUrl);
    if (!normalized) {
      store.setState({ error: '请输入有效的自定义端点 Base URL' });
      return null;
    }
    const cleanName = name?.trim() || undefined;
    const cleanKey = apiKey.trim();
    const resolvedApi = normalizeModelProtocol(api);
    const prev = store.getState().extraProviders;
    const nextEntry: CustomProviderProbe = {
      ...(cleanName ? { name: cleanName } : {}),
      api: resolvedApi,
      baseUrl: normalized,
      ...(cleanKey ? { apiKey: cleanKey } : {}),
    };
    const existsIdx = prev.findIndex(
      (p) =>
        normalizeProviderBaseUrl(p.baseUrl) === normalized &&
        normalizeModelProtocol(p.api) === resolvedApi
    );
    const nextProviders =
      existsIdx >= 0
        ? prev.map((p, i) => (i === existsIdx ? { ...p, ...nextEntry } : p))
        : [...prev, nextEntry];

    writeStoredProviders(nextProviders);
    return fetchCatalog(nextProviders, true);
  };

  const removeCustomProvider: ModelPickerViewModel['removeCustomProvider'] = async (
    baseUrl,
    api
  ) => {
    const normalized = normalizeProviderBaseUrl(baseUrl);
    const nextProviders = store.getState().extraProviders.filter((p) => {
      if (normalizeProviderBaseUrl(p.baseUrl) !== normalized) return true;
      if (api) return normalizeModelProtocol(p.api) !== normalizeModelProtocol(api);
      return false;
    });
    writeStoredProviders(nextProviders);
    store.setState({ extraProviders: nextProviders });
    return fetchCatalog(nextProviders, false);
  };

  const invalidateCatalog: ModelPickerViewModel['invalidateCatalog'] = () => {
    lastFetchEpoch = 0;
  };

  const clearError: ModelPickerViewModel['clearError'] = () => {
    store.setState({ error: null });
  };

  return {
    store,
    loadCatalog,
    probeCustomProvider,
    removeCustomProvider,
    invalidateCatalog,
    clearError,
  };
}
