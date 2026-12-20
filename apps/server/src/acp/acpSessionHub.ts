import fs from 'node:fs';
import path from 'node:path';
import type { ToolTraceStep } from '../types';
import {
  AcpTerminalManager,
  evaluateAcpPermissionRequest,
  handleAcpFsReadTextFile,
  handleAcpFsWriteTextFile,
} from './acpPolicy';
import {
  ACP_CLIENT_INFO,
  ACP_PROTOCOL_VERSION,
  extractAcpSessionOptions,
  isAuthRequiredError,
  performAcpAuthenticate,
} from './acpProbe';
import { StdioAcpClient } from './stdioAcpClient';
import {
  TRPG_MCP_SERVER_NAME,
  TrpgAcpMcpRegistry,
  buildAcpMcpServerEntry,
} from './trpgMcpBridge';
import {
  AcpError,
  type AcpAgentCapabilities,
  type AcpAgentInfo,
  type AcpAuthMethod,
  type AcpCommandConfig,
  type AcpFsReadTextFileParams,
  type AcpFsWriteTextFileParams,
  type AcpInitializeResult,
  type AcpParticipantContext,
  type AcpParticipantKind,
  type AcpPromptContentBlock,
  type AcpRequestPermissionParams,
  type AcpRunPromptParams,
  type AcpRunPromptResult,
  type AcpSessionNewResult,
  type AcpToolUpdateEvent,
} from './types';

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 20_000;
const DEFAULT_PROMPT_TIMEOUT_MS = 180_000;

interface PersistedAcpSessionFile {
  sessionId: string;
  command: string;
  args: string[];
  cwd: string;
  updatedAt: string;
}

interface ActivePromptTurn {
  ctx: AcpParticipantContext;
  cwd: string;
  text: string;
  thoughts: string;
  toolTrace: ToolTraceStep[];
  toolCallIndex: Map<string, number>;
  toolTitles: Map<string, string>;
  onTextDelta?: (delta: string, fullText: string) => void;
  onThoughtDelta?: (delta: string, fullText: string) => void;
  onToolTrace?: (step: ToolTraceStep) => void;
  onToolEvent?: (event: AcpToolUpdateEvent) => void;
  onHostFileWritten?: (absPath: string) => void;
}

interface ManagedAcpSession {
  key: string;
  projectId: string;
  projectDir: string;
  participantKind: AcpParticipantKind;
  participantId: string;
  participantName: string;
  configFingerprint: string;
  cwd: string;
  client: StdioAcpClient;
  terminalManager: AcpTerminalManager;
  mcpToken: string;
  sessionId: string;
  agentInfo?: AcpAgentInfo;
  agentCapabilities: AcpAgentCapabilities;
  modelConfigId?: string;
  modeConfigId?: string;
  appliedModel?: string;
  appliedModeId?: string;
  needsContextBootstrap: boolean;
  /**
   * Non-null ONLY while a `session/prompt` request is actively executing.
   * Any `session/update` notifications received during `session/load` history replay
   * are silently ignored so replayed history never leaks into a new turn.
   */
  activeTurn: ActivePromptTurn | null;
  latestCtx: AcpParticipantContext;
  tailPromise: Promise<void>;
}

export interface AcpActiveSessionSummary {
  key: string;
  projectId: string;
  participantKind: AcpParticipantKind;
  participantId: string;
  participantName: string;
  sessionId: string;
  running: boolean;
  agentInfo?: AcpAgentInfo;
  appliedModel?: string;
  appliedModeId?: string;
}

function makeParticipantKey(
  projectId: string,
  participantKind: AcpParticipantKind,
  participantId: string,
): string {
  return `${projectId}::${participantKind}::${participantId}`;
}

function resolvePersistedSessionPath(
  projectDir: string,
  participantKind: AcpParticipantKind,
  participantId: string,
): string {
  const safeId = participantId.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (participantKind === 'puppet') {
    return path.join(projectDir, 'puppets', '.acp-sessions', `${safeId}.json`);
  }
  return path.join(projectDir, 'players', safeId, '.acp-session.json');
}

function readPersistedSession(filePath: string): PersistedAcpSessionFile | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedAcpSessionFile>;
    if (
      parsed &&
      typeof parsed.sessionId === 'string' &&
      parsed.sessionId.trim() &&
      typeof parsed.command === 'string'
    ) {
      return {
        sessionId: parsed.sessionId.trim(),
        command: parsed.command,
        args: Array.isArray(parsed.args) ? parsed.args.filter((a): a is string => typeof a === 'string') : [],
        cwd: typeof parsed.cwd === 'string' ? parsed.cwd : '',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writePersistedSession(filePath: string, data: PersistedAcpSessionFile): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // non-fatal persistence failure
  }
}

function removePersistedSession(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore
  }
}

function computeConfigFingerprint(
  config: AcpCommandConfig,
  cwd: string,
  mcpUrlBase: string,
  bashEnabled: boolean,
): string {
  const envEntries = Object.entries(config.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    command: config.command.trim(),
    args: config.args ?? [],
    env: envEntries,
    cwd,
    mcpUrlBase: mcpUrlBase.replace(/\/+$/, ''),
    authMethodId: config.authMethodId ?? '',
    bashEnabled,
  });
}

function readOptionalContextFile(absPath: string, label: string): string | null {
  try {
    if (!fs.existsSync(absPath)) return null;
    const raw = fs.readFileSync(absPath, 'utf8').trim();
    if (!raw) return null;
    return `### ${label}\n${raw}`;
  } catch {
    return null;
  }
}

/**
 * Loads the role-appropriate stable prefix context injected on the first turn of a fresh ACP session:
 * - KP: `.context/SYSTEM.md` + `.context/RULES.md` + `.context/KP_SYSTEM.md` + `players/<id>/AGENTS.md`
 * - AI PL: `.context/SYSTEM.md` + `.context/RULES.md` + `players/<id>/AGENTS.md`
 * - Puppet: `.context/STAGE_SYSTEM.md` + `puppets/<id>/PUPPET.md`
 */
export function loadAcpBootstrapContext(ctx: AcpParticipantContext): string {
  const sections: string[] = [];
  const pushIfPresent = (relPath: string) => {
    const absPath = path.join(ctx.projectDir, relPath);
    const block = readOptionalContextFile(absPath, relPath);
    if (block) sections.push(block);
  };

  if (ctx.participantKind === 'kp') {
    pushIfPresent('.context/SYSTEM.md');
    pushIfPresent('.context/RULES.md');
    pushIfPresent('.context/KP_SYSTEM.md');
    pushIfPresent(`players/${ctx.participantId}/AGENTS.md`);
  } else if (ctx.participantKind === 'ai_pl') {
    pushIfPresent('.context/SYSTEM.md');
    pushIfPresent('.context/RULES.md');
    pushIfPresent(`players/${ctx.participantId}/AGENTS.md`);
  } else {
    pushIfPresent('.context/STAGE_SYSTEM.md');
    pushIfPresent(`puppets/${ctx.participantId}/PUPPET.md`);
  }

  if (sections.length === 0) return '';

  const roleHeader =
    ctx.participantKind === 'kp'
      ? `你是本战役的 KP（主持人）「${ctx.participantName}」(${ctx.participantId})。`
      : ctx.participantKind === 'ai_pl'
        ? `你是本战役的 AI 玩家「${ctx.participantName}」(${ctx.participantId})。`
        : `你是本战役的戏内人偶角色「${ctx.participantName}」(${ctx.participantId})。严禁越界读写宿主文件或谈论戏外机制，仅在戏内沉浸演绎。`;

  return [
    '<!-- TTTRPGE ACP ROLE BOOTSTRAP CONTEXT -->',
    roleHeader,
    '请严格遵守以下角色与双区隔离协议：',
    '',
    sections.join('\n\n'),
    '<!-- END TTTRPGE ACP ROLE BOOTSTRAP CONTEXT -->',
  ].join('\n');
}

function extractTextFromUpdateContent(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    let out = '';
    for (const block of content) {
      out += extractTextFromUpdateContent(block);
    }
    return out;
  }
  if (typeof content === 'object') {
    const obj = content as Record<string, unknown>;
    if (obj.type === 'text' && typeof obj.text === 'string') {
      return obj.text;
    }
    if (typeof obj.text === 'string') {
      return obj.text;
    }
    if (obj.content) {
      return extractTextFromUpdateContent(obj.content);
    }
  }
  return '';
}

function summarizeToolUpdate(update: Record<string, unknown>, fallbackTitle: string): ToolTraceStep {
  const title =
    (typeof update.title === 'string' && update.title.trim()) ||
    fallbackTitle ||
    (typeof update.kind === 'string' && update.kind) ||
    'tool';
  const status = typeof update.status === 'string' && update.status.trim() ? update.status.trim() : '';
  const contentText = extractTextFromUpdateContent(update.content).trim();
  let summary = status ? `[${status}]` : 'invoked';
  if (contentText) {
    const compact = contentText.replace(/\s+/g, ' ').slice(0, 140);
    summary = status ? `[${status}] ${compact}` : compact;
  } else if (update.rawInput && typeof update.rawInput === 'object') {
    try {
      const compactInput = JSON.stringify(update.rawInput).slice(0, 120);
      if (compactInput && compactInput !== '{}') {
        summary = status ? `[${status}] ${compactInput}` : compactInput;
      }
    } catch {
      // ignore
    }
  }
  return { tool: title, summary };
}

/**
 * Manages resident / on-demand ACP v1 sessions per `{ projectId, participantKind, participantId }`.
 * Handles:
 * - Isolated per-session MCP bridge token registration (HTTP MCP or automatic stdio relay fallback)
 * - `initialize` with role-scoped `clientCapabilities` + optional `authenticate`
 * - `session/load` persistence & automatic fallback to `session/new` (ignoring load history replay)
 * - Automatic stable prefix context bootstrap on new sessions
 * - Model/mode switching via `session/set_config_option` with graceful fallback
 * - Streaming `agent_message_chunk`, `agent_thought_chunk`, `tool_call`/`tool_call_update`
 * - Host-enforced `fsPolicy` reverse request guards (`session/request_permission`, `fs/*`, `terminal/*`)
 * - `session/cancel` via `AbortSignal` or explicit `cancelParticipant`
 */
export class AcpSessionHub {
  private readonly mcpRegistry: TrpgAcpMcpRegistry;
  private readonly sessions = new Map<string, ManagedAcpSession>();

  constructor(mcpRegistry?: TrpgAcpMcpRegistry) {
    this.mcpRegistry = mcpRegistry ?? new TrpgAcpMcpRegistry();
  }

  getMcpRegistry(): TrpgAcpMcpRegistry {
    return this.mcpRegistry;
  }

  listActiveSessions(): AcpActiveSessionSummary[] {
    const out: AcpActiveSessionSummary[] = [];
    for (const s of this.sessions.values()) {
      out.push({
        key: s.key,
        projectId: s.projectId,
        participantKind: s.participantKind,
        participantId: s.participantId,
        participantName: s.participantName,
        sessionId: s.sessionId,
        running: s.client.isRunning(),
        agentInfo: s.agentInfo,
        appliedModel: s.appliedModel,
        appliedModeId: s.appliedModeId,
      });
    }
    return out;
  }

  cancelParticipant(
    projectId: string,
    participantKind: AcpParticipantKind,
    participantId: string,
  ): boolean {
    const key = makeParticipantKey(projectId, participantKind, participantId);
    const managed = this.sessions.get(key);
    if (!managed || !managed.client.isRunning()) return false;
    managed.client.sendNotification('session/cancel', { sessionId: managed.sessionId });
    return true;
  }

  async disposeParticipant(
    projectId: string,
    participantKind: AcpParticipantKind,
    participantId: string,
    opts?: { clearPersistedSession?: boolean; projectDir?: string },
  ): Promise<void> {
    const key = makeParticipantKey(projectId, participantKind, participantId);
    const managed = this.sessions.get(key);
    if (managed) {
      this.sessions.delete(key);
      await this.teardownManagedSession(managed);
    }
    if (opts?.clearPersistedSession) {
      const dir = opts.projectDir ?? managed?.projectDir;
      if (dir) {
        removePersistedSession(resolvePersistedSessionPath(dir, participantKind, participantId));
      }
    }
  }

  async resetSession(
    projectId: string,
    participantKind: AcpParticipantKind,
    participantId: string,
    projectDir: string,
  ): Promise<void> {
    await this.disposeParticipant(projectId, participantKind, participantId, {
      clearPersistedSession: true,
      projectDir,
    });
  }

  async disposeProject(projectId: string): Promise<void> {
    const targets: ManagedAcpSession[] = [];
    for (const [key, managed] of this.sessions.entries()) {
      if (managed.projectId === projectId) {
        this.sessions.delete(key);
        targets.push(managed);
      }
    }
    await Promise.all(targets.map((m) => this.teardownManagedSession(m)));
  }

  /**
   * Tears down all active ACP sessions for `projectId` AND removes persisted `.acp-session.json`
   * / `puppets/.acp-sessions/*.json` files on disk so checkpoint restores and campaign resets
   * never resume future-branch ACP memory via `session/load`.
   */
  async resetProjectSessions(projectId: string, projectDir: string): Promise<void> {
    await this.disposeProject(projectId);
    try {
      const playersDir = path.join(projectDir, 'players');
      if (fs.existsSync(playersDir)) {
        for (const entry of fs.readdirSync(playersDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          removePersistedSession(path.join(playersDir, entry.name, '.acp-session.json'));
        }
      }
    } catch {
      // ignore cleanup error
    }
    try {
      const puppetSessionsDir = path.join(projectDir, 'puppets', '.acp-sessions');
      if (fs.existsSync(puppetSessionsDir)) {
        fs.rmSync(puppetSessionsDir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup error
    }
  }

  async disposeAll(): Promise<void> {
    const targets = Array.from(this.sessions.values());
    this.sessions.clear();
    await Promise.all(targets.map((m) => this.teardownManagedSession(m)));
  }

  async runParticipantPrompt(params: AcpRunPromptParams): Promise<AcpRunPromptResult> {
    const { ctx, config, mcpUrlBase, tools } = params;
    const key = makeParticipantKey(ctx.projectId, ctx.participantKind, ctx.participantId);
    const cwd = config.cwd || ctx.projectDir;
    const effectiveBashEnabled =
      ctx.participantKind === 'puppet'
        ? false
        : Boolean(ctx.bashEnabled ?? ctx.agentProfile?.bashEnabled ?? false);
    const fingerprint = computeConfigFingerprint(config, cwd, mcpUrlBase, effectiveBashEnabled);

    const existing = this.sessions.get(key);
    if (existing && (!existing.client.isRunning() || existing.configFingerprint !== fingerprint)) {
      this.sessions.delete(key);
      await this.teardownManagedSession(existing);
    }

    let managed = this.sessions.get(key);
    if (!managed) {
      managed = await this.createManagedSession({
        key,
        ctx,
        config,
        cwd,
        mcpUrlBase,
        tools,
        effectiveBashEnabled,
        fingerprint,
      });
      this.sessions.set(key, managed);
    } else {
      managed.latestCtx = ctx;
      this.mcpRegistry.updateSessionTools(managed.mcpToken, tools);
    }

    // Serialize turns per participant so streaming chunks & callbacks never interleave
    const prevTail = managed.tailPromise;
    let releaseQueue!: () => void;
    managed.tailPromise = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });

    await prevTail;

    try {
      // Re-verify process liveness after waiting in queue
      if (!managed.client.isRunning()) {
        this.sessions.delete(key);
        await this.teardownManagedSession(managed);
        managed = await this.createManagedSession({
          key,
          ctx,
          config,
          cwd,
          mcpUrlBase,
          tools,
          effectiveBashEnabled,
          fingerprint,
        });
        this.sessions.set(key, managed);
      } else {
        managed.latestCtx = ctx;
        this.mcpRegistry.updateSessionTools(managed.mcpToken, tools);
      }

      return await this.executePromptOnSession(managed, params);
    } finally {
      releaseQueue();
    }
  }

  private async createManagedSession(args: {
    key: string;
    ctx: AcpParticipantContext;
    config: AcpCommandConfig;
    cwd: string;
    mcpUrlBase: string;
    tools: AcpRunPromptParams['tools'];
    effectiveBashEnabled: boolean;
    fingerprint: string;
  }): Promise<ManagedAcpSession> {
    const { key, ctx, config, cwd, mcpUrlBase, tools, effectiveBashEnabled, fingerprint } = args;
    const handshakeTimeout = Math.min(
      config.timeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
      DEFAULT_HANDSHAKE_TIMEOUT_MS,
    );

    const registeredMcp = this.mcpRegistry.registerSession({
      tools,
      sessionKey: key,
      participantKind: ctx.participantKind,
      participantId: ctx.participantId,
      participantName: ctx.participantName,
    });
    const mcpUrl = this.mcpRegistry.buildEndpointUrl(mcpUrlBase, registeredMcp.token);

    const client = new StdioAcpClient({
      command: config.command.trim(),
      args: config.args ? [...config.args] : [],
      cwd,
      env: config.env,
      defaultTimeoutMs: config.timeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
    });

    const terminalManager = new AcpTerminalManager();

    const managed: ManagedAcpSession = {
      key,
      projectId: ctx.projectId,
      projectDir: ctx.projectDir,
      participantKind: ctx.participantKind,
      participantId: ctx.participantId,
      participantName: ctx.participantName,
      configFingerprint: fingerprint,
      cwd,
      client,
      terminalManager,
      mcpToken: registeredMcp.token,
      sessionId: '',
      agentCapabilities: {},
      needsContextBootstrap: true,
      activeTurn: null,
      latestCtx: ctx,
      tailPromise: Promise.resolve(),
    };

    // Bind handlers BEFORE initialize/session/load so reverse requests work immediately
    // while `activeTurn === null` naturally suppresses `session/load` history replay updates.
    client.setNotificationHandler((method, params) => {
      this.handleNotification(managed, method, params);
    });
    client.setRequestHandler((method, params) => {
      return this.handleReverseRequest(managed, method, params);
    });
    client.setExitHandler(() => {
      if (this.sessions.get(key) === managed) {
        this.sessions.delete(key);
      }
      managed.terminalManager.releaseAll();
      this.mcpRegistry.unregisterSession(managed.mcpToken);
    });

    try {
      await client.start();

      // Role-scoped clientCapabilities (protocol-level defense in depth)
      const clientCapabilities =
        ctx.participantKind === 'puppet'
          ? {
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
            }
          : {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: effectiveBashEnabled,
            };

      const initRes = await client.sendRequest<AcpInitializeResult>(
        'initialize',
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities,
          clientInfo: ACP_CLIENT_INFO,
        },
        handshakeTimeout,
      );

      managed.agentInfo = initRes.agentInfo;
      managed.agentCapabilities = (initRes.agentCapabilities ?? {}) as AcpAgentCapabilities;
      const authMethods = Array.isArray(initRes.authMethods)
        ? (initRes.authMethods as AcpAuthMethod[])
        : [];

      let authenticated = false;
      if (config.authMethodId) {
        await performAcpAuthenticate(client, config.authMethodId, handshakeTimeout);
        authenticated = true;
      }

      const supportsHttpMcp = managed.agentCapabilities.mcpCapabilities?.http === true;
      const mcpServers = [
        buildAcpMcpServerEntry({
          mcpUrl,
          supportsHttp: supportsHttpMcp,
          serverName: TRPG_MCP_SERVER_NAME,
        }),
      ];

      const persistedPath = resolvePersistedSessionPath(
        ctx.projectDir,
        ctx.participantKind,
        ctx.participantId,
      );
      const persisted = readPersistedSession(persistedPath);
      const canTryLoad =
        managed.agentCapabilities.loadSession === true &&
        persisted !== null &&
        persisted.command === config.command.trim() &&
        JSON.stringify(persisted.args) === JSON.stringify(config.args ?? []);

      let loaded = false;
      if (canTryLoad && persisted) {
        try {
          // During session/load, managed.activeTurn is null, so all historical
          // session/update replay frames are silently ignored per ACP spec.
          const loadRes = await client.sendRequest<Record<string, unknown>>(
            'session/load',
            {
              sessionId: persisted.sessionId,
              cwd,
              mcpServers,
            },
            handshakeTimeout,
          );
          managed.sessionId = persisted.sessionId;
          managed.needsContextBootstrap = false;
          const opts = extractAcpSessionOptions(loadRes);
          managed.modelConfigId = opts.modelConfigId;
          managed.modeConfigId = opts.modeConfigId;
          managed.appliedModel = opts.currentModel;
          managed.appliedModeId = opts.currentMode;
          loaded = true;
        } catch {
          // Seamless fallback to session/new if persisted session cannot be loaded
          loaded = false;
        }
      }

      if (!loaded) {
        let newRes: AcpSessionNewResult;
        try {
          newRes = await client.sendRequest<AcpSessionNewResult>(
            'session/new',
            { cwd, mcpServers },
            handshakeTimeout,
          );
        } catch (err) {
          if (!authenticated && authMethods.length > 0 && isAuthRequiredError(err)) {
            await performAcpAuthenticate(client, authMethods[0].id, handshakeTimeout);
            newRes = await client.sendRequest<AcpSessionNewResult>(
              'session/new',
              { cwd, mcpServers },
              handshakeTimeout,
            );
          } else {
            throw err;
          }
        }

        if (!newRes.sessionId || typeof newRes.sessionId !== 'string') {
          throw new AcpError('PROTOCOL_ERROR', 'ACP session/new 未返回有效的 sessionId。');
        }

        managed.sessionId = newRes.sessionId;
        managed.needsContextBootstrap = true;
        const opts = extractAcpSessionOptions(newRes as Record<string, unknown>);
        managed.modelConfigId = opts.modelConfigId;
        managed.modeConfigId = opts.modeConfigId;
        managed.appliedModel = opts.currentModel;
        managed.appliedModeId = opts.currentMode;

        writePersistedSession(persistedPath, {
          sessionId: newRes.sessionId,
          command: config.command.trim(),
          args: config.args ? [...config.args] : [],
          cwd,
          updatedAt: new Date().toISOString(),
        });
      }

      return managed;
    } catch (err) {
      terminalManager.releaseAll();
      this.mcpRegistry.unregisterSession(registeredMcp.token);
      await client.close();
      throw err;
    }
  }

  private async executePromptOnSession(
    managed: ManagedAcpSession,
    params: AcpRunPromptParams,
  ): Promise<AcpRunPromptResult> {
    const { ctx, config, promptText, images, abortSignal } = params;
    const configTimeout = Math.min(config.timeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS, 15_000);
    const promptTimeout = config.timeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS;

    // Apply requested model / mode if changed (gracefully ignoring unsupported methods)
    await this.applyModelAndModeIfNeeded(managed, config, configTimeout);

    // Prepend stable prefix role context on the first turn of a newly created session
    let finalPromptText = promptText;
    const isBootstrapTurn = managed.needsContextBootstrap;
    if (isBootstrapTurn) {
      const bootstrapPrefix = loadAcpBootstrapContext(ctx);
      if (bootstrapPrefix) {
        finalPromptText = `${bootstrapPrefix}\n\n${promptText}`;
      }
    }

    const promptBlocks: AcpPromptContentBlock[] = [{ type: 'text', text: finalPromptText }];

    if (
      images &&
      images.length > 0 &&
      managed.agentCapabilities.promptCapabilities?.image === true
    ) {
      for (const img of images) {
        if (!img?.dataBase64 || !img?.mimeType) continue;
        promptBlocks.push({
          type: 'image',
          mimeType: img.mimeType,
          data: img.dataBase64,
        });
      }
    }

    const turn: ActivePromptTurn = {
      ctx,
      cwd: managed.cwd,
      text: '',
      thoughts: '',
      toolTrace: [],
      toolCallIndex: new Map(),
      toolTitles: new Map(),
      onTextDelta: params.onTextDelta,
      onThoughtDelta: params.onThoughtDelta,
      onToolTrace: params.onToolTrace,
      onToolEvent: params.onToolEvent,
      onHostFileWritten: params.onHostFileWritten,
    };

    managed.activeTurn = turn;

    const onAbort = () => {
      if (managed.client.isRunning()) {
        managed.client.sendNotification('session/cancel', {
          sessionId: managed.sessionId,
        });
      }
    };

    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
      } else {
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }
    }

    try {
      const res = await managed.client.sendRequest<Record<string, unknown>>(
        'session/prompt',
        {
          sessionId: managed.sessionId,
          prompt: promptBlocks,
        },
        promptTimeout,
      );

      if (isBootstrapTurn) {
        managed.needsContextBootstrap = false;
      }

      const stopReason =
        typeof res.stopReason === 'string' && res.stopReason.trim()
          ? res.stopReason.trim()
          : 'end_turn';

      return {
        text: turn.text,
        thoughts: turn.thoughts,
        toolTrace: turn.toolTrace,
        stopReason,
        sessionId: managed.sessionId,
      };
    } finally {
      if (abortSignal) {
        abortSignal.removeEventListener('abort', onAbort);
      }
      if (managed.activeTurn === turn) {
        managed.activeTurn = null;
      }
    }
  }

  private async applyModelAndModeIfNeeded(
    managed: ManagedAcpSession,
    config: AcpCommandConfig,
    timeoutMs: number,
  ): Promise<void> {
    if (config.model && config.model !== managed.appliedModel) {
      let applied = false;
      if (managed.modelConfigId) {
        try {
          const res = await managed.client.sendRequest<Record<string, unknown>>(
            'session/set_config_option',
            {
              sessionId: managed.sessionId,
              configId: managed.modelConfigId,
              value: config.model,
            },
            timeoutMs,
          );
          const updated = extractAcpSessionOptions(res);
          managed.appliedModel = updated.currentModel ?? config.model;
          applied = true;
        } catch {
          applied = false;
        }
      }
      if (!applied) {
        try {
          await managed.client.sendRequest(
            'session/set_model',
            {
              sessionId: managed.sessionId,
              modelId: config.model,
            },
            timeoutMs,
          );
          managed.appliedModel = config.model;
        } catch {
          // Ignore unsupported model switching on minimal ACP agents
        }
      }
    }

    if (config.modeId && config.modeId !== managed.appliedModeId) {
      let applied = false;
      if (managed.modeConfigId) {
        try {
          const res = await managed.client.sendRequest<Record<string, unknown>>(
            'session/set_config_option',
            {
              sessionId: managed.sessionId,
              configId: managed.modeConfigId,
              value: config.modeId,
            },
            timeoutMs,
          );
          const updated = extractAcpSessionOptions(res);
          managed.appliedModeId = updated.currentMode ?? config.modeId;
          applied = true;
        } catch {
          applied = false;
        }
      }
      if (!applied) {
        try {
          await managed.client.sendRequest(
            'session/set_mode',
            {
              sessionId: managed.sessionId,
              modeId: config.modeId,
            },
            timeoutMs,
          );
          managed.appliedModeId = config.modeId;
        } catch {
          // Ignore unsupported mode switching on minimal ACP agents
        }
      }
    }
  }

  private handleNotification(
    managed: ManagedAcpSession,
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (method !== 'session/update') return;
    if (
      typeof params.sessionId === 'string' &&
      managed.sessionId &&
      params.sessionId !== managed.sessionId
    ) {
      return;
    }

    const update = params.update as Record<string, unknown> | undefined;
    if (!update || typeof update !== 'object') return;

    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';

    // Session-level metadata updates (safe to process anytime)
    if (kind === 'current_mode_update') {
      if (typeof update.currentModeId === 'string' && update.currentModeId) {
        managed.appliedModeId = update.currentModeId;
      }
      return;
    }
    if (kind === 'config_option_update') {
      const opts = extractAcpSessionOptions(update);
      if (opts.modelConfigId) managed.modelConfigId = opts.modelConfigId;
      if (opts.modeConfigId) managed.modeConfigId = opts.modeConfigId;
      if (opts.currentModel) managed.appliedModel = opts.currentModel;
      if (opts.currentMode) managed.appliedModeId = opts.currentMode;
      return;
    }

    // Turn-scoped streaming updates: ONLY process when a `session/prompt` turn is active.
    // This strictly isolates `session/load` history replay from leaking into new prompts.
    const turn = managed.activeTurn;
    if (!turn) return;

    if (kind === 'agent_message_chunk') {
      const delta = extractTextFromUpdateContent(update.content);
      if (!delta) return;
      turn.text += delta;
      try {
        turn.onTextDelta?.(delta, turn.text);
      } catch {
        // isolate UI callback error
      }
      return;
    }

    if (kind === 'agent_thought_chunk') {
      const delta = extractTextFromUpdateContent(update.content);
      if (!delta) return;
      turn.thoughts += delta;
      try {
        turn.onThoughtDelta?.(delta, turn.thoughts);
      } catch {
        // isolate UI callback error
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolCallId =
        typeof update.toolCallId === 'string' && update.toolCallId
          ? update.toolCallId
          : `call_${turn.toolTrace.length + 1}`;
      const existingTitle = turn.toolTitles.get(toolCallId) ?? '';
      const step = summarizeToolUpdate(update, existingTitle);
      if (step.tool) {
        turn.toolTitles.set(toolCallId, step.tool);
      }

      const existingIdx = turn.toolCallIndex.get(toolCallId);
      if (existingIdx !== undefined) {
        turn.toolTrace[existingIdx] = step;
      } else {
        turn.toolCallIndex.set(toolCallId, turn.toolTrace.length);
        turn.toolTrace.push(step);
      }

      const toolEvent: AcpToolUpdateEvent = {
        eventType: kind,
        toolCallId,
        title: step.tool,
        kind: typeof update.kind === 'string' ? update.kind : undefined,
        status: typeof update.status === 'string' ? update.status : undefined,
        rawInput: update.rawInput,
        content: update.content,
      };

      try {
        turn.onToolTrace?.(step);
        turn.onToolEvent?.(toolEvent);
      } catch {
        // isolate callback error
      }
      return;
    }

    // Known non-streaming or informational ACP sessionUpdate variants
    // (`user_message_chunk`, `plan`, `available_commands_update`, etc.) and future variants:
    // silently ignored for forward compatibility.
  }

  private async handleReverseRequest(
    managed: ManagedAcpSession,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const ctx = managed.activeTurn?.ctx ?? managed.latestCtx;
    const cwd = managed.activeTurn?.cwd ?? managed.cwd;

    if (method === 'session/request_permission') {
      const registeredTools = this.mcpRegistry.getToolNames(managed.mcpToken);
      const evaluation = evaluateAcpPermissionRequest(
        ctx,
        params as AcpRequestPermissionParams,
        registeredTools,
        cwd,
      );
      return evaluation.response;
    }

    if (method === 'fs/read_text_file') {
      return handleAcpFsReadTextFile(
        ctx,
        params as unknown as AcpFsReadTextFileParams,
        cwd,
      );
    }

    if (method === 'fs/write_text_file') {
      return handleAcpFsWriteTextFile(
        ctx,
        params as unknown as AcpFsWriteTextFileParams,
        {
          cwd,
          onHostFileWritten: managed.activeTurn?.onHostFileWritten,
        },
      );
    }

    if (method.startsWith('terminal/')) {
      return managed.terminalManager.handleRequest(ctx, method, params, cwd);
    }

    throw new AcpError('PROTOCOL_ERROR', `Client method not supported: ${method}`, -32601);
  }

  private async teardownManagedSession(managed: ManagedAcpSession): Promise<void> {
    managed.activeTurn = null;
    managed.terminalManager.releaseAll();

    if (
      managed.client.isRunning() &&
      managed.sessionId &&
      managed.agentCapabilities.sessionCapabilities?.close
    ) {
      try {
        await managed.client.sendRequest(
          'session/close',
          { sessionId: managed.sessionId },
          2_000,
        );
      } catch {
        // best-effort close
      }
    }

    await managed.client.close();
    this.mcpRegistry.unregisterSession(managed.mcpToken);
  }
}
