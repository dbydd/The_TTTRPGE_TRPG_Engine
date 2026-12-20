import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import { evaluateBashCommand, evaluateFsAccess } from '../../engine/fsPolicy';
import { handleWorldBoxRoutes } from '../../routes/worldBoxRoutes';
import type { ServerContext } from '../context';
import { RealtimeHub } from '../realtimeHub';
import { projectCampaignForRole } from '../visibilityProjection';
import { WorldBoxService } from '../worldBoxService';

const tempDirs: string[] = [];
function makeCampaignDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  initCampaignDirectory(dir, { title: 'WorldBox 集成测试', template: 'blank' });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('WorldBox server integration: HTTP RBAC, WS Fog, fsPolicy firewall & Checkpoints', () => {
  it('blocks non-KP writes and screenshots, enforces fsPolicy on worldbox/, and rewinds overlay on checkpoint restore', async () => {
    const dir = makeCampaignDir('tttrpge-wb-int-');
    const projects = new ProjectManager({ projectDir: dir });
    const projectId = projects.getActiveProjectId();
    const worldBox = new WorldBoxService({
      resolveProjectDir: (id) => projects.getStore(id).getProjectDir(),
    });
    const realtime = new RealtimeHub({
      projects,
      piPuppetHub: { syncPuppetStateHooks: async () => undefined } as never,
      worldBox,
    });
    const ctx = { projects, worldBox, realtime } as unknown as ServerContext;

    // 1. Import blueprint & add both public and kp_only chronicle entries via KP route
    const importReq = new Request('http://127.0.0.1/api/worldbox/blueprint/import?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        blueprintJson: {
          id: 'int_test',
          title: '沧溟测试界',
          world: { sizeParam: { zone_x: 4, zone_y: 4 }, width: 256, height: 256, targetSlot: 'save4' },
          terrainOps: [
            { op: 'disc', tile: 'soil_low', x: 128, y: 128, r: 80 },
            { op: 'disc', tile: 'lava0', x: 20, y: 20, r: 5 },
          ],
          regions: [
            { id: 'pub_reg', name: '青州公开域', kind: 'province', rect: { x: 80, y: 80, w: 80, h: 80 }, defaultVisibility: 'public' },
            { id: 'kp_reg', name: '幕后绝密域', kind: 'abyss', rect: { x: 10, y: 10, w: 30, h: 30 }, defaultVisibility: 'kp_only' },
          ],
          landmarks: [],
          spawns: [],
        },
      }),
    });
    const importRes = await handleWorldBoxRoutes(importReq, new URL(importReq.url), ctx);
    expect(importRes?.status).toBe(200);

    const addSecretReq = new Request('http://127.0.0.1/api/worldbox/overlay?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'add_chronicle',
        title: 'KP绝密阴谋',
        detail: '绝不可下发给玩家',
        visibility: 'kp_only',
      }),
    });
    expect((await handleWorldBoxRoutes(addSecretReq, new URL(addSecretReq.url), ctx))?.status).toBe(200);

    // 2. Non-KP forbidden from POST mutations and KP-only screenshot endpoint
    const plMutateReq = new Request('http://127.0.0.1/api/worldbox/overlay?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add_chronicle', title: 'hack', detail: 'hack' }),
    });
    expect((await handleWorldBoxRoutes(plMutateReq, new URL(plMutateReq.url), ctx))?.status).toBe(403);

    const plShotReq = new Request('http://127.0.0.1/api/worldbox/screenshot?role=human_pl');
    expect((await handleWorldBoxRoutes(plShotReq, new URL(plShotReq.url), ctx))?.status).toBe(403);

    // 3. RealtimeHub WS payload & GET /api/worldbox enforce role-isolated Fog projection
    const kpPayload = realtime.buildPayload('human_kp');
    const plPayload = realtime.buildPayload('human_pl');
    expect(kpPayload.campaign.worldBox?.perspective).toBe('kp');
    expect(plPayload.campaign.worldBox?.perspective).toBe('player');
    const serializedPl = JSON.stringify(plPayload);
    expect(serializedPl).not.toContain('幕后绝密域');
    expect(serializedPl).not.toContain('KP绝密阴谋');
    expect(serializedPl).toContain('青州公开域');

    // Fail-closed guard in visibilityProjection strips KP worldBox if accidentally passed for non-KP
    const stripped = projectCampaignForRole(kpPayload.campaign, 'human_pl');
    expect(stripped.worldBox).toBeUndefined();

    // 4. fsPolicy blocks non-KP from worldbox/ read/write/bash, and blocks KP raw write (must use kp_worldbox)
    const camp = projects.getStore(projectId).load();
    const kpAgent = camp.agents.find((a) => a.kind === 'kp')!;
    const plAgent = camp.agents.find((a) => a.kind !== 'kp')!;
    expect(evaluateFsAccess({ projectDir: dir, cwd: dir, camp, agent: plAgent }, 'read', 'worldbox/state.json').allowed).toBe(false);
    expect(evaluateFsAccess({ projectDir: dir, cwd: dir, camp, agent: plAgent }, 'write', 'worldbox/state.json').allowed).toBe(false);
    expect(evaluateBashCommand({ projectDir: dir, cwd: dir, camp, agent: plAgent }, 'cat worldbox/state.json').allowed).toBe(false);
    expect(evaluateFsAccess({ projectDir: dir, cwd: dir, camp, agent: kpAgent }, 'write', 'worldbox/state.json').allowed).toBe(false);

    // 5. Campaign checkpoint captures & restores worldbox/state.json
    const store = projects.getStore(projectId);
    const ckpt = store.saveCheckpoint(camp, 'before-rules-change');
    worldBox.updateOverlayRules(projectId, { calendar: '修改后的未来纪年' });
    expect(worldBox.getKpView(projectId).overlayRules.calendar).toBe('修改后的未来纪年');

    store.restoreCheckpoint(ckpt.id);
    worldBox.onProjectCheckpointRestored(projectId);
    expect(worldBox.getKpView(projectId).overlayRules.calendar).toBe('');
  });
});
