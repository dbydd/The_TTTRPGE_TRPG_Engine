import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain,
  Code2,
  Cpu,
  Database,
  Eye,
  FolderOpen,
  Globe,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  TerminalSquare,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react';
import type { PiStatusPayload } from '../models/campaignRepository';
import { trpgApi } from '../api/client';
import {
  PROTOCOL_LABELS,
  canonicalEndpointKey,
  deriveGenericProviderName,
  deriveProjectProviders,
  normalizeModelProtocol,
  normalizeProviderBaseUrl,
  useManagementViewModel,
  useModelPickerSelector,
  useModelPickerViewModel,
} from '../viewmodels';
import { ModelPickerModal } from './ModelPickerModal';
import type {
  AcpPresetItem,
  AcpProbeResponse,
  CheckpointInfo,
  DiceRulesetId,
  DiscoveredModel,
  DiscoveredProvider,
  LlmWikiOverview,
  McpServerConfigItem,
  ModelApiProtocol,
  ModelProviderConfig,
  ModelRoutingConfig,
  StorageSummary,
  UserRole,
} from '../types/trpg';

export interface SettingsModalProps {
  userRole: UserRole;
  onChangeRole: (role: UserRole) => void;
  purePlLock?: boolean;
  onTogglePurePlLock?: (locked: boolean) => void;
  onOpenQuickStart?: () => void;
  campaignTitle: string;
  activeProjectId: string;
  onOpenRoster: () => void;
  modelConfig: ModelRoutingConfig;
  storage: StorageSummary | null;
  onUpdateModelConfig: (
    patch: Partial<ModelRoutingConfig> & {
      applyToAllAgents?: boolean;
      applyToAllPuppets?: boolean;
    }
  ) => Promise<void>;
  maxAutonomousTurns: number;
  diceRuleset: DiceRulesetId;
  onUpdateProjectSettings: (patch: {
    maxAutonomousTurns?: number;
    diceRuleset?: DiceRulesetId;
  }) => Promise<void>;
  checkpoints: CheckpointInfo[];
  onSaveCheckpoint: (label?: string) => Promise<void>;
  onRestoreCheckpoint: (id: string) => Promise<void>;
  onOpenAssets: () => void;
  onOpenExport: () => void;
  onResetDemo: () => Promise<void>;
  onClose: () => void;
}

type SettingsTabId =
  | 'general'
  | 'models'
  | 'system_one'
  | 'hindsight'
  | 'codemode_mcp'
  | 'plugins'
  | 'storage';

interface NavItem {
  id: SettingsTabId;
  label: string;
  group: 'app' | 'engine' | 'system';
  icon: React.ReactNode;
  keywords: string;
}

const NAV_ITEMS: NavItem[] = [
  {
    id: 'general',
    label: '常规',
    group: 'app',
    icon: <SlidersHorizontal size={15} />,
    keywords: '常规 项目 切换 扮演 身份 自由开麦 轮数 成员 素材 导出',
  },
  {
    id: 'models',
    label: '模型路由与 ACP',
    group: 'app',
    icon: <Cpu size={15} />,
    keywords: '模型 供应商 协议 openai anthropic responses acp omp cli 智能体 默认 玩家 人偶 agent puppet 备用 降级 fallback',
  },
  {
    id: 'system_one',
    label: 'System One 决策',
    group: 'engine',
    icon: <Sparkles size={15} />,
    keywords: 'system one systemone 决策 唤醒 路由 分类 阈值 接龙 decisions',
  },
  {
    id: 'hindsight',
    label: 'Hindsight RAG',
    group: 'engine',
    icon: <Brain size={15} />,
    keywords: 'hindsight rag 长期记忆 召回 retain recall 分库 8888 隔离 预算',
  },
  {
    id: 'codemode_mcp',
    label: '沙箱、Bash 与 MCP',
    group: 'engine',
    icon: <TerminalSquare size={15} />,
    keywords: 'codemode 沙盒 沙箱 bash 终端 脚本 quickjs mcp 服务器 stdio http exposure 素材库',
  },
  {
    id: 'plugins',
    label: 'Pi 插件与 Skills',
    group: 'engine',
    icon: <Puzzle size={15} />,
    keywords: 'pi 插件 extension skill 技能 诊断 工具 扩展 状态',
  },
  {
    id: 'storage',
    label: '存档、知识库与共享目录',
    group: 'system',
    icon: <Database size={15} />,
    keywords: '存储 sqlite 检查点 快照 存档 回档 重置 目录 llmwiki 知识库 共享人物卡 记忆 素材库',
  },
];

/* Reusable Tern-Style Primitives */
const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    className={`s-switch ${checked ? 'is-on' : ''}`}
    onClick={() => onChange(!checked)}
  >
    <span className="s-switch-thumb" />
  </button>
);

function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="s-seg" role="radiogroup">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          className={`s-seg-btn ${value === opt.value ? 'is-active' : ''}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

const SettingRow: React.FC<{
  label: string;
  desc?: string;
  stack?: boolean;
  children: React.ReactNode;
}> = ({ label, desc, stack, children }) => (
  <div className={`s-row ${stack ? 'is-stack' : ''}`}>
    <div className="s-row-info">
      <div className="s-row-label">{label}</div>
      {desc && <div className="s-row-desc">{desc}</div>}
    </div>
    <div className={stack ? undefined : 's-row-ctrl'}>{children}</div>
  </div>
);

function protocolPillLabel(api?: ModelApiProtocol): string {
  const resolved = normalizeModelProtocol(api);
  if (resolved === 'openai-responses') return 'Responses';
  if (resolved === 'anthropic-messages') return 'Anthropic';
  return 'OpenAI Chat';
}

function protocolPlaceholderUrl(api: ModelApiProtocol): string {
  if (api === 'anthropic-messages') return 'https://api.anthropic.com';
  return 'https://api.openai.com/v1';
}

function matchConfiguredProvider(
  baseUrl: string | undefined,
  api: ModelApiProtocol | undefined,
  providers: ModelProviderConfig[]
): ModelProviderConfig | undefined {
  const key = canonicalEndpointKey(baseUrl);
  if (!key) return undefined;
  if (api) {
    const resolved = normalizeModelProtocol(api);
    const exact = providers.find(
      (p) => canonicalEndpointKey(p.baseUrl) === key && normalizeModelProtocol(p.api) === resolved
    );
    if (exact) return exact;
  }
  return providers.find((p) => canonicalEndpointKey(p.baseUrl) === key);
}

function matchCatalogProvider(
  prov: ModelProviderConfig,
  catalogProviders: DiscoveredProvider[]
): DiscoveredProvider | undefined {
  const byId = catalogProviders.find((cp) => cp.id === prov.id);
  if (byId) return byId;
  const key = canonicalEndpointKey(prov.baseUrl);
  const resolved = normalizeModelProtocol(prov.api);
  return (
    catalogProviders.find(
      (cp) => canonicalEndpointKey(cp.baseUrl) === key && normalizeModelProtocol(cp.api) === resolved
    ) || catalogProviders.find((cp) => canonicalEndpointKey(cp.baseUrl) === key)
  );
}

const AssignedModelSummary: React.FC<{
  api?: ModelApiProtocol;
  baseUrl?: string;
  model?: string;
  providers: ModelProviderConfig[];
  emptyText: string;
}> = ({ api, baseUrl, model, providers, emptyText }) => {
  const cleanModel = model?.trim() || '';
  const cleanUrl = baseUrl?.trim() || '';
  if (!cleanModel && !cleanUrl) {
    return <div className="s-assigned-empty">{emptyText}</div>;
  }
  const matched = matchConfiguredProvider(cleanUrl, api, providers);
  const resolvedApi = normalizeModelProtocol(api || matched?.api);
  const endpointLabel = matched?.name || (cleanUrl ? deriveGenericProviderName(cleanUrl) : '未绑定供应商');

  return (
    <div className="s-assigned-summary">
      <span
        className={`s-proto-pill is-${resolvedApi}`}
        title={PROTOCOL_LABELS[resolvedApi].full}
      >
        {protocolPillLabel(resolvedApi)}
      </span>
      <span className="s-assigned-sep">·</span>
      <span className="s-assigned-provider" title={cleanUrl || endpointLabel}>
        {endpointLabel}
      </span>
      <span className="s-assigned-sep">·</span>
      <span className="s-assigned-model omp-mono" title={cleanModel || '未指定模型 ID'}>
        {cleanModel || '未指定模型 ID'}
      </span>
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  userRole,
  onChangeRole,
  purePlLock = false,
  onTogglePurePlLock,
  onOpenQuickStart,
  campaignTitle,
  activeProjectId,
  onOpenRoster,
  modelConfig,
  storage,
  onUpdateModelConfig,
  maxAutonomousTurns,
  diceRuleset,
  onUpdateProjectSettings,
  checkpoints,
  onSaveCheckpoint,
  onRestoreCheckpoint,
  onOpenAssets,
  onOpenExport,
  onResetDemo,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [searchQuery, setSearchQuery] = useState('');
  const [showRawJson, setShowRawJson] = useState(false);

  const [cfg, setCfg] = useState<ModelRoutingConfig>(modelConfig);
  const [turnsLimit, setTurnsLimit] = useState<number>(maxAutonomousTurns || 3);
  const [rulesetDraft, setRulesetDraft] = useState<DiceRulesetId>(diceRuleset || 'graded_8tier');
  const [ckptLabel, setCkptLabel] = useState('');

  const [globalMcpJson, setGlobalMcpJson] = useState(
    modelConfig.mcpServers && Object.keys(modelConfig.mcpServers).length > 0
      ? JSON.stringify(modelConfig.mcpServers, null, 2)
      : ''
  );
  const [globalExtText, setGlobalExtText] = useState((modelConfig.piExtensions || []).join('\n'));
  const [globalSkillText, setGlobalSkillText] = useState((modelConfig.piSkills || []).join('\n'));

  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const [piStatus, setPiStatus] = useState<PiStatusPayload | null>(null);
  const [piLoading, setPiLoading] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<
    null | 'agent' | 'puppet' | 'fallback' | 'system_one'
  >(null);

  // Provider Registry inline add/edit state
  const [providerEditorOpen, setProviderEditorOpen] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [provName, setProvName] = useState('');
  const [provApi, setProvApi] = useState<ModelApiProtocol>('openai-completions');
  const [provBaseUrl, setProvBaseUrl] = useState('');
  const [provApiKey, setProvApiKey] = useState('');
  const [provSaving, setProvSaving] = useState(false);
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);

  // Sync checkboxes for role default assignments
  const [syncAllAgents, setSyncAllAgents] = useState(false);
  const [syncAllPuppets, setSyncAllPuppets] = useState(false);

  // ACP presets & probe state
  const [acpPresets, setAcpPresets] = useState<AcpPresetItem[]>([]);
  const [acpPresetsLoading, setAcpPresetsLoading] = useState(false);
  const [acpArgsText, setAcpArgsText] = useState((modelConfig.acpArgs || ['--mode=acp']).join(' '));
  const [puppetAcpArgsText, setPuppetAcpArgsText] = useState(
    (modelConfig.puppetAcpArgs || []).join(' ')
  );
  const [acpProbing, setAcpProbing] = useState(false);
  const [acpProbeResult, setAcpProbeResult] = useState<AcpProbeResponse | null>(null);

  // Local LLMWiki quick browser/editor state
  const [wikiOverview, setWikiOverview] = useState<LlmWikiOverview | null>(null);
  const [wikiLoading, setWikiLoading] = useState(false);
  const [wikiSelectedPath, setWikiSelectedPath] = useState('');
  const [wikiDraft, setWikiDraft] = useState('');
  const [wikiNewPath, setWikiNewPath] = useState('');
  const [sharedVaultCount, setSharedVaultCount] = useState<number | null>(null);

  const managementVM = useManagementViewModel();
  const pickerVM = useModelPickerViewModel();
  const { catalog, catalogLoading } = useModelPickerSelector((s) => ({
    catalog: s.catalog,
    catalogLoading: s.loading || s.probing,
  }));

  const prevProjectIdRef = useRef(activeProjectId);
  const prevModelConfigRef = useRef(modelConfig);

  // Sync draft when external modelConfig updates (preserve unsaved role drafts when only providers change)
  useEffect(() => {
    const prevCfg = prevModelConfigRef.current;
    prevModelConfigRef.current = modelConfig;

    if (prevProjectIdRef.current !== activeProjectId) {
      prevProjectIdRef.current = activeProjectId;
      setCfg(modelConfig);
      setSyncAllAgents(false);
      setSyncAllPuppets(false);
      setProviderEditorOpen(false);
      setEditingProviderId(null);
    } else {
      const { providers: _prevProviders, ...prevRest } = prevCfg;
      const { providers: _nextProviders, ...nextRest } = modelConfig;
      const onlyProvidersChanged = JSON.stringify(prevRest) === JSON.stringify(nextRest);
      if (onlyProvidersChanged) {
        setCfg((prev) => ({ ...prev, providers: modelConfig.providers }));
      } else {
        setCfg(modelConfig);
      }
    }
    setGlobalMcpJson(
      modelConfig.mcpServers && Object.keys(modelConfig.mcpServers).length > 0
        ? JSON.stringify(modelConfig.mcpServers, null, 2)
        : ''
    );
    setGlobalExtText((modelConfig.piExtensions || []).join('\n'));
    setGlobalSkillText((modelConfig.piSkills || []).join('\n'));
    setAcpArgsText((modelConfig.acpArgs || ['--mode=acp']).join(' '));
    setPuppetAcpArgsText((modelConfig.puppetAcpArgs || []).join(' '));
  }, [modelConfig, activeProjectId]);

  useEffect(() => {
    setTurnsLimit(maxAutonomousTurns || 3);
  }, [maxAutonomousTurns]);

  // ESC to close (yield to nested ModelPickerModal)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pickerTarget) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pickerTarget]);

  const refreshPiStatus = async () => {
    setPiLoading(true);
    try {
      const data = await managementVM.getPiStatus();
      setPiStatus(data);
    } catch {
      // ignore
    } finally {
      setPiLoading(false);
    }
  };

  const refreshLlmWiki = async () => {
    setWikiLoading(true);
    try {
      const ov = await trpgApi.getLlmWiki();
      setWikiOverview(ov);
      if (ov.pages.length > 0 && (!wikiSelectedPath || !ov.pages.some((p) => p.path === wikiSelectedPath))) {
        const first = ov.pages[0].path;
        setWikiSelectedPath(first);
        const page = await trpgApi.readLlmWikiPage(first);
        setWikiDraft(page.content);
      }
    } catch {
      // ignore
    } finally {
      setWikiLoading(false);
    }
  };

  const refreshSharedVaultCount = async () => {
    try {
      const res = await managementVM.listSharedAgents(cfg.sharedAgentsDir || undefined);
      setSharedVaultCount(res.agents.length);
    } catch {
      setSharedVaultCount(null);
    }
  };

  const refreshAcpPresets = async () => {
    setAcpPresetsLoading(true);
    try {
      const list = await managementVM.getAcpPresets();
      setAcpPresets(list);
    } catch {
      // ignore if offline
    } finally {
      setAcpPresetsLoading(false);
    }
  };

  const handleProbeAcp = async (overrideCmd?: string, overrideArgs?: string[]) => {
    const cmd = (overrideCmd ?? cfg.acpCommand ?? 'omp').trim();
    if (!cmd) {
      setToast({ text: '请先填写 ACP 启动命令（例如 omp）', isError: true });
      return;
    }
    const args =
      overrideArgs ??
      acpArgsText
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    setAcpProbing(true);
    setToast(null);
    try {
      const res = await managementVM.probeAcp({ command: cmd, args });
      setAcpProbeResult(res);
      if (res.ok) {
        setCfg((prev) => ({
          ...prev,
          acpCommand: cmd,
          acpArgs: args,
          acpModel: prev.acpModel || res.currentModel || prev.acpModel,
          acpModeId: prev.acpModeId || res.currentMode || prev.acpModeId,
        }));
        const label = res.agentInfo?.title || res.agentInfo?.name || cmd;
        setToast({
          text: `ACP 探测成功：${label}${res.agentInfo?.version ? ` v${res.agentInfo.version}` : ''} · 发现 ${res.models.length} 个模型 / ${res.modes.length} 个模式 (${res.latencyMs}ms)`,
        });
      } else {
        setToast({
          text: `ACP 探测失败：${res.error || '未能完成握手'}`,
          isError: true,
        });
      }
    } catch (err) {
      setToast({ text: `ACP 探测异常：${String(err)}`, isError: true });
    } finally {
      setAcpProbing(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'plugins' || activeTab === 'hindsight') {
      void refreshPiStatus();
    }
    if (activeTab === 'models' || activeTab === 'system_one') {
      void pickerVM.loadCatalog(false);
    }
    if (activeTab === 'models') {
      void refreshAcpPresets();
    }
    if (activeTab === 'storage') {
      void refreshLlmWiki();
      void refreshSharedVaultCount();
    }
  }, [activeTab, activeProjectId, pickerVM]);

  const projectProviders = useMemo(() => deriveProjectProviders(cfg), [cfg]);
  const catalogProviders = catalog?.providers || [];

  const openAddProvider = () => {
    if (providerEditorOpen && editingProviderId === null) {
      setProviderEditorOpen(false);
      return;
    }
    setEditingProviderId(null);
    setProvName('');
    setProvApi('openai-completions');
    setProvBaseUrl('');
    setProvApiKey('');
    setProviderEditorOpen(true);
  };

  const openEditProvider = (prov: ModelProviderConfig) => {
    setEditingProviderId(prov.id);
    setProvName(prov.name);
    setProvApi(normalizeModelProtocol(prov.api));
    setProvBaseUrl(prov.baseUrl);
    setProvApiKey(prov.apiKey || '');
    setProviderEditorOpen(true);
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedUrl = normalizeProviderBaseUrl(provBaseUrl);
    if (!cleanedUrl) {
      setToast({ text: '请填写有效的供应商 Base URL', isError: true });
      return;
    }
    setProvSaving(true);
    setToast(null);
    try {
      const nextProviders = await managementVM.upsertProjectProvider({
        id: editingProviderId || '',
        name: provName.trim() || deriveGenericProviderName(cleanedUrl),
        api: provApi,
        baseUrl: cleanedUrl,
        apiKey: provApiKey.trim(),
        enabled: true,
      });
      setCfg((prev) => ({ ...prev, providers: nextProviders }));
      const latestCatalog = pickerVM.store.getState().catalog;
      const savedProv =
        nextProviders.find((p) => p.id === editingProviderId) ||
        nextProviders[nextProviders.length - 1];
      const liveMatch = savedProv
        ? matchCatalogProvider(savedProv, latestCatalog?.providers || [])
        : undefined;
      setProviderEditorOpen(false);
      setEditingProviderId(null);
      setProvName('');
      setProvBaseUrl('');
      setProvApiKey('');
      if (liveMatch?.status === 'online') {
        setToast({
          text: `已保存供应商「${savedProv?.name}」并拉取到 ${liveMatch.modelCount} 个模型`,
        });
      } else if (liveMatch?.error) {
        setToast({
          text: `供应商已保存，但拉取模型失败：${liveMatch.error}`,
          isError: true,
        });
      } else {
        setToast({ text: `已保存供应商「${savedProv?.name || cleanedUrl}」并刷新模型目录` });
      }
    } catch (err) {
      setToast({ text: `保存供应商失败：${String(err)}`, isError: true });
    } finally {
      setProvSaving(false);
    }
  };

  const handleTestProvider = async (prov: ModelProviderConfig) => {
    setTestingProviderId(prov.id);
    setToast(null);
    try {
      const refreshed = await pickerVM.loadCatalog(true);
      const liveMatch = matchCatalogProvider(prov, refreshed?.providers || []);
      if (liveMatch?.status === 'online') {
        setToast({
          text: `「${prov.name}」连通正常，发现 ${liveMatch.modelCount} 个模型${
            liveMatch.latencyMs !== undefined ? ` (${liveMatch.latencyMs}ms)` : ''
          }`,
        });
      } else if (liveMatch?.error) {
        setToast({ text: `「${prov.name}」探测失败：${liveMatch.error}`, isError: true });
      } else {
        setToast({ text: `已完成「${prov.name}」的模型目录刷新` });
      }
    } finally {
      setTestingProviderId(null);
    }
  };

  const handleRemoveProvider = async (prov: ModelProviderConfig) => {
    setToast(null);
    try {
      const nextProviders = await managementVM.removeProjectProvider(prov.id);
      setCfg((prev) => ({ ...prev, providers: nextProviders }));
      if (editingProviderId === prov.id) {
        setProviderEditorOpen(false);
        setEditingProviderId(null);
      }
      setToast({ text: `已移除供应商「${prov.name}」` });
    } catch (err) {
      setToast({ text: `删除供应商失败：${String(err)}`, isError: true });
    }
  };

  const compileDraftConfig = (): { ok: true; next: ModelRoutingConfig } | { ok: false; err: string } => {
    let parsedMcp: Record<string, McpServerConfigItem> = {};
    if (globalMcpJson.trim()) {
      try {
        const obj = JSON.parse(globalMcpJson.trim()) as Record<string, unknown>;
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          return { ok: false, err: '全局 MCP 配置必须是 JSON 对象（以服务器名为键）' };
        }
        parsedMcp = (
          obj.mcpServers && typeof obj.mcpServers === 'object' ? obj.mcpServers : obj
        ) as Record<string, McpServerConfigItem>;
      } catch (err) {
        return { ok: false, err: `MCP JSON 解析失败：${String(err)}` };
      }
    }
    const piExtensions = globalExtText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const piSkills = globalSkillText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      ok: true,
      next: {
        ...cfg,
        agentMode: cfg.agentMode || 'magpie_live',
        puppetLiveEnabled: cfg.puppetLiveEnabled ?? true,
        mcpServers: parsedMcp,
        piExtensions,
        piSkills,
      },
    };
  };

  const handleSave = async () => {
    const built = compileDraftConfig();
    if (!built.ok) {
      setToast({ text: built.err, isError: true });
      return;
    }
    setSaving(true);
    setToast(null);
    try {
      const applyAgents = syncAllAgents;
      const applyPuppets = syncAllPuppets;
      await onUpdateModelConfig({
        ...built.next,
        ...(applyAgents ? { applyToAllAgents: true } : {}),
        ...(applyPuppets ? { applyToAllPuppets: true } : {}),
      });
      if (turnsLimit !== (maxAutonomousTurns || 3) || rulesetDraft !== (diceRuleset || 'graded_8tier')) {
        await onUpdateProjectSettings({
          maxAutonomousTurns: turnsLimit,
          diceRuleset: rulesetDraft,
        });
      }
      const syncedTargets: string[] = [];
      if (applyAgents) syncedTargets.push('全部 AI 玩家');
      if (applyPuppets) syncedTargets.push('全部人偶');
      setSyncAllAgents(false);
      setSyncAllPuppets(false);
      setToast({
        text:
          syncedTargets.length > 0
            ? `已保存设置并同步默认模型给${syncedTargets.join('与')}，Pi 会话已热重载`
            : '已保存到 project.json 并热重载 Pi 会话',
      });
      if (activeTab === 'plugins' || activeTab === 'hindsight') {
        void refreshPiStatus();
      }
    } catch (err) {
      setToast({ text: `保存失败：${String(err)}`, isError: true });
    } finally {
      setSaving(false);
    }
  };

  const rawJsonPreview = useMemo(() => {
    const built = compileDraftConfig();
    const preview = built.ok ? built.next : cfg;
    return JSON.stringify(
      {
        projectId: activeProjectId,
        maxAutonomousTurns: turnsLimit,
        modelConfig: preview,
      },
      null,
      2
    );
  }, [cfg, globalMcpJson, globalExtText, globalSkillText, turnsLimit, activeProjectId]);

  const queryNorm = searchQuery.trim().toLowerCase();
  const filteredNav = useMemo(() => {
    if (!queryNorm) return NAV_ITEMS;
    return NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(queryNorm) ||
        item.keywords.toLowerCase().includes(queryNorm)
    );
  }, [queryNorm]);

  const activeNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];

  const renderGroup = (group: 'app' | 'engine' | 'system', title: string) => {
    const items = filteredNav.filter((i) => i.group === group);
    if (items.length === 0) return null;
    return (
      <div className="settings-nav-group">
        <div className="settings-nav-group-label">{title}</div>
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`settings-nav-item ${!showRawJson && activeTab === item.id ? 'is-active' : ''}`}
            onClick={() => {
              setShowRawJson(false);
              setActiveTab(item.id);
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    );
  };

  const hs = cfg.hindsight || {
    enabled: false,
    baseUrl: 'http://127.0.0.1:8888',
    enableForPuppets: true,
    decisionRouting: true,
    autoRetain: true,
    recallBudget: 'mid' as const,
  };

  const s1 = cfg.systemOne || {
    mode: 'typesafe_system_one' as const,
    baseUrl: '',
    model: '',
    threshold: 0.55,
    maxCascadeDepth: 2,
  };

  const codemodeVal: 'off' | 'on' | 'only' =
    cfg.codemodeEnabled === false ? 'off' : cfg.codemodeMode || 'on';

  const applyCatalogModel = (
    target: 'agent' | 'puppet' | 'fallback' | 'system_one',
    m: DiscoveredModel
  ) => {
    const api = normalizeModelProtocol(m.api);
    if (target === 'agent') {
      setCfg((prev) => ({
        ...prev,
        agentMode: prev.agentMode === 'demo' ? 'magpie_live' : prev.agentMode,
        agentApi: api,
        agentBaseUrl: m.baseUrl,
        agentApiKey: m.apiKey || prev.agentApiKey,
        agentModel: m.id,
      }));
      setToast({ text: `已指派默认 Agent 模型：${m.providerName} / ${m.id}` });
    } else if (target === 'puppet') {
      setCfg((prev) => ({
        ...prev,
        puppetLiveEnabled: true,
        puppetApi: api,
        puppetBaseUrl: m.baseUrl,
        puppetApiKey: m.apiKey || prev.puppetApiKey,
        puppetModel: m.id,
      }));
      setToast({ text: `已指派默认 Puppet 模型：${m.providerName} / ${m.id}` });
    } else if (target === 'fallback') {
      setCfg((prev) => ({
        ...prev,
        fallbackApi: api,
        fallbackBaseUrl: m.baseUrl,
        fallbackApiKey: m.apiKey || prev.fallbackApiKey,
        fallbackModel: m.id,
      }));
      setToast({ text: `已指派全局备用模型：${m.providerName} / ${m.id}` });
    } else if (target === 'system_one') {
      setCfg((prev) => ({
        ...prev,
        systemOne: {
          ...(prev.systemOne || s1),
          baseUrl: m.baseUrl,
          apiKey: m.apiKey || prev.systemOne?.apiKey || '',
          model: m.id,
        },
      }));
      setToast({ text: `已指派 System One 决策模型：${m.providerName} / ${m.id}` });
    }
  };

  const pickerCurrentModel =
    pickerTarget === 'agent'
      ? cfg.agentModel
      : pickerTarget === 'puppet'
        ? cfg.puppetModel
        : pickerTarget === 'fallback'
          ? cfg.fallbackModel
          : pickerTarget === 'system_one'
            ? s1.model
            : undefined;

  const pickerCurrentBaseUrl =
    pickerTarget === 'agent'
      ? cfg.agentBaseUrl
      : pickerTarget === 'puppet'
        ? cfg.puppetBaseUrl
        : pickerTarget === 'fallback'
          ? cfg.fallbackBaseUrl
          : pickerTarget === 'system_one'
            ? s1.baseUrl
            : undefined;

  const pickerTitle =
    pickerTarget === 'agent'
      ? '选择默认玩家区 (Agent) 模型'
      : pickerTarget === 'puppet'
        ? '选择默认人偶区 (Puppet) 模型'
        : pickerTarget === 'fallback'
          ? '选择全局备用降级 (Fallback) 模型'
          : pickerTarget === 'system_one'
            ? '选择 System One 决策路由模型'
            : undefined;

  return (
    <>
      <div className="settings-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="settings-window" onClick={(e) => e.stopPropagation()}>
        {/* Left Navigation Rail */}
        <aside className="settings-rail">
          <div className="settings-rail-header">
            <span className="settings-rail-badge">
              <SlidersHorizontal size={14} />
            </span>
            <h3 className="settings-rail-title">设置</h3>
          </div>

          <div className="settings-search-wrap">
            <Search size={13} className="settings-search-icon" />
            <input
              className="settings-search-input"
              placeholder="搜索设置"
              value={searchQuery}
              onChange={(e) => {
                const v = e.target.value;
                setSearchQuery(v);
                if (v.trim()) {
                  const hit = NAV_ITEMS.find(
                    (item) =>
                      item.label.toLowerCase().includes(v.trim().toLowerCase()) ||
                      item.keywords.toLowerCase().includes(v.trim().toLowerCase())
                  );
                  if (hit) {
                    setShowRawJson(false);
                    setActiveTab(hit.id);
                  }
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="settings-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="清除搜索"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <nav className="settings-rail-nav" aria-label="设置分类">
            {renderGroup('app', '应用')}
            {renderGroup('engine', 'AI 引擎')}
            {renderGroup('system', '系统')}
            {filteredNav.length === 0 && (
              <div style={{ padding: '12px 10px', fontSize: 12, color: 'var(--text-muted)' }}>
                未找到匹配的设置项
              </div>
            )}
          </nav>

          <div className="settings-rail-footer">
            <span className="tabular">v0.2.0</span>
            <button
              type="button"
              className={`settings-json-btn ${showRawJson ? 'is-active' : ''}`}
              onClick={() => setShowRawJson((v) => !v)}
              title="查看实时 project.json 配置预览"
            >
              <Code2 size={12} />
              <span>project.json</span>
            </button>
          </div>
        </aside>

        {/* Right Content Pane */}
        <section className="settings-main">
          <header className="settings-main-header">
            <h2 className="settings-main-title">
              {showRawJson ? 'project.json 实时配置' : activeNav.label}
            </h2>
            <div className="settings-main-actions">
              <button
                type="button"
                className="settings-save-pill"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? <RefreshCw size={13} /> : <Save size={13} />}
                <span>{saving ? '保存中…' : '保存设置'}</span>
              </button>
              <button
                type="button"
                className={`settings-icon-btn ${showRawJson ? 'is-active' : ''}`}
                onClick={() => setShowRawJson((v) => !v)}
                title="切换 JSON 源码预览"
                aria-label="切换 JSON 源码预览"
              >
                <Eye size={15} />
              </button>
              <button
                type="button"
                className="settings-icon-btn"
                onClick={onClose}
                aria-label="关闭设置"
              >
                <X size={16} />
              </button>
            </div>
          </header>

          <div className="settings-main-body">
            {toast && (
              <div className={`s-toast ${toast.isError ? 'is-error' : ''}`}>
                <span>{toast.text}</span>
                <button
                  type="button"
                  className="settings-icon-btn"
                  style={{ width: 22, height: 22 }}
                  onClick={() => setToast(null)}
                >
                  <X size={12} />
                </button>
              </div>
            )}

            {showRawJson ? (
              <div className="s-section">
                <div className="s-section-head">
                  <h4 className="s-section-title">
                    落盘映射：{storage ? `${storage.campaignDir}/project.json` : 'project.json'}
                  </h4>
                  <button
                    type="button"
                    className="s-chip-btn"
                    onClick={() => {
                      navigator.clipboard?.writeText(rawJsonPreview);
                      setToast({ text: '已复制 project.json 配置到剪贴板' });
                    }}
                  >
                    复制 JSON
                  </button>
                </div>
                <pre className="s-json-viewer">{rawJsonPreview}</pre>
              </div>
            ) : (
              <>
                {/* 1. 常规 */}
                {activeTab === 'general' && (
                  <>
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">战役与身份</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="当前绑定跑团战役"
                          desc="本引擎采用单进程单战役目录模型，启动时通过 CLI 参数 --project-dir 指定目标目录。"
                        >
                          <span className="s-status-pill is-accent">
                            {campaignTitle} ({activeProjectId})
                          </span>
                        </SettingRow>
                        <SettingRow
                          label="当前桌边视角"
                          desc={
                            purePlLock
                              ? '已开启「纯玩家防剧透锁定」，人类 KP 视角已隐藏，防止误触剧透。'
                              : '人类 KP 视角解锁幕后绝密工作区（L4）与舞台旁白控制。'
                          }
                        >
                          <SegmentedControl<UserRole>
                            value={userRole}
                            onChange={onChangeRole}
                            options={
                              purePlLock
                                ? [
                                    { value: 'human_pl', label: '人类 PL' },
                                    { value: 'spectator', label: '观战' },
                                  ]
                                : [
                                    { value: 'human_pl', label: '人类 PL' },
                                    { value: 'human_kp', label: '人类 KP' },
                                    { value: 'spectator', label: '观战' },
                                  ]
                            }
                          />
                        </SettingRow>
                        {onTogglePurePlLock && (
                          <SettingRow
                            label="纯玩家防剧透锁定"
                            desc="开启后隐藏顶栏与设置中的「人类 KP」视角切换，避免单人/纯玩家跑团时意外看到幕后剧透。"
                          >
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                              {purePlLock && (
                                <span className="s-status-pill is-ok">
                                  <Lock size={11} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                                  已锁定
                                </span>
                              )}
                              <ToggleSwitch
                                checked={purePlLock}
                                onChange={onTogglePurePlLock}
                                ariaLabel="切换纯玩家防剧透锁定"
                              />
                            </div>
                          </SettingRow>
                        )}
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">桌边聊天与自主互动</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="自由开麦最大轮数"
                          desc="点击「自由开麦」后，当前频道 AI 最多连续自主互动的轮次（1 ~ 8 轮；System One 会在抛回决策时提前自然还麦）。"
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div className="s-stepper" role="group" aria-label="自由开麦最大轮数">
                              <button
                                type="button"
                                className="s-stepper-btn"
                                disabled={turnsLimit <= 1}
                                onClick={() => setTurnsLimit((v) => Math.max(1, v - 1))}
                                aria-label="减少轮数"
                              >
                                −
                              </button>
                              <input
                                type="number"
                                className="s-stepper-input tabular"
                                min={1}
                                max={8}
                                value={turnsLimit}
                                onChange={(e) => {
                                  const n = Math.round(Number(e.target.value));
                                  if (Number.isFinite(n)) {
                                    setTurnsLimit(Math.max(1, Math.min(8, n)));
                                  }
                                }}
                                aria-label="自由开麦轮数上限"
                              />
                              <button
                                type="button"
                                className="s-stepper-btn"
                                disabled={turnsLimit >= 8}
                                onClick={() => setTurnsLimit((v) => Math.min(8, v + 1))}
                                aria-label="增加轮数"
                              >
                                +
                              </button>
                            </div>
                            <span className="s-row-desc" style={{ whiteSpace: 'nowrap' }}>轮</span>
                          </div>
                        </SettingRow>
                        <SettingRow
                          label="权威骰娘检定等级制度"
                          desc="对称 8 档（默认）：大成功/极限/困难/普通 ↔ 险败/普通失败/严重失败/大失败；也可切为经典 CoC 7th 6 档或 PF2e/D20 ±10 暴击 4 档。"
                        >
                          <SegmentedControl<DiceRulesetId>
                            value={rulesetDraft}
                            onChange={(v) => {
                              setRulesetDraft(v);
                              void onUpdateProjectSettings({ diceRuleset: v });
                            }}
                            options={[
                              { value: 'graded_8tier', label: '对称 8 档' },
                              { value: 'coc7_classic', label: 'CoC7 6 档' },
                              { value: 'pf2e_4tier', label: 'PF2e 4 档' },
                            ]}
                          />
                        </SettingRow>
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">工作台快捷入口</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="成员、素材库与团录导出"
                          desc="单独配置某位 AI 玩家/人偶的专属模型、私有 MCP、头像立绘或导出小说体团录。"
                        >
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {onOpenQuickStart && (
                              <button
                                type="button"
                                className="s-chip-btn is-accent"
                                onClick={onOpenQuickStart}
                              >
                                <Zap size={13} /> 30秒快速配置向导
                              </button>
                            )}
                            <button
                              type="button"
                              className="s-chip-btn"
                              onClick={() => {
                                onClose();
                                onOpenRoster();
                              }}
                            >
                              <Users size={13} /> 成员与独立模型
                            </button>
                            <button
                              type="button"
                              className="s-chip-btn"
                              onClick={() => {
                                onClose();
                                onOpenAssets();
                              }}
                            >
                              <FolderOpen size={13} /> 素材库
                            </button>
                            <button
                              type="button"
                              className="s-chip-btn"
                              onClick={() => {
                                onClose();
                                onOpenExport();
                              }}
                            >
                              团录导出
                            </button>
                          </div>
                        </SettingRow>
                      </div>
                    </div>
                  </>
                )}

                {/* 2. 模型路由与 ACP */}
                {activeTab === 'models' && (
                  <>
                    {/* Section 0: 全局运行模式（LLM API / ACP 智能体协议） */}
                    <div className="s-section">
                      <div className="s-section-head">
                        <div>
                          <h4 className="s-section-title">全局运行引擎（LLM API / ACP 智能体协议）</h4>
                          <div className="s-section-sub">
                            可选择直连 HTTP LLM 供应商，或通过 ACP（Agent Client Protocol）连接本机智能体 CLI（如 omp），免填 API Key。
                          </div>
                        </div>
                        {onOpenQuickStart && (
                          <button
                            type="button"
                            className="s-chip-btn is-accent"
                            onClick={onOpenQuickStart}
                          >
                            <Zap size={12} /> 30秒向导
                          </button>
                        )}
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="全局玩家区（Agent）运行模式"
                          desc="选择「ACP 智能体协议」后，由本机 ACP CLI 托管推理与工具循环；其余模式使用下方 LLM 供应商目录。"
                        >
                          <SegmentedControl<ModelRoutingConfig['agentMode']>
                            value={cfg.agentMode || 'magpie_live'}
                            onChange={(nextMode) =>
                              setCfg((prev) => ({
                                ...prev,
                                agentMode: nextMode,
                                ...(nextMode === 'acp_live' && !prev.acpCommand
                                  ? { acpCommand: 'omp', acpArgs: ['--mode=acp'] }
                                  : {}),
                              }))
                            }
                            options={[
                              { value: 'magpie_live', label: 'LLM API' },
                              { value: 'acp_live', label: 'ACP 智能体' },
                              { value: 'pi_cli_live', label: 'Pi CLI' },
                              { value: 'demo', label: '演示模式' },
                            ]}
                          />
                        </SettingRow>

                        {cfg.agentMode === 'acp_live' && (
                          <>
                            <div className="s-row is-stack">
                              <div className="s-row-info" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 8, flexWrap: 'wrap' }}>
                                <div>
                                  <div className="s-row-label">本机已检测 ACP 智能体预设</div>
                                  <div className="s-row-desc">点击一键填入 command 与 args，然后探测可用模式与模型。</div>
                                </div>
                                <button
                                  type="button"
                                  className="s-chip-btn"
                                  disabled={acpPresetsLoading}
                                  onClick={() => void refreshAcpPresets()}
                                >
                                  <RefreshCw size={12} className={acpPresetsLoading ? 'omp-spin' : undefined} />
                                  <span>{acpPresetsLoading ? '扫描中…' : '刷新预设'}</span>
                                </button>
                              </div>
                              <div className="lg-skill-chips">
                                {acpPresets.length === 0 ? (
                                  <span className="s-row-desc">
                                    暂无自动预设，可直接在下方填写 ACP 启动命令（如 <code>omp</code> / <code>--mode=acp</code>）。
                                  </span>
                                ) : (
                                  acpPresets.map((preset) => {
                                    const active =
                                      cfg.acpCommand === preset.command &&
                                      (cfg.acpArgs || []).join(' ') === preset.args.join(' ');
                                    return (
                                      <button
                                        key={preset.id}
                                        type="button"
                                        className={`lg-skill-chip ${active ? 'is-active' : ''}`}
                                        onClick={() => {
                                          setCfg((prev) => ({
                                            ...prev,
                                            acpCommand: preset.command,
                                            acpArgs: preset.args,
                                          }));
                                          setAcpArgsText(preset.args.join(' '));
                                        }}
                                        title={`${preset.command} ${preset.args.join(' ')}`.trim()}
                                      >
                                        <Terminal size={11} />
                                        <span>{preset.label}</span>
                                        <span
                                          className="tabular"
                                          style={{
                                            opacity: 0.8,
                                            color: preset.available ? 'var(--safe)' : 'var(--text-muted)',
                                          }}
                                        >
                                          {preset.available ? '可用' : '未检出'}
                                        </span>
                                      </button>
                                    );
                                  })
                                )}
                              </div>
                            </div>

                            <div className="s-row is-stack">
                              <div className="s-provider-editor-grid">
                                <div className="s-field">
                                  <label className="s-field-label">ACP 启动命令 (command)</label>
                                  <input
                                    className="s-input is-mono"
                                    style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                    placeholder="omp"
                                    value={cfg.acpCommand || ''}
                                    onChange={(e) => setCfg({ ...cfg, acpCommand: e.target.value })}
                                  />
                                </div>
                                <div className="s-field">
                                  <label className="s-field-label">启动参数 (args，空格分隔)</label>
                                  <input
                                    className="s-input is-mono"
                                    style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                    placeholder="--mode=acp"
                                    value={acpArgsText}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setAcpArgsText(raw);
                                      setCfg({
                                        ...cfg,
                                        acpArgs: raw
                                          .split(/[\s,]+/)
                                          .map((s) => s.trim())
                                          .filter(Boolean),
                                      });
                                    }}
                                  />
                                </div>
                                <div className="s-field">
                                  <label className="s-field-label">ACP 模型 ID（可选，留空用默认）</label>
                                  <input
                                    className="s-input is-mono"
                                    style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                    placeholder="留空则使用 ACP 智能体默认模型"
                                    value={cfg.acpModel || ''}
                                    onChange={(e) =>
                                      setCfg({ ...cfg, acpModel: e.target.value || undefined })
                                    }
                                  />
                                </div>
                                <div className="s-field">
                                  <label className="s-field-label">ACP 会话模式 (modeId，可选)</label>
                                  {acpProbeResult?.ok && acpProbeResult.modes.length > 0 ? (
                                    <select
                                      className="s-select"
                                      style={{ maxWidth: 'none', width: '100%' }}
                                      value={cfg.acpModeId || ''}
                                      onChange={(e) =>
                                        setCfg({ ...cfg, acpModeId: e.target.value || undefined })
                                      }
                                    >
                                      <option value="">默认模式</option>
                                      {acpProbeResult.modes.map((m) => (
                                        <option key={m.value} value={m.value}>
                                          {m.name ? `${m.name} (${m.value})` : m.value}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      className="s-input is-mono"
                                      style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                      placeholder="留空默认（探测后可下拉选择）"
                                      value={cfg.acpModeId || ''}
                                      onChange={(e) =>
                                        setCfg({ ...cfg, acpModeId: e.target.value || undefined })
                                      }
                                    />
                                  )}
                                </div>
                              </div>

                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="s-chip-btn is-accent"
                                  disabled={acpProbing}
                                  onClick={() => void handleProbeAcp()}
                                >
                                  {acpProbing ? (
                                    <RefreshCw size={12} className="omp-spin" />
                                  ) : (
                                    <Terminal size={12} />
                                  )}
                                  <span>{acpProbing ? '正在探测 ACP 智能体…' : '一键探测 ACP 智能体'}</span>
                                </button>
                                {acpProbeResult?.ok && (
                                  <span className="s-status-pill is-ok tabular">
                                    已握手：{acpProbeResult.agentInfo?.title || acpProbeResult.agentInfo?.name || acpProbeResult.command}
                                    {acpProbeResult.agentInfo?.version ? ` v${acpProbeResult.agentInfo.version}` : ''}
                                    {` · ${acpProbeResult.latencyMs}ms`}
                                  </span>
                                )}
                              </div>

                              {acpProbeResult?.ok && acpProbeResult.models.length > 0 && (
                                <div style={{ marginTop: 10 }}>
                                  <div className="s-row-desc" style={{ marginBottom: 6 }}>
                                    探测到的 ACP 模型（点击设为全局 Agent 模型）：
                                  </div>
                                  <div className="lg-skill-chips">
                                    {acpProbeResult.models.map((m) => (
                                      <button
                                        key={m.value}
                                        type="button"
                                        className={`lg-skill-chip ${cfg.acpModel === m.value ? 'is-active' : ''}`}
                                        onClick={() => setCfg({ ...cfg, acpModel: m.value })}
                                        title={m.description || m.value}
                                      >
                                        <span>{m.name || m.value}</span>
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Section 1: 模型供应商（通用协议注册表） */}
                    <div className="s-section">
                      <div className="s-section-head">
                        <div>
                          <h4 className="s-section-title">模型供应商（通用协议注册表）</h4>
                          <div className="s-section-sub">
                            统一管理 OpenAI Compatible / OpenAI Responses / Anthropic Messages
                            端点，下方各区与每位 Agent 直接共用。
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`s-chip-btn ${providerEditorOpen && editingProviderId === null ? 'is-accent' : ''}`}
                          onClick={openAddProvider}
                        >
                          <Plus size={13} />
                          <span>{providerEditorOpen && editingProviderId === null ? '收起表单' : '添加供应商'}</span>
                        </button>
                      </div>

                      {/* Inline Add / Edit Provider Card */}
                      {providerEditorOpen && (
                        <form
                          className="s-card s-provider-editor"
                          onSubmit={(e) => void handleSaveProvider(e)}
                        >
                          <div className="s-provider-editor-head">
                            <span className="s-row-label">
                              {editingProviderId ? '编辑模型供应商' : '新增模型供应商'}
                            </span>
                            <button
                              type="button"
                              className="settings-icon-btn"
                              style={{ width: 24, height: 24 }}
                              onClick={() => {
                                setProviderEditorOpen(false);
                                setEditingProviderId(null);
                              }}
                              aria-label="关闭供应商表单"
                            >
                              <X size={13} />
                            </button>
                          </div>

                          <div className="s-provider-editor-grid">
                            <div className="s-field">
                              <label className="s-field-label">供应商名称</label>
                              <input
                                className="s-input"
                                style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                placeholder="例如：OpenAI / Anthropic / 本地推理网关"
                                value={provName}
                                onChange={(e) => setProvName(e.target.value)}
                              />
                            </div>
                            <div className="s-field">
                              <label className="s-field-label">API 协议</label>
                              <SegmentedControl<ModelApiProtocol>
                                value={provApi}
                                onChange={setProvApi}
                                options={[
                                  { value: 'openai-completions', label: 'OpenAI Chat' },
                                  { value: 'openai-responses', label: 'Responses' },
                                  { value: 'anthropic-messages', label: 'Anthropic' },
                                ]}
                              />
                            </div>
                            <div className="s-field">
                              <label className="s-field-label">Base URL</label>
                              <input
                                className="s-input is-mono"
                                style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                placeholder={protocolPlaceholderUrl(provApi)}
                                value={provBaseUrl}
                                onChange={(e) => setProvBaseUrl(e.target.value)}
                                required
                              />
                            </div>
                            <div className="s-field">
                              <label className="s-field-label">API Key</label>
                              <input
                                className="s-input is-mono"
                                style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                type="password"
                                placeholder="留空表示无需鉴权"
                                value={provApiKey}
                                onChange={(e) => setProvApiKey(e.target.value)}
                              />
                            </div>
                          </div>

                          <div className="s-provider-editor-foot">
                            <span className="s-row-desc">{PROTOCOL_LABELS[provApi].full}</span>
                            <div style={{ display: 'flex', gap: 8 }}>
                              <button
                                type="button"
                                className="s-chip-btn"
                                onClick={() => {
                                  setProviderEditorOpen(false);
                                  setEditingProviderId(null);
                                }}
                              >
                                取消
                              </button>
                              <button
                                type="submit"
                                className="settings-save-pill"
                                disabled={provSaving || !provBaseUrl.trim()}
                              >
                                {provSaving ? (
                                  <RefreshCw size={13} className="omp-spin" />
                                ) : (
                                  <Globe size={13} />
                                )}
                                <span>{provSaving ? '保存并拉取中…' : '保存并拉取模型'}</span>
                              </button>
                            </div>
                          </div>
                        </form>
                      )}

                      {/* Configured Providers List */}
                      <div className="s-card">
                        {projectProviders.length === 0 ? (
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">尚未配置模型供应商</div>
                              <div className="s-row-desc">
                                点击右上角「+ 添加供应商」登记任意 OpenAI Compatible、OpenAI
                                Responses 或 Anthropic Messages 端点。
                              </div>
                            </div>
                            <div className="s-row-ctrl">
                              <button
                                type="button"
                                className="s-chip-btn is-accent"
                                onClick={openAddProvider}
                              >
                                <Plus size={12} /> 添加首个供应商
                              </button>
                            </div>
                          </div>
                        ) : (
                          projectProviders.map((prov) => {
                            const liveMatch = matchCatalogProvider(prov, catalogProviders);
                            const resolvedApi = normalizeModelProtocol(prov.api);
                            const hasKey = Boolean(prov.apiKey && prov.apiKey.trim());
                            const isTesting = testingProviderId === prov.id;
                            const statusClass =
                              liveMatch?.status === 'online'
                                ? 'is-online'
                                : liveMatch?.status === 'error'
                                  ? 'is-error'
                                  : 'is-offline';
                            return (
                              <div key={prov.id} className="s-row s-provider-row">
                                <div className="s-row-info">
                                  <div className="s-provider-title-line">
                                    <span className="s-row-label">{prov.name}</span>
                                    <span
                                      className={`s-proto-pill is-${resolvedApi}`}
                                      title={PROTOCOL_LABELS[resolvedApi].full}
                                    >
                                      {protocolPillLabel(resolvedApi)}
                                    </span>
                                    <span
                                      className={`s-key-pill ${hasKey ? 'is-set' : ''}`}
                                      title={hasKey ? '已配置鉴权密钥' : '未配置 API Key'}
                                    >
                                      <KeyRound size={10} />
                                      {hasKey ? '已配置 Key' : '无 Key'}
                                    </span>
                                    {liveMatch && (
                                      <span
                                        className="s-provider-live-badge tabular"
                                        title={
                                          liveMatch.error
                                            ? liveMatch.error
                                            : `${liveMatch.modelCount} 个可用模型${
                                                liveMatch.latencyMs !== undefined
                                                  ? ` · ${liveMatch.latencyMs}ms`
                                                  : ''
                                              }`
                                        }
                                      >
                                        <span className={`omp-status-dot ${statusClass}`} />
                                        {liveMatch.status === 'online'
                                          ? `${liveMatch.modelCount} 模型`
                                          : liveMatch.status === 'error'
                                            ? '探测失败'
                                            : '离线'}
                                      </span>
                                    )}
                                  </div>
                                  <div className="s-row-desc omp-mono" title={prov.baseUrl}>
                                    {prov.baseUrl}
                                  </div>
                                </div>

                                <div className="s-row-ctrl s-provider-actions">
                                  <button
                                    type="button"
                                    className="s-chip-btn"
                                    disabled={isTesting || catalogLoading}
                                    onClick={() => void handleTestProvider(prov)}
                                    title="探测端点并拉取实时模型列表"
                                  >
                                    <RefreshCw
                                      size={12}
                                      className={isTesting ? 'omp-spin' : undefined}
                                    />
                                    <span>{isTesting ? '拉取中' : '测试拉取'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="s-chip-btn"
                                    onClick={() => openEditProvider(prov)}
                                    title="编辑此供应商"
                                  >
                                    <Pencil size={12} />
                                    <span>编辑</span>
                                  </button>
                                  <button
                                    type="button"
                                    className="s-chip-btn is-danger"
                                    onClick={() => void handleRemoveProvider(prov)}
                                    title="从项目供应商注册表中移除"
                                  >
                                    <Trash2 size={12} />
                                    <span>删除</span>
                                  </button>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                    {/* Section 2: 各区域默认模型指派 */}
                    <div className="s-section">
                      <div className="s-section-head">
                        <div>
                          <h4 className="s-section-title">各区域默认模型指派</h4>
                          <div className="s-section-sub">
                            直接从上方供应商目录点选模型，自动继承对应协议、端点与鉴权 Key，无需重复填写。
                          </div>
                        </div>
                      </div>
                      <div className="s-card">
                        <div className="s-row">
                          <div className="s-row-info">
                            <div className="s-row-label">玩家区（Agent / OOC）默认模型</div>
                            <AssignedModelSummary
                              api={cfg.agentApi}
                              baseUrl={cfg.agentBaseUrl}
                              model={cfg.agentModel}
                              providers={projectProviders}
                              emptyText="尚未指派默认玩家模型"
                            />
                            <label className="s-inline-check">
                              <input
                                type="checkbox"
                                checked={syncAllAgents}
                                onChange={(e) => setSyncAllAgents(e.target.checked)}
                              />
                              <span>保存设置时同步给全部 AI 玩家（覆盖独立模型）</span>
                            </label>
                          </div>
                          <div className="s-row-ctrl">
                            <button
                              type="button"
                              className="s-chip-btn is-accent"
                              onClick={() => setPickerTarget('agent')}
                            >
                              <Sparkles size={12} /> 选择模型
                            </button>
                          </div>
                        </div>

                        <div className="s-row is-stack">
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', gap: 10, flexWrap: 'wrap' }}>
                            <div className="s-row-info">
                              <div className="s-row-label">人偶区（Puppet / IC）运行引擎与默认模型</div>
                              {cfg.puppetRunMode === 'acp' ? (
                                <div className="s-assigned-summary">
                                  <span className="s-proto-pill is-openai-responses">ACP</span>
                                  <span className="s-assigned-sep">·</span>
                                  <span className="s-assigned-provider omp-mono">
                                    {cfg.puppetAcpCommand?.trim() || cfg.acpCommand?.trim() || 'omp'}
                                  </span>
                                  <span className="s-assigned-sep">·</span>
                                  <span className="s-assigned-model omp-mono">
                                    {cfg.puppetAcpModel?.trim() || cfg.acpModel?.trim() || '默认模型'}
                                  </span>
                                </div>
                              ) : (
                                <AssignedModelSummary
                                  api={cfg.puppetApi}
                                  baseUrl={cfg.puppetBaseUrl}
                                  model={cfg.puppetModel}
                                  providers={projectProviders}
                                  emptyText="尚未指派默认人偶模型"
                                />
                              )}
                            </div>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <SegmentedControl<'llm_api' | 'acp'>
                                value={cfg.puppetRunMode === 'acp' ? 'acp' : 'llm_api'}
                                onChange={(mode) =>
                                  setCfg((prev) => ({
                                    ...prev,
                                    puppetRunMode: mode,
                                    ...(mode === 'acp' ? { puppetLiveEnabled: true } : {}),
                                  }))
                                }
                                options={[
                                  { value: 'llm_api', label: 'LLM API' },
                                  { value: 'acp', label: 'ACP 智能体' },
                                ]}
                              />
                              {cfg.puppetRunMode !== 'acp' && (
                                <button
                                  type="button"
                                  className="s-chip-btn is-accent"
                                  onClick={() => setPickerTarget('puppet')}
                                >
                                  <Sparkles size={12} /> 选择模型
                                </button>
                              )}
                            </div>
                          </div>

                          {cfg.puppetRunMode === 'acp' && (
                            <div style={{ width: '100%', marginTop: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
                                <span className="s-row-desc">
                                  留空将自动复用全局 ACP 启动命令与模式，也可为人偶区单独指定命令和文笔模型。
                                </span>
                                <button
                                  type="button"
                                  className="s-chip-btn"
                                  onClick={() => {
                                    const inheritedArgs = cfg.acpArgs || ['--mode=acp'];
                                    setCfg((prev) => ({
                                      ...prev,
                                      puppetAcpCommand: prev.acpCommand || 'omp',
                                      puppetAcpArgs: inheritedArgs,
                                      puppetAcpModel: prev.acpModel,
                                      puppetAcpModeId: prev.acpModeId,
                                    }));
                                    setPuppetAcpArgsText(inheritedArgs.join(' '));
                                    setToast({ text: '已复制全局 ACP 配置至人偶区' });
                                  }}
                                >
                                  复用全局 ACP 命令
                                </button>
                              </div>
                              <div className="s-provider-editor-grid">
                                <div className="s-field">
                                  <label className="s-field-label">人偶 ACP 命令（留空复用全局）</label>
                                  <input
                                    className="s-input is-mono"
                                    style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                    placeholder={cfg.acpCommand || 'omp'}
                                    value={cfg.puppetAcpCommand || ''}
                                    onChange={(e) =>
                                      setCfg({ ...cfg, puppetAcpCommand: e.target.value || undefined })
                                    }
                                  />
                                </div>
                                <div className="s-field">
                                  <label className="s-field-label">人偶 ACP 参数（空格分隔）</label>
                                  <input
                                    className="s-input is-mono"
                                    style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                    placeholder={(cfg.acpArgs || ['--mode=acp']).join(' ')}
                                    value={puppetAcpArgsText}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setPuppetAcpArgsText(raw);
                                      const parsed = raw
                                        .split(/[\s,]+/)
                                        .map((s) => s.trim())
                                        .filter(Boolean);
                                      setCfg({
                                        ...cfg,
                                        puppetAcpArgs: parsed.length > 0 ? parsed : undefined,
                                      });
                                    }}
                                  />
                                </div>
                                <div className="s-field">
                                  <label className="s-field-label">人偶 ACP 模型 ID（可选）</label>
                                  <input
                                    className="s-input is-mono"
                                    style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                    placeholder={cfg.acpModel || '留空跟随 ACP 默认模型'}
                                    value={cfg.puppetAcpModel || ''}
                                    onChange={(e) =>
                                      setCfg({ ...cfg, puppetAcpModel: e.target.value || undefined })
                                    }
                                  />
                                </div>
                                <div className="s-field">
                                  <label className="s-field-label">人偶 ACP 会话模式（可选）</label>
                                  <input
                                    className="s-input is-mono"
                                    style={{ maxWidth: 'none', width: '100%', minWidth: 0 }}
                                    placeholder={cfg.acpModeId || '留空跟随默认'}
                                    value={cfg.puppetAcpModeId || ''}
                                    onChange={(e) =>
                                      setCfg({ ...cfg, puppetAcpModeId: e.target.value || undefined })
                                    }
                                  />
                                </div>
                              </div>
                            </div>
                          )}

                          <div style={{ width: '100%' }}>
                            <label className="s-inline-check">
                              <input
                                type="checkbox"
                                checked={syncAllPuppets}
                                onChange={(e) => setSyncAllPuppets(e.target.checked)}
                              />
                              <span>保存设置时同步给全部人偶（覆盖独立模型）</span>
                            </label>
                            <label className="s-inline-check" style={{ marginTop: 4 }}>
                              <input
                                type="checkbox"
                                checked={cfg.puppetLiveEnabled !== false}
                                onChange={(e) =>
                                  setCfg({ ...cfg, puppetLiveEnabled: e.target.checked })
                                }
                              />
                              <span>开启人偶实时模型演绎（关闭后回退至离线演示模板）</span>
                            </label>
                          </div>
                        </div>

                        <div className="s-row">
                          <div className="s-row-info">
                            <div className="s-row-label">全局故障备用模型（Fallback）</div>
                            <AssignedModelSummary
                              api={cfg.fallbackApi}
                              baseUrl={cfg.fallbackBaseUrl}
                              model={cfg.fallbackModel}
                              providers={projectProviders}
                              emptyText="未配置备用模型（主模型超时或 5xx 重试耗尽时自动降级）"
                            />
                          </div>
                          <div className="s-row-ctrl">
                            {(cfg.fallbackModel || cfg.fallbackBaseUrl) && (
                              <button
                                type="button"
                                className="s-chip-btn"
                                onClick={() =>
                                  setCfg({
                                    ...cfg,
                                    fallbackApi: undefined,
                                    fallbackBaseUrl: '',
                                    fallbackApiKey: '',
                                    fallbackModel: '',
                                  })
                                }
                              >
                                清空
                              </button>
                            )}
                            <button
                              type="button"
                              className="s-chip-btn is-accent"
                              onClick={() => setPickerTarget('fallback')}
                            >
                              <Sparkles size={12} /> 选择模型
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </>
                )}

                {/* 3. System One 决策 */}
                {activeTab === 'system_one' && (
                  <>
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">决策协议与分类模型</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="决策路由协议"
                          desc="覆盖 6 大跑团关键判断：多 Agent 唤醒与还麦、舞台选角、托演分流、L2 线索解锁、语义世界书与出戏守卫。"
                        >
                          <SegmentedControl<'typesafe_system_one' | 'openai_decisions' | 'off'>
                            value={s1.mode || 'typesafe_system_one'}
                            onChange={(v) => setCfg({ ...cfg, systemOne: { ...s1, mode: v } })}
                            options={[
                              { value: 'typesafe_system_one', label: 'System One (/v1/systemone)' },
                              { value: 'openai_decisions', label: 'OpenAI Decisions (/v1/decisions)' },
                              { value: 'off', label: '关闭' },
                            ]}
                          />
                        </SettingRow>

                        <div className="s-row">
                          <div className="s-row-info">
                            <div className="s-row-label">指派分类 / 决策模型</div>
                            <AssignedModelSummary
                              baseUrl={s1.baseUrl || cfg.agentBaseUrl}
                              model={s1.model}
                              providers={projectProviders}
                              emptyText="尚未指派决策模型，请从供应商目录选择低延迟分类模型"
                            />
                          </div>
                          <div className="s-row-ctrl">
                            {(s1.model || s1.baseUrl) && (
                              <button
                                type="button"
                                className="s-chip-btn"
                                onClick={() =>
                                  setCfg({
                                    ...cfg,
                                    systemOne: { ...s1, baseUrl: '', apiKey: '', model: '' },
                                  })
                                }
                              >
                                清空
                              </button>
                            )}
                            <button
                              type="button"
                              className="s-chip-btn is-accent"
                              onClick={() => setPickerTarget('system_one')}
                            >
                              <Sparkles size={12} /> 选择模型
                            </button>
                          </div>
                        </div>

                        <details className="s-details">
                          <summary className="s-details-summary">
                            自定义分类端点（留空默认跟随所选供应商）
                          </summary>
                          <div className="s-details-body">
                            <SettingRow
                              label="Base URL 覆写"
                              desc="留空默认复用所选供应商地址。"
                            >
                              <input
                                className="s-input is-mono"
                                placeholder="https://your-endpoint.example/v1"
                                value={s1.baseUrl || ''}
                                onChange={(e) =>
                                  setCfg({ ...cfg, systemOne: { ...s1, baseUrl: e.target.value } })
                                }
                              />
                            </SettingRow>
                            <SettingRow
                              label="决策模型 ID"
                              desc="手动覆盖分类端点返回的模型 ID。"
                            >
                              <input
                                className="s-input is-mono"
                                placeholder="例如：classifier-fast"
                                value={s1.model || ''}
                                onChange={(e) =>
                                  setCfg({ ...cfg, systemOne: { ...s1, model: e.target.value } })
                                }
                              />
                            </SettingRow>
                            <SettingRow
                              label="API Key 覆写"
                              desc="留空默认复用所选供应商 Key 或环境变量。"
                            >
                              <input
                                className="s-input is-mono"
                                type="password"
                                placeholder="留空默认跟随"
                                value={s1.apiKey || ''}
                                onChange={(e) =>
                                  setCfg({ ...cfg, systemOne: { ...s1, apiKey: e.target.value } })
                                }
                              />
                            </SettingRow>
                          </div>
                        </details>
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">校准阈值与接龙节奏</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="唤醒概率阈值"
                          desc="推荐 0.55；调高更克制少插嘴，调低更积极互动。"
                        >
                          <input
                            className="s-input is-num"
                            type="number"
                            min={0.1}
                            max={0.95}
                            step={0.05}
                            value={s1.threshold ?? 0.55}
                            onChange={(e) =>
                              setCfg({
                                ...cfg,
                                systemOne: { ...s1, threshold: Number(e.target.value) },
                              })
                            }
                          />
                        </SettingRow>
                        <SettingRow
                          label="单次发言最大自然接龙层数"
                          desc="人类发一句后，AI 之间自然互相接茬的最大跳数（yield_to_human 会自动提前收尾）。"
                        >
                          <input
                            className="s-input is-num"
                            type="number"
                            min={0}
                            max={5}
                            step={1}
                            value={s1.maxCascadeDepth ?? 2}
                            onChange={(e) =>
                              setCfg({
                                ...cfg,
                                systemOne: { ...s1, maxCascadeDepth: Number(e.target.value) },
                              })
                            }
                          />
                        </SettingRow>
                      </div>
                    </div>
                  </>
                )}

                {/* 4. Hindsight RAG */}
                {activeTab === 'hindsight' && (
                  <>
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">长期记忆服务（@dbydd/pi-hindsight-s1enhanced）</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="启用 Hindsight 长期记忆 RAG"
                          desc="自动执行三层分库隔离（KP 私有库 / 玩家私有库 / 公开库 / 人偶库），绝不污染宿主 ~/.pi/agent 编码记忆。"
                        >
                          <ToggleSwitch
                            checked={Boolean(hs.enabled)}
                            onChange={(v) => setCfg({ ...cfg, hindsight: { ...hs, enabled: v } })}
                            ariaLabel="启用 Hindsight 长期记忆"
                          />
                        </SettingRow>
                        <SettingRow label="Hindsight 服务地址" desc="本地默认 http://127.0.0.1:8888。">
                          <input
                            className="s-input is-mono"
                            value={hs.baseUrl}
                            onChange={(e) =>
                              setCfg({ ...cfg, hindsight: { ...hs, baseUrl: e.target.value } })
                            }
                          />
                        </SettingRow>
                        <SettingRow
                          label="人偶区（舞台）同步启用 RAG"
                          desc="开启后人偶可无痕召回各自角色库与只读公开库，彻底屏蔽 OOC 与 KP 秘密。"
                        >
                          <ToggleSwitch
                            checked={hs.enableForPuppets !== false}
                            onChange={(v) =>
                              setCfg({ ...cfg, hindsight: { ...hs, enableForPuppets: v } })
                            }
                            ariaLabel="人偶区同步启用 RAG"
                          />
                        </SettingRow>
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">召回策略与写入控制</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="System One 决策选库"
                          desc="由 System One 分类模型判断本轮是否需要检索以及检索私有库或公开库。"
                        >
                          <ToggleSwitch
                            checked={hs.decisionRouting !== false}
                            onChange={(v) =>
                              setCfg({ ...cfg, hindsight: { ...hs, decisionRouting: v } })
                            }
                            ariaLabel="System One 决策选库"
                          />
                        </SettingRow>
                        <SettingRow
                          label="回合结束自动 Retain"
                          desc="关闭则仅在 Agent 显式调用 hindsight_retain 时写入。"
                        >
                          <ToggleSwitch
                            checked={hs.autoRetain !== false}
                            onChange={(v) => setCfg({ ...cfg, hindsight: { ...hs, autoRetain: v } })}
                            ariaLabel="自动 Retain"
                          />
                        </SettingRow>
                        <SettingRow label="Recall 检索档位" desc="控制 Hindsight 图谱/向量召回深度。">
                          <SegmentedControl<'low' | 'mid' | 'high'>
                            value={hs.recallBudget || 'mid'}
                            onChange={(v) =>
                              setCfg({ ...cfg, hindsight: { ...hs, recallBudget: v } })
                            }
                            options={[
                              { value: 'low', label: '低 (快)' },
                              { value: 'mid', label: '中 (均衡)' },
                              { value: 'high', label: '高 (深度)' },
                            ]}
                          />
                        </SettingRow>
                        <SettingRow label="单轮召回 Token 上限" desc="无痕 Ephemeral 注入预算（留空沿用 Hindsight 上游默认配置）。">
                          <input
                            className="s-input is-num"
                            type="number"
                            min={100}
                            step={100}
                            placeholder="上游默认"
                            value={hs.maxRecallTokens ?? ''}
                            onChange={(e) =>
                              setCfg({
                                ...cfg,
                                hindsight: {
                                  ...hs,
                                  maxRecallTokens: e.target.value ? Number(e.target.value) : undefined,
                                },
                              })
                            }
                          />
                        </SettingRow>
                      </div>
                    </div>

                    {piStatus && (
                      <div className="s-section">
                        <div className="s-section-head">
                          <h4 className="s-section-title">当前项目隔离分库映射（实时）</h4>
                        </div>
                        <div className="s-card">
                          {piStatus.agents.map((ag) => (
                            <SettingRow
                              key={ag.agentId}
                              label={ag.agentName}
                              desc={
                                ag.hindsightRag.enabled
                                  ? `私有库: ${ag.hindsightRag.privateBankId} · 公开库: ${ag.hindsightRag.publicBankId} (${ag.hindsightRag.publicAccess})`
                                  : '当前未启用 Hindsight RAG'
                              }
                            >
                              <span
                                className={`s-status-pill ${ag.hindsightRag.enabled ? 'is-ok' : ''}`}
                              >
                                {ag.hindsightRag.enabled ? '已隔离挂载' : '未启用'}
                              </span>
                            </SettingRow>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {/* 5. 沙箱、Bash 与 MCP */}
                {activeTab === 'codemode_mcp' && (
                  <>
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">全局执行沙箱与 Bash 终端策略（支持单 Agent 单独覆写）</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="全局 CodeMode 沙箱（QuickJS-WASI）"
                          desc="允许 Agent 编写沙盒 JS 脚本批量编排工具、统计线索并调用 MCP（可在「成员与独立模型」中对单个 Agent 覆写开启/关闭）。"
                        >
                          <SegmentedControl<'off' | 'on' | 'only'>
                            value={codemodeVal}
                            onChange={(v) => {
                              if (v === 'off') {
                                setCfg({ ...cfg, codemodeEnabled: false });
                              } else {
                                setCfg({ ...cfg, codemodeEnabled: true, codemodeMode: v });
                              }
                            }}
                            options={[
                              { value: 'on', label: '混合模式' },
                              { value: 'only', label: '纯脚本' },
                              { value: 'off', label: '关闭' },
                            ]}
                          />
                        </SettingRow>
                        <SettingRow
                          label="全局 Bash 终端执行（高权限开关）"
                          desc="默认关闭。开启后所有未单独禁用的 Agent 可调用原生 bash 工具；也可保持全局关闭，仅在某个 Agent 工作台中单独启用。无论是否开启，宿主机均拦截凭据、SQLite 与跨角色密档。"
                        >
                          <ToggleSwitch
                            checked={Boolean(cfg.bashEnabled)}
                            onChange={(v) => setCfg({ ...cfg, bashEnabled: v })}
                            ariaLabel="全局启用 Bash 终端"
                          />
                        </SettingRow>
                        <SettingRow
                          label="Agent / MCP 生图素材库路径"
                          desc={
                            storage?.assetsUploadsDir
                              ? `相对路径：assets/uploads/ · 宿主机绝对路径：${storage.assetsUploadsDir}（所有 Agent 均有权写入图片；外部 MCP 生图落盘到此目录或直接返回图像块时，都会自动收录进素材库）。`
                              : '相对路径：assets/uploads/（所有 Agent 与 MCP 生图落盘或返回图像块均自动收录进素材库）。'
                          }
                        >
                          <span className="s-status-pill is-ok">自动收录</span>
                        </SettingRow>
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">全局 MCP 服务器（兼容标准 mcpServers JSON）</h4>
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() => {
                            if (globalMcpJson.trim()) return;
                            setGlobalMcpJson(
                              JSON.stringify(
                                {
                                  memory: {
                                    command: 'npx',
                                    args: ['-y', '@modelcontextprotocol/server-memory'],
                                    exposure: 'codemode',
                                    description: '共享知识图谱 MCP',
                                  },
                                },
                                null,
                                2
                              )
                            );
                          }}
                        >
                          填入示例模板
                        </button>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          stack
                          label="mcpServers 配置"
                          desc="与 <project-dir>/.pi/mcp.json 自动合并；可在「成员与独立模型」里给单个 Agent 追加私有 MCP 或用 enabled:false 覆盖屏蔽。默认 exposure=codemode 不膨胀 Prompt。"
                        >
                          <textarea
                            className="s-textarea"
                            style={{ minHeight: 170 }}
                            placeholder={'{\n  "my-mcp": { "command": "npx", "args": ["-y", "..."], "exposure": "codemode" },\n  "remote-docs": { "url": "https://example.com/mcp", "exposure": "direct" }\n}'}
                            value={globalMcpJson}
                            onChange={(e) => setGlobalMcpJson(e.target.value)}
                          />
                        </SettingRow>
                      </div>
                    </div>
                  </>
                )}

                {/* 6. Pi 插件与 Skills */}
                {activeTab === 'plugins' && (
                  <>
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">Pi 插件发现与隔离策略</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="继承本机 Pi CLI 插件（~/.pi/agent/）"
                          desc="默认关闭以保持跑团项目纯净；开启后自动加载你本机全局安装的 Pi Extensions 与 Skills。"
                        >
                          <ToggleSwitch
                            checked={Boolean(cfg.inheritHostPiPlugins)}
                            onChange={(v) => setCfg({ ...cfg, inheritHostPiPlugins: v })}
                            ariaLabel="继承本机 Pi 插件"
                          />
                        </SettingRow>
                        <SettingRow
                          stack
                          label="全局 Pi Extensions / Packages"
                          desc="每行一个本地文件路径、扩展目录或 npm:/git: 包名；同时自动扫描 <project-dir>/.pi/extensions/。"
                        >
                          <textarea
                            className="s-textarea"
                            style={{ minHeight: 74 }}
                            placeholder=".pi/extensions/my-extension.ts"
                            value={globalExtText}
                            onChange={(e) => setGlobalExtText(e.target.value)}
                          />
                        </SettingRow>
                        <SettingRow
                          stack
                          label="全局 Pi Skills 目录"
                          desc="每行一个 Skills 目录或 SKILL.md 路径；同时自动扫描 <project-dir>/.pi/skills/。"
                        >
                          <textarea
                            className="s-textarea"
                            style={{ minHeight: 74 }}
                            placeholder=".pi/skills"
                            value={globalSkillText}
                            onChange={(e) => setGlobalSkillText(e.target.value)}
                          />
                        </SettingRow>
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">运行时能力诊断（/api/pi/status）</h4>
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() => void refreshPiStatus()}
                        >
                          <RefreshCw size={12} /> {piLoading ? '刷新中…' : '刷新状态'}
                        </button>
                      </div>
                      <div className="s-card">
                        {!piStatus || piStatus.agents.length === 0 ? (
                          <SettingRow label="暂无状态数据" desc="点击右上角刷新状态即可读取当前引擎能力。">
                            <span className="s-status-pill">待查询</span>
                          </SettingRow>
                        ) : (
                          piStatus.agents.map((ag) => (
                            <SettingRow
                              key={ag.agentId}
                              label={`${ag.agentName} (${ag.agentId})`}
                              desc={[
                                `CodeMode: ${ag.codemodeEnabled ? ag.codemodeMode : 'off'}`,
                                `Bash: ${ag.bashEnabled ? 'on' : 'off'}`,
                                `MCP: ${ag.mcpServers.filter((m) => m.enabled).length}/${ag.mcpServers.length}`,
                                `活跃工具: ${ag.sessionActive ? ag.activeTools.length : '懒加载待唤醒'}`,
                                ag.loadedSkills.length > 0
                                  ? `Skills: ${ag.loadedSkills.join(', ')}`
                                  : null,
                                ag.extensionErrors.length > 0
                                  ? `异常: ${ag.extensionErrors.join('; ')}`
                                  : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            >
                              <span
                                className={`s-status-pill ${ag.sessionActive ? 'is-ok' : 'is-accent'}`}
                              >
                                {ag.sessionActive ? 'Pi 会话常驻' : '待唤醒'}
                              </span>
                            </SettingRow>
                          ))
                        )}
                      </div>
                    </div>
                  </>
                )}

                {/* 7. 存档与存储 */}
                {activeTab === 'storage' && (
                  <>
                    {storage && (
                      <div className="s-section">
                        <div className="s-section-head">
                          <h4 className="s-section-title">混合存储映射（文件系统 + SQLite）</h4>
                        </div>
                        <div className="s-card">
                          <SettingRow label="项目根目录" desc={storage.campaignDir}>
                            <span className="s-status-pill is-ok">实时同步</span>
                          </SettingRow>
                          <SettingRow
                            label="共享素材库目录（assets/uploads）"
                            desc={`${storage.assetsUploadsDir || `${storage.campaignDir}/assets/uploads`}（所有 Agent 沙箱内可读写，MCP 生图落盘或返回图像自动收录进素材库）`}
                          >
                            <span className="s-status-pill is-ok">自动入库</span>
                          </SettingRow>
                          <SettingRow
                            label="SQLite 关系库"
                            desc={`${storage.sqlitePath}（数据表：${storage.sqliteTables.join(', ')}）`}
                          >
                            <span className="s-status-pill">WAL</span>
                          </SettingRow>
                        </div>
                      </div>
                    )}

                    {/* Local LLMWiki Knowledge Base Entry */}
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">本地 LLMWiki 知识库入口</h4>
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() => void refreshLlmWiki()}
                        >
                          <RefreshCw size={12} /> {wikiLoading ? '扫描中…' : '刷新页面'}
                        </button>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          stack
                          label="LLMWiki 知识库路径（留空默认 <project-dir>/llmwiki）"
                          desc={`当前生效：${wikiOverview?.wikiDir || storage?.llmwikiDir || '<project-dir>/llmwiki'}（KP 与 AI 玩家均可在沙箱中读写维护 INDEX.md / LOG.md 与页面，也可指向本机已有本地 Markdown/Obsidian 知识库目录）。保存设置后生效。`}
                        >
                          <input
                            className="s-input"
                            style={{ maxWidth: 'none', width: '100%' }}
                            value={cfg.llmwikiDir || ''}
                            onChange={(e) =>
                              setCfg({ ...cfg, llmwikiDir: e.target.value })
                            }
                            placeholder="留空使用当前项目下的 llmwiki/，或填绝对路径如 ~/Notes/my-llmwiki"
                          />
                        </SettingRow>
                        <SettingRow
                          stack
                          label={`知识库页面浏览与快捷编辑（共 ${wikiOverview?.pageCount ?? 0} 页）`}
                          desc="直接查看或编辑本地 llmwiki Markdown 页面，修改即时落盘。"
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              {(wikiOverview?.pages || []).slice(0, 14).map((p) => (
                                <button
                                  key={p.path}
                                  type="button"
                                  className={`s-chip-btn ${wikiSelectedPath === p.path ? 'is-accent' : ''}`}
                                  onClick={async () => {
                                    setWikiSelectedPath(p.path);
                                    try {
                                      const res = await trpgApi.readLlmWikiPage(p.path);
                                      setWikiDraft(res.content);
                                    } catch (err) {
                                      setToast({ text: `读取失败：${String(err)}`, isError: true });
                                    }
                                  }}
                                >
                                  {p.path}
                                </button>
                              ))}
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              <input
                                className="s-input"
                                style={{ minWidth: 190 }}
                                value={wikiNewPath}
                                onChange={(e) => setWikiNewPath(e.target.value)}
                                placeholder="新建页面路径，如 entities/npc.md"
                              />
                              <button
                                type="button"
                                className="s-chip-btn"
                                disabled={!wikiNewPath.trim()}
                                onClick={async () => {
                                  const target = wikiNewPath.trim();
                                  const stem = target.replace(/^.*\//, '').replace(/\.md$/i, '');
                                  try {
                                    const res = await trpgApi.saveLlmWikiPage(
                                      target,
                                      `# ${stem}\n\n`
                                    );
                                    setWikiOverview(res.overview);
                                    setWikiSelectedPath(res.path);
                                    setWikiDraft(`# ${stem}\n\n`);
                                    setWikiNewPath('');
                                    setToast({ text: `已新建 LLMWiki 页面 ${res.path}` });
                                  } catch (err) {
                                    setToast({ text: `创建失败：${String(err)}`, isError: true });
                                  }
                                }}
                              >
                                <Plus size={12} /> 新建页面
                              </button>
                              {wikiSelectedPath && (
                                <button
                                  type="button"
                                  className="s-chip-btn is-accent"
                                  onClick={async () => {
                                    try {
                                      const res = await trpgApi.saveLlmWikiPage(
                                        wikiSelectedPath,
                                        wikiDraft
                                      );
                                      setWikiOverview(res.overview);
                                      setToast({ text: `已保存知识库页面 ${res.path}` });
                                    } catch (err) {
                                      setToast({ text: `保存失败：${String(err)}`, isError: true });
                                    }
                                  }}
                                >
                                  <Save size={12} /> 保存 {wikiSelectedPath}
                                </button>
                              )}
                            </div>
                            {wikiSelectedPath && (
                              <textarea
                                className="s-textarea"
                                style={{ minHeight: 150 }}
                                value={wikiDraft}
                                onChange={(e) => setWikiDraft(e.target.value)}
                                placeholder="Markdown 知识库正文..."
                              />
                            )}
                          </div>
                        </SettingRow>
                      </div>
                    </div>

                    {/* Device-Level Shared Agent Vault Directory */}
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">本机共享 Agent 人物卡与记忆目录（跨团引用）</h4>
                        <span className="s-status-pill is-ok">
                          {sharedVaultCount !== null ? `已收录 ${sharedVaultCount} 名共享 Agent` : '设备共享库'}
                        </span>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          stack
                          label="共享目录路径（留空默认 ~/.tttrpge/shared-agents）"
                          desc={`当前解析路径：${storage?.sharedAgentsDir || '~/.tttrpge/shared-agents'}。把任意 Agent 发布到此目录后，即可在其他跑团项目中以「共享引用」直接挂载，跨团实时共享 AGENTS.md、持久 Pi 会话（.pi-sessions）、工作区笔记与 Hindsight 长期记忆库。`}
                        >
                          <input
                            className="s-input"
                            style={{ maxWidth: 'none', width: '100%' }}
                            value={cfg.sharedAgentsDir || ''}
                            onChange={(e) =>
                              setCfg({ ...cfg, sharedAgentsDir: e.target.value })
                            }
                            placeholder="留空使用 ~/.tttrpge/shared-agents，或指定如 ~/Documents/TTTRPGE-Agents"
                          />
                        </SettingRow>
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">版本化分支检查点（存档与回档）</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="创建新检查点"
                          desc="基于内容寻址快照保存 SQLite、全部受管工作区/规则/组件文件与 Pi 会话树叶节点；回档时保留 API 密钥路由与 Agent 独立 Hindsight 长期记忆。"
                        >
                          <div style={{ display: 'flex', gap: 6 }}>
                            <input
                              className="s-input"
                              style={{ minWidth: 180 }}
                              value={ckptLabel}
                              onChange={(e) => setCkptLabel(e.target.value)}
                              placeholder="备注：关键分支 / 检定前"
                            />
                            <button
                              type="button"
                              className="s-chip-btn"
                              onClick={async () => {
                                await onSaveCheckpoint(ckptLabel);
                                setCkptLabel('');
                                setToast({ text: '已创建版本化时间线快照' });
                              }}
                            >
                              创建快照
                            </button>
                          </div>
                        </SettingRow>
                        {checkpoints.slice(0, 8).map((cp) => (
                          <SettingRow
                            key={cp.id}
                            label={cp.label}
                            desc={[
                              `ID: ${cp.id}`,
                              cp.parentId ? `父节点: ${cp.parentId}` : '根节点',
                              typeof cp.fileCount === 'number' ? `${cp.fileCount} 个受管文件` : null,
                              cp.recoveryScope
                                ? '恢复文件与 Pi 会话分支 · 不回滚 Hindsight 长期记忆'
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          >
                            <button
                              type="button"
                              className="s-chip-btn"
                              onClick={() => onRestoreCheckpoint(cp.id)}
                            >
                              <RotateCcw size={12} /> 回溯此点
                            </button>
                          </SettingRow>
                        ))}
                      </div>
                    </div>

                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">危险操作</h4>
                      </div>
                      <div className="s-card">
                        <SettingRow
                          label="重置当前战役"
                          desc="将当前项目恢复为初始文件与 SQLite 存档，并清空内存中的 Pi 会话。"
                        >
                          <button
                            type="button"
                            className="s-chip-btn is-danger"
                            onClick={onResetDemo}
                          >
                            <RotateCcw size={12} /> 重置战役
                          </button>
                        </SettingRow>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </div>
    <ModelPickerModal
      open={pickerTarget !== null}
      title={pickerTitle}
      currentModel={pickerCurrentModel}
      currentBaseUrl={pickerCurrentBaseUrl}
      allowFallbackAction={pickerTarget === 'agent'}
      onSelect={(m) => {
        if (pickerTarget) applyCatalogModel(pickerTarget, m);
      }}
      onSelectFallback={
        pickerTarget === 'agent' ? (m) => applyCatalogModel('fallback', m) : undefined
      }
      onClose={() => setPickerTarget(null)}
    />
  </>
  );
};
