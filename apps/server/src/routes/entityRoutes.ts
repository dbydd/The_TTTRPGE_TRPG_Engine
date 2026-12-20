import fs from 'node:fs';
import path from 'node:path';
import { normalizeAcpArgs } from '../acp';
import { normalizeMapBoard } from '../db/projectManager';
import {
  listPuppetContextFiles,
  saveAgentEditableFile,
  savePuppetEditableFile,
} from '../engine/contextFiles';
import { callSingleTurnCompletion } from '../engine/llmParams';
import {
  deleteLlmWikiPage,
  listLlmWikiOverview,
  readLlmWikiPage,
  writeLlmWikiPage,
} from '../engine/llmWiki';
import { applySelfMutation, buildDemoSelfMutation } from '../engine/piAgentRuntime';
import { isValidModelProtocol, resolveModelProtocol } from '../engine/providerProtocol';
import {
  exportAgentBundle,
  importAgentBundleIntoCampaign,
  listSharedAgents,
  mountSharedAgentIntoCampaign,
  publishAgentToSharedVault,
} from '../engine/sharedAgentVault';
import {
  mapSillyTavernToPuppet,
  parseSillyTavernPngCard,
  parseSillyTavernWorldInfo,
} from '../engine/sillytavern';
import {
  deleteCustomWidgetTemplate,
  findWidgetTemplate,
  listWidgetTemplateMetas,
  resolveCustomWidgetTemplatesDir,
  saveCustomWidgetTemplate,
} from '../engine/widgetTemplates';
import { jsonResponse, safeExtFromMime } from '../http/responses';
import {
  buildDefaultAvatarSvg,
  getHumanAgent,
  getHumanBoundPuppet,
  getKpAgent,
  nowLabel,
  type ServerContext,
} from '../services/context';
import { bindAgentToPuppet, UNBOUND_PUPPET_NAME } from '../services/puppetBinding';
import { parseViewerRole, projectCampaignForRole } from '../services/visibilityProjection';
import type {
  AgentExportBundle,
  AgentLLMConfig,
  AssetCategory,
  AssetItem,
  MapBoardData,
  MapPin,
  MapPinIcon,
  MapStroke,
  MapTextLabel,
  MapZone,
  McpServerConfigItem,
  PiAgentProfile,
  PuppetCard,
  PuppetLLMConfig,
  SandboxWidgetSpec,
  SharedAgentRef,
  StageEntry,
  TableMessage,
  WidgetEventTarget,
  WidgetHostDispatchEvent,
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
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return jsonResponse({ error: '请填写玩家昵称' }, 400);
    const id = `pl-${Date.now().toString(36)}`;
    const newAgentMode: AgentLLMConfig['mode'] =
      camp.modelConfig.agentMode === 'acp_live'
        ? 'acp_live'
        : camp.modelConfig.agentMode === 'pi_cli_live'
          ? 'pi_cli_live'
          : 'openai_live';
    const newAgentModelLabel =
      newAgentMode === 'acp_live'
        ? `acp_live · ${camp.modelConfig.acpModel || camp.modelConfig.acpCommand || 'omp'}`
        : `${newAgentMode} · ${camp.modelConfig.agentModel}`;
    const newAgent: PiAgentProfile = {
      id,
      name,
      kind: 'ai_pl',
      // 不再回落到 camp.assets[0]：那往往是场景图或地图，不适合作玩家头像。
      avatarUrl: body.avatarUrl || buildDefaultAvatarSvg(name, '#57bc85'),
      bio: body.archetype || '新加入本局的自主 AI 玩家。',
      titleBadge: body.titleBadge?.trim() || '新晋玩家',
      accentColor: '#57bc85',
      diceColor: '松针绿',
      boundPuppetId: '',
      boundPuppetName: UNBOUND_PUPPET_NAME,
      archetype: body.archetype?.trim() || '自由探索型玩家',
      model: newAgentModelLabel,
      llmConfig: {
        mode: newAgentMode,
        ...(newAgentMode === 'acp_live' && camp.modelConfig.acpCommand
          ? { acpCommand: camp.modelConfig.acpCommand }
          : {}),
        ...(newAgentMode === 'acp_live' && camp.modelConfig.acpArgs
          ? { acpArgs: [...camp.modelConfig.acpArgs] }
          : {}),
        ...(newAgentMode === 'acp_live' && camp.modelConfig.acpModeId
          ? { acpModeId: camp.modelConfig.acpModeId }
          : {}),
        ...(camp.modelConfig.agentApi ? { api: camp.modelConfig.agentApi } : {}),
        baseUrl: camp.modelConfig.agentBaseUrl,
        apiKey: camp.modelConfig.agentApiKey,
        model:
          newAgentMode === 'acp_live'
            ? camp.modelConfig.acpModel || ''
            : camp.modelConfig.agentModel,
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
          content: `# ${name} 的私有笔记\n- 刚加入跑团项目《${camp.title}》。`,
        },
      ],
    };
    if (body.boundPuppetId) {
      const bound = bindAgentToPuppet(camp, newAgent, body.boundPuppetId);
      if (!bound.ok) return jsonResponse({ error: bound.error }, bound.status);
      for (const releasedId of bound.releasedAgentIds) ctx.piHub.disposeAgent(camp.id, releasedId);
    }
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
    const puppetName = typeof body.name === 'string' ? body.name.trim() : '';
    if (!puppetName) return jsonResponse({ error: '请填写角色名' }, 400);
    const id = `puppet-${Date.now().toString(36)}`;
    const owner = camp.agents.find((a) => a.id === body.ownerPlayerId) || getKpAgent(camp);
    const avatar = body.avatarUrl || buildDefaultAvatarSvg(puppetName, '#44b5ad');
    const defaultOutfitId = `outfit-${id}-default`;

    const isPuppetAcp = camp.modelConfig.puppetRunMode === 'acp';
    const newPuppet: PuppetCard = {
      id,
      name: puppetName,
      roleType: body.roleType || 'npc',
      ownerPlayerId: owner?.id || 'kp-core',
      ownerDisplayName: owner?.name || 'KP',
      modelLabel: isPuppetAcp
        ? `ACP · ${camp.modelConfig.puppetAcpModel || camp.modelConfig.puppetAcpCommand || camp.modelConfig.acpCommand || 'omp'}`
        : `Live · ${camp.modelConfig.puppetModel}`,
      llmConfig: {
        liveEnabled: camp.modelConfig.puppetLiveEnabled,
        ...(camp.modelConfig.puppetRunMode ? { runMode: camp.modelConfig.puppetRunMode } : {}),
        ...(isPuppetAcp && camp.modelConfig.puppetAcpCommand
          ? { acpCommand: camp.modelConfig.puppetAcpCommand }
          : {}),
        ...(isPuppetAcp && camp.modelConfig.puppetAcpArgs
          ? { acpArgs: [...camp.modelConfig.puppetAcpArgs] }
          : {}),
        ...(isPuppetAcp && camp.modelConfig.puppetAcpModeId
          ? { acpModeId: camp.modelConfig.puppetAcpModeId }
          : {}),
        ...(camp.modelConfig.puppetApi ? { api: camp.modelConfig.puppetApi } : {}),
        baseUrl: camp.modelConfig.puppetBaseUrl,
        apiKey: camp.modelConfig.puppetApiKey,
        model: isPuppetAcp
          ? camp.modelConfig.puppetAcpModel || ''
          : camp.modelConfig.puppetModel,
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
    // 归属给一名尚无角色的玩家时，顺手建立双向绑定，免得桌边仍显示「暂未绑定人偶」。
    if (owner && owner.kind !== 'kp' && !owner.boundPuppetId) {
      bindAgentToPuppet(camp, owner, newPuppet.id);
    }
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
        for (const p of camp.puppets) {
          await ctx.acpHub?.disposeParticipant(camp.id, 'puppet', p.id, {
            clearPersistedSession: true,
            projectDir: store.getProjectDir(),
          });
        }
      } else {
        ctx.piPuppetHub.disposePuppet(camp.id, puppet.id);
        await ctx.acpHub?.disposeParticipant(camp.id, 'puppet', puppet.id, {
          clearPersistedSession: true,
          projectDir: store.getProjectDir(),
        });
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
      bashEnabled?: boolean | null;
      sharedRef?: SharedAgentRef | null;
      mcpServers?: Record<string, McpServerConfigItem>;
    };
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    if (body.llmConfig) {
      agent.llmConfig = { ...agent.llmConfig, ...body.llmConfig };
      if ('acpCommand' in body.llmConfig) {
        const clean =
          typeof body.llmConfig.acpCommand === 'string' ? body.llmConfig.acpCommand.trim() : '';
        if (clean) agent.llmConfig.acpCommand = clean;
        else delete agent.llmConfig.acpCommand;
      }
      if ('acpArgs' in body.llmConfig) {
        const parsedArgs = normalizeAcpArgs(body.llmConfig.acpArgs);
        if (parsedArgs !== undefined) agent.llmConfig.acpArgs = parsedArgs;
        else delete agent.llmConfig.acpArgs;
      }
      if ('acpModeId' in body.llmConfig) {
        const clean =
          typeof body.llmConfig.acpModeId === 'string' ? body.llmConfig.acpModeId.trim() : '';
        if (clean) agent.llmConfig.acpModeId = clean;
        else delete agent.llmConfig.acpModeId;
      }
      if (agent.llmConfig.api !== undefined && !isValidModelProtocol(agent.llmConfig.api)) {
        delete agent.llmConfig.api;
      }
      if (
        agent.llmConfig.fallbackApi !== undefined &&
        !isValidModelProtocol(agent.llmConfig.fallbackApi)
      ) {
        delete agent.llmConfig.fallbackApi;
      }
      const displayModel =
        agent.llmConfig.mode === 'acp_live'
          ? agent.llmConfig.model || agent.llmConfig.acpCommand || camp.modelConfig.acpCommand || 'omp'
          : agent.llmConfig.model;
      agent.model = `${agent.llmConfig.mode} · ${displayModel}`;
    }
    if (typeof body.allowSelfEdit === 'boolean') agent.allowSelfEdit = body.allowSelfEdit;
    if (Array.isArray(body.plugins)) agent.plugins = body.plugins;
    if (body.codemodeEnabled === null) {
      delete agent.codemodeEnabled;
    } else if (typeof body.codemodeEnabled === 'boolean') {
      agent.codemodeEnabled = body.codemodeEnabled;
    }
    if (body.bashEnabled === null) {
      delete agent.bashEnabled;
    } else if (typeof body.bashEnabled === 'boolean') {
      agent.bashEnabled = body.bashEnabled;
    }
    if (body.sharedRef === null) {
      delete agent.sharedRef;
    } else if (body.sharedRef && typeof body.sharedRef.sharedId === 'string' && body.sharedRef.sharedId.trim()) {
      agent.sharedRef = {
        ...body.sharedRef,
        sharedId: body.sharedRef.sharedId.trim(),
      };
    }
    if (body.mcpServers && typeof body.mcpServers === 'object' && !Array.isArray(body.mcpServers)) {
      agent.mcpServers = body.mcpServers;
    }
    if (typeof body.boundPuppetId === 'string') {
      const bound = bindAgentToPuppet(camp, agent, body.boundPuppetId);
      if (!bound.ok) return jsonResponse({ error: bound.error }, bound.status);
      for (const releasedId of bound.releasedAgentIds) ctx.piHub.disposeAgent(camp.id, releasedId);
    }
    store.save(camp);
    ctx.piHub.disposeAgent(camp.id, agentId);
    if (agent.kind !== 'human_pl') {
      await ctx.acpHub?.disposeParticipant(
        camp.id,
        agent.kind === 'kp' ? 'kp' : 'ai_pl',
        agentId
      );
    }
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
      await ctx.acpHub?.disposeProject(camp.id);
    } else if (saved.scope === 'agent') {
      ctx.piHub.disposeAgent(camp.id, agent.id);
      if (agent.kind !== 'human_pl') {
        await ctx.acpHub?.disposeParticipant(
          camp.id,
          agent.kind === 'kp' ? 'kp' : 'ai_pl',
          agent.id,
          { clearPersistedSession: true, projectDir: store.getProjectDir() }
        );
      }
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
      if ('runMode' in body.llmConfig) {
        if (body.llmConfig.runMode === 'acp' || body.llmConfig.runMode === 'llm_api') {
          puppet.llmConfig.runMode = body.llmConfig.runMode;
        } else {
          delete puppet.llmConfig.runMode;
        }
      }
      if ('acpCommand' in body.llmConfig) {
        const clean =
          typeof body.llmConfig.acpCommand === 'string' ? body.llmConfig.acpCommand.trim() : '';
        if (clean) puppet.llmConfig.acpCommand = clean;
        else delete puppet.llmConfig.acpCommand;
      }
      if ('acpArgs' in body.llmConfig) {
        const parsedArgs = normalizeAcpArgs(body.llmConfig.acpArgs);
        if (parsedArgs !== undefined) puppet.llmConfig.acpArgs = parsedArgs;
        else delete puppet.llmConfig.acpArgs;
      }
      if ('acpModeId' in body.llmConfig) {
        const clean =
          typeof body.llmConfig.acpModeId === 'string' ? body.llmConfig.acpModeId.trim() : '';
        if (clean) puppet.llmConfig.acpModeId = clean;
        else delete puppet.llmConfig.acpModeId;
      }
      if (puppet.llmConfig.api !== undefined && !isValidModelProtocol(puppet.llmConfig.api)) {
        delete puppet.llmConfig.api;
      }
      puppet.modelLabel =
        puppet.llmConfig.runMode === 'acp'
          ? `ACP · ${puppet.llmConfig.model || puppet.llmConfig.acpCommand || camp.modelConfig.puppetAcpCommand || camp.modelConfig.acpCommand || 'omp'}`
          : puppet.llmConfig.liveEnabled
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
      await ctx.acpHub?.disposeParticipant(camp.id, 'puppet', puppet.id);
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
    const isImportPuppetAcp = camp.modelConfig.puppetRunMode === 'acp';
    puppet.llmConfig = {
      liveEnabled: camp.modelConfig.puppetLiveEnabled,
      ...(camp.modelConfig.puppetRunMode ? { runMode: camp.modelConfig.puppetRunMode } : {}),
      ...(isImportPuppetAcp && camp.modelConfig.puppetAcpCommand
        ? { acpCommand: camp.modelConfig.puppetAcpCommand }
        : {}),
      ...(isImportPuppetAcp && camp.modelConfig.puppetAcpArgs
        ? { acpArgs: [...camp.modelConfig.puppetAcpArgs] }
        : {}),
      ...(isImportPuppetAcp && camp.modelConfig.puppetAcpModeId
        ? { acpModeId: camp.modelConfig.puppetAcpModeId }
        : {}),
      ...(camp.modelConfig.puppetApi ? { api: camp.modelConfig.puppetApi } : {}),
      baseUrl: camp.modelConfig.puppetBaseUrl,
      apiKey: camp.modelConfig.puppetApiKey,
      model: isImportPuppetAcp ? camp.modelConfig.puppetAcpModel || '' : camp.modelConfig.puppetModel,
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

  // ---- Interactive Map Board (Background, Pins, Labels, Freehand Strokes, Zones) ----
  const mapAuthor = (camp: ReturnType<ReturnType<typeof ctx.projects.getStore>['load']>) => {
    if (viewerRole === 'human_kp') {
      const kp = getKpAgent(camp);
      return { id: kp?.id || 'kp-core', name: kp?.name || 'KP', role: 'kp' as const };
    }
    const human = getHumanAgent(camp);
    return { id: human?.id || 'pl-human', name: human?.name || '你', role: 'pl' as const };
  };

  if (req.method === 'PATCH' && pathname === '/api/map/board') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可修改地图画板' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as Partial<
      Pick<MapBoardData, 'title' | 'backgroundUrl' | 'backgroundOpacity' | 'width' | 'height' | 'showGrid' | 'showZones'>
    >;
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    if (typeof body.title === 'string') board.title = body.title.trim() || board.title;
    if (typeof body.backgroundUrl === 'string') board.backgroundUrl = body.backgroundUrl.trim();
    if (typeof body.backgroundOpacity === 'number' && Number.isFinite(body.backgroundOpacity)) {
      board.backgroundOpacity = Math.max(0.1, Math.min(1, body.backgroundOpacity));
    }
    if (typeof body.width === 'number' && Number.isFinite(body.width) && body.width >= 300) {
      board.width = Math.min(4800, Math.round(body.width));
    }
    if (typeof body.height === 'number' && Number.isFinite(body.height) && body.height >= 240) {
      board.height = Math.min(3600, Math.round(body.height));
    }
    if (typeof body.showGrid === 'boolean') board.showGrid = body.showGrid;
    if (typeof body.showZones === 'boolean') board.showZones = body.showZones;
    camp.mapBoard = board;
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/map/background') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可上传地图底图' }, 403);
    }
    const store = ctx.projects.getStore();
    const formData = await req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return jsonResponse({ error: '请选择一张图片作为地图底图' }, 400);
    }
    const ext = safeExtFromMime(file.type, file.name);
    const filename = `map-bg-${Date.now().toString(36)}${ext}`;
    const uploadsDir = path.join(store.projectDir, 'assets', 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const absPath = path.join(uploadsDir, filename);
    const buf = new Uint8Array(await file.arrayBuffer());
    fs.writeFileSync(absPath, buf);
    const urlPath = `/assets/uploads/${filename}`;
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    board.backgroundUrl = urlPath;
    camp.mapBoard = board;
    camp.assets.push({
      id: `asset-map-${Date.now().toString(36)}`,
      name: `地图底图 · ${file.name.replace(/\.[^.]+$/, '') || filename}`,
      category: 'scene_bg',
      url: urlPath,
      tags: ['地图底图'],
      description: '上传至交互探索地图的背景底图',
      createdAt: new Date().toISOString(),
    });
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      backgroundUrl: urlPath,
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  if (req.method === 'POST' && pathname === '/api/map/pins') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可钉图钉' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      x: number;
      y: number;
      label: string;
      note?: string;
      tags?: string[];
      color?: string;
      icon?: MapPinIcon;
      visibility?: 'all' | 'kp_only';
      linkedZoneId?: string;
    };
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    const author = mapAuthor(camp);
    const now = new Date().toISOString();
    const pin: MapPin = {
      id: `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      x: Math.round(Number(body.x) || 0),
      y: Math.round(Number(body.y) || 0),
      label: (body.label || '标记点').trim().slice(0, 60),
      note: typeof body.note === 'string' ? body.note.trim().slice(0, 800) : '',
      tags: Array.isArray(body.tags)
        ? [...new Set(body.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 10)
        : [],
      color: typeof body.color === 'string' && body.color.trim() ? body.color.trim() : '#dfa12b',
      icon: body.icon || 'pin',
      authorId: author.id,
      authorName: author.name,
      authorRole: author.role,
      visibility: viewerRole === 'human_kp' && body.visibility === 'kp_only' ? 'kp_only' : 'all',
      linkedZoneId: body.linkedZoneId?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    };
    board.pins.push(pin);
    camp.mapBoard = board;
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ pin, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const mapPinMatch = pathname.match(/^\/api\/map\/pins\/([^/]+)$/);
  if (mapPinMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可编辑图钉' }, 403);
    }
    const pinId = decodeURIComponent(mapPinMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    const idx = board.pins.findIndex((p) => p.id === pinId);
    if (idx < 0) return jsonResponse({ error: '未找到指定图钉' }, 404);
    if (board.pins[idx].visibility === 'kp_only' && viewerRole !== 'human_kp') {
      return jsonResponse({ error: '无权操作 KP 暗钉' }, 403);
    }

    if (req.method === 'PATCH') {
      const body = (await req.json()) as Partial<
        Pick<MapPin, 'x' | 'y' | 'label' | 'note' | 'tags' | 'color' | 'icon' | 'visibility' | 'linkedZoneId'>
      >;
      const existing = board.pins[idx];
      board.pins[idx] = {
        ...existing,
        ...(typeof body.x === 'number' && Number.isFinite(body.x) ? { x: Math.round(body.x) } : {}),
        ...(typeof body.y === 'number' && Number.isFinite(body.y) ? { y: Math.round(body.y) } : {}),
        ...(typeof body.label === 'string' && body.label.trim()
          ? { label: body.label.trim().slice(0, 60) }
          : {}),
        ...(typeof body.note === 'string' ? { note: body.note.trim().slice(0, 800) } : {}),
        ...(Array.isArray(body.tags)
          ? { tags: [...new Set(body.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 10) }
          : {}),
        ...(typeof body.color === 'string' && body.color.trim() ? { color: body.color.trim() } : {}),
        ...(body.icon ? { icon: body.icon } : {}),
        ...(body.visibility && viewerRole === 'human_kp' ? { visibility: body.visibility } : {}),
        ...(body.linkedZoneId !== undefined ? { linkedZoneId: body.linkedZoneId || undefined } : {}),
        updatedAt: new Date().toISOString(),
      };
      camp.mapBoard = board;
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ pin: board.pins[idx], campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (req.method === 'DELETE') {
      board.pins.splice(idx, 1);
      camp.mapBoard = board;
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
    }
  }

  if (req.method === 'POST' && pathname === '/api/map/labels') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可贴标签' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      x: number;
      y: number;
      text: string;
      color?: string;
      fontSize?: number;
      badge?: boolean;
      visibility?: 'all' | 'kp_only';
    };
    const text = (body.text || '').trim();
    if (!text) return jsonResponse({ error: '标签内容不能为空' }, 400);
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    const author = mapAuthor(camp);
    const label: MapTextLabel = {
      id: `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      x: Math.round(Number(body.x) || 0),
      y: Math.round(Number(body.y) || 0),
      text: text.slice(0, 80),
      color: typeof body.color === 'string' && body.color.trim() ? body.color.trim() : '#dfa12b',
      fontSize:
        typeof body.fontSize === 'number' && Number.isFinite(body.fontSize)
          ? Math.max(10, Math.min(36, Math.round(body.fontSize)))
          : 14,
      badge: body.badge !== false,
      authorId: author.id,
      authorName: author.name,
      visibility: viewerRole === 'human_kp' && body.visibility === 'kp_only' ? 'kp_only' : 'all',
      createdAt: new Date().toISOString(),
    };
    board.labels.push(label);
    camp.mapBoard = board;
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ label, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const mapLabelMatch = pathname.match(/^\/api\/map\/labels\/([^/]+)$/);
  if (mapLabelMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可编辑标签' }, 403);
    }
    const labelId = decodeURIComponent(mapLabelMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    const idx = board.labels.findIndex((l) => l.id === labelId);
    if (idx < 0) return jsonResponse({ error: '未找到指定标签' }, 404);
    if (board.labels[idx].visibility === 'kp_only' && viewerRole !== 'human_kp') {
      return jsonResponse({ error: '无权操作 KP 暗标签' }, 403);
    }

    if (req.method === 'PATCH') {
      const body = (await req.json()) as Partial<
        Pick<MapTextLabel, 'x' | 'y' | 'text' | 'color' | 'fontSize' | 'badge' | 'visibility'>
      >;
      const existing = board.labels[idx];
      board.labels[idx] = {
        ...existing,
        ...(typeof body.x === 'number' && Number.isFinite(body.x) ? { x: Math.round(body.x) } : {}),
        ...(typeof body.y === 'number' && Number.isFinite(body.y) ? { y: Math.round(body.y) } : {}),
        ...(typeof body.text === 'string' && body.text.trim()
          ? { text: body.text.trim().slice(0, 80) }
          : {}),
        ...(typeof body.color === 'string' && body.color.trim() ? { color: body.color.trim() } : {}),
        ...(typeof body.fontSize === 'number' && Number.isFinite(body.fontSize)
          ? { fontSize: Math.max(10, Math.min(36, Math.round(body.fontSize))) }
          : {}),
        ...(typeof body.badge === 'boolean' ? { badge: body.badge } : {}),
        ...(body.visibility && viewerRole === 'human_kp' ? { visibility: body.visibility } : {}),
      };
      camp.mapBoard = board;
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        label: board.labels[idx],
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    }

    if (req.method === 'DELETE') {
      board.labels.splice(idx, 1);
      camp.mapBoard = board;
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
    }
  }

  if (req.method === 'POST' && pathname === '/api/map/strokes') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可绘制标注' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      points: Array<{ x: number; y: number }>;
      color?: string;
      width?: number;
      dashed?: boolean;
      label?: string;
      visibility?: 'all' | 'kp_only';
    };
    const pts = Array.isArray(body.points)
      ? body.points
          .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
          .slice(0, 600)
          .map((p) => ({ x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) }))
      : [];
    if (pts.length < 2) {
      return jsonResponse({ error: '标注路径至少需要 2 个坐标点' }, 400);
    }
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    const author = mapAuthor(camp);
    const stroke: MapStroke = {
      id: `stk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      points: pts,
      color: typeof body.color === 'string' && body.color.trim() ? body.color.trim() : '#e25c5c',
      width:
        typeof body.width === 'number' && Number.isFinite(body.width)
          ? Math.max(1, Math.min(14, Number(body.width)))
          : 3,
      dashed: Boolean(body.dashed),
      label: typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 40) : undefined,
      authorId: author.id,
      authorName: author.name,
      visibility: viewerRole === 'human_kp' && body.visibility === 'kp_only' ? 'kp_only' : 'all',
      createdAt: new Date().toISOString(),
    };
    board.strokes.push(stroke);
    camp.mapBoard = board;
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ stroke, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const mapStrokeMatch = pathname.match(/^\/api\/map\/strokes\/([^/]+)$/);
  if (req.method === 'DELETE' && mapStrokeMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可删除标注' }, 403);
    }
    const strokeId = decodeURIComponent(mapStrokeMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
    if (strokeId === 'last') {
      for (let i = board.strokes.length - 1; i >= 0; i--) {
        if (board.strokes[i].visibility === 'kp_only' && viewerRole !== 'human_kp') continue;
        board.strokes.splice(i, 1);
        break;
      }
    } else if (strokeId === 'all') {
      board.strokes =
        viewerRole === 'human_kp'
          ? []
          : board.strokes.filter((s) => s.visibility === 'kp_only');
    } else {
      const idx = board.strokes.findIndex((s) => s.id === strokeId);
      if (idx < 0) return jsonResponse({ error: '未找到指定标注笔迹' }, 404);
      if (board.strokes[idx].visibility === 'kp_only' && viewerRole !== 'human_kp') {
        return jsonResponse({ error: '无权删除 KP 暗标' }, 403);
      }
      board.strokes.splice(idx, 1);
    }
    camp.mapBoard = board;
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/map/zones') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可新建地图区域' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as Partial<MapZone>;
    const camp = store.load();
    const zone: MapZone = {
      id: `zone-${Date.now().toString(36)}`,
      name: (body.name || '新探索区域').trim().slice(0, 48),
      x: Math.round(Number(body.x) || 120),
      y: Math.round(Number(body.y) || 120),
      w: Math.max(80, Math.round(Number(body.w) || 160)),
      h: Math.max(54, Math.round(Number(body.h) || 96)),
      status:
        body.status === 'current' ||
        body.status === 'explored' ||
        body.status === 'hazard' ||
        body.status === 'fog'
          ? body.status
          : 'explored',
      summary: (body.summary || '待补充区域描述。').trim(),
      rulesHint: (body.rulesHint || '').trim(),
    };
    if (zone.status === 'current') {
      camp.zones = camp.zones.map((z) =>
        z.status === 'current' ? { ...z, status: 'explored' } : z
      );
      camp.currentLocation = zone.name.replace('（当前位置）', '').trim() || zone.name;
    }
    camp.zones.push(zone);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ zone, campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const mapZoneMatch = pathname.match(/^\/api\/map\/zones\/([^/]+)$/);
  if (mapZoneMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可修改区域' }, 403);
    }
    const zoneId = decodeURIComponent(mapZoneMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const idx = camp.zones.findIndex((z) => z.id === zoneId);
    if (idx < 0) return jsonResponse({ error: '未找到指定区域' }, 404);

    if (req.method === 'PATCH') {
      const body = (await req.json()) as Partial<MapZone>;
      const updated: MapZone = {
        ...camp.zones[idx],
        ...(typeof body.name === 'string' && body.name.trim() ? { name: body.name.trim().slice(0, 48) } : {}),
        ...(typeof body.x === 'number' && Number.isFinite(body.x) ? { x: Math.round(body.x) } : {}),
        ...(typeof body.y === 'number' && Number.isFinite(body.y) ? { y: Math.round(body.y) } : {}),
        ...(typeof body.w === 'number' && Number.isFinite(body.w) ? { w: Math.max(60, Math.round(body.w)) } : {}),
        ...(typeof body.h === 'number' && Number.isFinite(body.h) ? { h: Math.max(40, Math.round(body.h)) } : {}),
        ...(body.status === 'current' ||
        body.status === 'explored' ||
        body.status === 'hazard' ||
        body.status === 'fog'
          ? { status: body.status }
          : {}),
        ...(typeof body.summary === 'string' ? { summary: body.summary.trim() } : {}),
        ...(typeof body.rulesHint === 'string' ? { rulesHint: body.rulesHint.trim() } : {}),
      };
      if (updated.status === 'current') {
        camp.zones = camp.zones.map((z, i) =>
          i !== idx && z.status === 'current' ? { ...z, status: 'explored' } : z
        );
        camp.currentLocation = updated.name.replace('（当前位置）', '').trim() || updated.name;
      }
      camp.zones[idx] = updated;
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ zone: updated, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (req.method === 'DELETE') {
      camp.zones.splice(idx, 1);
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
    }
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

  // ---- Programmable Canvas Widgets: Preset Templates, Tab CRUD & Bidirectional Event Bus ----
  const sanitizeWidgetId = (raw: string, fallbackPrefix = 'widget'): string => {
    const slug = raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return slug || `${fallbackPrefix}-${Date.now().toString(36)}`;
  };

  if (req.method === 'GET' && (pathname === '/api/widgets/templates' || pathname === '/api/widget-templates')) {
    const store = ctx.projects.getStore();
    const camp = store.load();
    return jsonResponse({
      templates: listWidgetTemplateMetas(camp, store.getProjectDir()),
      templatesDir: resolveCustomWidgetTemplatesDir(camp, store.getProjectDir()),
    });
  }

  if (req.method === 'POST' && pathname === '/api/widget-templates') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可保存跨团组件模板' }, 403);
    }
    const store = ctx.projects.getStore();
    const camp = store.load();
    const body = (await req.json().catch(() => ({}))) as {
      widgetId?: string;
      id?: string;
      title?: string;
      description?: string;
      author?: string;
      html?: string;
    };
    const sourceWidget = body.widgetId
      ? camp.widgets.find((w) => w.id === body.widgetId)
      : undefined;
    if (body.widgetId && !sourceWidget) {
      return jsonResponse({ error: `未找到当前战役中的组件：${body.widgetId}` }, 404);
    }

    const title = body.title?.trim() || sourceWidget?.title || '';
    const html = typeof body.html === 'string' && body.html.trim() ? body.html : sourceWidget?.html || '';
    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : sourceWidget?.description;
    const author =
      typeof body.author === 'string' && body.author.trim()
        ? body.author.trim()
        : sourceWidget?.author || (viewerRole === 'human_kp' ? 'KP 收藏' : '用户收藏');

    const saved = saveCustomWidgetTemplate(
      {
        id: body.id,
        title,
        description,
        author,
        html,
      },
      camp,
      store.getProjectDir()
    );
    if (!saved.ok) {
      return jsonResponse({ error: saved.error }, saved.status);
    }
    return jsonResponse({
      template: saved.template,
      templatesDir: saved.templatesDir,
      templates: listWidgetTemplateMetas(camp, store.getProjectDir()),
    });
  }

  const delWidgetTplMatch = pathname.match(/^\/api\/widget-templates\/([^/]+)$/);
  if (req.method === 'DELETE' && delWidgetTplMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可删除组件模板' }, 403);
    }
    const store = ctx.projects.getStore();
    const camp = store.load();
    const templateId = decodeURIComponent(delWidgetTplMatch[1]);
    const deleted = deleteCustomWidgetTemplate(templateId, camp, store.getProjectDir());
    if (!deleted.ok) {
      return jsonResponse({ error: deleted.error }, deleted.status);
    }
    return jsonResponse({
      ok: true,
      deletedId: deleted.deletedId,
      templates: listWidgetTemplateMetas(camp, store.getProjectDir()),
    });
  }

  if (req.method === 'POST' && pathname === '/api/widgets/install-template') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可挂载画布模板' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      templateId: string;
      widgetId?: string;
      title?: string;
      duplicate?: boolean;
    };
    const camp = store.load();
    const tpl = findWidgetTemplate(body.templateId || '', camp, store.getProjectDir());
    if (!tpl) {
      return jsonResponse({ error: `未找到预制模板：${body.templateId || '(空)'}` }, 404);
    }
    const existingByTpl =
      !body.duplicate && !body.widgetId
        ? camp.widgets.find((w) => w.id === tpl.defaultWidgetId || w.templateId === tpl.id)
        : undefined;
    if (existingByTpl) {
      camp.activeWidgetId = existingByTpl.id;
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        widget: existingByTpl,
        alreadyInstalled: true,
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    }

    let wid = sanitizeWidgetId(body.widgetId || tpl.defaultWidgetId, tpl.defaultWidgetId);
    if (camp.widgets.some((w) => w.id === wid)) {
      wid = `${wid}-${Date.now().toString(36).slice(-4)}`;
    }
    const newWidget: SandboxWidgetSpec = {
      id: wid,
      title: body.title?.trim() || tpl.title,
      author: tpl.author,
      description: tpl.description,
      html: tpl.renderHtml(wid),
      templateId: tpl.id,
    };
    camp.widgets.push(newWidget);
    camp.activeWidgetId = newWidget.id;
    camp.bridgeLogs.unshift({
      id: `blog-tpl-${Date.now().toString(36)}`,
      time: nowLabel(),
      direction: 'host_to_widget',
      summary: `安装预制画布模板「${newWidget.title}」(${newWidget.id})`,
    });
    camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp, {
      text: `已在右侧画布注册标签页「${newWidget.title}」`,
      targetTab: 'canvas',
    });
    return jsonResponse({
      widget: newWidget,
      alreadyInstalled: false,
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  if (req.method === 'POST' && pathname === '/api/widgets') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可新建自定义画布' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      id?: string;
      title?: string;
      description?: string;
      author?: string;
      html?: string;
    };
    const camp = store.load();
    let wid = sanitizeWidgetId(body.id || body.title || 'custom-widget', 'custom-widget');
    if (camp.widgets.some((w) => w.id === wid)) {
      wid = `${wid}-${Date.now().toString(36).slice(-4)}`;
    }
    const blankTpl = findWidgetTemplate('blank-canvas');
    const title = body.title?.trim() || wid;
    const html =
      typeof body.html === 'string' && body.html.trim()
        ? body.html
        : blankTpl
          ? blankTpl.renderHtml(wid).replace('<title>自定义画布</title>', `<title>${title}</title>`)
          : `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>${title}</title></head><body></body></html>`;
    const newWidget: SandboxWidgetSpec = {
      id: wid,
      title,
      author: body.author?.trim() || (viewerRole === 'human_kp' ? 'KP 自定义' : '用户自定义'),
      description:
        body.description?.trim() ||
        '可编程自定义画布标签页（支持双向事件消息与 widgets/*.html 热重载）。',
      html,
    };
    camp.widgets.push(newWidget);
    camp.activeWidgetId = newWidget.id;
    camp.bridgeLogs.unshift({
      id: `blog-new-${Date.now().toString(36)}`,
      time: nowLabel(),
      direction: 'host_to_widget',
      summary: `新建自定义画布标签页「${newWidget.title}」(${newWidget.id})`,
    });
    camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      widget: newWidget,
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  if (req.method === 'POST' && pathname === '/api/widgets/dispatch') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可向画布推送事件' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      targetWidgetId?: string;
      eventType: string;
      sourcePane?: 'table' | 'stage' | 'agent' | 'host';
      sourceLabel?: string;
      payload?: Record<string, unknown>;
    };
    const camp = store.load();
    const ts = nowLabel();
    const targetWidgetId = body.targetWidgetId?.trim() || camp.activeWidgetId || '*';
    const eventType = (body.eventType || 'host_event').trim();
    const sourcePane = body.sourcePane || 'host';
    const sourceLabel =
      body.sourceLabel?.trim() ||
      (sourcePane === 'table' ? '聊天区' : sourcePane === 'stage' ? '人偶舞台区' : '宿主');
    const payload =
      body.payload && typeof body.payload === 'object' ? body.payload : {};

    const dispatchEvent: WidgetHostDispatchEvent = {
      id: `wev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      targetWidgetId,
      eventType,
      sourcePane,
      sourceLabel,
      payload,
      timestamp: ts,
    };
    camp.bridgeLogs.unshift({
      id: `blog-h2w-${Date.now().toString(36)}`,
      time: ts,
      direction: 'host_to_widget',
      summary: `${sourceLabel} → 画布(${targetWidgetId}) 推送 ${eventType}(${JSON.stringify(payload).slice(0, 140)})`,
    });
    camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    ctx.realtime.broadcastWidgetEvent(dispatchEvent);
    return jsonResponse({
      event: dispatchEvent,
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  if (req.method === 'POST' && pathname === '/api/widgets/event') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      widgetId: string;
      action: string;
      target?: WidgetEventTarget;
      payload?: Record<string, unknown>;
      requestId?: string;
    };
    const camp = store.load();
    const ts = nowLabel();
    const action = String(body.action || '').trim();
    const payload =
      body.payload && typeof body.payload === 'object' ? body.payload : {};
    const widgetMeta = camp.widgets.find((w) => w.id === body.widgetId);
    const widgetTitle = widgetMeta?.title || body.widgetId || '自定义组件';
    const logBridge = (summary: string) => {
      camp.bridgeLogs.unshift({
        id: `blog-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 4)}`,
        time: ts,
        direction: 'widget_to_host',
        summary,
      });
      camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
    };

    // ---- 1. Built-in Domain State Bridge Actions (powering Preset Templates & Custom Widgets) ----
    if (action === 'toggle_rule_flag' && typeof payload.ruleId === 'string') {
      camp.rules = camp.rules.map((r) =>
        r.id === payload.ruleId ? { ...r, flagged: !r.flagged } : r
      );
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ ok: true, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (action === 'add_rule_clause' && typeof payload.text === 'string' && payload.text.trim()) {
      if (viewerRole === 'spectator') {
        return jsonResponse({ error: '观战视角不可修改规则手账' }, 403);
      }
      camp.rules.push({
        id: `r-${Date.now().toString(36)}`,
        clauseNo:
          typeof payload.clauseNo === 'string' && payload.clauseNo.trim()
            ? payload.clauseNo.trim().slice(0, 40)
            : `条款 ${camp.rules.length + 1}`,
        text: payload.text.trim().slice(0, 600),
        flagged: Boolean(payload.flagged),
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ ok: true, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (
      action === 'toggle_quest_objective' &&
      typeof payload.questId === 'string' &&
      typeof payload.objectiveId === 'string'
    ) {
      camp.quests = camp.quests.map((q) => {
        if (q.id !== payload.questId) return q;
        const objectives = q.objectives.map((o) =>
          o.id === payload.objectiveId ? { ...o, done: !o.done } : o
        );
        return {
          ...q,
          objectives,
          status: objectives.every((o) => o.done) ? 'completed' : 'active',
        };
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ ok: true, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (action === 'advance_clock') {
      if (viewerRole === 'spectator') {
        return jsonResponse({ error: '观战视角不可修改剧情时钟' }, 403);
      }
      const nextVal =
        typeof payload.value === 'number' && Number.isFinite(payload.value)
          ? Math.round(payload.value)
          : camp.clockProgress + (typeof payload.delta === 'number' ? Math.round(payload.delta) : 1);
      camp.clockProgress = Math.max(0, Math.min(12, nextVal));
      logBridge(`${widgetTitle} 调整剧情时钟 → ${camp.clockProgress}`);
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ ok: true, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (action === 'update_puppet_state' && typeof payload.puppetId === 'string') {
      if (viewerRole === 'spectator') {
        return jsonResponse({ error: '观战视角不可修改人偶状态' }, 403);
      }
      const p = camp.puppets.find((x) => x.id === payload.puppetId);
      if (p) {
        if (typeof payload.hp === 'number' && Number.isFinite(payload.hp)) {
          p.stateProjection.hp = Math.max(0, Math.min(p.stateProjection.hpMax, Math.round(payload.hp)));
        }
        if (typeof payload.cognition === 'number' && Number.isFinite(payload.cognition)) {
          p.stateProjection.cognition = Math.max(
            0,
            Math.min(p.stateProjection.cognitionMax, Math.round(payload.cognition))
          );
        }
        if (typeof payload.condition === 'string') {
          p.stateProjection.condition = payload.condition.trim();
        }
        if (Array.isArray(payload.inventory)) {
          p.stateProjection.inventory = payload.inventory.map((i) => String(i)).filter(Boolean);
        }
        store.save(camp);
        ctx.realtime.broadcastCampaign(camp);
      }
      return jsonResponse({ ok: true, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (action === 'zone_move' && typeof payload.zoneId === 'string') {
      const zone = camp.zones.find((z) => z.id === payload.zoneId);
      if (zone) {
        camp.zones = camp.zones.map((z) => ({
          ...z,
          status: z.id === zone.id ? 'current' : z.status === 'current' ? 'explored' : z.status,
        }));
        camp.currentLocation = zone.name.replace('（当前位置）', '').trim() || zone.name;
        logBridge(`${widgetTitle} 移动小队位置：${camp.currentLocation}`);
        store.save(camp);
        ctx.realtime.broadcastCampaign(camp);
      }
      return jsonResponse({ ok: true, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    if (action.startsWith('map_')) {
      if (viewerRole === 'spectator') {
        return jsonResponse({ error: '观战视角不可修改地图' }, 403);
      }
      const board = normalizeMapBoard(camp.mapBoard, camp.zones, camp.title);
      const author = mapAuthor(camp);
      const nowIso = new Date().toISOString();

      if (action === 'map_update_board') {
        if (typeof payload.title === 'string' && payload.title.trim()) board.title = payload.title.trim();
        if (typeof payload.backgroundUrl === 'string') board.backgroundUrl = payload.backgroundUrl.trim();
        if (typeof payload.backgroundOpacity === 'number' && Number.isFinite(payload.backgroundOpacity)) {
          board.backgroundOpacity = Math.max(0.1, Math.min(1, payload.backgroundOpacity));
        }
        if (typeof payload.showGrid === 'boolean') board.showGrid = payload.showGrid;
        if (typeof payload.showZones === 'boolean') board.showZones = payload.showZones;
        camp.mapBoard = board;
      } else if (action === 'map_upload_background' && typeof payload.dataUrl === 'string') {
        const m = payload.dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (m) {
          const mime = m[1];
          const b64 = m[2];
          const fileNameRaw = typeof payload.fileName === 'string' ? payload.fileName : 'map.png';
          const ext = safeExtFromMime(mime, fileNameRaw);
          const filename = `map-bg-${Date.now().toString(36)}${ext}`;
          const uploadsDir = store.getUploadsDir();
          fs.writeFileSync(path.join(uploadsDir, filename), Buffer.from(b64, 'base64'));
          const urlPath = `/assets/uploads/${filename}`;
          board.backgroundUrl = urlPath;
          camp.mapBoard = board;
          camp.assets.push({
            id: `asset-map-${Date.now().toString(36)}`,
            name: `地图底图 · ${fileNameRaw.replace(/\.[^.]+$/, '') || filename}`,
            category: 'scene_bg',
            url: urlPath,
            tags: ['地图底图'],
            description: '通过探索地图画布上传的背景底图',
            createdAt: nowIso,
          });
        }
      } else if (action === 'map_create_pin') {
        board.pins.push({
          id: `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          x: Math.round(Number(payload.x) || 0),
          y: Math.round(Number(payload.y) || 0),
          label: String(payload.label || '标记点').trim().slice(0, 60),
          note: typeof payload.note === 'string' ? payload.note.trim().slice(0, 800) : '',
          tags: Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).trim()).filter(Boolean) : [],
          color: typeof payload.color === 'string' && payload.color.trim() ? payload.color.trim() : '#dfa12b',
          icon: (payload.icon as MapPinIcon) || 'pin',
          authorId: author.id,
          authorName: author.name,
          authorRole: author.role,
          visibility: viewerRole === 'human_kp' && payload.visibility === 'kp_only' ? 'kp_only' : 'all',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        camp.mapBoard = board;
      } else if (action === 'map_delete_pin' && typeof payload.pinId === 'string') {
        board.pins = board.pins.filter((p) => p.id !== payload.pinId);
        camp.mapBoard = board;
      } else if (action === 'map_create_label' && typeof payload.text === 'string' && payload.text.trim()) {
        board.labels.push({
          id: `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          x: Math.round(Number(payload.x) || 0),
          y: Math.round(Number(payload.y) || 0),
          text: payload.text.trim().slice(0, 80),
          color: typeof payload.color === 'string' && payload.color.trim() ? payload.color.trim() : '#dfa12b',
          fontSize: 14,
          badge: true,
          authorId: author.id,
          authorName: author.name,
          visibility: viewerRole === 'human_kp' && payload.visibility === 'kp_only' ? 'kp_only' : 'all',
          createdAt: nowIso,
        });
        camp.mapBoard = board;
      } else if (action === 'map_delete_label' && typeof payload.labelId === 'string') {
        board.labels = board.labels.filter((l) => l.id !== payload.labelId);
        camp.mapBoard = board;
      } else if (action === 'map_create_stroke' && Array.isArray(payload.points)) {
        const pts = (payload.points as Array<{ x: number; y: number }>)
          .filter((pt) => pt && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y)))
          .slice(0, 600)
          .map((pt) => ({ x: Math.round(Number(pt.x)), y: Math.round(Number(pt.y)) }));
        if (pts.length >= 2) {
          board.strokes.push({
            id: `stk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
            points: pts,
            color: typeof payload.color === 'string' && payload.color.trim() ? payload.color.trim() : '#dfa12b',
            width: typeof payload.width === 'number' ? Math.max(1, Math.min(14, payload.width)) : 3,
            authorId: author.id,
            authorName: author.name,
            visibility: viewerRole === 'human_kp' && payload.visibility === 'kp_only' ? 'kp_only' : 'all',
            createdAt: nowIso,
          });
          camp.mapBoard = board;
        }
      } else if (action === 'map_delete_stroke') {
        const sid = typeof payload.strokeId === 'string' ? payload.strokeId : 'last';
        if (sid === 'last') {
          board.strokes.pop();
        } else if (sid === 'all') {
          board.strokes = [];
        } else {
          board.strokes = board.strokes.filter((s) => s.id !== sid);
        }
        camp.mapBoard = board;
      } else if (action === 'map_create_zone') {
        camp.zones.push({
          id: `zone-${Date.now().toString(36)}`,
          name: String(payload.name || '新探索区域').trim().slice(0, 48),
          x: Math.round(Number(payload.x) || 120),
          y: Math.round(Number(payload.y) || 120),
          w: Math.max(80, Math.round(Number(payload.w) || 160)),
          h: Math.max(54, Math.round(Number(payload.h) || 96)),
          status:
            payload.status === 'current' ||
            payload.status === 'explored' ||
            payload.status === 'hazard' ||
            payload.status === 'fog'
              ? payload.status
              : 'explored',
          summary: String(payload.summary || '待补充区域描述。').trim(),
          rulesHint: String(payload.rulesHint || '').trim(),
        });
      } else if (action === 'map_delete_zone' && typeof payload.zoneId === 'string') {
        camp.zones = camp.zones.filter((z) => z.id !== payload.zoneId);
      }

      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ ok: true, campaign: projectCampaignForRole(camp, viewerRole) });
    }

    // ---- 2. Bidirectional Messaging: Custom Widget -> Left Table Chat Area ----
    if (action === 'table_send_message') {
      const channelId =
        typeof payload.channel === 'string' && payload.channel.trim()
          ? payload.channel.trim()
          : 'main';
      const channelObj = camp.channels.find((c) => c.id === channelId) || camp.channels[0];
      const text = String(payload.text ?? payload.body ?? payload.summary ?? '').trim();
      if (!text) {
        return jsonResponse({ ok: false, error: '消息内容不能为空' }, 400);
      }
      const triggerAi = Boolean(payload.triggerAi);
      const asSystem = Boolean(payload.asSystem) || (!triggerAi && viewerRole === 'spectator');
      const senderAgent =
        viewerRole === 'human_kp' ? getKpAgent(camp) : getHumanAgent(camp);

      const msg: TableMessage = asSystem
        ? {
            id: `ooc-wb-${Date.now()}`,
            channel: channelObj.id,
            authorId: 'widget-bridge',
            authorName: `画布 · ${widgetTitle}`,
            authorKind: 'system',
            roleHint: 'Widget Bridge → 聊天区',
            timestamp: ts,
            body: text,
            toolTrace: [{ tool: 'widget_bridge_recv', summary: `${widgetTitle} → 聊天区` }],
          }
        : {
            id: `ooc-wb-u-${Date.now()}`,
            channel: channelObj.id,
            authorId: senderAgent?.id || 'pl-human',
            authorName:
              viewerRole === 'human_kp' ? 'KP (你)' : senderAgent?.name || '你',
            authorAvatarUrl: senderAgent?.avatarUrl,
            authorKind: viewerRole === 'human_kp' ? 'kp' : 'human_pl',
            roleHint: `经由画布「${widgetTitle}」`,
            timestamp: ts,
            body: text,
            isWhisper: channelObj.kind !== 'main',
          };

      logBridge(`${widgetTitle} → 聊天区(${channelObj.name})：${text.slice(0, 120)}`);
      camp.tableMessages.push(msg);
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);

      if (triggerAi) {
        await ctx.table.runTableMessageReactions({
          store,
          camp,
          channelObj,
          userMsg: msg,
          senderId: msg.authorId,
          effectivePromptText: text,
        });
      } else {
        await ctx.piHub.injectTableMessageToPeers(camp.id, msg, { triggerTurn: false });
      }
      return jsonResponse({
        ok: true,
        campaign: projectCampaignForRole(store.load(), viewerRole),
      });
    }

    // ---- 3. Bidirectional Messaging: Custom Widget -> Left Puppet Stage Area ----
    if (action === 'stage_direct_puppet') {
      const targetPuppet =
        (typeof payload.puppetId === 'string' &&
          camp.puppets.find((p) => p.id === payload.puppetId)) ||
        (typeof payload.puppetName === 'string' &&
          camp.puppets.find((p) => p.name.includes(String(payload.puppetName)))) ||
        getHumanBoundPuppet(camp) ||
        camp.puppets[0];
      if (!targetPuppet) {
        return jsonResponse({ ok: false, error: '未找到可唤醒的人偶' }, 404);
      }
      const direction = String(payload.direction ?? payload.text ?? '').trim();
      logBridge(
        `${widgetTitle} → 人偶舞台唤醒「${targetPuppet.name}」${direction ? `：${direction.slice(0, 80)}` : ''}`
      );
      const perf = await ctx.piPuppetHub.performPuppetTurn({
        projectId: camp.id,
        puppet: targetPuppet,
        direction:
          direction ||
          `承接画布组件「${widgetTitle}」触发的场景交互与当前舞台动态，自然做出戏内反应。`,
        camp,
      });
      const entry: StageEntry = {
        id: `stage-wb-${Date.now()}`,
        speakerId: targetPuppet.id,
        speakerName: targetPuppet.name,
        speakerKind: targetPuppet.roleType === 'npc' ? 'npc' : 'pc',
        speakerAvatarUrl: targetPuppet.avatarUrl,
        outfitName: perf.outfitName,
        ownerNote: `经由画布「${widgetTitle}」触发`,
        timestamp: ts,
        location: camp.currentLocation,
        modelUsed: perf.modelUsed,
        triggeredLoreIds: perf.triggeredLoreIds,
        ephemeralDirection: direction || undefined,
        activeSwipe: 0,
        swipes: perf.swipes,
      };
      await ctx.stage.publishStageEntry({
        camp,
        entry,
        excludePuppetId: targetPuppet.id,
      });
      return jsonResponse({
        ok: true,
        stageEntryId: entry.id,
        campaign: projectCampaignForRole(store.load(), viewerRole),
      });
    }

    if (action === 'stage_narrate') {
      const text = String(payload.text ?? payload.narration ?? payload.summary ?? '').trim();
      if (!text) return jsonResponse({ ok: false, error: '舞台旁白内容不能为空' }, 400);
      if (typeof payload.location === 'string' && payload.location.trim()) {
        camp.currentLocation = payload.location.trim();
      }
      if (typeof payload.advanceClock === 'number' && payload.advanceClock !== 0) {
        camp.clockProgress = Math.max(0, Math.min(12, camp.clockProgress + Math.round(payload.advanceClock)));
      }
      logBridge(`${widgetTitle} → 人偶舞台发布场景：${text.slice(0, 120)}`);
      const narrEntry: StageEntry = {
        id: `stage-wb-narr-${Date.now()}`,
        speakerId: `widget:${body.widgetId}`,
        speakerName: `场景 · ${widgetTitle}`,
        speakerKind: 'narrator',
        timestamp: ts,
        location: camp.currentLocation,
        modelUsed: `Widget Bridge (${widgetTitle})`,
        triggeredLoreIds: [],
        activeSwipe: 0,
        swipes: [text],
      };
      await ctx.stage.publishStageEntry({ camp, entry: narrEntry });
      if (payload.wakePuppets === true) {
        await ctx.stage.triggerStagePuppetReactions({
          camp,
          narrationSummary: text,
          maxBeats: typeof payload.maxBeats === 'number' ? payload.maxBeats : 2,
          allowReentry: false,
          channelId: 'main',
        });
      }
      return jsonResponse({
        ok: true,
        stageEntryId: narrEntry.id,
        campaign: projectCampaignForRole(store.load(), viewerRole),
      });
    }

    if (action === 'stage_emit_event') {
      const summary = String(
        payload.summary ?? payload.text ?? `${widgetTitle} 触发舞台事件 ${JSON.stringify(payload)}`
      ).trim();
      logBridge(`${widgetTitle} → 人偶舞台事件：${summary.slice(0, 120)}`);
      const injectedPuppets = await ctx.piPuppetHub.injectWidgetEvent(camp.id, {
        widgetId: body.widgetId,
        widgetTitle,
        action,
        summary,
        payload,
        targetPuppetId:
          typeof payload.targetPuppetId === 'string' ? payload.targetPuppetId : undefined,
      });
      if (payload.publishBeat === true) {
        const beatEntry: StageEntry = {
          id: `stage-wb-ev-${Date.now()}`,
          speakerId: `widget:${body.widgetId}`,
          speakerName: `场景 · ${widgetTitle}`,
          speakerKind: 'narrator',
          timestamp: ts,
          location: camp.currentLocation,
          modelUsed: `Widget Bridge (${widgetTitle})`,
          triggeredLoreIds: [],
          activeSwipe: 0,
          swipes: [summary],
        };
        await ctx.stage.publishStageEntry({ camp, entry: beatEntry });
      } else {
        store.save(camp);
        ctx.realtime.broadcastCampaign(camp);
      }
      return jsonResponse({
        ok: true,
        injectedPuppets,
        campaign: projectCampaignForRole(store.load(), viewerRole),
      });
    }

    // ---- 4. Generic Custom Widget Event (routed by `target`: table | stage | both | host) ----
    const target: WidgetEventTarget =
      body.target === 'stage' ||
      body.target === 'both' ||
      body.target === 'host' ||
      body.target === 'table'
        ? body.target
        : 'table';

    const summaryText =
      typeof payload.summary === 'string' && payload.summary.trim()
        ? payload.summary.trim()
        : typeof payload.text === 'string' && payload.text.trim()
          ? payload.text.trim()
          : `${widgetTitle} 触发 ${action}(${JSON.stringify(payload)})`;

    logBridge(`${widgetTitle} [${target}] 触发 ${action}(${JSON.stringify(payload).slice(0, 140)})`);

    if (target === 'stage' || target === 'both') {
      await ctx.piPuppetHub.injectWidgetEvent(camp.id, {
        widgetId: body.widgetId,
        widgetTitle,
        action,
        summary: summaryText,
        payload,
      });
      if (payload.publishBeat === true) {
        await ctx.stage.publishStageEntry({
          camp,
          entry: {
            id: `stage-wb-${Date.now()}`,
            speakerId: `widget:${body.widgetId}`,
            speakerName: `场景 · ${widgetTitle}`,
            speakerKind: 'narrator',
            timestamp: ts,
            location: camp.currentLocation,
            modelUsed: `Widget Bridge (${widgetTitle})`,
            triggeredLoreIds: [],
            activeSwipe: 0,
            swipes: [summaryText],
          },
        });
      }
    }

    if (target === 'table' || target === 'both') {
      const channelId =
        typeof payload.channel === 'string' && payload.channel.trim()
          ? payload.channel.trim()
          : 'main';
      const channelObj = camp.channels.find((c) => c.id === channelId) || camp.channels[0];
      const wbMsg: TableMessage = {
        id: `ooc-wb-${Date.now()}`,
        channel: channelObj.id,
        authorId: 'widget-bridge',
        authorName: `组件 · ${widgetTitle}`,
        authorKind: 'system',
        roleHint: 'Widget Bridge 回传',
        timestamp: ts,
        body: `【动态组件事件】组件「${widgetTitle}」(${body.widgetId}) 回传动作 \`${action}\`：${JSON.stringify(payload)}`,
        toolTrace: [{ tool: 'widget_bridge_recv', summary: `${widgetTitle} -> ${action}` }],
      };
      camp.tableMessages.push(wbMsg);
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      if (payload.triggerAi === true) {
        await ctx.table.runTableMessageReactions({
          store,
          camp,
          channelObj,
          userMsg: wbMsg,
          senderId: wbMsg.authorId,
          effectivePromptText: summaryText,
        });
      } else {
        await ctx.piHub.injectTableMessageToPeers(camp.id, wbMsg, { triggerTurn: false });
      }
    } else {
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
    }

    return jsonResponse({
      ok: true,
      campaign: projectCampaignForRole(store.load(), viewerRole),
    });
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
      camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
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
      camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
    }
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  const widgetHealMatch = pathname.match(/^\/api\/widgets\/([^/]+)\/heal$/);
  if (req.method === 'POST' && widgetHealMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可触发动态画布自愈修复' }, 403);
    }
    const widgetId = decodeURIComponent(widgetHealMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const widget = camp.widgets.find((w) => w.id === widgetId);
    if (!widget) {
      return jsonResponse({ error: `未找到指定画布组件：${widgetId}` }, 404);
    }
    const body = (await req.json().catch(() => ({}))) as {
      error?: string;
      stack?: string;
      line?: number;
    };
    const errText = typeof body.error === 'string' ? body.error.trim() : '';
    if (!errText) {
      return jsonResponse({ error: '请提供捕获到的报错信息 error' }, 400);
    }
    const kpAgent = getKpAgent(camp);
    if (!kpAgent) {
      return jsonResponse({ error: '当前战役未配置 KP，无法执行组件自愈修复' }, 400);
    }

    const relHtmlPath = `widgets/${widget.id}.html`;
    const stackSnippet =
      typeof body.stack === 'string' && body.stack.trim()
        ? `\n调用堆栈：\n${body.stack.trim().slice(0, 1500)}`
        : '';
    const lineNote =
      typeof body.line === 'number' && Number.isFinite(body.line)
        ? `（行号：${Math.round(body.line)}）`
        : '';

    camp.bridgeLogs.unshift({
      id: `blog-heal-${Date.now().toString(36)}`,
      time: nowLabel(),
      direction: 'widget_to_host',
      summary: `请求 KP 原地自愈组件「${widget.title}」(${widget.id})：${errText.slice(0, 120)}`,
    });
    camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);

    const healPrompt = [
      `[动态画布报错自愈请求 · ${relHtmlPath}]`,
      `右侧动态画布组件「${widget.title}」（widgetId=${widget.id}，源码路径：\`${relHtmlPath}\`）在前端沙箱运行时发生异常${lineNote}：`,
      `错误信息：${errText.slice(0, 800)}${stackSnippet}`,
      ``,
      `【修复要求】`,
      `1. 请立刻使用 \`read\` 阅读 \`${relHtmlPath}\` 的当前源码，定位导致上述报错的根因；`,
      `2. 使用 \`edit\` 或 \`write\` 原地修复 \`${relHtmlPath}\`（保持 \`<title>\`、深色主题样式与 \`window.parent.postMessage({ source: 'tttrpge-widget', ... })\` 双向桥接协议完整可用，修复后会由文件监听自动热重载到前端）；`,
      `3. 修复完成后可简短通过 \`post_table_message(channelId="main", ...)\` 说明已修复的根因。`,
    ].join('\n');

    const runHeal = async (): Promise<void> => {
      const liveCamp = store.load();
      const liveKp = getKpAgent(liveCamp);
      if (!liveKp || liveKp.llmConfig.mode === 'demo') return;
      await ctx.piHub.runAgentTurn({
        projectId: liveCamp.id,
        agentId: liveKp.id,
        channelId: 'main',
        customType: 'widget_auto_heal',
        content: healPrompt,
        details: {
          widgetId: widget.id,
          filePath: relHtmlPath,
          error: errText.slice(0, 500),
          ...(typeof body.line === 'number' && Number.isFinite(body.line)
            ? { line: Math.round(body.line) }
            : {}),
        },
        forcePostIfUnposted: false,
      });
    };

    if (ctx.turns) {
      void ctx.turns.enqueue(camp.id, `画布自愈 (${widget.title})`, runHeal);
      return jsonResponse({ queued: true, widgetId: widget.id, filePath: relHtmlPath });
    }

    await runHeal();
    return jsonResponse({ queued: true, widgetId: widget.id, filePath: relHtmlPath });
  }

  const widgetItemMatch = pathname.match(/^\/api\/widgets\/([^/]+)$/);
  if (widgetItemMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可修改或移除自定义画布' }, 403);
    }
    const widgetId = decodeURIComponent(widgetItemMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const idx = camp.widgets.findIndex((w) => w.id === widgetId);
    if (idx < 0) return jsonResponse({ error: '未找到指定画布组件' }, 404);

    if (req.method === 'PATCH') {
      const body = (await req.json()) as {
        title?: string;
        description?: string;
        html?: string;
      };
      const existing = camp.widgets[idx];
      camp.widgets[idx] = {
        ...existing,
        ...(typeof body.title === 'string' && body.title.trim() ? { title: body.title.trim() } : {}),
        ...(typeof body.description === 'string' ? { description: body.description.trim() } : {}),
        ...(typeof body.html === 'string' ? { html: body.html } : {}),
      };
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        widget: camp.widgets[idx],
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    }

    if (req.method === 'DELETE') {
      const removed = camp.widgets[idx];
      camp.widgets.splice(idx, 1);
      if (camp.activeWidgetId === widgetId) {
        camp.activeWidgetId = camp.widgets[Math.max(0, idx - 1)]?.id || camp.widgets[0]?.id || '';
      }
      ctx.projectWatcher?.suppressProject(camp.id, 800);
      store.deleteWidgetFiles(widgetId);
      camp.bridgeLogs.unshift({
        id: `blog-del-${Date.now().toString(36)}`,
        time: nowLabel(),
        direction: 'host_to_widget',
        summary: `关闭并移除画布标签页「${removed.title}」(${removed.id})`,
      });
      camp.bridgeLogs = camp.bridgeLogs.slice(0, 40);
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
    }
  }

  // ---- Local LLMWiki Knowledge Base Entry API ----
  if (req.method === 'GET' && pathname === '/api/llmwiki') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    return jsonResponse(listLlmWikiOverview(store.getProjectDir(), camp));
  }

  if (pathname === '/api/llmwiki/page') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    if (req.method === 'GET') {
      const pagePath = url.searchParams.get('path') || 'INDEX.md';
      const res = readLlmWikiPage(store.getProjectDir(), camp, pagePath);
      if (!res.ok) return jsonResponse({ error: res.error }, 404);
      return jsonResponse(res);
    }
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可修改本地知识库' }, 403);
    }
    if (req.method === 'PUT') {
      const body = (await req.json()) as { path: string; content: string };
      const res = writeLlmWikiPage(
        store.getProjectDir(),
        camp,
        body.path || '',
        typeof body.content === 'string' ? body.content : ''
      );
      if (!res.ok) return jsonResponse({ error: res.error }, 400);
      return jsonResponse({
        ...res,
        overview: listLlmWikiOverview(store.getProjectDir(), camp),
      });
    }
    if (req.method === 'DELETE') {
      const pagePath = url.searchParams.get('path') || '';
      const res = deleteLlmWikiPage(store.getProjectDir(), camp, pagePath);
      if (!res.ok) return jsonResponse({ error: res.error }, 400);
      return jsonResponse({
        ...res,
        overview: listLlmWikiOverview(store.getProjectDir(), camp),
      });
    }
  }

  // ---- Agent Card & Memory Export / Import + Device-Level Shared Agent Vault ----
  const agentExportMatch = pathname.match(/^\/api\/agents\/([^/]+)\/export$/);
  if (req.method === 'GET' && agentExportMatch) {
    const store = ctx.projects.getStore();
    const agentId = decodeURIComponent(agentExportMatch[1]);
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    if (viewerRole !== 'human_kp' && agent.kind === 'kp') {
      return jsonResponse({ error: '仅 KP 视角可导出 KP 人物卡与私有记忆' }, 403);
    }
    const bundle = await exportAgentBundle({
      projectDir: store.getProjectDir(),
      camp,
      agent,
      sharedId: url.searchParams.get('sharedId') || undefined,
    });
    return jsonResponse({ bundle });
  }

  if (req.method === 'POST' && pathname === '/api/agents/import') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可导入 Agent 人物卡' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      bundle: AgentExportBundle;
      boundPuppetId?: string;
      createPuppet?: boolean;
    };
    const camp = store.load();
    try {
      const imported = await importAgentBundleIntoCampaign({
        projectDir: store.getProjectDir(),
        camp,
        bundle: body.bundle,
        boundPuppetId: body.boundPuppetId,
        createPuppet: body.createPuppet,
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        agent: imported.agent,
        puppet: imported.puppet,
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  const agentPublishSharedMatch = pathname.match(/^\/api\/agents\/([^/]+)\/shared-vault\/publish$/);
  if (req.method === 'POST' && agentPublishSharedMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可发布共享人物卡' }, 403);
    }
    const store = ctx.projects.getStore();
    const agentId = decodeURIComponent(agentPublishSharedMatch[1]);
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    if (viewerRole !== 'human_kp' && agent.kind === 'kp') {
      return jsonResponse({ error: '仅 KP 视角可发布 KP 人物卡到共享目录' }, 403);
    }
    const body = (await req.json().catch(() => ({}))) as {
      sharedId?: string;
      vaultDir?: string;
      linkAsSharedRef?: boolean;
    };
    try {
      const published = await publishAgentToSharedVault({
        projectDir: store.getProjectDir(),
        camp,
        agent,
        sharedId: body.sharedId,
        vaultDir: body.vaultDir,
        linkAsSharedRef: body.linkAsSharedRef !== false,
      });
      store.save(camp);
      ctx.piHub.disposeAgent(camp.id, agentId);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        ...published,
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  const agentSharedRefMatch = pathname.match(/^\/api\/agents\/([^/]+)\/shared-ref$/);
  if (req.method === 'PATCH' && agentSharedRefMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可修改共享引用' }, 403);
    }
    const store = ctx.projects.getStore();
    const agentId = decodeURIComponent(agentSharedRefMatch[1]);
    const camp = store.load();
    const agent = camp.agents.find((a) => a.id === agentId);
    if (!agent) return jsonResponse({ error: '未找到玩家实例' }, 404);
    const body = (await req.json()) as { sharedRef: SharedAgentRef | null };
    if (body.sharedRef === null) {
      delete agent.sharedRef;
    } else if (body.sharedRef && typeof body.sharedRef.sharedId === 'string' && body.sharedRef.sharedId.trim()) {
      agent.sharedRef = {
        ...body.sharedRef,
        sharedId: body.sharedRef.sharedId.trim(),
      };
    }
    store.save(camp);
    ctx.piHub.disposeAgent(camp.id, agentId);
    if (agent.kind !== 'human_pl') {
      await ctx.acpHub?.disposeParticipant(
        camp.id,
        agent.kind === 'kp' ? 'kp' : 'ai_pl',
        agentId
      );
    }
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'GET' && pathname === '/api/shared-agents') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    const vaultDir = url.searchParams.get('vaultDir') || undefined;
    return jsonResponse(listSharedAgents(camp, vaultDir, store.getProjectDir()));
  }

  const mountSharedMatch = pathname.match(/^\/api\/shared-agents\/([^/]+)\/mount$/);
  if (req.method === 'POST' && mountSharedMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可挂载共享人物卡' }, 403);
    }
    const store = ctx.projects.getStore();
    const sharedId = decodeURIComponent(mountSharedMatch[1]);
    const body = (await req.json().catch(() => ({}))) as {
      mode?: 'reference' | 'copy';
      vaultDir?: string;
      boundPuppetId?: string;
      createPuppet?: boolean;
    };
    const camp = store.load();
    try {
      const mounted = await mountSharedAgentIntoCampaign({
        projectDir: store.getProjectDir(),
        camp,
        sharedId,
        vaultDir: body.vaultDir,
        mode: body.mode === 'copy' ? 'copy' : 'reference',
        boundPuppetId: body.boundPuppetId,
        createPuppet: body.createPuppet,
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        ...mounted,
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    } catch (err) {
      return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  return null;
}
