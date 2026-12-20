import fs from 'node:fs';
import path from 'node:path';
import { shouldUseAcpForAgent } from '../acp';
import type { DiceRuleDirection } from '../engine/dice';
import { decideTableAutoActIntent } from '../engine/systemOne';
import { jsonResponse, safeExtFromMime } from '../http/responses';
import {
  getHumanAgent,
  getHumanBoundPuppet,
  getKpAgent,
  nowLabel,
  type ServerContext,
} from '../services/context';
import type { PendingCheckSpec } from '../services/diceMaidenService';
import { parseViewerRole, projectCampaignForRole } from '../services/visibilityProjection';
import type {
  ChatChannel,
  CheckModifier,
  DiceDifficulty,
  DiceRulesetId,
  StageEntry,
  TableImageAttachment,
  TableMessage,
} from '../types';

export async function handleTableRoutes(
  req: Request,
  url: URL,
  ctx: ServerContext
): Promise<Response | null> {
  const { pathname } = url;
  const viewerRole = parseViewerRole(
    url.searchParams.get('role') || req.headers.get('x-tttrpge-role')
  );

  // ---- Dynamic Private DM & Group Chat Channels ----
  if (req.method === 'POST' && pathname === '/api/channels') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      kind: 'dm' | 'group';
      name?: string;
      memberIds: string[];
      createdBy?: string;
    };
    const camp = store.load();
    const uniqueMembers = Array.from(new Set(body.memberIds.filter(Boolean)));
    if (uniqueMembers.length < 2) {
      return jsonResponse({ error: '私聊或群聊至少需要 2 名成员' }, 400);
    }

    if (body.kind === 'dm' && uniqueMembers.length === 2) {
      const existingDm = camp.channels.find(
        (c) =>
          c.kind === 'dm' &&
          c.memberIds.length === 2 &&
          uniqueMembers.every((id) => c.memberIds.includes(id))
      );
      if (existingDm) {
        return jsonResponse({
          channel: existingDm,
          campaign: projectCampaignForRole(camp, viewerRole),
        });
      }
    }

    const creatorId = body.createdBy || getHumanAgent(camp)?.id || 'pl-human';
    const otherNames = uniqueMembers
      .filter((id) => id !== creatorId)
      .map((id) => camp.agents.find((a) => a.id === id)?.name || id);
    const chName =
      body.name?.trim() ||
      (body.kind === 'dm'
        ? `私聊 · ${otherNames[0] || '成员'}`
        : `群聊 · ${otherNames.join('+')}`);

    const newChannel: ChatChannel = {
      id: `${body.kind}-${Date.now().toString(36)}`,
      name: chName,
      kind: body.kind,
      memberIds: uniqueMembers,
      createdBy: creatorId,
      description: `成员：${uniqueMembers.map((id) => camp.agents.find((a) => a.id === id)?.name || id).join('、')}`,
      createdAt: new Date().toISOString(),
    };
    camp.channels.push(newChannel);
    camp.tableMessages.push({
      id: `ooc-ch-init-${Date.now()}`,
      channel: newChannel.id,
      authorId: getKpAgent(camp)?.id || 'kp-core',
      authorName: '频道防火墙',
      authorKind: 'system',
      roleHint: body.kind === 'dm' ? '私聊已建立' : '群聊已建立',
      timestamp: nowLabel(),
      isWhisper: true,
      body: `频道「${newChannel.name}」已创建。成员：${uniqueMembers.map((id) => camp.agents.find((a) => a.id === id)?.name || id).join('、')}。不在名单内的玩家或 KP 无法读取本频道上下文。`,
    });
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({
      channel: newChannel,
      campaign: projectCampaignForRole(camp, viewerRole),
    });
  }

  const delChMatch = pathname.match(/^\/api\/channels\/([^/]+)$/);
  if (req.method === 'DELETE' && delChMatch) {
    const chId = delChMatch[1];
    if (chId === 'main') return jsonResponse({ error: '不能删除主桌频道' }, 400);
    const store = ctx.projects.getStore();
    const camp = store.load();
    camp.channels = camp.channels.filter((c) => c.id !== chId);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);
    return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
  }

  // ---- Local Sticker Gallery (<project-dir>/stickers/ + built-in) ----
  if (req.method === 'GET' && pathname === '/api/stickers') {
    const store = ctx.projects.getStore();
    return jsonResponse({
      stickersDir: store.getStickersDir(),
      stickers: ctx.stickers.listProjectStickers(store),
    });
  }

  if (req.method === 'POST' && pathname === '/api/stickers/upload') {
    const store = ctx.projects.getStore();
    const form = await req.formData();
    const files = form.getAll('files').length > 0 ? form.getAll('files') : form.getAll('file');
    const stickerDir = store.getStickersDir();
    let savedCount = 0;
    for (const item of files) {
      if (!(item instanceof File)) continue;
      const ext = safeExtFromMime(item.type, item.name);
      const rawStem =
        item.name.replace(/\.[^.]+$/, '').replace(/[/\\?%*:|"<>]/g, '_').slice(0, 40) || 'sticker';
      const fileName = `${rawStem}_${Date.now().toString(36).slice(-4)}${ext}`;
      fs.writeFileSync(path.join(stickerDir, fileName), new Uint8Array(await item.arrayBuffer()));
      savedCount++;
    }
    if (savedCount === 0) return jsonResponse({ error: '请至少选择一张表情包图片' }, 400);
    return jsonResponse({
      savedCount,
      stickersDir: stickerDir,
      stickers: ctx.stickers.listProjectStickers(store),
    });
  }

  // ---- Chat Image Upload (<project-dir>/assets/uploads/chat-*) ----
  if (req.method === 'POST' && pathname === '/api/table/upload-image') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战模式下无法上传聊天图片' }, 403);
    }
    const store = ctx.projects.getStore();
    const form = await req.formData();
    const rawItems = form.getAll('files').length > 0 ? form.getAll('files') : form.getAll('file');
    const uploadsDir = store.getUploadsDir();

    const allowedExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
    const mimeByExt: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
    };
    const MAX_FILES = 6;
    const MAX_BYTES = 8 * 1024 * 1024;
    const saved: TableImageAttachment[] = [];
    const batchTs = Date.now();

    for (let i = 0; i < rawItems.length && saved.length < MAX_FILES; i++) {
      const item = rawItems[i];
      if (!(item instanceof File)) continue;
      if (item.size <= 0 || item.size > MAX_BYTES) {
        return jsonResponse({ error: `图片「${item.name || '未命名'}」超过 8MB 上限或为空` }, 400);
      }
      const lowerName = (item.name || '').toLowerCase();
      const rawExt = path.extname(lowerName);
      const isRasterMime = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(item.type || '');
      if (!isRasterMime && !allowedExts.has(rawExt)) {
        return jsonResponse(
          { error: `仅支持 PNG / JPG / WebP / GIF 格式图片（收到：${item.name || item.type || '未知文件'}）` },
          400
        );
      }
      const ext = safeExtFromMime(item.type || '', item.name || '');
      const fileName = `chat-${batchTs}-${saved.length}${ext}`;
      const absPath = path.join(uploadsDir, fileName);
      fs.writeFileSync(absPath, new Uint8Array(await item.arrayBuffer()));
      const displayName = (item.name || '').trim() || `image-${saved.length + 1}${ext}`;
      saved.push({
        url: `/assets/uploads/${fileName}`,
        name: displayName.slice(0, 80),
        mimeType: mimeByExt[ext] || 'image/png',
      });
    }

    if (saved.length === 0) {
      return jsonResponse({ error: '请至少选择或粘贴一张有效图片' }, 400);
    }

    return jsonResponse({ images: saved });
  }

  // ---- Table OOC message + Channel Firewall + Auto-Act + Self-Edit + Stickers + Images ----
  if (req.method === 'POST' && pathname === '/api/table/message') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      text: string;
      channel: string;
      asRole: 'human_pl' | 'human_kp';
      aiPaused?: boolean;
      autoActStage?: boolean;
      sticker?: { url: string; name: string };
      images?: TableImageAttachment[];
    };
    const camp = store.load();
    const ts = nowLabel();
    const channelObj = camp.channels.find((c) => c.id === body.channel) || camp.channels[0];
    const senderAgent = body.asRole === 'human_kp' ? getKpAgent(camp) : getHumanAgent(camp);
    const senderId = senderAgent?.id || 'pl-human';
    const displayText = (body.text || '').trim();
    const sanitizedImages: TableImageAttachment[] = Array.isArray(body.images)
      ? body.images
          .filter(
            (img): img is TableImageAttachment =>
              Boolean(img) &&
              typeof img.url === 'string' &&
              img.url.startsWith('/assets/') &&
              !img.url.includes('..')
          )
          .slice(0, 6)
          .map((img, idx) => ({
            url: img.url,
            name: (typeof img.name === 'string' && img.name.trim()
              ? img.name.trim()
              : `image-${idx + 1}`
            ).slice(0, 80),
            mimeType: typeof img.mimeType === 'string' ? img.mimeType : undefined,
          }))
      : [];

    if (!displayText && !body.sticker && sanitizedImages.length === 0) {
      return jsonResponse({ error: '消息内容、表情包与图片不能同时为空' }, 400);
    }

    const promptExtras: string[] = [];
    if (body.sticker) promptExtras.push(`[发送了表情包：${body.sticker.name}]`);
    if (sanitizedImages.length > 0) {
      promptExtras.push(
        `[附带图片（${sanitizedImages.length} 张）：${sanitizedImages.map((i) => i.name).join('、')}]`
      );
    }
    const effectivePromptText = [displayText, ...promptExtras].filter(Boolean).join(' ');

    const userMsg: TableMessage = {
      id: `ooc-u-${Date.now()}`,
      channel: channelObj.id,
      authorId: senderId,
      authorName: body.asRole === 'human_kp' ? 'KP (你)' : senderAgent?.name || '你',
      authorAvatarUrl: senderAgent?.avatarUrl,
      authorKind: body.asRole === 'human_kp' ? 'kp' : 'human_pl',
      roleHint:
        body.asRole === 'human_kp'
          ? '主持人'
          : `控 ${senderAgent?.boundPuppetName || '角色'}`,
      timestamp: ts,
      body: displayText,
      sticker: body.sticker,
      images: sanitizedImages.length > 0 ? sanitizedImages : undefined,
      isWhisper: channelObj.kind !== 'main',
    };
    camp.tableMessages.push(userMsg);
    // Clear any active human typing preemption window now that the message has been submitted
    ctx.table?.clearHumanPreempt?.(camp.id, channelObj.id);

    // Persist & broadcast user's message immediately so UI updates without waiting for AI loops
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);

    const hasAutoAct = Boolean(
      body.autoActStage &&
        body.asRole === 'human_pl' &&
        channelObj.kind === 'main' &&
        displayText
    );

    const runMessageFollowups = async (): Promise<void> => {
      const liveCamp = store.load();
      const liveChannel =
        liveCamp.channels.find((c) => c.id === channelObj.id) || liveCamp.channels[0];

      if (hasAutoAct) {
        // System One Auto-Act Intent Router: prevents pure OOC banter from leaking onto Stage!
        const intentRes = await decideTableAutoActIntent({
          campaign: liveCamp,
          userText: displayText,
        });
        if (intentRes.intent === 'in_character_action') {
          const myPuppet = getHumanBoundPuppet(liveCamp);
          if (myPuppet) {
            const perf = await ctx.piPuppetHub.performPuppetTurn({
              projectId: liveCamp.id,
              puppet: myPuppet,
              direction: `自动托演提炼自桌边发言：${displayText}`,
              camp: liveCamp,
            });
            const autoEntry: StageEntry = {
              id: `stage-auto-${Date.now()}`,
              speakerId: myPuppet.id,
              speakerName: myPuppet.name,
              speakerKind: 'pc',
              speakerAvatarUrl: myPuppet.avatarUrl,
              outfitName: perf.outfitName,
              ownerNote: `自动托演同步（${intentRes.engineUsed}）`,
              timestamp: ts,
              location: liveCamp.currentLocation,
              modelUsed: perf.modelUsed,
              triggeredLoreIds: perf.triggeredLoreIds,
              ephemeralDirection: `自动提炼自桌边：${displayText}`,
              activeSwipe: 0,
              swipes: perf.swipes,
            };
            await ctx.stage.publishStageEntry({
              camp: liveCamp,
              entry: autoEntry,
              excludePuppetId: myPuppet.id,
            });
          }
        }
      }

      if (!body.aiPaused) {
        const reactionCamp = store.load();
        const reactionChannel =
          reactionCamp.channels.find((c) => c.id === channelObj.id) || reactionCamp.channels[0];
        await ctx.table.runTableMessageReactions({
          store,
          camp: reactionCamp,
          channelObj: reactionChannel,
          userMsg,
          senderId,
          effectivePromptText,
        });
      } else {
        // Even when AI is paused, still persist user's message silently into peers' Pi .jsonl sessions!
        await ctx.piHub.injectTableMessageToPeers(liveCamp.id, userMsg, { triggerTurn: false });
      }
    };

    if (ctx.turns && (!body.aiPaused || hasAutoAct)) {
      void ctx.turns.enqueue(camp.id, `桌边回应 (${channelObj.name})`, runMessageFollowups);
      return jsonResponse({ campaign: projectCampaignForRole(store.load(), viewerRole), queued: true });
    }

    await runMessageFollowups();
    const finalCamp = store.load();
    return jsonResponse({ campaign: projectCampaignForRole(finalCamp, viewerRole) });
  }

  // ---- Manual Retry for a Table AI Message (via Pi AgentSession) ----
  if (req.method === 'POST' && pathname === '/api/table/retry') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { messageId: string };
    const camp = store.load();
    const targetMsg = camp.tableMessages.find((m) => m.id === body.messageId);
    if (!targetMsg) return jsonResponse({ error: '未找到要重试的消息' }, 404);
    if (!targetMsg.retryContext) {
      return jsonResponse({ error: '该消息不是可重试的 AI 回复（人类发言与系统通知不可重跑）' }, 400);
    }

    const channelObj =
      camp.channels.find((c) => c.id === targetMsg.channel) ||
      camp.channels.find((c) => c.kind === 'main') ||
      camp.channels[0];
    const responderId = targetMsg.retryContext.responderId || targetMsg.authorId;
    const responder = camp.agents.find((a) => a.id === responderId && a.kind !== 'human_pl');
    if (!responder) return jsonResponse({ error: '该消息不是可重试的 AI 回复' }, 400);

    let promptText = targetMsg.retryContext.promptText;
    if (!promptText) {
      const idx = camp.tableMessages.findIndex((m) => m.id === targetMsg.id);
      const prevMsg = camp.tableMessages
        .slice(0, idx)
        .reverse()
        .find((m) => m.channel === channelObj.id && !m.failed);
      promptText = prevMsg ? prevMsg.body : '请继续当前话题的自然讨论。';
    }

    if (responder.llmConfig.mode === 'demo' && !shouldUseAcpForAgent(responder, camp)) {
      await ctx.table.executeSingleAgentTurn({
        store,
        camp,
        channelObj,
        responder,
        promptText,
        sticker: targetMsg.retryContext.sticker,
        replaceMessageId: targetMsg.id,
      });
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({ campaign: projectCampaignForRole(camp, viewerRole) });
    }

    // Remove the failed/old message before re-running the Pi session turn
    camp.tableMessages = camp.tableMessages.filter((m) => m.id !== targetMsg.id);
    store.save(camp);
    ctx.realtime.broadcastCampaign(camp);

    const runRetry = () =>
      ctx.piHub.runAgentTurn({
        projectId: camp.id,
        agentId: responder.id,
        channelId: channelObj.id,
        customType: 'trpg_retry_wake',
        content: `[手动重试 · 频道「${channelObj.name}」(channelId=${channelObj.id})]\n请重新处理上一条请求并通过 \`post_table_message\` 回复到频道 \`${channelObj.id}\`：\n${promptText}`,
        details: { channelId: channelObj.id, retryOf: targetMsg.id },
        forcePostIfUnposted: true,
      }).then(() => {});

    if (ctx.turns) {
      void ctx.turns.enqueue(camp.id, `手动重试 (${responder.name})`, runRetry);
      return jsonResponse({ campaign: projectCampaignForRole(store.load(), viewerRole), queued: true });
    }

    await runRetry();
    const finalCamp = store.load();
    return jsonResponse({ campaign: projectCampaignForRole(finalCamp, viewerRole) });
  }

  // ---- Table: Inline Edit & Delete / Truncate Message ----
  const tableMsgMatch = pathname.match(/^\/api\/table\/messages\/([^/]+)$/);
  if (tableMsgMatch) {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可编辑或删除桌边消息' }, 403);
    }
    const msgId = decodeURIComponent(tableMsgMatch[1]);
    const store = ctx.projects.getStore();
    const camp = store.load();
    const idx = camp.tableMessages.findIndex((m) => m.id === msgId);
    if (idx < 0) return jsonResponse({ error: '未找到指定桌边消息' }, 404);
    const targetMsg = camp.tableMessages[idx];

    // Enforce channel visibility firewall for human_pl
    if (viewerRole === 'human_pl') {
      const ch = camp.channels.find((c) => c.id === targetMsg.channel);
      const isMain = targetMsg.channel === 'main' || ch?.kind === 'main';
      const human = getHumanAgent(camp);
      if (!isMain && (!human || !ch || !ch.memberIds.includes(human.id))) {
        return jsonResponse({ error: '无权操作该私密频道中的消息' }, 403);
      }
    }

    if (req.method === 'PATCH') {
      const body = (await req.json().catch(() => ({}))) as { body?: string };
      const nextBody = typeof body.body === 'string' ? body.body.trim() : '';
      if (!nextBody) {
        return jsonResponse({ error: '消息正文不能为空' }, 400);
      }
      targetMsg.body = nextBody;
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        message: targetMsg,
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

      let deletedIds: string[];
      if (mode === 'truncate') {
        const targetChannel = targetMsg.channel;
        deletedIds = [];
        camp.tableMessages = camp.tableMessages.filter((m, i) => {
          if (i >= idx && m.channel === targetChannel) {
            deletedIds.push(m.id);
            return false;
          }
          return true;
        });
      } else {
        deletedIds = [targetMsg.id];
        camp.tableMessages.splice(idx, 1);
      }
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        deletedIds,
        campaign: projectCampaignForRole(camp, viewerRole),
      });
    }
  }

  // ---- Table: Human Typing Preemption (yield AI free-chat / cascade floor cleanly) ----
  if (req.method === 'POST' && pathname === '/api/table/preempt') {
    if (viewerRole === 'spectator') {
      return jsonResponse({ error: '观战视角不可抢占桌边发言麦权' }, 403);
    }
    const store = ctx.projects.getStore();
    const camp = store.load();
    const body = (await req.json().catch(() => ({}))) as {
      channelId?: string;
      channel?: string;
      durationMs?: number;
    };
    const channelId = (body.channelId || body.channel || 'main').trim() || 'main';
    const preemptUntil = ctx.table.preemptChannel(camp.id, channelId, body.durationMs);
    return jsonResponse({
      ok: true,
      preempted: true,
      channelId,
      preemptUntil,
    });
  }

  // ---- Autonomous Multi-Turn Free Chat via Native Pi AgentSessions ----
  if (req.method === 'POST' && pathname === '/api/table/free-chat/stop') {
    const store = ctx.projects.getStore();
    const body = (await req.json().catch(() => ({}))) as { channel?: string };
    const chId = body.channel || 'main';
    const key = `${store.projectId}:${chId}`;
    ctx.table.requestStopFreeChat(key);
    await ctx.piHub.abortChannelRuns(store.projectId, chId);
    return jsonResponse({ stopped: true });
  }

  if (req.method === 'POST' && pathname === '/api/table/free-chat') {
    const store = ctx.projects.getStore();
    const body = (await req.json().catch(() => ({}))) as {
      channel?: string;
      maxTurns?: number;
    };
    const camp = store.load();
    const channelObj =
      camp.channels.find((c) => c.id === (body.channel || 'main')) ||
      camp.channels.find((c) => c.kind === 'main') ||
      camp.channels[0];

    const maxTurns = Math.max(
      1,
      Math.min(8, Math.round(body.maxTurns || camp.maxAutonomousTurns || 3))
    );

    const eligibleAll = camp.agents.filter(
      (a) => a.kind !== 'human_pl' && channelObj.memberIds.includes(a.id)
    );
    if (eligibleAll.length === 0) {
      return jsonResponse({ error: '当前频道没有可发言的 AI 成员' }, 400);
    }

    let completedTurns = 0;
    const runFreeChat = async () => {
      const liveCamp = store.load();
      const liveCh =
        liveCamp.channels.find((c) => c.id === channelObj.id) || liveCamp.channels[0];
      const liveEligible = liveCamp.agents.filter(
        (a) => a.kind !== 'human_pl' && liveCh.memberIds.includes(a.id)
      );
      completedTurns = await ctx.table.runFreeChatLoop({
        store,
        camp: liveCamp,
        channelObj: liveCh,
        eligibleAll: liveEligible,
        maxTurns,
      });
    };

    if (ctx.turns) {
      await ctx.turns.enqueue(camp.id, `自由开麦 (${channelObj.name})`, runFreeChat);
    } else {
      await runFreeChat();
    }

    return jsonResponse({
      campaign: projectCampaignForRole(store.load(), viewerRole),
      completedTurns,
    });
  }

  // ---- Human KP Authority: Issue Single or Parallel Batch Pending Check Cards ----
  if (req.method === 'POST' && pathname === '/api/table/request-check') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      channel?: string;
      checks?: PendingCheckSpec[];
      batchId?: string;
      // Optional single-check shorthand
      actorName?: string;
      skill?: string;
      expression?: string;
      target?: number | null;
      ruleDirection?: 'auto' | DiceRuleDirection;
      difficulty?: DiceDifficulty;
      secret?: boolean;
      reason?: string;
      body?: string;
      modifiers?: CheckModifier[];
    };
    if (viewerRole !== 'human_kp') {
      return jsonResponse({ error: '仅人类 KP 视角可向桌边发起待检定卡' }, 403);
    }

    const camp = store.load();
    const specs: PendingCheckSpec[] =
      Array.isArray(body.checks) && body.checks.length > 0
        ? body.checks
        : body.actorName || body.skill
          ? [
              {
                actorName: body.actorName || '调查员',
                skill: body.skill || '检定',
                expression: body.expression,
                target: body.target,
                ruleDirection: body.ruleDirection,
                difficulty: body.difficulty,
                secret: body.secret,
                reason: body.reason,
                body: body.body,
                modifiers: body.modifiers,
              },
            ]
          : [];

    if (specs.length === 0) {
      return jsonResponse({ error: '请至少指定一个检定角色与技能' }, 400);
    }

    const created = await ctx.diceMaiden.createPendingCheckCards({
      projectId: camp.id,
      channelId: body.channel || 'main',
      checks: specs,
      requestedBy: 'KP (你)',
      authorNameOverride: 'KP (你)',
      batchId: body.batchId,
    });

    return jsonResponse({
      campaign: projectCampaignForRole(store.load(), viewerRole),
      batchId: created.batchId,
      messageIds: created.messages.map((m) => m.id),
    });
  }

  if (req.method === 'POST' && pathname === '/api/table/custom-roll') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as {
      channel: string;
      expression: string;
      skill?: string;
      target?: number | null;
      ruleDirection?: 'auto' | DiceRuleDirection;
      ruleset?: DiceRulesetId;
      difficulty?: DiceDifficulty;
      modifiers?: CheckModifier[];
      secret?: boolean;
      asRole?: 'human_pl' | 'human_kp';
      actorName?: string;
      reason?: string;
    };
    const camp = store.load();
    const human = getHumanAgent(camp);
    const kpAgent = getKpAgent(camp);
    const myPuppet = getHumanBoundPuppet(camp);
    const isHumanKp = body.asRole === 'human_kp' || viewerRole === 'human_kp';
    const expr = (body.expression || '1d100').trim();
    const requestedBy = isHumanKp ? kpAgent?.name || 'KP (你)' : human?.name || '你';
    const actorName =
      body.actorName?.trim() ||
      (isHumanKp ? kpAgent?.name || 'KP' : myPuppet?.name || human?.name || '你');

    const dm = await ctx.diceMaiden.issueAuthoritativeRoll({
      projectId: camp.id,
      channelId: body.channel || 'main',
      actorName,
      skill: body.skill?.trim() || '自由检定',
      expression: expr,
      target:
        typeof body.target === 'number' && Number.isFinite(body.target) && body.target > 0
          ? body.target
          : undefined,
      ruleDirection: body.ruleDirection || 'auto',
      ruleset: body.ruleset,
      difficulty: body.difficulty,
      modifiers: body.modifiers,
      secret: Boolean(body.secret),
      reason:
        body.reason?.trim() ||
        (isHumanKp ? 'KP 主动召唤权威骰娘' : '玩家桌边掷骰（已同步给 KP 与骰娘）'),
      requestedBy,
    });

    const safeVerdict =
      body.secret && viewerRole !== 'human_kp'
        ? { secret: true, verdictBanner: '暗骰结果仅 KP 可见' }
        : dm.verdict;
    return jsonResponse({
      campaign: projectCampaignForRole(store.load(), viewerRole),
      verdict: safeVerdict,
    });
  }

  // ---- Pure Authoritative Single Roll (Decoupled from Stage Narration!) ----
  if (req.method === 'POST' && pathname === '/api/table/roll') {
    const store = ctx.projects.getStore();
    const body = (await req.json()) as { messageId: string };
    const initialCamp = store.load();
    const initialTargetMsg = initialCamp.tableMessages.find((m) => m.id === body.messageId);
    if (!initialTargetMsg?.roll) return jsonResponse({ error: '未找到待检定卡片' }, 404);
    if (!initialTargetMsg.roll.pending) {
      return jsonResponse({ error: '该检定卡已结算完成，请勿重复掷骰' }, 400);
    }

    const rollSpec = { ...initialTargetMsg.roll };
    const rollChannelId = initialTargetMsg.channel;
    const human = getHumanAgent(initialCamp);
    const requestedBy = viewerRole === 'human_kp' ? 'KP (你)' : human?.name || '玩家';

    // Pure CSPRNG roll + authoritative Dice Maiden notice + silent Pi sync.
    // Intentionally does NOT auto-trigger Stage narration or puppet reactions so multi-check batches settle cleanly first!
    const dm = await ctx.diceMaiden.issueAuthoritativeRoll({
      projectId: initialCamp.id,
      channelId: rollChannelId,
      actorName: rollSpec.actorName,
      skill: rollSpec.skill,
      expression: rollSpec.expression,
      target: rollSpec.baseTarget ?? (rollSpec.target > 0 ? rollSpec.target : undefined),
      ruleDirection: rollSpec.ruleDirection || 'auto',
      ruleset: rollSpec.ruleset,
      difficulty: rollSpec.difficulty,
      modifiers: rollSpec.modifiers,
      batchId: rollSpec.batchId,
      secret: Boolean(rollSpec.secret),
      reason: rollSpec.reason,
      requestedBy,
      pendingMessageId: initialTargetMsg.id,
    });

    const finalCamp = store.load();
    const remainingPendingCount = finalCamp.tableMessages.filter(
      (m) => m.channel === rollChannelId && m.roll?.pending
    ).length;
    const safeVerdict =
      rollSpec.secret && viewerRole !== 'human_kp'
        ? { secret: true, verdictBanner: '暗骰结果仅 KP 可见' }
        : dm.verdict;

    return jsonResponse({
      campaign: projectCampaignForRole(finalCamp, viewerRole),
      verdict: safeVerdict,
      remainingPendingCount,
      batchId: rollSpec.batchId,
    });
  }

  // ---- Parallel Batch Roll Resolution (Zero Premature Stage Jump!) ----
  if (req.method === 'POST' && pathname === '/api/table/roll-batch') {
    const store = ctx.projects.getStore();
    const body = (await req.json().catch(() => ({}))) as {
      channel?: string;
      messageIds?: string[];
      batchId?: string;
    };
    const camp = store.load();
    const channelId = body.channel || 'main';
    const human = getHumanAgent(camp);
    const requestedBy = viewerRole === 'human_kp' ? 'KP (你)' : human?.name || '玩家';

    const batchRes = await ctx.diceMaiden.resolvePendingBatch({
      projectId: camp.id,
      channelId,
      messageIds: body.messageIds,
      batchId: body.batchId,
      requestedBy,
    });

    if (batchRes.resolvedMessageIds.length === 0) {
      return jsonResponse({ error: '当前频道没有待结算的检定卡片' }, 400);
    }

    return jsonResponse({
      campaign: projectCampaignForRole(store.load(), viewerRole),
      resolvedMessageIds: batchRes.resolvedMessageIds,
      remainingPendingCount: batchRes.remainingPendingCount,
      batchId: batchRes.batchId,
    });
  }

  // ---- Explicit Manual Trigger: Wake AI KP to Adjudicate Settled Roll Batch ----
  if (req.method === 'POST' && pathname === '/api/table/adjudicate-rolls') {
    const store = ctx.projects.getStore();
    const body = (await req.json().catch(() => ({}))) as {
      channel?: string;
      batchId?: string;
      messageIds?: string[];
      note?: string;
    };
    const camp = store.load();
    const channelObj =
      camp.channels.find((c) => c.id === (body.channel || 'main')) ||
      camp.channels.find((c) => c.kind === 'main') ||
      camp.channels[0];
    const kpAgent = getKpAgent(camp);
    if (!kpAgent) return jsonResponse({ error: '当前战役未配置 KP' }, 400);

    const idSet = body.messageIds?.length ? new Set(body.messageIds) : null;
    const chMsgs = camp.tableMessages.filter((m) => m.channel === channelObj.id);
    const settledCards = chMsgs.filter((m) => {
      if (!m.roll || m.roll.pending) return false;
      if (m.authorKind !== 'kp') return false;
      if (idSet) return idSet.has(m.id);
      if (body.batchId) return m.roll.batchId === body.batchId;
      return true;
    });
    const recentBatch =
      idSet || body.batchId ? settledCards : settledCards.slice(-6);

    if (recentBatch.length === 0) {
      return jsonResponse({ error: '未找到已出点的检定卡片可供 KP 汇总' }, 400);
    }

    const summaryLines = recentBatch.map((m, idx) => {
      const r = m.roll!;
      const verdictLine = r.secret
        ? `🔒 暗骰（KP 密报：${r.kpOnlyVerdict || '见暗骰记录'}；公开渠道严禁透露点数或成败字样）`
        : `${r.verdictText || ''} ｜ ${r.comparisonText || ''}${r.modifierBreakdown ? ` ｜ ${r.modifierBreakdown}` : ''}`;
      return `${idx + 1}. 角色「${r.actorName}」· 技能「${r.skill}」：${verdictLine}`;
    });

    if (kpAgent.llmConfig.mode === 'demo' && !shouldUseAcpForAgent(kpAgent, camp)) {
      const hasSecret = recentBatch.some((m) => m.roll?.secret);
      const publicSummary = recentBatch
        .map((m) => {
          const r = m.roll!;
          return r.secret
            ? `「${r.actorName}」的「${r.skill}」暗骰已纳入裁决`
            : `「${r.actorName}」的「${r.skill}」→ ${r.verdictText || '已结算'}`;
        })
        .join('；');
      const demoMsg: TableMessage = {
        id: `ooc-adj-${Date.now()}`,
        channel: channelObj.id,
        authorId: kpAgent.id,
        authorName: kpAgent.name,
        authorAvatarUrl: kpAgent.avatarUrl,
        authorKind: 'kp',
        roleHint: hasSecret ? '汇总暗骰裁决' : '汇总本批检定裁决',
        timestamp: nowLabel(),
        isWhisper: channelObj.kind !== 'main',
        body: `已汇总本批 ${recentBatch.length} 项权威判定结果：${publicSummary}。请确认是否立即进入剧场落地演绎。`,
      };
      camp.tableMessages.push(demoMsg);
      store.save(camp);
      ctx.realtime.broadcastCampaign(camp);
      return jsonResponse({
        campaign: projectCampaignForRole(store.load(), viewerRole),
        adjudicatedCount: recentBatch.length,
      });
    }

    const wakePrompt = [
      `[汇总裁决触发 · 频道「${channelObj.name}」(channelId=${channelObj.id})]`,
      `本批次 ${recentBatch.length} 项权威骰娘检定已全部出点完毕，现由玩家手动唤起你统一裁决：`,
      ...summaryLines,
      body.note?.trim() ? `补充说明：${body.note.trim()}` : '',
      `【KP 裁决指引】请严格遵循每项骰娘给出的成功/失败档位（大成功/极限/困难/普通 ↔ 险败/普通失败/严重失败/大失败，绝不可把失败写成成功；暗骰严禁在公开频道或舞台泄露骰点数值），综合全部结果在桌边调用 \`post_table_message(channelId="${channelObj.id}", ...)\` 公布裁决；若时机已成熟进入剧场落地，请同步调用 \`kp_narrate\` 统一推进舞台！`,
    ]
      .filter(Boolean)
      .join('\n');

    const runAdjudicate = () =>
      ctx.piHub
        .runAgentTurn({
          projectId: camp.id,
          agentId: kpAgent.id,
          channelId: channelObj.id,
          customType: 'trpg_batch_adjudicate_wake',
          content: wakePrompt,
          details: {
            channelId: channelObj.id,
            batchId: body.batchId,
            adjudicatedMessageIds: recentBatch.map((m) => m.id),
          },
          forcePostIfUnposted: true,
        })
        .then(() => {});

    if (ctx.turns) {
      await ctx.turns.enqueue(camp.id, `KP 汇总裁决 (${channelObj.name})`, runAdjudicate);
    } else {
      await runAdjudicate();
    }

    return jsonResponse({
      campaign: projectCampaignForRole(store.load(), viewerRole),
      adjudicatedCount: recentBatch.length,
    });
  }

  return null;
}
