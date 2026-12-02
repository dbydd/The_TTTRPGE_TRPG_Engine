import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import {
  evaluateFsAccess,
  filterFsToolResultText,
  type FsAccessContext,
} from '../../engine/fsPolicy';
import { ProjectWatcherService } from '../projectWatcher';
import type { CampaignSnapshot } from '../../types';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempTestProject() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-fspolicy-'));
  tempDirs.push(tmpRoot);
  const created = initCampaignDirectory(tmpRoot, {
    title: 'FS Policy & Watcher Test',
    template: 'blank',
    campaignId: 'fs-test-01',
  });
  const pm = new ProjectManager({ projectDir: tmpRoot });
  const store = pm.getStore();
  const camp = store.load();
  // Enrich with multi-layer lore, secret quest, second AI player, and second map zone for ACL/watcher tests
  camp.agents.push({
    ...camp.agents.find((a) => a.id === 'pl-ai-1')!,
    id: 'pl-ai-2',
    name: 'AI 队友二号',
    boundPuppetId: '',
    boundPuppetName: '',
    workspaceFiles: [{ path: 'workspace/notes.md', content: '# 队友二号私密笔记\n' }],
  });
  camp.lore.push(
    {
      id: 'lore-kp-truth',
      title: 'KP 绝密真相',
      layer: 'L4_kp_secret',
      keys: ['真相'],
      enabled: true,
      unlocked: true,
      insertionDepth: 4,
      content: '仅 KP 可见的模组底层真相。',
    },
    {
      id: 'lore-pc1-secret',
      title: '主角私密背景',
      layer: 'L3_puppet',
      ownerPuppetId: 'puppet-pc-1',
      keys: ['秘密'],
      enabled: true,
      unlocked: true,
      insertionDepth: 4,
      content: '仅主角人偶可见的背景秘密。',
    },
    {
      id: 'lore-l2-locked',
      title: '未解锁档案',
      layer: 'L2_discovered',
      keys: ['档案'],
      enabled: true,
      unlocked: false,
      insertionDepth: 4,
      content: '需 KP 解锁后才可查阅的档案线索。',
    }
  );
  camp.quests.push({
    id: 'quest-secret-1',
    title: 'KP 暗线任务',
    kind: 'secret',
    status: 'active',
    summary: '仅 KP 可见的隐藏支线。',
    visibleTo: 'kp_only',
    objectives: [{ id: 'obj-s1', text: '隐藏目标', done: false }],
  });
  camp.zones.push({
    id: 'zone-archive',
    name: '旧档案室',
    x: 320,
    y: 120,
    w: 120,
    h: 72,
    status: 'fog',
    summary: '积满灰尘的档案房间。',
    rulesHint: '待探索。',
  });
  store.save(camp);
  return { pm, store, projectId: created.campaign.id, projectDir: store.projectDir };
}

describe('Host Filesystem ACL Projection (fsPolicy)', () => {
  test('enforces strict role-based read/write boundaries & credential firewall for AI PL vs KP', () => {
    const { store, projectDir } = createTempTestProject();
    const camp = store.load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    const aiPl = camp.agents.find((a) => a.id === 'pl-ai-1')!;

    const kpCtx: FsAccessContext = { projectDir, cwd: projectDir, camp, agent: kp };
    const plCtx: FsAccessContext = { projectDir, cwd: projectDir, camp, agent: aiPl };

    // 1. Universal denies for BOTH KP and AI PL (secrets, sqlite, checkpoints, pi internals, traversal)
    for (const ctx of [kpCtx, plCtx]) {
      for (const forbidden of [
        'project.json',
        'players/kp-core/profile.json',
        'players/pl-ai-1/profile.json',
        'runtime.sqlite',
        'runtime.sqlite-wal',
        '.checkpoints/ckpt-1',
        '.pi/hindsight/retain-cursors.json',
        'players/pl-ai-1/.pi-sessions/sess.jsonl',
        'players/pl-ai-1/.pi-agent/mcp.json',
        '../outside.txt',
      ]) {
        expect(evaluateFsAccess(ctx, 'read', forbidden).allowed).toBe(false);
        expect(evaluateFsAccess(ctx, 'write', forbidden).allowed).toBe(false);
      }
    }

    // 2. KP read/write permissions
    expect(evaluateFsAccess(kpCtx, 'read', '.context/KP_SYSTEM.md').allowed).toBe(true);
    expect(evaluateFsAccess(kpCtx, 'write', 'widgets/new-radar.html').allowed).toBe(true);
    expect(evaluateFsAccess(kpCtx, 'edit', 'puppets/puppet-pc-1.json').allowed).toBe(true);
    expect(evaluateFsAccess(kpCtx, 'edit', 'lore/lore-kp-truth.json').allowed).toBe(true);
    expect(evaluateFsAccess(kpCtx, 'write', 'players/kp-core/workspace/plan.md').allowed).toBe(true);
    // KP cannot overwrite another player's workspace
    expect(evaluateFsAccess(kpCtx, 'write', 'players/pl-ai-1/workspace/hijack.md').allowed).toBe(false);

    // 3. AI PL (`pl-ai-1`, bound to `puppet-pc-2`) readable surface
    expect(evaluateFsAccess(plCtx, 'read', '.context/SYSTEM.md').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', '.context/RULES.md').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', 'players/pl-ai-1/AGENTS.md').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', 'players/pl-ai-1/workspace/notes.md').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', 'handouts/rules.json').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', 'map/zones.json').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', 'puppets/puppet-pc-2/PUPPET.md').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', 'lore/lore-world-1.json').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'read', 'quests/quest-init-1.json').allowed).toBe(true);

    // 4. AI PL denied reads (KP/stage context, other players, raw puppet json, other puppets, locked/secret lore & quests)
    for (const secretPath of [
      '.context/KP_SYSTEM.md',
      '.context/STAGE_SYSTEM.md',
      'players/pl-ai-2/AGENTS.md',
      'players/kp-core/workspace/notes.md',
      'puppets/puppet-pc-2.json',
      'puppets/puppet-pc-1.json',
      'puppets/puppet-pc-1/PUPPET.md',
      'lore/lore-kp-truth.json',
      'lore/lore-pc1-secret.json',
      'quests/quest-secret-1.json',
    ]) {
      expect(evaluateFsAccess(plCtx, 'read', secretPath).allowed).toBe(false);
    }

    // Locked L2 lore is denied until KP unlocks it dynamically!
    const lockedL2 = camp.lore.find((l) => l.layer === 'L2_discovered' && !l.unlocked);
    expect(lockedL2).toBeDefined();
    expect(evaluateFsAccess(plCtx, 'read', `lore/${lockedL2!.id}.json`).allowed).toBe(false);
    lockedL2!.unlocked = true;
    expect(evaluateFsAccess(plCtx, 'read', `lore/${lockedL2!.id}.json`).allowed).toBe(true);

    // 5. AI PL write surface
    expect(evaluateFsAccess(plCtx, 'write', 'players/pl-ai-1/workspace/clue-board.md').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'edit', 'handouts/rules.json').allowed).toBe(true);
    expect(evaluateFsAccess(plCtx, 'edit', 'map/board.json').allowed).toBe(true);
    aiPl.allowSelfEdit = true;
    expect(evaluateFsAccess(plCtx, 'edit', 'players/pl-ai-1/AGENTS.md').allowed).toBe(true);
    aiPl.allowSelfEdit = false;
    expect(evaluateFsAccess(plCtx, 'edit', 'players/pl-ai-1/AGENTS.md').allowed).toBe(false);

    for (const deniedWrite of [
      'lore/lore-world-1.json',
      'quests/quest-init-1.json',
      'map/zones.json',
      'widgets/evil.html',
      'puppets/puppet-pc-2/PUPPET.md',
      '.context/RULES.md',
      'players/pl-ai-2/workspace/tamper.md',
    ]) {
      expect(evaluateFsAccess(plCtx, 'write', deniedWrite).allowed).toBe(false);
    }
  });

  test('filters ls, find, and grep tool outputs to hide secrets & unauthorized entries from AI PL', () => {
    const { store, projectDir } = createTempTestProject();
    const camp = store.load();
    const aiPl = camp.agents.find((a) => a.id === 'pl-ai-1')!;
    const plCtx: FsAccessContext = { projectDir, cwd: projectDir, camp, agent: aiPl };

    // ls .
    const lsRoot = filterFsToolResultText(
      plCtx,
      'ls',
      '.',
      [
        '.checkpoints/',
        '.context/',
        '.pi/',
        'assets.json',
        'handouts/',
        'lore/',
        'map/',
        'players/',
        'project.json',
        'puppets/',
        'quests/',
        'runtime.sqlite',
        'widgets/',
      ].join('\n')
    );
    expect(lsRoot).toContain('.context/');
    expect(lsRoot).toContain('handouts/');
    expect(lsRoot).not.toContain('project.json');
    expect(lsRoot).not.toContain('runtime.sqlite');
    expect(lsRoot).not.toContain('.checkpoints/');
    expect(lsRoot).not.toContain('.pi/');

    // ls players
    const lsPlayers = filterFsToolResultText(
      plCtx,
      'ls',
      'players',
      ['kp-core/', 'pl-ai-1/', 'pl-human/', 'pl-ai-2/'].join('\n')
    );
    expect(lsPlayers).toBe('pl-ai-1/');

    // ls .context
    const lsContext = filterFsToolResultText(
      plCtx,
      'ls',
      '.context',
      ['KP_SYSTEM.md', 'RULES.md', 'STAGE_SYSTEM.md', 'SYSTEM.md'].join('\n')
    );
    expect(lsContext).toBe(['RULES.md', 'SYSTEM.md'].join('\n'));

    // grep across project root
    const grepFiltered = filterFsToolResultText(
      plCtx,
      'grep',
      '.',
      [
        'project.json:12: "apiKey": "sk-secret-123"',
        'lore/lore-kp-truth.json:8: "content": "绝密真相"',
        'quests/quest-secret-1.json:4: "title": "暗线任务"',
        'handouts/rules.json:5: "text": "公开手账线索"',
        'players/pl-ai-1/workspace/notes.md:2: 记下线索矛盾点',
      ].join('\n')
    );
    expect(grepFiltered).toContain('handouts/rules.json:5:');
    expect(grepFiltered).toContain('players/pl-ai-1/workspace/notes.md:2:');
    expect(grepFiltered).not.toContain('sk-secret-123');
    expect(grepFiltered).not.toContain('lore-kp-truth.json');
    expect(grepFiltered).not.toContain('quest-secret-1.json');
  });
});

describe('ProjectWatcherService Reactive Hot-Mount & Session Reload', () => {
  test('auto-synthesizes .meta.json, activates activeWidgetId, syncs map location & selectively disposes sessions', () => {
    const { pm, store, projectId, projectDir } = createTempTestProject();
    const broadcasts: Array<{ camp: CampaignSnapshot; notice?: { text: string; targetTab: string } }> = [];
    const disposedProjects: Array<{ pid: string; except?: string }> = [];
    const disposedAgents: Array<{ pid: string; aid: string }> = [];
    const disposedPuppets: Array<{ pid: string; pupId: string }> = [];

    const watcher = new ProjectWatcherService({
      projects: pm,
      realtime: {
        broadcastCampaign: (camp, notice) => {
          broadcasts.push({ camp: structuredClone(camp), notice });
        },
      },
      piHub: {
        disposeProject: (pid, except) => disposedProjects.push({ pid, except }),
        disposeAgent: (pid, aid) => disposedAgents.push({ pid, aid }),
      },
      piPuppetHub: {
        disposeProject: () => {},
        disposePuppet: (pid, pupId) => disposedPuppets.push({ pid, pupId }),
        syncPuppetStateHooks: async () => 0,
      },
    });

    try {
      // 1. Write standalone widgets/sonar-radar.html (NO .meta.json!)
      const htmlPath = path.join(projectDir, 'widgets', 'sonar-radar.html');
      fs.writeFileSync(
        htmlPath,
        '<!doctype html><html><head><title>声呐脉冲仪</title></head><body><div>OK</div></body></html>',
        'utf8'
      );

      const res = watcher.handleFileChanges(projectId, ['widgets/sonar-radar.html'], {
        source: 'agent_tool',
        actorAgentId: 'kp-core',
      });

      expect(res.handled).toBe(true);
      expect(res.hotMountedWidgetIds).toEqual(['sonar-radar']);

      const metaPath = path.join(projectDir, 'widgets', 'sonar-radar.meta.json');
      expect(fs.existsSync(metaPath)).toBe(true);
      const synthesizedMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      expect(synthesizedMeta.id).toBe('sonar-radar');
      expect(synthesizedMeta.title).toBe('声呐脉冲仪');

      const reloaded = store.load();
      expect(reloaded.activeWidgetId).toBe('sonar-radar');
      expect(reloaded.widgets.some((w) => w.id === 'sonar-radar')).toBe(true);
      expect(broadcasts.length).toBe(1);
      expect(broadcasts[0].notice?.targetTab).toBe('canvas');
      expect(broadcasts[0].notice?.text).toContain('声呐脉冲仪');

      // 2. Editing map/zones.json syncs currentLocation automatically
      const zonesPath = path.join(projectDir, 'map', 'zones.json');
      const zones = JSON.parse(fs.readFileSync(zonesPath, 'utf8')) as Array<{
        id: string;
        name: string;
        status: string;
      }>;
      expect(zones.length).toBeGreaterThanOrEqual(2);
      for (const z of zones) z.status = 'explored';
      zones[1].status = 'current';
      fs.writeFileSync(zonesPath, JSON.stringify(zones, null, 2), 'utf8');

      watcher.handleFileChanges(projectId, ['map/zones.json'], { source: 'agent_tool' });
      const afterMap = store.load();
      expect(afterMap.currentLocation).toBe(zones[1].name.replace('（当前位置）', '').trim());

      // 3. Selective session disposal on AGENTS.md / PUPPET.md / SYSTEM.md edits
      watcher.handleFileChanges(projectId, ['players/pl-ai-1/AGENTS.md'], { source: 'fs_watch' });
      expect(disposedAgents).toContainEqual({ pid: projectId, aid: 'pl-ai-1' });

      watcher.handleFileChanges(projectId, ['puppets/puppet-pc-1/PUPPET.md'], { source: 'fs_watch' });
      expect(disposedPuppets).toContainEqual({ pid: projectId, pupId: 'puppet-pc-1' });

      watcher.handleFileChanges(projectId, ['.context/SYSTEM.md'], { source: 'fs_watch' });
      expect(disposedProjects.some((d) => d.pid === projectId)).toBe(true);
    } finally {
      watcher.dispose();
    }
  });

  test('OS fs.watch hot-mounts external HTML drop while suppressing ProjectStore.save echoes', async () => {
    const { pm, store, projectId, projectDir } = createTempTestProject();
    const broadcasts: Array<{ activeWidgetId: string; notice?: { text: string; targetTab: string } }> = [];

    const watcher = new ProjectWatcherService({
      projects: pm,
      realtime: {
        broadcastCampaign: (camp, notice) => {
          broadcasts.push({ activeWidgetId: camp.activeWidgetId, notice });
        },
      },
      piHub: {
        disposeProject: () => {},
        disposeAgent: () => {},
      },
      piPuppetHub: {
        disposeProject: () => {},
        disposePuppet: () => {},
        syncPuppetStateHooks: async () => 0,
      },
      debounceMs: 60,
      suppressCooldownMs: 180,
    });

    try {
      watcher.watchProject(projectId);

      // 1. Programmatic store.save() MUST be suppressed (0 spurious broadcasts)
      const camp = store.load();
      store.save(camp);
      await new Promise((r) => setTimeout(r, 260));
      expect(broadcasts.length).toBe(0);

      // 2. External file write to widgets/external-gauge.html MUST trigger live hot-mount!
      fs.writeFileSync(
        path.join(projectDir, 'widgets', 'external-gauge.html'),
        '<!doctype html><html><head><title>外部热加载仪表</title></head><body>Live</body></html>',
        'utf8'
      );

      // Wait for FSEvent + debounce
      const deadline = Date.now() + 2000;
      while (broadcasts.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }

      expect(broadcasts.length).toBeGreaterThanOrEqual(1);
      expect(broadcasts[broadcasts.length - 1].activeWidgetId).toBe('external-gauge');
      expect(broadcasts[broadcasts.length - 1].notice?.targetTab).toBe('canvas');
      expect(fs.existsSync(path.join(projectDir, 'widgets', 'external-gauge.meta.json'))).toBe(true);
    } finally {
      watcher.dispose();
    }
  });
});
