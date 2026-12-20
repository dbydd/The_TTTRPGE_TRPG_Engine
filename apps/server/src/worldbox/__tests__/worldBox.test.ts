import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ALWAYS_PROTECTED_SLOTS,
  assertSaveTargetAllowed,
  computeBufferSha256,
  DEFAULT_CANGMING_EXTERNAL_BLUEPRINT,
  pointInHalfOpenRect,
  resolveSafeEmptySaveSlot,
  toWineZPath,
  validateWorldBoxBlueprint,
} from '../blueprint';
import { buildDiffSnapshot, diffWorldBoxSnapshots } from '../chronicleDiff';
import { WorldBoxService } from '../../services/worldBoxService';
import type { WorldBoxBlueprint, WorldBoxEntityBinding } from '../types';
import { WorldBoxError } from '../types';

const MOCK_SERVER_SCRIPT = path.resolve(import.meta.dir, 'mockWorldBoxMcpServer.ts');

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMiniCangmingBlueprint(): WorldBoxBlueprint {
  return {
    id: 'cangming_mini',
    title: '沧溟界 · 测试缩微版',
    world: {
      sizeParam: { zone_x: 4, zone_y: 4 },
      width: 256,
      height: 256,
      targetSlot: 'save4',
      protectedSlots: ['save1', 'save2', 'save3', 'save5'],
    },
    terrainOps: [
      { op: 'disc', tile: 'deep_ocean', x: 128, y: 128, r: 180, note: '四海基底' },
      { op: 'disc', tile: 'soil_low', x: 128, y: 128, r: 90, note: '南瞻州大陆' },
      { op: 'disc', tile: 'mountains', topId: 'snow_hills', x: 120, y: 200, r: 16, note: '太玄山' },
      { op: 'disc', tile: 'shallow_waters', x: 130, y: 150, r: 6, note: '黑水渡' },
      { op: 'disc', tile: 'lava0', x: 40, y: 40, r: 4, note: '秘境隐秘火山' },
    ],
    powerOps: [{ powerId: 'seeds_grass', x: 128, y: 128, radius: 12 }],
    regions: [
      {
        id: 'qingzhou',
        name: '青州',
        kind: 'province',
        rect: { x: 80, y: 160, w: 96, h: 80 },
        defaultVisibility: 'public',
        overlayTags: ['太玄剑宗'],
      },
      {
        id: 'linyuan',
        name: '临渊城',
        kind: 'city',
        rect: { x: 120, y: 140, w: 24, h: 20 },
        defaultVisibility: 'discovered',
        overlayTags: ['封渡', '易涝外城'],
      },
      {
        id: 'secret_abyss',
        name: '归墟秘窟',
        kind: 'abyss',
        rect: { x: 20, y: 20, w: 40, h: 40 },
        defaultVisibility: 'kp_only',
        overlayTags: ['KP隐情'],
      },
    ],
    landmarks: [
      { id: 'taixuan_peak', name: '天枢峰', regionId: 'qingzhou', x: 120, y: 200, kind: 'peak', defaultVisibility: 'public' },
      { id: 'heishui_ferry', name: '黑水渡', regionId: 'linyuan', x: 130, y: 150, kind: 'ferry', defaultVisibility: 'discovered' },
      { id: 'kp_altar', name: '末法秘坛', regionId: 'secret_abyss', x: 40, y: 40, kind: 'secret', defaultVisibility: 'kp_only' },
    ],
    spawns: [
      {
        spawnKey: 'ning_xuanxiao',
        assetId: 'human',
        x: 120,
        y: 200,
        count: 1,
        adult: true,
        regionId: 'qingzhou',
        semanticFaction: '太玄剑宗',
        bindAs: { role: 'named_npc', displayName: '宁玄霄', overlayTags: ['元婴', '掌门'] },
      },
      {
        spawnKey: 'qi_wangchao',
        assetId: 'human',
        x: 130,
        y: 150,
        count: 1,
        adult: true,
        regionId: 'linyuan',
        semanticFaction: '临渊城',
        bindAs: { role: 'named_npc', displayName: '戚望潮', overlayTags: ['城主'] },
      },
      {
        spawnKey: 'secret_warden',
        assetId: 'human',
        x: 40,
        y: 40,
        count: 1,
        adult: true,
        regionId: 'secret_abyss',
        semanticFaction: '秘窟守者',
        bindAs: { role: 'named_npc', displayName: '幕后守秘人', overlayTags: ['隐情'] },
      },
    ],
    overlayRules: {
      calendar: '太玄纪年3047 / 自守121',
      eraTags: ['末法时代'],
      notes: ['黑水渡封渡中'],
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('WorldBox blueprint, slot safety & diff engine', () => {
  it('enforces hard protection on save1/save2/save3/save5 and skips disk-occupied slots', () => {
    const savesDir = makeTempDir('wb-saves-');
    fs.mkdirSync(path.join(savesDir, 'save1'));
    fs.mkdirSync(path.join(savesDir, 'save4'));

    for (const protectedSlot of ALWAYS_PROTECTED_SLOTS) {
      expect(() =>
        assertSaveTargetAllowed({ folder: protectedSlot, savesDir })
      ).toThrow(WorldBoxError);
    }

    // save4 already exists on disk -> must reject direct overwrite and auto-select save6 (skipping protected save5!)
    expect(() => assertSaveTargetAllowed({ folder: 'save4', savesDir })).toThrow(WorldBoxError);
    const picked = resolveSafeEmptySaveSlot({ preferredSlot: 'save4', savesDir });
    expect(picked).toBe('save6');
    expect(toWineZPath('/Users/test/save')).toBe('Z:\\Users\\test\\save');
  });

  it('validates half-open rect boundaries and rejects malformed terrain ops', () => {
    expect(pointInHalfOpenRect(10, 20, { x: 10, y: 20, w: 5, h: 5 })).toBe(true);
    expect(pointInHalfOpenRect(15, 20, { x: 10, y: 20, w: 5, h: 5 })).toBe(false);
    expect(pointInHalfOpenRect(10, 25, { x: 10, y: 20, w: 5, h: 5 })).toBe(false);

    const bad = makeMiniCangmingBlueprint();
    bad.terrainOps.push({ op: 'disc', tile: 'soil_low', x: 10, y: 10, r: 201 });
    expect(() => validateWorldBoxBlueprint(bad)).toThrow(WorldBoxError);
  });

  it('validates real Cangming World blueprint when present on disk', () => {
    if (!fs.existsSync(DEFAULT_CANGMING_EXTERNAL_BLUEPRINT)) return;
    const raw = JSON.parse(fs.readFileSync(DEFAULT_CANGMING_EXTERNAL_BLUEPRINT, 'utf-8'));
    const bp = validateWorldBoxBlueprint(raw);
    expect(bp.world.width).toBe(256);
    expect(bp.world.height).toBe(256);
    expect(bp.terrainOps.length).toBeGreaterThan(100);
    expect(bp.regions.length).toBeGreaterThan(5);
    expect(bp.landmarks.length).toBeGreaterThan(5);
  });

  it('produces deterministic emergent chronicle entries from snapshot diffs', () => {
    const snap1 = buildDiffSnapshot({
      worldState: { width: 256, height: 256, tick: 10, paused: false, populationAlive: 50, kingdomsAlive: 1, citiesAlive: 1 },
      kingdoms: [{ id: 1, name: '北原剑域', citiesCount: 1, unitsCount: 50 }],
      cities: [{ id: 11, name: '北原城', kingdomId: 1, kingdomName: '北原剑域', buildingCount: 10, unitCount: 50 }],
    });
    const snap2 = buildDiffSnapshot({
      worldState: { width: 256, height: 256, tick: 30, paused: false, populationAlive: 120, kingdomsAlive: 2, citiesAlive: 2 },
      kingdoms: [
        { id: 1, name: '北原剑域', citiesCount: 1, unitsCount: 52 },
        { id: 2, name: '赤城炎阳盟', citiesCount: 1, unitsCount: 68 },
      ],
      cities: [
        { id: 11, name: '北原城', kingdomId: 1, kingdomName: '北原剑域', buildingCount: 12, unitCount: 52 },
        { id: 21, name: '赤城', kingdomId: 2, kingdomName: '赤城炎阳盟', buildingCount: 15, unitCount: 68 },
      ],
    });
    const events = diffWorldBoxSnapshots(snap1, snap2);
    expect(events.some((e) => e.kind === 'kingdom_founded' && e.title.includes('赤城炎阳盟'))).toBe(true);
    expect(events.some((e) => e.kind === 'city_founded' && e.title.includes('赤城'))).toBe(true);
    expect(events.some((e) => e.kind === 'population_shift')).toBe(true);
  });
});

describe('WorldBoxService over real stdio JSON-RPC 2.0 mock server', () => {
  it('runs connect -> probe -> blueprint import -> dryRun -> rebuild -> emergent diff -> native .wbox SHA-256 load & fog isolation', async () => {
    const projectDir = makeTempDir('wb-proj-');
    const mockSavesDir = makeTempDir('wb-mock-saves-');
    // Pre-populate protected & occupied save slots
    fs.mkdirSync(path.join(mockSavesDir, 'save1'));
    fs.mkdirSync(path.join(mockSavesDir, 'save2'));
    fs.mkdirSync(path.join(mockSavesDir, 'save3'));
    fs.mkdirSync(path.join(mockSavesDir, 'save4'));

    const service = new WorldBoxService({
      resolveProjectDir: () => projectDir,
      pollIntervalMs: 15,
      readCacheTtlMs: 0,
      launchConfig: {
        command: process.execPath,
        args: ['run', MOCK_SERVER_SCRIPT],
        env: { MOCK_WORLDBOX_SAVES_DIR: mockSavesDir },
        savesDir: mockSavesDir,
      },
    });

    try {
      // 1. Read-only connect & probe
      const connected = await service.connect('camp1');
      expect(connected.connectionStatus).toBe('ready');
      expect(connected.capabilities?.tools.length).toBeGreaterThanOrEqual(20);

      // 2. Import mini blueprint
      const bp = makeMiniCangmingBlueprint();
      const afterImport = await service.importBlueprint('camp1', { blueprintJson: bp });
      expect(afterImport.blueprintPath).toBe('worldbox/blueprint.json');
      expect(afterImport.regions.length).toBe(3);

      // 3. Dry-run must skip occupied save4 and protected save5 -> allocate save6 without touching live game
      const dry = await service.buildFromBlueprint('camp1', { preferredSlot: 'save4', dryRun: true });
      expect(dry.dryRun).toBe(true);
      expect(dry.allocatedSlot).toBe('save6');

      // 4. Read-only guard blocks mutations
      service.setReadOnlyMode(true);
      await expect(service.controlSimulation('camp1', { action: 'resume' })).rejects.toThrow(WorldBoxError);
      service.setReadOnlyMode(false);

      // 5. Real rebuild over stdio MCP -> paints, spawns (capturing names), saves to save6
      const built = await service.buildFromBlueprint('camp1', { preferredSlot: 'save4', dryRun: false });
      expect(built.allocatedSlot).toBe('save6');
      expect(built.stats.terrainOps).toBe(5);
      expect(built.stats.bindingsCreated).toBe(3);
      expect(fs.existsSync(path.join(mockSavesDir, 'save6', 'map.wbox'))).toBe(true);

      // 6. Resume triggers emergent kingdom/city growth -> diff chronicle records kingdom_founded
      await service.controlSimulation('camp1', { action: 'resume' });
      const synced = await service.syncSnapshot('camp1', { force: true, sampleRegions: true });
      expect(synced.view.chronicle.some((e) => e.kind === 'kingdom_founded')).toBe(true);

      // 7. Capture KP-only screenshot
      const shot = await service.captureScreenshot('camp1');
      expect(shot.mimeType).toBe('image/png');
      expect(shot.dataBase64.length).toBeGreaterThan(20);

      // 8. Native .wbox + cangming.bindings.json fast load with strict SHA-256 verification
      const archiveBytes = Buffer.from('MOCK_WBOX_BINARY_CANGMING_ARCHIVE_V1');
      const goodSha = computeBufferSha256(archiveBytes);
      const wboxPath = path.join(projectDir, 'worldbox', 'cangming.wbox');
      const bindingsPath = path.join(projectDir, 'worldbox', 'cangming.bindings.json');
      fs.writeFileSync(wboxPath, archiveBytes);

      const nativeBindings: WorldBoxEntityBinding[] = [
        {
          bindingId: 'city_beiyuan',
          role: 'city',
          displayName: '北原城',
          externalCityId: 101,
          externalKingdomId: 10,
          regionId: 'qingzhou',
          status: 'alive',
          matchConfidence: 'exact_id',
          spotlightLocked: false,
          visibility: 'public',
          revealedTo: [],
          overlayTags: ['太玄剑宗'],
        },
      ];

      // Bad SHA-256 must fail closed!
      fs.writeFileSync(
        bindingsPath,
        JSON.stringify({ blueprintId: 'cangming_mini', sha256: '0'.repeat(64), bindings: nativeBindings }),
      );
      await expect(service.loadNativeArchive('camp1')).rejects.toThrow(WorldBoxError);

      // Matching SHA-256 succeeds and adopts exact_id bindings after city verification!
      fs.writeFileSync(
        bindingsPath,
        JSON.stringify({ blueprintId: 'cangming_mini', sha256: goodSha, bindings: nativeBindings }),
      );
      const nativeBindingsWithNpcs: WorldBoxEntityBinding[] = [
        ...nativeBindings,
        {
          bindingId: 'qi_wangchao',
          spawnKey: 'qi_wangchao',
          role: 'named_npc',
          displayName: '戚望潮',
          externalId: 194,
          regionId: 'linyuan',
          status: 'alive',
          matchConfidence: 'exact_id',
          spotlightLocked: false,
          visibility: 'discovered',
          revealedTo: [],
          overlayTags: ['城主'],
        },
        {
          bindingId: 'secret_warden',
          spawnKey: 'secret_warden',
          role: 'named_npc',
          displayName: '幕后守秘人',
          externalId: 195,
          regionId: 'secret_abyss',
          status: 'alive',
          matchConfidence: 'exact_id',
          spotlightLocked: false,
          visibility: 'kp_only',
          revealedTo: [],
          overlayTags: ['隐情'],
        },
      ];
      fs.writeFileSync(
        bindingsPath,
        JSON.stringify({ blueprintId: 'cangming_mini', sha256: goodSha, bindings: nativeBindingsWithNpcs }),
      );
      const fastLoaded = await service.loadNativeArchive('camp1');
      expect(fastLoaded.sha256).toBe(goodSha);
      expect(fastLoaded.bindingsAdopted).toBe(3);
      // Stale campaign_only pre-bindings replaced cleanly without duplicate ghosts!
      expect(fastLoaded.view.bindings.length).toBe(3);
      expect(fastLoaded.view.bindings.find((b) => b.bindingId === 'city_beiyuan')?.matchConfidence).toBe('exact_id');

      // Explicit saveWorld to any protected slot save1..save5 must fail closed (SLOT_PROTECTED)!
      for (const slot of ['save1', 'save2', 'save3', 'save4', 'save5']) {
        await expect(service.saveWorld('camp1', { preferredSlot: slot })).rejects.toThrow(WorldBoxError);
      }

      // Isolated campaign save (Wine Z:\... on macOS) -> reload by checkpointName MUST read map.wbox on host & call load_world({ bytes_b64 })!
      const isoSaved = await service.saveWorld('camp1', {
        name: 'day1_isolated',
        isolatedCampaignFolder: true,
      });
      const expectedLocalWbox = path.join(projectDir, 'worldbox', 'saves', 'day1_isolated', 'map.wbox');
      expect(fs.existsSync(expectedLocalWbox)).toBe(true);
      if (process.platform === 'darwin') {
        expect(isoSaved.slotOrPath.startsWith('Z:\\')).toBe(true);
      }

      // Mutate world state (resume creates kingdom #2), then restore exact 'day1_isolated' checkpoint via bytes_b64
      await service.controlSimulation('camp1', { action: 'resume' });
      expect(service.getKpView('camp1').kingdoms.some((k) => k.id === 2)).toBe(true);

      const restoredView = await service.loadWorld('camp1', { checkpointName: 'day1_isolated' });
      expect(restoredView.paused).toBe(true);
      expect(restoredView.kingdoms.some((k) => k.id === 2)).toBe(false);
      expect(restoredView.chronicle.at(-1)?.detail).toContain('bytes_b64');

      // Security: arbitrary host paths, Wine paths outside campaign worldbox/, and traversal MUST be rejected (INVALID_PATH)!
      const outsideDir = makeTempDir('wb-outside-');
      const outsideWbox = path.join(outsideDir, 'secret.wbox');
      fs.writeFileSync(outsideWbox, 'not-allowed');
      await expect(service.loadWorld('camp1', { pathOrSlot: outsideWbox })).rejects.toThrow(WorldBoxError);
      await expect(service.loadWorld('camp1', { pathOrSlot: toWineZPath(outsideWbox) })).rejects.toThrow(WorldBoxError);
      await expect(service.loadWorld('camp1', { pathOrSlot: 'C:\\Windows\\win.ini' })).rejects.toThrow(WorldBoxError);
      await expect(service.loadWorld('camp1', { pathOrSlot: '../outside/map.wbox' })).rejects.toThrow(WorldBoxError);
      await expect(service.loadWorld('camp1', { checkpointName: 'nonexistent_cp' })).rejects.toThrow(WorldBoxError);

      // Symlink escape inside worldbox/saves pointing outside projectDir MUST also be rejected!
      const symlinkDir = path.join(projectDir, 'worldbox', 'saves', 'evil_link');
      fs.mkdirSync(symlinkDir, { recursive: true });
      fs.symlinkSync(outsideWbox, path.join(symlinkDir, 'map.wbox'));
      await expect(service.loadWorld('camp1', { pathOrSlot: 'worldbox/saves/evil_link' })).rejects.toThrow(WorldBoxError);

      // 9. Strict Fog-of-War isolation for human_pl
      const fogBefore = service.getFogView('camp1', 'human_pl', false);
      expect(fogBefore.visibleRegions.map((r) => r.id)).toEqual(['qingzhou']);
      expect(fogBefore.visibleLandmarks.some((l) => l.id === 'kp_altar')).toBe(false);
      expect(fogBefore.visibleBindings.some((b) => b.displayName === '幕后守秘人')).toBe(false);

      // Map ops for player must strip small secret terrain disc inside secret_abyss!
      const plMapOps = service.getMapTerrainOps('camp1', 'human_pl');
      expect(plMapOps.ops.some((op) => op.tile === 'lava0')).toBe(false);
      const kpMapOps = service.getMapTerrainOps('camp1', 'human_kp');
      expect(kpMapOps.ops.some((op) => op.tile === 'lava0')).toBe(true);

      // Reveal linyuan to human_pl -> linyuan region, landmark, and binding appear immediately while secret_abyss stays hidden!
      service.setRegionVisibility('camp1', 'linyuan', { addViewers: ['human_pl'] });
      const fogAfter = service.getFogView('camp1', 'human_pl', false);
      expect(fogAfter.visibleRegions.map((r) => r.id).sort()).toEqual(['linyuan', 'qingzhou']);
      expect(fogAfter.visibleLandmarks.some((l) => l.id === 'heishui_ferry')).toBe(true);
      expect(fogAfter.visibleBindings.some((b) => b.displayName === '戚望潮')).toBe(true);
      expect(fogAfter.visibleRegions.some((r) => r.id === 'secret_abyss')).toBe(false);
    } finally {
      await service.shutdown();
    }
  });
});
