import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import type { PiPuppetHub } from '../../engine/piPuppetHub';
import type { PiSessionHub } from '../../engine/piSessionHub';
import { handleCampaignRoutes } from '../../routes/campaignRoutes';
import type { CampaignDirectorService } from '../campaignDirectorService';
import type { ServerContext } from '../context';
import type { DiceMaidenService } from '../diceMaidenService';
import type { ModelCatalogService } from '../modelCatalogService';
import type { PiObservatoryService } from '../piObservatoryService';
import type { ProjectWatcherService } from '../projectWatcher';
import type { RealtimeHub } from '../realtimeHub';
import { applySceneBackdropUpdate } from '../sceneBackdrop';
import type { StageOrchestrator } from '../stageOrchestrator';
import type { StickerService } from '../stickerService';
import type { TableOrchestrator } from '../tableOrchestrator';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('sceneBackdrop', () => {
  test('picks assets, auto-scans assets/uploads, clamps values, persists to project.json, and clears cleanly', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trpg-backdrop-'));
    tempDirs.push(tmpRoot);
    initCampaignDirectory(tmpRoot, { title: '背景测试团', template: 'blank' });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();

    // Drop a generated scene artwork into assets/uploads/ (not yet in assets.json)
    const imgPath = path.join(store.getUploadsDir(), 'foggy-harbor.png');
    fs.writeFileSync(imgPath, Buffer.from('fake-png-bytes'));

    // 1. Apply via relative path -> auto-registers into assets.json & clamps out-of-range numbers
    const res1 = applySceneBackdropUpdate(
      camp,
      store,
      {
        imageUrl: 'assets/uploads/foggy-harbor.png',
        label: '雾夜旧码头',
        imageOpacity: 1.5,
        blurPx: -3,
        foregroundOpacity: 0.02,
      },
      'agent:kp-core'
    );
    expect(res1.ok).toBe(true);
    if (!res1.ok) return;
    expect(res1.sceneBackdrop?.imageUrl).toBe('/assets/uploads/foggy-harbor.png');
    expect(res1.sceneBackdrop?.assetId).toBeDefined();
    expect(res1.sceneBackdrop?.label).toBe('雾夜旧码头');
    expect(res1.sceneBackdrop?.imageOpacity).toBe(1);
    expect(res1.sceneBackdrop?.blurPx).toBe(0);
    expect(res1.sceneBackdrop?.foregroundOpacity).toBe(0.12);
    expect(res1.sceneBackdrop?.updatedBy).toBe('agent:kp-core');
    expect(camp.assets.some((a) => a.url === '/assets/uploads/foggy-harbor.png')).toBe(true);

    store.save(camp);

    // Reload from disk cleanly
    const reloaded = new ProjectManager({ projectDir: tmpRoot }).getStore().load();
    expect(reloaded.sceneBackdrop?.imageUrl).toBe('/assets/uploads/foggy-harbor.png');
    expect(reloaded.sceneBackdrop?.foregroundOpacity).toBe(0.12);

    // 2. Rejects traversal or missing local files
    const bad = applySceneBackdropUpdate(
      reloaded,
      store,
      { imageUrl: '/assets/uploads/../project.json' },
      'human_pl'
    );
    expect(bad.ok).toBe(false);

    // 3. Clear removes image cleanly
    const cleared = applySceneBackdropUpdate(reloaded, store, { clear: true }, 'human_kp');
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.sceneBackdrop).toBeNull();
  });

  test('PATCH /api/campaign/backdrop rejects spectators (403), updates for players (200), and broadcasts', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trpg-backdrop-route-'));
    tempDirs.push(tmpRoot);
    initCampaignDirectory(tmpRoot, { title: '路由背景测试', template: 'blank' });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();
    const targetAsset = camp.assets[0];
    expect(targetAsset).toBeDefined();

    let broadcastCount = 0;
    const ctx: ServerContext = {
      projects: pm,
      realtime: {
        broadcastCampaign: () => {
          broadcastCount += 1;
        },
        broadcastAgentActivity: () => {},
      } as unknown as RealtimeHub,
      projectWatcher: {} as ProjectWatcherService,
      campaignDirector: {} as CampaignDirectorService,
      stickers: {} as StickerService,
      diceMaiden: {} as DiceMaidenService,
      piPuppetHub: {} as PiPuppetHub,
      piHub: {} as PiSessionHub,
      stage: {} as StageOrchestrator,
      table: {} as TableOrchestrator,
      modelCatalog: {} as ModelCatalogService,
      piObservatory: {} as PiObservatoryService,
      paths: { repoRoot: tmpRoot, builtinStickersDir: tmpRoot, webDistDir: tmpRoot },
    };

    const specReq = new Request('http://127.0.0.1:3490/api/campaign/backdrop?role=spectator', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId: targetAsset.id }),
    });
    const specRes = await handleCampaignRoutes(specReq, new URL(specReq.url), ctx);
    expect(specRes?.status).toBe(403);

    const plReq = new Request('http://127.0.0.1:3490/api/campaign/backdrop?role=human_pl', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId: targetAsset.id, blurPx: 4, imageOpacity: 0.65 }),
    });
    const plRes = await handleCampaignRoutes(plReq, new URL(plReq.url), ctx);
    expect(plRes?.status).toBe(200);
    const json = (await plRes!.json()) as {
      sceneBackdrop: { assetId?: string; imageUrl?: string; blurPx?: number; imageOpacity?: number };
    };
    expect(json.sceneBackdrop.assetId).toBe(targetAsset.id);
    expect(json.sceneBackdrop.imageUrl).toBe(targetAsset.url);
    expect(json.sceneBackdrop.blurPx).toBe(4);
    expect(json.sceneBackdrop.imageOpacity).toBe(0.65);
    expect(broadcastCount).toBe(1);
    expect(store.load().sceneBackdrop?.assetId).toBe(targetAsset.id);
  });
});
