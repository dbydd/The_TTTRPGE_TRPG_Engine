import fs from 'node:fs';
import path from 'node:path';
import {
  listPuppetContextFiles,
  saveAgentEditableFile,
  savePuppetEditableFile,
} from '../engine/contextFiles';
import { callSingleTurnCompletion } from '../engine/llmParams';
import { applySelfMutation, buildDemoSelfMutation } from '../engine/piAgentRuntime';
import { isValidModelProtocol, resolveModelProtocol } from '../engine/providerProtocol';
import {
  mapSillyTavernToPuppet,
  parseSillyTavernPngCard,
  parseSillyTavernWorldInfo,
} from '../engine/sillytavern';
import { jsonResponse, safeExtFromMime } from '../http/responses';
import {
  buildDefaultAvatarSvg,
  getKpAgent,
  nowLabel,
  type ServerContext,
} from '../services/context';
import { parseViewerRole, projectCampaignForRole } from '../services/visibilityProjection';
import type {
  AgentLLMConfig,
  AssetCategory,
  AssetItem,
  McpServerConfigItem,
  PiAgentProfile,
  PuppetCard,
  PuppetLLMConfig,
} from '../types';

export async function handleEntityRoutes(
  req: Request,
  url: URL,
  ctx: ServerContext
): Promise<Response | null> {
  const { pathname } = url;
  const viewerRole = parseViewerRole(
    url.searchParams.get('role') || req.headers.get('x-tttrpge-role')
  );

  // ---- Add New AI Player / Add New Puppet Dynamically ----
  if (req.method === 'POST' && pathname === '/api/agents') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      name: string;
      archetype?: string;
      titleBadge?: string;
      boundPuppetId?: string;
      avatarUrl?: string;
    };
    const camp = store.load();
    const id = `pl-${Date.now().toString(36)}`;
    const boundPuppet = camp.puppets.find((p) => p.id === body.boundPuppetId);
    const newAgent: PiAgentProfile = {
      id,
      name: body.name.trim() || '新玩家',
      kind: 'ai_pl',
      avatarUrl:
        body.avatarUrl ||
        camp.assets[0]?.url ||
        buildDefaultAvatarSvg(body.name?.trim() || 'AI', '#57bc85'),
      bio: body.archetype || '新加入本局的自主 AI 玩家。',
      titleBadge: body.titleBadge?.trim() || '新晋玩家',
      accentColor: '#57bc85',
      diceColor: '松针绿',
      boundPuppetId: boundPuppet?.id || '',
      boundPuppetName: boundPuppet?.name || '暂未绑定人偶',
      archetype: body.archetype?.trim() || '自由探索型玩家',
      model: `openai_live · ${camp.modelConfig.agentModel}`,
      llmConfig: {
        mode: camp.modelConfig.agentMode === 'pi_cli_live' ? 'pi_cli_live' : 'openai_live',
        ...(camp.modelConfig.agentApi ? { api: camp.modelConfig.agentApi } : {}),
        baseUrl: camp.modelConfig.agentBaseUrl,
        apiKey: camp.modelConfig.agentApiKey,
        model: camp.modelConfig.agentModel,
        temperature: 0.78,
      },
      allowSelfEdit: true,
      selfEditLogs: [],
      status: '在线 · 待命',
      sessionCheckpoint: 'init',
      plugins: ['pi-durable-sqlite', 'workspace-fs'],
      workspaceFiles: [
        {
          path: 'workspace/notes.md',
          content: `# ${body.name.trim() || '新玩家'} 的私有笔记\n- 刚加入跑团项目《${camp.title}》。`,
        },
      ],
    };
    camp.agents.push(newAgent);
    // Automatically add new player into main channel
    const mainCh = camp.channels.find((c) => c.kind === 'main');
    if (mainCh && !mainCh.memberIds.includes(id)) {
      mainCh.memberIds.push(id);
    }
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ agent: newAgent, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/puppets') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      name: string;
      roleType?: 'pc' | 'npc';
      titleLine?: string;
      description?: string;
      personality?: string;
      ownerPlayerId?: string;
      avatarUrl?: string;
    };
    const camp = store.load();
    const id = `puppet-${Date.now().toString(36)}`;
    const owner = camp.agents.find((a) => a.id === body.ownerPlayerId) || getKpAgent(camp);
    const avatar =
      body.avatarUrl ||
      camp.assets[0]?.url ||
      buildDefaultAvatarSvg(body.name?.trim() || 'PC', '#44b5ad');
    const defaultOutfitId = `outfit-${id}-default`;

    const newPuppet: PuppetCard = {
      id,
      name: body.name.trim() || '新角色',
      roleType: body.roleType || 'npc',
      ownerPlayerId: owner?.id || 'kp-core',
      ownerDisplayName: owner?.name || 'KP',
      modelLabel: `Live · ${camp.modelConfig.puppetModel}`,
      llmConfig: {
        liveEnabled: camp.modelConfig.puppetLiveEnabled,
        ...(camp.modelConfig.puppetApi ? { api: camp.modelConfig.puppetApi } : {}),
        baseUrl: camp.modelConfig.puppetBaseUrl,
        apiKey: camp.modelConfig.puppetApiKey,
        model: camp.modelConfig.puppetModel,
        temperature: 0.8,
      },
      titleLine: body.titleLine?.trim() || '自定义角色人偶',
      avatarUrl: avatar,
      activeOutfitId: defaultOutfitId,
      outfits: [
        {
          id: defaultOutfitId,
          name: '默认造型',
          description: '初始角色造型。',
          avatarUrl: avatar,
          visualPromptNote: body.description?.slice(0, 60) || '初始常服造型。',
          unlocked: true,
        },
      ],
      description: body.description?.trim() || '可在角色档案中进一步完善外貌与背景。',
      personality: body.personality?.trim() || '鲜明、自然。',
      scenario: `出现在「${camp.currentLocation}」。`,
      actingContract: '第三人称限知视角，纯文学描写，严禁 OOC。',
      knowledgeScope: ['角色个人视角与在场见闻'],
      stateProjection: {
        hp: 10,
        hpMax: 10,
        cognition: 80,
        cognitionMax: 100,
        condition: '状态平稳',
        inventory: ['随身物品'],
      },
    };
    camp.puppets.push(newPuppet);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ puppet: newPuppet, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const puppetCtxMatch = pathname.match(/^\/api\/puppets\/([^/]+)\/context-files$/);
  if (puppetCtxMatch) {
    const store = ctx.projects.getStore();
    const puppetId = decodeURIComponent(puppetCtxMatch[1]);
    const camp = store.load();
    const puppet = camp.puppets.find((p) => p.id === puppetId);
    if (!puppet) return jsonResponse({ error: '未找到角色人偶' }, 404);

    if (req.method === 'GET') {
      const files = listPuppetContextFiles(store.getProjectDir(), puppet, camp);
      return jsonResponse({ puppetId: puppet.id, puppetName: puppet.name, contextFiles: files });
    }

    if (req.method === 'PUT') {
      const body = (await req.json()) as { path: string; content: string };
      const saved = savePuppetEditableFile({
        projectDir: store.getProjectDir(),
        camp,
        puppet,
        relPath: body.path || '',
        content: typeof body.content === 'string' ? body.content : '',
      });
      if (!saved.ok) return jsonResponse({ error: saved.error }, 400);
      if (saved.scope === 'all_puppets') {
        ctx.piPuppetHub.disposeProject(camp.id);
      } else {
        ctx.piPuppetHub.disposePuppet(camp.id, puppet.id);
      }
      const files = listPuppetContextFiles(store.getProjectDir(), puppet, camp);
      return jsonResponse({
        savedPath: saved.savedRelPath,
        scope: saved.scope,
        contextFiles: files,
      });
    }
  }

  // ---- Pi Process Observatory ----
  const agentPiInspectMatch = pathname.match(/^\/api\/agents\/([^/]+)\/pi-inspect$/);
  if (req.method === 'GET' && agentPiInspectMatch) {
    const store = ctx.projects.getStore();
    const agentId = decodeURIComponent(agentPiInspectMatch[1]);
    const effectiveViewerRole = parseViewerRole(
      url.searchParams.get('viewerRole') ||
        url.searchParams.get('role') ||
        req.headers.get('x-tttrpge-role')
    );
    const limitParam = url.searchParams.get('limit');
    const parsedLimit = limitParam ? Number(limitParam) : undefined;
    const inspection = ctx.piObservatory.inspectAgent(
      store.projectId,
      agentId,
      effectiveViewerRole,
      parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : undefined
    );
    if (!inspection) return jsonResponse({ error: '未找到玩家实例' }, 404);
    return jsonResponse(inspection);
  }

  // ---- Per-Agent Config, Workspace & Self-Modify ----
  const agentCfgMatch = pathname.match(/^\/api\/agents\/([^/]+)\/config$/);
  if (req.method === 'PATCH' && agentCfgMatch) {
    const store = ctx.projects.getStore();
    const agentId = agentCfgMatch[1];
    const body = (await req.json()) as {
      llmConfig?: Partial<AgentLLMConfig>;
      allowSelfEdit?: boolean;
      plugins?: string[];
      boundPuppetId?: string;
      codemodeEnabled?: boolean | null;
      mcpServers?: Record<string, McpServerConfigItem>;
    };
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    if (body.llmConfig) {
      agent.llmConfig = { ...agent.llmConfig, ...body.llmConfig };
      if (agent.llmConfig.api !== undefined && !isValidModelProtocol(agent.llmConfig.api)) {
        delete agent.llmConfig.api;
      }
      if (
        agent.llmConfig.fallbackApi !== undefined &&
        !isValidModelProtocol(agent.llmConfig.fallbackApi)
      ) {
        delete agent.llmConfig.fallbackApi;
      }
      agent.model = `${agent.llmConfig.mode} · ${agent.llmConfig.model}`;
    }
    if (typeof body.allowSelfEdit === 'boolean') agent.allowSelfEdit = body.allowSelfEdit;
    if (Array.isArray(body.plugins)) agent.plugins = body.plugins;
    if (body.codemodeEnabled === null) {
      delete agent.codemodeEnabled;
    } else if (typeof body.codemodeEnabled === 'boolean') {
      agent.codemodeEnabled = body.codemodeEnabled;
    }
    if (body.mcpServers && typeof body.mcpServers === 'object' && !Array.isArray(body.mcpServers)) {
      agent.mcpServers = body.mcpServers;
    }
    if (typeof body.boundPuppetId === 'string') {
      agent.boundPuppetId = body.boundPuppetId;
      const p = camp.puppets.find((x) => x.id === body.boundPuppetId);
      agent.boundPuppetName = p ? p.name : '未绑定';
    }
    store.save(camp);
    ctx.piHub.disposeAgent(camp.id, agentId);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const agentWsMatch = pathname.match(/^\/api\/agents\/([^/]+)\/workspace$/);
  if (req.method === 'PUT' && agentWsMatch) {
    const store = ctx.projects.getStore();
    const agentId = decodeURIComponent(agentWsMatch[1]);
    const body = (await req.json()) as { path: string; content: string };
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    if (viewerRole !== 'human_kp' && agent.kind === 'kp') {
      return jsonResponse({ error: '当前非 KP 视角，无权修改 KP 工作区或提示词文件' }, 403);
    }
    const saved = saveAgentEditableFile({
      projectDir: store.getProjectDir(),
      camp,
      agent,
      relPath: body.path || '',
      content: typeof body.content === 'string' ? body.content : '',
    });
    if (!saved.ok) return jsonResponse({ error: saved.error }, 400);

    if (saved.scope === 'all_agents') {
      ctx.piHub.disposeProject(camp.id);
    } else if (saved.scope === 'agent') {
      ctx.piHub.disposeAgent(camp.id, agent.id);
    } else {
      store.save(camp);
    }
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      campaign: projectCampaignForRole(store.load(), viewerRole),
      savedPath: saved.savedRelPath,
      scope: saved.scope,
    });
  }

  const agentSelfMatch = pathname.match(/^\/api\/agents\/([^/]+)\/self-modify$/);
  if (req.method === 'POST' && agentSelfMatch) {
    const store = ctx.projects.getStore();
    const agentId = agentSelfMatch[1];
    const body = (await req.json().catch(() => ({}))) as { prompt?: string };
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    if (!agent.allowSelfEdit) return jsonResponse({ error: '该玩家未开启自主修改权限' }, 403);

    const wsDir = store.getAgentWorkspaceDir(agent.id);
    ctx.realtime.broadcastAgentActivity(camp, agent.id, 'tool_calling', '正在自主改写...', [
      { label: `校验自主改写权限（allowSelfEdit=true）`, done: true },
      { label: `读取 players/${agent.id}/profile.json 与工作区`, done: true },
      { label: `生成新头衔、签名与追加推理笔记`, done: false },
    ]);
    const toolTrace: Array<{ tool: string; summary: string }> = [];
    let mutation = buildDemoSelfMutation(agent, camp, body.prompt);

    if (
      agent.llmConfig.mode === 'openai_live' &&
      agent.llmConfig.baseUrl &&
      agent.llmConfig.model
    ) {
      const api = resolveModelProtocol(
        agent.llmConfig.api,
        agent.llmConfig.baseUrl,
        camp.modelConfig.providers,
        camp.modelConfig.agentApi
      );
      const completion = await callSingleTurnCompletion({
        api,
        baseUrl: agent.llmConfig.baseUrl,
        apiKey: agent.llmConfig.apiKey || '',
        model: agent.llmConfig.model,
        systemPrompt: `你是跑团玩家「${agent.name}」（${agent.archetype}），当前在跑《${camp.title}》。请输出严格 JSON，自主修改你的桌边头衔(titleBadge)、个性签名(bio)以及要追加到工作区笔记的一段新推理(noteText)。格式：{"titleBadge":"...","bio":"...","noteText":"..."}`,
        userPrompt: body.prompt || '结合最新剧情，自主更新你的名片和线索笔记。',
        temperature: 0.85,
        knobs: agent.llmConfig,
        defaultMaxTokens: 400,
        timeoutMs: 90000,
      });
      if (completion.ok && completion.text) {
        try {
          const jsonMatch = completion.text.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]) as {
              titleBadge?: string;
              bio?: string;
              noteText?: string;
            };
            mutation = {
              ...mutation,
              ...(parsed.titleBadge ? { titleBadge: parsed.titleBadge } : {}),
              ...(parsed.bio ? { bio: parsed.bio } : {}),
              ...(parsed.noteText
                ? {
                    workspaceAppend: {
                      path: agent.workspaceFiles[0]?.path || 'workspace/self_notes.md',
                      content: `## [${nowLabel()}] 自主推理笔记\n${parsed.noteText}`,
                    },
                  }
                : {}),
            };
          }
        } catch {
          // keep fallback mutation
        }
      }
    }

    applySelfMutation(agent, wsDir, mutation, toolTrace);
    agent.activityState = 'idle';
    agent.activitySteps = undefined;
    agent.activityStartedAt = undefined;
    camp.tableMessages.push({
      id: `ooc-self-${Date.now()}`,
      channel: 'main',
      authorId: agent.id,
      authorName: agent.name,
      authorAvatarUrl: agent.avatarUrl,
      authorKind: agent.kind === 'kp' ? 'kp' : 'ai_pl',
      roleHint: '自主改写个人数据',
      timestamp: nowLabel(),
      toolTrace,
      body: `我刚自己更新了工作区笔记，顺便把桌边头衔改成了「${agent.titleBadge}」，点我头像即可查看最新文件与名片。`,
    });
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ agent, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  // ---- Per-Puppet Config & Wardrobe ----
  const puppetCfgMatch = pathname.match(/^\/api\/puppets\/([^/]+)\/config$/);
  if (req.method === 'PATCH' && puppetCfgMatch) {
    const store = ctx.projects.getStore();
    const puppetId = puppetCfgMatch[1];
    const body = (await req.json()) as {
      description?: string;
      personality?: string;
      actingContract?: string;
      titleLine?: string;
      hp?: number;
      cognition?: number;
      condition?: string;
      inventory?: string[];
      llmConfig?: Partial<PuppetLLMConfig>;
    };
    const camp = store.load();
    const puppet = camp.puppets.find((p) => p.id === puppetId);
    if (!puppet) return jsonResponse({ error: '未找到人偶' }, 404);
    if (typeof body.description === 'string') puppet.description = body.description;
    if (typeof body.personality === 'string') puppet.personality = body.personality;
    if (typeof body.actingContract === 'string') puppet.actingContract = body.actingContract;
    if (typeof body.titleLine === 'string') puppet.titleLine = body.titleLine;
    if (typeof body.hp === 'number') puppet.stateProjection.hp = body.hp;
    if (typeof body.cognition === 'number') puppet.stateProjection.cognition = body.cognition;
    if (typeof body.condition === 'string') puppet.stateProjection.condition = body.condition;
    if (Array.isArray(body.inventory)) puppet.stateProjection.inventory = body.inventory;
    if (body.llmConfig) {
      puppet.llmConfig = { ...puppet.llmConfig, ...body.llmConfig };
      if (puppet.llmConfig.api !== undefined && !isValidModelProtocol(puppet.llmConfig.api)) {
        delete puppet.llmConfig.api;
      }
      puppet.modelLabel = puppet.llmConfig.liveEnabled
        ? `Live · ${puppet.llmConfig.model}`
        : puppet.llmConfig.model;
    }
    if (
      body.llmConfig ||
      typeof body.description === 'string' ||
      typeof body.personality === 'string' ||
      typeof body.actingContract === 'string'
    ) {
      ctx.piPuppetHub.disposePuppet(camp.id, puppet.id);
    }
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const outfitMatch = pathname.match(/^\/api\/puppets\/([^/]+)\/outfit$/);
  if (req.method === 'PATCH' && outfitMatch) {
    const store = ctx.projects.getStore();
    const puppetId = outfitMatch[1];
    const body = (await req.json()) as {
      outfitId?: string;
      newOutfit?: { name: string; description: string; avatarUrl: string; visualPromptNote: string };
    };
    const camp = store.load();
    const puppet = camp.puppets.find((p) => p.id === puppetId);
    if (!puppet) return jsonResponse({ error: '未找到人偶' }, 404);
    const kpAgent = getKpAgent(camp);

    if (body.newOutfit) {
      const oid = `outfit-${Date.now().toString(36)}`;
      puppet.outfits.push({
        id: oid,
        name: body.newOutfit.name,
        description: body.newOutfit.description,
        avatarUrl: body.newOutfit.avatarUrl,
        visualPromptNote: body.newOutfit.visualPromptNote || body.newOutfit.description,
        unlocked: true,
      });
      puppet.activeOutfitId = oid;
      puppet.avatarUrl = body.newOutfit.avatarUrl;
    } else if (body.outfitId) {
      const targetOutfit = puppet.outfits.find((o) => o.id === body.outfitId);
      if (!targetOutfit) return jsonResponse({ error: '未找到该服装造型' }, 404);
      puppet.activeOutfitId = targetOutfit.id;
      puppet.avatarUrl = targetOutfit.avatarUrl;

      camp.tableMessages.push({
        id: `ooc-outfit-${Date.now()}`,
        channel: 'main',
        authorId: kpAgent?.id || 'kp-core',
        authorName: kpAgent?.name || 'KP',
        authorAvatarUrl: kpAgent?.avatarUrl,
        authorKind: 'kp',
        roleHint: '剧情换装同步',
        timestamp: nowLabel(),
        body: `人偶「${puppet.name}」已切换当前服装为【${targetOutfit.name}】，后续舞台演出 Prompt 与短剧导出将自动带入该造型细节。`,
        toolTrace: [{ tool: 'puppet_change_outfit', summary: `${puppet.name} -> ${targetOutfit.name}` }],
      });
    }

    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const puppetVisualMatch = pathname.match(/^\/api\/puppets\/([^/]+)\/visuals$/);
  if (req.method === 'PATCH' && puppetVisualMatch) {
    const store = ctx.projects.getStore();
    const puppetId = puppetVisualMatch[1];
    const body = (await req.json()) as { avatarUrl?: string; turnaroundUrl?: string };
    const camp = store.load();
    const puppet = camp.puppets.find((p) => p.id === puppetId);
    if (!puppet) return jsonResponse({ error: '未找到人偶' }, 404);
    if (body.avatarUrl) puppet.avatarUrl = body.avatarUrl;
    if (body.turnaroundUrl) puppet.turnaroundUrl = body.turnaroundUrl;
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const agentProfileMatch = pathname.match(/^\/api\/agents\/([^/]+)\/profile$/);
  if (req.method === 'PATCH' && agentProfileMatch) {
    const store = ctx.projects.getStore();
    const agentId = agentProfileMatch[1];
    const body = (await req.json()) as {
      name?: string;
      bio?: string;
      titleBadge?: string;
      avatarUrl?: string;
      accentColor?: string;
      diceColor?: string;
      archetype?: string;
    };
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    if (body.name?.trim()) agent.name = body.name.trim();
    if (typeof body.bio === 'string') agent.bio = body.bio;
    if (typeof body.titleBadge === 'string') agent.titleBadge = body.titleBadge;
    if (body.avatarUrl) agent.avatarUrl = body.avatarUrl;
    if (body.accentColor) agent.accentColor = body.accentColor;
    if (body.diceColor) agent.diceColor = body.diceColor;
    if (typeof body.archetype === 'string') agent.archetype = body.archetype;

    if (body.avatarUrl) {
      camp.tableMessages = camp.tableMessages.map((m) =>
        m.authorId === agentId ? { ...m, authorAvatarUrl: body.avatarUrl } : m
      );
    }
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  // ---- Assets & SillyTavern Imports ----
  if (req.method === 'POST' && pathname === '/api/assets/upload') {
    const store = ctx.projects.getStore();
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) return jsonResponse({ error: '请提供图片文件' }, 400);
    const name = String(form.get('name') || file.name.replace(/\.[^.]+$/, '') || '未命名素材');
    const category = String(form.get('category') || 'puppet_avatar') as AssetCategory;
    const description = String(form.get('description') || '');
    const tagsRaw = String(form.get('tags') || '');

    const ext = safeExtFromMime(file.type, file.name);
    const fileName = `asset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}${ext}`;
    fs.writeFileSync(
      path.join(store.getUploadsDir(), fileName),
      new Uint8Array(await file.arrayBuffer())
    );

    const newAsset: AssetItem = {
      id: `asset-${Date.now().toString(36)}`,
      name,
      category,
      url: `/assets/uploads/${fileName}`,
      tags: tagsRaw
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
      description,
      createdAt: new Date().toISOString(),
    };
    const camp = store.load();
    camp.assets.unshift(newAsset);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ asset: newAsset, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/puppets/import-card') {
    const store = ctx.projects.getStore();
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return jsonResponse({ error: '请上传 SillyTavern PNG 或 JSON 角色卡' }, 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let parsed: Record<string, unknown>;
    let avatarUrl = buildDefaultAvatarSvg('NP', '#dfa12b');

    if (file.name.toLowerCase().endsWith('.json') || file.type.includes('json')) {
      parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    } else {
      parsed = parseSillyTavernPngCard(bytes);
      const cardImgName = `st_card_${Date.now().toString(36)}.png`;
      fs.writeFileSync(path.join(store.getUploadsDir(), cardImgName), bytes);
      avatarUrl = `/assets/uploads/${cardImgName}`;
    }

    const { puppet, embeddedLore } = mapSillyTavernToPuppet(parsed, avatarUrl);
    const camp = store.load();
    puppet.llmConfig = {
      liveEnabled: camp.modelConfig.puppetLiveEnabled,
      ...(camp.modelConfig.puppetApi ? { api: camp.modelConfig.puppetApi } : {}),
      baseUrl: camp.modelConfig.puppetBaseUrl,
      apiKey: camp.modelConfig.puppetApiKey,
      model: camp.modelConfig.puppetModel,
      temperature: 0.8,
    };
    camp.puppets.push(puppet);
    if (embeddedLore.length > 0) camp.lore.push(...embeddedLore);
    camp.assets.unshift({
      id: `asset-st-${Date.now().toString(36)}`,
      name: `${puppet.name} · 酒馆导入卡面`,
      category: 'puppet_avatar',
      url: avatarUrl,
      tags: ['SillyTavern', puppet.name],
      boundEntityId: puppet.id,
      description: '从 SillyTavern V2/V3 角色卡解析导入',
      createdAt: new Date().toISOString(),
    });
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      puppet,
      embeddedLoreCount: embeddedLore.length,
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  if (req.method === 'POST' && pathname === '/api/lore/import') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      worldInfo: Record<string, unknown>;
      layer?: 'L1_public' | 'L2_discovered' | 'L4_kp_secret';
    };
    const imported = parseSillyTavernWorldInfo(body.worldInfo, body.layer || 'L1_public');
    const camp = store.load();
    camp.lore.push(...imported);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      importedCount: imported.length,
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  // ---- Rules / Zones / Quests / Widgets ----
  if (req.method === 'PATCH' && pathname === '/api/rules/toggle') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { ruleId: string };
    const camp = store.load();
    camp.rules = camp.rules.map((r) => (r.id === body.ruleId ? { ...r, flagged: !r.flagged } : r));
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/zones/move') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { zoneId: string };
    const camp = store.load();
    const zone = camp.zones.find((z) => z.id === body.zoneId);
    if (!zone) return jsonResponse({ error: '未找到区域' }, 404);
    camp.zones = camp.zones.map((z) => ({
      ...z,
      status: z.id === zone.id ? 'current' : z.status === 'current' ? 'explored' : z.status,
    }));
    camp.currentLocation = zone.name.replace('（当前位置）', '');
    camp.bridgeLogs.unshift({
      id: `blog-${Date.now()}`,
      time: nowLabel(),
      direction: 'widget_to_host',
      summary: `迷雾地图回传移动意图：${camp.currentLocation}`,
    });
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'PATCH' && pathname === '/api/quests/toggle') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { questId: string; objectiveId: string };
    const camp = store.load();
    camp.quests = camp.quests.map((q) => {
      if (q.id !== body.questId) return q;
      const objectives = q.objectives.map((o) =>
        o.id === body.objectiveId ? { ...o, done: !o.done } : o
      );
      return {
        ...q,
        objectives,
        status: objectives.every((o) => o.done) ? 'completed' : 'active',
      };
    });
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/widgets/event') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      widgetId: string;
      action: string;
      payload: Record<string, unknown>;
    };
    const camp = store.load();
    const ts = nowLabel();
    const widgetMeta = camp.widgets.find((w) => w.id === body.widgetId);
    const widgetTitle = widgetMeta?.title || body.widgetId;
    camp.bridgeLogs.unshift({
      id: `blog-${Date.now()}`,
      time: ts,
      direction: 'widget_to_host',
      summary: `${widgetTitle} 触发 ${body.action}(${JSON.stringify(body.payload)})`,
    });
    const wbMsg = {
      id: `ooc-wb-${Date.now()}`,
      channel: 'main',
      authorId: 'widget-bridge',
      authorName: `组件 · ${widgetTitle}`,
      authorKind: 'system' as const,
      roleHint: 'Widget Bridge 回传',
      timestamp: ts,
      body: `【动态组件事件】组件「${widgetTitle}」(${body.widgetId}) 回传动作 \`${body.action}\`：${JSON.stringify(body.payload)}`,
      toolTrace: [{ tool: 'widget_bridge_recv', summary: `${widgetTitle} -> ${body.action}` }],
    };
    camp.tableMessages.push(wbMsg);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    // Inject widget bridge event into KP & all channel AI members' Pi sessions so they actually observe sandbox actions!
    await ctx.piHub.injectTableMessageToPeers(camp.id, wbMsg, { triggerTurn: false });
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/widgets/select') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { widgetId: string };
    const camp = store.load();
    const target = camp.widgets.find((w) => w.id === body.widgetId);
    if (!target) return jsonResponse({ error: '未找到指定沙箱组件' }, 404);
    if (camp.activeWidgetId !== target.id) {
      camp.activeWidgetId = target.id;
      camp.bridgeLogs.unshift({
        id: `blog-${Date.now()}`,
        time: nowLabel(),
        direction: 'host_to_widget',
        summary: `切换挂载沙箱组件：${target.title}`,
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
    }
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/widgets/cycle') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    if (camp.widgets.length > 0) {
      const idx = camp.widgets.findIndex((w) => w.id === camp.activeWidgetId);
      const next = camp.widgets[(idx + 1) % camp.widgets.length];
      camp.activeWidgetId = next.id;
      camp.bridgeLogs.unshift({
        id: `blog-${Date.now()}`,
        time: nowLabel(),
        direction: 'host_to_widget',
        summary: `切换挂载沙箱组件：${next.title}`,
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
    }
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  return null;
}
