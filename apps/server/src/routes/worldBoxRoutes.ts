import type { ServerContext } from '../services/context';
import type { WorldBoxRole, WorldBoxVisibility } from '../worldbox/types';
import { WorldBoxError } from '../worldbox/types';
import { jsonResponse } from '../http/responses';

function resolveRole(req: Request, url: URL): WorldBoxRole {
  const raw = (
    url.searchParams.get('role') ||
    req.headers.get('x-tttrpge-role') ||
    'human_pl'
  )
    .trim()
    .toLowerCase();
  if (raw === 'human_kp' || raw === 'kp') return 'human_kp';
  if (raw === 'spectator') return 'spectator';
  return 'human_pl';
}

function resolveViewerId(req: Request, url: URL, role: WorldBoxRole): string {
  const explicit =
    url.searchParams.get('viewerId') || req.headers.get('x-tttrpge-viewer-id') || '';
  if (explicit.trim()) return explicit.trim();
  if (role === 'human_kp' || role === 'kp') return 'human_kp';
  if (role === 'spectator') return 'spectator';
  return 'human_pl';
}

function requireKp(role: WorldBoxRole): Response | null {
  if (role !== 'human_kp' && role !== 'kp') {
    return jsonResponse(
      { ok: false, error: '仅 KP 角色可执行 WorldBox 沙盘写操作或查看全局画面。' },
      403,
    );
  }
  return null;
}

function mapWorldBoxError(err: unknown): Response {
  if (err instanceof WorldBoxError) {
    const status =
      err.code === 'FORBIDDEN'
        ? 403
        : err.code === 'NOT_CONNECTED'
          ? 503
          : err.code === 'SLOT_PROTECTED' || err.code === 'SLOT_OCCUPIED' || err.code === 'READ_ONLY_BLOCKED'
            ? 409
            : 400;
    return jsonResponse({ ok: false, code: err.code, error: err.message }, status);
  }
  return jsonResponse(
    { ok: false, error: err instanceof Error ? err.message : String(err) },
    500,
  );
}

async function parseJsonObject(req: Request): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new WorldBoxError('INVALID_ARGS', '请求体必须是合法的 JSON 对象。');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WorldBoxError('INVALID_ARGS', '请求体必须是 JSON 对象。');
  }
  return raw as Record<string, unknown>;
}

export async function handleWorldBoxRoutes(
  req: Request,
  url: URL,
  ctx: ServerContext,
): Promise<Response | null> {
  if (!url.pathname.startsWith('/api/worldbox')) {
    return null;
  }

  const service = ctx.worldBox;
  if (!service) {
    return jsonResponse({ ok: false, error: 'WorldBox 沙盘服务未启用。' }, 503);
  }

  const projectId = ctx.projects.getActiveProjectId();
  const role = resolveRole(req, url);
  const viewerId = resolveViewerId(req, url, role);

  try {
    // GET /api/worldbox — role-projected KP or Fog view (lightweight; terrain discs fetched via /map-ops)
    if (url.pathname === '/api/worldbox' && req.method === 'GET') {
      const worldBox = service.getView(projectId, role, viewerId);
      return jsonResponse({ ok: true, worldBox });
    }

    // GET /api/worldbox/map-ops — role-filtered blueprint terrain discs (cached by revision on client)
    if (url.pathname === '/api/worldbox/map-ops' && req.method === 'GET') {
      const mapOps = service.getMapTerrainOps(projectId, role);
      return jsonResponse({ ok: true, ...mapOps });
    }

    // GET /api/worldbox/screenshot — STRICTLY KP-ONLY (never leaks global frame to players)
    if (url.pathname === '/api/worldbox/screenshot' && req.method === 'GET') {
      const denied = requireKp(role);
      if (denied) return denied;
      const fresh = url.searchParams.get('fresh') === '1';
      const frame = fresh
        ? await service.captureScreenshot(projectId)
        : service.getLatestScreenshot(projectId);
      if (!frame) {
        return jsonResponse({ ok: false, error: '尚无已捕获的 WorldBox 截图，请先连接并抓拍。' }, 404);
      }
      return jsonResponse({ ok: true, screenshot: frame });
    }

    // All POST endpoints are strictly KP-only
    if (req.method !== 'POST') {
      return jsonResponse({ ok: false, error: `不支持的方法：${req.method}` }, 405);
    }

    const denied = requireKp(role);
    if (denied) return denied;

    if (url.pathname === '/api/worldbox/connect') {
      const body = await parseJsonObject(req);
      const cfg =
        body.launchConfig && typeof body.launchConfig === 'object' && !Array.isArray(body.launchConfig)
          ? (body.launchConfig as Record<string, unknown>)
          : undefined;
      const worldBox = await service.connect(projectId, cfg);
      return jsonResponse({ ok: true, worldBox });
    }

    if (url.pathname === '/api/worldbox/disconnect') {
      const worldBox = await service.disconnect(projectId);
      return jsonResponse({ ok: true, worldBox });
    }

    if (url.pathname === '/api/worldbox/probe') {
      const worldBox = await service.probeReadOnly(projectId);
      return jsonResponse({ ok: true, worldBox });
    }

    if (url.pathname === '/api/worldbox/sync') {
      const body = await parseJsonObject(req);
      const res = await service.syncSnapshot(projectId, {
        force: body.force !== false,
        sampleRegions: body.sampleRegions === true,
      });
      return jsonResponse({ ok: true, worldBox: res.view, newEvents: res.newEvents });
    }

    if (url.pathname === '/api/worldbox/control') {
      const body = await parseJsonObject(req);
      const action = typeof body.action === 'string' ? body.action.trim() : '';
      let worldBox;
      if (action === 'pause' || action === 'resume' || action === 'dismiss_window') {
        worldBox = await service.controlSimulation(projectId, { action });
      } else if (action === 'set_speed') {
        if (typeof body.speedId !== 'string' || !body.speedId.trim()) {
          throw new WorldBoxError('INVALID_ARGS', 'set_speed 必须提供 speedId。');
        }
        worldBox = await service.controlSimulation(projectId, {
          action: 'set_speed',
          speedId: body.speedId.trim(),
        });
      } else {
        throw new WorldBoxError('INVALID_ARGS', `未知 control action: ${action}`);
      }
      return jsonResponse({ ok: true, worldBox });
    }

    if (url.pathname === '/api/worldbox/action') {
      const body = await parseJsonObject(req);
      const type = typeof body.type === 'string' ? body.type.trim() : '';
      if (type === 'paint_tile') {
        if (typeof body.x !== 'number' || typeof body.y !== 'number') {
          throw new WorldBoxError('INVALID_ARGS', 'paint_tile 需要数字坐标 x/y。');
        }
        const res = await service.executeGodAction(projectId, {
          type: 'paint_tile',
          x: body.x,
          y: body.y,
          tileId: typeof body.tileId === 'string' ? body.tileId : undefined,
          topId: typeof body.topId === 'string' ? body.topId : undefined,
          radius: typeof body.radius === 'number' ? body.radius : 0,
        });
        return jsonResponse({ ok: true, worldBox: res.view, result: res.result });
      }
      if (type === 'spawn') {
        if (typeof body.entityId !== 'string' || typeof body.x !== 'number' || typeof body.y !== 'number') {
          throw new WorldBoxError('INVALID_ARGS', 'spawn 需要 entityId 与数字坐标 x/y。');
        }
        const bindAs =
          body.bindAs && typeof body.bindAs === 'object' && !Array.isArray(body.bindAs)
            ? (body.bindAs as {
                role: 'named_npc' | 'population' | 'wildlife';
                displayName: string;
                semanticFaction?: string;
                campaignEntityId?: string;
                overlayTags?: string[];
                visibility?: WorldBoxVisibility;
              })
            : undefined;
        const res = await service.executeGodAction(projectId, {
          type: 'spawn',
          entityId: body.entityId,
          x: body.x,
          y: body.y,
          count: typeof body.count === 'number' ? body.count : 1,
          adult: typeof body.adult === 'boolean' ? body.adult : undefined,
          bindAs,
        });
        return jsonResponse({ ok: true, worldBox: res.view, result: res.result });
      }
      if (type === 'invoke_power') {
        if (typeof body.powerId !== 'string' || typeof body.x !== 'number' || typeof body.y !== 'number') {
          throw new WorldBoxError('INVALID_ARGS', 'invoke_power 需要 powerId 与数字坐标 x/y。');
        }
        const res = await service.executeGodAction(projectId, {
          type: 'invoke_power',
          powerId: body.powerId,
          x: body.x,
          y: body.y,
          radius: typeof body.radius === 'number' ? body.radius : undefined,
          pulses: typeof body.pulses === 'number' ? body.pulses : undefined,
          x2: typeof body.x2 === 'number' ? body.x2 : undefined,
          y2: typeof body.y2 === 'number' ? body.y2 : undefined,
        });
        return jsonResponse({ ok: true, worldBox: res.view, result: res.result });
      }
      throw new WorldBoxError('INVALID_ARGS', `未知神力动作类型：${type}`);
    }

    if (url.pathname === '/api/worldbox/blueprint/import') {
      const body = await parseJsonObject(req);
      const worldBox = await service.importBlueprint(projectId, {
        sourcePath: typeof body.sourcePath === 'string' ? body.sourcePath : undefined,
        blueprintJson: body.blueprintJson,
        allowExternalAbsolute: body.allowExternalAbsolute !== false,
        targetRelPath: typeof body.targetRelPath === 'string' ? body.targetRelPath : undefined,
      });
      return jsonResponse({ ok: true, worldBox });
    }

    if (url.pathname === '/api/worldbox/blueprint/build') {
      const body = await parseJsonObject(req);
      const res = await service.buildFromBlueprint(projectId, {
        preferredSlot: typeof body.preferredSlot === 'string' ? body.preferredSlot : undefined,
        dryRun: body.dryRun === true,
      });
      return jsonResponse({
        ok: true,
        dryRun: res.dryRun,
        allocatedSlot: res.allocatedSlot,
        savedPath: res.savedPath,
        stats: res.stats,
        worldBox: res.view,
      });
    }

    if (url.pathname === '/api/worldbox/blueprint/load-archive') {
      const body = await parseJsonObject(req);
      const res = await service.loadNativeArchive(projectId, {
        archiveRelPath: typeof body.archiveRelPath === 'string' ? body.archiveRelPath : undefined,
        bindingsRelPath: typeof body.bindingsRelPath === 'string' ? body.bindingsRelPath : undefined,
        requireBindings: body.requireBindings !== false,
        expectedSha256: typeof body.expectedSha256 === 'string' ? body.expectedSha256 : undefined,
      });
      return jsonResponse({
        ok: true,
        archiveRelPath: res.archiveRelPath,
        sha256: res.sha256,
        bindingsAdopted: res.bindingsAdopted,
        worldBox: res.view,
      });
    }

    if (url.pathname === '/api/worldbox/saves') {
      const body = await parseJsonObject(req);
      const action = typeof body.action === 'string' ? body.action.trim() : 'save';
      if (action === 'save') {
        const res = await service.saveWorld(projectId, {
          name: typeof body.name === 'string' ? body.name : undefined,
          preferredSlot: typeof body.preferredSlot === 'string' ? body.preferredSlot : undefined,
          isolatedCampaignFolder: body.isolatedCampaignFolder === true,
        });
        return jsonResponse({ ok: true, slotOrPath: res.slotOrPath, worldBox: res.view });
      }
      if (action === 'load') {
        const worldBox = await service.loadWorld(projectId, {
          checkpointName: typeof body.checkpointName === 'string' ? body.checkpointName : undefined,
          pathOrSlot: typeof body.pathOrSlot === 'string' ? body.pathOrSlot : undefined,
        });
        return jsonResponse({ ok: true, worldBox });
      }
      throw new WorldBoxError('INVALID_ARGS', `未知 saves action: ${action}`);
    }

    if (url.pathname === '/api/worldbox/overlay') {
      const body = await parseJsonObject(req);
      const action = typeof body.action === 'string' ? body.action.trim() : '';

      if (action === 'region_visibility') {
        if (typeof body.regionId !== 'string') {
          throw new WorldBoxError('INVALID_ARGS', 'region_visibility 必须提供 regionId。');
        }
        const worldBox = service.setRegionVisibility(projectId, body.regionId, {
          visibility: body.visibility as WorldBoxVisibility | undefined,
          revealedTo: Array.isArray(body.revealedTo) ? body.revealedTo.map(String) : undefined,
          addViewers: Array.isArray(body.addViewers) ? body.addViewers.map(String) : undefined,
          removeViewers: Array.isArray(body.removeViewers) ? body.removeViewers.map(String) : undefined,
          overlayTags: Array.isArray(body.overlayTags) ? body.overlayTags.map(String) : undefined,
          notes: typeof body.notes === 'string' ? body.notes : undefined,
        });
        return jsonResponse({ ok: true, worldBox });
      }

      if (action === 'landmark_visibility') {
        if (typeof body.landmarkId !== 'string') {
          throw new WorldBoxError('INVALID_ARGS', 'landmark_visibility 必须提供 landmarkId。');
        }
        const worldBox = service.setLandmarkVisibility(projectId, body.landmarkId, {
          visibility: body.visibility as WorldBoxVisibility | undefined,
          addViewers: Array.isArray(body.addViewers) ? body.addViewers.map(String) : undefined,
          removeViewers: Array.isArray(body.removeViewers) ? body.removeViewers.map(String) : undefined,
        });
        return jsonResponse({ ok: true, worldBox });
      }

      if (action === 'upsert_binding') {
        if (typeof body.bindingId !== 'string') {
          throw new WorldBoxError('INVALID_ARGS', 'upsert_binding 必须提供 bindingId。');
        }
        const worldBox = service.upsertBinding(projectId, body as unknown as { bindingId: string });
        return jsonResponse({ ok: true, worldBox });
      }

      if (action === 'toggle_spotlight') {
        if (typeof body.bindingId !== 'string' || typeof body.locked !== 'boolean') {
          throw new WorldBoxError('INVALID_ARGS', 'toggle_spotlight 需要 bindingId 与 locked(boolean)。');
        }
        const worldBox = service.toggleSpotlight(projectId, body.bindingId, body.locked);
        return jsonResponse({ ok: true, worldBox });
      }

      if (action === 'add_chronicle') {
        if (typeof body.title !== 'string' || typeof body.detail !== 'string') {
          throw new WorldBoxError('INVALID_ARGS', 'add_chronicle 需要 title 与 detail。');
        }
        const worldBox = service.addChronicleNote(projectId, {
          title: body.title,
          detail: body.detail,
          regionId: typeof body.regionId === 'string' ? body.regionId : undefined,
          visibility: body.visibility as WorldBoxVisibility | undefined,
          revealedTo: Array.isArray(body.revealedTo) ? body.revealedTo.map(String) : undefined,
        });
        return jsonResponse({ ok: true, worldBox });
      }

      if (action === 'chronicle_visibility') {
        if (typeof body.entryId !== 'string') {
          throw new WorldBoxError('INVALID_ARGS', 'chronicle_visibility 需要 entryId。');
        }
        const worldBox = service.updateChronicleVisibility(projectId, body.entryId, {
          visibility: body.visibility as WorldBoxVisibility | undefined,
          addViewers: Array.isArray(body.addViewers) ? body.addViewers.map(String) : undefined,
        });
        return jsonResponse({ ok: true, worldBox });
      }

      if (action === 'update_rules') {
        const worldBox = service.updateOverlayRules(projectId, {
          calendar: typeof body.calendar === 'string' ? body.calendar : undefined,
          eraTags: Array.isArray(body.eraTags) ? body.eraTags.map(String) : undefined,
          activeConditions: Array.isArray(body.activeConditions)
            ? body.activeConditions.map(String)
            : undefined,
          notes: Array.isArray(body.notes) ? body.notes.map(String) : undefined,
        });
        return jsonResponse({ ok: true, worldBox });
      }

      throw new WorldBoxError('INVALID_ARGS', `未知 overlay action: ${action}`);
    }

    return jsonResponse({ ok: false, error: `未找到路由：${url.pathname}` }, 404);
  } catch (err) {
    return mapWorldBoxError(err);
  }
}
