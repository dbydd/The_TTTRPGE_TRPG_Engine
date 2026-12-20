import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AcpSessionHub, runStdioMcpRelay } from './acp';
import { initCampaignDirectory, ProjectManager } from './db/projectManager';
import type { UserRole } from './types';
import { PiPuppetHub } from './engine/piPuppetHub';
import { PiSessionHub } from './engine/piSessionHub';
import { CORS_HEADERS, jsonResponse, serveStaticFile, serveWebApp } from './http/responses';
import { handleAcpRoutes } from './routes/acpRoutes';
import { handleCampaignRoutes } from './routes/campaignRoutes';
import { handleEntityRoutes } from './routes/entityRoutes';
import { handleStageRoutes } from './routes/stageRoutes';
import { handleTableRoutes } from './routes/tableRoutes';
import { handleWorldBoxRoutes } from './routes/worldBoxRoutes';
import { nowLabel, type ServerContext } from './services/context';
import { createTurnQueue } from './services/turnQueue';
import { CampaignDirectorService } from './services/campaignDirectorService';
import { DiceMaidenService } from './services/diceMaidenService';
import { ModelCatalogService } from './services/modelCatalogService';
import { PiObservatoryService } from './services/piObservatoryService';
import { ProjectWatcherService } from './services/projectWatcher';
import { RealtimeHub } from './services/realtimeHub';
import { StageOrchestrator } from './services/stageOrchestrator';
import { StickerService } from './services/stickerService';
import { TableOrchestrator } from './services/tableOrchestrator';
import { WorldBoxService } from './services/worldBoxService';
import { isWorldBoxEnabled } from './worldbox/types';
import { PROJECT_SPEC_TEXT } from './specDoc';

// Hidden stdio-to-HTTP MCP relay subcommand for ACP agents in compiled single-binary CLI mode
const acpRelayFlagIdx = Bun.argv.indexOf('--acp-mcp-relay');
if (acpRelayFlagIdx >= 0) {
  const relayTargetUrl = Bun.argv[acpRelayFlagIdx + 1] || '';
  await runStdioMcpRelay(relayTargetUrl);
  process.exit(0);
}

const { values: cli, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    'project-dir': { type: 'string', short: 'p' },
    title: { type: 'string' },
    subtitle: { type: 'string' },
    template: { type: 'string' },
    location: { type: 'string' },
    port: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
  strict: false,
  allowPositionals: true,
});

if (cli.help) {
  if (positionals[0] === 'spec') {
    console.log(PROJECT_SPEC_TEXT);
    process.exit(0);
  }
  console.log(`TTTRPGE Engine Server & CLI（单实例 · 单战役目录模式）
启动服务（同时提供 Web 界面 + API + WebSocket）：
  tttrpge [--project-dir <战役目录>] [--port 3490]
  tttrpge <战役目录> [--port 3490]

查看内嵌项目目录约定与上下文组装规范：
  tttrpge spec
  tttrpge --help spec

命令行初始化跑团战役目录（直接在目标目录建团）：
  tttrpge init <目标目录路径> --title "战役名" [--subtitle "副标题"] [--location "开场地点"]

环境变量等价参数：
  TTTRPGE_PROJECT_DIR   单个跑团战役目录（未指定时若当前目录含 project.json 则自动挂载，否则默认 ./default-campaign）
  TTTRPGE_PORT          服务端口（默认：3490）
  TTTRPGE_HOME          覆盖引擎静态资源与前端产物所在目录
`);
  process.exit(0);
}

if (positionals[0] === 'spec') {
  console.log(PROJECT_SPEC_TEXT);
  process.exit(0);
}

// CLI subcommand: `init <target-dir> --title "..."`
if (positionals[0] === 'init') {
  const targetDirArg = positionals[1];
  if (!targetDirArg) {
    console.error('用法：tttrpge init <目标目录路径> --title "战役名" [--subtitle "副标题"] [--location "开场地点"]');
    process.exit(1);
  }
  const resolvedTarget = path.resolve(targetDirArg);
  const dirName = path.basename(resolvedTarget);
  const created = initCampaignDirectory(resolvedTarget, {
    title: (typeof cli.title === 'string' && cli.title) || dirName,
    subtitle: typeof cli.subtitle === 'string' ? cli.subtitle : undefined,
    template: 'blank',
    location: typeof cli.location === 'string' ? cli.location : undefined,
    campaignId: dirName,
  });
  console.log(`已初始化跑团战役目录：${created.store.projectDir}`);
  console.log(`  战役 ID：${created.campaign.id}（模板：blank）`);
  console.log(`  启动命令：tttrpge --project-dir "${created.store.projectDir}"`);
  process.exit(0);
}

function resolveRuntimePaths(): {
  repoRoot: string;
  builtinStickersDir: string;
  webDistDir: string;
} {
  const candidateRoots: string[] = [];
  if (process.env.TTTRPGE_HOME?.trim()) {
    candidateRoots.push(path.resolve(process.env.TTTRPGE_HOME.trim()));
  }
  // Source-tree execution (`bun apps/server/src/index.ts`)
  if (!import.meta.dir.startsWith('/$bunfs')) {
    candidateRoots.push(path.resolve(import.meta.dir, '../../..'));
  }
  // Compiled binary or symlinked CLI (`~/.local/bin/tttrpge` -> real bundle directory)
  try {
    const execReal = fs.realpathSync(process.execPath);
    const execDir = path.dirname(execReal);
    candidateRoots.push(execDir, path.resolve(execDir, '..'));
  } catch {
    // ignore
  }
  // Also check argv[1] when launched via wrapper script
  if (process.argv[1] && !process.argv[1].startsWith('/$bunfs')) {
    try {
      const scriptReal = fs.realpathSync(process.argv[1]);
      const scriptDir = path.dirname(scriptReal);
      candidateRoots.push(scriptDir, path.resolve(scriptDir, '..'), path.resolve(scriptDir, '../../..'));
    } catch {
      // ignore
    }
  }

  let repoRoot = process.cwd();
  let builtinStickersDir = '';
  let webDistDir = '';

  for (const root of candidateRoots) {
    if (!builtinStickersDir) {
      for (const rel of ['apps/server/data/assets/stickers', 'stickers', 'data/assets/stickers']) {
        const p = path.join(root, rel);
        if (fs.existsSync(p)) {
          builtinStickersDir = p;
          repoRoot = root;
          break;
        }
      }
    }
    if (!webDistDir) {
      for (const rel of ['apps/web/dist', 'web', 'dist/web']) {
        const p = path.join(root, rel);
        if (fs.existsSync(path.join(p, 'index.html'))) {
          webDistDir = p;
          if (!builtinStickersDir) repoRoot = root;
          break;
        }
      }
    }
    if (builtinStickersDir && webDistDir) break;
  }

  return {
    repoRoot,
    builtinStickersDir: builtinStickersDir || path.join(repoRoot, 'apps/server/data/assets/stickers'),
    webDistDir,
  };
}

const PORT = Number(cli.port || process.env.TTTRPGE_PORT || 3490);
const { repoRoot: REPO_ROOT, builtinStickersDir: BUILTIN_STICKERS_DIR, webDistDir: WEB_DIST_DIR } =
  resolveRuntimePaths();

const positionalDir =
  positionals[0] && positionals[0] !== 'init' && positionals[0] !== 'spec'
    ? positionals[0]
    : undefined;

const projectDirArg =
  (typeof cli['project-dir'] === 'string' && cli['project-dir']) ||
  positionalDir ||
  process.env.TTTRPGE_PROJECT_DIR ||
  (fs.existsSync(path.join(process.cwd(), 'project.json'))
    ? process.cwd()
    : fs.existsSync(path.join(REPO_ROOT, 'projects'))
      ? path.join(REPO_ROOT, 'projects', 'default-campaign')
      : path.join(process.cwd(), 'default-campaign'));

const projects = new ProjectManager({
  projectDir: projectDirArg,
});
const stickers = new StickerService(BUILTIN_STICKERS_DIR);
const acpHub = new AcpSessionHub();
let actualServerPort = PORT;
const getMcpUrlBase = () => `http://127.0.0.1:${actualServerPort}`;
let realtime!: RealtimeHub;
let piHub!: PiSessionHub;
let projectWatcher!: ProjectWatcherService;

const piPuppetHub = new PiPuppetHub({
  getStore: (projectId) => projects.getStore(projectId),
  loadCampaign: (projectId) => projects.getStore(projectId).load(),
  onStageStream: (camp, ev) => realtime?.broadcastTextStream(camp, ev),
  acpHub,
  getMcpUrlBase,
});

const worldBox: WorldBoxService | undefined = isWorldBoxEnabled()
  ? new WorldBoxService({
      resolveProjectDir: (projectId) => {
        try {
          return projects.getStore(projectId).getProjectDir();
        } catch {
          return null;
        }
      },
      onWorldChanged: (projectId) => {
        try {
          projectWatcher?.suppressProject(projectId, 600);
          const store = projects.getStore(projectId);
          if (store.exists()) {
            realtime?.broadcastCampaign(store.load());
          }
        } catch {
          // ignore if store not ready
        }
      },
    })
  : undefined;

realtime = new RealtimeHub({ projects, piPuppetHub, worldBox });
const campaignDirector = new CampaignDirectorService({
  projects,
  realtime,
  onAbortChannel: async (projectId, channelId) => {
    await piHub.abortChannelRuns(projectId, channelId);
  },
});
const diceMaiden = new DiceMaidenService({
  projects,
  realtime,
  getPiHub: () => piHub,
  onPendingCheckCreated: (projectId, check) => {
    campaignDirector.pushPendingCheck(projectId, check);
  },
  onPendingCheckResolved: (projectId, pendingMessageId) => {
    campaignDirector.resolvePendingCheck(projectId, pendingMessageId);
  },
});
const stage = new StageOrchestrator({
  projects,
  realtime,
  piPuppetHub,
  injectStageEventToAll: (projectId, entry) => piHub.injectStageEventToAll(projectId, entry),
  campaignDirector,
});

piHub = new PiSessionHub({
  getStore: (projectId) => projects.getStore(projectId),
  loadCampaign: (projectId) => projects.getStore(projectId).load(),
  saveCampaign: (projectId, camp) => projects.getStore(projectId).save(camp),
  broadcastCampaign: (camp, notice) => realtime.broadcastCampaign(camp, notice),
  broadcastActivity: (camp, agentId, state, status, steps, chId) =>
    realtime.broadcastAgentActivity(camp, agentId, state, status, steps, chId),
  listStickers: (store) => stickers.listProjectStickers(store),
  resolveStickerImage: (store, sticker) => stickers.resolveStickerImage(store, sticker),
  createPendingCheckCards: (params) => diceMaiden.createPendingCheckCards(params),
  issueAuthoritativeRoll: (params) => diceMaiden.issueAuthoritativeRoll(params),
  triggerStageReactions: (params) => stage.triggerStagePuppetReactions(params),
  performPuppet: (params) => piPuppetHub.performPuppetTurn(params),
  onStageEntryPublished: (projectId, entry, excludePuppetId) =>
    piPuppetHub.injectStageBeat(projectId, entry, excludePuppetId),
  onBeforeCheckpointRestore: (projectId, preserveAgentId) => {
    piHub.disposeProject(projectId, preserveAgentId);
    piPuppetHub.disposeProject(projectId);
    try {
      void acpHub.resetProjectSessions(projectId, projects.getStore(projectId).getProjectDir());
    } catch {
      void acpHub.disposeProject(projectId);
    }
  },
  onAfterCheckpointRestore: (projectId, restored) => {
    campaignDirector.rehydrateProject(projectId, restored);
    worldBox?.onProjectCheckpointRestored(projectId);
  },
  onAgentTraceEvent: (projectId, agentId, event) =>
    realtime.broadcastAgentTrace(projectId, agentId, event),
  onAgentFileMutated: (projectId, agentId, relPosix) => {
    projectWatcher.handleFileChanges(projectId, [relPosix], {
      source: 'agent_tool',
      actorAgentId: agentId,
    });
  },
  onPendingCheckCreated: (projectId, check) => {
    campaignDirector.pushPendingCheck(projectId, check);
  },
  broadcastWidgetEvent: (event) => {
    realtime.broadcastWidgetEvent(event);
  },
  broadcastTextStream: (camp, event) => {
    realtime.broadcastTextStream(camp, event);
  },
  worldBox,
  acpHub,
  getMcpUrlBase,
});
realtime.setTelemetryOverrideProvider((projectId, agentId) =>
  piHub.getAgentLiveTelemetryOverride(projectId, agentId)
);

projectWatcher = new ProjectWatcherService({
  projects,
  realtime,
  piHub,
  piPuppetHub,
  acpHub,
  worldBox,
});
projectWatcher.watchProject(projects.getActiveProjectId());
campaignDirector.rehydrateProject(projects.getActiveProjectId());

const table = new TableOrchestrator({
  realtime,
  stickers,
  piPuppetHub,
  piHub,
  stage,
  campaignDirector,
});
const modelCatalog = new ModelCatalogService();
const piObservatory = new PiObservatoryService({ projects, piHub });

const turns = createTurnQueue((campaignId, label, error) => {
  console.error(`[turn-queue] ${label} failed for ${campaignId}:`, error);
  try {
    const store = projects.getStore();
    const camp = store.load();
    const channel = camp.channels.find((c) => c.kind === 'main') || camp.channels[0];
    if (!channel) return;
    for (const ag of camp.agents) {
      if (ag.activityState && ag.activityState !== 'idle') {
        ag.activityState = 'idle';
        ag.activityChannelId = undefined;
        ag.activitySteps = undefined;
      }
    }
    camp.tableMessages.push({
      id: `ooc-bg-err-${Date.now()}`,
      channel: channel.id,
      authorId: 'system',
      authorName: '系统',
      authorKind: 'system',
      timestamp: nowLabel(),
      isWhisper: false,
      body: `【后台回合异常】${label}没有完成：${String((error as Error)?.message || error).slice(0, 200)}`,
      failed: true,
    });
    store.save(camp);
    realtime.broadcastCampaign(camp);
  } catch (reportError) {
    console.error('[turn-queue] failed to report error:', reportError);
  }
});

const ctx: ServerContext = {
  projects,
  realtime,
  projectWatcher,
  campaignDirector,
  stickers,
  diceMaiden,
  piPuppetHub,
  piHub,
  stage,
  table,
  modelCatalog,
  piObservatory,
  turns,
  worldBox,
  acpHub,
  getMcpUrlBase,
  paths: {
    repoRoot: REPO_ROOT,
    builtinStickersDir: BUILTIN_STICKERS_DIR,
    webDistDir: WEB_DIST_DIR,
  },
};

const routeHandlers = [
  handleAcpRoutes,
  handleCampaignRoutes,
  handleStageRoutes,
  handleTableRoutes,
  handleEntityRoutes,
  handleWorldBoxRoutes,
];

const server = Bun.serve<{ role: UserRole }>({
  port: PORT,
  hostname: '127.0.0.1',
  // Multi-agent AI turns (System One + Pi reasoning + sequential stage cascade) routinely take > 10s;
  // Bun's default 10s idleTimeout would otherwise prematurely close long-running HTTP requests.
  idleTimeout: 255,
  websocket: {
    idleTimeout: 960,
    sendPings: true,
    open(ws) {
      const initialRole =
        ((ws.data as { role?: 'human_pl' | 'human_kp' | 'spectator' } | undefined)?.role) ||
        'human_pl';
      realtime.addClient(ws, initialRole);
      ws.send(JSON.stringify({ type: 'campaign_sync', ...realtime.buildPayload(initialRole) }));
    },
    close(ws) {
      realtime.removeClient(ws);
    },
    message(ws, raw) {
      if (typeof raw !== 'string') return;
      if (raw.includes('"ping"')) {
        try {
          ws.send('{"type":"pong"}');
        } catch {
          // ignore closed socket
        }
        return;
      }
      if (raw.includes('"set_role"')) {
        try {
          const parsed = JSON.parse(raw) as { type?: string; role?: string };
          if (parsed.type === 'set_role') {
            const role = realtime.setClientRole(ws, parsed.role);
            ws.send(JSON.stringify({ type: 'campaign_sync', ...realtime.buildPayload(role) }));
          }
        } catch {
          // ignore malformed client frames
        }
      }
    },
  },
  async fetch(req, srv) {
    const url = new URL(req.url);
    const { pathname } = url;

    if (pathname.startsWith('/api/mcp/acp/')) {
      return acpHub.getMcpRegistry().handleRequest(req);
    }
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (pathname === '/ws') {
      const roleParam = url.searchParams.get('role');
      const role: UserRole =
        roleParam === 'human_kp' || roleParam === 'spectator' || roleParam === 'human_pl'
          ? roleParam
          : 'human_pl';
      if (srv.upgrade(req, { data: { role } })) return undefined as unknown as Response;
      return new Response('WebSocket upgrade failed', { status: 400 });
    }
    if (pathname.startsWith('/assets/')) {
      return serveStaticFile(pathname, ctx);
    }

    for (const handler of routeHandlers) {
      const response = await handler(req, url, ctx);
      if (response) return response;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && !pathname.startsWith('/api/')) {
      const webRes = await serveWebApp(pathname, ctx);
      if (webRes) return webRes;
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  },
});

actualServerPort = server.port ?? PORT;

console.log(`TTTRPGE Engine Server running at http://127.0.0.1:${server.port}`);
console.log(`  Campaign Dir : ${projects.getStore().projectDir}`);
console.log(`  Campaign ID  : ${projects.getActiveProjectId()}`);
console.log(`  Web UI       : ${WEB_DIST_DIR ? `http://127.0.0.1:${server.port} (${WEB_DIST_DIR})` : 'disabled (run bun run build first)'}`);
