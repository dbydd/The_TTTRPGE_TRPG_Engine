import fs from 'node:fs';
import path from 'node:path';
import {
  extractWidgetMetadataFromHtml,
  type ProjectManager,
} from '../db/projectManager';
import { ensureCampaignContextFiles } from '../engine/contextFiles';
import type { AcpSessionHub } from '../acp';
import type { PiPuppetHub } from '../engine/piPuppetHub';
import type { PiSessionHub } from '../engine/piSessionHub';
import {
  writeThroughSharedAgentsMd,
  writeThroughSharedWorkspaceFile,
} from '../engine/sharedAgentVault';
import { nowLabel } from './context';
import type { RealtimeHub } from './realtimeHub';
import type { WorldBoxService } from './worldBoxService';

export interface ProjectWatcherDeps {
  projects: ProjectManager;
  realtime: Pick<RealtimeHub, 'broadcastCampaign'>;
  piHub: Pick<PiSessionHub, 'disposeProject' | 'disposeAgent'>;
  piPuppetHub: Pick<PiPuppetHub, 'disposeProject' | 'disposePuppet' | 'syncPuppetStateHooks'>;
  acpHub?: Pick<AcpSessionHub, 'disposeProject' | 'disposeParticipant'>;
  worldBox?: Pick<WorldBoxService, 'reloadFromDisk'>;
  debounceMs?: number;
  suppressCooldownMs?: number;
}

export interface FileSyncResult {
  handled: boolean;
  reloadedCampaign: boolean;
  hotMountedWidgetIds: string[];
  updatedWidgetIds: string[];
  disposedAgentIds: string[];
  disposedAllAgents: boolean;
  disposedPuppetIds: string[];
  disposedAllPuppets: boolean;
}

const IGNORED_SEGMENTS = new Set([
  '.git',
  '.checkpoints',
  '.pi',
  '.pi-sessions',
  '.pi-agent',
  '.acp-sessions',
  '.acp-session.json',
  'node_modules',
]);

function normalizeRelPosix(rawFilename: string): string {
  return rawFilename
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function isIgnoredWatchPath(relPosix: string): boolean {
  if (!relPosix) return true;
  const segs = relPosix.split('/');
  for (const seg of segs) {
    if (!seg) continue;
    if (IGNORED_SEGMENTS.has(seg)) return true;
  }
  const base = segs[segs.length - 1] || '';
  if (
    base === '.DS_Store' ||
    base.endsWith('.sqlite') ||
    base.endsWith('.sqlite-wal') ||
    base.endsWith('.sqlite-shm') ||
    base.endsWith('.tmp') ||
    base.endsWith('.swp') ||
    base.endsWith('~')
  ) {
    return true;
  }
  return false;
}

function scanWidgetIdsOnDisk(projectDir: string): Set<string> {
  const dir = path.join(projectDir, 'widgets');
  const ids = new Set<string>();
  if (!fs.existsSync(dir)) return ids;
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.html')) {
      const id = name.slice(0, -5);
      if (id) ids.add(id);
    } else if (name.endsWith('.meta.json')) {
      const id = name.slice(0, -10);
      if (id) ids.add(id);
    }
  }
  return ids;
}

/**
 * Reactive Project Filesystem Watcher:
 * Monitors `<project-dir>/` for both external IDE edits and Agent `write`/`edit` tool calls,
 * hot-mounting new `widgets/*.html` into the Dynamic Canvas, reloading `.context/*.md` /
 * `AGENTS.md` / `PUPPET.md` sessions on edit, and syncing `puppets/`, `lore/`, `quests/`,
 * `handouts/`, `map/`, `players/<id>/workspace/` straight to WebSocket clients.
 */
export class ProjectWatcherService {
  private readonly projects: ProjectManager;
  private readonly realtime: Pick<RealtimeHub, 'broadcastCampaign'>;
  private readonly piHub: Pick<PiSessionHub, 'disposeProject' | 'disposeAgent'>;
  private readonly piPuppetHub: Pick<
    PiPuppetHub,
    'disposeProject' | 'disposePuppet' | 'syncPuppetStateHooks'
  >;
  private readonly acpHub?: Pick<AcpSessionHub, 'disposeProject' | 'disposeParticipant'>;
  private readonly worldBox?: Pick<WorldBoxService, 'reloadFromDisk'>;
  private readonly debounceMs: number;
  private readonly suppressCooldownMs: number;
  private readonly unregisterSaveHooks: () => void;

  private activeWatcher: fs.FSWatcher | null = null;
  private watchedProjectId: string | null = null;
  private pendingPaths = new Map<string, Set<string>>();
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private savingDepth = new Map<string, number>();
  private suppressUntil = new Map<string, number>();
  private knownWidgetIds = new Map<string, Set<string>>();

  constructor(deps: ProjectWatcherDeps) {
    this.projects = deps.projects;
    this.realtime = deps.realtime;
    this.piHub = deps.piHub;
    this.piPuppetHub = deps.piPuppetHub;
    this.acpHub = deps.acpHub;
    this.worldBox = deps.worldBox;
    this.debounceMs = deps.debounceMs ?? 150;
    this.suppressCooldownMs = deps.suppressCooldownMs ?? 450;

    this.unregisterSaveHooks = this.projects.registerSaveHooks({
      onBeforeSave: (projectId) => {
        this.savingDepth.set(projectId, (this.savingDepth.get(projectId) ?? 0) + 1);
        this.suppressUntil.set(projectId, Date.now() + this.suppressCooldownMs);
      },
      onAfterSave: (projectId, snapshot) => {
        const next = Math.max(0, (this.savingDepth.get(projectId) ?? 1) - 1);
        this.savingDepth.set(projectId, next);
        this.suppressUntil.set(projectId, Date.now() + this.suppressCooldownMs);
        this.knownWidgetIds.set(
          projectId,
          new Set(snapshot.widgets.map((w) => w.id))
        );
      },
    });
  }

  getWatchedProjectId(): string | null {
    return this.watchedProjectId;
  }

  suppressProject(projectId: string, durationMs = this.suppressCooldownMs): void {
    this.suppressUntil.set(projectId, Math.max(this.suppressUntil.get(projectId) ?? 0, Date.now() + durationMs));
  }

  watchProject(projectId: string): void {
    if (this.watchedProjectId === projectId && this.activeWatcher) {
      return;
    }
    this.stopWatching();

    const store = this.projects.getStore(projectId);
    if (!fs.existsSync(store.projectDir)) return;

    this.watchedProjectId = projectId;
    this.knownWidgetIds.set(projectId, scanWidgetIdsOnDisk(store.projectDir));

    try {
      this.activeWatcher = fs.watch(
        store.projectDir,
        { recursive: true },
        (_eventType, rawFilename) => {
          if (!rawFilename) return;
          const relPosix = normalizeRelPosix(String(rawFilename));
          if (isIgnoredWatchPath(relPosix)) return;

          // Ignore FSEvent echoes produced by our own ProjectStore.save()
          if (
            (this.savingDepth.get(projectId) ?? 0) > 0 ||
            Date.now() < (this.suppressUntil.get(projectId) ?? 0)
          ) {
            return;
          }

          let bucket = this.pendingPaths.get(projectId);
          if (!bucket) {
            bucket = new Set<string>();
            this.pendingPaths.set(projectId, bucket);
          }
          bucket.add(relPosix);

          const existingTimer = this.debounceTimers.get(projectId);
          if (existingTimer) clearTimeout(existingTimer);
          const timer = setTimeout(() => {
            this.debounceTimers.delete(projectId);
            const queued = this.pendingPaths.get(projectId);
            this.pendingPaths.delete(projectId);
            if (!queued || queued.size === 0) return;
            this.handleFileChanges(projectId, [...queued], { source: 'fs_watch' });
          }, this.debounceMs);
          this.debounceTimers.set(projectId, timer);
        }
      );

      if (typeof (this.activeWatcher as unknown as { on?: unknown }).on === 'function') {
        (this.activeWatcher as unknown as { on: (ev: string, fn: (err: Error) => void) => void }).on(
          'error',
          (err: Error) => {
            console.warn(`[ProjectWatcher] watcher error on ${projectId}:`, err.message);
          }
        );
      }
    } catch (err) {
      console.warn(
        `[ProjectWatcher] failed to watch ${store.projectDir}:`,
        err instanceof Error ? err.message : String(err)
      );
      this.activeWatcher = null;
    }
  }

  stopWatching(): void {
    if (this.activeWatcher) {
      try {
        this.activeWatcher.close();
      } catch {
        // ignore close error
      }
      this.activeWatcher = null;
    }
    this.watchedProjectId = null;
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.pendingPaths.clear();
  }

  dispose(): void {
    this.stopWatching();
    this.unregisterSaveHooks();
  }

  /**
   * Synchronously process a batch of changed project-relative POSIX file paths.
   * Invoked both from debounced `fs.watch` events AND immediately from Pi's `tool_result`
   * hook whenever an Agent succeeds on `write`/`edit` (zero race with follow-up tool calls!).
   */
  handleFileChanges(
    projectId: string,
    relPaths: string[],
    options?: { source?: 'fs_watch' | 'agent_tool'; actorAgentId?: string }
  ): FileSyncResult {
    const result: FileSyncResult = {
      handled: false,
      reloadedCampaign: false,
      hotMountedWidgetIds: [],
      updatedWidgetIds: [],
      disposedAgentIds: [],
      disposedAllAgents: false,
      disposedPuppetIds: [],
      disposedAllPuppets: false,
    };

    const cleaned = [...new Set(relPaths.map(normalizeRelPosix).filter((p) => !isIgnoredWatchPath(p)))];
    if (cleaned.length === 0) return result;

    const store = this.projects.getStore(projectId);
    if (!store.exists()) return result;

    // Ensure knownWidgetIds is primed even if watchProject() hasn't been called (e.g. direct tests)
    if (!this.knownWidgetIds.has(projectId)) {
      const diskIds = scanWidgetIdsOnDisk(store.projectDir);
      // Exclude newly written html files in this very batch if we don't have a baseline yet
      for (const p of cleaned) {
        const m = p.match(/^widgets\/([^/]+)\.html$/);
        if (m) {
          const metaPath = path.join(store.projectDir, 'widgets', `${m[1]}.meta.json`);
          if (!fs.existsSync(metaPath)) diskIds.delete(m[1]);
        }
      }
      this.knownWidgetIds.set(projectId, diskIds);
    }
    const knownWidgets = this.knownWidgetIds.get(projectId)!;

    let shouldReloadCampaign = false;
    let mapZonesChanged = false;
    let mapBoardChanged = false;
    let puppetsJsonChanged = false;
    let contextFilesChanged = false;
    let disposeKpOnly = false;
    let worldBoxChanged = false;

    const touchedWidgetIds = new Set<string>();
    const touchedUploadImages = new Set<string>();
    const touchedSharedAgentsMd = new Set<string>();
    const touchedSharedWorkspace: Array<{ agentId: string; subPath: string }> = [];

    for (const rel of cleaned) {
      // 1. Context files -> selective Pi session invalidation (preserves .jsonl history)
      if (rel === '.context/SYSTEM.md' || rel === '.context/RULES.md') {
        result.disposedAllAgents = true;
        contextFilesChanged = true;
        continue;
      }
      if (rel === '.context/KP_SYSTEM.md') {
        disposeKpOnly = true;
        contextFilesChanged = true;
        continue;
      }
      if (rel === '.context/STAGE_SYSTEM.md') {
        result.disposedAllPuppets = true;
        contextFilesChanged = true;
        continue;
      }
      const agentMdMatch = rel.match(/^players\/([^/]+)\/AGENTS\.md$/);
      if (agentMdMatch) {
        result.disposedAgentIds.push(agentMdMatch[1]);
        touchedSharedAgentsMd.add(agentMdMatch[1]);
        contextFilesChanged = true;
        continue;
      }
      const puppetMdMatch = rel.match(/^puppets\/([^/]+)\/PUPPET\.md$/);
      if (puppetMdMatch) {
        result.disposedPuppetIds.push(puppetMdMatch[1]);
        contextFilesChanged = true;
        continue;
      }

      // 2. Dynamic sandbox widgets -> auto-synthesize .meta.json & hot-mount!
      const widgetHtmlMatch = rel.match(/^widgets\/([^/]+)\.html$/);
      if (widgetHtmlMatch) {
        touchedWidgetIds.add(widgetHtmlMatch[1]);
        shouldReloadCampaign = true;
        continue;
      }
      const widgetMetaMatch = rel.match(/^widgets\/([^/]+)\.meta\.json$/);
      if (widgetMetaMatch) {
        touchedWidgetIds.add(widgetMetaMatch[1]);
        shouldReloadCampaign = true;
        continue;
      }

      // 2.5 Auto-register images dropped into `assets/uploads/*` (by MCP tools, Bash, or users) into 素材库!
      const uploadImgMatch = rel.match(/^assets\/uploads\/([^/]+)$/);
      if (uploadImgMatch && /\.(png|jpe?g|webp|gif|svg)$/i.test(uploadImgMatch[1])) {
        touchedUploadImages.add(uploadImgMatch[1]);
        shouldReloadCampaign = true;
        continue;
      }

      // 3. Campaign state JSON / workspace / assets / llmwiki
      if (
        rel.startsWith('puppets/') &&
        rel.endsWith('.json')
      ) {
        puppetsJsonChanged = true;
        shouldReloadCampaign = true;
        continue;
      }
      if (rel === 'map/zones.json') {
        mapZonesChanged = true;
        shouldReloadCampaign = true;
        continue;
      }
      if (rel === 'map/board.json') {
        mapBoardChanged = true;
        shouldReloadCampaign = true;
        continue;
      }
      if (rel === 'worldbox/state.json' || /^worldbox\/[^/]+\.json$/.test(rel)) {
        worldBoxChanged = true;
        continue;
      }
      const wsMatch = rel.match(/^players\/([^/]+)\/workspace\/(.+)$/);
      if (wsMatch) {
        touchedSharedWorkspace.push({ agentId: wsMatch[1], subPath: wsMatch[2] });
        shouldReloadCampaign = true;
        continue;
      }
      if (
        rel.startsWith('lore/') ||
        rel.startsWith('quests/') ||
        rel.startsWith('handouts/') ||
        rel.startsWith('map/') ||
        rel.startsWith('stickers/') ||
        rel.startsWith('llmwiki/') ||
        rel === 'assets.json' ||
        rel === 'project.json'
      ) {
        shouldReloadCampaign = true;
      }
    }

    // Materialize missing *.meta.json for any freshly written widgets/<id>.html
    for (const wid of touchedWidgetIds) {
      const htmlPath = path.join(store.projectDir, 'widgets', `${wid}.html`);
      const metaPath = path.join(store.projectDir, 'widgets', `${wid}.meta.json`);
      if (!fs.existsSync(htmlPath)) {
        knownWidgets.delete(wid);
        continue;
      }

      const isBrandNew = !knownWidgets.has(wid);
      if (!fs.existsSync(metaPath)) {
        try {
          const html = fs.readFileSync(htmlPath, 'utf8');
          const inferred = extractWidgetMetadataFromHtml(wid, html);
          this.suppressProject(projectId);
          fs.writeFileSync(metaPath, JSON.stringify(inferred, null, 2), 'utf8');
        } catch (err) {
          console.warn(`[ProjectWatcher] failed to synthesize meta for widget ${wid}:`, err);
        }
      }
      if (isBrandNew) {
        result.hotMountedWidgetIds.push(wid);
      } else {
        result.updatedWidgetIds.push(wid);
      }
      knownWidgets.add(wid);
    }

    // Apply session invalidations (never dispose the currently running actor mid-turn if agent_tool edited its own AGENTS.md;
    // PiSessionHub's configFingerprint check on the next turn will still pick up the new AGENTS.md automatically!)
    const skipSelfDisposeId = options?.source === 'agent_tool' ? options.actorAgentId : undefined;
    if (result.disposedAllAgents) {
      this.piHub.disposeProject(projectId, skipSelfDisposeId);
      if (this.acpHub) {
        try {
          const campMeta = store.load();
          for (const ag of campMeta.agents) {
            if (ag.kind === 'human_pl') continue;
            if (skipSelfDisposeId && ag.id === skipSelfDisposeId) continue;
            void this.acpHub.disposeParticipant(
              projectId,
              ag.kind === 'kp' ? 'kp' : 'ai_pl',
              ag.id,
              { clearPersistedSession: true, projectDir: store.projectDir }
            );
          }
        } catch {
          void this.acpHub.disposeProject(projectId);
        }
      }
    } else {
      const uniqueDisposeAgents = new Set(result.disposedAgentIds);
      if (disposeKpOnly) {
        try {
          const campMeta = store.load();
          const kp = campMeta.agents.find((a) => a.kind === 'kp');
          if (kp) uniqueDisposeAgents.add(kp.id);
        } catch {
          uniqueDisposeAgents.add('kp-core');
        }
      }
      for (const agId of uniqueDisposeAgents) {
        if (skipSelfDisposeId && agId === skipSelfDisposeId) continue;
        this.piHub.disposeAgent(projectId, agId);
        if (this.acpHub) {
          void this.acpHub.disposeParticipant(projectId, 'kp', agId, {
            clearPersistedSession: true,
            projectDir: store.projectDir,
          });
          void this.acpHub.disposeParticipant(projectId, 'ai_pl', agId, {
            clearPersistedSession: true,
            projectDir: store.projectDir,
          });
        }
      }
      result.disposedAgentIds = [...uniqueDisposeAgents];
    }

    if (result.disposedAllPuppets) {
      this.piPuppetHub.disposeProject(projectId);
      if (this.acpHub) {
        try {
          const campMeta = store.load();
          for (const p of campMeta.puppets) {
            void this.acpHub.disposeParticipant(projectId, 'puppet', p.id, {
              clearPersistedSession: true,
              projectDir: store.projectDir,
            });
          }
        } catch {
          // ignore
        }
      }
    } else if (result.disposedPuppetIds.length > 0) {
      const uniquePuppets = [...new Set(result.disposedPuppetIds)];
      for (const pid of uniquePuppets) {
        this.piPuppetHub.disposePuppet(projectId, pid);
        if (this.acpHub) {
          void this.acpHub.disposeParticipant(projectId, 'puppet', pid, {
            clearPersistedSession: true,
            projectDir: store.projectDir,
          });
        }
      }
      result.disposedPuppetIds = uniquePuppets;
    }

    if (worldBoxChanged) {
      result.handled = true;
      this.worldBox?.reloadFromDisk(projectId);
    }
    if (!shouldReloadCampaign && !contextFilesChanged) {
      return result;
    }

    // Suppress FSEvent echoes from any follow-up save/load sync
    if (options?.source === 'agent_tool') {
      this.suppressProject(projectId);
    }

    let camp;
    try {
      camp = store.load();
    } catch (err) {
      // Mid-edit malformed JSON: gracefully skip broadcast until next valid write
      console.warn(
        `[ProjectWatcher] skipping reload for ${projectId} due to temporary parse error:`,
        err instanceof Error ? err.message : String(err)
      );
      return result;
    }

    result.handled = true;
    result.reloadedCampaign = true;

    let needsSave = false;
    let notice: { text: string; targetTab: string } | undefined;

    // 0. Write-through sync to Shared Agent Vault when a linked agent's AGENTS.md or workspace changed on disk
    for (const agId of touchedSharedAgentsMd) {
      const ag = camp.agents.find((a) => a.id === agId);
      if (!ag?.sharedRef?.sharedId || ag.sharedRef.syncAgentsMd === false) continue;
      const localMd = path.join(store.projectDir, 'players', ag.id, 'AGENTS.md');
      if (fs.existsSync(localMd)) {
        try {
          writeThroughSharedAgentsMd(store.projectDir, camp, ag, fs.readFileSync(localMd, 'utf8'));
        } catch {
          // ignore sync errors
        }
      }
    }
    for (const item of touchedSharedWorkspace) {
      const ag = camp.agents.find((a) => a.id === item.agentId);
      if (!ag?.sharedRef?.sharedId || ag.sharedRef.syncWorkspace === false) continue;
      const localFile = path.join(store.projectDir, 'players', ag.id, 'workspace', item.subPath);
      if (fs.existsSync(localFile)) {
        try {
          writeThroughSharedWorkspaceFile(
            store.projectDir,
            camp,
            ag,
            item.subPath,
            fs.readFileSync(localFile, 'utf8')
          );
        } catch {
          // ignore sync errors
        }
      }
    }

    // 0.5 Auto-register newly dropped image files in `assets/uploads/*` into 素材库 (`assets.json`)
    if (touchedUploadImages.size > 0) {
      const actorName = options?.actorAgentId
        ? camp.agents.find((a) => a.id === options.actorAgentId)?.name || options.actorAgentId
        : undefined;
      const addedAssets = store.syncUploadedImagesToAssets(camp, {
        onlyFilenames: [...touchedUploadImages],
        sourceLabel: actorName ? `Agent「${actorName}」` : '本地/MCP 生图',
        extraTags: actorName ? [actorName, 'Agent生图'] : ['MCP/本地生图'],
      });
      if (addedAssets.length > 0) {
        needsSave = true;
        if (!notice) {
          notice = {
            text: `素材库自动收录 ${addedAssets.length} 张新图片（${addedAssets.map((a) => a.name).join('、')}）`,
            targetTab: 'table',
          };
        }
      }
    }

    // 1. Hot-mount brand-new widget(s) as active widget & log to bridgeLogs
    if (result.hotMountedWidgetIds.length > 0) {
      const latestId = result.hotMountedWidgetIds[result.hotMountedWidgetIds.length - 1];
      const spec = camp.widgets.find((w) => w.id === latestId);
      if (spec) {
        camp.activeWidgetId = spec.id;
        camp.bridgeLogs.unshift({
          id: `blog-watch-${Date.now().toString(36)}`,
          time: nowLabel(),
          direction: 'host_to_widget',
          summary: `文件系统热挂载新沙箱组件「${spec.title}」(${spec.id}.html)`,
        });
        camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
        needsSave = true;
        notice = {
          text: `新沙箱组件「${spec.title}」已热加载到动态画布`,
          targetTab: 'canvas',
        };
      }
    } else if (result.updatedWidgetIds.length > 0) {
      const latestId = result.updatedWidgetIds[result.updatedWidgetIds.length - 1];
      const spec = camp.widgets.find((w) => w.id === latestId);
      if (spec) {
        notice = {
          text: `沙箱组件「${spec.title}」已热更新`,
          targetTab: 'canvas',
        };
      }
    }

    // 2. Sync currentLocation from map/zones.json if KP updated the active zone directly
    if (mapZonesChanged) {
      const currentZone = camp.zones.find((z) => z.status === 'current');
      if (currentZone) {
        const cleanName = currentZone.name.replace('（当前位置）', '').trim() || currentZone.name;
        if (cleanName && cleanName !== camp.currentLocation) {
          camp.currentLocation = cleanName;
          needsSave = true;
        }
      }
    }
    if (mapBoardChanged && !notice) {
      notice = {
        text: '探索地图底图 / 图钉标注已实时热同步',
        targetTab: 'canvas',
      };
    }

    // 3. Ensure any newly created puppet JSON gets a PUPPET.md dossier & sync state hooks
    if (puppetsJsonChanged) {
      this.suppressProject(projectId);
      ensureCampaignContextFiles(store.projectDir, camp);
    }

    if (needsSave) {
      store.save(camp);
    }

    this.realtime.broadcastCampaign(camp, notice);
    return result;
  }
}
