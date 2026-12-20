import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateBashCommand,
  evaluateFsAccess,
  resolveProjectRelativePosix,
  type FsAccessContext,
  type FsToolName,
} from '../engine/fsPolicy';
import { resolveLlmWikiDir } from '../engine/llmWiki';
import type { PiAgentProfile } from '../types';
import { TRPG_MCP_SERVER_NAME } from './trpgMcpBridge';
import {
  AcpError,
  type AcpFsReadTextFileParams,
  type AcpFsWriteTextFileParams,
  type AcpParticipantContext,
  type AcpPermissionOption,
  type AcpRequestPermissionParams,
  type AcpRequestPermissionResult,
  type AcpToolCallInfo,
} from './types';

function buildFsAccessContext(ctx: AcpParticipantContext, cwd?: string): FsAccessContext {
  const camp = ctx.campaignLoader();
  const existingProfile =
    ctx.agentProfile ??
    camp.agents.find((a) => a.id === ctx.participantId);

  const syntheticProfile: PiAgentProfile = existingProfile ?? {
    id: ctx.participantId,
    name: ctx.participantName,
    kind: ctx.participantKind === 'kp' ? 'kp' : 'ai_pl',
    avatarUrl: '',
    bio: '',
    titleBadge: '',
    accentColor: '#6366f1',
    diceColor: '#6366f1',
    boundPuppetId: '',
    boundPuppetName: '',
    archetype: '',
    model: '',
    llmConfig: {
      mode: 'demo',
      baseUrl: '',
      apiKey: '',
      model: '',
      temperature: 0.7,
    },
    allowSelfEdit: false,
    selfEditLogs: [],
    status: 'idle',
    sessionCheckpoint: '',
    plugins: [],
    bashEnabled: ctx.bashEnabled,
    workspaceFiles: [],
  };

  return {
    projectDir: ctx.projectDir,
    cwd: cwd || ctx.projectDir,
    camp,
    agent: syntheticProfile,
  };
}

function resolveAllowedHostAbsPath(
  fsCtx: FsAccessContext,
  rawTargetPath: string,
): string | null {
  const inProject = resolveProjectRelativePosix(fsCtx.projectDir, fsCtx.cwd, rawTargetPath);
  if (inProject.ok) {
    return inProject.absPath;
  }
  const loc = resolveLlmWikiDir(fsCtx.projectDir, fsCtx.camp);
  if (!loc.isExternal) return null;
  const trimmed = rawTargetPath.trim();
  if (!trimmed) return null;
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(fsCtx.cwd, trimmed);
  const wikiRoot = fs.existsSync(loc.wikiDir) ? fs.realpathSync(loc.wikiDir) : path.resolve(loc.wikiDir);
  const rel = path.relative(wikiRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return candidate;
}

function selectAllowOption(options: AcpPermissionOption[]): AcpRequestPermissionResult {
  const preferred =
    options.find((o) => o.kind === 'allow_once') ??
    options.find((o) => o.kind === 'allow_always') ??
    options.find((o) => /allow/i.test(o.kind ?? '') || /allow/i.test(o.optionId));

  if (preferred) {
    return { outcome: { outcome: 'selected', optionId: preferred.optionId } };
  }
  if (options.length > 0) {
    return { outcome: { outcome: 'selected', optionId: options[0].optionId } };
  }
  return { outcome: { outcome: 'cancelled' } };
}

function selectRejectOption(options: AcpPermissionOption[]): AcpRequestPermissionResult {
  const preferred =
    options.find((o) => o.kind === 'reject_once') ??
    options.find((o) => o.kind === 'reject_always') ??
    options.find((o) => /reject|deny/i.test(o.kind ?? '') || /reject|deny/i.test(o.optionId));

  if (preferred) {
    return { outcome: { outcome: 'selected', optionId: preferred.optionId } };
  }
  return { outcome: { outcome: 'cancelled' } };
}

/**
 * Check whether an ACP tool call belongs to the session's registered built-in `tttrpge` MCP tools.
 * Strictly checks against `registeredToolNames` so a malicious title cannot spoof permission.
 */
export function isRegisteredTrpgMcpToolCall(
  toolCall: AcpToolCallInfo | undefined,
  registeredToolNames: Set<string>,
  serverName = TRPG_MCP_SERVER_NAME,
): boolean {
  if (!toolCall || registeredToolNames.size === 0) return false;

  const candidates: string[] = [];
  const rawInput =
    toolCall.rawInput && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput)
      ? (toolCall.rawInput as Record<string, unknown>)
      : undefined;
  const meta =
    toolCall._meta && typeof toolCall._meta === 'object'
      ? (toolCall._meta as Record<string, unknown>)
      : undefined;

  if (typeof toolCall.title === 'string' && toolCall.title.trim()) {
    candidates.push(toolCall.title.trim());
  }
  if (rawInput) {
    for (const k of ['toolName', 'tool', 'name']) {
      if (typeof rawInput[k] === 'string' && (rawInput[k] as string).trim()) {
        candidates.push((rawInput[k] as string).trim());
      }
    }
  }
  if (meta) {
    for (const k of ['toolName', 'tool', 'name', 'mcpToolName']) {
      if (typeof meta[k] === 'string' && (meta[k] as string).trim()) {
        candidates.push((meta[k] as string).trim());
      }
    }
  }

  const prefixes = [
    `mcp__${serverName}__`,
    `${serverName}__`,
    `${serverName}:`,
    `${serverName}/`,
    `${serverName}.`,
  ];

  for (const raw of candidates) {
    if (registeredToolNames.has(raw)) {
      return true;
    }
    // Strip leading tool call prefixes such as `mcp__tttrpge__roll_dice` or `tttrpge:roll_dice`
    for (const prefix of prefixes) {
      if (raw.startsWith(prefix)) {
        const stripped = raw.slice(prefix.length).trim();
        if (registeredToolNames.has(stripped)) {
          return true;
        }
      }
    }
    // Also handle display titles like "tttrpge: roll_dice" or "Call tttrpge__roll_dice"
    const tokenMatch = raw.match(/(?:mcp__)?([a-zA-Z0-9_-]+)(?:__|:|\/|\.)([a-zA-Z0-9_.-]+)/);
    if (tokenMatch && tokenMatch[1] === serverName && registeredToolNames.has(tokenMatch[2])) {
      return true;
    }
  }

  return false;
}

function extractCommandString(toolCall: AcpToolCallInfo): string | null {
  const rawInput =
    toolCall.rawInput && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput)
      ? (toolCall.rawInput as Record<string, unknown>)
      : undefined;

  if (rawInput) {
    for (const key of ['command', 'cmd', 'script', 'bash', 'shellCommand']) {
      const val = rawInput[key];
      if (typeof val === 'string' && val.trim()) {
        const args = Array.isArray(rawInput.args)
          ? rawInput.args.filter((x): x is string => typeof x === 'string').join(' ')
          : '';
        return args ? `${val.trim()} ${args}` : val.trim();
      }
    }
  }
  return null;
}

function extractTargetPaths(toolCall: AcpToolCallInfo): string[] {
  const paths = new Set<string>();

  if (Array.isArray(toolCall.locations)) {
    for (const loc of toolCall.locations) {
      if (loc && typeof loc.path === 'string' && loc.path.trim()) {
        paths.add(loc.path.trim());
      }
    }
  }

  const rawInput =
    toolCall.rawInput && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput)
      ? (toolCall.rawInput as Record<string, unknown>)
      : undefined;

  if (rawInput) {
    const singleKeys = [
      'path',
      'filePath',
      'file_path',
      'filename',
      'file',
      'target',
      'targetPath',
      'target_path',
      'oldPath',
      'old_path',
      'newPath',
      'new_path',
      'source',
      'destination',
      'dest',
      'dir',
      'directory',
      'cwd',
    ];
    for (const key of singleKeys) {
      const val = rawInput[key];
      if (typeof val === 'string' && val.trim()) {
        paths.add(val.trim());
      }
    }
    for (const arrKey of ['paths', 'files', 'targets']) {
      const val = rawInput[arrKey];
      if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string' && item.trim()) {
            paths.add(item.trim());
          }
        }
      }
    }
  }

  return Array.from(paths);
}

function looksLikeExecuteTool(toolCall: AcpToolCallInfo): boolean {
  const kind = (toolCall.kind ?? '').toLowerCase();
  if (kind === 'execute') return true;
  const title = (toolCall.title ?? '').toLowerCase();
  if (/(^|[\s:_-])(bash|shell|terminal|exec|execute|run_command|command)([\s:_-]|$)/.test(title)) {
    return true;
  }
  return extractCommandString(toolCall) !== null;
}

function inferFsToolName(toolCall: AcpToolCallInfo): FsToolName | null {
  const kind = (toolCall.kind ?? '').toLowerCase();
  const title = (toolCall.title ?? '').toLowerCase();

  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'write';
  if (kind === 'read') return 'read';
  if (kind === 'search') return 'grep';

  if (/\b(write|edit|patch|delete|remove|move|rename|mkdir|create_file|apply_patch)\b/.test(title)) {
    return 'write';
  }
  if (/\b(grep|search|ripgrep|rg)\b/.test(title)) return 'grep';
  if (/\b(find|glob)\b/.test(title)) return 'find';
  if (/\b(ls|list|readdir)\b/.test(title)) return 'ls';
  if (/\b(read|view|cat|open_file)\b/.test(title)) return 'read';

  // If paths are present without explicit kind, default conservatively to 'read'
  // unless rawInput contains write payload fields
  const rawInput =
    toolCall.rawInput && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput)
      ? (toolCall.rawInput as Record<string, unknown>)
      : undefined;
  if (rawInput && ('content' in rawInput || 'newText' in rawInput || 'edits' in rawInput || 'patch' in rawInput)) {
    return 'write';
  }
  if (extractTargetPaths(toolCall).length > 0) {
    return 'read';
  }
  return null;
}

export interface AcpPermissionEvaluation {
  decision: 'allow' | 'reject';
  reason: string;
  response: AcpRequestPermissionResult;
}

/**
 * Evaluates an incoming ACP `session/request_permission` reverse request against TTTRPGE's
 * role isolation rules and `fsPolicy.ts`. Never blocks headless execution.
 */
export function evaluateAcpPermissionRequest(
  ctx: AcpParticipantContext,
  params: AcpRequestPermissionParams,
  registeredToolNames: Set<string>,
  cwd?: string,
): AcpPermissionEvaluation {
  const options = Array.isArray(params.options) ? params.options : [];
  const toolCall = params.toolCall;

  // 1. Built-in `tttrpge` MCP tools registered for this participant session are always pre-isolated by role.
  if (isRegisteredTrpgMcpToolCall(toolCall, registeredToolNames)) {
    return {
      decision: 'allow',
      reason: `内置 tttrpge MCP 工具 (${toolCall?.title ?? 'unknown'}) 已按角色隔离，自动放行。`,
      response: selectAllowOption(options),
    };
  }

  // 2. Stage Puppets are strictly sandboxed: NO host filesystem, search, terminal, or external tools.
  if (ctx.participantKind === 'puppet') {
    return {
      decision: 'reject',
      reason: `戏内人偶「${ctx.participantName}」禁止调用宿主文件系统、终端或外部工具 (${toolCall?.title ?? toolCall?.kind ?? 'unknown'})。`,
      response: selectRejectOption(options),
    };
  }

  if (!toolCall) {
    return {
      decision: 'reject',
      reason: '缺少 toolCall 信息，安全策略默认拒绝。',
      response: selectRejectOption(options),
    };
  }

  const kind = (toolCall.kind ?? '').toLowerCase();
  if (kind === 'think') {
    return {
      decision: 'allow',
      reason: '纯推理思考工具自动放行。',
      response: selectAllowOption(options),
    };
  }

  const fsCtx = buildFsAccessContext(ctx, cwd);

  // 3. Execute / Terminal / Bash checks
  if (looksLikeExecuteTool(toolCall)) {
    const bashEnabled = ctx.bashEnabled ?? ctx.agentProfile?.bashEnabled ?? false;
    if (!bashEnabled) {
      return {
        decision: 'reject',
        reason: `当前参与者「${ctx.participantName}」未开启终端/Bash 权限 (bashEnabled=false)，拒绝执行。`,
        response: selectRejectOption(options),
      };
    }
    const cmd = extractCommandString(toolCall);
    if (!cmd) {
      return {
        decision: 'reject',
        reason: '无法识别待执行的终端命令内容，安全策略默认拒绝。',
        response: selectRejectOption(options),
      };
    }
    const bashDecision = evaluateBashCommand(fsCtx, cmd);
    if (!bashDecision.allowed) {
      return {
        decision: 'reject',
        reason: bashDecision.reason ?? 'Bash 命令被安全策略拦截。',
        response: selectRejectOption(options),
      };
    }
    return {
      decision: 'allow',
      reason: 'Bash 命令通过 fsPolicy 校验，放行。',
      response: selectAllowOption(options),
    };
  }

  // 4. Filesystem read / write / edit / delete / move / search checks
  const fsTool = inferFsToolName(toolCall);
  if (fsTool) {
    const targetPaths = extractTargetPaths(toolCall);
    if (targetPaths.length === 0) {
      // List/search at cwd can validate cwd; write/read without explicit path fails closed
      if (fsTool === 'ls' || fsTool === 'find' || fsTool === 'grep') {
        const d = evaluateFsAccess(fsCtx, fsTool, '.', true);
        if (d.allowed) {
          return {
            decision: 'allow',
            reason: `目录浏览工具 (${fsTool}) 通过 fsPolicy 校验，放行。`,
            response: selectAllowOption(options),
          };
        }
        return {
          decision: 'reject',
          reason: d.reason ?? `目录浏览工具 (${fsTool}) 被 fsPolicy 拦截。`,
          response: selectRejectOption(options),
        };
      }
      return {
        decision: 'reject',
        reason: `文件工具 (${fsTool}) 未提供目标路径，安全策略默认拒绝。`,
        response: selectRejectOption(options),
      };
    }

    for (const targetPath of targetPaths) {
      const decision = evaluateFsAccess(fsCtx, fsTool, targetPath);
      if (!decision.allowed) {
        return {
          decision: 'reject',
          reason: decision.reason ?? `目标路径「${targetPath}」被 fsPolicy 拦截。`,
          response: selectRejectOption(options),
        };
      }
    }

    return {
      decision: 'allow',
      reason: `文件操作 (${fsTool}) 目标路径均通过 fsPolicy 校验，放行。`,
      response: selectAllowOption(options),
    };
  }

  // 5. Fail closed for uncategorized / network / external tools not explicitly permitted
  return {
    decision: 'reject',
    reason: `未授权的外部或未知工具 (${toolCall.title ?? toolCall.kind ?? 'other'})，安全策略默认拒绝。`,
    response: selectRejectOption(options),
  };
}

/**
 * Handles ACP `fs/read_text_file` reverse requests with strict `fsPolicy` enforcement.
 */
export async function handleAcpFsReadTextFile(
  ctx: AcpParticipantContext,
  params: AcpFsReadTextFileParams,
  cwd?: string,
): Promise<{ content: string }> {
  if (ctx.participantKind === 'puppet') {
    throw new AcpError(
      'PERMISSION_DENIED',
      `权限拒绝：戏内人偶「${ctx.participantName}」禁止调用 fs/read_text_file。`,
      -32001,
    );
  }

  if (!params || typeof params.path !== 'string' || !params.path.trim()) {
    throw new AcpError('PROTOCOL_ERROR', 'Invalid params: path is required.', -32602);
  }

  const fsCtx = buildFsAccessContext(ctx, cwd);
  const decision = evaluateFsAccess(fsCtx, 'read', params.path);
  if (!decision.allowed) {
    throw new AcpError(
      'PERMISSION_DENIED',
      decision.reason ?? `权限拒绝：不允许读取 ${params.path}`,
      -32001,
    );
  }

  const absPath = resolveAllowedHostAbsPath(fsCtx, params.path);
  if (!absPath) {
    throw new AcpError(
      'PERMISSION_DENIED',
      `权限拒绝：无法解析项目允许范围内的路径 ${params.path}`,
      -32001,
    );
  }

  if (!fs.existsSync(absPath)) {
    throw new AcpError('RPC_ERROR', `文件不存在: ${params.path}`, -32002);
  }
  const stat = fs.statSync(absPath);
  if (stat.isDirectory()) {
    throw new AcpError('RPC_ERROR', `目标路径是目录而非文件: ${params.path}`, -32602);
  }

  let content = fs.readFileSync(absPath, 'utf8');

  // ACP spec: `line` is 1-based start line, `limit` is max number of lines
  const hasLine = typeof params.line === 'number' && Number.isFinite(params.line);
  const hasLimit = typeof params.limit === 'number' && Number.isFinite(params.limit);
  if (hasLine || hasLimit) {
    const lines = content.split(/\r?\n/);
    const startIdx = hasLine ? Math.max(0, Math.floor(params.line!) - 1) : 0;
    const sliced = hasLimit
      ? lines.slice(startIdx, startIdx + Math.max(0, Math.floor(params.limit!)))
      : lines.slice(startIdx);
    content = sliced.join('\n');
  }

  return { content };
}

/**
 * Handles ACP `fs/write_text_file` reverse requests with strict `fsPolicy` enforcement
 * and atomic disk write (temp file + rename) plus `onHostFileWritten` callback notification.
 */
export async function handleAcpFsWriteTextFile(
  ctx: AcpParticipantContext,
  params: AcpFsWriteTextFileParams,
  options?: {
    cwd?: string;
    onHostFileWritten?: (absPath: string) => void;
  },
): Promise<Record<string, never>> {
  if (ctx.participantKind === 'puppet') {
    throw new AcpError(
      'PERMISSION_DENIED',
      `权限拒绝：戏内人偶「${ctx.participantName}」禁止调用 fs/write_text_file。`,
      -32001,
    );
  }

  if (!params || typeof params.path !== 'string' || !params.path.trim()) {
    throw new AcpError('PROTOCOL_ERROR', 'Invalid params: path is required.', -32602);
  }
  if (typeof params.content !== 'string') {
    throw new AcpError('PROTOCOL_ERROR', 'Invalid params: content must be a string.', -32602);
  }

  const fsCtx = buildFsAccessContext(ctx, options?.cwd);
  const decision = evaluateFsAccess(fsCtx, 'write', params.path);
  if (!decision.allowed) {
    throw new AcpError(
      'PERMISSION_DENIED',
      decision.reason ?? `权限拒绝：不允许写入 ${params.path}`,
      -32001,
    );
  }

  const absPath = resolveAllowedHostAbsPath(fsCtx, params.path);
  if (!absPath) {
    throw new AcpError(
      'PERMISSION_DENIED',
      `权限拒绝：无法解析项目允许范围内的路径 ${params.path}`,
      -32001,
    );
  }

  const parentDir = path.dirname(absPath);
  fs.mkdirSync(parentDir, { recursive: true });

  // Atomic write via sibling temporary file + rename
  const tmpPath = path.join(
    parentDir,
    `.${path.basename(absPath)}.acp-tmp-${crypto.randomBytes(6).toString('hex')}`,
  );
  try {
    fs.writeFileSync(tmpPath, params.content, 'utf8');
    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw new AcpError(
      'RPC_ERROR',
      `写入文件失败 (${params.path}): ${err instanceof Error ? err.message : String(err)}`,
      -32000,
    );
  }

  if (options?.onHostFileWritten) {
    try {
      options.onHostFileWritten(absPath);
    } catch {
      // ignore listener errors
    }
  }

  return {};
}

interface ManagedTerminal {
  id: string;
  proc: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  outputBytes: Buffer;
  truncated: boolean;
  outputByteLimit?: number;
  exitStatus: { exitCode: number | null; signal: string | null } | null;
  exitedPromise: Promise<{ exitCode: number | null; signal: string | null }>;
}

/**
 * Policy-guarded ACP `terminal/*` handler.
 * Enforces `participantKind !== 'puppet'`, `bashEnabled === true`, project-bounded `cwd`,
 * and `evaluateBashCommand` before spawning any subprocess.
 */
export class AcpTerminalManager {
  private readonly terminals = new Map<string, ManagedTerminal>();

  async handleRequest(
    ctx: AcpParticipantContext,
    method: string,
    params: Record<string, unknown>,
    defaultCwd?: string,
  ): Promise<unknown> {
    const bashEnabled = ctx.bashEnabled ?? ctx.agentProfile?.bashEnabled ?? false;
    if (ctx.participantKind === 'puppet' || !bashEnabled) {
      throw new AcpError(
        'PERMISSION_DENIED',
        `权限拒绝：当前参与者「${ctx.participantName}」不允许调用 ${method}（terminal/bash 未授权）。`,
        -32001,
      );
    }

    switch (method) {
      case 'terminal/create':
        return this.createTerminal(ctx, params, defaultCwd);
      case 'terminal/output':
        return this.getOutput(params);
      case 'terminal/wait_for_exit':
        return this.waitForExit(params);
      case 'terminal/kill':
        return this.killTerminal(params);
      case 'terminal/release':
        return this.releaseTerminal(params);
      default:
        throw new AcpError('PROTOCOL_ERROR', `Unsupported terminal method: ${method}`, -32601);
    }
  }

  releaseAll(): void {
    for (const [id, term] of this.terminals.entries()) {
      try {
        term.proc.kill();
      } catch {
        // ignore
      }
      this.terminals.delete(id);
    }
  }

  private createTerminal(
    ctx: AcpParticipantContext,
    params: Record<string, unknown>,
    defaultCwd?: string,
  ): { terminalId: string } {
    const command = typeof params.command === 'string' ? params.command.trim() : '';
    if (!command) {
      throw new AcpError('PROTOCOL_ERROR', 'Invalid params: terminal/create requires command.', -32602);
    }

    const args = Array.isArray(params.args)
      ? params.args.filter((a): a is string => typeof a === 'string')
      : [];
    const requestedCwd =
      typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : defaultCwd || ctx.projectDir;

    const cwdResolved = resolveProjectRelativePosix(ctx.projectDir, ctx.projectDir, requestedCwd);
    if (!cwdResolved.ok) {
      throw new AcpError('PERMISSION_DENIED', cwdResolved.reason, -32001);
    }

    const fullCmd = args.length > 0 ? `${command} ${args.join(' ')}` : command;
    const fsCtx = buildFsAccessContext(ctx, cwdResolved.absPath);
    const bashDecision = evaluateBashCommand(fsCtx, fullCmd);
    if (!bashDecision.allowed) {
      throw new AcpError(
        'PERMISSION_DENIED',
        bashDecision.reason ?? `终端命令被安全策略拒绝: ${fullCmd}`,
        -32001,
      );
    }

    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) env[k] = v;
    }
    if (Array.isArray(params.env)) {
      for (const item of params.env) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).name === 'string' &&
          typeof (item as Record<string, unknown>).value === 'string'
        ) {
          env[(item as { name: string }).name] = (item as { value: string }).value;
        }
      }
    }

    const outputByteLimit =
      typeof params.outputByteLimit === 'number' && params.outputByteLimit > 0
        ? Math.floor(params.outputByteLimit)
        : undefined;

    const proc = Bun.spawn([command, ...args], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      cwd: cwdResolved.absPath,
      env,
    });

    const id = `term_${crypto.randomBytes(8).toString('hex')}`;
    const term: ManagedTerminal = {
      id,
      proc,
      outputBytes: Buffer.alloc(0),
      truncated: false,
      outputByteLimit,
      exitStatus: null,
      exitedPromise: proc.exited.then((code) => {
        const status = { exitCode: code, signal: proc.signalCode ? String(proc.signalCode) : null };
        term.exitStatus = status;
        return status;
      }),
    };

    const appendChunk = (chunk: Uint8Array) => {
      const next = term.outputBytes.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([term.outputBytes, chunk]);
      if (term.outputByteLimit && next.length > term.outputByteLimit) {
        // Keep the latest bytes within limit per ACP spec
        term.outputBytes = next.subarray(next.length - term.outputByteLimit);
        term.truncated = true;
      } else {
        term.outputBytes = next;
      }
    };

    const drain = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) appendChunk(value);
        }
      } catch {
        // ignore on close
      } finally {
        reader.releaseLock();
      }
    };

    void drain(proc.stdout);
    void drain(proc.stderr);

    this.terminals.set(id, term);
    return { terminalId: id };
  }

  private getTerminal(params: Record<string, unknown>): ManagedTerminal {
    const id = typeof params.terminalId === 'string' ? params.terminalId : '';
    const term = this.terminals.get(id);
    if (!term) {
      throw new AcpError('RPC_ERROR', `Unknown terminalId: ${id}`, -32002);
    }
    return term;
  }

  private getOutput(params: Record<string, unknown>): {
    output: string;
    truncated: boolean;
    exitStatus?: { exitCode: number | null; signal: string | null };
  } {
    const term = this.getTerminal(params);
    return {
      output: term.outputBytes.toString('utf8'),
      truncated: term.truncated,
      ...(term.exitStatus ? { exitStatus: term.exitStatus } : {}),
    };
  }

  private async waitForExit(
    params: Record<string, unknown>,
  ): Promise<{ exitCode: number | null; signal: string | null }> {
    const term = this.getTerminal(params);
    return term.exitedPromise;
  }

  private killTerminal(params: Record<string, unknown>): Record<string, never> {
    const term = this.getTerminal(params);
    try {
      term.proc.kill('SIGTERM');
    } catch {
      try {
        term.proc.kill();
      } catch {
        // ignore
      }
    }
    return {};
  }

  private releaseTerminal(params: Record<string, unknown>): Record<string, never> {
    const term = this.getTerminal(params);
    try {
      term.proc.kill();
    } catch {
      // ignore
    }
    this.terminals.delete(term.id);
    return {};
  }
}
