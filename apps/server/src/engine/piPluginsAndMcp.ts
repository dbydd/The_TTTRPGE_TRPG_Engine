import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  LoadedMcpConfig,
  McpServerConfig,
  McpServerEntry,
} from '@earendil-works/pi-coding-agent';
import type {
  CampaignSnapshot,
  McpServerConfigItem,
  PiAgentProfile,
} from '../types';

function readMcpJsonFile(filePath: string): {
  mcpServers?: Record<string, McpServerConfigItem>;
  autoEnableCodemode?: boolean;
  error?: string;
} {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
      mcpServers?: Record<string, McpServerConfigItem>;
      autoEnableCodemode?: boolean;
    };
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      mcpServers:
        parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {},
      autoEnableCodemode:
        typeof parsed.autoEnableCodemode === 'boolean' ? parsed.autoEnableCodemode : undefined,
    };
  } catch (err) {
    return { error: `解析 ${filePath} 失败: ${String(err)}` };
  }
}

function isFullServerDef(item: McpServerConfigItem): boolean {
  return Boolean(
    (typeof item.command === 'string' && item.command.trim().length > 0) ||
      (typeof item.url === 'string' && item.url.trim().length > 0)
  );
}

function toPiMcpServerConfig(item: McpServerConfigItem): McpServerConfig | null {
  const base = {
    enabled: item.enabled ?? true,
    exposure: item.exposure ?? 'codemode',
    ...(item.description ? { description: item.description } : {}),
    ...(typeof item.timeout === 'number' ? { timeout: item.timeout } : {}),
    ...(item.toolExposure ? { toolExposure: item.toolExposure } : {}),
  };

  if (typeof item.command === 'string' && item.command.trim()) {
    return {
      ...base,
      command: item.command.trim(),
      ...(Array.isArray(item.args) ? { args: item.args.map(String) } : {}),
      ...(item.env ? { env: item.env } : {}),
      ...(item.cwd ? { cwd: item.cwd } : {}),
    } as McpServerConfig;
  }

  if (typeof item.url === 'string' && item.url.trim()) {
    return {
      ...base,
      url: item.url.trim(),
      ...(item.headers ? { headers: item.headers } : {}),
    } as McpServerConfig;
  }

  return null;
}

/**
 * Resolves layered MCP server configuration for one Pi AgentSession:
 *   Layer 1 (global disk):   <project-dir>/.pi/mcp.json
 *   Layer 2 (global UI):     project.json -> modelConfig.mcpServers
 *   Layer 3 (agent disk):    <project-dir>/players/<agentId>/.pi-agent/mcp.json
 *   Layer 4 (agent UI):      players/<agentId>/profile.json -> mcpServers
 *
 * Follows Pi's exact override semantics:
 * - An override entry without `command` / `url` patches only `enabled` / `exposure` / `toolExposure`
 *   on top of the inherited global server (e.g. `{ "web-search": { "enabled": false } }`).
 * - An entry with `command` or `url` defines or replaces the server.
 */
export function resolveAgentMcpConfig(params: {
  projectDir: string;
  agentDir: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
}): LoadedMcpConfig {
  const { projectDir, agentDir, camp, agent } = params;
  const errors: string[] = [];
  const map = new Map<string, McpServerEntry>();

  const projectMcpPath = path.join(projectDir, '.pi', 'mcp.json');
  const agentMcpPath = path.join(agentDir, 'mcp.json');

  const diskGlobal = readMcpJsonFile(projectMcpPath);
  if (diskGlobal.error) errors.push(diskGlobal.error);
  const diskAgent = readMcpJsonFile(agentMcpPath);
  if (diskAgent.error) errors.push(diskAgent.error);

  const applyLayer = (
    servers: Record<string, McpServerConfigItem> | undefined,
    source: string,
    scope: 'global' | 'project',
    isOverrideLayer: boolean
  ) => {
    if (!servers || typeof servers !== 'object') return;
    for (const [rawName, rawCfg] of Object.entries(servers)) {
      const name = rawName.trim();
      if (!name || !rawCfg || typeof rawCfg !== 'object') continue;

      if (isFullServerDef(rawCfg)) {
        const compiled = toPiMcpServerConfig(rawCfg);
        if (compiled) {
          map.set(name, { name, config: compiled, source, scope });
        }
      } else if (isOverrideLayer) {
        const existing = map.get(name);
        if (existing) {
          existing.config = {
            ...existing.config,
            ...(typeof rawCfg.enabled === 'boolean' ? { enabled: rawCfg.enabled } : {}),
            ...(rawCfg.exposure ? { exposure: rawCfg.exposure } : {}),
            ...(rawCfg.toolExposure ? { toolExposure: rawCfg.toolExposure } : {}),
            ...(rawCfg.description ? { description: rawCfg.description } : {}),
            ...(typeof rawCfg.timeout === 'number' ? { timeout: rawCfg.timeout } : {}),
          } as McpServerConfig;
          existing.override = source;
        }
      } else {
        errors.push(`MCP 服务器「${name}」(${source}) 缺少 command 或 url，已忽略。`);
      }
    }
  };

  applyLayer(diskGlobal.mcpServers, projectMcpPath, 'project', false);
  applyLayer(camp.modelConfig.mcpServers, 'project.json#modelConfig.mcpServers', 'project', false);
  applyLayer(diskAgent.mcpServers, agentMcpPath, 'global', true);
  applyLayer(agent.mcpServers, `players/${agent.id}/profile.json#mcpServers`, 'global', true);

  return {
    servers: [...map.values()],
    autoEnableCodemode: diskAgent.autoEnableCodemode ?? diskGlobal.autoEnableCodemode ?? true,
    errors,
    projectConfig: projectMcpPath,
  };
}

function isPackageSpec(entry: string): boolean {
  return /^(?:npm:|git:|https?:\/\/|github:)/i.test(entry);
}

function resolveExistingLocalPath(raw: string, baseDir: string): string | null {
  const expanded = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
  const candidate = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(baseDir, expanded);
  return fs.existsSync(candidate) ? candidate : null;
}

/**
 * Discovers real Pi Extensions, Skills, and Packages for an agent from:
 * - <project-dir>/.pi/extensions & .pi/skills (shared project plugins)
 * - <project-dir>/players/<agentId>/.pi-agent/extensions & skills (agent-specific plugins)
 * - Optional ~/.pi/agent/extensions & skills (when `inheritHostPiPlugins` is enabled)
 * - Configured `camp.modelConfig.piExtensions`, `camp.modelConfig.piSkills`, and `agent.plugins`
 *   (gracefully ignoring legacy descriptive labels like "dice-engine" that aren't files or packages)
 */
function addExtensionPathOrDir(target: Set<string>, rawPath: string): void {
  if (!fs.existsSync(rawPath)) return;
  const resolved = path.resolve(rawPath);
  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    target.add(resolved);
    return;
  }
  if (!stat.isDirectory()) return;

  // If this directory itself is an extension package/module, add it directly
  if (
    fs.existsSync(path.join(resolved, 'index.ts')) ||
    fs.existsSync(path.join(resolved, 'index.js')) ||
    fs.existsSync(path.join(resolved, 'index.mjs')) ||
    fs.existsSync(path.join(resolved, 'package.json'))
  ) {
    target.add(resolved);
    return;
  }

  // Otherwise treat it as a container folder (like .pi/extensions/) and expand its children
  for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const child = path.join(resolved, entry.name);
    if (entry.isFile() && /\.(?:ts|js|mjs|cjs)$/i.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      target.add(child);
    } else if (entry.isDirectory()) {
      if (
        fs.existsSync(path.join(child, 'index.ts')) ||
        fs.existsSync(path.join(child, 'index.js')) ||
        fs.existsSync(path.join(child, 'index.mjs')) ||
        fs.existsSync(path.join(child, 'package.json'))
      ) {
        target.add(child);
      }
    }
  }
}

export function resolveAgentPiPluginPaths(params: {
  projectDir: string;
  agentDir: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
}): {
  extensionPaths: string[];
  skillPaths: string[];
  packages: string[];
} {
  const { projectDir, agentDir, camp, agent } = params;
  const extSet = new Set<string>();
  const skillSet = new Set<string>();
  const pkgSet = new Set<string>();

  const addIfExists = (target: Set<string>, p: string) => {
    if (fs.existsSync(p)) target.add(path.resolve(p));
  };

  // 1. Standard project-level & per-agent Pi plugin directories
  addExtensionPathOrDir(extSet, path.join(projectDir, '.pi', 'extensions'));
  addIfExists(skillSet, path.join(projectDir, '.pi', 'skills'));
  addExtensionPathOrDir(extSet, path.join(agentDir, 'extensions'));
  addIfExists(skillSet, path.join(agentDir, 'skills'));

  // 2. Optional host Pi CLI plugins (~/.pi/agent/extensions & skills)
  if (camp.modelConfig.inheritHostPiPlugins) {
    const hostPiDir = path.join(os.homedir(), '.pi', 'agent');
    addExtensionPathOrDir(extSet, path.join(hostPiDir, 'extensions'));
    addIfExists(skillSet, path.join(hostPiDir, 'skills'));
  }

  // 3. Explicit project-level extension / skill configs
  for (const raw of camp.modelConfig.piExtensions || []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (isPackageSpec(trimmed)) {
      pkgSet.add(trimmed);
    } else if (trimmed.startsWith('builtin:')) {
      extSet.add(trimmed);
    } else {
      const resolved = resolveExistingLocalPath(trimmed, projectDir);
      if (resolved) addExtensionPathOrDir(extSet, resolved);
    }
  }

  for (const raw of camp.modelConfig.piSkills || []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const resolved = resolveExistingLocalPath(trimmed, projectDir);
    if (resolved) skillSet.add(resolved);
  }

  // 4. Per-agent `agent.plugins` (supports real paths, SKILL.md dirs, npm:/git: packages; ignores legacy display tags)
  for (const raw of agent.plugins || []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (isPackageSpec(trimmed)) {
      pkgSet.add(trimmed);
      continue;
    }
    if (trimmed.startsWith('builtin:')) {
      extSet.add(trimmed);
      continue;
    }
    // Check relative to agentDir first, then projectDir
    const resolved =
      resolveExistingLocalPath(trimmed, agentDir) ||
      resolveExistingLocalPath(trimmed, projectDir);
    if (!resolved) continue;
    if (
      resolved.endsWith('SKILL.md') ||
      (fs.statSync(resolved).isDirectory() && fs.existsSync(path.join(resolved, 'SKILL.md')))
    ) {
      skillSet.add(resolved);
    } else {
      addExtensionPathOrDir(extSet, resolved);
    }
  }

  return {
    extensionPaths: [...extSet],
    skillPaths: [...skillSet],
    packages: [...pkgSet],
  };
}

export function isAgentCodemodeEnabled(agent: PiAgentProfile, camp: CampaignSnapshot): boolean {
  if (typeof agent.codemodeEnabled === 'boolean') return agent.codemodeEnabled;
  if (typeof camp.modelConfig.codemodeEnabled === 'boolean') return camp.modelConfig.codemodeEnabled;
  return true; // Default ON for Agent Zone!
}

/**
 * Dual global + per-agent switch for Pi built-in `bash` tool execution:
 * 1. Explicit per-agent override (`agent.bashEnabled === true | false`) always wins.
 * 2. Otherwise inherits global project setting (`camp.modelConfig.bashEnabled`).
 * 3. Safe default: `false` (off unless opted in globally or for a specific agent).
 */
export function isAgentBashEnabled(agent: PiAgentProfile, camp: CampaignSnapshot): boolean {
  if (typeof agent.bashEnabled === 'boolean') return agent.bashEnabled;
  return camp.modelConfig.bashEnabled === true;
}
