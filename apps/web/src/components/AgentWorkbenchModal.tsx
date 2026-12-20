import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Blocks,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Database,
  Download,
  Eye,
  FileCode2,
  FilePlus2,
  FolderOpen,
  Layers,
  Link2,
  Lock,
  Radio,
  RefreshCw,
  Save,
  Search,
  Share2,
  ShieldAlert,
  Sparkles,
  Terminal,
  Unlink,
  UserCog,
  Wrench,
  X,
} from 'lucide-react';
import {
  PROTOCOL_LABELS,
  filterAgentTimeline,
  formatTokenCount,
  normalizeModelProtocol,
  useAgentWorkbenchSelector,
  useAgentWorkbenchViewModel,
  useAppSelector,
  useManagementViewModel,
  type AgentTimelineFilter,
} from '../viewmodels';
import { formatTokensCompact, formatUsdCost } from './AgentTelemetryPopover';
import { ModelPickerModal } from './ModelPickerModal';
import type {
  AcpProbeResponse,
  AgentContextFileItem,
  AgentLLMConfig,
  AgentTraceItem,
  AssetItem,
  DiscoveredModel,
  LLMProtocolKnobs,
  McpServerConfigItem,
  ModelApiProtocol,
  PiAgentProfile,
  UserRole,
} from '../types/trpg';

export interface AgentWorkbenchModalProps {
  agent: PiAgentProfile;
  allAgents: PiAgentProfile[];
  assets: AssetItem[];
  userRole: UserRole;
  onSelectAgent: (agentId: string) => void;
  onChangeRole: (role: UserRole) => void;
  onClose: () => void;
}

type WorkbenchTabId = 'process' | 'context' | 'mcp' | 'model' | 'profile';

const ACCENT_PRESETS = ['#44b5ad', '#dfa12b', '#57bc85', '#e25c5c', '#9b87f5', '#68a6e8'];

const CONTEXT_GROUPS: Array<{
  category: AgentContextFileItem['category'];
  label: string;
}> = [
  { category: 'stable_prefix', label: '稳定前缀 · 常驻不压缩 (可编辑)' },
  { category: 'workspace', label: '动态工作区 · 按需读取 (可编辑)' },
  { category: 'system_prompt', label: '完整编译稳定前缀 (只读预览)' },
  { category: 'profile', label: 'Profile 档案' },
  { category: 'pi_config', label: 'Pi Config' },
  { category: 'project_file', label: 'Project Sandbox' },
];

const TOOL_GROUP_META: Array<{
  key: 'builtin' | 'trpg' | 'kp' | 'hindsight' | 'mcp' | 'codemode' | 'extension';
  label: string;
  tone: string;
}> = [
  { key: 'builtin', label: 'Pi 文件工具', tone: 'slate' },
  { key: 'trpg', label: 'TRPG 领域', tone: 'teal' },
  { key: 'kp', label: 'KP 专属', tone: 'ochre' },
  { key: 'hindsight', label: 'Hindsight RAG', tone: 'violet' },
  { key: 'mcp', label: 'MCP 工具', tone: 'blue' },
  { key: 'codemode', label: 'CodeMode 沙盒', tone: 'amber' },
  { key: 'extension', label: '扩展插件', tone: 'emerald' },
];

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}> = ({ checked, onChange, ariaLabel, disabled }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    className={`s-switch ${checked ? 'is-on' : ''}`}
    onClick={() => !disabled && onChange(!checked)}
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

function protocolPillLabel(api?: ModelApiProtocol): string {
  const resolved = normalizeModelProtocol(api);
  if (resolved === 'openai-responses') return 'Responses';
  if (resolved === 'anthropic-messages') return 'Anthropic';
  return 'OpenAI Chat';
}

function deriveEndpointMonogram(
  api?: ModelApiProtocol,
  baseUrl?: string,
  model?: string
): string {
  if (api === 'anthropic-messages') return 'An';
  if (api === 'openai-responses') return 'OR';
  const url = (baseUrl || '').toLowerCase();
  if (url.includes('11434') || url.includes('ollama')) return 'Ol';
  if (url.includes('openai')) return 'OA';
  if (url.includes('anthropic')) return 'An';
  if (url.includes('openrouter')) return 'OR';
  const clean = (model || 'AI').replace(/^[^a-zA-Z0-9]+/, '');
  return (clean.slice(0, 2) || 'AI').toUpperCase();
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatClock(iso?: string | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function prettyJsonText(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return trimmed;
  }
}

function activityLabel(state?: string): string {
  switch (state) {
    case 'thinking':
      return '深度思考中';
    case 'tool_calling':
      return '调用工具中';
    case 'acting':
      return '生成输出中';
    case 'error':
      return '运行异常';
    default:
      return '空闲待命';
  }
}

function kindLabel(kind: PiAgentProfile['kind']): string {
  if (kind === 'kp') return 'KP';
  if (kind === 'human_pl') return '人类 PL';
  return 'AI PL';
}

export const AgentWorkbenchModal: React.FC<AgentWorkbenchModalProps> = ({
  agent,
  allAgents,
  assets,
  userRole,
  onSelectAgent,
  onChangeRole,
  onClose,
}) => {
  const wbVM = useAgentWorkbenchViewModel();
  const { inspection, loading, error } = useAgentWorkbenchSelector((s) => ({
    inspection: s.activeAgentId === agent.id ? s.inspection : null,
    loading: s.loading,
    error: s.error,
  }));

  const liveTracesMap = useAppSelector((s) => s.agentLiveTraces);
  const wsLiveTrace = liveTracesMap[agent.id];

  const [activeTab, setActiveTab] = useState<WorkbenchTabId>('process');
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  // Model Picker overlay state
  const [pickerTarget, setPickerTarget] = useState<null | 'primary' | 'fallback'>(null);

  // Process / Timeline view state
  const [timelineFilter, setTimelineFilter] = useState<AgentTimelineFilter>('all');
  const [timelineSearch, setTimelineSearch] = useState('');
  const [expandAllThinking, setExpandAllThinking] = useState<boolean | null>(null);
  const [toggledCards, setToggledCards] = useState<Record<string, boolean>>({});

  // Model & Protocol form state
  const [llm, setLlm] = useState<AgentLLMConfig>(agent.llmConfig);
  const [agentAcpArgsText, setAgentAcpArgsText] = useState(
    (agent.llmConfig.acpArgs || []).join(' ')
  );
  const [agentAcpProbing, setAgentAcpProbing] = useState(false);
  const [agentAcpProbe, setAgentAcpProbe] = useState<AcpProbeResponse | null>(null);

  // Context & Workspace Explorer state
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [editorContent, setEditorContent] = useState<string>('');
  const [editorDirty, setEditorDirty] = useState(false);
  const [newFileName, setNewFileName] = useState('');

  // MCP, Tools & Extensions state
  const managementVM = useManagementViewModel();
  const [codemodeOverride, setCodemodeOverride] = useState<'inherit' | 'on' | 'off'>(
    agent.codemodeEnabled === true ? 'on' : agent.codemodeEnabled === false ? 'off' : 'inherit'
  );
  const [bashOverride, setBashOverride] = useState<'inherit' | 'on' | 'off'>(
    agent.bashEnabled === true ? 'on' : agent.bashEnabled === false ? 'off' : 'inherit'
  );
  const [sharedIdDraft, setSharedIdDraft] = useState(agent.sharedRef?.sharedId || '');
  const [linkSharedOnPublish, setLinkSharedOnPublish] = useState(true);
  const [showRawMcpEditor, setShowRawMcpEditor] = useState(false);
  const [agentMcpJson, setAgentMcpJson] = useState('');
  const [agentMcpErr, setAgentMcpErr] = useState('');
  const [agentPluginsText, setAgentPluginsText] = useState('');
  const [togglingServer, setTogglingServer] = useState<string | null>(null);

  // Profile & Self-edit state
  const [name, setName] = useState(agent.name);
  const [titleBadge, setTitleBadge] = useState(agent.titleBadge);
  const [bio, setBio] = useState(agent.bio);
  const [archetype, setArchetype] = useState(agent.archetype);
  const [avatarUrl, setAvatarUrl] = useState(agent.avatarUrl);
  const [accentColor, setAccentColor] = useState(agent.accentColor);
  const [diceColor, setDiceColor] = useState(agent.diceColor);
  const [allowSelfEdit, setAllowSelfEdit] = useState(agent.allowSelfEdit);
  const [selfEditPrompt, setSelfEditPrompt] = useState('');

  // Load deep Pi inspection whenever agent or role changes
  useEffect(() => {
    void wbVM.loadInspection(agent.id, userRole);
  }, [agent.id, userRole, wbVM]);

  // Auto-refresh persisted timeline when a live WS turn settles
  const lastSettledIdRef = useRef<string | null>(null);
  useEffect(() => {
    const events = wsLiveTrace?.events;
    if (!events || events.length === 0) return;
    const last = events[events.length - 1];
    if (last.kind === 'settled' && lastSettledIdRef.current !== last.id) {
      lastSettledIdRef.current = last.id;
      void wbVM.loadInspection(agent.id, userRole);
    }
  }, [wsLiveTrace?.events, agent.id, userRole, wbVM]);

  // Reset UI states when switching agents
  useEffect(() => {
    setToast(null);
    setToggledCards({});
    setExpandAllThinking(null);
    setSelectedFilePath('');
    setEditorDirty(false);
    setNewFileName('');
    setAgentMcpErr('');
    lastSettledIdRef.current = null;
  }, [agent.id]);

  // Sync editable form drafts with latest agent snapshot
  useEffect(() => {
    setLlm(agent.llmConfig);
    setAgentAcpArgsText((agent.llmConfig.acpArgs || []).join(' '));
    setAgentAcpProbe(null);
    setCodemodeOverride(
      agent.codemodeEnabled === true ? 'on' : agent.codemodeEnabled === false ? 'off' : 'inherit'
    );
    setBashOverride(
      agent.bashEnabled === true ? 'on' : agent.bashEnabled === false ? 'off' : 'inherit'
    );
    setSharedIdDraft(agent.sharedRef?.sharedId || '');
    setAgentMcpJson(
      agent.mcpServers && Object.keys(agent.mcpServers).length > 0
        ? JSON.stringify(agent.mcpServers, null, 2)
        : ''
    );
    setAgentPluginsText((agent.plugins || []).join('\n'));
    setName(agent.name);
    setTitleBadge(agent.titleBadge);
    setBio(agent.bio);
    setArchetype(agent.archetype);
    setAvatarUrl(agent.avatarUrl);
    setAccentColor(agent.accentColor);
    setDiceColor(agent.diceColor);
    setAllowSelfEdit(agent.allowSelfEdit);
  }, [agent]);

  // Escape closes workbench ONLY when ModelPickerModal is closed
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pickerTarget) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, pickerTarget]);

  // Synthesize fallback context files if inspection hasn't arrived yet
  const contextFiles: AgentContextFileItem[] = useMemo(() => {
    if (inspection && inspection.contextFiles.length > 0) {
      return inspection.contextFiles;
    }
    const fallback: AgentContextFileItem[] = [];
    if (inspection?.systemPrompt) {
      fallback.push({
        path: 'virtual://system-prompt.md',
        label: 'Compiled System Prompt',
        category: 'system_prompt',
        editable: false,
        sizeBytes: inspection.systemPrompt.length,
        content: inspection.systemPrompt,
      });
    }
    for (const wf of agent.workspaceFiles) {
      fallback.push({
        path: wf.path,
        label: wf.path.split('/').pop() || wf.path,
        category: 'workspace',
        editable: true,
        sizeBytes: wf.content.length,
        content: wf.content,
      });
    }
    return fallback;
  }, [inspection, agent.workspaceFiles]);

  // Keep selected file synchronized
  useEffect(() => {
    if (contextFiles.length === 0) {
      setSelectedFilePath('');
      setEditorContent('');
      setEditorDirty(false);
      return;
    }
    const existing = contextFiles.find((f) => f.path === selectedFilePath);
    if (existing) {
      if (!editorDirty) {
        setEditorContent(existing.content);
      }
    } else {
      const first = contextFiles[0];
      setSelectedFilePath(first.path);
      setEditorContent(first.content);
      setEditorDirty(false);
    }
  }, [contextFiles, selectedFilePath, editorDirty]);

  const activeContextFile = useMemo(
    () => contextFiles.find((f) => f.path === selectedFilePath) || contextFiles[0] || null,
    [contextFiles, selectedFilePath]
  );

  // Merge live trace from WebSocket store and HTTP inspection snapshot
  const mergedLive = useMemo(() => {
    const inspLive = inspection?.live;
    if (wsLiveTrace && wsLiveTrace.events.length >= (inspLive?.events.length || 0)) {
      return wsLiveTrace;
    }
    return (
      inspLive ||
      wsLiveTrace || {
        thinkingText: '',
        draftText: '',
        activeToolName: null,
        events: [],
      }
    );
  }, [inspection?.live, wsLiveTrace]);

  const processInfo = inspection?.process;
  const effectiveActivity =
    mergedLive.activeToolName
      ? 'tool_calling'
      : processInfo?.activityState || agent.activityState || 'idle';
  const isAgentStreaming = Boolean(
    processInfo?.isStreaming ||
      effectiveActivity === 'thinking' ||
      effectiveActivity === 'tool_calling' ||
      effectiveActivity === 'acting' ||
      mergedLive.activeToolName
  );
  const showLiveRadar = Boolean(
    isAgentStreaming ||
      mergedLive.thinkingText ||
      mergedLive.draftText ||
      mergedLive.activeToolName ||
      mergedLive.events.length > 0
  );

  // Timeline filtering & counts
  const rawTimeline = inspection?.timeline || [];
  const filteredTimeline = useMemo(
    () => filterAgentTimeline(rawTimeline, timelineFilter, timelineSearch),
    [rawTimeline, timelineFilter, timelineSearch]
  );

  const timelineCounts = useMemo(() => {
    let thinking = 0;
    let tools = 0;
    let triggers = 0;
    for (const item of rawTimeline) {
      if (item.kind === 'thinking' || (item.thinking && item.thinking.trim())) thinking += 1;
      if (item.kind === 'tool_call' || item.kind === 'tool_result') tools += 1;
      if (item.kind === 'trigger' || item.kind === 'system' || item.kind === 'compaction') {
        triggers += 1;
      }
    }
    return { all: rawTimeline.length, thinking, tools, triggers };
  }, [rawTimeline]);

  // Expand the 4 most recent thinking cards by default
  const defaultExpandedThinkingIds = useMemo(() => {
    const set = new Set<string>();
    const thinkingItems = rawTimeline.filter(
      (i) => i.kind === 'thinking' || Boolean(i.thinking && i.thinking.trim())
    );
    const recent = thinkingItems.slice(-4);
    for (const item of recent) set.add(item.id);
    return set;
  }, [rawTimeline]);

  const isCardExpanded = (item: AgentTraceItem): boolean => {
    if (Object.prototype.hasOwnProperty.call(toggledCards, item.id)) {
      return toggledCards[item.id];
    }
    if (expandAllThinking !== null && (item.kind === 'thinking' || Boolean(item.thinking))) {
      return expandAllThinking;
    }
    if (item.kind === 'thinking') {
      return defaultExpandedThinkingIds.has(item.id);
    }
    return false;
  };

  const toggleCard = (id: string, currentVal: boolean) => {
    setToggledCards((prev) => ({ ...prev, [id]: !currentVal }));
  };

  // Validate extraBodyJson in Model tab
  const extraBodyError = useMemo(() => {
    if (!llm.extraBodyJson || !llm.extraBodyJson.trim()) return '';
    try {
      const parsed = JSON.parse(llm.extraBodyJson.trim());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return '必须是 JSON 对象，例如 {"min_p": 0.05}';
      }
      return '';
    } catch {
      return 'JSON 格式有误，请修正后再保存';
    }
  }, [llm.extraBodyJson]);

  const handleApplyPrimaryModel = (m: DiscoveredModel) => {
    setLlm((prev) => ({
      ...prev,
      mode: prev.mode === 'demo' ? 'openai_live' : prev.mode,
      api: normalizeModelProtocol(m.api),
      baseUrl: m.baseUrl,
      apiKey: m.apiKey || prev.apiKey,
      model: m.id,
    }));
    setToast({
      text: `已选定主模型 ${m.providerName} / ${m.id}（点击右上角「保存模型配置」落盘生效）`,
    });
  };

  const handleApplyFallbackModel = (m: DiscoveredModel) => {
    setLlm((prev) => ({
      ...prev,
      fallbackApi: normalizeModelProtocol(m.api),
      fallbackBaseUrl: m.baseUrl,
      fallbackApiKey: m.apiKey || prev.fallbackApiKey,
      fallbackModel: m.id,
    }));
    setToast({
      text: `已选定备用模型 ${m.providerName} / ${m.id}（点击「保存模型配置」落盘生效）`,
    });
  };

  const handleProbeAgentAcp = async () => {
    const cmd = (llm.acpCommand || 'omp').trim();
    if (!cmd) {
      setToast({ text: '请先填写 ACP 启动命令（如 omp）', isError: true });
      return;
    }
    const args = agentAcpArgsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setAgentAcpProbing(true);
    setToast(null);
    try {
      const res = await managementVM.probeAcp({ command: cmd, args });
      setAgentAcpProbe(res);
      if (res.ok) {
        const label = res.agentInfo?.title || res.agentInfo?.name || cmd;
        setToast({
          text: `已探测到 ACP：${label}${res.agentInfo?.version ? ` v${res.agentInfo.version}` : ''}（${res.models.length} 模型 / ${res.modes.length} 模式）`,
        });
      } else {
        setToast({ text: `ACP 探测失败：${res.error || '未能完成握手'}`, isError: true });
      }
    } catch (err) {
      setToast({ text: `ACP 探测异常：${String(err)}`, isError: true });
    } finally {
      setAgentAcpProbing(false);
    }
  };

  const handleSaveModelConfig = async () => {
    if (extraBodyError) {
      setToast({ text: extraBodyError, isError: true });
      return;
    }
    setSaving(true);
    setToast(null);
    try {
      await wbVM.saveAgentConfig(agent.id, { llmConfig: llm });
      setToast({ text: `已保存 ${agent.name} 的模型与协议旋钮并热更新 Pi 会话` });
    } catch (err) {
      setToast({ text: `保存失败：${String(err)}`, isError: true });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCapabilities = async () => {
    let parsedMcp: Record<string, McpServerConfigItem> | undefined;
    if (showRawMcpEditor) {
      parsedMcp = {};
      if (agentMcpJson.trim()) {
        try {
          const obj = JSON.parse(agentMcpJson.trim()) as Record<string, unknown>;
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            setAgentMcpErr('MCP 配置必须是 JSON 对象（以服务器名为键）');
            return;
          }
          parsedMcp = (
            obj.mcpServers && typeof obj.mcpServers === 'object' ? obj.mcpServers : obj
          ) as Record<string, McpServerConfigItem>;
        } catch (err) {
          setAgentMcpErr(`JSON 解析失败：${String(err)}`);
          return;
        }
      }
    }

    const nextPlugins = agentPluginsText
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setSaving(true);
    setToast(null);
    try {
      await wbVM.saveAgentConfig(agent.id, {
        codemodeEnabled:
          codemodeOverride === 'inherit' ? null : codemodeOverride === 'on',
        bashEnabled: bashOverride === 'inherit' ? null : bashOverride === 'on',
        plugins: nextPlugins,
        ...(parsedMcp !== undefined ? { mcpServers: parsedMcp } : {}),
      });
      setToast({ text: `已更新 ${agent.name} 的沙箱、Bash、MCP 与 Pi 扩展配置` });
    } catch (err) {
      setToast({ text: `保存失败：${String(err)}`, isError: true });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveContextFile = async () => {
    if (!activeContextFile || !activeContextFile.editable || saving) return;
    setSaving(true);
    setToast(null);
    try {
      await wbVM.saveWorkspaceFile(agent.id, activeContextFile.path, editorContent);
      setEditorDirty(false);
      setToast({ text: `已落盘保存 ${activeContextFile.path}` });
    } catch (err) {
      setToast({ text: `写入磁盘失败：${String(err)}`, isError: true });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateWorkspaceFile = async () => {
    const raw = newFileName.trim();
    if (!raw || saving) return;
    const targetPath = raw.startsWith('workspace/') ? raw : `workspace/${raw}`;
    const initialContent = `# ${raw.replace(/^workspace\//, '')}\n`;
    setSaving(true);
    setToast(null);
    try {
      await wbVM.saveWorkspaceFile(agent.id, targetPath, initialContent);
      setNewFileName('');
      setSelectedFilePath(targetPath);
      setEditorContent(initialContent);
      setEditorDirty(false);
      setToast({ text: `已新建并落盘 ${targetPath}` });
    } catch (err) {
      setToast({ text: `创建失败：${String(err)}`, isError: true });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProfile = async () => {
    setSaving(true);
    setToast(null);
    try {
      await wbVM.saveProfile(agent.id, {
        name,
        titleBadge,
        archetype,
        bio,
        avatarUrl,
        accentColor,
        diceColor,
      });
      setToast({ text: `已写入 players/${agent.id}/profile.json` });
    } catch (err) {
      setToast({ text: `保存名片失败：${String(err)}`, isError: true });
    } finally {
      setSaving(false);
    }
  };

  const handleCopyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text);
    setToast({ text: `已复制 ${label} 到剪贴板` });
  };

  const capabilities = inspection?.capabilities;
  const activeToolCount = capabilities?.activeTools.length ?? 0;
  const mcpCount = capabilities?.mcpServers.length ?? 0;
  const enabledMcpCount = capabilities?.mcpServers.filter((m) => m.enabled).length ?? 0;

  const viewTitleMap: Record<WorkbenchTabId, string> = {
    process: 'Pi 进程与思路观测台',
    context: '上下文编译预览与工作区文件',
    mcp: 'MCP 矩阵 · 工具 · 记忆分库',
    model: '模型路由与协议参数',
    profile: '角色名片与自主改写',
  };

  return (
    <>
      <div
        className="agent-wb-backdrop"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label={`Agent 工作台 · ${agent.name}`}
      >
        <div className="agent-wb-window" onClick={(e) => e.stopPropagation()}>
          {/* Left Rail: Agent Switcher + Identity Card + Nav */}
          <aside className="agent-wb-rail">
            {/* Quick Agent Switcher */}
            <div className="agent-wb-switcher">
              <div className="agent-wb-switcher-label">切换成员</div>
              <div className="agent-wb-switcher-pills">
                {allAgents.map((ag) => {
                  const isCurrent = ag.id === agent.id;
                  const agTrace = liveTracesMap[ag.id];
                  const isLive =
                    ag.activityState === 'thinking' ||
                    ag.activityState === 'tool_calling' ||
                    ag.activityState === 'acting' ||
                    Boolean(agTrace?.activeToolName);
                  return (
                    <button
                      key={ag.id}
                      type="button"
                      className={`agent-wb-switch-pill ${isCurrent ? 'is-active' : ''}`}
                      onClick={() => onSelectAgent(ag.id)}
                      title={`${ag.name} (${ag.titleBadge || kindLabel(ag.kind)})`}
                    >
                      <span className="agent-wb-switch-avatar-wrap">
                        <img src={ag.avatarUrl} alt={ag.name} className="agent-wb-switch-avatar" />
                        {isLive && <span className="agent-wb-pulse-dot" />}
                      </span>
                      <span className="agent-wb-switch-name">{ag.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Selected Agent Identity Card */}
            <div
              className="agent-wb-identity"
              style={{ borderTopColor: agent.accentColor || 'var(--accent)' }}
            >
              <div className="agent-wb-identity-top">
                <div className={`agent-wb-avatar-ring is-${effectiveActivity}`}>
                  <img src={agent.avatarUrl} alt={agent.name} className="agent-wb-avatar-img" />
                </div>
                <div className="agent-wb-identity-info">
                  <div className="agent-wb-identity-name-row">
                    <span className="agent-wb-identity-name">{agent.name}</span>
                    <span className="agent-wb-kind-tag">{kindLabel(agent.kind)}</span>
                  </div>
                  <div className="agent-wb-identity-sub">
                    {agent.boundPuppetName
                      ? `人偶 · ${agent.boundPuppetName}`
                      : agent.titleBadge || agent.archetype}
                  </div>
                </div>
              </div>

              <div className="agent-wb-identity-meta">
                <div
                  className="agent-wb-model-pill omp-mono"
                  title={
                    agent.llmConfig.mode === 'acp_live'
                      ? `ACP · ${agent.llmConfig.acpCommand || '全局 ACP'} (${agent.llmConfig.model || '默认模型'})`
                      : processInfo?.model || agent.llmConfig.model || agent.model
                  }
                >
                  <Cpu size={11} />
                  <span>
                    {agent.llmConfig.mode === 'acp_live'
                      ? `ACP · ${agent.llmConfig.acpCommand || '全局'} (${agent.llmConfig.model || '默认'})`
                      : processInfo?.model || agent.llmConfig.model || agent.model || 'demo'}
                  </span>
                </div>
                <div className="agent-wb-session-row">
                  <span
                    className={`agent-wb-session-pill ${processInfo?.sessionActive ? 'is-active' : ''}`}
                  >
                    <span className="agent-wb-session-dot" />
                    {processInfo?.sessionActive ? 'Pi 常驻' : '冷待命'}
                  </span>
                  <span className="agent-wb-entry-count tabular">
                    {processInfo ? `${processInfo.totalEntries} entries` : agent.status}
                  </span>
                </div>
              </div>
            </div>

            {/* Navigation Groups */}
            <nav className="agent-wb-nav" aria-label="Agent 面板导航">
              <div className="settings-nav-group">
                <div className="settings-nav-group-label">观测与透视</div>
                <button
                  type="button"
                  className={`settings-nav-item ${activeTab === 'process' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('process')}
                >
                  <Activity size={15} />
                  <span>Pi 进程与思路</span>
                  {isAgentStreaming ? (
                    <span className="agent-wb-nav-live-badge">LIVE</span>
                  ) : (
                    rawTimeline.length > 0 && (
                      <span className="agent-wb-nav-count tabular">{rawTimeline.length}</span>
                    )
                  )}
                </button>
                <button
                  type="button"
                  className={`settings-nav-item ${activeTab === 'context' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('context')}
                >
                  <FileCode2 size={15} />
                  <span>上下文与文件</span>
                  <span className="agent-wb-nav-count tabular">{contextFiles.length}</span>
                </button>
                <button
                  type="button"
                  className={`settings-nav-item ${activeTab === 'mcp' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('mcp')}
                >
                  <Blocks size={15} />
                  <span>MCP 与工具能力</span>
                  {(mcpCount > 0 || activeToolCount > 0) && (
                    <span className="agent-wb-nav-count tabular">
                      {activeToolCount || mcpCount}
                    </span>
                  )}
                </button>
              </div>

              <div className="settings-nav-group">
                <div className="settings-nav-group-label">配置与档案</div>
                <button
                  type="button"
                  className={`settings-nav-item ${activeTab === 'model' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('model')}
                >
                  <Cpu size={15} />
                  <span>模型与参数</span>
                </button>
                <button
                  type="button"
                  className={`settings-nav-item ${activeTab === 'profile' ? 'is-active' : ''}`}
                  onClick={() => setActiveTab('profile')}
                >
                  <UserCog size={15} />
                  <span>角色名片与自改</span>
                </button>
              </div>
            </nav>

            {/* Sidebar Footer */}
            <div className="agent-wb-rail-footer">
              <span className="agent-wb-path-tag omp-mono" title={`players/${agent.id}/`}>
                players/{agent.id}/
              </span>
              <button
                type="button"
                className="agent-wb-refresh-btn"
                disabled={loading}
                onClick={() => void wbVM.refresh()}
                title="重新读取 Pi 进程、思路与能力诊断"
              >
                <RefreshCw size={12} className={loading ? 'omp-spin' : undefined} />
                <span>刷新 Pi 状态</span>
              </button>
            </div>
          </aside>

          {/* Right Content Stage */}
          <section className="agent-wb-stage">
            <header className="agent-wb-header">
              <div className="agent-wb-header-title-wrap">
                <h2 className="agent-wb-title">{viewTitleMap[activeTab]}</h2>
                <span className="agent-wb-subtitle">
                  {agent.name} · {activityLabel(effectiveActivity)}
                  {processInfo?.lastUpdatedAt
                    ? ` · 最近活跃 ${formatClock(processInfo.lastUpdatedAt)}`
                    : ''}
                </span>
              </div>

              <div className="agent-wb-header-actions">
                {activeTab === 'model' && (
                  <button
                    type="button"
                    className="settings-save-pill"
                    disabled={saving}
                    onClick={() => void handleSaveModelConfig()}
                  >
                    {saving ? <RefreshCw size={13} className="omp-spin" /> : <Save size={13} />}
                    <span>{saving ? '保存中…' : '保存模型配置'}</span>
                  </button>
                )}
                {activeTab === 'mcp' && (
                  <button
                    type="button"
                    className="settings-save-pill"
                    disabled={saving}
                    onClick={() => void handleSaveCapabilities()}
                  >
                    {saving ? <RefreshCw size={13} className="omp-spin" /> : <Save size={13} />}
                    <span>{saving ? '保存中…' : '保存能力配置'}</span>
                  </button>
                )}
                {activeTab === 'profile' && (
                  <button
                    type="button"
                    className="settings-save-pill"
                    disabled={saving}
                    onClick={() => void handleSaveProfile()}
                  >
                    {saving ? <RefreshCw size={13} className="omp-spin" /> : <Save size={13} />}
                    <span>{saving ? '保存中…' : '保存名片'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="settings-icon-btn"
                  onClick={() => void wbVM.refresh()}
                  title="刷新观测数据"
                  aria-label="刷新观测数据"
                >
                  <RefreshCw size={14} className={loading ? 'omp-spin' : undefined} />
                </button>
                <button
                  type="button"
                  className="settings-icon-btn"
                  onClick={onClose}
                  aria-label="关闭工作台"
                >
                  <X size={16} />
                </button>
              </div>
            </header>

            <div className={`agent-wb-body ${activeTab === 'context' ? 'is-explorer' : ''}`}>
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

              {error && (
                <div className="s-toast is-error">
                  <span>Pi 透视接口暂不可用：{error}</span>
                  <button
                    type="button"
                    className="s-chip-btn"
                    onClick={() => void wbVM.refresh()}
                  >
                    重试
                  </button>
                </div>
              )}

              {/* ============================================================
                  VIEW 1: Pi 进程与思路 (Observatory)
                 ============================================================ */}
              {activeTab === 'process' && (
                <>
                  {/* 4-Tile KPI Telemetry Strip */}
                  <div className="agent-wb-kpi-grid">
                    <div className="agent-wb-kpi-card">
                      <div className="agent-wb-kpi-label">Pi 会话状态</div>
                      <div className="agent-wb-kpi-value-row">
                        <span
                          className={`agent-wb-kpi-dot ${processInfo?.sessionActive ? 'is-online' : ''}`}
                        />
                        <span className="agent-wb-kpi-value">
                          {processInfo?.sessionActive ? 'Pi 常驻' : '冷待命'}
                        </span>
                      </div>
                      <div className="agent-wb-kpi-sub omp-mono">
                        {processInfo?.sessionId
                          ? `sid: ${processInfo.sessionId.slice(0, 14)}`
                          : '首次触发自动唤醒'}
                      </div>
                    </div>

                    <div className="agent-wb-kpi-card">
                      <div className="agent-wb-kpi-label">当前模型 &amp; Thinking</div>
                      <div
                        className="agent-wb-kpi-value omp-mono is-trunc"
                        title={processInfo?.model || agent.llmConfig.model}
                      >
                        {processInfo?.model || agent.llmConfig.model || 'demo'}
                      </div>
                      <div className="agent-wb-kpi-sub">
                        Thinking:{' '}
                        <span className="omp-mono">
                          {processInfo?.thinkingLevel || agent.llmConfig.reasoningEffort || 'default'}
                        </span>
                      </div>
                    </div>

                    <div className="agent-wb-kpi-card">
                      <div className="agent-wb-kpi-label">上下文、缓存与开销</div>
                      <div className="agent-wb-kpi-value tabular">
                        {agent.telemetry
                          ? `${formatTokensCompact(agent.telemetry.contextTokens)}${
                              agent.telemetry.contextWindow
                                ? ` / ${formatTokensCompact(agent.telemetry.contextWindow)}`
                                : ''
                            } · ${formatUsdCost(agent.telemetry.totals.costUsd)}`
                          : processInfo
                            ? `${processInfo.totalEntries} 条 · ~${formatTokenCount(processInfo.estimatedContextTokens)}`
                            : '—'}
                      </div>
                      <div className="agent-wb-kpi-sub tabular">
                        {agent.telemetry
                          ? `缓存命中 ${
                              agent.telemetry.totals.cacheHitRate !== null
                                ? `${agent.telemetry.totals.cacheHitRate.toFixed(1)}%`
                                : '—'
                            } · 压缩 ${agent.telemetry.compactionCount} 次 · ${formatTokensCompact(agent.telemetry.totals.totalTokens)} tok`
                          : processInfo
                            ? `压缩 ${processInfo.compactionCount} 次 · 累计 ${formatTokenCount(processInfo.usageSummary.input)} in / ${formatTokenCount(processInfo.usageSummary.output)} out`
                            : '等待会话数据'}
                      </div>
                    </div>

                    <div className="agent-wb-kpi-card">
                      <div className="agent-wb-kpi-label">沙箱路径 (cwd)</div>
                      <div
                        className="agent-wb-kpi-value omp-mono is-trunc"
                        title={processInfo?.cwd || `players/${agent.id}/`}
                      >
                        {processInfo?.cwd
                          ? processInfo.cwd.split('/').slice(-2).join('/')
                          : `players/${agent.id}`}
                      </div>
                      <div className="agent-wb-kpi-sub">
                        <button
                          type="button"
                          className="agent-wb-inline-copy"
                          onClick={() =>
                            handleCopyText(
                              processInfo?.cwd || `players/${agent.id}/`,
                              '沙箱路径'
                            )
                          }
                        >
                          <Copy size={11} /> 复制完整路径
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Firewall Notice */}
                  {inspection?.firewallBlocked && (
                    <div className="agent-wb-firewall-card">
                      <div className="agent-wb-firewall-icon">
                        <ShieldAlert size={18} />
                      </div>
                      <div className="agent-wb-firewall-body">
                        <div className="agent-wb-firewall-title">
                          信息防火墙已激活 · 正在防剧透保护 KP 幕后思路
                        </div>
                        <div className="agent-wb-firewall-desc">
                          当前为「人类 PL」视角，KP 的思维链（CoT）、L4 秘密检定与私有工作区已被后端隔离拦截。切换视角即可实时透视全部内部进程。
                        </div>
                      </div>
                      <div className="agent-wb-firewall-actions">
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() => onChangeRole('human_kp')}
                        >
                          <Eye size={12} /> 切至人类 KP
                        </button>
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() => onChangeRole('spectator')}
                        >
                          切至观战
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Live Streaming Radar Panel */}
                  {showLiveRadar && !inspection?.firewallBlocked && (
                    <div className={`agent-wb-radar ${isAgentStreaming ? 'is-streaming' : ''}`}>
                      <div className="agent-wb-radar-head">
                        <div className="agent-wb-radar-title">
                          <Radio size={14} className={isAgentStreaming ? 'agent-wb-radar-pulse' : ''} />
                          <span>{isAgentStreaming ? '实时思维与工具雷达 · STREAMING' : '最近一轮实时轨迹'}</span>
                        </div>
                        <div className="agent-wb-radar-badges">
                          {mergedLive.activeToolName && (
                            <span className="trace-tool-pill is-live">
                              <Wrench size={11} /> 正在调用 {mergedLive.activeToolName}
                            </span>
                          )}
                          <span className="s-status-pill tabular">
                            {mergedLive.events.length} live events
                          </span>
                        </div>
                      </div>

                      {mergedLive.thinkingText && (
                        <div className="agent-wb-radar-block is-thinking">
                          <div className="agent-wb-radar-block-label">
                            <Brain size={12} /> 实时 CoT 思路流
                          </div>
                          <pre className="agent-wb-radar-pre">{mergedLive.thinkingText}</pre>
                        </div>
                      )}

                      {mergedLive.draftText && (
                        <div className="agent-wb-radar-block is-draft">
                          <div className="agent-wb-radar-block-label">
                            <Sparkles size={12} /> 草稿输出流
                          </div>
                          <pre className="agent-wb-radar-pre">{mergedLive.draftText}</pre>
                        </div>
                      )}

                      {mergedLive.events.length > 0 && (
                        <div className="agent-wb-radar-ticker">
                          {mergedLive.events.slice(-6).map((ev) => (
                            <div
                              key={ev.id}
                              className={`agent-wb-ticker-row ${ev.isError ? 'is-error' : ''}`}
                            >
                              <span className="agent-wb-ticker-time tabular">
                                {formatClock(ev.timestamp)}
                              </span>
                              <span className={`agent-wb-ticker-kind is-${ev.kind}`}>
                                {ev.kind}
                              </span>
                              <span className="agent-wb-ticker-msg">
                                {ev.toolName ? `[${ev.toolName}] ` : ''}
                                {ev.summary}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Trace Filter Toolbar */}
                  {!inspection?.firewallBlocked && (
                    <div className="trace-toolbar">
                      <div className="trace-filter-pills" role="tablist">
                        {(
                          [
                            ['all', '全部', timelineCounts.all],
                            ['thinking', '思路 Thinking', timelineCounts.thinking],
                            ['tools', '工具 Trace', timelineCounts.tools],
                            ['triggers', '触发消息', timelineCounts.triggers],
                          ] as const
                        ).map(([id, label, count]) => (
                          <button
                            key={id}
                            type="button"
                            role="tab"
                            aria-selected={timelineFilter === id}
                            className={`trace-filter-btn ${timelineFilter === id ? 'is-active' : ''}`}
                            onClick={() => setTimelineFilter(id)}
                          >
                            <span>{label}</span>
                            <span className="trace-filter-count tabular">{count}</span>
                          </button>
                        ))}
                      </div>

                      <div className="trace-toolbar-right">
                        <div className="trace-search-wrap">
                          <Search size={12} className="trace-search-icon" />
                          <input
                            type="text"
                            className="trace-search-input"
                            placeholder="搜索思路、工具或参数…"
                            value={timelineSearch}
                            onChange={(e) => setTimelineSearch(e.target.value)}
                          />
                          {timelineSearch && (
                            <button
                              type="button"
                              className="omp-picker-clear-btn"
                              onClick={() => setTimelineSearch('')}
                              aria-label="清除筛选"
                            >
                              <X size={11} />
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() => {
                            const next = expandAllThinking === true ? false : true;
                            setExpandAllThinking(next);
                            setToggledCards({});
                          }}
                        >
                          {expandAllThinking === true ? '折叠全部思路' : '展开全部思路'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Timeline Feed */}
                  {!inspection?.firewallBlocked && (
                    <div className="trace-timeline">
                      {loading && !inspection ? (
                        <div className="trace-empty">
                          <RefreshCw size={16} className="omp-spin" />
                          <span>正在读取 Pi 会话轨迹与工具调用日志…</span>
                        </div>
                      ) : filteredTimeline.length === 0 ? (
                        <div className="trace-empty">
                          <Brain size={18} />
                          <span>
                            {rawTimeline.length === 0
                              ? agent.kind === 'human_pl'
                                ? '人类玩家不运行后台 Pi Agent 会话。可切换到 KP 或 AI 玩家查看实时思维链与工具调用。'
                                : '尚无已记录的 Pi 轨迹条目。在桌边发言或唤醒该 Agent 后将实时呈现。'
                              : '当前筛选条件下没有匹配的轨迹条目。'}
                          </span>
                        </div>
                      ) : (
                        filteredTimeline.map((item) => {
                          const expanded = isCardExpanded(item);
                          if (item.kind === 'thinking') {
                            return (
                              <article key={item.id} className="trace-card is-thinking">
                                <button
                                  type="button"
                                  className="trace-card-head is-clickable"
                                  onClick={() => toggleCard(item.id, expanded)}
                                >
                                  <span className="trace-card-head-left">
                                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                    <Brain size={13} className="trace-icon-thinking" />
                                    <span className="trace-card-title">
                                      {item.title || '偷窥思路 · Chain of Thought'}
                                    </span>
                                    {item.model && (
                                      <span className="trace-meta-pill omp-mono">{item.model}</span>
                                    )}
                                  </span>
                                  <span className="trace-time tabular">
                                    {formatClock(item.timestamp)}
                                  </span>
                                </button>
                                {expanded && (
                                  <div className="trace-card-body">
                                    <pre className="trace-thinking-pre">
                                      {item.thinking || item.text || '（空思维链）'}
                                    </pre>
                                  </div>
                                )}
                              </article>
                            );
                          }

                          if (item.kind === 'tool_call') {
                            const formattedArgs = prettyJsonText(item.toolArgs);
                            const isLongArgs = formattedArgs.length > 360;
                            const showFullArgs = !isLongArgs || expanded;
                            return (
                              <article key={item.id} className="trace-card is-tool-call">
                                <div className="trace-card-head">
                                  <span className="trace-card-head-left">
                                    <Terminal size={13} className="trace-icon-tool" />
                                    <span className="trace-tool-pill">
                                      {item.toolName || 'tool_call'}
                                    </span>
                                    <span className="trace-card-title">{item.title}</span>
                                  </span>
                                  <span className="trace-card-head-right">
                                    {isLongArgs && (
                                      <button
                                        type="button"
                                        className="trace-expand-link"
                                        onClick={() => toggleCard(item.id, expanded)}
                                      >
                                        {expanded ? '收起参数' : '展开完整参数'}
                                      </button>
                                    )}
                                    <span className="trace-time tabular">
                                      {formatClock(item.timestamp)}
                                    </span>
                                  </span>
                                </div>
                                {formattedArgs && (
                                  <div className="trace-card-body">
                                    <pre className="trace-code-pre">
                                      {showFullArgs
                                        ? formattedArgs
                                        : `${formattedArgs.slice(0, 360)}\n…`}
                                    </pre>
                                  </div>
                                )}
                              </article>
                            );
                          }

                          if (item.kind === 'tool_result') {
                            const resText = (item.toolResultText || item.text || '').trim();
                            const isLong = resText.length > 320;
                            const showFull = !isLong || expanded;
                            return (
                              <article
                                key={item.id}
                                className={`trace-card is-tool-result ${item.isError ? 'is-error' : ''}`}
                              >
                                <div className="trace-card-head">
                                  <span className="trace-card-head-left">
                                    <Wrench size={13} className={item.isError ? 'trace-icon-err' : 'trace-icon-result'} />
                                    <span className={`trace-tool-pill ${item.isError ? 'is-error' : 'is-result'}`}>
                                      {item.toolName || 'tool_result'}
                                    </span>
                                    <span className={`trace-status-tag ${item.isError ? 'is-error' : 'is-ok'}`}>
                                      {item.isError ? 'ERROR' : 'OK'}
                                    </span>
                                    <span className="trace-card-title">{item.title}</span>
                                  </span>
                                  <span className="trace-card-head-right">
                                    {isLong && (
                                      <button
                                        type="button"
                                        className="trace-expand-link"
                                        onClick={() => toggleCard(item.id, expanded)}
                                      >
                                        {expanded ? '收起结果' : '展开全部'}
                                      </button>
                                    )}
                                    <span className="trace-time tabular">
                                      {formatClock(item.timestamp)}
                                    </span>
                                  </span>
                                </div>
                                {resText && (
                                  <div className="trace-card-body">
                                    <pre className="trace-code-pre">
                                      {showFull ? resText : `${resText.slice(0, 320)}…`}
                                    </pre>
                                  </div>
                                )}
                              </article>
                            );
                          }

                          if (item.kind === 'trigger') {
                            return (
                              <article key={item.id} className="trace-card is-trigger">
                                <div className="trace-card-head">
                                  <span className="trace-card-head-left">
                                    <Radio size={13} className="trace-icon-trigger" />
                                    {item.channelName && (
                                      <span className="trace-channel-pill">{item.channelName}</span>
                                    )}
                                    <span className="trace-card-title">{item.title}</span>
                                  </span>
                                  <span className="trace-time tabular">
                                    {formatClock(item.timestamp)}
                                  </span>
                                </div>
                                {item.text && (
                                  <div className="trace-card-body">
                                    <div className="trace-prose">{item.text}</div>
                                  </div>
                                )}
                              </article>
                            );
                          }

                          if (item.kind === 'assistant') {
                            const hasInlineThinking = Boolean(item.thinking && item.thinking.trim());
                            return (
                              <article key={item.id} className="trace-card is-assistant">
                                <div className="trace-card-head">
                                  <span className="trace-card-head-left">
                                    <Sparkles size={13} className="trace-icon-assistant" />
                                    <span className="trace-card-title">
                                      {item.title || 'Assistant 回复'}
                                    </span>
                                    {item.model && (
                                      <span className="trace-meta-pill omp-mono">{item.model}</span>
                                    )}
                                    {item.stopReason && (
                                      <span className="trace-meta-pill">{item.stopReason}</span>
                                    )}
                                  </span>
                                  <span className="trace-card-head-right">
                                    {item.usage && (
                                      <span className="trace-usage-pills tabular">
                                        {item.usage.input !== undefined && (
                                          <span>in {formatTokenCount(item.usage.input)}</span>
                                        )}
                                        {item.usage.output !== undefined && (
                                          <span>out {formatTokenCount(item.usage.output)}</span>
                                        )}
                                        {item.usage.cacheRead ? (
                                          <span className="is-cache">
                                            cache {formatTokenCount(item.usage.cacheRead)}
                                          </span>
                                        ) : null}
                                      </span>
                                    )}
                                    <span className="trace-time tabular">
                                      {formatClock(item.timestamp)}
                                    </span>
                                  </span>
                                </div>

                                {hasInlineThinking && (
                                  <div className="trace-inline-thinking">
                                    <button
                                      type="button"
                                      className="trace-inline-thinking-toggle"
                                      onClick={() => toggleCard(item.id, expanded)}
                                    >
                                      {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                      <Brain size={12} />
                                      <span>内嵌思考过程（{item.thinking!.length} 字）</span>
                                    </button>
                                    {expanded && (
                                      <pre className="trace-thinking-pre">{item.thinking}</pre>
                                    )}
                                  </div>
                                )}

                                {item.text && (
                                  <div className="trace-card-body">
                                    <div className="trace-prose">{item.text}</div>
                                  </div>
                                )}
                              </article>
                            );
                          }

                          return (
                            <article key={item.id} className="trace-card is-system">
                              <div className="trace-card-head">
                                <span className="trace-card-head-left">
                                  <Layers size={13} />
                                  <span className="trace-meta-pill">{item.kind}</span>
                                  <span className="trace-card-title">{item.title}</span>
                                </span>
                                <span className="trace-time tabular">
                                  {formatClock(item.timestamp)}
                                </span>
                              </div>
                              {item.text && (
                                <div className="trace-card-body">
                                  <div className="trace-prose">{item.text}</div>
                                </div>
                              )}
                            </article>
                          );
                        })
                      )}
                    </div>
                  )}
                </>
              )}

              {/* ============================================================
                  VIEW 2: 模型与参数 (Model & Protocol Knobs)
                 ============================================================ */}
              {activeTab === 'model' && (
                <>
                  {/* Runtime Mode Switcher (Follow Global / LLM API / ACP / Pi CLI) */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">运行模式（Agent Runtime Mode）</h4>
                    </div>
                    <div className="s-card">
                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">该成员的推理接入方式</div>
                          <div className="s-row-desc">
                            选择「ACP 智能体」可为本角色单独挂载外部 ACP CLI（留空则继承项目全局 ACP 命令）。
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <SegmentedControl<AgentLLMConfig['mode']>
                            value={llm.mode || 'demo'}
                            onChange={(nextMode) => setLlm({ ...llm, mode: nextMode })}
                            options={[
                              { value: 'demo', label: '跟随全局' },
                              { value: 'openai_live', label: 'LLM API' },
                              { value: 'acp_live', label: 'ACP 智能体' },
                              { value: 'pi_cli_live', label: 'Pi CLI' },
                            ]}
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Hero Current Model Card */}
                  <div className="agent-wb-model-hero">
                    <div className="agent-wb-model-hero-left">
                      <span className="agent-wb-hero-monogram">
                        {llm.mode === 'acp_live'
                          ? 'AC'
                          : deriveEndpointMonogram(llm.api, llm.baseUrl, llm.model)}
                      </span>
                      <div className="agent-wb-hero-info">
                        <div className="agent-wb-hero-label">
                          {llm.mode === 'acp_live'
                            ? '当前 ACP 智能体 · Agent Client Protocol'
                            : '当前主推理模型 · Primary Model'}
                        </div>
                        <div className="agent-wb-hero-model omp-mono">
                          {llm.mode === 'acp_live'
                            ? llm.model || 'ACP 智能体默认模型'
                            : llm.model || '未选择模型'}
                        </div>
                        <div className="agent-wb-hero-sub">
                          {llm.mode === 'acp_live' ? (
                            <>
                              <span className="s-proto-pill is-openai-responses">ACP</span>
                              <span className="omp-mono">
                                {llm.acpCommand?.trim()
                                  ? `${llm.acpCommand} ${(llm.acpArgs || []).join(' ')}`.trim()
                                  : '继承项目全局 ACP 命令'}
                              </span>
                            </>
                          ) : (
                            <>
                              <span
                                className={`s-proto-pill is-${normalizeModelProtocol(llm.api)}`}
                                title={PROTOCOL_LABELS[normalizeModelProtocol(llm.api)].full}
                              >
                                {protocolPillLabel(llm.api)}
                              </span>
                              <span className="omp-mono">{llm.baseUrl || '未配置端点'}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="agent-wb-model-hero-actions">
                      {llm.mode === 'acp_live' ? (
                        <button
                          type="button"
                          className="omp-btn-primary"
                          disabled={agentAcpProbing}
                          onClick={() => void handleProbeAgentAcp()}
                        >
                          <Terminal size={14} />
                          <span>{agentAcpProbing ? '探测中…' : '探测 ACP'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="omp-btn-primary"
                          onClick={() => setPickerTarget('primary')}
                        >
                          <Sparkles size={14} />
                          <span>选择模型</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Per-Agent ACP Override Card */}
                  {llm.mode === 'acp_live' && (
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">ACP 专属命令、模式与模型覆写</h4>
                      </div>
                      <div className="s-card">
                        <div className="s-row is-stack">
                          <div className="agent-wb-knob-grid">
                            <div className="field-group">
                              <label className="field-label">ACP 启动命令（留空继承全局）</label>
                              <input
                                className="s-input is-mono"
                                style={{ maxWidth: 'none', width: '100%' }}
                                placeholder="例如：omp（留空继承全局）"
                                value={llm.acpCommand || ''}
                                onChange={(e) =>
                                  setLlm({ ...llm, acpCommand: e.target.value || undefined })
                                }
                              />
                            </div>
                            <div className="field-group">
                              <label className="field-label">启动参数（空格分隔）</label>
                              <input
                                className="s-input is-mono"
                                style={{ maxWidth: 'none', width: '100%' }}
                                placeholder="--mode=acp"
                                value={agentAcpArgsText}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setAgentAcpArgsText(raw);
                                  const parsed = raw
                                    .split(/[\s,]+/)
                                    .map((s) => s.trim())
                                    .filter(Boolean);
                                  setLlm({
                                    ...llm,
                                    acpArgs: parsed.length > 0 ? parsed : undefined,
                                  });
                                }}
                              />
                            </div>
                            <div className="field-group">
                              <label className="field-label">ACP 模型 ID（可选）</label>
                              <input
                                className="s-input is-mono"
                                style={{ maxWidth: 'none', width: '100%' }}
                                placeholder="留空使用 ACP 默认模型"
                                value={llm.model}
                                onChange={(e) => setLlm({ ...llm, model: e.target.value })}
                              />
                            </div>
                            <div className="field-group">
                              <label className="field-label">ACP 会话模式 (modeId，可选)</label>
                              {agentAcpProbe?.ok && agentAcpProbe.modes.length > 0 ? (
                                <select
                                  className="s-select"
                                  style={{ maxWidth: 'none', width: '100%' }}
                                  value={llm.acpModeId || ''}
                                  onChange={(e) =>
                                    setLlm({ ...llm, acpModeId: e.target.value || undefined })
                                  }
                                >
                                  <option value="">默认模式</option>
                                  {agentAcpProbe.modes.map((m) => (
                                    <option key={m.value} value={m.value}>
                                      {m.name ? `${m.name} (${m.value})` : m.value}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  className="s-input is-mono"
                                  style={{ maxWidth: 'none', width: '100%' }}
                                  placeholder="留空默认"
                                  value={llm.acpModeId || ''}
                                  onChange={(e) =>
                                    setLlm({ ...llm, acpModeId: e.target.value || undefined })
                                  }
                                />
                              )}
                            </div>
                          </div>

                          {agentAcpProbe?.ok && agentAcpProbe.models.length > 0 && (
                            <div style={{ marginTop: 10 }}>
                              <div className="s-row-desc" style={{ marginBottom: 6 }}>
                                探测到的 ACP 模型（点击填入）：
                              </div>
                              <div className="lg-skill-chips">
                                {agentAcpProbe.models.map((m) => (
                                  <button
                                    key={m.value}
                                    type="button"
                                    className={`lg-skill-chip ${llm.model === m.value ? 'is-active' : ''}`}
                                    onClick={() => setLlm({ ...llm, model: m.value })}
                                  >
                                    <span>{m.name || m.value}</span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Fallback Model Compact Card */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">专属备用模型（Fallback 故障自动降级）</h4>
                      {(llm.fallbackModel || llm.fallbackBaseUrl) && (
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() =>
                            setLlm({
                              ...llm,
                              fallbackApi: undefined,
                              fallbackBaseUrl: '',
                              fallbackApiKey: '',
                              fallbackModel: '',
                            })
                          }
                        >
                          清除覆写
                        </button>
                      )}
                    </div>
                    <div className="s-card">
                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-provider-title-line">
                            <span className="s-row-label omp-mono">
                              {llm.fallbackModel || '跟随项目全局备用模型'}
                            </span>
                            {(llm.fallbackModel || llm.fallbackBaseUrl) && (
                              <span
                                className={`s-proto-pill is-${normalizeModelProtocol(llm.fallbackApi)}`}
                                title={
                                  PROTOCOL_LABELS[normalizeModelProtocol(llm.fallbackApi)].full
                                }
                              >
                                {protocolPillLabel(llm.fallbackApi)}
                              </span>
                            )}
                          </div>
                          <div className="s-row-desc omp-mono">
                            {llm.fallbackBaseUrl ||
                              '主模型 5xx / 超时耗尽时自动无感切换至此备用节点继续当前回合'}
                          </div>
                        </div>
                        <div className="s-row-ctrl">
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

                  {/* Advanced Manual Protocol & Endpoint Override */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">协议与端点覆写</h4>
                    </div>
                    <div className="s-card">
                      <details className="agent-wb-advanced">
                        <summary className="s-details-summary">
                          高级：手动覆写协议、Base URL 与 API Key
                        </summary>
                        <div className="s-details-body">
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">主模型协议 (Protocol)</div>
                              <div className="s-row-desc">
                                {PROTOCOL_LABELS[normalizeModelProtocol(llm.api)].full}
                              </div>
                            </div>
                            <div className="s-row-ctrl">
                              <select
                                className="s-select"
                                value={normalizeModelProtocol(llm.api)}
                                onChange={(e) =>
                                  setLlm({ ...llm, api: e.target.value as ModelApiProtocol })
                                }
                              >
                                <option value="openai-completions">OpenAI Chat</option>
                                <option value="openai-responses">OpenAI Responses</option>
                                <option value="anthropic-messages">Anthropic Messages</option>
                              </select>
                            </div>
                          </div>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">主模型 Base URL</div>
                            </div>
                            <div className="s-row-ctrl">
                              <input
                                className="s-input is-mono"
                                placeholder="https://api.openai.com/v1"
                                value={llm.baseUrl}
                                onChange={(e) => setLlm({ ...llm, baseUrl: e.target.value })}
                              />
                            </div>
                          </div>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">主模型 Model ID</div>
                            </div>
                            <div className="s-row-ctrl">
                              <input
                                className="s-input is-mono"
                                value={llm.model}
                                onChange={(e) => setLlm({ ...llm, model: e.target.value })}
                              />
                            </div>
                          </div>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">主模型 API Key</div>
                            </div>
                            <div className="s-row-ctrl">
                              <input
                                className="s-input is-mono"
                                type="password"
                                value={llm.apiKey}
                                onChange={(e) => setLlm({ ...llm, apiKey: e.target.value })}
                              />
                            </div>
                          </div>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">备用模型协议 (Fallback Protocol)</div>
                            </div>
                            <div className="s-row-ctrl">
                              <select
                                className="s-select"
                                value={normalizeModelProtocol(llm.fallbackApi)}
                                onChange={(e) =>
                                  setLlm({
                                    ...llm,
                                    fallbackApi: e.target.value as ModelApiProtocol,
                                  })
                                }
                              >
                                <option value="openai-completions">OpenAI Chat</option>
                                <option value="openai-responses">OpenAI Responses</option>
                                <option value="anthropic-messages">Anthropic Messages</option>
                              </select>
                            </div>
                          </div>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">备用 Base URL</div>
                            </div>
                            <div className="s-row-ctrl">
                              <input
                                className="s-input is-mono"
                                placeholder="留空跟随项目全局"
                                value={llm.fallbackBaseUrl || ''}
                                onChange={(e) =>
                                  setLlm({ ...llm, fallbackBaseUrl: e.target.value })
                                }
                              />
                            </div>
                          </div>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">备用 Model ID</div>
                            </div>
                            <div className="s-row-ctrl">
                              <input
                                className="s-input is-mono"
                                placeholder="留空跟随项目全局"
                                value={llm.fallbackModel || ''}
                                onChange={(e) =>
                                  setLlm({ ...llm, fallbackModel: e.target.value })
                                }
                              />
                            </div>
                          </div>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">备用 API Key</div>
                            </div>
                            <div className="s-row-ctrl">
                              <input
                                className="s-input is-mono"
                                type="password"
                                placeholder="可选"
                                value={llm.fallbackApiKey || ''}
                                onChange={(e) =>
                                  setLlm({ ...llm, fallbackApiKey: e.target.value })
                                }
                              />
                            </div>
                          </div>
                        </div>
                      </details>
                    </div>
                  </div>

                  {/* Reasoning & Sampling Protocol Knobs */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">思维深度与采样旋钮</h4>
                    </div>
                    <div className="s-card">
                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">Temperature（创造性）</div>
                          <div className="s-row-desc">
                            KP 与推理型角色推荐 0.5–0.75，活跃戏精玩家可适当调高。
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <input
                            type="range"
                            min={0}
                            max={1.5}
                            step={0.05}
                            value={llm.temperature}
                            onChange={(e) =>
                              setLlm({ ...llm, temperature: Number(e.target.value) })
                            }
                            style={{ width: 110, accentColor: 'var(--accent)' }}
                            aria-label="Temperature"
                          />
                          <input
                            className="s-input is-num"
                            type="number"
                            min={0}
                            max={1.5}
                            step={0.05}
                            value={llm.temperature}
                            onChange={(e) =>
                              setLlm({ ...llm, temperature: Number(e.target.value) })
                            }
                          />
                        </div>
                      </div>

                      <div className="s-row is-stack">
                        <div className="s-row-info">
                          <div className="s-row-label">思考等级 (reasoning_effort)</div>
                          <div className="s-row-desc">
                            控制推理模型的 CoT 思考预算，后端不支持时自动兼容降级。
                          </div>
                        </div>
                        <SegmentedControl<NonNullable<LLMProtocolKnobs['reasoningEffort']>>
                          value={llm.reasoningEffort || 'default'}
                          onChange={(v) => setLlm({ ...llm, reasoningEffort: v })}
                          options={[
                            { value: 'default', label: '默认' },
                            { value: 'none', label: 'none' },
                            { value: 'minimal', label: 'minimal' },
                            { value: 'low', label: 'low' },
                            { value: 'medium', label: 'medium' },
                            { value: 'high', label: 'high' },
                          ]}
                        />
                      </div>

                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">思考模板开关 (enable_thinking)</div>
                          <div className="s-row-desc">
                            适用于支持 chat_template_kwargs.enable_thinking 的兼容端点。
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <SegmentedControl<NonNullable<LLMProtocolKnobs['enableThinking']>>
                            value={llm.enableThinking || 'default'}
                            onChange={(v) => setLlm({ ...llm, enableThinking: v })}
                            options={[
                              { value: 'default', label: '默认' },
                              { value: 'on', label: '开启' },
                              { value: 'off', label: '关闭' },
                            ]}
                          />
                        </div>
                      </div>

                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">输出详略 (verbosity)</div>
                          <div className="s-row-desc">控制生成文本的简明或展开程度。</div>
                        </div>
                        <div className="s-row-ctrl">
                          <SegmentedControl<NonNullable<LLMProtocolKnobs['verbosity']>>
                            value={llm.verbosity || 'default'}
                            onChange={(v) => setLlm({ ...llm, verbosity: v })}
                            options={[
                              { value: 'default', label: '默认' },
                              { value: 'low', label: 'low' },
                              { value: 'medium', label: 'medium' },
                              { value: 'high', label: 'high' },
                            ]}
                          />
                        </div>
                      </div>

                      <div className="s-row is-stack">
                        <div className="agent-wb-knob-grid">
                          <div className="field-group">
                            <label className="field-label">
                              单次输出上限 (max_tokens，留空=上游默认)
                            </label>
                            <input
                              className="s-input is-mono"
                              style={{ maxWidth: 'none', width: '100%' }}
                              type="number"
                              min={0}
                              step={1024}
                              placeholder="留空沿用上游模型默认（不传限制）"
                              value={llm.maxTokens ?? ''}
                              onChange={(e) =>
                                setLlm({
                                  ...llm,
                                  maxTokens:
                                    e.target.value !== '' ? Number(e.target.value) : undefined,
                                })
                              }
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">覆盖上下文历史条数（留空=不限制）</label>
                            <input
                              className="s-input is-mono"
                              style={{ maxWidth: 'none', width: '100%' }}
                              type="number"
                              min={0}
                              step={1}
                              placeholder="留空不限制（由上游模型窗口托管）"
                              value={llm.contextWindowMessages ?? ''}
                              onChange={(e) =>
                                setLlm({
                                  ...llm,
                                  contextWindowMessages:
                                    e.target.value !== '' ? Number(e.target.value) : undefined,
                                })
                              }
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">上下文字符预算 (max_chars，留空=上游默认)</label>
                            <input
                              className="s-input is-mono"
                              style={{ maxWidth: 'none', width: '100%' }}
                              type="number"
                              min={1000}
                              step={10000}
                              placeholder="留空沿用上游模型默认窗口，不裁剪"
                              value={llm.contextMaxChars ?? ''}
                              onChange={(e) =>
                                setLlm({
                                  ...llm,
                                  contextMaxChars: e.target.value
                                    ? Number(e.target.value)
                                    : undefined,
                                })
                              }
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">Top-P (top_p)</label>
                            <input
                              className="s-input is-mono"
                              style={{ maxWidth: 'none', width: '100%' }}
                              type="number"
                              min={0.05}
                              max={1}
                              step={0.05}
                              placeholder="默认不传 (如 0.9)"
                              value={llm.topP ?? ''}
                              onChange={(e) =>
                                setLlm({
                                  ...llm,
                                  topP: e.target.value ? Number(e.target.value) : undefined,
                                })
                              }
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">Presence Penalty</label>
                            <input
                              className="s-input is-mono"
                              style={{ maxWidth: 'none', width: '100%' }}
                              type="number"
                              min={-2}
                              max={2}
                              step={0.1}
                              placeholder="0"
                              value={llm.presencePenalty ?? ''}
                              onChange={(e) =>
                                setLlm({
                                  ...llm,
                                  presencePenalty:
                                    e.target.value !== '' ? Number(e.target.value) : undefined,
                                })
                              }
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">Frequency Penalty</label>
                            <input
                              className="s-input is-mono"
                              style={{ maxWidth: 'none', width: '100%' }}
                              type="number"
                              min={-2}
                              max={2}
                              step={0.1}
                              placeholder="0"
                              value={llm.frequencyPenalty ?? ''}
                              onChange={(e) =>
                                setLlm({
                                  ...llm,
                                  frequencyPenalty:
                                    e.target.value !== '' ? Number(e.target.value) : undefined,
                                })
                              }
                            />
                          </div>
                        </div>
                      </div>

                      <div className="s-row is-stack">
                        <div className="s-row-info">
                          <div className="s-row-label">
                            自定义协议透传参数（Extra Body JSON）
                          </div>
                          <div className="s-row-desc">
                            合并进请求体，例如 &#123;"min_p": 0.05, "repetition_penalty": 1.08&#125;。
                          </div>
                        </div>
                        <textarea
                          className="s-textarea"
                          style={{ minHeight: 72 }}
                          placeholder='{"min_p": 0.05}'
                          value={llm.extraBodyJson || ''}
                          onChange={(e) => setLlm({ ...llm, extraBodyJson: e.target.value })}
                        />
                        {extraBodyError && (
                          <span style={{ color: '#f5a3a3', fontSize: 12 }}>{extraBodyError}</span>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* ============================================================
                  VIEW 3: 上下文与文件 (2-Column IDE Context Explorer)
                 ============================================================ */}
              {activeTab === 'context' && (
                <div className="ctx-explorer">
                  {inspection?.firewallBlocked && (
                    <div className="agent-wb-firewall-card" style={{ marginBottom: 12 }}>
                      <div className="agent-wb-firewall-icon">
                        <ShieldAlert size={18} />
                      </div>
                      <div className="agent-wb-firewall-body">
                        <div className="agent-wb-firewall-title">
                          KP 私有上下文与工作区受防火墙保护
                        </div>
                        <div className="agent-wb-firewall-desc">
                          切换至「人类 KP」视角即可在线查看 KP 的编译后 System Prompt 并读写私有工作区文件。
                        </div>
                      </div>
                      <div className="agent-wb-firewall-actions">
                        <button
                          type="button"
                          className="s-chip-btn"
                          onClick={() => onChangeRole('human_kp')}
                        >
                          切至人类 KP
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="ctx-explorer-grid">
                    {/* Left File Tree */}
                    <aside className="ctx-tree">
                      <div className="ctx-newfile-bar">
                        <input
                          type="text"
                          className="ctx-newfile-input"
                          placeholder="新建工作区文件，如 clues.md"
                          value={newFileName}
                          onChange={(e) => setNewFileName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleCreateWorkspaceFile();
                            }
                          }}
                          disabled={Boolean(inspection?.firewallBlocked)}
                        />
                        <button
                          type="button"
                          className="ctx-newfile-btn"
                          disabled={
                            !newFileName.trim() || saving || Boolean(inspection?.firewallBlocked)
                          }
                          onClick={() => void handleCreateWorkspaceFile()}
                          title="在 players/<agentId>/workspace/ 下新建文件"
                        >
                          <FilePlus2 size={13} />
                        </button>
                      </div>

                      <div className="ctx-tree-list">
                        {CONTEXT_GROUPS.map((group) => {
                          const items = contextFiles.filter(
                            (f) => f.category === group.category
                          );
                          if (items.length === 0) return null;
                          return (
                            <div key={group.category} className="ctx-tree-group">
                              <div className="ctx-tree-group-label">{group.label}</div>
                              {items.map((file) => {
                                const isActive = activeContextFile?.path === file.path;
                                return (
                                  <button
                                    key={file.path}
                                    type="button"
                                    className={`ctx-tree-item ${isActive ? 'is-active' : ''}`}
                                    onClick={() => {
                                      setSelectedFilePath(file.path);
                                      setEditorContent(file.content);
                                      setEditorDirty(false);
                                    }}
                                    title={file.path}
                                  >
                                    <span className="ctx-tree-item-main">
                                      {file.editable ? (
                                        <FileCode2 size={13} />
                                      ) : (
                                        <Lock size={12} />
                                      )}
                                      <span className="ctx-tree-item-name">{file.label}</span>
                                    </span>
                                    <span className="ctx-tree-item-size tabular">
                                      {formatBytes(file.sizeBytes)}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })}

                        {contextFiles.length === 0 && (
                          <div className="ctx-tree-empty">
                            <FolderOpen size={16} />
                            <span>暂无可浏览的上下文文件</span>
                          </div>
                        )}
                      </div>
                    </aside>

                    {/* Right Viewer / Disk Editor */}
                    <div className="ctx-viewer">
                      {activeContextFile ? (
                        <>
                          <div className="ctx-viewer-header">
                            <div className="ctx-viewer-meta">
                              <span
                                className="ctx-viewer-path omp-mono"
                                title={activeContextFile.path}
                              >
                                {activeContextFile.path}
                              </span>
                              <span
                                className={`s-status-pill ${activeContextFile.editable ? 'is-ok' : ''}`}
                              >
                                {activeContextFile.loadingMode === 'stable_prefix'
                                  ? '稳定前缀 · 可编辑落盘'
                                  : activeContextFile.editable
                                    ? '按需读取 · 可编辑落盘'
                                    : '只读预览'}
                              </span>
                              <span className="ctx-viewer-size tabular">
                                {formatBytes(activeContextFile.sizeBytes)}
                              </span>
                              {editorDirty && (
                                <span className="s-status-pill is-accent">未保存</span>
                              )}
                            </div>

                            <div className="ctx-viewer-actions">
                              <button
                                type="button"
                                className="s-chip-btn"
                                onClick={() =>
                                  handleCopyText(
                                    activeContextFile.editable
                                      ? editorContent
                                      : activeContextFile.content,
                                    activeContextFile.label
                                  )
                                }
                              >
                                <Copy size={12} /> 复制
                              </button>
                              {activeContextFile.editable && (
                                <button
                                  type="button"
                                  className="settings-save-pill"
                                  disabled={saving || !editorDirty}
                                  onClick={() => void handleSaveContextFile()}
                                >
                                  <Save size={12} />
                                  <span>{saving ? '写入中…' : '保存到磁盘'}</span>
                                </button>
                              )}
                            </div>
                          </div>

                          {activeContextFile.editable ? (
                            <textarea
                              className="ctx-editor-textarea"
                              value={editorContent}
                              onChange={(e) => {
                                setEditorContent(e.target.value);
                                setEditorDirty(true);
                              }}
                              spellCheck={false}
                            />
                          ) : (
                            <pre className="ctx-readonly-pre">{activeContextFile.content}</pre>
                          )}
                        </>
                      ) : (
                        <div className="trace-empty">
                          <FileCode2 size={18} />
                          <span>从左侧选择一个上下文或工作区文件</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* ============================================================
                  VIEW 4: MCP · 工具 · 记忆 (Capabilities Matrix)
                 ============================================================ */}
              {activeTab === 'mcp' && (
                <>
                  {/* CodeMode & Bash Execution Sandbox Card */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">沙箱（CodeMode）与 Bash 终端执行策略</h4>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <span
                          className={`s-status-pill ${capabilities?.codemodeEnabled ? 'is-ok' : ''}`}
                        >
                          沙箱：
                          {capabilities
                            ? capabilities.codemodeEnabled
                              ? `开启 (${capabilities.codemodeMode})`
                              : '已关闭'
                            : '待读取'}
                        </span>
                        <span
                          className={`s-status-pill ${capabilities?.bashEnabled ? 'is-ok' : ''}`}
                        >
                          Bash：
                          {capabilities
                            ? capabilities.bashEnabled
                              ? '开启'
                              : '已关闭'
                            : '待读取'}
                        </span>
                      </div>
                    </div>
                    <div className="s-card">
                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">该 Agent 的 CodeMode 沙箱覆写</div>
                          <div className="s-row-desc">
                            决定该成员是否可在 QuickJS-WASI 沙盒内编写脚本批量编排工具与调用 MCP。
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <SegmentedControl<'inherit' | 'on' | 'off'>
                            value={codemodeOverride}
                            onChange={setCodemodeOverride}
                            options={[
                              { value: 'inherit', label: '跟随全局' },
                              { value: 'on', label: '强制开启' },
                              { value: 'off', label: '单独关闭' },
                            ]}
                          />
                        </div>
                      </div>
                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">该 Agent 的 Bash 终端权限覆写</div>
                          <div className="s-row-desc">
                            即使全局关闭 Bash，也可仅对此 Agent 单独启用（仍受宿主机凭据、SQLite 与跨角色防火墙约束）。
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <SegmentedControl<'inherit' | 'on' | 'off'>
                            value={bashOverride}
                            onChange={setBashOverride}
                            options={[
                              { value: 'inherit', label: '跟随全局' },
                              { value: 'on', label: '强制开启' },
                              { value: 'off', label: '单独关闭' },
                            ]}
                          />
                        </div>
                      </div>
                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">沙箱内共享目录映射（素材库 &amp; 本地 LLMWiki）</div>
                          <div className="s-row-desc omp-mono">
                            素材库：{capabilities?.assetsUploadsDir || 'assets/uploads/'}（MCP 生图落盘或返回图像自动收录）
                            <br />
                            知识库：{capabilities?.llmwikiDir || 'llmwiki/'}（可读写 INDEX.md 与页面）
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <span className="s-status-pill is-ok">已挂载</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Layered MCP Servers Matrix */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">
                        分层 MCP 服务器矩阵（{enabledMcpCount}/{mcpCount} 已启用）
                      </h4>
                      <button
                        type="button"
                        className="s-chip-btn"
                        onClick={() => setShowRawMcpEditor((v) => !v)}
                      >
                        {showRawMcpEditor ? '收起私有 MCP JSON' : '+ 添加 / 编辑私有 MCP JSON'}
                      </button>
                    </div>

                    {capabilities && capabilities.mcpErrors.length > 0 && (
                      <div className="s-toast is-error">
                        <span>
                          <AlertTriangle
                            size={13}
                            style={{ verticalAlign: -2, marginRight: 6 }}
                          />
                          MCP 诊断异常：{capabilities.mcpErrors.join('；')}
                        </span>
                      </div>
                    )}

                    <div className="s-card">
                      {capabilities && capabilities.mcpServers.length > 0 ? (
                        capabilities.mcpServers.map((srv) => (
                          <div key={srv.name} className="s-row">
                            <div className="s-row-info">
                              <div className="mcp-server-title-row">
                                <span className="s-row-label omp-mono">{srv.name}</span>
                                <span className="mcp-badge is-source">{srv.source}</span>
                                <span className="mcp-badge is-transport">{srv.transport}</span>
                                <span className="mcp-badge is-exposure">{srv.exposure}</span>
                                {srv.override && (
                                  <span className="mcp-badge is-override">{srv.override}</span>
                                )}
                              </div>
                              {srv.target && (
                                <div className="s-row-desc omp-mono">{srv.target}</div>
                              )}
                            </div>
                            <div className="s-row-ctrl">
                              <ToggleSwitch
                                checked={srv.enabled}
                                disabled={togglingServer === srv.name}
                                ariaLabel={`切换 MCP ${srv.name}`}
                                onChange={async () => {
                                  setTogglingServer(srv.name);
                                  setToast(null);
                                  try {
                                    await wbVM.toggleGlobalMcpOverride(
                                      agent,
                                      srv.name,
                                      srv.enabled
                                    );
                                    setToast({
                                      text: `已对 ${agent.name} ${srv.enabled ? '关闭' : '启用'} MCP「${srv.name}」`,
                                    });
                                  } catch (err) {
                                    setToast({
                                      text: `切换 MCP 失败：${String(err)}`,
                                      isError: true,
                                    });
                                  } finally {
                                    setTogglingServer(null);
                                  }
                                }}
                              />
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="s-row">
                          <div className="s-row-info">
                            <div className="s-row-label">当前未挂载 MCP 服务器</div>
                            <div className="s-row-desc">
                              可在「项目设置 → CodeMode 与 MCP」配置全局 MCP，或点击右上角为 {agent.name} 添加私有 MCP。
                            </div>
                          </div>
                        </div>
                      )}

                      {showRawMcpEditor && (
                        <div className="s-row is-stack">
                          <div className="s-row-info">
                            <div className="s-row-label">
                              该 Agent 专属 MCP 覆写 JSON（profile.json → mcpServers）
                            </div>
                            <div className="s-row-desc">
                              支持新增私有 MCP，或用 &#123;"某全局名": &#123;"enabled": false&#125;&#125; 覆写全局策略。编辑后点击右上角「保存能力配置」。
                            </div>
                          </div>
                          <textarea
                            className="s-textarea"
                            style={{ minHeight: 112 }}
                            placeholder={'{\n  "my-tools": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"], "exposure": "codemode" }\n}'}
                            value={agentMcpJson}
                            onChange={(e) => {
                              setAgentMcpJson(e.target.value);
                              setAgentMcpErr('');
                            }}
                          />
                          {agentMcpErr && (
                            <span style={{ color: '#f5a3a3', fontSize: 12 }}>{agentMcpErr}</span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Grouped Active Tools Grid */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">
                        已挂载活跃工具清单（{activeToolCount} 个）
                      </h4>
                      {!processInfo?.sessionActive && (
                        <span className="s-status-pill">会话懒加载中，唤醒后上报完整列表</span>
                      )}
                    </div>
                    <div className="tools-grouped-grid">
                      {TOOL_GROUP_META.map((grp) => {
                        const list = capabilities?.toolsGrouped?.[grp.key] || [];
                        if (list.length === 0) return null;
                        return (
                          <div key={grp.key} className="tools-group-card">
                            <div className="tools-group-head">
                              <span className={`tools-group-dot is-${grp.tone}`} />
                              <span className="tools-group-title">{grp.label}</span>
                              <span className="tools-group-count tabular">{list.length}</span>
                            </div>
                            <div className="tools-chip-wrap">
                              {list.map((toolName) => (
                                <span
                                  key={toolName}
                                  className={`tool-chip is-${grp.tone} omp-mono`}
                                >
                                  {toolName}
                                </span>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                      {(!capabilities || activeToolCount === 0) && (
                        <div className="s-card" style={{ gridColumn: '1 / -1' }}>
                          <div className="s-row">
                            <div className="s-row-info">
                              <div className="s-row-label">暂无活跃工具上报</div>
                              <div className="s-row-desc">
                                Pi 会话处于冷待命状态时按需延迟装配工具；唤醒 {agent.name} 后点击刷新即可查看全部已注册工具。
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Hindsight 3-Tier Memory Banks & Pi Extensions / Skills */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">Hindsight 三层记忆分库与 Pi 扩展 / Skills</h4>
                    </div>
                    <div className="s-card">
                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">
                            <Database
                              size={13}
                              style={{ verticalAlign: -2, marginRight: 6, color: 'var(--bridge)' }}
                            />
                            Hindsight RAG 长期记忆
                          </div>
                          <div className="s-row-desc omp-mono">
                            {capabilities?.hindsightRag.enabled
                              ? `${capabilities.hindsightRag.baseUrl} · 私有库: ${capabilities.hindsightRag.privateBankId} · 公开库: ${capabilities.hindsightRag.publicBankId} (${capabilities.hindsightRag.publicAccess})`
                              : '未启用（可在「项目设置 → Hindsight RAG」开启全局三层隔离记忆）'}
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <span
                            className={`s-status-pill ${capabilities?.hindsightRag.enabled ? 'is-ok' : ''}`}
                          >
                            {capabilities?.hindsightRag.enabled ? '已隔离挂载' : '未启用'}
                          </span>
                        </div>
                      </div>

                      {capabilities &&
                        (capabilities.loadedExtensions.length > 0 ||
                          capabilities.loadedSkills.length > 0) && (
                          <div className="s-row is-stack">
                            <div className="s-row-label">当前已加载的 Pi Extensions &amp; Skills</div>
                            <div className="tools-chip-wrap">
                              {capabilities.loadedExtensions.map((ext) => (
                                <span key={`ext-${ext}`} className="tool-chip is-emerald omp-mono">
                                  ext: {ext}
                                </span>
                              ))}
                              {capabilities.loadedSkills.map((sk) => (
                                <span key={`sk-${sk}`} className="tool-chip is-ochre omp-mono">
                                  skill: {sk}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                      {capabilities && capabilities.extensionErrors.length > 0 && (
                        <div className="s-row">
                          <div className="s-row-info">
                            <div className="s-row-label" style={{ color: '#f5a3a3' }}>
                              扩展加载异常
                            </div>
                            <div className="s-row-desc">
                              {capabilities.extensionErrors.join('；')}
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="s-row is-stack">
                        <div className="s-row-info">
                          <div className="s-row-label">该 Agent 专属 Pi Extensions / Skills 路径</div>
                          <div className="s-row-desc">
                            每行一个本地路径、SKILL.md 目录或 npm:/git: 包名，点击右上角「保存能力配置」生效。
                          </div>
                        </div>
                        <textarea
                          className="s-textarea"
                          style={{ minHeight: 74 }}
                          placeholder=".pi/extensions/custom-tool.ts"
                          value={agentPluginsText}
                          onChange={(e) => setAgentPluginsText(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* ============================================================
                  VIEW 5: 角色名片与自改 (Profile & Autonomous Self-Edit)
                 ============================================================ */}
              {activeTab === 'profile' && (
                <>
                  <div
                    className="profile-banner"
                    style={{
                      borderLeftColor: accentColor,
                      background: 'rgba(24, 34, 30, 0.72)',
                      borderRadius: 12,
                    }}
                  >
                    <img
                      className="avatar-img avatar-lg"
                      src={avatarUrl}
                      alt={name}
                      style={{ borderColor: accentColor }}
                    />
                    <div className="stage-entry-main">
                      <div className="pc-stat-name" style={{ fontSize: 'var(--text-heading)' }}>
                        {name} · {titleBadge}
                      </div>
                      <div className="stage-speaker-meta">
                        操控人偶：{agent.boundPuppetName || '无（主持全局）'} · 落盘：players/
                        {agent.id}/profile.json
                      </div>
                      <div className="stage-speaker-meta">{bio || '暂无个性签名'}</div>
                    </div>
                  </div>

                  {agent.kind !== 'human_pl' && (
                    <div className="s-section">
                      <div className="s-section-head">
                        <h4 className="s-section-title">AI 自主改写权限（允许 TA 自己改自己）</h4>
                      </div>
                      <div className="s-card">
                        <div className="s-row">
                          <div className="s-row-info">
                            <div className="s-row-label">授予自主改写权限 (allowSelfEdit)</div>
                            <div className="s-row-desc">
                              允许「{agent.name}」在跑团中自主更新头衔、个性签名、头像与工作区笔记文件。
                            </div>
                          </div>
                          <div className="s-row-ctrl">
                            <ToggleSwitch
                              checked={allowSelfEdit}
                              ariaLabel="允许自主改写"
                              onChange={async (checked) => {
                                setAllowSelfEdit(checked);
                                await wbVM.saveAgentConfig(agent.id, { allowSelfEdit: checked });
                                setToast({
                                  text: checked ? '已授予自主改写权限' : '已关闭自主改写权限',
                                });
                              }}
                            />
                          </div>
                        </div>

                        <div className="s-row is-stack">
                          <div className="s-row-info">
                            <div className="s-row-label">立即触发自我改写</div>
                          </div>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <input
                              className="s-input"
                              style={{ flex: 1, maxWidth: 'none' }}
                              value={selfEditPrompt}
                              onChange={(e) => setSelfEditPrompt(e.target.value)}
                              placeholder={`给 ${agent.name} 一个提示（选填），例如：结合最新线索更新你的头衔与笔记`}
                            />
                            <button
                              type="button"
                              className="omp-btn-primary"
                              disabled={!allowSelfEdit || saving}
                              onClick={async () => {
                                setSaving(true);
                                setToast(null);
                                try {
                                  await wbVM.triggerSelfEdit(
                                    agent.id,
                                    selfEditPrompt.trim() || undefined
                                  );
                                  setSelfEditPrompt('');
                                  setToast({
                                    text: `${agent.name} 已自主完成自我改写并写入磁盘与审计日志`,
                                  });
                                } catch (err) {
                                  setToast({
                                    text: `自主改写失败：${String(err)}`,
                                    isError: true,
                                  });
                                } finally {
                                  setSaving(false);
                                }
                              }}
                            >
                              <Sparkles size={13} />
                              <span>{saving ? '自主改写中…' : '让 TA 自己改自己'}</span>
                            </button>
                          </div>

                          {agent.selfEditLogs.length > 0 && (
                            <div className="agent-wb-audit-list">
                              {agent.selfEditLogs.slice(0, 6).map((log) => (
                                <div key={log.id} className="agent-wb-audit-row tabular">
                                  <span className="agent-wb-audit-time">[{log.time}]</span>
                                  <span>{log.summary}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">名片装扮与身份信息</h4>
                    </div>
                    <div className="s-card">
                      <div className="s-row is-stack">
                        <div className="s-row-label">从素材库选择头像</div>
                        <div className="avatar-picker-row">
                          {assets.map((a) => (
                            <button
                              key={a.id}
                              type="button"
                              className={`avatar-pick-btn ${avatarUrl === a.url ? 'is-selected' : ''}`}
                              onClick={() => setAvatarUrl(a.url)}
                              title={a.name}
                            >
                              <img className="avatar-img avatar-md" src={a.url} alt={a.name} />
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="s-row is-stack">
                        <div className="agent-wb-knob-grid">
                          <div className="field-group">
                            <label className="field-label">玩家昵称</label>
                            <input
                              className="s-input"
                              style={{ maxWidth: 'none', width: '100%' }}
                              value={name}
                              onChange={(e) => setName(e.target.value)}
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">桌边头衔</label>
                            <input
                              className="s-input"
                              style={{ maxWidth: 'none', width: '100%' }}
                              value={titleBadge}
                              onChange={(e) => setTitleBadge(e.target.value)}
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">跑团人格定位</label>
                            <input
                              className="s-input"
                              style={{ maxWidth: 'none', width: '100%' }}
                              value={archetype}
                              onChange={(e) => setArchetype(e.target.value)}
                            />
                          </div>
                          <div className="field-group">
                            <label className="field-label">偏好骰子配色</label>
                            <input
                              className="s-input"
                              style={{ maxWidth: 'none', width: '100%' }}
                              value={diceColor}
                              onChange={(e) => setDiceColor(e.target.value)}
                            />
                          </div>
                        </div>
                      </div>

                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">名片主题色</div>
                        </div>
                        <div className="s-row-ctrl">
                          {ACCENT_PRESETS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => setAccentColor(c)}
                              aria-label={`选择主题色 ${c}`}
                              style={{
                                width: 22,
                                height: 22,
                                borderRadius: 6,
                                backgroundColor: c,
                                border:
                                  accentColor === c
                                    ? '2px solid #edf3ef'
                                    : '1px solid rgba(255,255,255,0.16)',
                              }}
                            >
                              {accentColor === c && (
                                <Check size={12} style={{ color: '#0c1210' }} />
                              )}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="s-row is-stack">
                        <div className="s-row-label">个性签名</div>
                        <textarea
                          className="s-textarea"
                          style={{
                            minHeight: 72,
                            fontFamily: 'var(--font-sans)',
                            fontSize: 13,
                          }}
                          value={bio}
                          onChange={(e) => setBio(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Portable Card+Memory Export & Device-Level Shared Vault Live Reference */}
                  <div className="s-section">
                    <div className="s-section-head">
                      <h4 className="s-section-title">人物卡与记忆导出 / 本机共享目录引用</h4>
                      {agent.sharedRef?.sharedId ? (
                        <span className="s-status-pill is-ok">
                          <Link2 size={11} style={{ marginRight: 4 }} />
                          共享引用：{agent.sharedRef.sharedId}
                        </span>
                      ) : (
                        <span className="s-status-pill">仅本团独立</span>
                      )}
                    </div>
                    <div className="s-card">
                      {agent.sharedRef?.sharedId && (
                        <div className="s-row">
                          <div className="s-row-info">
                            <div className="s-row-label">
                              已绑定跨团共享身份「{agent.sharedRef.sharedId}」
                            </div>
                            <div className="s-row-desc">
                              AGENTS.md、持久 Pi 会话（.pi-sessions：{agent.sharedRef.syncSession === false ? '本团独立' : '跨团实时共享'}）、专属表情包（{agent.sharedRef.syncStickers === false ? '仅本团' : '跨团实时共享'}）与 Hindsight 私有记忆库（tttrpge-shared-agent-{agent.sharedRef.sharedId}）将与其他引用该身份的战役实时共享。
                            </div>
                          </div>
                          <div className="s-row-ctrl">
                            <button
                              type="button"
                              className="s-chip-btn"
                              disabled={saving}
                              onClick={async () => {
                                setSaving(true);
                                try {
                                  await managementVM.updateAgentSharedRef(agent.id, null);
                                  await wbVM.loadInspection(agent.id, userRole);
                                  setToast({ text: `已解除「${agent.name}」的共享目录引用，转为本团独立副本` });
                                } catch (err) {
                                  setToast({ text: `解绑失败：${String(err)}`, isError: true });
                                } finally {
                                  setSaving(false);
                                }
                              }}
                            >
                              <Unlink size={12} /> 解除引用
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="s-row">
                        <div className="s-row-info">
                          <div className="s-row-label">导出便携人物卡与记忆包（.json）</div>
                          <div className="s-row-desc">
                            打包导出玩家设定、AGENTS.md、工作区笔记、绑定人偶卡（含 PUPPET.md）、最近会话摘要及 Hindsight 记忆（自动剥离 API 密钥）。
                          </div>
                        </div>
                        <div className="s-row-ctrl">
                          <button
                            type="button"
                            className="s-chip-btn"
                            disabled={saving}
                            onClick={async () => {
                              setSaving(true);
                              try {
                                const { bundle } = await managementVM.exportAgentBundle(
                                  agent.id,
                                  sharedIdDraft.trim() || undefined
                                );
                                const blob = new Blob([JSON.stringify(bundle, null, 2)], {
                                  type: 'application/json;charset=utf-8',
                                });
                                const url = URL.createObjectURL(blob);
                                const a = document.createElement('a');
                                a.href = url;
                                a.download = `${agent.name || agent.id}-agent-bundle.json`;
                                a.click();
                                URL.revokeObjectURL(url);
                                setToast({ text: `已导出「${agent.name}」人物卡与记忆包` });
                              } catch (err) {
                                setToast({ text: `导出失败：${String(err)}`, isError: true });
                              } finally {
                                setSaving(false);
                              }
                            }}
                          >
                            <Download size={12} /> 导出 JSON 包
                          </button>
                        </div>
                      </div>

                      <div className="s-row is-stack">
                        <div className="s-row-label">发布到本机共享目录（跨战役共享引用）</div>
                        <div className="s-row-desc">
                          将人物卡、AGENTS.md、工作区与记忆写入设备共享目录（可在「项目设置 → 存档、知识库与共享目录」指定目录路径）。
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <input
                            className="s-input"
                            style={{ minWidth: 180 }}
                            value={sharedIdDraft}
                            onChange={(e) => setSharedIdDraft(e.target.value)}
                            placeholder={`共享 ID（默认按「${agent.name}」生成）`}
                          />
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-secondary)' }}>
                            <input
                              type="checkbox"
                              checked={linkSharedOnPublish}
                              onChange={(e) => setLinkSharedOnPublish(e.target.checked)}
                            />
                            同时绑定为实时共享引用
                          </label>
                          <button
                            type="button"
                            className="s-chip-btn is-accent"
                            disabled={saving}
                            onClick={async () => {
                              setSaving(true);
                              try {
                                const res = await managementVM.publishAgentToSharedVault(agent.id, {
                                  sharedId: sharedIdDraft.trim() || undefined,
                                  linkAsSharedRef: linkSharedOnPublish,
                                });
                                setSharedIdDraft(res.sharedId);
                                await wbVM.loadInspection(agent.id, userRole);
                                setToast({
                                  text: `已发布至共享目录 ${res.agentDir}${linkSharedOnPublish ? '，并已绑定实时共享引用' : ''}`,
                                });
                              } catch (err) {
                                setToast({ text: `发布失败：${String(err)}`, isError: true });
                              } finally {
                                setSaving(false);
                              }
                            }}
                          >
                            <Share2 size={12} /> 发布到共享目录
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      </div>

      <ModelPickerModal
        open={pickerTarget !== null}
        title={
          pickerTarget === 'fallback'
            ? `为「${agent.name}」选择备用降级模型`
            : `为「${agent.name}」选择主推理模型`
        }
        currentModel={pickerTarget === 'fallback' ? llm.fallbackModel : llm.model}
        currentBaseUrl={pickerTarget === 'fallback' ? llm.fallbackBaseUrl : llm.baseUrl}
        allowFallbackAction={pickerTarget === 'primary'}
        onSelect={(m) => {
          if (pickerTarget === 'fallback') {
            handleApplyFallbackModel(m);
          } else {
            handleApplyPrimaryModel(m);
          }
        }}
        onSelectFallback={pickerTarget === 'primary' ? handleApplyFallbackModel : undefined}
        onClose={() => setPickerTarget(null)}
      />
    </>
  );
};
