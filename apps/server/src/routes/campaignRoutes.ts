import path from 'node:path';
import { normalizeModelRoutingAcpFields } from '../acp';
import { exportCampaignLog, type ExportFormat } from '../engine/exporter';
import { clearProjectHindsightBanks } from '../engine/hindsightRag';
import {
  inferProviderLabel,
  isValidModelProtocol,
  resolveModelProtocol,
  stripBaseUrlVersion,
} from '../engine/providerProtocol';
import { jsonResponse } from '../http/responses';
import { getHumanAgent, type ServerContext } from '../services/context';
import { applySceneBackdropUpdate, type SceneBackdropPatch } from '../services/sceneBackdrop';
import {
  loadUiPreferencesForRole,
  saveUiPreferencesForRole,
} from '../services/uiPreferences';
import { parseViewerRole, projectCampaignForRole } from '../services/visibilityProjection';
import { PROJECT_SPEC_TEXT } from '../specDoc';
import type {
  ModelApiProtocol,
  ModelProviderConfig,
  ModelRoutingConfig,
  PuppetControlMode,
} from '../types';

export async function handleCampaignRoutes(
  req: Request,
  url: URL,
  ctx: ServerContext
): Promise<Response | null> {
  const { pathname } = url;
  const viewerRole = parseViewerRole(
    url.searchParams.get('role') || req.headers.get('x-tttrpge-role')
  );

  // ---- Embedded Spec Endpoint ----
  if (req.method === 'GET' && pathname === '/api/spec') {
    return new Response(PROJECT_SPEC_TEXT, {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  // ---- Composable Director Stack Inspection & Control ----
  if (req.method === 'GET' && pathname === '/api/directors') {
    const store = ctx.projects.getStore();
    return jsonResponse({
      projectId: store.projectId,
      campaignStack: ctx.campaignDirector.getStackSnapshots(store.projectId),
      sessionDirectors:
        viewerRole === 'human_kp'
          ? ctx.piHub.getActiveSessionDirectors(store.projectId)
          : {},
    });
  }

  if (req.method === 'POST' && pathname === '/api/directors/pop') {
    const store = ctx.projects.getStore();
    const body = (await req.json().catch(() => ({}))) as { frameId?: string; reason?: string };
    const res = await ctx.campaignDirector.popFrame(
      store.projectId,
      body.frameId,
      body.reason || 'user_pop'
    );
    return jsonResponse({
      ...res,
      campaign: projectCampaignForRole(store.load(), viewerRole),
    });
  }

  if (req.method === 'POST' && pathname === '/api/directors/clear') {
    const store = ctx.projects.getStore();
    const remaining = await ctx.campaignDirector.clearProject(store.projectId, 'user_clear');
    return jsonResponse({
      remaining,
      campaign: projectCampaignForRole(store.load(), viewerRole),
    });
  }

  if (req.method === 'GET' && pathname === '/api/campaign') {
    return jsonResponse(ctx.realtime.buildPayload(viewerRole));
  }

  if (req.method === 'GET' && pathname === '/api/pi/status') {
    const store = ctx.projects.getStore();
    return jsonResponse({
      projectId: store.projectId,
      projectPiDir: path.join(store.getProjectDir(), '.pi'),
      agents: ctx.piHub.inspectCapabilities(store.projectId),
    });
  }

  // ---- Live Model Catalog Discovery ----
  if (req.method === 'GET' && pathname === '/api/models/catalog') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    const catalog = await ctx.modelCatalog.discoverCatalog(camp);
    return jsonResponse(catalog);
  }

  if (req.method === 'POST' && pathname === '/api/models/discover') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    const body = (await req.json().catch(() => ({}))) as {
      extraProviders?: Array<{
        id?: string;
        name?: string;
        api?: ModelApiProtocol;
        baseUrl: string;
        apiKey?: string;
      }>;
    };
    const extraProviders = Array.isArray(body.extraProviders) ? body.extraProviders : undefined;
    const catalog = await ctx.modelCatalog.discoverCatalog(camp, extraProviders);
    return jsonResponse(catalog);
  }

  if (req.method === 'POST' && pathname === '/api/reset') {
    const targetId = ctx.projects.getActiveProjectId();
    ctx.projectWatcher.suppressProject(targetId, 1000);
    const fresh = ctx.projects.resetProject();
    ctx.worldBox?.resetProject(fresh.id);
    ctx.piHub.disposeProject(fresh.id);
    ctx.piPuppetHub.disposeProject(fresh.id);
    await ctx.acpHub?.resetProjectSessions(fresh.id, ctx.projects.getStore(fresh.id).getProjectDir());
    ctx.campaignDirector.rehydrateProject(fresh.id, fresh);
    if (ctx.projectWatcher.getWatchedProjectId() === fresh.id) {
      ctx.projectWatcher.stopWatching();
      ctx.projectWatcher.watchProject(fresh.id);
    }
    const clearedBanks = await clearProjectHindsightBanks(fresh);
    ctx.realtime.broadcastCampaign(fresh, {
      text: '已将本团剧情、角色状态与全员会话重置回最初开局状态',
      targetTab: 'stage',
    });
    return jsonResponse({
      ...ctx.realtime.buildPayload(viewerRole),
      clearedHindsightBanks: clearedBanks,
    });
  }

  if (req.method === 'PATCH' && pathname === '/api/settings') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as Partial<ModelRoutingConfig> & {
      applyToAllAgents?: boolean;
      applyToAllPuppets?: boolean;
    };
    const { applyToAllAgents, applyToAllPuppets, ...settingsPatch } = body;
    const camp = store.load();
    ctx.piHub.disposeProject(camp.id);
    ctx.piPuppetHub.disposeProject(camp.id);
    await ctx.acpHub?.disposeProject(camp.id);

    if (Array.isArray(settingsPatch.providers)) {
      const cleanedProviders: ModelProviderConfig[] = [];
      for (const raw of settingsPatch.providers) {
        if (!raw || typeof raw.baseUrl !== 'string') continue;
        const root = stripBaseUrlVersion(raw.baseUrl);
        if (!root) continue;
        const api = resolveModelProtocol(raw.api, root);
        const id =
          typeof raw.id === 'string' && raw.id.trim()
            ? raw.id.trim()
            : `provider-${cleanedProviders.length + 1}`;
        const name =
          typeof raw.name === 'string' && raw.name.trim()
            ? raw.name.trim()
            : inferProviderLabel(root, api);
        cleanedProviders.push({
          id,
          name,
          api,
          baseUrl: root,
          apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
          enabled: raw.enabled !== false,
        });
      }
      settingsPatch.providers = cleanedProviders;
    }

    const nextModelConfig: ModelRoutingConfig = { ...camp.modelConfig, ...settingsPatch };
    normalizeModelRoutingAcpFields(nextModelConfig, settingsPatch);
    if (nextModelConfig.agentApi !== undefined && !isValidModelProtocol(nextModelConfig.agentApi)) {
      delete nextModelConfig.agentApi;
    }
    if (nextModelConfig.puppetApi !== undefined && !isValidModelProtocol(nextModelConfig.puppetApi)) {
      delete nextModelConfig.puppetApi;
    }
    if (nextModelConfig.fallbackApi !== undefined && !isValidModelProtocol(nextModelConfig.fallbackApi)) {
      delete nextModelConfig.fallbackApi;
    }
    camp.modelConfig = nextModelConfig;

    if (applyToAllAgents) {
      const mappedMode =
        camp.modelConfig.agentMode === 'magpie_live'
          ? 'openai_live'
          : camp.modelConfig.agentMode === 'pi_cli_live'
            ? 'pi_cli_live'
            : camp.modelConfig.agentMode === 'acp_live'
              ? 'acp_live'
              : 'demo';
      const effectiveModelLabel =
        mappedMode === 'acp_live'
          ? camp.modelConfig.acpModel || camp.modelConfig.acpCommand || 'omp'
          : camp.modelConfig.agentModel;
      camp.agents = camp.agents.map((a) =>
        a.kind === 'human_pl'
          ? a
          : {
              ...a,
              model: `${mappedMode} · ${effectiveModelLabel}`,
              llmConfig: {
                ...a.llmConfig,
                mode: mappedMode,
                api: camp.modelConfig.agentApi,
                baseUrl: camp.modelConfig.agentBaseUrl,
                apiKey: camp.modelConfig.agentApiKey,
                model:
                  mappedMode === 'acp_live'
                    ? camp.modelConfig.acpModel || ''
                    : camp.modelConfig.agentModel,
                ...(mappedMode === 'acp_live'
                  ? {
                      ...(camp.modelConfig.acpCommand ? { acpCommand: camp.modelConfig.acpCommand } : {}),
                      ...(camp.modelConfig.acpArgs ? { acpArgs: [...camp.modelConfig.acpArgs] } : {}),
                      ...(camp.modelConfig.acpModeId ? { acpModeId: camp.modelConfig.acpModeId } : {}),
                    }
                  : {}),
              },
            }
      );
    }
    if (applyToAllPuppets) {
      const isPuppetAcp = camp.modelConfig.puppetRunMode === 'acp';
      const effectivePuppetAcpLabel =
        camp.modelConfig.puppetAcpModel ||
        camp.modelConfig.puppetAcpCommand ||
        camp.modelConfig.acpCommand ||
        'omp';
      camp.puppets = camp.puppets.map((p) => ({
        ...p,
        modelLabel: isPuppetAcp
          ? `ACP · ${effectivePuppetAcpLabel}`
          : camp.modelConfig.puppetLiveEnabled
            ? `Live · ${camp.modelConfig.puppetModel}`
            : camp.modelConfig.puppetModel,
        llmConfig: {
          ...p.llmConfig,
          liveEnabled: camp.modelConfig.puppetLiveEnabled,
          ...(camp.modelConfig.puppetRunMode ? { runMode: camp.modelConfig.puppetRunMode } : {}),
          ...(isPuppetAcp
            ? {
                ...(camp.modelConfig.puppetAcpCommand
                  ? { acpCommand: camp.modelConfig.puppetAcpCommand }
                  : {}),
                ...(camp.modelConfig.puppetAcpArgs
                  ? { acpArgs: [...camp.modelConfig.puppetAcpArgs] }
                  : {}),
                ...(camp.modelConfig.puppetAcpModeId
                  ? { acpModeId: camp.modelConfig.puppetAcpModeId }
                  : {}),
              }
            : {}),
          api: camp.modelConfig.puppetApi,
          baseUrl: camp.modelConfig.puppetBaseUrl,
          apiKey: camp.modelConfig.puppetApiKey,
          model: isPuppetAcp
            ? camp.modelConfig.puppetAcpModel || ''
            : camp.modelConfig.puppetModel,
        },
      }));
    }
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      campaign: projectCampaignForRole(camp, viewerRole),
      storage: store.getStorageSummary(),
    });
  }

  // ---- Project Settings (maxAutonomousTurns, humanControlMode, diceRuleset etc.) ----
  if (req.method === 'PATCH' && pathname === '/api/project/settings') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      maxAutonomousTurns?: number;
      humanControlMode?: PuppetControlMode;
      diceRuleset?: 'graded_8tier' | 'coc7_classic' | 'pf2e_4tier';
    };
    const camp = store.load();
    if (typeof body.maxAutonomousTurns === 'number' && Number.isFinite(body.maxAutonomousTurns)) {
      camp.maxAutonomousTurns = Math.max(1, Math.min(8, Math.round(body.maxAutonomousTurns)));
    }
    if (
      body.diceRuleset === 'graded_8tier' ||
      body.diceRuleset === 'coc7_classic' ||
      body.diceRuleset === 'pf2e_4tier'
    ) {
      camp.diceRuleset = body.diceRuleset;
    }
    if (
      body.humanControlMode === 'director' ||
      body.humanControlMode === 'manual' ||
      body.humanControlMode === 'auto'
    ) {
      camp.humanControlMode = body.humanControlMode;
      const human = getHumanAgent(camp);
      if (human) {
        human.status =
          body.humanControlMode === 'manual'
            ? '在线 · 亲演模式'
            : body.humanControlMode === 'auto'
              ? '在线 · 托演模式'
              : '在线 · 导演模式';
      }
    }
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      campaign: projectCampaignForRole(camp, viewerRole),
      storage: store.getStorageSummary(),
    });
  }

  // ---- Scene Backdrop (image from asset library + blur/opacity + foreground transparency) ----
  if (req.method === 'PATCH' && pathname === '/api/campaign/backdrop') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角无法修改工作台场景背景' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json().catch(() => ({}))) as SceneBackdropPatch;
    const camp = store.load();
    const updatedBy = viewerRole === 'human_kp' ? 'human_kp' : 'human_pl';
    const result = applySceneBackdropUpdate(camp, store, body, updatedBy);
    if (!result.ok) {
      return jsonResponse({ error: result.error }, result.status);
    }
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      campaign: projectCampaignForRole(camp, viewerRole),
      sceneBackdrop: result.sceneBackdrop,
    });
  }

  // ---- Per-Viewer UI Preferences (<project-dir>/ui-preferences.json, excluded from checkpoints) ----
  if (pathname === '/api/ui/preferences') {
    const store = ctx.projects.getStore();
    const prefRole = parseViewerRole(
      req.headers.get('x-tttrpge-role') || url.searchParams.get('role')
    );
    if (req.method === 'GET') {
      const preferences = loadUiPreferencesForRole(store.getProjectDir(), prefRole);
      return jsonResponse({ preferences });
    }
    if (req.method === 'PUT') {
      const rawBody = (await req.json().catch(() => ({}))) as {
        preferences?: unknown;
      };
      const payload =
        rawBody && typeof rawBody === 'object' && 'preferences' in rawBody
          ? rawBody.preferences
          : rawBody;
      const preferences = saveUiPreferencesForRole(store.getProjectDir(), prefRole, payload);
      return jsonResponse({ preferences });
    }
  }

  // ---- Checkpoints ----
  if (req.method === 'POST' && pathname === '/api/checkpoints') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { label?: string };
    const camp = store.load();
    const created = store.saveCheckpoint(
      camp,
      body.label?.trim() || `${camp.currentLocation} · ${camp.currentTime}`
    );
    return jsonResponse({ checkpoint: created, checkpoints: store.listCheckpoints() });
  }

  const restoreMatch = pathname.match(/^\/api\/checkpoints\/([^/]+)\/restore$/);
  if (req.method === 'POST' && restoreMatch) {
    const store = ctx.projects.getStore();
    const campBefore = store.load();
    ctx.piHub.disposeProject(campBefore.id);
    ctx.piPuppetHub.disposeProject(campBefore.id);
    await ctx.acpHub?.resetProjectSessions(campBefore.id, store.getProjectDir());
    const restored = store.restoreCheckpoint(restoreMatch[1]);
    if (!restored) return jsonResponse({ error: '存档点不存在' }, 404);
    ctx.worldBox?.onProjectCheckpointRestored(restored.id);
    ctx.campaignDirector.rehydrateProject(restored.id, restored);
    const hydratedCamp = store.load();
    const worldBoxView = ctx.worldBox?.getView(hydratedCamp.id, viewerRole);
    const campWithWorld = worldBoxView ? { ...hydratedCamp, worldBox: worldBoxView } : hydratedCamp;
    ctx.realtime.broadcastCampaign(hydratedCamp);
    return jsonResponse({
      campaign: projectCampaignForRole(campWithWorld, viewerRole),
      checkpoints: store.listCheckpoints(),
    });
  }

  if (req.method === 'GET' && pathname === '/api/export') {
    const store = ctx.projects.getStore();
    const format = (url.searchParams.get('format') || 'novel') as ExportFormat;
    const valid: ExportFormat[] = ['novel', 'screenplay', 'full_md', 'json'];
    const chosen = valid.includes(format) ? format : 'novel';
    const camp = store.load();
    const exported = exportCampaignLog(camp, chosen, viewerRole);
    if (url.searchParams.get('download') === '1') {
      return new Response(exported.content, {
        headers: {
          'Content-Type': exported.mime,
          'Content-Disposition': `attachment; filename="${exported.filename}"`,
          'Access-Control-Allow-Origin': '*',
        },
      });
    }
    return jsonResponse(exported);
  }

  return null;
}
