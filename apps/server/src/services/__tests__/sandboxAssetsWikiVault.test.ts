import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import {
  readAgentSessionHistory,
  searchAgentSessionHistory,
} from '../../engine/agentHistoryRecall';
import {
  attachCampaignAgentsTelemetry,
  clearAgentTelemetryCache,
  computeAgentUsageTelemetry,
} from '../../engine/agentTelemetry';
import {
  ensureCampaignContextFiles,
  loadAgentStablePrefixFiles,
  saveAgentEditableFile,
} from '../../engine/contextFiles';
import { evaluateBashCommand, evaluateFsAccess } from '../../engine/fsPolicy';
import { getAgentPrivateBankId } from '../../engine/hindsightRag';
import { isAgentBashEnabled, isAgentCodemodeEnabled } from '../../engine/piPluginsAndMcp';
import { PiPuppetHub } from '../../engine/piPuppetHub';
import { PiSessionHub } from '../../engine/piSessionHub';
import {
  findNewestPiSessionJsonl,
  getSharedAgentHindsightBankId,
  listSharedAgents,
  mountSharedAgentIntoCampaign,
  publishAgentToSharedVault,
  resolveAgentPiSessionDir,
} from '../../engine/sharedAgentVault';
import {
  clearUpstreamModelLimitsCache,
  extractPricingFromModelRecord,
  lookupModelPricing,
  recordUpstreamModelLimits,
} from '../../engine/upstreamModelLimits';
import { handleEntityRoutes } from '../../routes/entityRoutes';
import type { ServerContext } from '../context';
import { DiceMaidenService } from '../diceMaidenService';
import { PiObservatoryService } from '../piObservatoryService';
import { ProjectWatcherService } from '../projectWatcher';
import type { RealtimeHub } from '../realtimeHub';
import { StageOrchestrator } from '../stageOrchestrator';
import { StickerService } from '../stickerService';
import { serveStaticFile } from '../../http/responses';
import type { AgentExportBundle, SharedAgentSummary } from '../../types';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRouteContext(pm: ProjectManager): ServerContext {
  const mockRealtime = {
    broadcastCampaign: () => {},
    broadcastAgentActivity: () => {},
    broadcastWidgetEvent: () => {},
  } as unknown as RealtimeHub;
  const mockPiHub = {
    disposeAgent: () => {},
    disposeProject: () => {},
    injectTableMessageToPeers: async () => {},
    injectStageEventToAll: async () => {},
    injectStageRevisionToAll: async () => {},
    runAgentTurn: async () => ({ postedMessageIds: [], failed: false }),
    abortChannelRuns: async () => {},
  } as unknown as PiSessionHub;
  const realPuppetHub = new PiPuppetHub({
    getStore: () => pm.getStore(),
    loadCampaign: () => pm.getStore().load(),
  });
  const stageOrchestrator = new StageOrchestrator({
    projects: pm,
    realtime: mockRealtime,
    piPuppetHub: realPuppetHub,
    injectStageEventToAll: async () => {},
  });
  const diceMaiden = new DiceMaidenService({
    projects: pm,
    realtime: mockRealtime,
    getPiHub: () => mockPiHub,
  });
  return {
    projects: pm,
    realtime: mockRealtime,
    piHub: mockPiHub,
    piPuppetHub: realPuppetHub,
    diceMaiden,
    stage: stageOrchestrator,
    table: {
      runTableMessageReactions: async () => {},
      executeSingleAgentTurn: async () => ({ message: {} as never }),
      requestStopFreeChat: () => {},
      runFreeChatLoop: async () => 0,
    },
    stickers: {
      listProjectStickers: () => [],
      resolveStickerVision: () => undefined,
    },
  } as unknown as ServerContext;
}

describe('Dual Global/Per-Agent Bash & Sandbox Controls + Guardrails', () => {
  test('resolves dual global + per-agent overrides for Bash and CodeMode and persists via PATCH /api/agents/:id/config', async () => {
    const dir = makeTempDir('tttrpge-bash-dual-');
    initCampaignDirectory(dir, { title: 'Dual Sandbox Test', template: 'blank', campaignId: 'dual-01' });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const pl = camp.agents.find((a) => a.kind === 'ai_pl')!;

    // Safe defaults: CodeMode ON, Bash OFF
    expect(isAgentCodemodeEnabled(pl, camp)).toBe(true);
    expect(isAgentBashEnabled(pl, camp)).toBe(false);
    expect(isAgentBashEnabled(kp, camp)).toBe(false);

    // Enable Bash ONLY for a specific agent while global remains OFF
    const ctx = makeRouteContext(pm);
    const patchRes = await handleEntityRoutes(
      new Request(`http://127.0.0.1:3490/api/agents/${pl.id}/config?role=human_kp`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bashEnabled: true, codemodeEnabled: false }),
      }),
      new URL(`http://127.0.0.1:3490/api/agents/${pl.id}/config?role=human_kp`),
      ctx
    );
    expect(patchRes?.status).toBe(200);
    const reloaded = store.load();
    const reloadedPl = reloaded.agents.find((a) => a.id === pl.id)!;
    const reloadedKp = reloaded.agents.find((a) => a.id === kp.id)!;
    expect(isAgentBashEnabled(reloadedPl, reloaded)).toBe(true);
    expect(isAgentBashEnabled(reloadedKp, reloaded)).toBe(false);
    expect(isAgentCodemodeEnabled(reloadedPl, reloaded)).toBe(false);
    expect(isAgentCodemodeEnabled(reloadedKp, reloaded)).toBe(true);

    // Enable global Bash while disabling on one specific agent
    reloaded.modelConfig.bashEnabled = true;
    reloadedPl.bashEnabled = false;
    expect(isAgentBashEnabled(reloadedKp, reloaded)).toBe(true);
    expect(isAgentBashEnabled(reloadedPl, reloaded)).toBe(false);

    // Reset override to inherit via null
    const resetRes = await handleEntityRoutes(
      new Request(`http://127.0.0.1:3490/api/agents/${pl.id}/config?role=human_kp`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bashEnabled: null }),
      }),
      new URL(`http://127.0.0.1:3490/api/agents/${pl.id}/config?role=human_kp`),
      ctx
    );
    expect(resetRes?.status).toBe(200);
    expect(store.load().agents.find((a) => a.id === pl.id)?.bashEnabled).toBeUndefined();
  });

  test('evaluateBashCommand blocks credential, SQLite, and cross-role exfiltration while allowing safe workspace commands', () => {
    const dir = makeTempDir('tttrpge-bash-acl-');
    initCampaignDirectory(dir, { title: 'Bash ACL Test', template: 'blank', campaignId: 'bash-acl-01' });
    const pm = new ProjectManager({ projectDir: dir });
    const camp = pm.getStore().load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const pl = camp.agents.find((a) => a.kind === 'ai_pl')!;

    const plCtx = { projectDir: dir, cwd: dir, camp, agent: pl };
    const kpCtx = { projectDir: dir, cwd: dir, camp, agent: kp };

    expect(evaluateBashCommand(plCtx, 'ls -la assets/uploads').allowed).toBe(true);
    expect(evaluateBashCommand(plCtx, 'cat project.json').allowed).toBe(false);
    expect(evaluateBashCommand(plCtx, 'cat players/kp-core/profile.json').allowed).toBe(false);
    expect(evaluateBashCommand(plCtx, 'sqlite3 runtime.sqlite ".tables"').allowed).toBe(false);
    expect(evaluateBashCommand(plCtx, 'printenv').allowed).toBe(false);
    expect(evaluateBashCommand(plCtx, 'cat .context/KP_SYSTEM.md').allowed).toBe(false);
    expect(evaluateBashCommand(plCtx, 'cat puppets/puppet-1.json').allowed).toBe(false);
    expect(evaluateBashCommand(plCtx, 'ls players/kp-core/workspace').allowed).toBe(false);

    // KP can inspect puppets & KP_SYSTEM, but STILL cannot read credential/SQLite files
    expect(evaluateBashCommand(kpCtx, 'ls puppets/').allowed).toBe(true);
    expect(evaluateBashCommand(kpCtx, 'cat project.json').allowed).toBe(false);
    expect(evaluateBashCommand(kpCtx, 'cat runtime.sqlite').allowed).toBe(false);
  });
});

describe('Agent & MCP Auto-Save to Asset Library (assets/uploads/)', () => {
  test('AI PL & KP can write images to assets/uploads/, ProjectWatcher auto-registers them in assets.json, and system prompt exposes real path', () => {
    const dir = makeTempDir('tttrpge-assets-auto-');
    initCampaignDirectory(dir, { title: 'MCP Assets Test', template: 'blank', campaignId: 'mcp-assets-01' });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    const pl = camp.agents.find((a) => a.kind === 'ai_pl')!;

    // 1. Host ACL allows AI PL to write image files inside assets/uploads/, blocks non-images
    const plCtx = { projectDir: dir, cwd: dir, camp, agent: pl };
    expect(evaluateFsAccess(plCtx, 'write', 'assets/uploads/mcp-scene.png').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'write', 'assets/uploads/evil.sh').allowed).toBe(false);

    // 2. Drop a generated image file into assets/uploads/ (simulating an external MCP image server)
    const uploadsDir = store.getUploadsDir();
    fs.writeFileSync(
      path.join(uploadsDir, 'mcp-tavern-scene.png'),
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    );

    const broadcasted: number[] = [];
    const watcher = new ProjectWatcherService({
      projects: pm,
      realtime: {
        broadcastCampaign: (c) => broadcasted.push(c.assets.length),
      },
      piHub: { disposeProject: () => {}, disposeAgent: () => {} },
      piPuppetHub: {
        disposeProject: () => {},
        disposePuppet: () => {},
        syncPuppetStateHooks: async () => 0,
      },
    });

    const syncRes = watcher.handleFileChanges(camp.id, ['assets/uploads/mcp-tavern-scene.png'], {
      source: 'fs_watch',
      actorAgentId: pl.id,
    });
    expect(syncRes.handled).toBe(true);
    const updatedCamp = store.load();
    const registered = updatedCamp.assets.find((a) => a.url === '/assets/uploads/mcp-tavern-scene.png');
    expect(registered).toBeDefined();
    expect(registered?.tags).toContain('自动收录');
    expect(broadcasted.length).toBeGreaterThanOrEqual(1);

    // Re-running sync does NOT duplicate the asset
    const dupAdded = store.syncUploadedImagesToAssets(updatedCamp);
    expect(dupAdded).toHaveLength(0);

    // 3. PiSessionHub exposes exact relative + host absolute paths for assets/uploads and llmwiki
    const hub = new PiSessionHub({
      getStore: () => pm.getStore(),
      loadCampaign: () => pm.getStore().load(),
      saveCampaign: (_id, c) => pm.getStore().save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'demo', triggeredLoreIds: [] }),
    });
    const compiledPrompt = hub.buildAgentSystemPrompt(pl, updatedCamp, dir);
    expect(compiledPrompt).toContain('assets/uploads/');
    expect(compiledPrompt).toContain(uploadsDir);
    expect(compiledPrompt).toContain('llmwiki/INDEX.md');
  });
});

describe('Local LLMWiki Knowledge Base Entry', () => {
  test('auto-initializes llmwiki/INDEX.md, supports CRUD API, and allows external local LLMWiki mount in fsPolicy', async () => {
    const dir = makeTempDir('tttrpge-llmwiki-proj-');
    const externalWikiDir = makeTempDir('tttrpge-llmwiki-ext-');
    initCampaignDirectory(dir, { title: 'LLMWiki Test', template: 'blank', campaignId: 'wiki-01' });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    ensureCampaignContextFiles(dir, camp);

    expect(fs.existsSync(path.join(dir, 'llmwiki', 'INDEX.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'llmwiki', 'LOG.md'))).toBe(true);

    const ctx = makeRouteContext(pm);
    const getRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/llmwiki'),
      new URL('http://127.0.0.1:3490/api/llmwiki'),
      ctx
    );
    expect(getRes?.status).toBe(200);
    const overview = (await getRes!.json()) as { pageCount: number; pages: Array<{ path: string }> };
    expect(overview.pageCount).toBeGreaterThanOrEqual(2);
    expect(overview.pages.map((p) => p.path)).toContain('INDEX.md');

    const putRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/llmwiki/page?role=human_pl', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: 'entities/old-lighthouse.md',
          content: '# 旧灯塔\n\n地下室藏着青铜钟。',
        }),
      }),
      new URL('http://127.0.0.1:3490/api/llmwiki/page?role=human_pl'),
      ctx
    );
    expect(putRes?.status).toBe(200);

    const readRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/llmwiki/page?path=entities/old-lighthouse.md'),
      new URL('http://127.0.0.1:3490/api/llmwiki/page?path=entities/old-lighthouse.md'),
      ctx
    );
    expect(readRes?.status).toBe(200);
    const pageData = (await readRes!.json()) as { content: string };
    expect(pageData.content).toContain('青铜钟');

    // Configure external local LLMWiki mount and verify fsPolicy allows accessing it while denying unrelated external paths
    const pl = camp.agents.find((a) => a.kind === 'ai_pl')!;
    camp.modelConfig.llmwikiDir = externalWikiDir;
    store.save(camp);
    const extNote = path.join(externalWikiDir, 'lore-note.md');
    fs.writeFileSync(extNote, '# 外部知识库笔记\n', 'utf8');

    const plCtx = { projectDir: dir, cwd: dir, camp: store.load(), agent: pl };
    expect(evaluateFsAccess(plCtx, 'read', extNote).allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'write', path.join(externalWikiDir, 'new-page.md')).allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', '/etc/hosts').allowed).toBe(false);
  });
});

describe('Agent Card & Memory Export/Import + Device-Level Shared Vault Live Reference', () => {
  test('exports credential-free bundle, publishes to shared vault, and live-shares AGENTS.md, workspace, and Hindsight bank across campaigns', async () => {
    const sharedVaultDir = makeTempDir('tttrpge-shared-vault-');
    const campADir = makeTempDir('tttrpge-camp-a-');
    const campBDir = makeTempDir('tttrpge-camp-b-');

    initCampaignDirectory(campADir, { title: 'Campaign A', template: 'blank', campaignId: 'camp-a' });
    initCampaignDirectory(campBDir, { title: 'Campaign B', template: 'blank', campaignId: 'camp-b' });

    const pmA = new ProjectManager({ projectDir: campADir });
    const storeA = pmA.getStore();
    const campA = storeA.load();
    campA.modelConfig.sharedAgentsDir = sharedVaultDir;
    const plA = campA.agents.find((a) => a.kind === 'ai_pl')!;
    plA.llmConfig.apiKey = 'sk-top-secret-must-never-export';
    // Give plA a real local avatar under Campaign A's assets/uploads so we verify cross-campaign portability
    const avatarAbsA = path.join(campADir, 'assets', 'uploads', 'chen-avatar.png');
    fs.mkdirSync(path.dirname(avatarAbsA), { recursive: true });
    fs.writeFileSync(avatarAbsA, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    plA.avatarUrl = '/assets/uploads/chen-avatar.png';
    storeA.save(campA);

    saveAgentEditableFile({
      projectDir: campADir,
      camp: campA,
      agent: plA,
      relPath: `players/${plA.id}/AGENTS.md`,
      content: '# 共享桌友卡片 V1\n喜欢记详尽的时间线笔记。',
    });
    saveAgentEditableFile({
      projectDir: campADir,
      camp: campA,
      agent: plA,
      relPath: 'workspace/memories.md',
      content: '- 在战役 A 学会了先检查门锁。',
    });

    const ctxA = makeRouteContext(pmA);

    // 1. Portable Export strips API keys and captures AGENTS.md + workspace + puppet
    const exportRes = await handleEntityRoutes(
      new Request(`http://127.0.0.1:3490/api/agents/${plA.id}/export?role=human_pl`),
      new URL(`http://127.0.0.1:3490/api/agents/${plA.id}/export?role=human_pl`),
      ctxA
    );
    expect(exportRes?.status).toBe(200);
    const { bundle } = (await exportRes!.json()) as { bundle: AgentExportBundle };
    expect(bundle.schema).toBe('tttrpge-agent-bundle/v1');
    expect(bundle.agentsMd).toContain('共享桌友卡片 V1');
    expect(bundle.workspaceFiles.some((f) => f.content.includes('先检查门锁'))).toBe(true);
    expect(JSON.stringify(bundle)).not.toContain('sk-top-secret-must-never-export');

    // 2. Publish to Device Shared Vault & link Campaign A's agent as live shared reference
    const pubRes = await handleEntityRoutes(
      new Request(`http://127.0.0.1:3490/api/agents/${plA.id}/shared-vault/publish?role=human_pl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sharedId: 'veteran-chen', linkAsSharedRef: true }),
      }),
      new URL(`http://127.0.0.1:3490/api/agents/${plA.id}/shared-vault/publish?role=human_pl`),
      ctxA
    );
    expect(pubRes?.status).toBe(200);
    expect(fs.existsSync(path.join(sharedVaultDir, 'veteran-chen', 'agent-card.json'))).toBe(true);
    expect(fs.existsSync(path.join(sharedVaultDir, 'veteran-chen', 'AGENTS.md'))).toBe(true);
    expect(fs.existsSync(path.join(sharedVaultDir, 'veteran-chen', 'avatar.png'))).toBe(true);
    const updatedPlA = storeA.load().agents.find((a) => a.id === plA.id)!;
    expect(updatedPlA.sharedRef?.sharedId).toBe('veteran-chen');

    // 3. In Campaign B, point to the same device shared vault, list & mount as live shared reference!
    const pmB = new ProjectManager({ projectDir: campBDir });
    const storeB = pmB.getStore();
    const campB = storeB.load();
    campB.modelConfig.sharedAgentsDir = sharedVaultDir;
    campB.modelConfig.agentBaseUrl = 'http://127.0.0.1:19999/v1';
    campB.modelConfig.agentApiKey = 'test-key';
    campB.modelConfig.agentModel = 'mock-model';
    storeB.save(campB);
    const ctxB = makeRouteContext(pmB);

    const listRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/shared-agents'),
      new URL('http://127.0.0.1:3490/api/shared-agents'),
      ctxB
    );
    expect(listRes?.status).toBe(200);
    const listData = (await listRes!.json()) as { vaultDir: string; agents: SharedAgentSummary[] };
    expect(listData.agents.map((a) => a.sharedId)).toContain('veteran-chen');

    const mountRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/shared-agents/veteran-chen/mount?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'reference' }),
      }),
      new URL('http://127.0.0.1:3490/api/shared-agents/veteran-chen/mount?role=human_pl'),
      ctxB
    );
    expect(mountRes?.status).toBe(200);
    const campBAfterMount = storeB.load();
    const mountedB = campBAfterMount.agents.find((a) => a.sharedRef?.sharedId === 'veteran-chen')!;
    expect(mountedB).toBeDefined();
    // Avatar was copied into Campaign B's assets/uploads so it displays cleanly across campaigns
    expect(mountedB.avatarUrl.startsWith('/assets/uploads/shared-veteran-chen-avatar')).toBe(true);
    expect(fs.existsSync(path.join(campBDir, mountedB.avatarUrl.replace(/^\/+/, '')))).toBe(true);

    // 4. Both campaigns resolve the EXACT same cross-campaign Hindsight bank ID!
    const expectedSharedBank = getSharedAgentHindsightBankId('veteran-chen');
    expect(getAgentPrivateBankId('camp-a', updatedPlA.id, updatedPlA)).toBe(expectedSharedBank);
    expect(getAgentPrivateBankId('camp-b', mountedB.id, mountedB)).toBe(expectedSharedBank);

    // 5. Editing AGENTS.md in Campaign B writes through to Shared Vault, and Campaign A immediately reads V2!
    saveAgentEditableFile({
      projectDir: campBDir,
      camp: campBAfterMount,
      agent: mountedB,
      relPath: `players/${mountedB.id}/AGENTS.md`,
      content: '# 共享桌友卡片 V2\n在战役 B 中又总结了新经验！',
    });
    const prefixInA = loadAgentStablePrefixFiles(campADir, updatedPlA, storeA.load());
    const agentsMdInA = prefixInA.agentsFiles.find((f) => f.relPath === `players/${updatedPlA.id}/AGENTS.md`);
    expect(agentsMdInA?.content).toContain('共享桌友卡片 V2');

    // 6. Portable JSON import creates a detached copy cleanly
    const importRes = await handleEntityRoutes(
      new Request('http://127.0.0.1:3490/api/agents/import?role=human_pl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bundle }),
      }),
      new URL('http://127.0.0.1:3490/api/agents/import?role=human_pl'),
      ctxB
    );
    expect(importRes?.status).toBe(200);
    expect(storeB.load().agents.length).toBe(campBAfterMount.agents.length + 1);
  });

  test('persists and resumes the exact same Pi .pi-sessions JSONL across different campaigns without losing history or deleting shared sessions on rollback', async () => {
    const sharedVaultDir = makeTempDir('tttrpge-shared-sess-vault-');
    const campADir = makeTempDir('tttrpge-sess-camp-a-');
    const campBDir = makeTempDir('tttrpge-sess-camp-b-');

    initCampaignDirectory(campADir, { title: '沧溟界第四桌', template: 'blank', campaignId: 'camp-cangming' });
    initCampaignDirectory(campBDir, { title: '阿卡姆雨夜', template: 'blank', campaignId: 'camp-arkham' });

    const pmA = new ProjectManager({ projectDir: campADir });
    const storeA = pmA.getStore();
    const campA = storeA.load();
    campA.modelConfig.sharedAgentsDir = sharedVaultDir;
    const plA = campA.agents.find((a) => a.kind === 'ai_pl')!;
    storeA.save(campA);

    // 1. Seed a real Pi .jsonl session under Campaign A (must contain an assistant message so Pi flushes .jsonl to disk)
    const localSessDirA = path.join(campADir, 'players', plA.id, '.pi-sessions');
    fs.mkdirSync(localSessDirA, { recursive: true });
    const smA = SessionManager.create(campADir, localSessDirA);
    smA.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: '在沧溟界红崖取地火那晚真刺激！' }],
      timestamp: Date.now() - 2000,
    });
    smA.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: '对喵！本喵永远记得大魔王和白龙娘在红崖扔出极难成功的那一幕！' }],
      api: 'openai-completions',
      provider: 'mock',
      model: 'mock-model',
      usage: { input: 10, output: 12, cacheRead: 0, cacheWrite: 0, totalTokens: 22, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now() - 1000,
    });
    const originalFileA = smA.getSessionFile()!;
    expect(fs.existsSync(originalFileA)).toBe(true);

    // 2. Publish to shared vault -> copies .pi-sessions/*.jsonl into <vault>/<sharedId>/.pi-sessions/ and sets syncSession=true
    const pub = await publishAgentToSharedVault({
      projectDir: campADir,
      camp: campA,
      agent: plA,
      sharedId: 'shared-jimi',
      linkAsSharedRef: true,
    });
    storeA.save(campA);
    expect(pub.copiedSessionFiles).toBe(1);
    expect(pub.sharedRef?.syncSession).toBe(true);
    expect(pub.summary.hasPiSession).toBe(true);
    expect(pub.summary.sessionFileCount).toBe(1);

    const sharedSessDir = path.join(sharedVaultDir, 'shared-jimi', '.pi-sessions');
    const sharedJsonlPath = findNewestPiSessionJsonl(sharedSessDir)!;
    expect(sharedJsonlPath).toBeTruthy();
    expect(resolveAgentPiSessionDir(campADir, campA, plA)).toEqual({
      sessionDir: sharedSessDir,
      isShared: true,
      sharedId: 'shared-jimi',
    });

    // 3. Take a pre-mount checkpoint in Campaign B BEFORE mounting shared-jimi (to test rollback safety!)
    const pmB = new ProjectManager({ projectDir: campBDir });
    const storeB = pmB.getStore();
    const campB = storeB.load();
    campB.modelConfig.sharedAgentsDir = sharedVaultDir;
    campB.modelConfig.agentBaseUrl = 'http://127.0.0.1:19999/v1';
    campB.modelConfig.agentApiKey = 'test-key';
    campB.modelConfig.agentModel = 'mock-model';
    storeB.save(campB);
    const ckptBeforeMount = storeB.saveCheckpoint(storeB.load(), '挂载共享角色前');

    // 4. Mount shared-jimi in Campaign B as live reference
    const listed = listSharedAgents(campB, undefined, campBDir);
    expect(listed.agents.find((a) => a.sharedId === 'shared-jimi')?.hasPiSession).toBe(true);
    const mounted = await mountSharedAgentIntoCampaign({
      projectDir: campBDir,
      camp: campB,
      sharedId: 'shared-jimi',
      mode: 'reference',
    });
    storeB.save(campB);
    expect(mounted.agent.sharedRef?.syncSession).toBe(true);

    // 5. Open a real PiSessionHub session in Campaign B -> must resume the EXACT SAME shared .jsonl file across different cwd!
    const hubB = new PiSessionHub({
      getStore: () => pmB.getStore(),
      loadCampaign: () => pmB.getStore().load(),
      saveCampaign: (_id, c) => pmB.getStore().save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'demo', triggeredLoreIds: [] }),
    });
    const managedB = await hubB.getOrCreateSession(campB.id, mounted.agent.id);

    expect(path.resolve(managedB.session.sessionFile || '')).toBe(path.resolve(sharedJsonlPath));
    // Prior Campaign A assistant memory is right there in the live Pi session!
    const flatText = JSON.stringify(managedB.session.messages);
    expect(flatText).toContain('红崖扔出极难成功');
    // And ONE cross-campaign switch notice was appended for Campaign B
    const switchMsgs = managedB.session.messages.filter(
      (m) => (m as { customType?: string }).customType === 'trpg_campaign_switch'
    );
    expect(switchMsgs).toHaveLength(1);
    expect(JSON.stringify(switchMsgs[0])).toContain('阿卡姆雨夜');

    // Reopening in Campaign B again must NOT duplicate trpg_campaign_switch
    hubB.disposeAgent(campB.id, mounted.agent.id);
    const managedB2 = await hubB.getOrCreateSession(campB.id, mounted.agent.id);
    expect(
      managedB2.session.messages.filter(
        (m) => (m as { customType?: string }).customType === 'trpg_campaign_switch'
      )
    ).toHaveLength(1);

    // 6. Observatory inspects the live shared session cleanly even when cold
    hubB.disposeAgent(campB.id, mounted.agent.id);
    const obsB = new PiObservatoryService({ projects: pmB, piHub: hubB });
    const inspB = obsB.inspectAgent(campB.id, mounted.agent.id, 'human_pl', 50);
    expect(inspB?.process.sessionFile).toBe(sharedJsonlPath);
    expect(inspB?.process.totalEntries).toBeGreaterThanOrEqual(3);

    // 7. Rolling back Campaign B to pre-mount checkpoint MUST NOT delete the shared vault's .pi-sessions!
    storeB.restoreCheckpoint(ckptBeforeMount.id);
    expect(fs.existsSync(sharedJsonlPath)).toBe(true);
  });
});

describe('Per-Agent Usage, Cache Hit, Cost Pricing & Compaction System Notices', () => {
  test('computes real-time context bar, cache hit rate, cache savings, and USD cost via upstream pricing and Pi built-in catalog, without persisting transient telemetry', () => {
    clearUpstreamModelLimitsCache();
    clearAgentTelemetryCache();
    const dir = makeTempDir('tttrpge-telemetry-');
    initCampaignDirectory(dir, { title: 'Telemetry Test', template: 'blank', campaignId: 'tel-01' });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const pl = camp.agents.find((a) => a.kind === 'ai_pl')!;

    // 1. Upstream OpenRouter/Magpie-style per-token pricing converts cleanly to USD / 1M
    const upstreamBase = 'https://magpie-mock.example.test/v1';
    const parsedPrice = extractPricingFromModelRecord({
      id: 'codex/gpt-6.2-sol',
      pricing: {
        prompt: '0.000002',
        completion: '0.00001',
        input_cache_read: '0.0000001',
        input_cache_write: '0.0000025',
      },
    });
    expect(parsedPrice).toBeDefined();
    expect(parsedPrice?.input).toBeCloseTo(2, 5);
    expect(parsedPrice?.output).toBeCloseTo(10, 5);
    expect(parsedPrice?.cacheRead).toBeCloseTo(0.1, 5);
    expect(parsedPrice?.cacheWrite).toBeCloseTo(2.5, 5);
    recordUpstreamModelLimits(upstreamBase, 'codex/gpt-6.2-sol', {
      contextWindow: 500_000,
      pricing: parsedPrice,
    });

    kp.llmConfig.baseUrl = upstreamBase;
    kp.llmConfig.model = 'codex/gpt-6.2-sol';
    // AI PL uses a standard model covered by Pi AI's built-in 1,500+ model pricing table
    pl.llmConfig.baseUrl = 'https://custom-no-catalog.example.test/v1';
    pl.llmConfig.model = 'claude-sonnet-4-5-20250929';
    store.save(camp);

    const builtinPricing = lookupModelPricing(pl.llmConfig.baseUrl, pl.llmConfig.model);
    expect(builtinPricing?.source).toBe('pi_builtin');
    expect((builtinPricing?.input ?? 0) > 0).toBe(true);

    // 2. Write realistic assistant turns with prompt caching into KP's .pi-sessions/*.jsonl
    const kpSessDir = path.join(dir, 'players', kp.id, '.pi-sessions');
    fs.mkdirSync(kpSessDir, { recursive: true });
    const smKp = SessionManager.create(dir, kpSessDir);
    smKp.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: '过个侦查' }],
      timestamp: Date.now() - 3000,
    });
    smKp.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: '好，困难侦查！' }],
      api: 'openai-completions',
      provider: 'mock',
      model: 'codex/gpt-6.2-sol',
      usage: {
        input: 1000,
        output: 500,
        cacheRead: 199_000,
        cacheWrite: 0,
        totalTokens: 200_500,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now() - 2000,
    });

    const kpTel = computeAgentUsageTelemetry({ projectDir: dir, camp: store.load(), agent: kp })!;
    expect(kpTel).toBeDefined();
    expect(kpTel.contextTokens).toBe(200_000);
    expect(kpTel.contextWindow).toBe(500_000);
    expect(kpTel.contextPercent).toBeCloseTo(40.0, 1);
    expect(kpTel.lastTurn?.cacheHitRate).toBeCloseTo(99.5, 1);
    expect(kpTel.totals.cacheHitRate).toBeCloseTo(99.5, 1);
    expect(kpTel.pricingSource).toBe('live_catalog');
    // Expected USD cost: 1000*2/1e6 (0.002) + 500*10/1e6 (0.005) + 199000*0.1/1e6 (0.0199) = $0.0269
    expect(kpTel.totals.costUsd).toBeCloseTo(0.0269, 4);
    // Expected cache savings: 199000*(2 - 0.1)/1e6 = $0.3781
    expect(kpTel.totals.cacheSavingsUsd).toBeCloseTo(0.3781, 4);

    // 3. attachCampaignAgentsTelemetry enriches AI agents only and ProjectStore.save strips telemetry from profile.json
    const enriched = attachCampaignAgentsTelemetry(dir, store.load());
    expect(enriched.agents.find((a) => a.id === kp.id)?.telemetry?.totals.turns).toBe(1);
    expect(enriched.agents.find((a) => a.kind === 'human_pl')?.telemetry).toBeUndefined();
    store.save(enriched);
    const savedProfile = JSON.parse(
      fs.readFileSync(path.join(dir, 'players', kp.id, 'profile.json'), 'utf8')
    ) as Record<string, unknown>;
    expect(savedProfile.telemetry).toBeUndefined();
  });

  test('emits a clean in-game system message on Pi context compaction without leaking private summary text', async () => {
    const dir = makeTempDir('tttrpge-compact-sysmsg-');
    initCampaignDirectory(dir, { title: 'Compaction Notice Test', template: 'blank', campaignId: 'cmp-01' });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    camp.modelConfig.agentBaseUrl = 'http://127.0.0.1:19999/v1';
    camp.modelConfig.agentApiKey = 'test-key';
    camp.modelConfig.agentModel = 'mock-model';
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    store.save(camp);

    const notices: Array<{ text: string; targetTab: string }> = [];
    const hub = new PiSessionHub({
      getStore: () => pm.getStore(),
      loadCampaign: () => pm.getStore().load(),
      saveCampaign: (_id, c) => pm.getStore().save(c),
      broadcastCampaign: (_c, n) => {
        if (n) notices.push(n);
      },
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'demo', triggeredLoreIds: [] }),
    });

    const managed = await hub.getOrCreateSession(camp.id, kp.id);
    const dispatchEvent = (ev: Record<string, unknown>) =>
      (
        hub as unknown as {
          handleSessionEvent: (m: typeof managed, e: Record<string, unknown>) => void;
        }
      ).handleSessionEvent(managed, ev);

    // 1. compaction_start sets live isCompacting=true and emits a toast notice
    dispatchEvent({ type: 'compaction_start', reason: 'threshold' });
    expect(hub.getAgentLiveTelemetryOverride(camp.id, kp.id)?.isCompacting).toBe(true);
    expect(notices.some((n) => n.text.includes('正在执行自动压缩'))).toBe(true);

    // 2. compaction_end clears isCompacting and appends a clean system message into tableMessages without leaking KP summary
    dispatchEvent({
      type: 'compaction_end',
      reason: 'threshold',
      aborted: false,
      willRetry: false,
      result: {
        summary: 'KP_TOP_SECRET_PLOT_TWIST_NEVER_LEAK_THIS',
        firstKeptEntryId: 'abc',
        tokensBefore: 186_400,
      },
    });
    expect(hub.getAgentLiveTelemetryOverride(camp.id, kp.id)?.isCompacting).toBe(false);

    const updated = store.load();
    const sysMsg = updated.tableMessages.find((m) => m.authorId === 'system-context-compaction');
    expect(sysMsg).toBeDefined();
    expect(sysMsg?.authorKind).toBe('system');
    expect(sysMsg?.roleHint).toBe('上下文压缩');
    expect(sysMsg?.body).toContain(kp.name);
    expect(sysMsg?.body).toContain('186.4K');
    expect(sysMsg?.body).toContain('永久保留');
    expect(sysMsg?.body).not.toContain('KP_TOP_SECRET_PLOT_TWIST_NEVER_LEAK_THIS');

    // 3. Verify post-compaction history hint was injected into the agent's own session
    await new Promise((r) => setTimeout(r, 20));
    const hintMsg = managed.session.messages.find(
      (m) => (m as { customType?: string }).customType === 'trpg_compaction_history_hint'
    );
    expect(hintMsg).toBeDefined();
    expect(JSON.stringify(hintMsg)).toContain('search_my_history');
    expect(JSON.stringify(hintMsg)).toContain('read_my_history');
  });

  test('preserves and recalls pre-compaction history via search_my_history and read_my_history with strict per-agent isolation', async () => {
    const dir = makeTempDir('tttrpge-self-hist-');
    initCampaignDirectory(dir, { title: 'History Recall Test', template: 'blank', campaignId: 'hist-01' });
    const pm = new ProjectManager({ projectDir: dir });
    const store = pm.getStore();
    const camp = store.load();
    camp.modelConfig.agentBaseUrl = 'http://127.0.0.1:19999/v1';
    camp.modelConfig.agentApiKey = 'test-key';
    camp.modelConfig.agentModel = 'mock-model';
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const pl = camp.agents.find((a) => a.kind === 'ai_pl')!;
    store.save(camp);

    // Seed KP session with a secret keyword that AI PL must NEVER see
    const kpSessDir = path.join(dir, 'players', kp.id, '.pi-sessions');
    fs.mkdirSync(kpSessDir, { recursive: true });
    const smKp = SessionManager.create(dir, kpSessDir);
    smKp.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'KP_ONLY_SECRET_VAULT_PASSWORD_999' }],
      timestamp: Date.now() - 5000,
    });
    smKp.appendMessage({
      role: 'assistant',
      content: [{ type: 'text', text: '记下了 KP_ONLY_SECRET_VAULT_PASSWORD_999。' }],
      api: 'openai-completions',
      provider: 'mock',
      model: 'mock-model',
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
      timestamp: Date.now() - 4500,
    });

    // Seed AI PL session with pre-compaction messages + post_table_message tool call + compaction boundary + post-compaction turn
    const plSessDir = path.join(dir, 'players', pl.id, '.pi-sessions');
    fs.mkdirSync(plSessDir, { recursive: true });
    const smPl = SessionManager.create(dir, plSessDir);
    const e1 = smPl.appendCustomMessageEntry(
      'trpg_table_message',
      '[桌边玩家群] 阿雨：别忘了我们在赤岩矿岭找到的青铜钥匙密码是 7349！',
      true,
      { channelName: '主桌' }
    );
    smPl.appendMessage({
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'tc-1',
          name: 'post_table_message',
          arguments: { channelId: 'main', body: '记死啦喵！青铜钥匙密码 7349，绝对忘不了！' },
        },
      ],
      api: 'openai-completions',
      provider: 'mock',
      model: 'mock-model',
      usage: { input: 20, output: 15, cacheRead: 0, cacheWrite: 0, totalTokens: 35, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'toolUse',
      timestamp: Date.now() - 3500,
    });
    // Append a real Pi compaction entry summarizing old turns
    smPl.appendCompaction('前期探索赤岩矿岭概要（省略具体数字）', e1, 120_000);
    smPl.appendCustomMessageEntry(
      'trpg_table_message',
      '[桌边玩家群] 阿雨：刚才压缩后你还记得青铜钥匙密码是多少吗？',
      true,
      { channelName: '主桌' }
    );

    // 1. Direct unit check on branch entries: finds pre-compaction turns even after compaction!
    const branch = smPl.getBranch();
    const searchRes = searchAgentSessionHistory(branch, {
      query: '青铜钥匙 7349',
      scope: 'before_compaction',
    });
    expect(searchRes.latestCompactionIndex).not.toBeNull();
    expect(searchRes.preCompactionTurns).toBe(2);
    expect(searchRes.matches.length).toBe(2);
    expect(searchRes.matches.every((m) => m.isBeforeLatestCompaction)).toBe(true);
    expect(searchRes.formatted).toContain('7349');

    const readRes = readAgentSessionHistory(branch, {
      aroundIndex: searchRes.matches[0].index,
      limit: 6,
    });
    expect(readRes.formatted).toContain('青铜钥匙密码是 7349');
    expect(readRes.formatted).toContain('记死啦喵');
    expect(readRes.formatted).toContain('上下文压缩边界');

    // 2. Live PiSessionHub exposes search_my_history & read_my_history tools on AI PL and enforces strict self-isolation
    const hub = new PiSessionHub({
      getStore: () => pm.getStore(),
      loadCampaign: () => pm.getStore().load(),
      saveCampaign: (_id, c) => pm.getStore().save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'demo', triggeredLoreIds: [] }),
    });
    const managedPl = await hub.getOrCreateSession(camp.id, pl.id);
    const activeToolNames = managedPl.session.getActiveToolNames();
    expect(activeToolNames).toContain('search_my_history');
    expect(activeToolNames).toContain('read_my_history');

    // Searching KP's secret inside AI PL's branch yields ZERO hits (strict self-only isolation!)
    const leakCheck = searchAgentSessionHistory(managedPl.session.sessionManager.getBranch(), {
      query: 'KP_ONLY_SECRET_VAULT_PASSWORD_999',
    });
    expect(leakCheck.matches).toHaveLength(0);
  });

  test('publishes per-agent & vault-wide stickers into shared vault and resolves/serves them live across campaigns', async () => {
    const sharedVaultDir = makeTempDir('tttrpge-shared-stk-vault-');
    const campADir = makeTempDir('tttrpge-stk-camp-a-');
    const campBDir = makeTempDir('tttrpge-stk-camp-b-');
    const builtinDir = makeTempDir('tttrpge-stk-builtin-');

    initCampaignDirectory(campADir, { title: 'Sticker A', template: 'blank', campaignId: 'stk-a' });
    initCampaignDirectory(campBDir, { title: 'Sticker B', template: 'blank', campaignId: 'stk-b' });

    const pmA = new ProjectManager({ projectDir: campADir });
    const storeA = pmA.getStore();
    const campA = storeA.load();
    campA.modelConfig.sharedAgentsDir = sharedVaultDir;
    const plA = campA.agents.find((a) => a.kind === 'ai_pl')!;
    const kpA = campA.agents.find((a) => a.kind === 'kp')!;
    storeA.save(campA);

    // Seed Campaign A stickers (one matching plA, one matching kpA) + captions.json
    const stickersDirA = storeA.getStickersDir();
    fs.mkdirSync(stickersDirA, { recursive: true });
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    fs.writeFileSync(path.join(stickersDirA, `${plA.name}-开心比耶.png`), pngBytes);
    fs.writeFileSync(path.join(stickersDirA, `${kpA.name}-暗骰警告.png`), pngBytes);
    fs.writeFileSync(
      path.join(stickersDirA, 'captions.json'),
      JSON.stringify({
        [`${plA.name}-开心比耶.png`]: `${plA.name}专属：开心比耶`,
        [`${kpA.name}-暗骰警告.png`]: `${kpA.name}专属：暗骰警告`,
      }),
      'utf8'
    );

    // Also add one vault-wide shared sticker in <sharedVaultDir>/stickers/
    const vaultStickersDir = path.join(sharedVaultDir, 'stickers');
    fs.mkdirSync(vaultStickersDir, { recursive: true });
    fs.writeFileSync(path.join(vaultStickersDir, '全桌通用-干杯.png'), pngBytes);

    // Publish plA -> ONLY plA's sticker + caption copies into <sharedVaultDir>/shared-pl/stickers/
    const pub = await publishAgentToSharedVault({
      projectDir: campADir,
      camp: campA,
      agent: plA,
      sharedId: 'shared-pl',
      linkAsSharedRef: true,
    });
    storeA.save(campA);
    expect(pub.copiedStickerFiles).toBe(1);
    expect(pub.summary.hasStickers).toBe(true);
    expect(pub.summary.stickerCount).toBe(1);
    expect(fs.existsSync(path.join(sharedVaultDir, 'shared-pl', 'stickers', `${plA.name}-开心比耶.png`))).toBe(true);
    expect(fs.existsSync(path.join(sharedVaultDir, 'shared-pl', 'stickers', `${kpA.name}-暗骰警告.png`))).toBe(false);

    // Mount into empty Campaign B as reference -> StickerService lists shared-agent & vault-wide stickers
    const pmB = new ProjectManager({ projectDir: campBDir });
    const storeB = pmB.getStore();
    const campB = storeB.load();
    campB.modelConfig.sharedAgentsDir = sharedVaultDir;
    const mounted = await mountSharedAgentIntoCampaign({
      projectDir: campBDir,
      camp: campB,
      sharedId: 'shared-pl',
      mode: 'reference',
    });
    storeB.save(campB);
    expect(mounted.agent.sharedRef?.syncStickers).toBe(true);

    const stickerSvc = new StickerService(builtinDir);
    const catalogB = stickerSvc.listProjectStickers(storeB);
    const agentStk = catalogB.find((s) => s.name === `${plA.name}-开心比耶`);
    const vaultStk = catalogB.find((s) => s.name === '全桌通用-干杯');
    expect(agentStk?.source).toBe('shared');
    expect(agentStk?.caption).toBe(`${plA.name}专属：开心比耶`);
    expect(vaultStk?.source).toBe('shared');

    // Vision resolution + HTTP static serving both work across campaigns
    const vision = stickerSvc.resolveStickerVision(storeB, {
      name: agentStk!.name,
      url: agentStk!.url,
    });
    expect(vision?.dataUrl).toBeTruthy();

    const ctxB = makeRouteContext(pmB);
    ctxB.stickers = stickerSvc;
    ctxB.paths = { repoRoot: campBDir, builtinStickersDir: builtinDir, webDistDir: '' };
    const httpRes = await serveStaticFile(agentStk!.url, ctxB);
    expect(httpRes.status).toBe(200);
    const vaultHttpRes = await serveStaticFile(vaultStk!.url, ctxB);
    expect(vaultHttpRes.status).toBe(200);

    // System prompt addendum exposes shared stickers to AI sessions in Campaign B
    const hubB = new PiSessionHub({
      getStore: () => pmB.getStore(),
      loadCampaign: () => pmB.getStore().load(),
      saveCampaign: (_id, c) => pmB.getStore().save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: (s) => stickerSvc.listProjectStickers(s),
      resolveStickerImage: (s, stk) => stickerSvc.resolveStickerImage(s, stk),
      issueAuthoritativeRoll: async () => ({} as never),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'demo', triggeredLoreIds: [] }),
    });
    const promptB = hubB.buildAgentSystemPrompt(mounted.agent, storeB.load(), campBDir);
    expect(promptB).toContain(`${plA.name}-开心比耶`);
    expect(promptB).toContain('全桌通用-干杯');
  });
});
