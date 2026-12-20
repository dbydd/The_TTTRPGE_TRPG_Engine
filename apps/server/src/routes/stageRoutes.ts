import { jsonResponse } from '../http/responses';
import {
  getHumanBoundPuppet,
  getKpAgent,
  nowLabel,
  type ServerContext,
} from '../services/context';
import { parseViewerRole, projectCampaignForRole } from '../services/visibilityProjection';
import type { StageEntry } from '../types';

export async function handleStageRoutes(
  req: Request,
  url: URL,
  ctx: ServerContext
): Promise<Response | null> {
  const { pathname } = url;
  const viewerRole = parseViewerRole(
    url.searchParams.get('role') || req.headers.get('x-tttrpge-role')
  );

  // ---- Stage: Stop ongoing sequential stage cascade ----
  if (req.method === 'POST' && pathname === '/api/stage/stop') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    ctx.stage.stopStageCascade(camp.id);
    return jsonResponse({ stopped: true });
  }

  // ---- Stage: Multi-Round Sequential Stage Play (supports back-and-forth dramatic interplay!) ----
  if (req.method === 'POST' && pathname === '/api/stage/free-banter') {
    const store = ctx.projects.getStore();
    const camp = store.load();
    let reqBody: {
      targetPuppetId?: string;
      maxPuppets?: number;
      maxBeats?: number;
      allowReentry?: boolean;
      respectEarlyEnd?: boolean;
      continuous?: boolean;
    } = {};
    try {
      const txt = await req.text();
      if (txt.trim()) reqBody = JSON.parse(txt);
    } catch {
      reqBody = {};
    }

    const lastEntry = camp.stageEntries[camp.stageEntries.length - 1];
    const lastNarrator = [...camp.stageEntries]
      .reverse()
      .find((e) => e.speakerKind === 'narrator');
    const originBeat =
      lastEntry?.swipes[lastEntry.activeSwipe] ||
      lastNarrator?.swipes[lastNarrator.activeSwipe] ||
      `当前地点：${camp.currentLocation}（${camp.currentTime}），各位角色正在现场观察局势并自然交流。`;

    const explicitTarget = reqBody.targetPuppetId
      ? camp.puppets.find((p) => p.id === reqBody.targetPuppetId)
      : undefined;

    const allowReentry = reqBody.allowReentry !== false;
    const requestedBeats = reqBody.maxBeats ?? reqBody.maxPuppets;
    const maxBeats =
      typeof requestedBeats === 'number' && Number.isFinite(requestedBeats) && requestedBeats >= 1
        ? Math.min(20, Math.round(requestedBeats))
        : 4;

    // Pass immediate last speaker via `initialLastSpeakerId` instead of permanent lockout
    // so even a 2-puppet cast can converse naturally back-and-forth across all requested beats!
    const initialLastSpeakerId =
      !explicitTarget && lastEntry && lastEntry.speakerKind !== 'narrator'
        ? lastEntry.speakerId
        : undefined;

    const reacted = await ctx.stage.triggerStagePuppetReactions({
      camp,
      narrationSummary: originBeat,
      primaryActorName: explicitTarget?.name,
      maxBeats,
      allowReentry,
      respectEarlyEnd: reqBody.respectEarlyEnd ?? false,
      initialLastSpeakerId,
      channelId: 'main',
      respectManualMode: !explicitTarget,
      requireFirstActor: true,
    });

    store.save(camp);
    ctx.realtime.broadcastCampaign(
      camp,
      reacted.length > 0 && !reqBody.continuous
        ? { text: `舞台顺演完成（${reacted.length}拍）：${reacted.join(' → ')}`, targetTab: 'stage' }
        : undefined
    );
    return jsonResponse({
      campaign: projectCampaignForRole(camp, viewerRole),
      reactedNames: reacted,
    });
  }

  // ---- Stage: Directed / Autonomous Wake / Manual / KP Narrate ----
  if (req.method === 'POST' && pathname === '/api/stage/direct') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      text?: string;
      targetPuppetId?: string;
      mode: 'director' | 'manual' | 'auto' | 'kp_narrate';
    };
    const camp = store.load();
    const ts = nowLabel();
    const kpAgent = getKpAgent(camp);
    const trimmedText = (body.text || '').trim();

    if (body.mode === 'kp_narrate') {
      if (!trimmedText) return jsonResponse({ error: 'KP 旁白内容不能为空' }, 400);
      const newId = `stage-${Date.now()}`;
      const kpNarrEntry: StageEntry = {
        id: newId,
        speakerId: kpAgent?.id || 'kp-core',
        speakerName: '旁白 · 人类 KP',
        speakerKind: 'narrator',
        timestamp: ts,
        location: camp.currentLocation,
        modelUsed: 'Human KP Bridge (role: user)',
        triggeredLoreIds: [],
        activeSwipe: 0,
        swipes: [trimmedText],
      };
      camp.tableMessages.push({
        id: `ooc-${Date.now()}`,
        channel: 'main',
        authorId: kpAgent?.id || 'kp-core',
        authorName: 'KP (你)',
        authorAvatarUrl: kpAgent?.avatarUrl,
        authorKind: 'kp',
        roleHint: '已同步舞台',
        timestamp: ts,
        body: `已向舞台区输出场景推进：“${trimmedText.slice(0, 72)}${trimmedText.length > 72 ? '…' : ''}”`,
        stageJumpId: newId,
      });
      await ctx.stage.publishStageEntry({
        camp,
        entry: kpNarrEntry,
      });

      // Automatically trigger System One sequential reactions across in-scene puppets!
      const reacted = await ctx.stage.triggerStagePuppetReactions({
        camp,
        narrationSummary: trimmedText,
        maxPuppets: Math.min(4, camp.puppets.length),
        channelId: 'main',
      });
      if (reacted.length > 0) {
        store.save(camp);
        ctx.realtime.broadcastCampaign(camp, {
          text: `舞台人偶已按顺序接戏：${reacted.join(' → ')}`,
          targetTab: 'stage',
        });
      }
      return jsonResponse({
        campaign: projectCampaignForRole(camp, viewerRole),
        reactedNames: reacted,
      });
    }

    const puppet =
      (body.targetPuppetId && camp.puppets.find((p) => p.id === body.targetPuppetId)) ||
      getHumanBoundPuppet(camp);
    if (!puppet) return jsonResponse({ error: '当前项目暂无可演出人偶' }, 400);
    const activeOutfit = puppet.outfits.find((o) => o.id === puppet.activeOutfitId);

    if (body.mode === 'manual') {
      if (!trimmedText) return jsonResponse({ error: '亲演模式下请输入角色动作或台词' }, 400);
      const newId = `stage-${Date.now()}`;
      const manualEntry: StageEntry = {
        id: newId,
        speakerId: puppet.id,
        speakerName: puppet.name,
        speakerKind: puppet.roleType === 'npc' ? 'npc' : 'pc',
        speakerAvatarUrl: puppet.avatarUrl,
        outfitName: activeOutfit?.name,
        ownerNote: '人类亲身演出',
        timestamp: ts,
        location: camp.currentLocation,
        modelUsed: 'Human Manual IC',
        triggeredLoreIds: [],
        activeSwipe: 0,
        swipes: [trimmedText],
      };
      await ctx.stage.publishStageEntry({
        camp,
        entry: manualEntry,
        excludePuppetId: puppet.id,
      });

      // Let remaining in-scene puppets react sequentially via System One
      const reactedNames = await ctx.stage.triggerStagePuppetReactions({
        camp,
        narrationSummary: `${puppet.name}（${activeOutfit?.name || '默认'}）：${trimmedText}`,
        excludePuppetIds: [puppet.id],
        maxPuppets: Math.min(3, Math.max(1, camp.puppets.length - 1)),
        channelId: 'main',
        requireFirstActor: false,
      });
      const latestStageId = camp.stageEntries[camp.stageEntries.length - 1]?.id || newId;
      camp.tableMessages.push({
        id: `ooc-sync-${Date.now()}`,
        channel: 'main',
        authorId: kpAgent?.id || 'kp-core',
        authorName: kpAgent?.name || 'KP',
        authorAvatarUrl: kpAgent?.avatarUrl,
        authorKind: 'kp',
        roleHint: '舞台回传',
        timestamp: ts,
        body:
          reactedNames.length > 0
            ? `${puppet.name}完成亲演，并触发「${reactedNames.join(' → ')}」顺势接戏，已同步回桌边讨论。`
            : `${puppet.name}已完成本轮舞台亲演，已同步回桌边讨论。`,
        stageJumpId: latestStageId,
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        campaign: projectCampaignForRole(camp, viewerRole),
        reactedNames,
      });
    }

    const ownerAgent = camp.agents.find((a) => a.id === puppet.ownerPlayerId);
    const isMicroDirected = Boolean(trimmedText);
    if (ownerAgent) {
      ctx.realtime.broadcastAgentActivity(
        camp,
        ownerAgent.id,
        'acting',
        isMicroDirected ? `正在微操导演「${puppet.name}」...` : `正在唤醒「${puppet.name}」自主接戏...`,
        [
          { label: `扫描 L1~L3 世界书与当前服装「${activeOutfit?.name || '默认'}」`, done: true },
          {
            label: isMicroDirected
              ? `注入单轮临时导演微操意图至「${puppet.name}」Pi 会话`
              : `承接最新舞台公告唤醒「${puppet.name}」自主演绎`,
            done: true,
          },
          { label: `等待 ${puppet.llmConfig.model} 演绎舞台片段`, done: false },
        ]
      );
    }
    const perf = await ctx.piPuppetHub.performPuppetTurn({
      projectId: camp.id,
      puppet,
      direction: trimmedText,
      camp,
    });
    if (ownerAgent) {
      ownerAgent.activityState = 'idle';
      ownerAgent.activitySteps = undefined;
      ownerAgent.activityStartedAt = undefined;
      ownerAgent.status =
        ownerAgent.kind === 'human_pl'
          ? `在线 · ${camp.humanControlMode === 'auto' ? '托演' : '导演'}模式`
          : '待命 · 笔记已落盘';
    }

    const newStageId = `stage-${Date.now()}`;
    const directEntry: StageEntry = {
      id: newStageId,
      speakerId: puppet.id,
      speakerName: puppet.name,
      speakerKind: puppet.roleType === 'npc' ? 'npc' : 'pc',
      speakerAvatarUrl: puppet.avatarUrl,
      outfitName: perf.outfitName,
      ownerNote: isMicroDirected ? `由 ${puppet.ownerDisplayName} 微操导演` : '手动唤醒自主演绎',
      timestamp: ts,
      location: camp.currentLocation,
      modelUsed: perf.modelUsed,
      triggeredLoreIds: perf.triggeredLoreIds,
      ephemeralDirection: isMicroDirected ? trimmedText : undefined,
      activeSwipe: 0,
      swipes: perf.swipes,
    };
    await ctx.stage.publishStageEntry({
      camp,
      entry: directEntry,
      excludePuppetId: puppet.id,
    });

    // System One Sequential Stage Cast Director decides which remaining in-scene puppet(s) should react in order!
    const reactedNames = await ctx.stage.triggerStagePuppetReactions({
      camp,
      narrationSummary: `${puppet.name}（${activeOutfit?.name || '默认'}）：${perf.swipes[0]}`,
      excludePuppetIds: [puppet.id],
      maxPuppets: Math.min(3, Math.max(1, camp.puppets.length - 1)),
      channelId: 'main',
      requireFirstActor: false,
    });
    if (reactedNames.length > 0) {
      const latestStageId = camp.stageEntries[camp.stageEntries.length - 1]?.id || newStageId;
      camp.tableMessages.push({
        id: `ooc-after-${Date.now()}`,
        channel: 'main',
        authorId: kpAgent?.id || 'kp-core',
        authorName: kpAgent?.name || 'KP',
        authorAvatarUrl: kpAgent?.avatarUrl,
        authorKind: 'kp',
        roleHint: 'IC 回传',
        timestamp: ts,
        body: `${puppet.name}与「${reactedNames.join(' → ')}」已完成本轮舞台对戏，可点击跳转查看演出实录。`,
        stageJumpId: latestStageId,
      });
    }

    store.save(camp);
    ctx.realtime.broadcastCampaign(camp, {
      text:
        reactedNames.length > 0
          ? `舞台顺演完成：${puppet.name} → ${reactedNames.join(' → ')}`
          : `「${puppet.name}」已完成本轮舞台演绎`,
      targetTab: 'table',
    });
    return jsonResponse({
      campaign: projectCampaignForRole(camp, viewerRole),
      reactedNames,
    });
  }

  // ---- Stage: Scene & Split-Party Presence Control (KP) ----
  if (req.method === 'POST' && pathname === '/api/stage/scene') {
    if (viewerRole !== 'human_kp') {
      return jsonResponse({ error: '仅 KP 视角可调整舞台场景或分队在场名单' }, 403);
    }
    const store = ctx.projects.getStore();
    const body = (await req.json().catch(() => ({}))) as {
      location?: string;
      currentTime?: string;
      presentPuppetIds?: string[] | null;
    };
    const camp = store.load();
    if (typeof body.location === 'string' && body.location.trim()) {
      camp.currentLocation = body.location.trim();
    }
    if (typeof body.currentTime === 'string' && body.currentTime.trim()) {
      camp.currentTime = body.currentTime.trim();
    }
    if (body.presentPuppetIds === null) {
      delete camp.presentPuppetIds;
    } else if (Array.isArray(body.presentPuppetIds)) {
      if (body.presentPuppetIds.length === 0) {
        delete camp.presentPuppetIds;
      } else {
        const resolvedIds = Array.from(
          new Set(
            body.presentPuppetIds
              .map((raw) => {
                const token = String(raw || '').trim();
                if (!token) return null;
                const exact = camp.puppets.find((p) => p.id === token || p.name === token);
                if (exact) return exact.id;
                const partial = camp.puppets.find(
                  (p) => p.name.includes(token) || token.includes(p.name)
                );
                return partial ? partial.id : null;
              })
              .filter((x): x is string => Boolean(x))
          )
        );
        if (resolvedIds.length === 0) {
          return jsonResponse({ error: '未匹配到有效的在场人偶 ID 或名称' }, 400);
        }
        camp.presentPuppetIds = resolvedIds;
      }
    }
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      scene: {
        location: camp.currentLocation,
        currentTime: camp.currentTime,
        presentPuppetIds: camp.presentPuppetIds ?? null,
      },
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  // ---- Stage: Inline Edit & Delete / Truncate ----
  const stageEntryMatch = pathname.match(/^\/api\/stage\/entries\/([^/]+)$/);
  if (stageEntryMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可编辑或删除舞台演出记录' }, 403);
    }
    const entryId = decodeURIComponent(stageEntryMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const idx = camp.stageEntries.findIndex((e) => e.id === entryId);
    if (idx < 0) return jsonResponse({ error: '未找到指定舞台演出条目' }, 404);
    const targetEntry = camp.stageEntries[idx];
    const humanPuppet = getHumanBoundPuppet(camp);
    const isOwnPuppetEntry = Boolean(humanPuppet && targetEntry.speakerId === humanPuppet.id);

    if (req.method === 'PATCH') {
      if (viewerRole !== 'human_kp' && !isOwnPuppetEntry) {
        return jsonResponse({ error: '玩家仅可编辑自己绑定人偶的舞台条目' }, 403);
      }
      const body = (await req.json().catch(() => ({}))) as { text?: string };
      const nextText = typeof body.text === 'string' ? body.text.trim() : '';
      if (!nextText) {
        return jsonResponse({ error: '舞台演出正文不能为空' }, 400);
      }
      const swipeIdx = Math.max(
        0,
        Math.min(targetEntry.activeSwipe, Math.max(0, targetEntry.swipes.length - 1))
      );
      targetEntry.swipes[swipeIdx] = nextText;
      targetEntry.activeSwipe = swipeIdx;

      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      await ctx.piPuppetHub?.injectStageRevision?.(camp.id, targetEntry);
      await ctx.piHub?.injectStageRevisionToAll?.(camp.id, targetEntry);
      return jsonResponse({
        entry: targetEntry,
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    }

    if (req.method === 'DELETE') {
      let bodyMode: string | undefined;
      try {
        const raw = await req.text();
        if (raw.trim()) {
          const parsed = JSON.parse(raw) as { mode?: string };
          bodyMode = parsed.mode;
        }
      } catch {
        // ignore empty/non-json delete body
      }
      const modeRaw = url.searchParams.get('mode') || bodyMode || 'single';
      const mode: 'single' | 'truncate' = modeRaw === 'truncate' ? 'truncate' : 'single';

      if (viewerRole !== 'human_kp' && !isOwnPuppetEntry) {
        return jsonResponse(
          {
            error:
              mode === 'truncate'
                ? '玩家仅可从自己绑定人偶的条目处截断，或切换至 KP 视角执行任意截断'
                : '玩家仅可删除自己绑定人偶的舞台条目',
          },
          403
        );
      }

      let deletedIds: string[];
      if (mode === 'truncate') {
        deletedIds = camp.stageEntries.slice(idx).map((e) => e.id);
        camp.stageEntries = camp.stageEntries.slice(0, idx);
      } else {
        deletedIds = [targetEntry.id];
        camp.stageEntries.splice(idx, 1);
      }
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        deletedIds,
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    }
  }

  if (req.method === 'POST' && pathname === '/api/stage/swipe') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { entryId: string; delta: number };
    const camp = store.load();
    let updatedEntry: StageEntry | undefined;
    camp.stageEntries = camp.stageEntries.map((e) => {
      if (e.id !== body.entryId) return e;
      const len = e.swipes.length;
      updatedEntry = { ...e, activeSwipe: (e.activeSwipe + body.delta + len) % len };
      return updatedEntry;
    });
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    if (updatedEntry) {
      await ctx.piPuppetHub.injectStageRevision(camp.id, updatedEntry);
      await ctx.piHub.injectStageRevisionToAll(camp.id, updatedEntry);
    }
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  if (req.method === 'POST' && pathname === '/api/stage/regenerate') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { entryId: string };
    const camp = store.load();
    const target = camp.stageEntries.find((e) => e.id === body.entryId);
    if (!target) return jsonResponse({ error: '未找到演出段落' }, 404);
    const puppet = camp.puppets.find((p) => p.id === target.speakerId);
    if (!puppet) return jsonResponse({ error: '未找到对应人偶' }, 404);

    const perf = await ctx.piPuppetHub.performPuppetTurn({
      projectId: camp.id,
      puppet,
      direction: target.ephemeralDirection || '以另一种更克制细腻的节奏重新演绎本轮台词与神态',
      camp,
    });
    target.swipes.push(perf.swipes[perf.swipes.length - 1] || perf.swipes[0]);
    target.activeSwipe = target.swipes.length - 1;
    target.modelUsed = perf.modelUsed;

    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    await ctx.piPuppetHub.injectStageRevision(camp.id, target);
    await ctx.piHub.injectStageRevisionToAll(camp.id, target);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  return null;
}
