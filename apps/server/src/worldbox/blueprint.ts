import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  WorldBoxBlueprint,
  WorldBoxEntityBinding,
  WorldBoxLandmark,
  WorldBoxLaunchConfig,
  WorldBoxPoint,
  WorldBoxPowerOp,
  WorldBoxRect,
  WorldBoxRegion,
  WorldBoxSpawnSpec,
  WorldBoxTerrainOp,
  WorldBoxVisibility,
} from './types';
import { WorldBoxError } from './types';

/**
 * Hard-protected slots that TTTRPGE NEVER overwrites:
 * save1 / save2 (user saves), save3 (pre-rebuild backup), and save5 (protected user/backup slot).
 */
export const ALWAYS_PROTECTED_SLOTS = ['save1', 'save2', 'save3', 'save4', 'save5'] as const;

export interface NativeWorldBoxBindingsFile {
  blueprintId?: string;
  sha256: string;
  bindings: WorldBoxEntityBinding[];
}

export function computeBufferSha256(buf: Buffer | Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Converts a POSIX absolute path (e.g. /Users/.../save) into Wine Z:\... format for WorldBox save_world under Wine.
 */
export function toWineZPath(absPosixPath: string): string {
  const resolved = path.resolve(absPosixPath);
  if (/^[A-Za-z]:\\/.test(resolved)) return resolved;
  return `Z:${resolved.replace(/\//g, '\\')}`;
}

/**
 * Converts a Wine Z:\... path back to a host POSIX absolute path.
 */
export function fromWineZPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const match = /^[Zz]:[\\/](.*)$/.exec(trimmed);
  if (!match) return trimmed;
  return `/${match[1]!.replace(/\\/g, '/')}`;
}

export type ResolvedWorldBoxLoadSource =
  | { mode: 'bytes_b64'; archiveFile: string; displayTarget: string }
  | { mode: 'slot'; slot: string; displayTarget: string };

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolves a loadWorld target strictly within campaign security boundaries:
 * - Bare save slot names (e.g. "save4", "save6") or exact recorded game-dir checkpoint paths -> `{ mode: 'slot' }`
 * - Campaign-local isolated directories / .wbox files (including Wine Z:\... returned by save_world) -> `{ mode: 'bytes_b64' }`
 *   after verifying realpath containment strictly inside `<projectDir>/worldbox/` (blocks traversal, symlinks, and arbitrary host paths!).
 */
export function resolveLoadWorldSource(params: {
  projectDir: string;
  rawTarget: string;
  recordedCheckpointPaths?: readonly string[];
}): ResolvedWorldBoxLoadSource {
  const trimmed = params.rawTarget.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new WorldBoxError('INVALID_ARGS', '存档节点名或存档路径不能为空。');
  }

  // 1. Bare slot name (no path separators, no drive letters, no .wbox extension)
  if (
    /^[A-Za-z0-9._-]+$/.test(trimmed) &&
    trimmed !== '.' &&
    trimmed !== '..' &&
    !trimmed.toLowerCase().endsWith('.wbox')
  ) {
    return { mode: 'slot', slot: trimmed, displayTarget: trimmed };
  }

  // 2. Non-Z Windows drive path (e.g. Wine C:\users\...\saves\save6) allowed ONLY if it is an exact recorded checkpoint!
  if (/^[A-Ya-y]:[\\/]/.test(trimmed)) {
    const isRecorded = Boolean(params.recordedCheckpointPaths?.includes(trimmed));
    if (!isRecorded) {
      throw new WorldBoxError('INVALID_PATH', `拒绝读取未经登记的本机/Wine 路径：${trimmed}`);
    }
    const base = path.win32.basename(trimmed);
    return {
      mode: 'slot',
      slot: /^[A-Za-z0-9._-]+$/.test(base) ? base : trimmed,
      displayTarget: trimmed,
    };
  }

  // 3. Campaign-local path (Wine Z:\..., absolute POSIX path, or project-relative worldbox/...)
  const worldboxRoot = path.resolve(params.projectDir, 'worldbox');
  const realWorldboxRoot = safeRealpath(worldboxRoot);

  let candidateAbs: string;
  if (/^[Zz]:[\\/]/.test(trimmed)) {
    candidateAbs = path.resolve(fromWineZPath(trimmed));
  } else if (path.isAbsolute(trimmed)) {
    candidateAbs = path.resolve(trimmed);
  } else {
    const normRel = path.posix.normalize(trimmed.replace(/\\/g, '/'));
    if (normRel.startsWith('..') || normRel.includes('/../')) {
      throw new WorldBoxError('INVALID_PATH', `拒绝越界存档路径：${trimmed}`);
    }
    candidateAbs = path.resolve(params.projectDir, normRel);
  }

  if (!isPathInsideDir(candidateAbs, worldboxRoot) && !isPathInsideDir(safeRealpath(candidateAbs), realWorldboxRoot)) {
    throw new WorldBoxError('INVALID_PATH', `禁止读取当前战役 worldbox/ 目录之外的路径：${trimmed}`);
  }
  const realCandidate = safeRealpath(candidateAbs);
  if (!isPathInsideDir(realCandidate, realWorldboxRoot)) {
    throw new WorldBoxError('INVALID_PATH', `禁止通过符号链接越界读取战役目录之外的文件：${trimmed}`);
  }
  if (!fs.existsSync(realCandidate)) {
    throw new WorldBoxError('INVALID_PATH', `隔离存档路径不存在：${trimmed}`);
  }

  const stat = fs.statSync(realCandidate);
  let archiveFile: string;
  if (stat.isDirectory()) {
    archiveFile = path.join(realCandidate, 'map.wbox');
  } else if (stat.isFile() && realCandidate.toLowerCase().endsWith('.wbox')) {
    archiveFile = realCandidate;
  } else {
    throw new WorldBoxError('INVALID_PATH', `隔离存档目标必须为 .wbox 文件或含 map.wbox 的目录：${trimmed}`);
  }

  if (!fs.existsSync(archiveFile)) {
    throw new WorldBoxError('INVALID_PATH', `隔离存档目录中未找到 map.wbox：${trimmed}`);
  }
  const realArchiveFile = safeRealpath(archiveFile);
  if (!isPathInsideDir(realArchiveFile, realWorldboxRoot)) {
    throw new WorldBoxError('INVALID_PATH', `map.wbox 符号链接越界，拒绝读取：${trimmed}`);
  }
  const archiveStat = fs.statSync(realArchiveFile);
  if (!archiveStat.isFile() || archiveStat.size <= 0) {
    throw new WorldBoxError('INVALID_BLUEPRINT', `隔离存档 map.wbox 为空或非普通文件：${trimmed}`);
  }

  const displayTarget = path.relative(safeRealpath(params.projectDir), realArchiveFile).replace(/\\/g, '/');
  return {
    mode: 'bytes_b64',
    archiveFile: realArchiveFile,
    displayTarget,
  };
}

export function resolveProjectRelativeWorldBoxFile(
  projectDir: string,
  relPath: string,
  allowedExtensions: readonly string[],
): { relPath: string; absPath: string } {
  const cleaned = relPath.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new WorldBoxError('INVALID_PATH', 'WorldBox 文件路径不能为空。');
  }
  const normalizedRel = path.posix.normalize(cleaned.replace(/\\/g, '/'));
  if (normalizedRel.startsWith('..') || normalizedRel.includes('/../')) {
    throw new WorldBoxError('INVALID_PATH', `拒绝越界路径：${relPath}`);
  }
  if (!normalizedRel.startsWith('worldbox/')) {
    throw new WorldBoxError('INVALID_PATH', '项目内 WorldBox 文件必须位于 worldbox/ 目录下。');
  }
  const hasAllowedExt = allowedExtensions.some((ext) => normalizedRel.endsWith(ext));
  if (!hasAllowedExt) {
    throw new WorldBoxError(
      'INVALID_PATH',
      `文件后缀不受支持（允许：${allowedExtensions.join(', ')}）：${relPath}`,
    );
  }
  const rootAbs = path.resolve(projectDir);
  const absPath = path.resolve(rootAbs, normalizedRel);
  if (!absPath.startsWith(rootAbs + path.sep)) {
    throw new WorldBoxError('INVALID_PATH', `路径超出当前项目目录范围：${relPath}`);
  }
  return { relPath: normalizedRel, absPath };
}

export function validateNativeBindingsFile(raw: unknown): NativeWorldBoxBindingsFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WorldBoxError('INVALID_BLUEPRINT', 'WorldBox bindings 文件必须是 JSON 对象。');
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(obj.sha256.trim())) {
    throw new WorldBoxError('INVALID_BLUEPRINT', 'bindings 文件缺少合法的 64 位十六进制 sha256 字段。');
  }
  if (!Array.isArray(obj.bindings)) {
    throw new WorldBoxError('INVALID_BLUEPRINT', 'bindings 文件缺少 bindings 数组。');
  }
  const validated: WorldBoxEntityBinding[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < obj.bindings.length; i++) {
    const item = obj.bindings[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `bindings[${i}] 必须是对象。`);
    }
    const b = item as Record<string, unknown>;
    if (typeof b.bindingId !== 'string' || !b.bindingId.trim()) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `bindings[${i}] 缺少 bindingId。`);
    }
    const bindingId = b.bindingId.trim();
    if (seenIds.has(bindingId)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `bindings 存在重复 bindingId: ${bindingId}`);
    }
    seenIds.add(bindingId);
    validated.push({
      bindingId,
      spawnKey: typeof b.spawnKey === 'string' ? b.spawnKey : undefined,
      role:
        b.role === 'named_npc' ||
        b.role === 'population' ||
        b.role === 'wildlife' ||
        b.role === 'city' ||
        b.role === 'kingdom'
          ? b.role
          : 'named_npc',
      displayName: typeof b.displayName === 'string' && b.displayName.trim() ? b.displayName.trim() : bindingId,
      semanticFaction: typeof b.semanticFaction === 'string' ? b.semanticFaction : undefined,
      assetId: typeof b.assetId === 'string' ? b.assetId : undefined,
      campaignEntityId: typeof b.campaignEntityId === 'string' ? b.campaignEntityId : undefined,
      externalId:
        typeof b.externalId === 'string' || typeof b.externalId === 'number' ? b.externalId : null,
      externalCityId: typeof b.externalCityId === 'number' ? b.externalCityId : null,
      externalKingdomId: typeof b.externalKingdomId === 'number' ? b.externalKingdomId : null,
      spawnCoord:
        b.spawnCoord && typeof b.spawnCoord === 'object' && 'x' in b.spawnCoord && 'y' in b.spawnCoord
          ? { x: Number(b.spawnCoord.x), y: Number(b.spawnCoord.y) }
          : undefined,
      lastKnownCoord:
        b.lastKnownCoord &&
        typeof b.lastKnownCoord === 'object' &&
        'x' in b.lastKnownCoord &&
        'y' in b.lastKnownCoord
          ? { x: Number(b.lastKnownCoord.x), y: Number(b.lastKnownCoord.y) }
          : undefined,
      regionId: typeof b.regionId === 'string' ? b.regionId : undefined,
      spawnTick: typeof b.spawnTick === 'number' ? b.spawnTick : undefined,
      status:
        b.status === 'alive' || b.status === 'missing' || b.status === 'dead' || b.status === 'campaign_only'
          ? b.status
          : 'alive',
      matchConfidence:
        b.matchConfidence === 'exact_id' ||
        b.matchConfidence === 'spawn_anchor' ||
        b.matchConfidence === 'region_proxy' ||
        b.matchConfidence === 'campaign_only'
          ? b.matchConfidence
          : 'spawn_anchor',
      spotlightLocked: b.spotlightLocked === true,
      visibility:
        b.visibility === 'public' || b.visibility === 'discovered' || b.visibility === 'kp_only'
          ? b.visibility
          : 'discovered',
      revealedTo: Array.isArray(b.revealedTo) ? b.revealedTo.map(String) : [],
      overlayTags: Array.isArray(b.overlayTags) ? b.overlayTags.map(String) : [],
      notes: typeof b.notes === 'string' ? b.notes : undefined,
    });
  }
  return {
    blueprintId: typeof obj.blueprintId === 'string' ? obj.blueprintId : undefined,
    sha256: obj.sha256.trim().toLowerCase(),
    bindings: validated,
  };
}

export const DEFAULT_WORLDBOX_BLUEPRINT_REL_PATH = 'worldbox/blueprint.json';
export const LEGACY_WORLDBOX_BLUEPRINT_REL_PATH = 'worldbox/cangming.json';

export function getDefaultWorldBoxBlueprintPath(): string {
  return process.env.TTTRPGE_WORLDBOX_DEFAULT_BLUEPRINT?.trim() || DEFAULT_WORLDBOX_BLUEPRINT_REL_PATH;
}

/**
 * Backward-compatible alias for the default WorldBox blueprint path (env override or project-relative path).
 */
export const DEFAULT_CANGMING_EXTERNAL_BLUEPRINT =
  process.env.TTTRPGE_WORLDBOX_DEFAULT_BLUEPRINT?.trim() || DEFAULT_WORLDBOX_BLUEPRINT_REL_PATH;

const VALID_VISIBILITIES: Record<WorldBoxVisibility, true> = {
  public: true,
  discovered: true,
  kp_only: true,
};
const VALID_BIND_ROLES: Record<'named_npc' | 'population' | 'wildlife', true> = {
  named_npc: true,
  population: true,
  wildlife: true,
};

function isFiniteInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function normalizeSlotName(slot: string): string {
  const trimmed = slot.trim();
  const base = path.basename(trimmed);
  return base.toLowerCase();
}

export function buildProtectedSlotSet(extra?: readonly string[]): Set<string> {
  const set = new Set<string>(ALWAYS_PROTECTED_SLOTS);
  if (extra) {
    for (const raw of extra) {
      if (isNonEmptyString(raw)) {
        set.add(normalizeSlotName(raw));
      }
    }
  }
  return set;
}

export function listExistingSaveSlots(savesDir?: string | null): Set<string> {
  const occupied = new Set<string>();
  if (!savesDir) return occupied;
  try {
    if (!fs.existsSync(savesDir)) return occupied;
    const entries = fs.readdirSync(savesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.')) continue;
      occupied.add(entry.name.toLowerCase());
    }
  } catch {
    // ignore unreadable external directory; protected list still applies
  }
  return occupied;
}

/**
 * Resolves a guaranteed empty, non-protected WorldBox save slot.
 * - NEVER returns save1, save2, save3, or any slot in protectedSlots.
 * - NEVER returns any slot that already exists in savesDir or knownOccupiedSlots.
 * - Prefers preferredSlot (e.g. "save4") only if clean & empty; otherwise increments save4..save999.
 */
export function resolveSafeEmptySaveSlot(params: {
  preferredSlot?: string | null;
  protectedSlots?: readonly string[];
  savesDir?: string | null;
  knownOccupiedSlots?: readonly string[];
}): string {
  const protectedSet = buildProtectedSlotSet(params.protectedSlots);
  const occupiedOnDisk = listExistingSaveSlots(params.savesDir);
  const occupied = new Set<string>(occupiedOnDisk);
  if (params.knownOccupiedSlots) {
    for (const s of params.knownOccupiedSlots) {
      if (isNonEmptyString(s)) occupied.add(normalizeSlotName(s));
    }
  }

  const isFree = (slotName: string): boolean => {
    const norm = normalizeSlotName(slotName);
    if (!norm) return false;
    if (protectedSet.has(norm)) return false;
    if (occupied.has(norm)) return false;
    return true;
  };

  if (params.preferredSlot && isNonEmptyString(params.preferredSlot)) {
    const cleaned = params.preferredSlot.trim();
    if (/^[A-Za-z0-9._-]+$/.test(cleaned) && isFree(cleaned)) {
      return cleaned;
    }
  }

  for (let i = 4; i <= 999; i++) {
    const candidate = `save${i}`;
    if (isFree(candidate)) {
      return candidate;
    }
  }

  throw new WorldBoxError('SLOT_OCCUPIED', '找不到可用的空 WorldBox 存档槽（save4..save999 均已占用或受保护）。');
}

/**
 * Hard guard executed right before ANY worldbox_save_world call.
 */
export function assertSaveTargetAllowed(params: {
  folder: string;
  protectedSlots?: readonly string[];
  savesDir?: string | null;
  knownOccupiedSlots?: readonly string[];
  allowOverwriteSlot?: string | null;
}): void {
  const folder = params.folder.trim();
  if (!folder) {
    throw new WorldBoxError('INVALID_ARGS', '存档目标路径/槽位不能为空。');
  }

  const norm = normalizeSlotName(folder);
  const protectedSet = buildProtectedSlotSet(params.protectedSlots);
  if (protectedSet.has(norm)) {
    throw new WorldBoxError(
      'SLOT_PROTECTED',
      `禁止写入受保护的 WorldBox 存档槽「${norm}」（save1/2/3/4/5 及备份槽永久禁写）。`,
    );
  }

  const allowNorm = params.allowOverwriteSlot ? normalizeSlotName(params.allowOverwriteSlot) : null;
  if (allowNorm && allowNorm === norm) {
    return;
  }

  // If folder is a bare slot name, verify it doesn't already exist on disk or in knownOccupiedSlots
  const isBareSlot = !folder.includes('/') && !folder.includes('\\');
  if (isBareSlot) {
    const occupied = listExistingSaveSlots(params.savesDir);
    if (params.knownOccupiedSlots) {
      for (const s of params.knownOccupiedSlots) {
        if (isNonEmptyString(s)) occupied.add(normalizeSlotName(s));
      }
    }
    if (occupied.has(norm)) {
      throw new WorldBoxError(
        'SLOT_OCCUPIED',
        `存档槽「${folder}」已存在数据，禁止覆盖现有存档。请选择新的空槽。`,
      );
    }
  } else if (fs.existsSync(folder)) {
    // For absolute folder paths (e.g. campaign isolated checkpoint dir), forbid overwriting existing non-empty folder unless explicitly allowed
    try {
      const contents = fs.readdirSync(folder);
      if (contents.length > 0) {
        throw new WorldBoxError(
          'SLOT_OCCUPIED',
          `目标存档目录「${folder}」非空，禁止覆盖。`,
        );
      }
    } catch (err) {
      if (err instanceof WorldBoxError) throw err;
    }
  }
}

/**
 * Checks whether a point (x, y) lies inside a half-open rectangle [rect.x, rect.x + rect.w) x [rect.y, rect.y + rect.h).
 * Coordinate system: bottom-left origin (0, 0), +x east, +y north.
 */
export function pointInHalfOpenRect(x: number, y: number, rect: WorldBoxRect): boolean {
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
}

export function findContainingRegionId(
  point: WorldBoxPoint,
  regions: readonly WorldBoxRegion[],
): string | undefined {
  // Prefer smallest enclosing region (e.g. city/sect inside province)
  let best: WorldBoxRegion | undefined;
  let bestArea = Infinity;
  for (const region of regions) {
    if (pointInHalfOpenRect(point.x, point.y, region.rect)) {
      const area = region.rect.w * region.rect.h;
      if (area < bestArea) {
        best = region;
        bestArea = area;
      }
    }
  }
  return best?.id;
}

/**
 * Validates and normalizes a generic WorldBox blueprint JSON against the shared contract.
 */
export function validateWorldBoxBlueprint(raw: unknown): WorldBoxBlueprint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WorldBoxError('INVALID_BLUEPRINT', '蓝图根节点必须是 JSON 对象。');
  }
  const doc = raw as Record<string, unknown>;

  if (!doc.world || typeof doc.world !== 'object' || Array.isArray(doc.world)) {
    throw new WorldBoxError('INVALID_BLUEPRINT', '蓝图缺少 world 对象。');
  }
  const worldRaw = doc.world as Record<string, unknown>;
  const sizeParamRaw = worldRaw.sizeParam as Record<string, unknown> | undefined;
  if (!sizeParamRaw || typeof sizeParamRaw !== 'object') {
    throw new WorldBoxError('INVALID_BLUEPRINT', '蓝图 world.sizeParam 缺失。');
  }
  const zoneX = sizeParamRaw.zone_x;
  const zoneY = sizeParamRaw.zone_y;
  if (!isFiniteInt(zoneX) || zoneX < 1 || zoneX > 16 || !isFiniteInt(zoneY) || zoneY < 1 || zoneY > 16) {
    throw new WorldBoxError('INVALID_BLUEPRINT', 'world.sizeParam.zone_x / zone_y 必须为 1..16 的整数。');
  }
  const width = worldRaw.width;
  const height = worldRaw.height;
  if (!isFiniteInt(width) || width < 1 || width > 1024 || !isFiniteInt(height) || height < 1 || height > 1024) {
    throw new WorldBoxError('INVALID_BLUEPRINT', 'world.width / world.height 必须为 1..1024 的整数。');
  }

  const protectedSlotsRaw = Array.isArray(worldRaw.protectedSlots) ? worldRaw.protectedSlots : [];
  const protectedSlots = Array.from(
    buildProtectedSlotSet(protectedSlotsRaw.filter((s): s is string => isNonEmptyString(s))),
  );

  // terrainOps: strictly disc, integer radius 0..200, tile and/or topId
  if (!Array.isArray(doc.terrainOps)) {
    throw new WorldBoxError('INVALID_BLUEPRINT', '蓝图缺少 terrainOps 数组。');
  }
  const terrainOps: WorldBoxTerrainOp[] = doc.terrainOps.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `terrainOps[${idx}] 必须是对象。`);
    }
    const op = item as Record<string, unknown>;
    if (op.op !== 'disc') {
      throw new WorldBoxError('INVALID_BLUEPRINT', `terrainOps[${idx}].op 仅支持 "disc"（收到 ${String(op.op)}）。`);
    }
    if (!isFiniteInt(op.x) || !isFiniteInt(op.y)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `terrainOps[${idx}] 坐标 x/y 必须为整数。`);
    }
    if (!isFiniteInt(op.r) || op.r < 0 || op.r > 200) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `terrainOps[${idx}].r 必须为 0..200 的整数。`);
    }
    const tile = isNonEmptyString(op.tile) ? op.tile.trim() : undefined;
    const topId = isNonEmptyString(op.topId) ? op.topId.trim() : undefined;
    if (!tile && !topId) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `terrainOps[${idx}] 必须至少提供 tile 或 topId。`);
    }
    return {
      op: 'disc',
      tile,
      topId,
      x: op.x,
      y: op.y,
      r: op.r,
      note: typeof op.note === 'string' ? op.note : undefined,
    };
  });

  // Optional powerOps
  const powerOps: WorldBoxPowerOp[] = [];
  if (doc.powerOps !== undefined) {
    if (!Array.isArray(doc.powerOps)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', '蓝图 powerOps 必须为数组。');
    }
    for (let idx = 0; idx < doc.powerOps.length; idx++) {
      const rawP = doc.powerOps[idx];
      if (!rawP || typeof rawP !== 'object' || Array.isArray(rawP)) {
        throw new WorldBoxError('INVALID_BLUEPRINT', `powerOps[${idx}] 必须是对象。`);
      }
      const p = rawP as Record<string, unknown>;
      if (!isNonEmptyString(p.powerId) || !isFiniteInt(p.x) || !isFiniteInt(p.y)) {
        throw new WorldBoxError('INVALID_BLUEPRINT', `powerOps[${idx}] 必须包含 powerId 与整数坐标 x/y。`);
      }
      if (p.radius !== undefined && (!isFiniteInt(p.radius) || p.radius < 1 || p.radius > 50)) {
        throw new WorldBoxError('INVALID_BLUEPRINT', `powerOps[${idx}].radius 必须为 1..50 的整数。`);
      }
      if (p.pulses !== undefined && (!isFiniteInt(p.pulses) || p.pulses < 1 || p.pulses > 200)) {
        throw new WorldBoxError('INVALID_BLUEPRINT', `powerOps[${idx}].pulses 必须为 1..200 的整数。`);
      }
      powerOps.push({
        powerId: p.powerId.trim(),
        x: p.x,
        y: p.y,
        radius: p.radius as number | undefined,
        pulses: p.pulses as number | undefined,
        x2: isFiniteInt(p.x2) ? p.x2 : undefined,
        y2: isFiniteInt(p.y2) ? p.y2 : undefined,
        note: typeof p.note === 'string' ? p.note : undefined,
      });
    }
  }

  // regions (half-open rect)
  const regionIds = new Set<string>();
  const regionsRaw = Array.isArray(doc.regions) ? doc.regions : [];
  const regions: WorldBoxRegion[] = regionsRaw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `regions[${idx}] 必须是对象。`);
    }
    const r = item as Record<string, unknown>;
    if (!isNonEmptyString(r.id) || !isNonEmptyString(r.name)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `regions[${idx}] 缺少 id 或 name。`);
    }
    const id = r.id.trim();
    if (regionIds.has(id)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `regions 存在重复 id: ${id}`);
    }
    regionIds.add(id);

    const rectRaw = r.rect as Record<string, unknown> | undefined;
    if (
      !rectRaw ||
      !isFiniteInt(rectRaw.x) ||
      !isFiniteInt(rectRaw.y) ||
      !isFiniteInt(rectRaw.w) ||
      !isFiniteInt(rectRaw.h) ||
      rectRaw.w <= 0 ||
      rectRaw.h <= 0
    ) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `regions[${idx}].rect 必须为正宽高的整数半开矩形。`);
    }

    const vis = (r.defaultVisibility ?? 'public') as WorldBoxVisibility;
    if (!Object.hasOwn(VALID_VISIBILITIES, vis)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `regions[${idx}].defaultVisibility 非法: ${String(vis)}`);
    }

    return {
      id,
      name: r.name.trim(),
      kind: isNonEmptyString(r.kind) ? r.kind.trim() : 'zone',
      rect: { x: rectRaw.x, y: rectRaw.y, w: rectRaw.w, h: rectRaw.h },
      defaultVisibility: vis,
      overlayTags: Array.isArray(r.overlayTags)
        ? r.overlayTags.filter((t): t is string => isNonEmptyString(t)).map((t) => t.trim())
        : undefined,
      description: typeof r.description === 'string' ? r.description : undefined,
    };
  });

  // landmarks
  const landmarkIds = new Set<string>();
  const landmarksRaw = Array.isArray(doc.landmarks) ? doc.landmarks : [];
  const landmarks: WorldBoxLandmark[] = landmarksRaw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `landmarks[${idx}] 必须是对象。`);
    }
    const lm = item as Record<string, unknown>;
    if (!isNonEmptyString(lm.id) || !isNonEmptyString(lm.name) || !isFiniteInt(lm.x) || !isFiniteInt(lm.y)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `landmarks[${idx}] 缺少 id/name/整数坐标。`);
    }
    const id = lm.id.trim();
    if (landmarkIds.has(id)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `landmarks 存在重复 id: ${id}`);
    }
    landmarkIds.add(id);

    const vis = (lm.defaultVisibility ?? 'public') as WorldBoxVisibility;
    if (!Object.hasOwn(VALID_VISIBILITIES, vis)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `landmarks[${idx}].defaultVisibility 非法: ${String(vis)}`);
    }

    return {
      id,
      name: lm.name.trim(),
      regionId: isNonEmptyString(lm.regionId) ? lm.regionId.trim() : findContainingRegionId({ x: lm.x, y: lm.y }, regions) ?? '',
      x: lm.x,
      y: lm.y,
      kind: isNonEmptyString(lm.kind) ? lm.kind.trim() : 'landmark',
      defaultVisibility: vis,
      description: typeof lm.description === 'string' ? lm.description : undefined,
    };
  });

  // spawns
  const spawnKeys = new Set<string>();
  const spawnsRaw = Array.isArray(doc.spawns) ? doc.spawns : [];
  const spawns: WorldBoxSpawnSpec[] = spawnsRaw.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `spawns[${idx}] 必须是对象。`);
    }
    const sp = item as Record<string, unknown>;
    if (!isNonEmptyString(sp.spawnKey) || !isNonEmptyString(sp.assetId)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `spawns[${idx}] 缺少 spawnKey 或 assetId。`);
    }
    const spawnKey = sp.spawnKey.trim();
    if (spawnKeys.has(spawnKey)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `spawns 存在重复 spawnKey: ${spawnKey}`);
    }
    spawnKeys.add(spawnKey);

    if (!isFiniteInt(sp.x) || !isFiniteInt(sp.y)) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `spawns[${idx}] 坐标 x/y 必须为整数。`);
    }
    const count = sp.count ?? 1;
    if (!isFiniteInt(count) || count < 1 || count > 100) {
      throw new WorldBoxError('INVALID_BLUEPRINT', `spawns[${idx}].count 必须为 1..100 的整数。`);
    }

    let bindAs: WorldBoxSpawnSpec['bindAs'];
    if (sp.bindAs && typeof sp.bindAs === 'object' && !Array.isArray(sp.bindAs)) {
      const b = sp.bindAs as Record<string, unknown>;
      const role = isNonEmptyString(b.role) ? b.role.trim() : 'population';
      if (!Object.hasOwn(VALID_BIND_ROLES, role)) {
        throw new WorldBoxError('INVALID_BLUEPRINT', `spawns[${idx}].bindAs.role 非法: ${role}`);
      }
      bindAs = {
        role: role as 'named_npc' | 'population' | 'wildlife',
        displayName: isNonEmptyString(b.displayName) ? b.displayName.trim() : undefined,
        campaignEntityId: isNonEmptyString(b.campaignEntityId) ? b.campaignEntityId.trim() : undefined,
        overlayTags: Array.isArray(b.overlayTags)
          ? b.overlayTags.filter((t): t is string => isNonEmptyString(t)).map((t) => t.trim())
          : undefined,
      };
    }

    return {
      spawnKey,
      assetId: sp.assetId.trim(),
      x: sp.x,
      y: sp.y,
      count,
      adult: typeof sp.adult === 'boolean' ? sp.adult : undefined,
      spawnHeight: typeof sp.spawnHeight === 'number' && Number.isFinite(sp.spawnHeight) ? sp.spawnHeight : undefined,
      regionId: isNonEmptyString(sp.regionId)
        ? sp.regionId.trim()
        : findContainingRegionId({ x: sp.x, y: sp.y }, regions),
      semanticFaction: isNonEmptyString(sp.semanticFaction) ? sp.semanticFaction.trim() : undefined,
      bindAs,
    };
  });

  const overlayRules =
    doc.overlayRules && typeof doc.overlayRules === 'object' && !Array.isArray(doc.overlayRules)
      ? (doc.overlayRules as WorldBoxBlueprint['overlayRules'])
      : undefined;

  return {
    schemaVersion: typeof doc.schemaVersion === 'string' ? doc.schemaVersion : '1.0',
    id: isNonEmptyString(doc.id) ? doc.id.trim() : 'worldbox_blueprint',
    title: isNonEmptyString(doc.title) ? doc.title.trim() : 'WorldBox 沙盘蓝图',
    description: typeof doc.description === 'string' ? doc.description : undefined,
    world: {
      sizeParam: { zone_x: zoneX, zone_y: zoneY },
      width,
      height,
      targetSlot: isNonEmptyString(worldRaw.targetSlot) ? worldRaw.targetSlot.trim() : undefined,
      protectedSlots,
    },
    terrainOps,
    powerOps: powerOps.length > 0 ? powerOps : undefined,
    regions,
    landmarks,
    spawns,
    overlayRules,
  };
}

/**
 * Resolves a project-relative blueprint path safely (blocking directory traversal).
 */
export function resolveProjectRelativeBlueprintPath(projectDir: string, relPath: string): {
  relPath: string;
  absPath: string;
} {
  const cleaned = relPath.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('\0')) {
    throw new WorldBoxError('INVALID_PATH', '蓝图路径不能为空。');
  }
  const normalizedRel = path.posix.normalize(cleaned.replace(/\\/g, '/'));
  if (normalizedRel.startsWith('..') || normalizedRel.includes('/../')) {
    throw new WorldBoxError('INVALID_PATH', `拒绝越界路径：${relPath}`);
  }
  if (!normalizedRel.startsWith('worldbox/') || !normalizedRel.endsWith('.json')) {
    throw new WorldBoxError('INVALID_PATH', '项目内蓝图路径必须位于 worldbox/*.json 下。');
  }
  const rootAbs = path.resolve(projectDir);
  const absPath = path.resolve(rootAbs, normalizedRel);
  if (!absPath.startsWith(rootAbs + path.sep)) {
    throw new WorldBoxError('INVALID_PATH', `路径超出当前项目目录范围：${relPath}`);
  }
  return { relPath: normalizedRel, absPath };
}

/**
 * Resolves either a project-relative path (worldbox/*.json) or an explicitly authorized external .json file.
 */
export function resolveImportableBlueprintPath(params: {
  projectDir: string;
  sourcePath: string;
  allowExternalAbsolute?: boolean;
}): { absPath: string; isExternal: boolean; relPath?: string } {
  const raw = params.sourcePath.trim();
  if (!raw || raw.includes('\0')) {
    throw new WorldBoxError('INVALID_PATH', '蓝图源路径不能为空。');
  }

  const expanded = raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
  if (path.isAbsolute(expanded)) {
    if (!params.allowExternalAbsolute) {
      throw new WorldBoxError('INVALID_PATH', '当前上下文禁止直接读取项目外绝对路径蓝图。');
    }
    const resolved = path.resolve(expanded);
    if (!resolved.endsWith('.json')) {
      throw new WorldBoxError('INVALID_PATH', '外部蓝图文件必须为 .json。');
    }
    const rootAbs = path.resolve(params.projectDir);
    const isInside = resolved.startsWith(rootAbs + path.sep);
    return {
      absPath: resolved,
      isExternal: !isInside,
      relPath: isInside ? path.relative(rootAbs, resolved).replace(/\\/g, '/') : undefined,
    };
  }

  const rel = resolveProjectRelativeBlueprintPath(params.projectDir, expanded);
  return { absPath: rel.absPath, isExternal: false, relPath: rel.relPath };
}

/**
 * Resolves default local launch config for worldbox-mcp 0.6.0 from env or workstation conventions.
 * Never embeds or copies any third-party secrets/tokens.
 */
export function resolveDefaultLaunchConfig(override?: Partial<WorldBoxLaunchConfig>): WorldBoxLaunchConfig {
  const home = os.homedir();
  const defaultServerScript = path.resolve(
    process.env.TTTRPGE_WORLDBOX_SERVER_SCRIPT ||
      path.join(home, 'checkouts/obelisk-workshop-stack/scripts/worldbox/server.py'),
  );
  const defaultWorldboxDir =
    override?.worldboxDir ||
    process.env.WORLDBOX_MCP_WORLDBOX_DIR ||
    path.join(home, 'Library/Application Support/com.zagrios.obelisk/Games/Steam/steam-1206560-windows');

  const command =
    override?.command ||
    process.env.TTTRPGE_WORLDBOX_MCP_CMD ||
    (fs.existsSync('/opt/homebrew/bin/uvx') ? '/opt/homebrew/bin/uvx' : 'uvx');

  const envArgs = process.env.TTTRPGE_WORLDBOX_MCP_ARGS
    ? process.env.TTTRPGE_WORLDBOX_MCP_ARGS.split(/\s+/).filter(Boolean)
    : undefined;

  const args = override?.args ?? envArgs ?? [
    '--from',
    'worldbox-mcp==0.6.0',
    'python',
    '-B',
    defaultServerScript,
  ];

  // Auto-detect WorldBox saves directory if accessible under Wine prefix / user data
  const defaultSavesDir =
    override?.savesDir ||
    process.env.TTTRPGE_WORLDBOX_SAVES_DIR ||
    detectWorldBoxSavesDir(defaultWorldboxDir);

  return {
    command,
    args,
    env: override?.env,
    cwd: override?.cwd,
    worldboxDir: defaultWorldboxDir,
    savesDir: defaultSavesDir,
    timeoutMs: override?.timeoutMs ?? 30_000,
  };
}

function detectWorldBoxSavesDir(worldboxDir: string): string | undefined {
  const gameFolder = path.basename(worldboxDir);
  const candidates = [
    path.join(worldboxDir, 'saves'),
    path.resolve(
      worldboxDir,
      '../../../Prefixes',
      gameFolder,
      'drive_c/users/crossover/AppData/LocalLow/mkarpenko/WorldBox/saves',
    ),
    path.resolve(
      worldboxDir,
      '../../../Prefixes',
      gameFolder,
      'drive_c/users/steamuser/AppData/LocalLow/mkarpenko/WorldBox/saves',
    ),
    path.resolve(worldboxDir, '../../drive_c/users/crossover/AppData/LocalLow/mkarpenko/WorldBox/saves'),
    path.resolve(worldboxDir, '../../drive_c/users/steamuser/AppData/LocalLow/mkarpenko/WorldBox/saves'),
    path.join(os.homedir(), 'Library/Application Support/mkarpenko/WorldBox/saves'),
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}
