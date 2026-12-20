import fs from 'node:fs';
import path from 'node:path';
import type { CampaignSnapshot, LoreEntry, PiAgentProfile, QuestCard } from '../types';
import { resolveLlmWikiDir } from './llmWiki';

export type FsToolName = 'read' | 'write' | 'edit' | 'ls' | 'find' | 'grep';
export type FsAccessMode = 'read' | 'write' | 'list';

const ALLOWED_ASSET_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

function isAllowedAssetUploadFile(relPosix: string): boolean {
  if (!relPosix.startsWith('assets/uploads/')) return false;
  const sub = relPosix.slice('assets/uploads/'.length);
  if (!sub || sub.includes('/')) return false;
  return ALLOWED_ASSET_IMAGE_EXTS.has(path.extname(sub).toLowerCase());
}

export interface FsPolicyDecision {
  allowed: boolean;
  reason?: string;
  relPosix?: string;
}

export interface FsAccessContext {
  projectDir: string;
  cwd: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
}

export interface FsPolicySummary {
  role: 'kp' | 'ai_pl' | 'human_pl';
  cwdRel: string;
  readableScopes: string[];
  writableScopes: string[];
  deniedScopes: string[];
}

const UNIVERSAL_DENIED_SEGMENTS = new Set([
  '.git',
  '.checkpoints',
  '.pi',
  '.pi-sessions',
  '.pi-agent',
  '.acp-sessions',
  '.acp-session.json',
  'node_modules',
]);

const WRITE_TOOLS = new Set<FsToolName>(['write', 'edit']);
const LIST_TOOLS = new Set<FsToolName>(['ls', 'find', 'grep']);

export function isFsToolName(name: string): name is FsToolName {
  return (
    name === 'read' ||
    name === 'write' ||
    name === 'edit' ||
    name === 'ls' ||
    name === 'find' ||
    name === 'grep'
  );
}

/**
 * Resolve target path safely against symlinks (even when the target file does not exist yet
 * by resolving its deepest existing ancestor with fs.realpathSync).
 */
function resolveRealPathWithNonExistentTail(absPath: string): string {
  const normalized = path.resolve(absPath);
  const tail: string[] = [];
  let cursor = normalized;
  while (true) {
    if (fs.existsSync(cursor)) {
      let realBase: string;
      try {
        realBase = fs.realpathSync(cursor);
      } catch {
        realBase = cursor;
      }
      return tail.length > 0 ? path.join(realBase, ...tail.reverse()) : realBase;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return normalized;
    }
    tail.push(path.basename(cursor));
    cursor = parent;
  }
}

export function resolveProjectRelativePosix(
  projectDir: string,
  cwd: string,
  rawTargetPath: string | undefined
): { ok: true; absPath: string; relPosix: string } | { ok: false; reason: string } {
  const rootReal = resolveRealPathWithNonExistentTail(projectDir);
  const trimmed = (rawTargetPath || '.').trim() || '.';
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(cwd, trimmed);
  const targetReal = resolveRealPathWithNonExistentTail(candidate);
  const rel = path.relative(rootReal, targetReal);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return {
      ok: false,
      reason: `越权路径「${trimmed}」：禁止访问当前跑团项目根目录之外的任何文件。`,
    };
  }
  const relPosix = rel === '' || rel === '.' ? '' : rel.split(path.sep).join('/');
  return { ok: true, absPath: targetReal, relPosix };
}

function isUniversallyDenied(relPosix: string): string | null {
  if (!relPosix) return null;
  const segs = relPosix.split('/');
  for (const seg of segs) {
    if (UNIVERSAL_DENIED_SEGMENTS.has(seg)) {
      return `系统运行时内部目录（${seg}）禁止 Agent 读写`;
    }
  }
  const lower = relPosix.toLowerCase();
  if (
    lower.endsWith('.sqlite') ||
    lower.endsWith('.sqlite-wal') ||
    lower.endsWith('.sqlite-shm') ||
    lower.endsWith('.db')
  ) {
    return '禁止直接访问 SQLite 运行时数据库文件';
  }
  if (relPosix === 'project.json') {
    return 'project.json 包含模型与 API 凭据配置，禁止 Agent 直接读写';
  }
  if (segs.length === 3 && segs[0] === 'players' && segs[2] === 'profile.json') {
    return 'players/*/profile.json 包含模型与 API 凭据配置，禁止 Agent 直接读写';
  }
  return null;
}

function readJsonSafe<T>(absPath: string): T | null {
  try {
    if (!fs.existsSync(absPath)) return null;
    return JSON.parse(fs.readFileSync(absPath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function canPlayerReadLoreFile(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile,
  fileName: string
): boolean {
  if (!fileName.toLowerCase().endsWith('.json')) return false;
  const id = fileName.slice(0, -5);
  const entry: LoreEntry | null =
    camp.lore.find((l) => l.id === id) ??
    readJsonSafe<LoreEntry>(path.join(projectDir, 'lore', fileName));
  if (!entry || typeof entry !== 'object') return false;
  if (entry.layer === 'L1_public') return true;
  if (entry.layer === 'L2_discovered') return entry.unlocked === true;
  if (entry.layer === 'L3_puppet') {
    return Boolean(agent.boundPuppetId && entry.ownerPuppetId === agent.boundPuppetId);
  }
  return false;
}

function canPlayerReadQuestFile(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile,
  fileName: string
): boolean {
  if (!fileName.toLowerCase().endsWith('.json')) return false;
  const id = fileName.slice(0, -5);
  const quest: QuestCard | null =
    camp.quests.find((q) => q.id === id) ??
    readJsonSafe<QuestCard>(path.join(projectDir, 'quests', fileName));
  if (!quest || typeof quest !== 'object') return false;
  if (quest.kind === 'secret') return false;
  return quest.visibleTo === 'all' || quest.visibleTo === agent.id;
}

function evaluateKpAccess(
  relPosix: string,
  mode: FsAccessMode,
  agent: PiAgentProfile
): FsPolicyDecision {
  if (mode === 'read' || mode === 'list') {
    return { allowed: true, relPosix };
  }
  // KP write/edit rules
  if (!relPosix) {
    return { allowed: false, relPosix, reason: '不能直接覆写项目根目录本身。' };
  }
  const segs = relPosix.split('/');
  const top = segs[0];
  if (
    top === 'puppets' ||
    top === 'lore' ||
    top === 'quests' ||
    top === 'handouts' ||
    top === 'map' ||
    top === 'widgets' ||
    top === '.context' ||
    top === 'stickers' ||
    top === 'assets' ||
    top === 'llmwiki' ||
    relPosix === 'assets.json'
  ) {
    return { allowed: true, relPosix };
  }
  if (top === 'worldbox') {
    return {
      allowed: false,
      relPosix,
      reason: 'worldbox/ 世界沙盘状态与蓝图受保护，禁止直接 write/edit；请改用 kp_worldbox 工具执行操作。',
    };
  }
  if (top === 'players') {
    if (segs[1] !== agent.id) {
      return {
        allowed: false,
        relPosix,
        reason: `KP 不可写入其他玩家目录（players/${segs[1] || ''}），仅可写入自己的 players/${agent.id}/workspace/ 或 players/${agent.id}/AGENTS.md。`,
      };
    }
    if (segs[2] === 'workspace' && segs.length >= 4) {
      return { allowed: true, relPosix };
    }
    if (relPosix === `players/${agent.id}/AGENTS.md`) {
      return { allowed: true, relPosix };
    }
    return {
      allowed: false,
      relPosix,
      reason: `KP 在玩家目录下仅可写入 players/${agent.id}/workspace/* 或 players/${agent.id}/AGENTS.md。`,
    };
  }
  return {
    allowed: false,
    relPosix,
    reason: `KP 写权限仅开放给 puppets/、lore/、quests/、handouts/、map/、widgets/、.context/、stickers/、assets/、llmwiki/、assets.json 与 players/${agent.id}/workspace/。`,
  };
}

function evaluatePlayerAccess(
  ctx: FsAccessContext,
  relPosix: string,
  absPath: string,
  mode: FsAccessMode,
  treatAsDirectoryHint?: boolean
): FsPolicyDecision {
  const { projectDir, camp, agent } = ctx;
  const selfWorkspacePrefix = `players/${agent.id}/workspace`;
  const selfAgentsMd = `players/${agent.id}/AGENTS.md`;
  const boundPuppetId = agent.boundPuppetId?.trim() || '';

  if (mode === 'write') {
    if (relPosix.startsWith(`${selfWorkspacePrefix}/`)) {
      return { allowed: true, relPosix };
    }
    if (relPosix === 'handouts/rules.json' || relPosix === 'map/board.json') {
      return { allowed: true, relPosix };
    }
    if (isAllowedAssetUploadFile(relPosix)) {
      return { allowed: true, relPosix };
    }
    if (relPosix.startsWith('llmwiki/') && relPosix.length > 'llmwiki/'.length) {
      return { allowed: true, relPosix };
    }
    if (relPosix === selfAgentsMd) {
      if (agent.allowSelfEdit) {
        return { allowed: true, relPosix };
      }
      return {
        allowed: false,
        relPosix,
        reason: `当前未开启「允许自改设定」(allowSelfEdit)，不可修改 ${selfAgentsMd}。`,
      };
    }
    return {
      allowed: false,
      relPosix,
      reason: `权限拦截：玩家「${agent.name}」仅可写入 ${selfWorkspacePrefix}/、assets/uploads/*.png|jpg|webp|gif|svg、llmwiki/*、handouts/rules.json、map/board.json${
        agent.allowSelfEdit ? ` 或 ${selfAgentsMd}` : ''
      }（拒绝写入：${relPosix || '.'}）。`,
    };
  }

  // Read or list mode for AI/Human PL
  const isDir =
    typeof treatAsDirectoryHint === 'boolean'
      ? treatAsDirectoryHint
      : fs.existsSync(absPath) && fs.statSync(absPath).isDirectory();

  if (relPosix === '') {
    return mode === 'list'
      ? { allowed: true, relPosix }
      : { allowed: false, relPosix, reason: '项目根目录只能使用 ls/find/grep 浏览，不能直接 read。' };
  }

  const segs = relPosix.split('/');
  const top = segs[0];

  // 1. .context/
  if (top === '.context') {
    if (segs.length === 1 && isDir) return { allowed: true, relPosix };
    if (relPosix === '.context/SYSTEM.md' || relPosix === '.context/RULES.md') {
      return { allowed: true, relPosix };
    }
    return {
      allowed: false,
      relPosix,
      reason: `权限拦截：玩家不可访问 KP/舞台专用上下文文件（${relPosix}）。`,
    };
  }

  // 2. players/
  if (top === 'players') {
    if (segs.length === 1 && isDir) return { allowed: true, relPosix };
    if (segs[1] !== agent.id) {
      return {
        allowed: false,
        relPosix,
        reason: `权限拦截：玩家「${agent.name}」不可访问其他成员目录（players/${segs[1] || ''}）。`,
      };
    }
    if (segs.length === 2 && isDir) return { allowed: true, relPosix };
    if (relPosix === selfAgentsMd) return { allowed: true, relPosix };
    if (relPosix === selfWorkspacePrefix || relPosix.startsWith(`${selfWorkspacePrefix}/`)) {
      return { allowed: true, relPosix };
    }
    return {
      allowed: false,
      relPosix,
      reason: `权限拦截：不可访问 ${relPosix}。`,
    };
  }

  // 3. puppets/ — strictly block all *.json (contains API keys & KP internals); only allow own bound puppet's PUPPET.md
  if (top === 'puppets') {
    if (segs.length === 1 && isDir) {
      return boundPuppetId
        ? { allowed: true, relPosix }
        : { allowed: false, relPosix, reason: '你当前未绑定人偶，不可浏览 puppets/ 目录。' };
    }
    if (!boundPuppetId) {
      return { allowed: false, relPosix, reason: '你当前未绑定人偶，不可读取人偶档案。' };
    }
    if (segs.length === 2 && segs[1] === boundPuppetId && isDir) {
      return { allowed: true, relPosix };
    }
    if (relPosix === `puppets/${boundPuppetId}/PUPPET.md`) {
      return { allowed: true, relPosix };
    }
    return {
      allowed: false,
      relPosix,
      reason: `权限拦截：玩家仅可只读自己绑定人偶的档案 puppets/${boundPuppetId}/PUPPET.md，不可访问原始 JSON 或其他人偶资料。`,
    };
  }

  // 4. lore/ — dynamically filtered by tier & unlock state
  if (top === 'lore') {
    if (segs.length === 1 && isDir) return { allowed: true, relPosix };
    if (segs.length === 2 && canPlayerReadLoreFile(projectDir, camp, agent, segs[1])) {
      return { allowed: true, relPosix };
    }
    return {
      allowed: false,
      relPosix,
      reason: `权限拦截：世界书条目「${relPosix}」尚未公开/解锁或属于 KP/他人机密。`,
    };
  }

  // 5. quests/ — dynamically filtered by kind & visibleTo
  if (top === 'quests') {
    if (segs.length === 1 && isDir) return { allowed: true, relPosix };
    if (segs.length === 2 && canPlayerReadQuestFile(projectDir, camp, agent, segs[1])) {
      return { allowed: true, relPosix };
    }
    return {
      allowed: false,
      relPosix,
      reason: `权限拦截：任务卡「${relPosix}」为暗线或不属于你的可见范围。`,
    };
  }

  // 5.5 worldbox/ — strictly KP-only WorldBox overlay, bindings & blueprint store (non-KP receives fog-projected views via API/WS/pl_worldbox_chronicle)
  if (top === 'worldbox') {
    return {
      allowed: false,
      relPosix,
      reason: '权限拦截：worldbox/ 世界沙盘与 KP 叠加层为 KP 专属，玩家不可读取或修改。',
    };
  }

  // 6. Public campaign surfaces: handouts/, map/, widgets/, stickers/, assets/, llmwiki/
  if (
    top === 'handouts' ||
    top === 'map' ||
    top === 'widgets' ||
    top === 'stickers' ||
    top === 'assets' ||
    top === 'llmwiki' ||
    relPosix === 'assets.json'
  ) {
    return { allowed: true, relPosix };
  }

  return {
    allowed: false,
    relPosix,
    reason: `权限拦截：玩家「${agent.name}」无权访问「${relPosix}」。`,
  };
}

function tryResolveExternalLlmWikiAccess(
  ctx: FsAccessContext,
  rawTargetPath: string | undefined
): { matched: false } | { matched: true; relPosix: string } {
  const trimmed = (rawTargetPath || '').trim();
  if (!trimmed) return { matched: false };
  const loc = resolveLlmWikiDir(ctx.projectDir, ctx.camp);
  if (!loc.isExternal) return { matched: false };
  const wikiReal = resolveRealPathWithNonExistentTail(loc.wikiDir);
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(ctx.cwd, trimmed);
  const targetReal = resolveRealPathWithNonExistentTail(candidate);
  const rel = path.relative(wikiReal, targetReal);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { matched: false };
  }
  const relPosix = rel === '' || rel === '.' ? '' : rel.split(path.sep).join('/');
  return { matched: true, relPosix };
}

/**
 * Host-enforced filesystem ACL evaluator for Pi `tool_call` hook (also covers CodeMode nested calls).
 */
export function evaluateFsAccess(
  ctx: FsAccessContext,
  toolName: FsToolName,
  rawTargetPath: string | undefined,
  treatAsDirectoryHint?: boolean
): FsPolicyDecision {
  const resolved = resolveProjectRelativePosix(ctx.projectDir, ctx.cwd, rawTargetPath);
  if (!resolved.ok) {
    // Allow explicit user-configured external local LLMWiki mount
    const extWiki = tryResolveExternalLlmWikiAccess(ctx, rawTargetPath);
    if (extWiki.matched) {
      const deny = isUniversallyDenied(extWiki.relPosix);
      if (deny) {
        return {
          allowed: false,
          relPosix: `llmwiki:${extWiki.relPosix}`,
          reason: `权限拦截：${deny}。`,
        };
      }
      return { allowed: true, relPosix: `llmwiki:${extWiki.relPosix}` };
    }
    return { allowed: false, reason: resolved.reason };
  }
  const universalDeny = isUniversallyDenied(resolved.relPosix);
  if (universalDeny) {
    return {
      allowed: false,
      relPosix: resolved.relPosix,
      reason: `权限拦截：${universalDeny}（路径：${resolved.relPosix}）。`,
    };
  }

  const mode: FsAccessMode = WRITE_TOOLS.has(toolName)
    ? 'write'
    : LIST_TOOLS.has(toolName)
      ? 'list'
      : 'read';

  // For `grep` targeting a single file (not a directory), require file read permission up-front.
  const effectiveMode: FsAccessMode =
    toolName === 'grep' &&
    typeof treatAsDirectoryHint !== 'boolean' &&
    fs.existsSync(resolved.absPath) &&
    fs.statSync(resolved.absPath).isFile()
      ? 'read'
      : mode;

  if (ctx.agent.kind === 'kp') {
    return evaluateKpAccess(resolved.relPosix, effectiveMode, ctx.agent);
  }
  return evaluatePlayerAccess(
    ctx,
    resolved.relPosix,
    resolved.absPath,
    effectiveMode,
    treatAsDirectoryHint
  );
}

function canSeeListedPath(
  ctx: FsAccessContext,
  absEntryPath: string,
  isDir: boolean
): boolean {
  const decision = evaluateFsAccess(
    ctx,
    isDir ? 'ls' : 'read',
    absEntryPath,
    isDir
  );
  return decision.allowed;
}

/**
 * Redact/filter `ls`, `find`, and `grep` tool outputs so forbidden filenames, secret quests/lore,
 * other players' workspaces, and credential JSONs are completely invisible in the agent's projected view.
 */
export function filterFsToolResultText(
  ctx: FsAccessContext,
  toolName: 'ls' | 'find' | 'grep',
  rawTargetPath: string | undefined,
  rawText: string
): string {
  const baseResolved = resolveProjectRelativePosix(ctx.projectDir, ctx.cwd, rawTargetPath);
  if (!baseResolved.ok) return rawText;
  const baseAbs = baseResolved.absPath;

  const trimmed = rawText.trim();
  if (
    !trimmed ||
    trimmed === '(empty directory)' ||
    trimmed === 'No files found matching pattern' ||
    trimmed === 'No matches found'
  ) {
    return rawText;
  }

  const lines = rawText.split('\n');

  if (toolName === 'ls' || toolName === 'find') {
    const kept: string[] = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('[') && t.endsWith(']')) {
        // Drop truncation notices only if we ended up filtering everything; keep them conditionally later.
        continue;
      }
      const isDir = t.endsWith('/');
      const cleanRel = isDir ? t.slice(0, -1) : t;
      if (!cleanRel) continue;
      const entryAbs = path.join(baseAbs, cleanRel);
      if (canSeeListedPath(ctx, entryAbs, isDir)) {
        kept.push(line);
      }
    }
    if (kept.length === 0) {
      return toolName === 'ls' ? '(empty directory)' : 'No files found matching pattern';
    }
    return kept.join('\n');
  }

  // `grep` output: if baseAbs is a single file, tool_call already verified access.
  if (fs.existsSync(baseAbs) && fs.statSync(baseAbs).isFile()) {
    return rawText;
  }

  const kept: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('[') && t.endsWith(']')) continue;
    const matchLine = line.match(/^(.+?):(\d+): /);
    const contextLine = !matchLine ? line.match(/^(.+?)-(\d+)- /) : null;
    const relFile = matchLine?.[1] || contextLine?.[1];
    if (!relFile) {
      // Fail closed on unexpected non-formatted lines
      continue;
    }
    const fileAbs = path.join(baseAbs, relFile);
    if (canSeeListedPath(ctx, fileAbs, false)) {
      kept.push(line);
    }
  }
  if (kept.length === 0) {
    return 'No matches found';
  }
  return kept.join('\n');
}

/**
 * Host-enforced safety guardrail when `bash` is explicitly enabled globally or for a specific Agent.
 * Blocks credential exfiltration (`project.json`, `profile.json`, `runtime.sqlite`, `.checkpoints`,
 * `.pi-sessions`, env dump) and blocks AI PLs from reading KP-only secrets or other players' folders.
 */
export function evaluateBashCommand(
  ctx: FsAccessContext,
  rawCommand: string
): FsPolicyDecision {
  const cmd = (rawCommand || '').trim();
  if (!cmd) {
    return { allowed: false, reason: 'Bash 命令不能为空。' };
  }
  const universalPatterns: Array<{ re: RegExp; reason: string }> = [
    { re: /\bproject\.json\b/i, reason: '禁止在 Bash 中读取或修改 project.json（包含凭据配置）' },
    { re: /\bprofile\.json\b/i, reason: '禁止在 Bash 中读取或修改 players/*/profile.json（包含凭据配置）' },
    { re: /\.sqlite\b|runtime\.sqlite/i, reason: '禁止在 Bash 中直接访问 SQLite 运行时数据库' },
    { re: /(?:^|[\s/'"])\.checkpoints(?:\/|$|\s|['"])/i, reason: '禁止在 Bash 中访问 .checkpoints 目录' },
    { re: /(?:^|[\s/'"])\.pi-sessions(?:\/|$|\s|['"])/i, reason: '禁止在 Bash 中访问 .pi-sessions 目录' },
    { re: /(?:^|[\s/'"])\.pi-agent(?:\/|$|\s|['"])/i, reason: '禁止在 Bash 中访问 .pi-agent 凭据目录' },
    { re: /(?:^|[;&|\s])(?:printenv|env)(?:\s*$|\s+[|>&;])/i, reason: '禁止在 Bash 中导出宿主机环境变量' },
    { re: /API_KEY|SECRET_KEY|AUTH_TOKEN/i, reason: '禁止在 Bash 中读取 API Key 或凭据环境变量' },
  ];
  for (const rule of universalPatterns) {
    if (rule.re.test(cmd)) {
      return { allowed: false, reason: `Bash 权限防火墙拦截：${rule.reason}。` };
    }
  }

  if (ctx.agent.kind !== 'kp') {
    const playerBlocked: Array<{ re: RegExp; reason: string }> = [
      { re: /KP_SYSTEM\.md|STAGE_SYSTEM\.md/i, reason: '玩家不可访问 KP / 舞台专用系统文件' },
      { re: /\bpuppets\/[^/\s]+\.json\b/i, reason: '玩家不可读取 puppets/*.json 原始配置文件' },
      { re: /(?:^|[\s/'";|&])worldbox(?:\/|$|\s|['";|&])/i, reason: '玩家不可访问 worldbox/ 世界沙盘存档与叠加层' },
    ];
    for (const rule of playerBlocked) {
      if (rule.re.test(cmd)) {
        return { allowed: false, reason: `Bash 权限防火墙拦截：${rule.reason}。` };
      }
    }
    const playerDirMatches = cmd.matchAll(/players\/([a-zA-Z0-9_-]+)/g);
    for (const m of playerDirMatches) {
      if (m[1] && m[1] !== ctx.agent.id) {
        return {
          allowed: false,
          reason: `Bash 权限防火墙拦截：玩家「${ctx.agent.name}」不可访问其他成员目录 players/${m[1]}。`,
        };
      }
    }
  }

  return { allowed: true };
}
