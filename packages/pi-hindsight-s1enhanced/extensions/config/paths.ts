/**
 * Pi-only runtime config paths (with explicit multi-agent headless override support).
 *
 * Resolution order:
 *   1. Explicit `options.agentDir` (used by multi-agent headless hosts like TTTRPGE)
 *   2. `PI_CODING_AGENT_DIR` / `PI_CONFIG_DIR`
 *   3. Live session file (`<config dir>/agent/sessions/<project>/<file>.jsonl`)
 *   4. `@earendil-works/pi-coding-agent` (`CONFIG_DIR_NAME`, `getAgentDir`)
 *   5. `$HOME/.pi/agent`
 */
import { basename, dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

const CONFIG_DIR_FALLBACK = ".pi";
const AGENT_DIR_NAME = "agent";
const SESSIONS_DIR_NAME = "sessions";
const SESSION_FILE_SUFFIX = ".jsonl";

export interface HostPathsOptions {
  /** Environment to resolve from; defaults to the live process env. */
  env?: NodeJS.ProcessEnv | undefined;
  /** Session file of the live session, when its caller knows it. */
  sessionFile?: string | undefined;
  /** Explicit per-agent config directory (multi-agent headless hosts). */
  agentDir?: string | undefined;
  /** When true, never fall back to host global `~/.pi/agent/hindsight.json`. */
  ignoreHostGlobalConfig?: boolean | undefined;
}

let runtimeSessionFile: string | undefined;

/** Session file of the live session; in-memory sessions have none. */
export function setRuntimeSessionFile(sessionFile: string | undefined): void {
  runtimeSessionFile = sessionFile;
}

/** No-op retained for lifecycle call-site compatibility (Pi-only; OMP probe removed). */
export async function probeHostDirs(): Promise<void> {}

export function resetHostProbe(): void {}

/**
 * Agent dir behind a session file:
 * `<config dir>/agent/sessions/<project>/<file>.jsonl`.
 */
export function agentDirFromSessionFile(sessionFile: string | undefined): string | undefined {
  if (!sessionFile || !sessionFile.endsWith(SESSION_FILE_SUFFIX)) return undefined;
  const projectDir = dirname(sessionFile);
  const sessionsDir = dirname(projectDir);
  const agentDir = dirname(sessionsDir);
  if (basename(sessionsDir) !== SESSIONS_DIR_NAME) return undefined;
  if (basename(agentDir) !== AGENT_DIR_NAME) return undefined;
  if (projectDir === sessionsDir || agentDir === sessionsDir) return undefined;
  return agentDir;
}

function hostReportedString(read: () => unknown): string | undefined {
  try {
    const value = read();
    return typeof value === "string" && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function configDirNameFromAgentDir(agentDir: string): string | undefined {
  const name = basename(dirname(agentDir));
  return name.length > 0 && name !== "/" && name !== "." ? name : undefined;
}

function liveHostAgentDir(): string | undefined {
  return hostReportedString(getAgentDir);
}

interface HostProfile {
  agentDir: string | undefined;
  configDirName: string;
}

function hostProfile(options: HostPathsOptions): HostProfile {
  const env = options.env ?? process.env;
  const live = env === process.env;
  const sessionFile = options.sessionFile ?? (live ? runtimeSessionFile : undefined);
  const sessionAgentDir = agentDirFromSessionFile(sessionFile);
  const sessionDirName = sessionAgentDir ? configDirNameFromAgentDir(sessionAgentDir) : undefined;
  const packageDirName = hostReportedString(() => CONFIG_DIR_NAME);
  const configDirName =
    env.PI_CONFIG_DIR ||
    sessionDirName ||
    (live ? packageDirName : undefined) ||
    CONFIG_DIR_FALLBACK;

  if (options.agentDir) {
    return { agentDir: options.agentDir, configDirName };
  }
  if (options.ignoreHostGlobalConfig) {
    return { agentDir: undefined, configDirName };
  }

  const agentDir =
    env.PI_CODING_AGENT_DIR ||
    sessionAgentDir ||
    (live ? liveHostAgentDir() : undefined) ||
    (env.HOME ? join(env.HOME, configDirName, AGENT_DIR_NAME) : undefined);
  return { agentDir, configDirName };
}

/** Project-local config directory name (".pi"). */
export function hostConfigDirName(options: HostPathsOptions = {}): string {
  return hostProfile(options).configDirName;
}

/** Global or per-agent config directory. */
export function resolveAgentDir(options: HostPathsOptions = {}): string | undefined {
  return hostProfile(options).agentDir;
}

/** Project-local hindsight runtime state directory. */
export function projectStateDir(cwd: string, options: HostPathsOptions = {}): string {
  if (options.agentDir) return join(options.agentDir, "hindsight-state");
  return join(cwd, hostConfigDirName(options), "hindsight");
}

/** Project-local hindsight config base path (without .json/.jsonc). */
export function projectConfigBasePath(cwd: string, options: HostPathsOptions = {}): string {
  return join(cwd, hostConfigDirName(options), "hindsight");
}

/** Global or per-agent hindsight config base path (without .json/.jsonc). */
export function globalConfigBasePath(options: HostPathsOptions = {}): string | undefined {
  const agentDir = resolveAgentDir(options);
  return agentDir === undefined ? undefined : join(agentDir, "hindsight");
}

/** Project-local subagent override base path (without .json/.jsonc). */
export function projectSubagentConfigBasePath(cwd: string, options: HostPathsOptions = {}): string {
  return join(cwd, hostConfigDirName(options), "hindsight-subagent");
}

/** Global subagent override base path (without .json/.jsonc). */
export function globalSubagentConfigBasePath(options: HostPathsOptions = {}): string | undefined {
  const agentDir = resolveAgentDir(options);
  return agentDir === undefined ? undefined : join(agentDir, "hindsight-subagent");
}
