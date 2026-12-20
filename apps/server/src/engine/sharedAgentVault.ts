import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentExportBundle,
  CampaignSnapshot,
  PiAgentProfile,
  PuppetCard,
  SharedAgentRef,
  SharedAgentSummary,
} from '../types';

function expandHomeDir(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function sanitizeSharedAgentId(raw: string | undefined, fallback = 'shared-agent'): string {
  const base = (raw || '').trim().toLowerCase();
  const ascii = base
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (ascii) return ascii;
  // Support CJK-only names deterministically via short hash
  if (base) {
    let h = 2166136261;
    for (let i = 0; i < base.length; i++) {
      h ^= base.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `agent-${(h >>> 0).toString(36)}`;
  }
  return fallback;
}

/**
 * Resolves the device-level Shared Agent Vault directory.
 * Precedence:
 * 1. Explicit `vaultDirOverride` (e.g. pinned on `agent.sharedRef.vaultDir`)
 * 2. Project setting `camp.modelConfig.sharedAgentsDir`
 * 3. Environment variable `TTTRPGE_SHARED_AGENTS_DIR`
 * 4. Default device directory `~/.tttrpge/shared-agents`
 */
export function resolveSharedAgentsVaultDir(
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  vaultDirOverride?: string,
  projectDir?: string
): string {
  const candidate =
    expandHomeDir(vaultDirOverride || '') ||
    expandHomeDir(camp?.modelConfig?.sharedAgentsDir || '') ||
    expandHomeDir(process.env.TTTRPGE_SHARED_AGENTS_DIR || '') ||
    path.join(os.homedir(), '.tttrpge', 'shared-agents');
  if (path.isAbsolute(candidate)) {
    return path.resolve(candidate);
  }
  return path.resolve(projectDir || process.cwd(), candidate);
}

export function getSharedAgentDir(vaultDir: string, sharedId: string): string {
  const cleanId = sanitizeSharedAgentId(sharedId);
  const root = path.resolve(vaultDir);
  const target = path.resolve(root, cleanId);
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`非法共享人物卡 ID：${sharedId}`);
  }
  return target;
}

export function getSharedAgentHindsightBankId(sharedId: string): string {
  return `tttrpge-shared-agent-${sanitizeSharedAgentId(sharedId)}`;
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function walkTextFiles(
  rootDir: string,
  prefix = '',
  maxFiles = 80
): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  const walk = (curr: string, relPrefix: string) => {
    if (out.length >= maxFiles || !fs.existsSync(curr)) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(curr, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(curr, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > 512 * 1024) continue;
          out.push({ path: rel, content: fs.readFileSync(full, 'utf8') });
        } catch {
          // skip unreadable/binary
        }
        if (out.length >= maxFiles) return;
      }
    }
  };
  walk(rootDir, prefix);
  return out;
}

function writeSafeRelativeFile(baseDir: string, relPath: string, content: string): boolean {
  const cleaned = relPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^workspace\//, '')
    .replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.startsWith('.')) return false;
  const root = path.resolve(baseDir);
  const abs = path.resolve(root, cleaned);
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return true;
}

/**
 * Reads the live shared `AGENTS.md` if this agent holds an active `sharedRef` with `syncAgentsMd !== false`.
 */
export function readSharedAgentsMd(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile
): { absPath: string; content: string } | null {
  const ref = agent.sharedRef;
  if (!ref?.sharedId || ref.syncAgentsMd === false) return null;
  try {
    const vaultDir = resolveSharedAgentsVaultDir(camp, ref.vaultDir, projectDir);
    const sharedMdPath = path.join(getSharedAgentDir(vaultDir, ref.sharedId), 'AGENTS.md');
    if (!fs.existsSync(sharedMdPath)) return null;
    return {
      absPath: sharedMdPath,
      content: fs.readFileSync(sharedMdPath, 'utf8'),
    };
  } catch {
    return null;
  }
}

/**
 * Write-through syncs `AGENTS.md` to the shared vault when an agent has an active `sharedRef`.
 */
export function writeThroughSharedAgentsMd(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile,
  content: string
): string | null {
  const ref = agent.sharedRef;
  if (!ref?.sharedId || ref.syncAgentsMd === false) return null;
  try {
    const vaultDir = resolveSharedAgentsVaultDir(camp, ref.vaultDir, projectDir);
    const sharedDir = getSharedAgentDir(vaultDir, ref.sharedId);
    fs.mkdirSync(sharedDir, { recursive: true });
    const sharedMdPath = path.join(sharedDir, 'AGENTS.md');
    fs.writeFileSync(sharedMdPath, content, 'utf8');
    const cardPath = path.join(sharedDir, 'agent-card.json');
    const card = readJsonSafe<Record<string, unknown>>(cardPath);
    if (card) {
      card.updatedAt = new Date().toISOString();
      fs.writeFileSync(cardPath, `${JSON.stringify(card, null, 2)}\n`, 'utf8');
    }
    return sharedMdPath;
  } catch {
    return null;
  }
}

/**
 * Write-through syncs a workspace file into `<sharedDir>/workspace/<rel>` when `syncWorkspace !== false`.
 */
export function writeThroughSharedWorkspaceFile(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile,
  workspaceRelPath: string,
  content: string
): boolean {
  const ref = agent.sharedRef;
  if (!ref?.sharedId || ref.syncWorkspace === false) return false;
  try {
    const vaultDir = resolveSharedAgentsVaultDir(camp, ref.vaultDir, projectDir);
    const sharedWsDir = path.join(getSharedAgentDir(vaultDir, ref.sharedId), 'workspace');
    fs.mkdirSync(sharedWsDir, { recursive: true });
    return writeSafeRelativeFile(sharedWsDir, workspaceRelPath, content);
  } catch {
    return false;
  }
}

/**
 * Pulls shared workspace files from `<sharedDir>/workspace/` into `players/<agent.id>/workspace/`
 * without clobbering newer local files when timestamps are newer.
 */
export function syncSharedWorkspaceIntoProject(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile
): number {
  const ref = agent.sharedRef;
  if (!ref?.sharedId || ref.syncWorkspace === false) return 0;
  try {
    const vaultDir = resolveSharedAgentsVaultDir(camp, ref.vaultDir, projectDir);
    const sharedWsDir = path.join(getSharedAgentDir(vaultDir, ref.sharedId), 'workspace');
    if (!fs.existsSync(sharedWsDir)) return 0;
    const localWsDir = path.join(projectDir, 'players', agent.id, 'workspace');
    fs.mkdirSync(localWsDir, { recursive: true });
    let synced = 0;
    const sharedFiles = walkTextFiles(sharedWsDir, '');
    for (const f of sharedFiles) {
      const sharedAbs = path.join(sharedWsDir, f.path);
      const localAbs = path.join(localWsDir, f.path);
      if (fs.existsSync(localAbs)) {
        const sStat = fs.statSync(sharedAbs);
        const lStat = fs.statSync(localAbs);
        if (lStat.mtimeMs >= sStat.mtimeMs) continue;
      }
      if (writeSafeRelativeFile(localWsDir, f.path, f.content)) {
        synced += 1;
      }
    }
    return synced;
  } catch {
    return 0;
  }
}

const STICKER_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

export function resolveSharedVaultStickersDir(
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  projectDir?: string
): string | null {
  const hasConfiguredVault = Boolean(
    camp?.modelConfig?.sharedAgentsDir?.trim() || process.env.TTTRPGE_SHARED_AGENTS_DIR?.trim()
  );
  const vaultDir = resolveSharedAgentsVaultDir(camp, undefined, projectDir);
  const dir = path.join(vaultDir, 'stickers');
  if (!hasConfiguredVault && !fs.existsSync(dir)) return null;
  return dir;
}

export function resolveAgentSharedStickersDir(
  projectDir: string,
  camp: Pick<CampaignSnapshot, 'modelConfig'> | null | undefined,
  agent: Pick<PiAgentProfile, 'sharedRef'>
): string | null {
  const ref = agent.sharedRef;
  if (!ref?.sharedId || ref.syncStickers === false) return null;
  try {
    const vaultDir = resolveSharedAgentsVaultDir(camp, ref.vaultDir, projectDir);
    return path.join(getSharedAgentDir(vaultDir, ref.sharedId), 'stickers');
  } catch {
    return null;
  }
}

export function listStickerFilesInDir(stickersDir: string): string[] {
  if (!stickersDir || !fs.existsSync(stickersDir)) return [];
  try {
    return fs
      .readdirSync(stickersDir)
      .filter((file) => {
        if (file.startsWith('.')) return false;
        const ext = path.extname(file).toLowerCase();
        return STICKER_IMAGE_EXTS.has(ext);
      })
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function readStickerCaptionsMap(stickersDir: string): Record<string, string> {
  const captionFile = path.join(stickersDir, 'captions.json');
  const parsed = readJsonSafe<Record<string, unknown>>(captionFile);
  if (!parsed || typeof parsed !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === 'string' && v.trim()) out[k] = v;
  }
  return out;
}

function writeMergedStickerCaptions(stickersDir: string, entries: Record<string, string>): void {
  if (Object.keys(entries).length === 0) return;
  fs.mkdirSync(stickersDir, { recursive: true });
  const current = readStickerCaptionsMap(stickersDir);
  const merged = { ...current, ...entries };
  fs.writeFileSync(
    path.join(stickersDir, 'captions.json'),
    `${JSON.stringify(merged, null, 2)}\n`,
    'utf8'
  );
}

export function copyStickerFilesBestEffort(
  srcDir: string,
  dstDir: string,
  fileFilter?: (fileName: string, caption?: string) => boolean
): number {
  if (!srcDir || !dstDir || !fs.existsSync(srcDir)) return 0;
  const files = listStickerFilesInDir(srcDir);
  if (files.length === 0) return 0;
  const srcCaptions = readStickerCaptionsMap(srcDir);
  const captionsToCopy: Record<string, string> = {};
  let copied = 0;

  for (const file of files) {
    const stem = file.replace(/\.[^.]+$/, '');
    const caption = srcCaptions[file] || srcCaptions[stem];
    if (fileFilter && !fileFilter(file, caption)) continue;
    fs.mkdirSync(dstDir, { recursive: true });
    const srcAbs = path.join(srcDir, file);
    const dstAbs = path.join(dstDir, file);
    try {
      fs.copyFileSync(srcAbs, dstAbs);
      copied += 1;
      if (srcCaptions[file]) captionsToCopy[file] = srcCaptions[file];
      if (srcCaptions[stem]) captionsToCopy[stem] = srcCaptions[stem];
    } catch {
      // ignore individual copy errors
    }
  }
  if (copied > 0) {
    writeMergedStickerCaptions(dstDir, captionsToCopy);
  }
  return copied;
}

function doesStickerBelongToAgent(
  fileName: string,
  caption: string | undefined,
  agent: Pick<PiAgentProfile, 'id' | 'name' | 'sharedRef'>,
  sharedId: string
): boolean {
  const stem = fileName.replace(/\.[^.]+$/, '');
  const prefixes = [agent.name, agent.id, sharedId]
    .map((s) => (s || '').trim())
    .filter((s) => s.length >= 2);
  for (const p of prefixes) {
    if (
      stem.startsWith(`${p}-`) ||
      stem.startsWith(`${p}_`) ||
      stem.toLowerCase().startsWith(`${p.toLowerCase()}-`) ||
      stem.toLowerCase().startsWith(`${p.toLowerCase()}_`) ||
      stem === p
    ) {
      return true;
    }
  }
  if (caption && agent.name?.trim() && caption.includes(`${agent.name.trim()}专属`)) {
    return true;
  }
  return false;
}

export interface ResolvedAgentPiSessionDir {
  sessionDir: string;
  isShared: boolean;
  sharedId?: string;
}

/**
 * Resolves the authoritative Pi `.pi-sessions` directory for an Agent:
 * - When bound to a shared vault (`agent.sharedRef.sharedId`) with `syncSession !== false`,
 *   stores & resumes `.jsonl` session trees directly inside `<vaultDir>/<sharedId>/.pi-sessions/`.
 * - Otherwise uses the campaign-local `<projectDir>/players/<agent.id>/.pi-sessions/`.
 */
export function resolveAgentPiSessionDir(
  projectDir: string,
  camp: Pick<CampaignSnapshot, 'modelConfig'> | null | undefined,
  agent: Pick<PiAgentProfile, 'id' | 'sharedRef'>
): ResolvedAgentPiSessionDir {
  const localDir = path.join(projectDir, 'players', agent.id, '.pi-sessions');
  const ref = agent.sharedRef;
  if (!ref?.sharedId || ref.syncSession === false) {
    return { sessionDir: localDir, isShared: false };
  }
  try {
    const vaultDir = resolveSharedAgentsVaultDir(camp, ref.vaultDir, projectDir);
    const sharedDir = getSharedAgentDir(vaultDir, ref.sharedId);
    return {
      sessionDir: path.join(sharedDir, '.pi-sessions'),
      isShared: true,
      sharedId: sanitizeSharedAgentId(ref.sharedId),
    };
  } catch {
    return { sessionDir: localDir, isShared: false };
  }
}

export function listPiSessionJsonlFiles(sessionDir: string): Array<{ abs: string; name: string; mtimeMs: number; size: number }> {
  if (!fs.existsSync(sessionDir)) return [];
  try {
    return fs
      .readdirSync(sessionDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.jsonl'))
      .map((d) => {
        const abs = path.join(sessionDir, d.name);
        const stat = fs.statSync(abs);
        return { abs, name: d.name, mtimeMs: stat.mtimeMs, size: stat.size };
      })
      .filter((f) => f.size > 0)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return [];
  }
}

export function findNewestPiSessionJsonl(sessionDir: string): string | null {
  return listPiSessionJsonlFiles(sessionDir)[0]?.abs ?? null;
}

/**
 * Copies Pi `.jsonl` session trees from `srcDir` into `dstDir`, preserving file mtimes and
 * never overwriting a newer (or equally fresh & larger) destination session file.
 */
export function copyPiSessionsBestEffort(srcDir: string, dstDir: string): number {
  if (!srcDir || !dstDir) return 0;
  const srcResolved = path.resolve(srcDir);
  const dstResolved = path.resolve(dstDir);
  if (srcResolved === dstResolved || !fs.existsSync(srcResolved)) return 0;
  const files = listPiSessionJsonlFiles(srcResolved);
  if (files.length === 0) return 0;
  fs.mkdirSync(dstResolved, { recursive: true });
  let copied = 0;
  for (const f of files) {
    const target = path.join(dstResolved, f.name);
    if (fs.existsSync(target)) {
      try {
        const dstStat = fs.statSync(target);
        if (dstStat.mtimeMs > f.mtimeMs || (dstStat.mtimeMs === f.mtimeMs && dstStat.size >= f.size)) {
          continue;
        }
      } catch {
        // overwrite unreadable target
      }
    }
    try {
      fs.copyFileSync(f.abs, target);
      const srcStat = fs.statSync(f.abs);
      fs.utimesSync(target, srcStat.atime, srcStat.mtime);
      copied += 1;
    } catch {
      // ignore individual copy errors
    }
  }
  return copied;
}

function extractRecentPiSessionHighlights(
  projectDir: string,
  camp: CampaignSnapshot,
  agent: PiAgentProfile,
  maxItems = 30
): Array<{ timestamp: string; role: string; text: string }> {
  const resolved = resolveAgentPiSessionDir(projectDir, camp, agent);
  const localDir = path.join(projectDir, 'players', agent.id, '.pi-sessions');
  const newestFile =
    findNewestPiSessionJsonl(resolved.sessionDir) ||
    (resolved.isShared ? findNewestPiSessionJsonl(localDir) : null);
  if (!newestFile) return [];
  try {
    const lines = fs.readFileSync(newestFile, 'utf8').split('\n').filter(Boolean);
    const highlights: Array<{ timestamp: string; role: string; text: string }> = [];
    for (const line of lines.slice(-120)) {
      try {
        const entry = JSON.parse(line) as {
          type?: string;
          timestamp?: string;
          message?: { role?: string; content?: unknown };
          customType?: string;
          content?: unknown;
        };
        if (entry.type === 'message' && entry.message?.role === 'assistant') {
          const blocks = Array.isArray(entry.message.content) ? entry.message.content : [];
          const text = blocks
            .filter(
              (b): b is { type: string; text: string } =>
                Boolean(b && typeof b === 'object' && (b as { type?: string }).type === 'text')
            )
            .map((b) => b.text)
            .join('\n')
            .trim();
          if (text) {
            highlights.push({
              timestamp: entry.timestamp || '',
              role: 'assistant',
              text: text.slice(0, 600),
            });
          }
        } else if (
          entry.type === 'custom_message' &&
          (entry.customType === 'trpg_table_message' || entry.customType === 'trpg_stage_event') &&
          typeof entry.content === 'string'
        ) {
          highlights.push({
            timestamp: entry.timestamp || '',
            role: entry.customType,
            text: entry.content.slice(0, 400),
          });
        }
      } catch {
        // skip malformed line
      }
    }
    return highlights.slice(-maxItems);
  } catch {
    return [];
  }
}

async function fetchHindsightBankMemoriesBestEffort(
  camp: CampaignSnapshot,
  bankId: string
): Promise<Array<Record<string, unknown>>> {
  const hs = camp.modelConfig.hindsight;
  if (!hs?.enabled) return [];
  const baseUrl = (hs.baseUrl || 'http://127.0.0.1:8888').trim().replace(/\/+$/, '');
  if (!baseUrl) return [];
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (hs.apiKey?.trim()) headers.Authorization = `Bearer ${hs.apiKey.trim()}`;

  const parseList = (data: unknown): Array<Record<string, unknown>> => {
    if (Array.isArray(data)) {
      return data.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
    }
    if (data && typeof data === 'object') {
      const obj = data as Record<string, unknown>;
      const list = obj.items ?? obj.memories ?? obj.data;
      if (Array.isArray(list)) {
        return list.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'));
      }
    }
    return [];
  };

  // Modern Hindsight exposes GET /v1/default/banks/{bank_id}/memories/list?limit=...&offset=...
  try {
    const collected: Array<Record<string, unknown>> = [];
    const pageLimit = 200;
    let offset = 0;
    for (let page = 0; page < 5; page += 1) {
      const res = await fetch(
        `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories/list?limit=${pageLimit}&offset=${offset}`,
        { method: 'GET', headers, signal: AbortSignal.timeout(4000) }
      );
      if (res.status === 404 || res.status === 405) break;
      if (!res.ok) return collected;
      const data = (await res.json()) as { items?: unknown[]; total?: number };
      const batch = parseList(data);
      collected.push(...batch);
      const total = typeof data?.total === 'number' ? data.total : batch.length;
      if (batch.length < pageLimit || collected.length >= total) {
        return collected;
      }
      offset += batch.length;
    }
    if (collected.length > 0) return collected;
  } catch {
    // Fall through to legacy endpoint check
  }

  // Fallback for legacy/mock servers exposing GET /memories
  try {
    const res = await fetch(
      `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories?limit=200`,
      { method: 'GET', headers, signal: AbortSignal.timeout(3500) }
    );
    if (!res.ok) return [];
    return parseList(await res.json());
  } catch {
    // Hindsight server offline or unreachable — fall back cleanly
  }
  return [];
}

async function cloneHindsightBankBestEffort(
  camp: CampaignSnapshot,
  sourceBankId: string,
  targetBankId: string
): Promise<{ cloned: boolean; operationId?: string; status?: string }> {
  const hs = camp.modelConfig.hindsight;
  if (!hs?.enabled || !sourceBankId || !targetBankId || sourceBankId === targetBankId) {
    return { cloned: false };
  }
  const baseUrl = (hs.baseUrl || 'http://127.0.0.1:8888').trim().replace(/\/+$/, '');
  if (!baseUrl) return { cloned: false };
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (hs.apiKey?.trim()) headers.Authorization = `Bearer ${hs.apiKey.trim()}`;

  try {
    const url =
      `${baseUrl}/v1/default/banks/${encodeURIComponent(sourceBankId)}/clone` +
      `?target_bank_id=${encodeURIComponent(targetBankId)}` +
      `&include_data=true&include_bank_config=true&include_history=false`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      return { cloned: false };
    }
    const payload = (await res.json().catch(() => ({}))) as { operation_id?: string };
    const opId = payload.operation_id;
    if (!opId) {
      return { cloned: true, status: 'submitted' };
    }

    // Briefly poll async clone completion (typically <1-3s with zero LLM calls)
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        const pollRes = await fetch(
          `${baseUrl}/v1/default/banks/${encodeURIComponent(sourceBankId)}/operations/${encodeURIComponent(opId)}`,
          { method: 'GET', headers, signal: AbortSignal.timeout(3000) }
        );
        if (!pollRes.ok) continue;
        const op = (await pollRes.json()) as { status?: string };
        const st = String(op.status || '').toLowerCase();
        if (st === 'completed' || st === 'succeeded' || st === 'done') {
          return { cloned: true, operationId: opId, status: st };
        }
        if (st === 'failed' || st === 'error' || st === 'cancelled') {
          return { cloned: false, operationId: opId, status: st };
        }
      } catch {
        // retry next tick
      }
    }
    return { cloned: true, operationId: opId, status: 'pending' };
  } catch {
    return { cloned: false };
  }
}

function copyLocalAssetIntoSharedDir(
  projectDir: string,
  assetUrl: string | undefined,
  sharedDir: string,
  destBaseName: string
): string | undefined {
  if (!assetUrl || !assetUrl.startsWith('/assets/')) return undefined;
  const rel = assetUrl.replace(/^\/+/, '');
  if (rel.includes('..')) return undefined;
  const srcAbs = path.resolve(projectDir, rel);
  const assetsRoot = path.resolve(projectDir, 'assets');
  const checkRel = path.relative(assetsRoot, srcAbs);
  if (checkRel.startsWith('..') || path.isAbsolute(checkRel)) return undefined;
  if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) return undefined;
  const ext = path.extname(srcAbs).toLowerCase() || '.png';
  const destName = `${destBaseName}${ext}`;
  try {
    fs.copyFileSync(srcAbs, path.join(sharedDir, destName));
    return destName;
  } catch {
    return undefined;
  }
}

function ensureSharedAssetInProject(
  projectDir: string,
  sharedDir: string,
  storedFileName: string | undefined,
  currentUrl: string | undefined,
  targetSlug: string
): string {
  // Keep currentUrl if it is external or already exists in target project
  if (currentUrl) {
    if (!currentUrl.startsWith('/assets/')) return currentUrl;
    const rel = currentUrl.replace(/^\/+/, '');
    if (!rel.includes('..')) {
      const existingAbs = path.resolve(projectDir, rel);
      if (fs.existsSync(existingAbs)) return currentUrl;
    }
  }
  if (!storedFileName) return currentUrl || '';
  const srcAbs = path.join(sharedDir, path.basename(storedFileName));
  if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) return currentUrl || '';
  const ext = path.extname(srcAbs).toLowerCase() || '.png';
  const uploadsDir = path.join(projectDir, 'assets', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const destFileName = `shared-${sanitizeSharedAgentId(targetSlug, 'avatar')}${ext}`;
  const destAbs = path.join(uploadsDir, destFileName);
  try {
    if (!fs.existsSync(destAbs)) {
      fs.copyFileSync(srcAbs, destAbs);
    }
    return `/assets/uploads/${destFileName}`;
  } catch {
    return currentUrl || '';
  }
}

async function retainHindsightMemoriesBestEffort(
  camp: CampaignSnapshot,
  bankId: string,
  memories: Array<Record<string, unknown>>
): Promise<number> {
  const hs = camp.modelConfig.hindsight;
  if (!hs?.enabled || memories.length === 0) return 0;
  const baseUrl = (hs.baseUrl || 'http://127.0.0.1:8888').trim().replace(/\/+$/, '');
  if (!baseUrl) return 0;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (hs.apiKey?.trim()) headers.Authorization = `Bearer ${hs.apiKey.trim()}`;
  const items = memories
    .map((m) => {
      const content = String(m.text ?? m.content ?? m.fact ?? m.summary ?? '').trim();
      return content ? { content } : null;
    })
    .filter((x): x is { content: string } => Boolean(x))
    .slice(0, 100);
  if (items.length === 0) return 0;
  try {
    const res = await fetch(
      `${baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ items }),
        signal: AbortSignal.timeout(5000),
      }
    );
    return res.ok ? items.length : 0;
  } catch {
    return 0;
  }
}

export function resolveEffectiveAgentHindsightBankId(
  projectId: string,
  agent: Pick<PiAgentProfile, 'id' | 'sharedRef'>
): string {
  if (agent.sharedRef?.sharedId && agent.sharedRef.syncMemoryBank !== false) {
    return getSharedAgentHindsightBankId(agent.sharedRef.sharedId);
  }
  const cleanProj = projectId.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 48) || 'default';
  const cleanAgent = agent.id.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 48) || 'agent';
  return `tttrpge-${cleanProj}-agent-${cleanAgent}`;
}

/**
 * Exports a portable, credential-free JSON bundle containing an Agent's persona card,
 * `AGENTS.md`, workspace notes, bound Puppet card + `PUPPET.md`, recent session highlights,
 * and (if Hindsight is online) its private long-term memories.
 */
export async function exportAgentBundle(params: {
  projectDir: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
  sharedId?: string;
}): Promise<AgentExportBundle> {
  const { projectDir, camp, agent } = params;
  const sharedId = sanitizeSharedAgentId(
    params.sharedId || agent.sharedRef?.sharedId || agent.name || agent.id,
    agent.id
  );
  const localAgentsMdPath = path.join(projectDir, 'players', agent.id, 'AGENTS.md');
  const sharedAgentsMd = readSharedAgentsMd(projectDir, camp, agent);
  const agentsMd =
    sharedAgentsMd?.content ??
    (fs.existsSync(localAgentsMdPath) ? fs.readFileSync(localAgentsMdPath, 'utf8') : '');

  const wsDir = path.join(projectDir, 'players', agent.id, 'workspace');
  const workspaceFiles = walkTextFiles(wsDir, '');

  const boundPuppet = agent.boundPuppetId
    ? camp.puppets.find((p) => p.id === agent.boundPuppetId)
    : undefined;
  let boundPuppetExport: AgentExportBundle['boundPuppet'];
  if (boundPuppet) {
    const puppetMdPath = path.join(projectDir, 'puppets', boundPuppet.id, 'PUPPET.md');
    const puppetMd = fs.existsSync(puppetMdPath) ? fs.readFileSync(puppetMdPath, 'utf8') : '';
    const { llmConfig, ...safePuppet } = boundPuppet;
    boundPuppetExport = {
      card: {
        ...structuredClone(safePuppet),
        llmConfig: {
          model: llmConfig.model,
          temperature: llmConfig.temperature,
        },
      },
      puppetMd,
    };
  }

  const bankId = resolveEffectiveAgentHindsightBankId(camp.id, agent);
  const hindsightMemories = await fetchHindsightBankMemoriesBestEffort(camp, bankId);
  const sessionHighlights = extractRecentPiSessionHighlights(projectDir, camp, agent);

  return {
    schema: 'tttrpge-agent-bundle/v1',
    exportedAt: new Date().toISOString(),
    sourceCampaignId: camp.id,
    sourceCampaignTitle: camp.title,
    sharedId,
    agent: {
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      avatarUrl: agent.avatarUrl,
      bio: agent.bio,
      titleBadge: agent.titleBadge,
      accentColor: agent.accentColor,
      diceColor: agent.diceColor,
      archetype: agent.archetype,
      allowSelfEdit: agent.allowSelfEdit,
      plugins: [...(agent.plugins || [])],
      ...(typeof agent.codemodeEnabled === 'boolean'
        ? { codemodeEnabled: agent.codemodeEnabled }
        : {}),
      ...(typeof agent.bashEnabled === 'boolean' ? { bashEnabled: agent.bashEnabled } : {}),
      model: agent.llmConfig?.model || agent.model,
    },
    agentsMd,
    workspaceFiles,
    selfEditLogs: [...(agent.selfEditLogs || [])],
    ...(boundPuppetExport ? { boundPuppet: boundPuppetExport } : {}),
    memory: {
      hindsightBankId: bankId,
      hindsightMemories,
      sessionHighlights,
    },
  };
}

interface StoredSharedAgentCard {
  schema: 'tttrpge-shared-agent-card/v1';
  sharedId: string;
  name: string;
  kind: 'kp' | 'ai_pl';
  avatarUrl: string;
  avatarFile?: string;
  puppetAvatarFile?: string;
  bio: string;
  titleBadge: string;
  accentColor: string;
  diceColor: string;
  archetype: string;
  allowSelfEdit: boolean;
  plugins: string[];
  codemodeEnabled?: boolean;
  bashEnabled?: boolean;
  sharedHindsightBankId: string;
  sourceCampaignId?: string;
  sourceCampaignTitle?: string;
  boundPuppetCard?: Omit<PuppetCard, 'llmConfig'> & { llmConfig?: Partial<PuppetCard['llmConfig']> };
  updatedAt: string;
}

/**
 * Publishes an Agent's card, `AGENTS.md`, `PUPPET.md`, avatar assets, workspace notes, and memory archive
 * into the device-level shared vault directory (`<vaultDir>/<sharedId>/`), and optionally
 * binds `agent.sharedRef` so future edits & Hindsight memories stay live-shared across campaigns!
 */
export async function publishAgentToSharedVault(params: {
  projectDir: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
  sharedId?: string;
  vaultDir?: string;
  linkAsSharedRef?: boolean;
  syncSession?: boolean;
  syncWorkspace?: boolean;
  workspaceFilter?: (relPath: string) => boolean;
}): Promise<{
  sharedId: string;
  vaultDir: string;
  agentDir: string;
  summary: SharedAgentSummary;
  sharedRef?: SharedAgentRef;
  copiedSessionFiles: number;
  copiedStickerFiles: number;
  hindsightMigration?: {
    sourceBankId: string;
    targetBankId: string;
    method: 'cloned' | 'retained' | 'already_shared' | 'skipped';
    memoryCount: number;
  };
}> {
  const { projectDir, camp, agent } = params;
  const vaultDir = resolveSharedAgentsVaultDir(camp, params.vaultDir, projectDir);
  const bundle = await exportAgentBundle({
    projectDir,
    camp,
    agent,
    sharedId: params.sharedId,
  });
  const sharedId = bundle.sharedId;
  const sharedDir = getSharedAgentDir(vaultDir, sharedId);
  fs.mkdirSync(sharedDir, { recursive: true });

  const avatarFile = copyLocalAssetIntoSharedDir(
    projectDir,
    bundle.agent.avatarUrl,
    sharedDir,
    'avatar'
  );
  const puppetAvatarFile = copyLocalAssetIntoSharedDir(
    projectDir,
    bundle.boundPuppet?.card?.avatarUrl,
    sharedDir,
    'puppet-avatar'
  );

  const sharedHindsightBankId = getSharedAgentHindsightBankId(sharedId);
  const card: StoredSharedAgentCard = {
    schema: 'tttrpge-shared-agent-card/v1',
    sharedId,
    name: bundle.agent.name,
    kind: bundle.agent.kind === 'kp' ? 'kp' : 'ai_pl',
    avatarUrl: bundle.agent.avatarUrl,
    ...(avatarFile ? { avatarFile } : {}),
    ...(puppetAvatarFile ? { puppetAvatarFile } : {}),
    bio: bundle.agent.bio,
    titleBadge: bundle.agent.titleBadge,
    accentColor: bundle.agent.accentColor,
    diceColor: bundle.agent.diceColor,
    archetype: bundle.agent.archetype,
    allowSelfEdit: bundle.agent.allowSelfEdit,
    plugins: bundle.agent.plugins,
    ...(typeof bundle.agent.codemodeEnabled === 'boolean'
      ? { codemodeEnabled: bundle.agent.codemodeEnabled }
      : {}),
    ...(typeof bundle.agent.bashEnabled === 'boolean'
      ? { bashEnabled: bundle.agent.bashEnabled }
      : {}),
    sharedHindsightBankId,
    sourceCampaignId: bundle.sourceCampaignId,
    sourceCampaignTitle: bundle.sourceCampaignTitle,
    ...(bundle.boundPuppet ? { boundPuppetCard: bundle.boundPuppet.card } : {}),
    updatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    path.join(sharedDir, 'agent-card.json'),
    `${JSON.stringify(card, null, 2)}\n`,
    'utf8'
  );
  fs.writeFileSync(path.join(sharedDir, 'AGENTS.md'), bundle.agentsMd || '', 'utf8');
  if (bundle.boundPuppet?.puppetMd) {
    fs.writeFileSync(path.join(sharedDir, 'PUPPET.md'), bundle.boundPuppet.puppetMd, 'utf8');
  }

  const sharedWsDir = path.join(sharedDir, 'workspace');
  fs.mkdirSync(sharedWsDir, { recursive: true });
  const wsFilesToWrite = params.workspaceFilter
    ? bundle.workspaceFiles.filter((wf) => params.workspaceFilter!(wf.path))
    : bundle.workspaceFiles;
  for (const wf of wsFilesToWrite) {
    writeSafeRelativeFile(sharedWsDir, wf.path, wf.content);
  }

  // Sync agent-specific stickers into `<sharedDir>/stickers/`
  const sharedStickersDir = path.join(sharedDir, 'stickers');
  const localStickersDir = path.join(projectDir, 'stickers');
  const copiedStickerFiles = copyStickerFilesBestEffort(
    localStickersDir,
    sharedStickersDir,
    (fileName, caption) => doesStickerBelongToAgent(fileName, caption, agent, sharedId)
  );

  // Persist Pi `.pi-sessions/` JSONL history directly inside `<sharedDir>/.pi-sessions/`
  const sharedSessionsDir = path.join(sharedDir, '.pi-sessions');
  const currentResolvedSess = resolveAgentPiSessionDir(projectDir, camp, agent);
  const localSessionsDir = path.join(projectDir, 'players', agent.id, '.pi-sessions');
  let copiedSessionFiles = 0;
  if (params.syncSession !== false) {
    copiedSessionFiles += copyPiSessionsBestEffort(currentResolvedSess.sessionDir, sharedSessionsDir);
    if (currentResolvedSess.sessionDir !== localSessionsDir) {
      copiedSessionFiles += copyPiSessionsBestEffort(localSessionsDir, sharedSessionsDir);
    }
  }

  fs.writeFileSync(
    path.join(sharedDir, 'memory-archive.json'),
    `${JSON.stringify(
      {
        exportedAt: bundle.exportedAt,
        sourceCampaignId: bundle.sourceCampaignId,
        sourceCampaignTitle: bundle.sourceCampaignTitle,
        selfEditLogs: bundle.selfEditLogs,
        memory: bundle.memory,
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  // If Hindsight is online and the agent had campaign-local memories, migrate them losslessly into the shared bank
  let hindsightMigration: {
    sourceBankId: string;
    targetBankId: string;
    method: 'cloned' | 'retained' | 'already_shared' | 'skipped';
    memoryCount: number;
  } = {
    sourceBankId: bundle.memory.hindsightBankId,
    targetBankId: sharedHindsightBankId,
    method: bundle.memory.hindsightBankId === sharedHindsightBankId ? 'already_shared' : 'skipped',
    memoryCount: bundle.memory.hindsightMemories.length,
  };

  if (
    bundle.memory.hindsightMemories.length > 0 &&
    bundle.memory.hindsightBankId !== sharedHindsightBankId
  ) {
    const cloned = await cloneHindsightBankBestEffort(
      camp,
      bundle.memory.hindsightBankId,
      sharedHindsightBankId
    );
    if (cloned.cloned) {
      hindsightMigration = {
        sourceBankId: bundle.memory.hindsightBankId,
        targetBankId: sharedHindsightBankId,
        method: 'cloned',
        memoryCount: bundle.memory.hindsightMemories.length,
      };
    } else {
      const retained = await retainHindsightMemoriesBestEffort(
        camp,
        sharedHindsightBankId,
        bundle.memory.hindsightMemories
      );
      if (retained > 0) {
        hindsightMigration = {
          sourceBankId: bundle.memory.hindsightBankId,
          targetBankId: sharedHindsightBankId,
          method: 'retained',
          memoryCount: retained,
        };
      }
    }
  }

  let sharedRef: SharedAgentRef | undefined;
  if (params.linkAsSharedRef !== false) {
    sharedRef = {
      sharedId,
      ...(params.vaultDir?.trim() ? { vaultDir: vaultDir } : {}),
      syncAgentsMd: true,
      syncMemoryBank: true,
      syncSession: params.syncSession !== false,
      syncStickers: true,
      syncWorkspace: params.syncWorkspace !== false,
      syncProfile: false,
    };
    agent.sharedRef = sharedRef;
  }

  const summary = buildSharedAgentSummary(sharedDir, card);
  return {
    sharedId,
    vaultDir,
    agentDir: sharedDir,
    summary,
    sharedRef,
    copiedSessionFiles,
    copiedStickerFiles,
    hindsightMigration,
  };
}

function buildSharedAgentSummary(
  sharedDir: string,
  card: StoredSharedAgentCard
): SharedAgentSummary {
  const wsFiles = walkTextFiles(path.join(sharedDir, 'workspace'), '');
  const sessionFiles = listPiSessionJsonlFiles(path.join(sharedDir, '.pi-sessions'));
  const stickerFiles = listStickerFilesInDir(path.join(sharedDir, 'stickers'));
  const archive = readJsonSafe<{
    memory?: { hindsightMemories?: unknown[]; sessionHighlights?: unknown[] };
  }>(path.join(sharedDir, 'memory-archive.json'));
  const memoryEntryCount =
    (archive?.memory?.hindsightMemories?.length ?? 0) +
    (archive?.memory?.sessionHighlights?.length ?? 0);
  return {
    sharedId: card.sharedId,
    dirPath: sharedDir,
    name: card.name,
    kind: card.kind,
    titleBadge: card.titleBadge || '共享玩家',
    archetype: card.archetype || '',
    bio: card.bio || '',
    avatarUrl: card.avatarUrl || '',
    accentColor: card.accentColor || '#44b5ad',
    diceColor: card.diceColor || '#dfa12b',
    hasAgentsMd: fs.existsSync(path.join(sharedDir, 'AGENTS.md')),
    hasPuppetCard: Boolean(card.boundPuppetCard) || fs.existsSync(path.join(sharedDir, 'PUPPET.md')),
    hasPiSession: sessionFiles.length > 0,
    sessionFileCount: sessionFiles.length,
    hasStickers: stickerFiles.length > 0,
    stickerCount: stickerFiles.length,
    puppetName: card.boundPuppetCard?.name,
    workspaceFileCount: wsFiles.length,
    memoryEntryCount,
    sharedHindsightBankId:
      card.sharedHindsightBankId || getSharedAgentHindsightBankId(card.sharedId),
    updatedAt: card.updatedAt || '',
  };
}

export function listSharedAgents(
  camp?: Pick<CampaignSnapshot, 'modelConfig'> | null,
  vaultDirOverride?: string,
  projectDir?: string
): { vaultDir: string; agents: SharedAgentSummary[] } {
  const vaultDir = resolveSharedAgentsVaultDir(camp, vaultDirOverride, projectDir);
  if (!fs.existsSync(vaultDir)) {
    return { vaultDir, agents: [] };
  }
  const summaries: SharedAgentSummary[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(vaultDir, { withFileTypes: true });
  } catch {
    return { vaultDir, agents: [] };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const sharedDir = path.join(vaultDir, entry.name);
    const card = readJsonSafe<StoredSharedAgentCard>(path.join(sharedDir, 'agent-card.json'));
    if (!card || !card.name) continue;
    summaries.push(buildSharedAgentSummary(sharedDir, card));
  }
  summaries.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return { vaultDir, agents: summaries };
}

/**
 * Loads a shared agent from `<vaultDir>/<sharedId>/` and materializes it into the current campaign
 * either as a live shared reference (`mode: 'reference'`) or an independent copy (`mode: 'copy'`).
 */
export async function mountSharedAgentIntoCampaign(params: {
  projectDir: string;
  camp: CampaignSnapshot;
  sharedId: string;
  vaultDir?: string;
  mode: 'reference' | 'copy';
  boundPuppetId?: string;
  createPuppet?: boolean;
}): Promise<{ agent: PiAgentProfile; puppet?: PuppetCard; vaultDir: string }> {
  const { projectDir, camp, mode } = params;
  const vaultDir = resolveSharedAgentsVaultDir(camp, params.vaultDir, projectDir);
  const sharedDir = getSharedAgentDir(vaultDir, params.sharedId);
  const card = readJsonSafe<StoredSharedAgentCard>(path.join(sharedDir, 'agent-card.json'));
  if (!card) {
    throw new Error(`未在共享目录 ${vaultDir} 中找到人物卡「${params.sharedId}」`);
  }

  const agentsMdPath = path.join(sharedDir, 'AGENTS.md');
  const agentsMd = fs.existsSync(agentsMdPath) ? fs.readFileSync(agentsMdPath, 'utf8') : '';
  const puppetMdPath = path.join(sharedDir, 'PUPPET.md');
  const puppetMd = fs.existsSync(puppetMdPath) ? fs.readFileSync(puppetMdPath, 'utf8') : '';
  const wsFiles = walkTextFiles(path.join(sharedDir, 'workspace'), '');
  const archive = readJsonSafe<{
    selfEditLogs?: PiAgentProfile['selfEditLogs'];
    memory?: AgentExportBundle['memory'];
  }>(path.join(sharedDir, 'memory-archive.json'));

  const resolvedAvatarUrl = ensureSharedAssetInProject(
    projectDir,
    sharedDir,
    card.avatarFile,
    card.avatarUrl,
    `${card.sharedId}-avatar`
  );
  const resolvedBoundPuppetCard = card.boundPuppetCard
    ? {
        ...card.boundPuppetCard,
        avatarUrl: ensureSharedAssetInProject(
          projectDir,
          sharedDir,
          card.puppetAvatarFile,
          card.boundPuppetCard.avatarUrl,
          `${card.sharedId}-puppet`
        ),
      }
    : undefined;

  const bundle: AgentExportBundle = {
    schema: 'tttrpge-agent-bundle/v1',
    exportedAt: card.updatedAt || new Date().toISOString(),
    sourceCampaignId: 'shared-vault',
    sourceCampaignTitle: '共享人物卡库',
    sharedId: card.sharedId,
    agent: {
      id: card.sharedId,
      name: card.name,
      kind: card.kind === 'kp' ? 'ai_pl' : card.kind,
      avatarUrl: resolvedAvatarUrl,
      bio: card.bio,
      titleBadge: card.titleBadge,
      accentColor: card.accentColor,
      diceColor: card.diceColor,
      archetype: card.archetype,
      allowSelfEdit: card.allowSelfEdit,
      plugins: card.plugins || [],
      codemodeEnabled: card.codemodeEnabled,
      bashEnabled: card.bashEnabled,
    },
    agentsMd,
    workspaceFiles: wsFiles,
    selfEditLogs: archive?.selfEditLogs || [],
    ...(resolvedBoundPuppetCard
      ? { boundPuppet: { card: resolvedBoundPuppetCard, puppetMd } }
      : {}),
    memory: archive?.memory || {
      hindsightBankId: card.sharedHindsightBankId || getSharedAgentHindsightBankId(card.sharedId),
      hindsightMemories: [],
      sessionHighlights: [],
    },
  };

  const imported = await importAgentBundleIntoCampaign({
    projectDir,
    camp,
    bundle,
    boundPuppetId: params.boundPuppetId,
    createPuppet: params.createPuppet,
    sharedRef:
      mode === 'reference'
        ? {
            sharedId: card.sharedId,
            ...(params.vaultDir?.trim() ? { vaultDir } : {}),
            syncAgentsMd: true,
            syncMemoryBank: true,
            syncSession: true,
            syncStickers: true,
            syncWorkspace: true,
            syncProfile: false,
          }
        : undefined,
  });

  // For detached copy mode, clone the shared Pi `.pi-sessions/` JSONL history and agent stickers into the local campaign
  if (mode === 'copy') {
    const sharedSessionsDir = path.join(sharedDir, '.pi-sessions');
    const localSessionsDir = path.join(projectDir, 'players', imported.agent.id, '.pi-sessions');
    copyPiSessionsBestEffort(sharedSessionsDir, localSessionsDir);

    const sharedStickersDir = path.join(sharedDir, 'stickers');
    const localStickersDir = path.join(projectDir, 'stickers');
    copyStickerFilesBestEffort(sharedStickersDir, localStickersDir);
  }

  return { ...imported, vaultDir };
}

/**
 * Imports a portable `AgentExportBundle` into the current campaign, creating a new AI player
 * (plus optional bound puppet), writing its `AGENTS.md` and `workspace/` files, and best-effort
 * seeding its Hindsight memory bank if enabled.
 */
export async function importAgentBundleIntoCampaign(params: {
  projectDir: string;
  camp: CampaignSnapshot;
  bundle: AgentExportBundle;
  boundPuppetId?: string;
  createPuppet?: boolean;
  sharedRef?: SharedAgentRef;
}): Promise<{ agent: PiAgentProfile; puppet?: PuppetCard }> {
  const { projectDir, camp, bundle, sharedRef } = params;
  if (!bundle || typeof bundle !== 'object' || !bundle.agent?.name) {
    throw new Error('无效的 Agent 人物卡导入包（缺少 agent.name）');
  }

  const baseSlug = sanitizeSharedAgentId(bundle.sharedId || bundle.agent.name, 'pl-imported');
  let agentId = `pl-${baseSlug}`;
  if (camp.agents.some((a) => a.id === agentId)) {
    agentId = `pl-${baseSlug}-${Date.now().toString(36).slice(-4)}`;
  }

  let createdPuppet: PuppetCard | undefined;
  let boundPuppet = params.boundPuppetId
    ? camp.puppets.find((p) => p.id === params.boundPuppetId)
    : undefined;

  if (!boundPuppet && params.createPuppet !== false && bundle.boundPuppet?.card) {
    const pCard = bundle.boundPuppet.card;
    let puppetId = `puppet-${sanitizeSharedAgentId(pCard.name || pCard.id, 'pc')}`;
    if (camp.puppets.some((p) => p.id === puppetId)) {
      puppetId = `${puppetId}-${Date.now().toString(36).slice(-4)}`;
    }
    const isPuppetAcp = camp.modelConfig.puppetRunMode === 'acp';
    createdPuppet = {
      ...structuredClone(pCard),
      id: puppetId,
      ownerPlayerId: agentId,
      ownerDisplayName: bundle.agent.name,
      modelLabel: isPuppetAcp
        ? `ACP · ${camp.modelConfig.puppetAcpModel || camp.modelConfig.puppetAcpCommand || camp.modelConfig.acpCommand || 'omp'}`
        : `Live · ${camp.modelConfig.puppetModel}`,
      llmConfig: {
        liveEnabled: camp.modelConfig.puppetLiveEnabled,
        ...(camp.modelConfig.puppetRunMode ? { runMode: camp.modelConfig.puppetRunMode } : {}),
        ...(isPuppetAcp && camp.modelConfig.puppetAcpCommand
          ? { acpCommand: camp.modelConfig.puppetAcpCommand }
          : {}),
        ...(isPuppetAcp && camp.modelConfig.puppetAcpArgs
          ? { acpArgs: [...camp.modelConfig.puppetAcpArgs] }
          : {}),
        ...(isPuppetAcp && camp.modelConfig.puppetAcpModeId
          ? { acpModeId: camp.modelConfig.puppetAcpModeId }
          : {}),
        ...(camp.modelConfig.puppetApi ? { api: camp.modelConfig.puppetApi } : {}),
        baseUrl: camp.modelConfig.puppetBaseUrl,
        apiKey: camp.modelConfig.puppetApiKey,
        model: isPuppetAcp
          ? camp.modelConfig.puppetAcpModel || ''
          : pCard.llmConfig?.model || camp.modelConfig.puppetModel,
        temperature: pCard.llmConfig?.temperature ?? 0.8,
      },
    };
    camp.puppets.push(createdPuppet);
    boundPuppet = createdPuppet;
    if (bundle.boundPuppet.puppetMd) {
      const pMdAbs = path.join(projectDir, 'puppets', puppetId, 'PUPPET.md');
      fs.mkdirSync(path.dirname(pMdAbs), { recursive: true });
      fs.writeFileSync(pMdAbs, bundle.boundPuppet.puppetMd, 'utf8');
    }
  }

  const importedAgentMode =
    camp.modelConfig.agentMode === 'acp_live'
      ? 'acp_live'
      : camp.modelConfig.agentMode === 'demo'
        ? 'demo'
        : camp.modelConfig.agentMode === 'magpie_live'
          ? 'openai_live'
          : 'pi_cli_live';
  const newAgent: PiAgentProfile = {
    id: agentId,
    name: bundle.agent.name.trim(),
    kind: 'ai_pl',
    avatarUrl: bundle.agent.avatarUrl || camp.assets[0]?.url || '',
    bio: bundle.agent.bio || '',
    titleBadge: bundle.agent.titleBadge || (sharedRef ? '共享桌友' : '导入桌友'),
    accentColor: bundle.agent.accentColor || '#44b5ad',
    diceColor: bundle.agent.diceColor || '#dfa12b',
    boundPuppetId: boundPuppet?.id || '',
    boundPuppetName: boundPuppet?.name || '未绑定',
    archetype: bundle.agent.archetype || '桌边玩家',
    model:
      importedAgentMode === 'acp_live'
        ? `acp_live · ${camp.modelConfig.acpModel || camp.modelConfig.acpCommand || 'omp'}`
        : `Live · ${camp.modelConfig.agentModel}`,
    llmConfig: {
      mode: importedAgentMode,
      ...(importedAgentMode === 'acp_live' && camp.modelConfig.acpCommand
        ? { acpCommand: camp.modelConfig.acpCommand }
        : {}),
      ...(importedAgentMode === 'acp_live' && camp.modelConfig.acpArgs
        ? { acpArgs: [...camp.modelConfig.acpArgs] }
        : {}),
      ...(importedAgentMode === 'acp_live' && camp.modelConfig.acpModeId
        ? { acpModeId: camp.modelConfig.acpModeId }
        : {}),
      ...(camp.modelConfig.agentApi ? { api: camp.modelConfig.agentApi } : {}),
      baseUrl: camp.modelConfig.agentBaseUrl,
      apiKey: camp.modelConfig.agentApiKey,
      model:
        importedAgentMode === 'acp_live'
          ? camp.modelConfig.acpModel || ''
          : camp.modelConfig.agentModel,
      temperature: 0.78,
    },
    allowSelfEdit: Boolean(bundle.agent.allowSelfEdit),
    selfEditLogs: [...(bundle.selfEditLogs || [])],
    status: sharedRef ? `共享引用 · ${sharedRef.sharedId}` : '已导入待命',
    activityState: 'idle',
    sessionCheckpoint: `imported-${Date.now().toString(36)}`,
    plugins: [...(bundle.agent.plugins || [])],
    ...(typeof bundle.agent.codemodeEnabled === 'boolean'
      ? { codemodeEnabled: bundle.agent.codemodeEnabled }
      : {}),
    ...(typeof bundle.agent.bashEnabled === 'boolean'
      ? { bashEnabled: bundle.agent.bashEnabled }
      : {}),
    ...(sharedRef ? { sharedRef } : {}),
    workspaceFiles: (bundle.workspaceFiles || []).map((f) => ({
      path: f.path.startsWith('workspace/') ? f.path : `workspace/${f.path}`,
      content: f.content,
    })),
  };

  camp.agents.push(newAgent);
  const mainCh = camp.channels.find((c) => c.id === 'main');
  if (mainCh && !mainCh.memberIds.includes(newAgent.id)) {
    mainCh.memberIds.push(newAgent.id);
  }

  // Write local AGENTS.md & workspace files
  const playerDir = path.join(projectDir, 'players', newAgent.id);
  const wsDir = path.join(playerDir, 'workspace');
  fs.mkdirSync(wsDir, { recursive: true });
  if (bundle.agentsMd) {
    fs.writeFileSync(path.join(playerDir, 'AGENTS.md'), bundle.agentsMd, 'utf8');
  }
  for (const wf of bundle.workspaceFiles || []) {
    writeSafeRelativeFile(wsDir, wf.path, wf.content);
  }

  // Seed Hindsight memories when importing a detached copy (or if shared bank is empty)
  if (!sharedRef && bundle.memory?.hindsightMemories?.length) {
    const targetBank = resolveEffectiveAgentHindsightBankId(camp.id, newAgent);
    await retainHindsightMemoriesBestEffort(camp, targetBank, bundle.memory.hindsightMemories);
  }

  return { agent: newAgent, puppet: createdPuppet };
}
