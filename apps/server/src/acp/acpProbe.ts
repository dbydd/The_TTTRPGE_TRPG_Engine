import { StdioAcpClient } from './stdioAcpClient';
import {
  AcpError,
  type AcpAgentCapabilities,
  type AcpAgentInfo,
  type AcpAuthMethod,
  type AcpCommandConfig,
  type AcpConfigOption,
  type AcpDiscoveredOption,
  type AcpInitializeResult,
  type AcpPresetInfo,
  type AcpProbeResult,
  type AcpSessionNewResult,
} from './types';

export const ACP_PROTOCOL_VERSION = 1;
export const ACP_CLIENT_INFO = {
  name: 'tttrpge',
  version: '0.2.0',
} as const;

const DEFAULT_PROBE_TIMEOUT_MS = 12_000;

export interface ExtractedSessionOptions {
  models: AcpDiscoveredOption[];
  currentModel?: string;
  modelConfigId?: string;
  modes: AcpDiscoveredOption[];
  currentMode?: string;
  modeConfigId?: string;
}

function normalizeConfigOptionsList(raw: unknown): AcpDiscoveredOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpDiscoveredOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const value =
      typeof obj.value === 'string'
        ? obj.value
        : typeof obj.modelId === 'string'
          ? obj.modelId
          : typeof obj.id === 'string'
            ? obj.id
            : '';
    if (!value) continue;
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : value;
    const description =
      typeof obj.description === 'string' && obj.description.trim()
        ? obj.description.trim()
        : undefined;
    out.push({ value, name, ...(description ? { description } : {}) });
  }
  return out;
}

/**
 * Extracts normalized `models`, `modes`, current values, and `configOptions` IDs from an ACP
 * `session/new`, `session/load`, or `config_option_update` payload.
 * Compatible with both modern ACP `configOptions` and legacy/standard `models` / `modes` fields.
 */
export function extractAcpSessionOptions(result: Record<string, unknown>): ExtractedSessionOptions {
  let models: AcpDiscoveredOption[] = [];
  let currentModel: string | undefined;
  let modelConfigId: string | undefined;

  let modes: AcpDiscoveredOption[] = [];
  let currentMode: string | undefined;
  let modeConfigId: string | undefined;

  const configOptions = Array.isArray(result.configOptions)
    ? (result.configOptions as AcpConfigOption[])
    : [];

  for (const opt of configOptions) {
    if (!opt || typeof opt !== 'object' || typeof opt.id !== 'string') continue;
    const idLower = opt.id.toLowerCase();
    const catLower = (opt.category ?? '').toLowerCase();

    if (catLower === 'model' || idLower === 'model') {
      modelConfigId = opt.id;
      if (typeof opt.currentValue === 'string' && opt.currentValue) {
        currentModel = opt.currentValue;
      }
      const parsed = normalizeConfigOptionsList(opt.options);
      if (parsed.length > 0) {
        models = parsed;
      }
    } else if (catLower === 'mode' || idLower === 'mode') {
      modeConfigId = opt.id;
      if (typeof opt.currentValue === 'string' && opt.currentValue) {
        currentMode = opt.currentValue;
      }
      const parsed = normalizeConfigOptionsList(opt.options);
      if (parsed.length > 0) {
        modes = parsed;
      }
    }
  }

  // Fallback / supplement from top-level `models` field
  const rawModels = result.models as AcpSessionNewResult['models'] | undefined;
  if (rawModels && typeof rawModels === 'object') {
    if (!currentModel && typeof rawModels.currentModelId === 'string' && rawModels.currentModelId) {
      currentModel = rawModels.currentModelId;
    }
    if (models.length === 0 && Array.isArray(rawModels.availableModels)) {
      models = normalizeConfigOptionsList(rawModels.availableModels);
    }
  }

  // Fallback / supplement from top-level `modes` field
  const rawModes = result.modes as AcpSessionNewResult['modes'] | undefined;
  if (rawModes && typeof rawModes === 'object') {
    if (!currentMode && typeof rawModes.currentModeId === 'string' && rawModes.currentModeId) {
      currentMode = rawModes.currentModeId;
    }
    if (modes.length === 0 && Array.isArray(rawModes.availableModes)) {
      modes = normalizeConfigOptionsList(rawModes.availableModes);
    }
  }

  return {
    models,
    currentModel,
    modelConfigId,
    modes,
    currentMode,
    modeConfigId,
  };
}

export function isAuthRequiredError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  if (
    msg.includes('auth') ||
    msg.includes('unauthenticated') ||
    msg.includes('unauthorized') ||
    msg.includes('login required')
  ) {
    return true;
  }
  if (err instanceof AcpError && (err.rpcCode === -32000 || err.rpcCode === -32002)) {
    return msg.includes('auth') || msg.includes('token') || msg.includes('credential');
  }
  return false;
}

/**
 * Helper shared by probe and session hub: performs optional `authenticate` call when
 * `config.authMethodId` is set or when `session/new` signals authentication is required.
 */
export async function performAcpAuthenticate(
  client: StdioAcpClient,
  methodId: string,
  timeoutMs: number,
): Promise<void> {
  await client.sendRequest('authenticate', { methodId }, timeoutMs);
}

/**
 * Probes an ACP agent CLI command:
 * `spawn` -> `initialize` -> (optional `authenticate`) -> `session/new` -> extract models/modes
 * -> optional `session/close` -> graceful shutdown.
 */
export async function probeAcpAgent(
  config: AcpCommandConfig,
  cwd?: string,
): Promise<AcpProbeResult> {
  const startedAt = Date.now();
  const command = config.command.trim();
  const args = config.args ? [...config.args] : [];
  const effectiveCwd = cwd || config.cwd || process.cwd();
  const timeoutMs = config.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  if (!command) {
    return {
      ok: false,
      command,
      args,
      models: [],
      modes: [],
      latencyMs: Date.now() - startedAt,
      error: 'ACP 命令不能为空。',
    };
  }

  const client = new StdioAcpClient({
    command,
    args,
    cwd: effectiveCwd,
    env: config.env,
    defaultTimeoutMs: timeoutMs,
  });

  try {
    await client.start();

    const initRes = await client.sendRequest<AcpInitializeResult>(
      'initialize',
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: ACP_CLIENT_INFO,
      },
      timeoutMs,
    );

    const agentInfo = initRes.agentInfo as AcpAgentInfo | undefined;
    const capabilities = (initRes.agentCapabilities ?? {}) as AcpAgentCapabilities;
    const authMethods = Array.isArray(initRes.authMethods)
      ? (initRes.authMethods as AcpAuthMethod[])
      : undefined;

    let authenticated = false;
    if (config.authMethodId) {
      await performAcpAuthenticate(client, config.authMethodId, timeoutMs);
      authenticated = true;
    }

    let sessionRes: AcpSessionNewResult;
    try {
      sessionRes = await client.sendRequest<AcpSessionNewResult>(
        'session/new',
        {
          cwd: effectiveCwd,
          mcpServers: [],
        },
        timeoutMs,
      );
    } catch (err) {
      if (!authenticated && authMethods && authMethods.length > 0 && isAuthRequiredError(err)) {
        await performAcpAuthenticate(client, authMethods[0].id, timeoutMs);
        sessionRes = await client.sendRequest<AcpSessionNewResult>(
          'session/new',
          {
            cwd: effectiveCwd,
            mcpServers: [],
          },
          timeoutMs,
        );
      } else {
        throw err;
      }
    }

    const extracted = extractAcpSessionOptions(sessionRes as Record<string, unknown>);

    // Best-effort session/close if advertised by agentCapabilities.sessionCapabilities.close
    if (sessionRes.sessionId && capabilities.sessionCapabilities?.close) {
      try {
        await client.sendRequest(
          'session/close',
          { sessionId: sessionRes.sessionId },
          Math.min(3_000, timeoutMs),
        );
      } catch {
        // ignore close errors during probe cleanup
      }
    }

    return {
      ok: true,
      command,
      args,
      agentInfo,
      capabilities: capabilities as Record<string, unknown>,
      models: extracted.models,
      currentModel: extracted.currentModel,
      modes: extracted.modes,
      currentMode: extracted.currentMode,
      ...(authMethods ? { authMethods } : {}),
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    const stderr = client.getStderrTail();
    const rawMsg = err instanceof Error ? err.message : String(err);
    const errorMsg =
      stderr && !rawMsg.includes(stderr.slice(-120))
        ? `${rawMsg} | stderr: ${stderr.slice(-300)}`
        : rawMsg;

    return {
      ok: false,
      command,
      args,
      models: [],
      modes: [],
      latencyMs: Date.now() - startedAt,
      error: errorMsg,
    };
  } finally {
    await client.close();
  }
}

const KNOWN_ACP_PRESETS: Array<{ id: string; label: string; command: string; args: string[] }> = [
  {
    id: 'omp',
    label: 'OMP (Oh My Pi ACP)',
    command: 'omp',
    args: ['--mode=acp'],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI (ACP)',
    command: 'gemini',
    args: ['--experimental-acp'],
  },
  {
    id: 'codex-acp',
    label: 'Codex ACP',
    command: 'codex-acp',
    args: [],
  },
  {
    id: 'opencode',
    label: 'OpenCode (ACP)',
    command: 'opencode',
    args: ['acp'],
  },
  {
    id: 'claude-code-acp',
    label: 'Claude Code ACP',
    command: 'claude-code-acp',
    args: [],
  },
];

/**
 * Detects locally installed ACP-capable agent CLIs on PATH for one-click frontend presets.
 * Pure PATH lookup via `Bun.which`; does not spawn or invoke any agent.
 */
export function detectInstalledAcpPresets(): AcpPresetInfo[] {
  return KNOWN_ACP_PRESETS.map((preset) => {
    const resolved = Bun.which(preset.command);
    return {
      id: preset.id,
      label: preset.label,
      command: preset.command,
      args: [...preset.args],
      available: Boolean(resolved),
      ...(resolved ? { resolvedPath: resolved } : {}),
    };
  });
}
