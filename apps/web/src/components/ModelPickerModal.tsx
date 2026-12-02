import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cpu,
  Globe,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  PROTOCOL_LABELS,
  canonicalEndpointKey,
  deriveGenericProviderName,
  filterModelCatalog,
  formatTokenCount,
  normalizeModelProtocol,
  normalizeProviderBaseUrl,
  useManagementViewModel,
  useModelPickerSelector,
  useModelPickerViewModel,
} from '../viewmodels';
import type { DiscoveredModel, ModelApiProtocol, ModelCategoryFilter } from '../types/trpg';

export interface ModelPickerModalProps {
  open: boolean;
  title?: string;
  currentModel?: string;
  currentBaseUrl?: string;
  allowFallbackAction?: boolean;
  onSelect: (model: DiscoveredModel) => void;
  onSelectFallback?: (model: DiscoveredModel) => void;
  onClose: () => void;
}

const CATEGORY_TABS: Array<{ id: ModelCategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'chat', label: 'Chat' },
  { id: 'reasoning', label: 'Reasoning' },
  { id: 'vision', label: 'Vision' },
  { id: 'fast', label: 'Fast' },
  { id: 'other', label: 'Other' },
];

function modelKey(model: DiscoveredModel): string {
  return `${model.providerId}::${model.id}`;
}

function normalizeEndpointForMatch(url?: string): string {
  return (url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')
    .toLowerCase();
}

function protocolBadgeText(api?: ModelApiProtocol): string {
  const resolved = normalizeModelProtocol(api);
  if (resolved === 'openai-responses') return 'Responses';
  if (resolved === 'anthropic-messages') return 'Anthropic';
  return 'OpenAI Chat';
}

function protocolPlaceholder(api: ModelApiProtocol): string {
  if (api === 'anthropic-messages') {
    return 'Base URL，如 https://api.anthropic.com';
  }
  return 'Base URL，如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1';
}

function formatHostHint(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host;
  } catch {
    return url.replace(/^https?:\/\//i, '').slice(0, 26);
  }
}

function formatTimeShort(iso: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

export const ModelPickerModal: React.FC<ModelPickerModalProps> = ({
  open,
  title,
  currentModel,
  currentBaseUrl,
  allowFallbackAction,
  onSelect,
  onSelectFallback,
  onClose,
}) => {
  const pickerVM = useModelPickerViewModel();
  const managementVM = useManagementViewModel();
  const { catalog, loading, probing, error, extraProviders, lastFetchedAt } =
    useModelPickerSelector((s) => ({
      catalog: s.catalog,
      loading: s.loading,
      probing: s.probing,
      error: s.error,
      extraProviders: s.extraProviders,
      lastFetchedAt: s.lastFetchedAt,
    }));

  const [query, setQuery] = useState('');
  const [providerId, setProviderId] = useState<string>('all');
  const [category, setCategory] = useState<ModelCategoryFilter>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [customDrawerOpen, setCustomDrawerOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customApi, setCustomApi] = useState<ModelApiProtocol>('openai-completions');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [saveAsProjectProvider, setSaveAsProjectProvider] = useState(true);
  const [savingProvider, setSavingProvider] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const customDrawerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setProviderId('all');
    setCategory('all');
    setCustomDrawerOpen(false);
    setCustomApi('openai-completions');
    setSaveAsProjectProvider(true);
    setLocalError(null);
    void pickerVM.loadCatalog(false);
    const t = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
    return () => clearTimeout(t);
  }, [open, pickerVM]);

  const currentMatchKey = useMemo(() => {
    if (!catalog || !currentModel) return null;
    const normCurrent = normalizeEndpointForMatch(currentBaseUrl);
    if (normCurrent) {
      const exact = catalog.models.find(
        (m) => m.id === currentModel && normalizeEndpointForMatch(m.baseUrl) === normCurrent
      );
      if (exact) return modelKey(exact);
    }
    const byId = catalog.models.find((m) => m.id === currentModel);
    return byId ? modelKey(byId) : null;
  }, [catalog, currentModel, currentBaseUrl]);

  const filtered = useMemo(
    () =>
      filterModelCatalog(catalog, {
        providerId,
        category,
        query,
      }),
    [catalog, providerId, category, query]
  );

  // Keep selectedKey valid and prioritize current model on initial load
  useEffect(() => {
    if (!open) return;
    if (filtered.models.length === 0) {
      setSelectedKey(null);
      return;
    }
    if (selectedKey && filtered.models.some((m) => modelKey(m) === selectedKey)) {
      return;
    }
    if (currentMatchKey && filtered.models.some((m) => modelKey(m) === currentMatchKey)) {
      setSelectedKey(currentMatchKey);
      return;
    }
    setSelectedKey(modelKey(filtered.models[0]));
  }, [open, filtered.models, selectedKey, currentMatchKey]);

  const activeModel = useMemo(
    () =>
      filtered.models.find((m) => modelKey(m) === selectedKey) ||
      filtered.models[0] ||
      null,
    [filtered.models, selectedKey]
  );

  const activeProvider = useMemo(() => {
    if (!activeModel || !catalog) return null;
    return catalog.providers.find((p) => p.id === activeModel.providerId) || null;
  }, [activeModel, catalog]);

  const scrollModelIntoView = (key: string) => {
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-omp-model-key="${CSS.escape(key)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  };

  // Keyboard navigation in capture phase so Escape never leaks to underlying modals
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (customDrawerOpen) {
          setCustomDrawerOpen(false);
          searchInputRef.current?.focus();
        } else {
          onClose();
        }
        return;
      }

      const target = e.target as Node | null;
      if (target && customDrawerRef.current?.contains(target)) {
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (filtered.models.length === 0) return;
        const idx = filtered.models.findIndex((m) => modelKey(m) === selectedKey);
        const nextIdx = idx < 0 ? 0 : (idx + 1) % filtered.models.length;
        const nextKey = modelKey(filtered.models[nextIdx]);
        setSelectedKey(nextKey);
        scrollModelIntoView(nextKey);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (filtered.models.length === 0) return;
        const idx = filtered.models.findIndex((m) => modelKey(m) === selectedKey);
        const prevIdx =
          idx <= 0 ? filtered.models.length - 1 : idx - 1;
        const prevKey = modelKey(filtered.models[prevIdx]);
        setSelectedKey(prevKey);
        scrollModelIntoView(prevKey);
      } else if (e.key === 'Enter') {
        if (!activeModel) return;
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLButtonElement &&
          activeEl.dataset.ompRole !== 'model-row'
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onSelect(activeModel);
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, customDrawerOpen, filtered.models, selectedKey, activeModel, onSelect, onClose]);

  if (!open) return null;

  const totalModels = catalog?.models.length ?? 0;
  const providers = catalog?.providers ?? [];

  const handleProbeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeProviderBaseUrl(customBaseUrl);
    if (!normalized || probing || savingProvider) return;
    setLocalError(null);

    if (saveAsProjectProvider) {
      setSavingProvider(true);
      try {
        await managementVM.upsertProjectProvider({
          id: '',
          name: customName.trim() || deriveGenericProviderName(normalized),
          api: customApi,
          baseUrl: normalized,
          apiKey: customApiKey.trim(),
          enabled: true,
        });
        const latest = pickerVM.store.getState().catalog;
        const targetKey = canonicalEndpointKey(normalized);
        const added =
          latest?.providers.find(
            (p) =>
              canonicalEndpointKey(p.baseUrl) === targetKey &&
              normalizeModelProtocol(p.api) === customApi
          ) || latest?.providers.find((p) => canonicalEndpointKey(p.baseUrl) === targetKey);
        if (added) {
          setProviderId(added.id);
        }
        setCustomName('');
        setCustomBaseUrl('');
        setCustomApiKey('');
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : String(err));
      } finally {
        setSavingProvider(false);
      }
      return;
    }

    const res = await pickerVM.probeCustomProvider(
      normalized,
      customApiKey,
      customName,
      customApi
    );
    if (res) {
      const targetKey = canonicalEndpointKey(normalized);
      const added =
        res.providers.find(
          (p) =>
            canonicalEndpointKey(p.baseUrl) === targetKey &&
            normalizeModelProtocol(p.api) === customApi
        ) || res.providers.find((p) => canonicalEndpointKey(p.baseUrl) === targetKey);
      if (added) {
        setProviderId(added.id);
      }
      setCustomName('');
      setCustomBaseUrl('');
      setCustomApiKey('');
    }
  };

  return (
    <div
      className="omp-picker-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title || '选择模型'}
    >
      <div className="omp-picker-window" onClick={(e) => e.stopPropagation()}>
        {/* Top Search & Action Bar */}
        <header className="omp-picker-topbar">
          <div className="omp-picker-search-box">
            <Search size={15} className="omp-picker-search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              className="omp-picker-search-input"
              placeholder={
                title
                  ? `${title} — Search models, providers, capabilities...`
                  : 'Search models, providers, capabilities...'
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="omp-picker-clear-btn"
                onClick={() => {
                  setQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label="清除搜索"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="omp-picker-top-actions">
            <span className="omp-picker-count-pill tabular">
              {filtered.models.length}
              {filtered.models.length !== totalModels ? ` / ${totalModels}` : ''} models
            </span>
            <button
              type="button"
              className="omp-picker-tool-btn"
              onClick={() => void pickerVM.loadCatalog(true)}
              disabled={loading}
              title="重新拉取所有端点的实时模型列表"
            >
              <RefreshCw size={13} className={loading ? 'omp-spin' : undefined} />
              <span>刷新</span>
            </button>
            <button
              type="button"
              className={`omp-picker-tool-btn ${customDrawerOpen ? 'is-active' : ''}`}
              onClick={() => setCustomDrawerOpen((v) => !v)}
            >
              <Plus size={13} />
              <span>自定义端点</span>
            </button>
            <button
              type="button"
              className="omp-picker-icon-close"
              onClick={onClose}
              aria-label="关闭模型选择器"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Inline Custom Endpoint Probe Drawer */}
        {customDrawerOpen && (
          <div ref={customDrawerRef} className="omp-picker-custom-drawer">
            <form className="omp-picker-custom-form" onSubmit={(e) => void handleProbeSubmit(e)}>
              <input
                type="text"
                className="omp-picker-drawer-input is-name"
                placeholder="供应商名称（选填）"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
              />
              <select
                className="omp-picker-drawer-input is-proto"
                value={customApi}
                onChange={(e) => setCustomApi(e.target.value as ModelApiProtocol)}
                aria-label="选择 API 协议"
              >
                <option value="openai-completions">OpenAI Chat</option>
                <option value="openai-responses">OpenAI Responses</option>
                <option value="anthropic-messages">Anthropic Messages</option>
              </select>
              <input
                type="text"
                className="omp-picker-drawer-input is-url"
                placeholder={protocolPlaceholder(customApi)}
                value={customBaseUrl}
                onChange={(e) => setCustomBaseUrl(e.target.value)}
              />
              <input
                type="password"
                className="omp-picker-drawer-input is-key"
                placeholder="API Key（选填）"
                value={customApiKey}
                onChange={(e) => setCustomApiKey(e.target.value)}
              />
              <button
                type="submit"
                className="omp-picker-probe-btn"
                disabled={probing || savingProvider || !customBaseUrl.trim()}
              >
                {probing || savingProvider ? (
                  <RefreshCw size={13} className="omp-spin" />
                ) : (
                  <Globe size={13} />
                )}
                <span>{probing || savingProvider ? '探测中…' : '拉取模型'}</span>
              </button>
            </form>

            <div className="omp-picker-drawer-meta">
              <label className="omp-picker-save-check">
                <input
                  type="checkbox"
                  checked={saveAsProjectProvider}
                  onChange={(e) => setSaveAsProjectProvider(e.target.checked)}
                />
                <span>保存为项目供应商（同步写入设置 → 模型供应商注册表）</span>
              </label>
              <span className="omp-picker-proto-hint">{PROTOCOL_LABELS[customApi].full}</span>
            </div>

            {extraProviders.length > 0 && (
              <div className="omp-picker-custom-chips">
                <span className="omp-picker-custom-chips-label">临时探测端点：</span>
                {extraProviders.map((ep) => {
                  const epApi = normalizeModelProtocol(ep.api);
                  return (
                    <span key={`${ep.baseUrl}::${epApi}`} className="omp-picker-custom-chip">
                      <span className={`omp-proto-badge is-${epApi}`}>
                        {protocolBadgeText(epApi)}
                      </span>
                      <span className="omp-mono">{ep.name || formatHostHint(ep.baseUrl)}</span>
                      <button
                        type="button"
                        className="omp-picker-custom-chip-del"
                        onClick={() => void pickerVM.removeCustomProvider(ep.baseUrl, epApi)}
                        title={`移除 ${ep.baseUrl}`}
                        aria-label={`移除端点 ${ep.baseUrl}`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Error Banner */}
        {(error || localError) && (
          <div className="omp-picker-error-bar">
            <AlertCircle size={14} />
            <span>{localError || error}</span>
            <button
              type="button"
              className="omp-picker-clear-btn"
              onClick={() => {
                setLocalError(null);
                pickerVM.clearError();
              }}
              aria-label="关闭错误提示"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* 3-Column OMP Core Layout */}
        <div className="omp-picker-body">
          {/* Column 1: Left Providers Rail */}
          <aside className="omp-picker-rail" aria-label="模型供应商">
            <button
              type="button"
              className={`omp-provider-item ${providerId === 'all' ? 'is-active' : ''}`}
              onClick={() => setProviderId('all')}
            >
              <span className="omp-provider-monogram is-all">
                <Cpu size={12} />
              </span>
              <span className="omp-provider-meta">
                <span className="omp-provider-name">All models</span>
                <span className="omp-provider-sub">{providers.length} endpoints</span>
              </span>
              <span className="omp-provider-right tabular">{totalModels}</span>
            </button>

            <div className="omp-rail-section-label">PROVIDERS</div>

            <div className="omp-provider-list">
              {providers.map((prov) => {
                const isSelected = providerId === prov.id;
                const provApi = normalizeModelProtocol(prov.api);
                const statusClass =
                  prov.status === 'online'
                    ? 'is-online'
                    : prov.status === 'error'
                      ? 'is-error'
                      : 'is-offline';
                return (
                  <button
                    key={prov.id}
                    type="button"
                    className={`omp-provider-item ${isSelected ? 'is-active' : ''}`}
                    onClick={() => setProviderId(prov.id)}
                    title={
                      prov.error
                        ? `${PROTOCOL_LABELS[provApi].short} · ${prov.baseUrl} — ${prov.error}`
                        : `${PROTOCOL_LABELS[provApi].full} · ${prov.baseUrl}${
                            prov.latencyMs !== undefined ? ` (${prov.latencyMs}ms)` : ''
                          }`
                    }
                  >
                    <span
                      className="omp-provider-monogram"
                      style={{
                        color: prov.accentColor || '#dfa12b',
                        borderColor: `${prov.accentColor || '#dfa12b'}44`,
                        backgroundColor: `${prov.accentColor || '#dfa12b'}18`,
                      }}
                    >
                      {prov.monogram || prov.name.slice(0, 2)}
                    </span>
                    <span className="omp-provider-meta">
                      <span className="omp-provider-name">{prov.name}</span>
                      <span className="omp-provider-sub-row">
                        <span className={`omp-proto-badge is-${provApi}`}>
                          {protocolBadgeText(provApi)}
                        </span>
                        <span className="omp-provider-sub tabular">
                          {prov.status === 'online' && prov.latencyMs !== undefined
                            ? `${prov.latencyMs}ms`
                            : prov.status === 'online'
                              ? formatHostHint(prov.baseUrl)
                              : prov.error
                                ? 'unreachable'
                                : prov.status}
                        </span>
                      </span>
                    </span>
                    <span className="omp-provider-right">
                      <span className={`omp-status-dot ${statusClass}`} />
                      <span className="tabular">{prov.modelCount}</span>
                    </span>
                  </button>
                );
              })}

              {!loading && providers.length === 0 && (
                <div className="omp-rail-empty">
                  未探测到已配置的端点，可点击右上角「+ 自定义端点」手动拉取。
                </div>
              )}
            </div>
          </aside>

          {/* Column 2: Center Models List */}
          <section className="omp-picker-center" aria-label="模型列表">
            <div className="omp-category-bar" role="tablist" aria-label="能力分类">
              {CATEGORY_TABS.map((tab) => {
                const count = filtered.categoryCounts[tab.id];
                const isActive = category === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`omp-category-pill ${isActive ? 'is-active' : ''}`}
                    onClick={() => setCategory(tab.id)}
                  >
                    <span>{tab.label}</span>
                    <span className="omp-category-count tabular">{count}</span>
                  </button>
                );
              })}
            </div>

            <div ref={listRef} className="omp-model-list" role="listbox" aria-label="可用模型">
              {loading && !catalog ? (
                <div className="omp-empty-state">
                  <RefreshCw size={18} className="omp-spin" />
                  <div>正在向已配置网关拉取实时模型目录…</div>
                </div>
              ) : filtered.models.length === 0 ? (
                <div className="omp-empty-state">
                  <Sparkles size={18} />
                  <div>未找到匹配的模型</div>
                  <div className="omp-empty-sub">
                    尝试清除筛选关键词、切换 Provider，或通过「+ 自定义端点」探测新的 OpenAI / Responses / Anthropic 端点。
                  </div>
                </div>
              ) : (
                filtered.models.map((model) => {
                  const key = modelKey(model);
                  const isSelected = activeModel ? modelKey(activeModel) === key : false;
                  const isCurrent = key === currentMatchKey;
                  const hasVision =
                    model.categories.includes('vision') ||
                    model.inputModalities.some((x) => x.toLowerCase() === 'image');
                  const showDisplaySub =
                    model.displayName &&
                    model.displayName.trim().toLowerCase() !== model.id.trim().toLowerCase();

                  return (
                    <button
                      key={key}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-omp-role="model-row"
                      data-omp-model-key={key}
                      className={`omp-model-row ${isSelected ? 'is-selected' : ''} ${isCurrent ? 'is-current' : ''}`}
                      onClick={() => setSelectedKey(key)}
                      onDoubleClick={() => {
                        onSelect(model);
                        onClose();
                      }}
                    >
                      <span
                        className="omp-row-monogram"
                        style={{
                          color: model.providerAccent || '#dfa12b',
                          borderColor: `${model.providerAccent || '#dfa12b'}44`,
                          backgroundColor: `${model.providerAccent || '#dfa12b'}16`,
                        }}
                      >
                        {model.providerMonogram || model.providerName.slice(0, 2)}
                      </span>

                      <span className="omp-row-main">
                        <span className="omp-row-title-line">
                          <span className="omp-row-id">{model.id}</span>
                          {isCurrent && <span className="omp-micro-tag is-current">current</span>}
                          {model.reasoning && (
                            <span className="omp-micro-tag is-reasoning">reasoning</span>
                          )}
                          {hasVision && <span className="omp-micro-tag is-vision">vision</span>}
                        </span>
                        {showDisplaySub && (
                          <span className="omp-row-sub">{model.displayName}</span>
                        )}
                      </span>

                      <span className="omp-row-right">
                        {model.contextWindow ? (
                          <span className="omp-row-ctx tabular">
                            {formatTokenCount(model.contextWindow)}
                          </span>
                        ) : (
                          <span className="omp-row-ctx is-dim">—</span>
                        )}
                        {isCurrent && (
                          <span className="omp-row-check" title="当前已选用">
                            <Check size={13} />
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </section>

          {/* Column 3: Right Spec Inspector */}
          <aside className="omp-picker-inspector" aria-label="模型规格详情">
            {activeModel ? (
              <>
                <div className="omp-spec-head">
                  <div className="omp-spec-title-row">
                    <span
                      className="omp-spec-monogram"
                      style={{
                        color: activeModel.providerAccent || '#dfa12b',
                        borderColor: `${activeModel.providerAccent || '#dfa12b'}55`,
                        backgroundColor: `${activeModel.providerAccent || '#dfa12b'}1c`,
                      }}
                    >
                      {activeModel.providerMonogram || activeModel.providerName.slice(0, 2)}
                    </span>
                    <div className="omp-spec-titles">
                      <h4 className="omp-spec-name">{activeModel.displayName || activeModel.id}</h4>
                      <div className="omp-spec-fqn omp-mono" title={`${activeModel.providerName} / ${activeModel.id}`}>
                        {activeModel.providerName} / {activeModel.id}
                      </div>
                    </div>
                  </div>

                  <div className="omp-spec-pills">
                    {modelKey(activeModel) === currentMatchKey && (
                      <span className="omp-cap-pill is-current">current</span>
                    )}
                    {activeModel.reasoning && (
                      <span className="omp-cap-pill is-reasoning">reasoning</span>
                    )}
                    {(activeModel.categories.includes('vision') ||
                      activeModel.inputModalities.some((x) => x.toLowerCase() === 'image')) && (
                      <span className="omp-cap-pill is-vision">vision</span>
                    )}
                    {activeModel.toolCall && <span className="omp-cap-pill is-tools">tools</span>}
                    {activeModel.categories.includes('fast') && (
                      <span className="omp-cap-pill is-fast">fast</span>
                    )}
                  </div>
                </div>

                <div className="omp-spec-table">
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Provider</span>
                    <span className="omp-spec-v">
                      <span
                        className={`omp-status-dot ${
                          activeProvider?.status === 'online'
                            ? 'is-online'
                            : activeProvider?.status === 'error'
                              ? 'is-error'
                              : 'is-offline'
                        }`}
                      />
                      <span>{activeModel.providerName}</span>
                    </span>
                  </div>
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Protocol</span>
                    <span
                      className="omp-spec-v"
                      title={PROTOCOL_LABELS[normalizeModelProtocol(activeModel.api)].full}
                    >
                      <span
                        className={`omp-proto-badge is-${normalizeModelProtocol(activeModel.api)}`}
                      >
                        {protocolBadgeText(activeModel.api)}
                      </span>
                    </span>
                  </div>
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Endpoint</span>
                    <span className="omp-spec-v omp-mono is-trunc" title={activeModel.baseUrl}>
                      {activeModel.baseUrl}
                    </span>
                  </div>
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Context</span>
                    <span className="omp-spec-v tabular">
                      {formatTokenCount(activeModel.contextWindow)}
                    </span>
                  </div>
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Max output</span>
                    <span className="omp-spec-v tabular">
                      {formatTokenCount(activeModel.maxOutputTokens)}
                    </span>
                  </div>
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Input</span>
                    <span className="omp-spec-v">
                      {activeModel.inputModalities.length > 0
                        ? activeModel.inputModalities.join(', ')
                        : 'text'}
                    </span>
                  </div>
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Reasoning levels</span>
                    <span className="omp-spec-v omp-mono">
                      {activeModel.reasoningLevels.length > 0
                        ? activeModel.reasoningLevels.join(' · ')
                        : activeModel.reasoning
                          ? 'supported'
                          : '—'}
                    </span>
                  </div>
                  <div className="omp-spec-row">
                    <span className="omp-spec-k">Owned by</span>
                    <span className="omp-spec-v omp-mono">
                      {activeModel.ownedBy || '—'}
                    </span>
                  </div>
                </div>

                <div className="omp-spec-note">
                  选中后将自动填入对应端点的协议类型、Base URL、Model ID
                  {activeModel.apiKey ? ' 与鉴权 API Key' : ''}，无需手动输入。
                </div>
              </>
            ) : (
              <div className="omp-empty-state">
                <Cpu size={18} />
                <div>选择左侧模型以查看规格</div>
              </div>
            )}
          </aside>
        </div>

        {/* Bottom Footer Bar */}
        <footer className="omp-picker-footer">
          <div className="omp-picker-hints">
            <span className="omp-kbd">↑↓</span> 切换
            <span className="omp-kbd">Enter</span> 应用
            <span className="omp-kbd">Esc</span> 关闭
            {lastFetchedAt && (
              <span className="omp-fetched-at tabular">
                · 更新于 {formatTimeShort(lastFetchedAt)}
              </span>
            )}
          </div>
          <div className="omp-picker-footer-actions">
            <button type="button" className="omp-btn-ghost" onClick={onClose}>
              关闭
            </button>
            {allowFallbackAction && onSelectFallback && (
              <button
                type="button"
                className="omp-btn-secondary"
                disabled={!activeModel}
                onClick={() => {
                  if (!activeModel) return;
                  onSelectFallback(activeModel);
                  onClose();
                }}
              >
                设为备用模型
              </button>
            )}
            <button
              type="button"
              className="omp-btn-primary"
              disabled={!activeModel}
              onClick={() => {
                if (!activeModel) return;
                onSelect(activeModel);
                onClose();
              }}
            >
              <Check size={14} />
              <span>应用模型</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
