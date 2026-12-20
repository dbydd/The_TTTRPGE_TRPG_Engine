import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Sparkles,
  Terminal,
  Unlock,
  X,
} from 'lucide-react';

export interface QuickStartPreset {
  id: 'openrouter' | 'openai' | 'ollama' | 'custom' | 'acp';
  label: string;
  subtitle: string;
  defaultBaseUrl: string;
  placeholderModel: string;
  needsApiKey: boolean;
}

export interface AcpProbeInfo {
  agentName?: string;
  agentVersion?: string;
  models?: Array<{ id: string; displayName?: string }>;
  modes?: Array<{ id: string; name?: string }>;
}

export interface QuickStartApplyPayload {
  connectionKind: 'llm_api' | 'acp';
  providerName: string;
  baseUrl: string;
  apiKey: string;
  api: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
  primaryModel: string;
  puppetModel: string;
  purePlLock: boolean;
  acpCommand?: string;
  acpArgs?: string[];
  acpModeId?: string;
}

export interface QuickStartModalProps {
  open: boolean;
  initialConnectionKind?: 'llm_api' | 'acp';
  initialBaseUrl?: string;
  initialApiKey?: string;
  initialPrimaryModel?: string;
  initialPuppetModel?: string;
  initialPurePlLock?: boolean;
  initialAcpCommand?: string;
  initialAcpArgs?: string[];
  initialAcpModeId?: string;
  discoveredModels?: Array<{ id: string; displayName?: string; contextWindow?: number }>;
  acpProbeInfo?: AcpProbeInfo | null;
  probingModels?: boolean;
  probeError?: string | null;
  saving?: boolean;
  onProbeModels: (params: {
    baseUrl: string;
    apiKey: string;
    api: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
  }) => Promise<void> | void;
  onProbeAcp?: (params: { command: string; args: string[] }) => Promise<void> | void;
  onApply: (payload: QuickStartApplyPayload) => Promise<void> | void;
  onOpenFullSettings?: () => void;
  onClose: () => void;
}

type ApiProtocol = QuickStartApplyPayload['api'];

export const QUICK_START_PRESETS: ReadonlyArray<QuickStartPreset> = [
  {
    id: 'openrouter',
    label: 'OpenRouter（含免费模型）',
    subtitle: '一个 Key 畅玩多家模型，含 :free 免费额度',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    placeholderModel: 'google/gemini-2.5-flash',
    needsApiKey: true,
  },
  {
    id: 'ollama',
    label: '本机 Ollama / omlx（零 Key 本地跑团）',
    subtitle: '本地离线隐私运行，无需 API Key',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    placeholderModel: 'qwen2.5:14b',
    needsApiKey: false,
  },
  {
    id: 'openai',
    label: 'OpenAI / 兼容网关',
    subtitle: 'OpenAI、DeepSeek、SiliconFlow 等兼容服务',
    defaultBaseUrl: 'https://api.openai.com/v1',
    placeholderModel: 'gpt-4o-mini',
    needsApiKey: true,
  },
  {
    id: 'custom',
    label: 'Anthropic / 自定义端点',
    subtitle: 'Anthropic Messages 协议或自建代理端点',
    defaultBaseUrl: 'https://api.anthropic.com',
    placeholderModel: 'your-model-id',
    needsApiKey: true,
  },
  {
    id: 'acp',
    label: 'ACP 智能体协议（omp / 本地 ACP CLI · 免 Key）',
    subtitle: '基于 stdio JSON-RPC 直连外部智能体 CLI，免填 API Key',
    defaultBaseUrl: '',
    placeholderModel: 'default',
    needsApiKey: false,
  },
];

const DEFAULT_ACP_COMMAND = 'omp';
const DEFAULT_ACP_ARGS = ['--mode=acp'];

function parseAcpArgs(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

const PROTOCOL_OPTIONS: ReadonlyArray<{ value: ApiProtocol; label: string }> = [
  { value: 'openai-completions', label: 'OpenAI Chat Completions (/v1/chat/completions)' },
  { value: 'openai-responses', label: 'OpenAI Responses (/v1/responses)' },
  { value: 'anthropic-messages', label: 'Anthropic Messages (/v1/messages)' },
];

function inferPresetFromUrl(
  baseUrl: string,
  connectionKind?: 'llm_api' | 'acp'
): QuickStartPreset['id'] {
  if (connectionKind === 'acp') return 'acp';
  const normalized = baseUrl.trim().toLowerCase();
  if (!normalized) return 'openrouter';
  if (normalized.includes('openrouter.ai')) return 'openrouter';
  if (
    normalized.includes('127.0.0.1') ||
    normalized.includes('localhost') ||
    normalized.includes(':11434') ||
    normalized.includes(':8000')
  ) {
    return 'ollama';
  }
  if (normalized.includes('anthropic.com')) return 'custom';
  if (normalized.includes('openai.com')) return 'openai';
  return 'openai';
}

function inferProtocolFromPreset(presetId: QuickStartPreset['id']): ApiProtocol {
  return presetId === 'custom' ? 'anthropic-messages' : 'openai-completions';
}

function formatContextBadge(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return `${tokens}`;
}

export const QuickStartModal: React.FC<QuickStartModalProps> = ({
  open,
  initialConnectionKind = 'llm_api',
  initialBaseUrl = '',
  initialApiKey = '',
  initialPrimaryModel = '',
  initialPuppetModel = '',
  initialPurePlLock = true,
  initialAcpCommand = DEFAULT_ACP_COMMAND,
  initialAcpArgs = DEFAULT_ACP_ARGS,
  initialAcpModeId = '',
  discoveredModels = [],
  acpProbeInfo = null,
  probingModels = false,
  probeError = null,
  saving = false,
  onProbeModels,
  onProbeAcp,
  onApply,
  onOpenFullSettings,
  onClose,
}) => {
  const titleId = useId();
  const baseUrlId = useId();
  const protocolId = useId();
  const apiKeyId = useId();
  const acpCommandId = useId();
  const acpArgsId = useId();
  const acpModeIdField = useId();
  const primaryModelId = useId();
  const puppetModelId = useId();
  const searchInputId = useId();

  const wasOpenRef = useRef(false);

  const [presetId, setPresetId] = useState<QuickStartPreset['id']>(() =>
    inferPresetFromUrl(initialBaseUrl, initialConnectionKind)
  );
  const [providerName, setProviderName] = useState<string>('OpenRouter');
  const [baseUrl, setBaseUrl] = useState<string>(
    initialBaseUrl || QUICK_START_PRESETS[0].defaultBaseUrl
  );
  const [api, setApi] = useState<ApiProtocol>(() =>
    inferProtocolFromPreset(inferPresetFromUrl(initialBaseUrl, initialConnectionKind))
  );
  const [apiKey, setApiKey] = useState<string>(initialApiKey);
  const [showKey, setShowKey] = useState(false);
  const [acpCommand, setAcpCommand] = useState<string>(initialAcpCommand || DEFAULT_ACP_COMMAND);
  const [acpArgsText, setAcpArgsText] = useState<string>(
    (initialAcpArgs.length > 0 ? initialAcpArgs : DEFAULT_ACP_ARGS).join(' ')
  );
  const [acpModeId, setAcpModeId] = useState<string>(initialAcpModeId);
  const [primaryModel, setPrimaryModel] = useState<string>(initialPrimaryModel);
  const [puppetModel, setPuppetModel] = useState<string>(initialPuppetModel);
  const [purePlLock, setPurePlLock] = useState<boolean>(initialPurePlLock);
  const [modelQuery, setModelQuery] = useState<string>('');
  const [pickTarget, setPickTarget] = useState<'primary' | 'puppet'>('primary');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const detectedPreset = inferPresetFromUrl(initialBaseUrl, initialConnectionKind);
      const preset =
        QUICK_START_PRESETS.find((p) => p.id === detectedPreset) ?? QUICK_START_PRESETS[0];
      setPresetId(preset.id);
      setProviderName(preset.label.split('（')[0].trim());
      setBaseUrl(
        preset.id === 'acp' ? '' : initialBaseUrl.trim() || preset.defaultBaseUrl
      );
      setApi(inferProtocolFromPreset(preset.id));
      setApiKey(initialApiKey);
      setShowKey(false);
      setAcpCommand(initialAcpCommand.trim() || DEFAULT_ACP_COMMAND);
      setAcpArgsText(
        (initialAcpArgs.length > 0 ? initialAcpArgs : DEFAULT_ACP_ARGS).join(' ')
      );
      setAcpModeId(initialAcpModeId);
      setPrimaryModel(initialPrimaryModel);
      setPuppetModel(initialPuppetModel);
      setPurePlLock(initialPurePlLock);
      setModelQuery('');
      setPickTarget('primary');
      setFormError(null);
    }
    wasOpenRef.current = open;
  }, [
    open,
    initialConnectionKind,
    initialBaseUrl,
    initialApiKey,
    initialAcpCommand,
    initialAcpArgs,
    initialAcpModeId,
    initialPrimaryModel,
    initialPuppetModel,
    initialPurePlLock,
  ]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, onClose]);

  const isAcp = presetId === 'acp';

  const activePreset = useMemo(
    () => QUICK_START_PRESETS.find((p) => p.id === presetId) ?? QUICK_START_PRESETS[0],
    [presetId]
  );

  const availableModels = useMemo(() => {
    if (isAcp) {
      return (acpProbeInfo?.models ?? []).map((m) => ({
        id: m.id,
        displayName: m.displayName,
        contextWindow: undefined as number | undefined,
      }));
    }
    return discoveredModels;
  }, [isAcp, acpProbeInfo, discoveredModels]);

  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    if (!q) return availableModels.slice(0, 60);
    return availableModels
      .filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          (m.displayName && m.displayName.toLowerCase().includes(q))
      )
      .slice(0, 60);
  }, [availableModels, modelQuery]);

  if (!open) return null;

  const handleSelectPreset = (preset: QuickStartPreset) => {
    setPresetId(preset.id);
    setProviderName(preset.label.split('（')[0].trim());
    if (preset.id === 'acp') {
      if (!acpCommand.trim()) setAcpCommand(DEFAULT_ACP_COMMAND);
      if (!acpArgsText.trim()) setAcpArgsText(DEFAULT_ACP_ARGS.join(' '));
    } else {
      setBaseUrl(preset.defaultBaseUrl);
      setApi(inferProtocolFromPreset(preset.id));
    }
    setModelQuery('');
    setFormError(null);
  };

  const handleProbe = () => {
    if (isAcp) {
      const cleanCmd = acpCommand.trim();
      if (!cleanCmd) {
        setFormError('请先填写 ACP 启动命令（例如 omp）。');
        return;
      }
      if (!onProbeAcp) {
        setFormError('当前视图尚未接入 ACP 探测回调，可直接应用或打开高级设置。');
        return;
      }
      setFormError(null);
      void onProbeAcp({
        command: cleanCmd,
        args: parseAcpArgs(acpArgsText),
      });
      return;
    }

    const cleanUrl = baseUrl.trim();
    if (!cleanUrl) {
      setFormError('请先填写模型服务 Base URL 再进行探测。');
      return;
    }
    setFormError(null);
    void onProbeModels({
      baseUrl: cleanUrl,
      apiKey: apiKey.trim(),
      api,
    });
  };

  const handlePickModelChip = (modelId: string) => {
    setFormError(null);
    if (pickTarget === 'primary') {
      setPrimaryModel(modelId);
      if (!puppetModel.trim()) {
        setPuppetModel(modelId);
      }
    } else {
      setPuppetModel(modelId);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPrimary = primaryModel.trim();
    const cleanPuppet = puppetModel.trim() || cleanPrimary;

    if (isAcp) {
      const cleanCmd = acpCommand.trim();
      if (!cleanCmd) {
        setFormError('请填写 ACP 启动命令（例如 omp 或本地 ACP CLI 路径）。');
        return;
      }
      setFormError(null);
      void onApply({
        connectionKind: 'acp',
        providerName: providerName.trim() || activePreset.label.split('（')[0].trim(),
        baseUrl: '',
        apiKey: '',
        api,
        primaryModel: cleanPrimary,
        puppetModel: cleanPuppet,
        purePlLock,
        acpCommand: cleanCmd,
        acpArgs: parseAcpArgs(acpArgsText),
        acpModeId: acpModeId.trim() || undefined,
      });
      return;
    }

    const cleanUrl = baseUrl.trim();
    if (!cleanUrl) {
      setFormError('请填写 Base URL（例如 https://openrouter.ai/api/v1 或本机 Ollama 地址）。');
      return;
    }
    if (!cleanPrimary) {
      setFormError('请填写或选择至少一个「主控 Agent / KP 模型」。');
      return;
    }

    setFormError(null);
    void onApply({
      connectionKind: 'llm_api',
      providerName: providerName.trim() || activePreset.label.split('（')[0].trim(),
      baseUrl: cleanUrl,
      apiKey: apiKey.trim(),
      api,
      primaryModel: cleanPrimary,
      puppetModel: cleanPuppet,
      purePlLock,
    });
  };

  const step1Done = isAcp
    ? Boolean(acpCommand.trim())
    : Boolean(baseUrl.trim()) && (!activePreset.needsApiKey || Boolean(apiKey.trim()));
  const step2Done = isAcp ? Boolean(acpProbeInfo || primaryModel.trim()) : Boolean(primaryModel.trim());

  return (
    <div
      className="modal-backdrop lg-quickstart-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <form
        className="modal-sheet lg-quickstart-sheet"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-header lg-quickstart-head">
          <div className="lg-quickstart-title-group">
            <span className="lg-quickstart-emblem" aria-hidden="true">
              <Sparkles size={16} />
            </span>
            <div>
              <h2 id={titleId} className="lg-quickstart-title">
                30 秒首次开团配置向导
              </h2>
              <p className="lg-quickstart-subtitle">
                接通一个模型来源并选定双区模型，即可立刻开团；所有选项稍后均可调整。
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn-quiet lg-icon-only"
            onClick={onClose}
            disabled={saving}
            aria-label="关闭开团向导"
          >
            <X size={16} />
          </button>
        </header>

        <div className="lg-quickstart-steps" aria-label="配置步骤概览">
          <span className={`lg-quickstart-step-pill ${step1Done ? 'is-done' : 'is-current'}`}>
            <span className="lg-quickstart-step-num">{step1Done ? <Check size={11} /> : '1'}</span>
            选择模型来源
          </span>
          <span className={`lg-quickstart-step-pill ${step2Done ? 'is-done' : step1Done ? 'is-current' : ''}`}>
            <span className="lg-quickstart-step-num">{step2Done ? <Check size={11} /> : '2'}</span>
            探测与选定双区模型
          </span>
          <span className={`lg-quickstart-step-pill ${purePlLock ? 'is-done' : ''}`}>
            <span className="lg-quickstart-step-num">3</span>
            游玩视角保护
          </span>
        </div>

        <div className="lg-quickstart-body">
          {/* Step 1: Provider Presets + Credentials */}
          <section className="lg-quickstart-section" aria-label="Step 1 选择模型来源">
            <div className="lg-quickstart-section-head">
              <h3>
                <Server size={14} />
                <span>Step 1 · 选择模型来源</span>
              </h3>
              <span className="lg-quickstart-hint">点击预设卡片自动填充端点与协议</span>
            </div>

            <div className="lg-quickstart-presets" role="group" aria-label="模型来源预设">
              {QUICK_START_PRESETS.map((preset) => {
                const selected = preset.id === presetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`lg-quickstart-preset ${selected ? 'is-active' : ''}`}
                    aria-pressed={selected}
                    onClick={() => handleSelectPreset(preset)}
                  >
                    <span className="lg-quickstart-preset-top">
                      <strong>{preset.label}</strong>
                      <span className="lg-quickstart-preset-tag">
                        {preset.needsApiKey ? '需 Key' : '免 Key'}
                      </span>
                    </span>
                    <span className="lg-quickstart-preset-sub">{preset.subtitle}</span>
                  </button>
                );
              })}
            </div>

            {isAcp ? (
              <>
                <div className="lg-quickstart-grid">
                  <label className="lg-quickstart-field" htmlFor={acpCommandId}>
                    <span>ACP 启动命令 (command)</span>
                    <input
                      id={acpCommandId}
                      type="text"
                      className="lg-quickstart-input"
                      value={acpCommand}
                      onChange={(e) => setAcpCommand(e.target.value)}
                      placeholder="omp"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>

                  <label className="lg-quickstart-field" htmlFor={acpArgsId}>
                    <span>
                      启动参数 (args)
                      <em className="lg-quickstart-optional">（空格或逗号分隔）</em>
                    </span>
                    <input
                      id={acpArgsId}
                      type="text"
                      className="lg-quickstart-input"
                      value={acpArgsText}
                      onChange={(e) => setAcpArgsText(e.target.value)}
                      placeholder="--mode=acp"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                </div>
                <div className="lg-quickstart-acp-note">
                  <Terminal size={13} aria-hidden="true" />
                  <span>
                    通过 stdio JSON-RPC 连接本机 ACP 智能体进程（例如 <code>omp --mode=acp</code>
                    ），无需填写 API Key。
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="lg-quickstart-grid">
                  <label className="lg-quickstart-field" htmlFor={baseUrlId}>
                    <span>Base URL</span>
                    <input
                      id={baseUrlId}
                      type="url"
                      className="lg-quickstart-input"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder={activePreset.defaultBaseUrl}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>

                  <label className="lg-quickstart-field" htmlFor={protocolId}>
                    <span>接口协议</span>
                    <select
                      id={protocolId}
                      className="lg-quickstart-input"
                      value={api}
                      onChange={(e) => setApi(e.target.value as ApiProtocol)}
                    >
                      {PROTOCOL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="lg-quickstart-field" htmlFor={apiKeyId}>
                  <span>
                    API Key
                    {!activePreset.needsApiKey && (
                      <em className="lg-quickstart-optional">（本地 Ollama / omlx 通常留空即可）</em>
                    )}
                  </span>
                  <div className="lg-quickstart-key-wrap">
                    <input
                      id={apiKeyId}
                      type={showKey ? 'text' : 'password'}
                      className="lg-quickstart-input"
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={
                        activePreset.needsApiKey
                          ? '输入 sk-... 或平台 API Key'
                          : '本地端点可留空'
                      }
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="lg-quickstart-key-toggle"
                      onClick={() => setShowKey((v) => !v)}
                      aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                    >
                      {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </label>
              </>
            )}
          </section>

          {/* Step 2: Probe & Dual-Zone Models */}
          <section className="lg-quickstart-section" aria-label="Step 2 探测与选定双区模型">
            <div className="lg-quickstart-section-head">
              <h3>
                <Cpu size={14} />
                <span>{isAcp ? 'Step 2 · 探测 ACP 智能体与可选模型/模式' : 'Step 2 · 探测与选定双区模型'}</span>
              </h3>
              <button
                type="button"
                className="btn-quiet lg-quickstart-probe-btn"
                onClick={handleProbe}
                disabled={
                  probingModels ||
                  saving ||
                  (isAcp ? !acpCommand.trim() || !onProbeAcp : !baseUrl.trim())
                }
              >
                {probingModels ? (
                  <Loader2 size={13} className="lg-spin" />
                ) : isAcp ? (
                  <Terminal size={13} />
                ) : (
                  <RefreshCw size={13} />
                )}
                <span>
                  {probingModels
                    ? isAcp
                      ? '正在探测 ACP 智能体…'
                      : '正在探测模型…'
                    : isAcp
                      ? '探测 ACP 智能体'
                      : '一键探测可用模型'}
                </span>
              </button>
            </div>

            {probeError && (
              <div className="lg-quickstart-alert is-danger" role="alert">
                探测失败：{probeError}
              </div>
            )}

            {isAcp && acpProbeInfo && (
              <div className="lg-quickstart-acp-card">
                <div className="lg-quickstart-acp-meta">
                  <strong>
                    已探测：{acpProbeInfo.agentName || acpCommand.trim() || 'ACP Agent'}
                  </strong>
                  {acpProbeInfo.agentVersion && (
                    <span className="lg-quickstart-preset-tag tabular">
                      v{acpProbeInfo.agentVersion}
                    </span>
                  )}
                </div>
                {acpProbeInfo.modes && acpProbeInfo.modes.length > 0 && (
                  <label className="lg-quickstart-field" htmlFor={acpModeIdField}>
                    <span>ACP 会话模式 (mode)</span>
                    <select
                      id={acpModeIdField}
                      className="lg-quickstart-input"
                      value={acpModeId}
                      onChange={(e) => setAcpModeId(e.target.value)}
                    >
                      <option value="">默认模式</option>
                      {acpProbeInfo.modes.map((mode) => (
                        <option key={mode.id} value={mode.id}>
                          {mode.name ? `${mode.name} (${mode.id})` : mode.id}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}

            {availableModels.length > 0 && (
              <div className="lg-quickstart-discovery">
                <div className="lg-quickstart-probe-row">
                  <div className="lg-quickstart-search">
                    <Search size={13} aria-hidden="true" />
                    <input
                      id={searchInputId}
                      type="text"
                      value={modelQuery}
                      onChange={(e) => setModelQuery(e.target.value)}
                      placeholder={`筛选已发现的 ${availableModels.length} 个模型…`}
                      aria-label="筛选探测到的可用模型"
                    />
                  </div>
                  <div className="lg-quickstart-target-toggle" role="group" aria-label="点击模型填入目标">
                    <button
                      type="button"
                      className={pickTarget === 'primary' ? 'is-active' : ''}
                      onClick={() => setPickTarget('primary')}
                    >
                      填入主控
                    </button>
                    <button
                      type="button"
                      className={pickTarget === 'puppet' ? 'is-active' : ''}
                      onClick={() => setPickTarget('puppet')}
                    >
                      填入人偶
                    </button>
                  </div>
                </div>

                <div className="lg-quickstart-models" role="listbox" aria-label="探测到的模型列表">
                  {filteredModels.length === 0 ? (
                    <span className="lg-quickstart-hint">没有匹配「{modelQuery}」的模型。</span>
                  ) : (
                    filteredModels.map((model) => {
                      const isPrimary = primaryModel.trim() === model.id;
                      const isPuppet = puppetModel.trim() === model.id;
                      const ctx = formatContextBadge(model.contextWindow);
                      return (
                        <button
                          key={model.id}
                          type="button"
                          role="option"
                          aria-selected={isPrimary || isPuppet}
                          className={`lg-quickstart-model-chip ${isPrimary ? 'is-primary' : ''} ${isPuppet ? 'is-puppet' : ''}`}
                          onClick={() => handlePickModelChip(model.id)}
                          title={model.displayName ? `${model.displayName} (${model.id})` : model.id}
                        >
                          <span className="lg-quickstart-model-name">
                            {model.displayName || model.id}
                          </span>
                          {ctx && <span className="lg-quickstart-model-ctx tabular">{ctx}</span>}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            <div className="lg-quickstart-grid">
              <label className="lg-quickstart-field" htmlFor={primaryModelId}>
                <span>
                  主控 Agent / KP 模型
                  {isAcp && <em className="lg-quickstart-optional">（可选，留空用智能体默认）</em>}
                </span>
                <input
                  id={primaryModelId}
                  type="text"
                  className="lg-quickstart-input"
                  value={primaryModel}
                  onChange={(e) => setPrimaryModel(e.target.value)}
                  placeholder={
                    isAcp
                      ? '留空则使用 ACP 智能体默认模型'
                      : `例如 ${activePreset.placeholderModel}`
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>

              <label className="lg-quickstart-field" htmlFor={puppetModelId}>
                <span>
                  戏内人偶演出模型
                  {isAcp && <em className="lg-quickstart-optional">（可选）</em>}
                </span>
                <input
                  id={puppetModelId}
                  type="text"
                  className="lg-quickstart-input"
                  value={puppetModel}
                  onChange={(e) => setPuppetModel(e.target.value)}
                  placeholder={
                    isAcp
                      ? '留空同主控或使用 ACP 默认模型'
                      : '默认同主模型，可独立选高文笔或本地模型'
                  }
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </div>
          </section>

          {/* Step 3: Spoiler Lock */}
          <section className="lg-quickstart-section" aria-label="Step 3 游玩视角保护">
            <div className="lg-quickstart-section-head">
              <h3>
                {purePlLock ? <Lock size={14} /> : <Unlock size={14} />}
                <span>Step 3 · 游玩视角保护</span>
              </h3>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={purePlLock}
              className={`lg-quickstart-switch-card ${purePlLock ? 'is-on' : ''}`}
              onClick={() => setPurePlLock((v) => !v)}
            >
              <span className="lg-quickstart-switch-copy">
                <strong>
                  🔒 开启纯玩家防剧透锁定
                </strong>
                <span>
                  隐藏顶栏『人类 KP』上帝视角切换按钮，防止误触看穿模组底牌；随时可在项目设置中解锁。
                </span>
              </span>
              <span className="lg-quickstart-switch-track" aria-hidden="true">
                <span className="lg-quickstart-switch-thumb" />
              </span>
            </button>
          </section>

          {formError && (
            <div className="lg-quickstart-alert is-warn" role="alert">
              {formError}
            </div>
          )}
        </div>

        <footer className="lg-quickstart-footer">
          <div className="lg-quickstart-footer-left">
            <button
              type="button"
              className="btn-text lg-quickstart-later-btn"
              onClick={onClose}
              disabled={saving}
            >
              稍后配置（先用离线演示模式浏览）
            </button>
            {onOpenFullSettings && (
              <button
                type="button"
                className="btn-text lg-quickstart-advanced-btn"
                onClick={() => {
                  onOpenFullSettings();
                }}
                disabled={saving}
              >
                <Settings2 size={13} />
                打开完整高级设置
              </button>
            )}
          </div>

          <button
            type="submit"
            className="btn-primary lg-quickstart-submit-btn"
            disabled={saving}
          >
            {saving ? <Loader2 size={14} className="lg-spin" /> : <Sparkles size={14} />}
            <span>{saving ? '正在应用配置…' : '应用并开始跑团'}</span>
          </button>
        </footer>
      </form>
    </div>
  );
};

QuickStartModal.displayName = 'QuickStartModal';
