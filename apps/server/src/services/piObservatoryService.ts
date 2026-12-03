import fs from 'node:fs';
import path from 'node:path';
import type { ProjectManager } from '../db/projectManager';
import { loadAgentStablePrefixFiles } from '../engine/contextFiles';
import { evaluateFsAccess } from '../engine/fsPolicy';
import type { PiSessionHub } from '../engine/piSessionHub';
import { findNewestPiSessionJsonl, resolveAgentPiSessionDir } from '../engine/sharedAgentVault';
import type {
  AgentContextFileItem,
  AgentPiInspection,
  AgentPiToolGroups,
  AgentTraceItem,
  CampaignSnapshot,
  PiAgentProfile,
} from '../types';

export interface PiObservatoryDeps {
  projects: ProjectManager;
  piHub: PiSessionHub;
}

const BUILTIN_TOOLS = new Set(['read', 'edit', 'write', 'ls', 'find', 'grep', 'bash']);
const TRPG_TOOLS = new Set([
  'post_table_message',
  'resolve_pending_check',
  'direct_puppet',
  'create_channel',
  'dispatch_widget_event',
  'search_my_history',
  'read_my_history',
]);

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… [已截断，原文共 ${text.length} 字符]`;
}

function safePrettyJson(val: unknown, maxChars: number): string {
  if (val === undefined) return '';
  if (typeof val === 'string') return truncateText(val, maxChars);
  try {
    return truncateText(JSON.stringify(val, null, 2), maxChars);
  } catch {
    return truncateText(String(val), maxChars);
  }
}

function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      parts.push(b.text);
    } else if (b.type === 'image') {
      parts.push('[image]');
    }
  }
  return parts.join('\n').trim();
}

function groupActiveTools(toolNames: string[]): AgentPiToolGroups {
  const groups: AgentPiToolGroups = {
    builtin: [],
    trpg: [],
    kp: [],
    hindsight: [],
    mcp: [],
    codemode: [],
    extension: [],
  };

  for (const name of toolNames) {
    if (BUILTIN_TOOLS.has(name)) {
      groups.builtin.push(name);
    } else if (TRPG_TOOLS.has(name)) {
      groups.trpg.push(name);
    } else if (name.startsWith('kp_')) {
      groups.kp.push(name);
    } else if (name.startsWith('hindsight_')) {
      groups.hindsight.push(name);
    } else if (name.startsWith('mcp__') || name === 'tool_search') {
      groups.mcp.push(name);
    } else if (name === 'codemode') {
      groups.codemode.push(name);
    } else {
      groups.extension.push(name);
    }
  }

  return groups;
}

function findNewestSessionFile(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile
): string | null {
  const resolved = resolveAgentPiSessionDir(projectDir, camp, agent);
  const newest = findNewestPiSessionJsonl(resolved.sessionDir);
  if (newest) return newest;
  if (resolved.isShared) {
    return findNewestPiSessionJsonl(path.join(projectDir, 'players', agent.id, '.pi-sessions'));
  }
  return null;
}

function resolveTriggerTitle(customType: string | undefined, details: Record<string, unknown>): string {
  switch (customType) {
    case 'trpg_table_message': {
      const ch =
        (typeof details.channelName === 'string' && details.channelName) ||
        (typeof details.channelId === 'string' && details.channelId) ||
        '频道';
      return `桌边消息 · ${ch}`;
    }
    case 'trpg_stage_event': {
      const sp = typeof details.speakerName === 'string' && details.speakerName ? ` · ${details.speakerName}` : '';
      return `舞台演出同步${sp}`;
    }
    case 'trpg_free_chat_wake':
      return '自由开麦唤醒';
    case 'trpg_cascade_wake':
      return '同桌接麦唤醒';
    case 'trpg_session_bootstrap':
      return '初始历史同步';
    case 'trpg_campaign_switch':
      return '跨团换桌同步';
    case 'trpg_compaction_history_hint':
      return '压缩后历史档案索引';
    default:
      return customType ? `自定义注入 · ${customType}` : '自定义消息注入';
  }
}

function buildBaselineToolsForColdAgent(
  agent: PiAgentProfile,
  codemodeEnabled: boolean,
  codemodeMode: 'on' | 'only',
  bashEnabled: boolean,
  hindsightEnabled: boolean
): string[] {
  if (agent.kind === 'human_pl') return [];
  if (codemodeEnabled && codemodeMode === 'only') return ['codemode'];

  const tools: string[] = [
    'read',
    'edit',
    'write',
    'ls',
    'find',
    'grep',
    ...(bashEnabled ? ['bash'] : []),
    'post_table_message',
    ...(agent.kind !== 'kp' ? ['resolve_pending_check'] : []),
    'direct_puppet',
    'create_channel',
    'dispatch_widget_event',
    'search_my_history',
    'read_my_history',
  ];
  if (agent.kind === 'kp') {
    tools.push('kp_narrate', 'kp_dice', 'kp_checkpoint');
  }
  if (hindsightEnabled) {
    tools.push('hindsight_recall', 'hindsight_retain', 'hindsight_reflect', 'hindsight_status');
  }
  if (codemodeEnabled) tools.push('codemode');
  tools.push('tool_search');
  return tools;
}

function makeContextFileItem(params: {
  relPath: string;
  label: string;
  category: AgentContextFileItem['category'];
  loadingMode?: AgentContextFileItem['loadingMode'];
  editable: boolean;
  rawContent: string;
  maxChars?: number;
}): AgentContextFileItem {
  const sizeBytes = Buffer.byteLength(params.rawContent, 'utf8');
  const maxChars = params.maxChars ?? 20000;
  const content =
    params.rawContent.length > maxChars
      ? `${params.rawContent.slice(0, maxChars)}\n\n… [已截断，完整文件共 ${sizeBytes} 字节]`
      : params.rawContent;
  return {
    path: params.relPath,
    label: params.label,
    category: params.category,
    ...(params.loadingMode ? { loadingMode: params.loadingMode } : {}),
    editable: params.editable,
    sizeBytes,
    content,
  };
}

function readFileSafely(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    if (!fs.statSync(filePath).isFile()) return null;
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

interface ParsedTranscript {
  sessionId: string | null;
  lastModel: string | null;
  lastThinkingLevel: string | null;
  totalEntries: number;
  compactionCount: number;
  estimatedContextTokens: number;
  usageSummary: { input: number; output: number; cacheRead: number };
  transcriptTools: string[];
  timeline: AgentTraceItem[];
}

function parseSessionTranscript(
  filePath: string,
  options: { includeTimeline: boolean; limit: number }
): ParsedTranscript {
  const empty: ParsedTranscript = {
    sessionId: null,
    lastModel: null,
    lastThinkingLevel: null,
    totalEntries: 0,
    compactionCount: 0,
    estimatedContextTokens: 0,
    usageSummary: { input: 0, output: 0, cacheRead: 0 },
    transcriptTools: [],
    timeline: [],
  };

  const raw = readFileSafely(filePath);
  if (!raw) return empty;

  const lines = raw.split('\n');
  let sessionId: string | null = null;
  let lastModel: string | null = null;
  let lastThinkingLevel: string | null = null;
  let totalEntries = 0;
  let compactionCount = 0;
  let totalChars = 0;
  let latestAssistantContextTokens: number | null = null;
  const usageSummary = { input: 0, output: 0, cacheRead: 0 };
  const toolSet = new Set<string>();
  const allTimeline: AgentTraceItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    totalEntries += 1;
    const type = typeof entry.type === 'string' ? entry.type : '';
    const entryId = typeof entry.id === 'string' && entry.id ? entry.id : `line-${i}`;
    const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : '';

    if (type === 'session') {
      if (typeof entry.id === 'string') sessionId = entry.id;
      continue;
    }

    if (type === 'model_change') {
      if (typeof entry.modelId === 'string' && entry.modelId) lastModel = entry.modelId;
      continue;
    }

    if (type === 'thinking_level_change') {
      if (typeof entry.thinkingLevel === 'string' && entry.thinkingLevel) {
        lastThinkingLevel = entry.thinkingLevel;
      }
      continue;
    }

    if (type === 'compaction') {
      compactionCount += 1;
      const summary = typeof entry.summary === 'string' ? entry.summary : '';
      totalChars += summary.length;
      if (options.includeTimeline) {
        allTimeline.push({
          id: entryId,
          timestamp,
          kind: 'compaction',
          title: '上下文自动压缩',
          text: truncateText(summary, 6000),
        });
      }
      continue;
    }

    if (type === 'custom_message') {
      const customType = typeof entry.customType === 'string' ? entry.customType : undefined;
      const details =
        entry.details && typeof entry.details === 'object'
          ? (entry.details as Record<string, unknown>)
          : {};
      const text = flattenContent(entry.content);
      totalChars += text.length;
      if (options.includeTimeline) {
        const channelName =
          (typeof details.channelName === 'string' && details.channelName) ||
          (typeof details.channelId === 'string' && details.channelId) ||
          undefined;
        allTimeline.push({
          id: entryId,
          timestamp,
          kind: 'trigger',
          title: resolveTriggerTitle(customType, details),
          customType,
          channelName,
          text: truncateText(text, 4000),
        });
      }
      continue;
    }

    if (type === 'message' && entry.message && typeof entry.message === 'object') {
      const msg = entry.message as Record<string, unknown>;
      const role = typeof msg.role === 'string' ? msg.role : '';

      if (role === 'system') {
        if (Array.isArray(msg.toolsAdded)) {
          for (const t of msg.toolsAdded) {
            if (t && typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string') {
              toolSet.add((t as { name: string }).name);
            }
          }
        }
        if (Array.isArray(msg.toolsRemoved)) {
          for (const t of msg.toolsRemoved) {
            if (t && typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string') {
              toolSet.delete((t as { name: string }).name);
            }
          }
        }
        continue;
      }

      if (role === 'assistant') {
        const model = typeof msg.model === 'string' ? msg.model : undefined;
        if (model) lastModel = model;
        const stopReason = typeof msg.stopReason === 'string' ? msg.stopReason : undefined;

        let usage: { input?: number; output?: number; cacheRead?: number } | undefined;
        if (msg.usage && typeof msg.usage === 'object') {
          const u = msg.usage as Record<string, unknown>;
          const inp = typeof u.input === 'number' && Number.isFinite(u.input) ? u.input : 0;
          const out = typeof u.output === 'number' && Number.isFinite(u.output) ? u.output : 0;
          const cr = typeof u.cacheRead === 'number' && Number.isFinite(u.cacheRead) ? u.cacheRead : 0;
          usageSummary.input += inp;
          usageSummary.output += out;
          usageSummary.cacheRead += cr;
          if (inp + cr > 0) latestAssistantContextTokens = inp + cr;
          usage = { input: inp, output: out, cacheRead: cr };
        }

        const contentArr = Array.isArray(msg.content) ? msg.content : [];
        const textParts: string[] = [];

        for (let bi = 0; bi < contentArr.length; bi++) {
          const block = contentArr[bi];
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;

          if (b.type === 'thinking' && typeof b.thinking === 'string') {
            const trimmed = b.thinking.trim();
            totalChars += trimmed.length;
            if (trimmed && options.includeTimeline) {
              allTimeline.push({
                id: `${entryId}-think-${bi}`,
                timestamp,
                kind: 'thinking',
                title: '模型思路 (Thinking)',
                model,
                thinking: truncateText(trimmed, 6000),
                usage,
              });
            }
          } else if (b.type === 'toolCall') {
            const toolName = typeof b.name === 'string' ? b.name : 'toolCall';
            const toolCallId = typeof b.id === 'string' ? b.id : undefined;
            const argsStr = safePrettyJson(b.arguments, 4000);
            totalChars += argsStr.length;
            if (options.includeTimeline) {
              allTimeline.push({
                id: `${entryId}-call-${bi}`,
                timestamp,
                kind: 'tool_call',
                title: toolName,
                model,
                toolName,
                toolCallId,
                toolArgs: argsStr,
              });
            }
          } else if (b.type === 'text' && typeof b.text === 'string') {
            const trimmed = b.text.trim();
            totalChars += trimmed.length;
            if (trimmed) textParts.push(trimmed);
          }
        }

        const combinedText = textParts.join('\n\n').trim();
        const errMsg = typeof msg.errorMessage === 'string' ? msg.errorMessage.trim() : '';
        if (options.includeTimeline && (combinedText || (stopReason === 'error' && errMsg))) {
          allTimeline.push({
            id: `${entryId}-text`,
            timestamp,
            kind: 'assistant',
            title: stopReason === 'error' ? '模型响应异常' : '模型文本输出',
            model,
            text: truncateText(combinedText || errMsg, 6000),
            isError: stopReason === 'error' ? true : undefined,
            usage,
            stopReason,
          });
        }
        continue;
      }

      if (role === 'toolResult') {
        const toolName = typeof msg.toolName === 'string' ? msg.toolName : 'toolResult';
        const toolCallId = typeof msg.toolCallId === 'string' ? msg.toolCallId : undefined;
        const resultText = flattenContent(msg.content);
        totalChars += resultText.length;
        if (options.includeTimeline) {
          allTimeline.push({
            id: entryId,
            timestamp,
            kind: 'tool_result',
            title: toolName,
            toolName,
            toolCallId,
            toolResultText: truncateText(resultText, 4000),
            isError: Boolean(msg.isError),
          });
        }
      }
    }
  }

  return {
    sessionId,
    lastModel,
    lastThinkingLevel,
    totalEntries,
    compactionCount,
    estimatedContextTokens: latestAssistantContextTokens ?? Math.round(totalChars / 3),
    usageSummary,
    transcriptTools: [...toolSet],
    timeline: options.includeTimeline ? allTimeline.slice(-options.limit) : [],
  };
}

function collectContextFiles(params: {
  projectDir: string;
  agent: PiAgentProfile;
  camp: CampaignSnapshot;
  compiledSystemPrompt: string;
  firewallBlocked: boolean;
}): AgentContextFileItem[] {
  const { projectDir, agent, camp, firewallBlocked, compiledSystemPrompt } = params;
  const items: AgentContextFileItem[] = [];

  // 1. Editable Stable-Prefix Markdown Context Files (pinned in System Prompt / <project_context>, never compacted!)
  if (!firewallBlocked) {
    const prefix = loadAgentStablePrefixFiles(projectDir, agent, camp);
    items.push(
      makeContextFileItem({
        relPath: prefix.systemPromptFile.relPath,
        label: prefix.systemPromptFile.label,
        category: 'stable_prefix',
        loadingMode: 'stable_prefix',
        editable: true,
        rawContent: prefix.systemPromptFile.content,
        maxChars: 24000,
      })
    );
    for (const f of prefix.agentsFiles) {
      items.push(
        makeContextFileItem({
          relPath: f.relPath,
          label: f.label,
          category: 'stable_prefix',
          loadingMode: 'stable_prefix',
          editable: true,
          rawContent: f.content,
          maxChars: 24000,
        })
      );
    }
  }

  // 2. Compiled full System Prompt preview (exact assembled prefix including <project_context>)
  items.push(
    makeContextFileItem({
      relPath: 'runtime/system-prompt.md',
      label: '编译后完整稳定前缀预览',
      category: 'system_prompt',
      loadingMode: 'runtime_preview',
      editable: false,
      rawContent: firewallBlocked
        ? '【角色防火墙已拦截】当前非 KP 视角，KP 的完整系统提示词、模组真相与私有工作区内容已隐藏。'
        : compiledSystemPrompt,
      maxChars: 36000,
    })
  );

  // 3. Always include profile.json
  const profileDiskPath = path.join(projectDir, 'players', agent.id, 'profile.json');
  const profileRaw = readFileSafely(profileDiskPath) ?? JSON.stringify(agent, null, 2);
  items.push(
    makeContextFileItem({
      relPath: `players/${agent.id}/profile.json`,
      label: '玩家配置 (profile.json)',
      category: 'profile',
      loadingMode: 'on_demand',
      editable: false,
      rawContent: profileRaw,
      maxChars: 12000,
    })
  );

  if (firewallBlocked) {
    return items;
  }

  // 4. Every file in players/<id>/workspace/* (dynamic on-demand reads, editable!)
  const wsDir = path.join(projectDir, 'players', agent.id, 'workspace');
  if (fs.existsSync(wsDir)) {
    const wsEntries: Array<{ rel: string; full: string }> = [];
    const walkWorkspace = (curr: string, prefix: string) => {
      for (const entry of fs
        .readdirSync(curr, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(curr, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walkWorkspace(full, rel);
        else if (entry.isFile()) wsEntries.push({ rel, full });
      }
    };
    try {
      walkWorkspace(wsDir, '');
    } catch {
      // ignore unreadable workspace dirs
    }
    for (const f of wsEntries) {
      const content = readFileSafely(f.full);
      if (content === null) continue;
      items.push(
        makeContextFileItem({
          relPath: `workspace/${f.rel}`,
          label: `工作区 · ${f.rel}`,
          category: 'workspace',
          loadingMode: 'on_demand',
          editable: true,
          rawContent: content,
          maxChars: 24000,
        })
      );
    }
  }

  // 4. Pi config files (.pi/mcp.json, players/<id>/.pi-agent/mcp.json, optional hindsight.json)
  const piConfigCandidates: Array<{ abs: string; rel: string; label: string }> = [
    {
      abs: path.join(projectDir, '.pi', 'mcp.json'),
      rel: '.pi/mcp.json',
      label: '项目 MCP 配置 (.pi/mcp.json)',
    },
    {
      abs: path.join(projectDir, 'players', agent.id, '.pi-agent', 'mcp.json'),
      rel: `players/${agent.id}/.pi-agent/mcp.json`,
      label: '实例 MCP 配置 (mcp.json)',
    },
    {
      abs: path.join(projectDir, 'players', agent.id, '.pi-agent', 'hindsight.json'),
      rel: `players/${agent.id}/.pi-agent/hindsight.json`,
      label: 'Hindsight RAG 配置 (hindsight.json)',
    },
  ];
  for (const cfg of piConfigCandidates) {
    const content = readFileSafely(cfg.abs);
    if (content === null) continue;
    items.push(
      makeContextFileItem({
        relPath: cfg.rel,
        label: cfg.label,
        category: 'pi_config',
        editable: false,
        rawContent: content,
        maxChars: 12000,
      })
    );
  }

  // 5. Role-projected readable project files (dynamically filtered by Host fsPolicy ACL!)
  const fsCtx = { projectDir, cwd: projectDir, camp, agent };
  const candidateCoreFiles: Array<{ rel: string; label: string; maxChars: number }> = [
    { rel: 'llmwiki/INDEX.md', label: '本地知识库索引 (llmwiki/INDEX.md)', maxChars: 12000 },
    { rel: 'handouts/rules.json', label: '规则手账 (handouts/rules.json)', maxChars: 8000 },
    { rel: 'map/zones.json', label: '迷雾地图 (map/zones.json)', maxChars: 8000 },
    ...(agent.kind !== 'kp' && agent.boundPuppetId
      ? [
          {
            rel: `puppets/${agent.boundPuppetId}/PUPPET.md`,
            label: `绑定人偶只读档案 (${agent.boundPuppetName || agent.boundPuppetId})`,
            maxChars: 8000,
          },
        ]
      : []),
  ];
  for (const f of candidateCoreFiles) {
    if (!evaluateFsAccess(fsCtx, 'read', f.rel).allowed) continue;
    const content = readFileSafely(path.join(projectDir, f.rel));
    if (content === null) continue;
    items.push(
      makeContextFileItem({
        relPath: f.rel,
        label: f.label,
        category: 'project_file',
        loadingMode: 'on_demand',
        editable: false,
        rawContent: content,
        maxChars: f.maxChars,
      })
    );
  }

  const addProjectedDirPreviews = (
    dirRel: string,
    labelPrefix: string,
    ext: string,
    maxFiles = 12
  ) => {
    const absDir = path.join(projectDir, dirRel);
    if (!fs.existsSync(absDir)) return;
    try {
      const files = fs
        .readdirSync(absDir)
        .filter((name) => name.endsWith(ext))
        .sort();
      let added = 0;
      for (const name of files) {
        if (added >= maxFiles) break;
        const rel = `${dirRel}/${name}`;
        if (!evaluateFsAccess(fsCtx, 'read', rel).allowed) continue;
        const content = readFileSafely(path.join(absDir, name));
        if (content === null) continue;
        items.push(
          makeContextFileItem({
            relPath: rel,
            label: `${labelPrefix} · ${name}`,
            category: 'project_file',
            loadingMode: 'on_demand',
            editable: false,
            rawContent: content,
            maxChars: 3200,
          })
        );
        added++;
      }
    } catch {
      // ignore
    }
  };

  addProjectedDirPreviews('lore', '世界书', '.json');
  addProjectedDirPreviews('quests', '任务卡', '.json');
  if (agent.kind === 'kp') {
    addProjectedDirPreviews('widgets', '动态画布组件', '.html', 8);
  }

  return items;
}

export class PiObservatoryService {
  private readonly projects: ProjectManager;
  private readonly piHub: PiSessionHub;

  constructor(deps: PiObservatoryDeps) {
    this.projects = deps.projects;
    this.piHub = deps.piHub;
  }

  inspectAgent(
    projectId: string,
    agentId: string,
    viewerRole?: string,
    limit = 80
  ): AgentPiInspection | null {
    const store = this.projects.getStore(projectId);
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return null;

    const projectDir = store.getProjectDir();
    const effectiveLimit = Math.max(1, Math.min(300, Number.isFinite(limit) ? Math.round(limit) : 80));
    const firewallBlocked = viewerRole !== 'human_kp' && agent.kind === 'kp';

    const runtime = this.piHub.getAgentRuntimeSnapshot(camp.id, agent.id);
    if (!runtime) return null;

    const resolvedSessionFile =
      (runtime.sessionFile && fs.existsSync(runtime.sessionFile) ? runtime.sessionFile : null) ||
      findNewestSessionFile(projectDir, camp, agent);

    const parsed = resolvedSessionFile
      ? parseSessionTranscript(resolvedSessionFile, {
          includeTimeline: !firewallBlocked,
          limit: effectiveLimit,
        })
      : {
          sessionId: null,
          lastModel: null,
          lastThinkingLevel: null,
          totalEntries: 0,
          compactionCount: 0,
          estimatedContextTokens: 0,
          usageSummary: { input: 0, output: 0, cacheRead: 0 },
          transcriptTools: [],
          timeline: [],
        };

    const effectiveActiveTools = runtime.sessionActive
      ? runtime.capabilities.activeTools
      : Array.from(
          new Set([
            ...buildBaselineToolsForColdAgent(
              agent,
              runtime.capabilities.codemodeEnabled,
              runtime.capabilities.codemodeMode,
              runtime.capabilities.bashEnabled,
              runtime.capabilities.hindsightRag.enabled
            ),
            ...parsed.transcriptTools.filter((t) => t.startsWith('mcp__')),
          ])
        );

    const contextFiles = collectContextFiles({
      projectDir,
      agent,
      camp,
      compiledSystemPrompt: runtime.compiledSystemPrompt,
      firewallBlocked,
    });

    const relSessionFile = (() => {
      if (!resolvedSessionFile) return null;
      const rel = path.relative(projectDir, resolvedSessionFile);
      return rel.startsWith('..') || path.isAbsolute(rel) ? resolvedSessionFile : rel;
    })();

    let lastUpdatedAt: string | null = null;
    if (resolvedSessionFile) {
      try {
        lastUpdatedAt = fs.statSync(resolvedSessionFile).mtime.toISOString();
      } catch {
        lastUpdatedAt = null;
      }
    }
    const baseUrl = agent.llmConfig.baseUrl || camp.modelConfig.agentBaseUrl || '';
    const systemPromptEntry = contextFiles.find((f) => f.category === 'system_prompt');

    return {
      projectId: camp.id,
      agentId: agent.id,
      agentName: agent.name,
      agentKind: agent.kind,
      firewallBlocked,
      process: {
        sessionActive: runtime.sessionActive,
        sessionId: runtime.sessionId || parsed.sessionId,
        sessionFile: relSessionFile,
        cwd: runtime.cwd,
        model: runtime.sessionActive ? runtime.model : parsed.lastModel || runtime.model,
        baseUrl,
        thinkingLevel: runtime.sessionActive
          ? runtime.thinkingLevel
          : parsed.lastThinkingLevel || runtime.thinkingLevel,
        isStreaming: runtime.isStreaming,
        activityState: agent.activityState || 'idle',
        status: agent.status,
        totalEntries: parsed.totalEntries,
        estimatedContextTokens: parsed.estimatedContextTokens,
        usageSummary: parsed.usageSummary,
        compactionCount: parsed.compactionCount,
        lastUpdatedAt,
      },
      live: firewallBlocked
        ? {
            thinkingText: '',
            draftText: '',
            activeToolName: null,
            events: [],
          }
        : {
            thinkingText: runtime.liveThinkingText,
            draftText: runtime.liveDraftText,
            activeToolName: runtime.activeToolName,
            events: runtime.liveEvents,
          },
      timeline: firewallBlocked ? [] : parsed.timeline,
      systemPrompt: systemPromptEntry?.content || '',
      contextFiles,
      capabilities: {
        codemodeEnabled: runtime.capabilities.codemodeEnabled,
        codemodeMode: runtime.capabilities.codemodeMode,
        bashEnabled: runtime.capabilities.bashEnabled,
        assetsUploadsDir: runtime.capabilities.assetsUploadsDir,
        llmwikiDir: runtime.capabilities.llmwikiDir,
        mcpServers: runtime.capabilities.mcpServers,
        mcpErrors: runtime.capabilities.mcpErrors,
        configuredExtensionPaths: runtime.capabilities.configuredExtensionPaths,
        configuredSkillPaths: runtime.capabilities.configuredSkillPaths,
        activeTools: effectiveActiveTools,
        toolsGrouped: groupActiveTools(effectiveActiveTools),
        loadedExtensions: runtime.capabilities.loadedExtensions,
        loadedSkills: runtime.capabilities.loadedSkills,
        extensionErrors: runtime.capabilities.extensionErrors,
        hindsightRag: runtime.capabilities.hindsightRag,
      },
    };
  }
}
