import fs from 'node:fs';
import path from 'node:path';
import { shouldUseAcpForAgent } from '../acp';
import type { ProjectStore } from '../db/projectManager';
import { evaluateAndJudgeCheck } from '../engine/dice';
import {
  applySelfMutation,
  runAgentTableTurn,
  selectChannelResponder,
} from '../engine/piAgentRuntime';
import type { PiPuppetHub } from '../engine/piPuppetHub';
import {
  formatMessageAuthorForAi,
  type PiSessionHub,
} from '../engine/piSessionHub';
import { decideAgentsToWake } from '../engine/systemOne';
import type {
  CampaignSnapshot,
  ChatChannel,
  LoreEntry,
  MapZone,
  PiAgentProfile,
  PuppetCard,
  QuestCard,
  RuleClause,
  StageEntry,
  TableMessage,
} from '../types';
import type { CampaignDirectorService } from './campaignDirectorService';
import { nowLabel } from './context';
import type { RealtimeHub } from './realtimeHub';
import type { StageOrchestrator } from './stageOrchestrator';
import type { StickerService } from './stickerService';

export interface TableOrchestratorDeps {
  realtime: RealtimeHub;
  stickers: StickerService;
  piPuppetHub: PiPuppetHub;
  piHub: PiSessionHub;
  stage: StageOrchestrator;
  campaignDirector?: CampaignDirectorService;
}

export interface ExecuteSingleAgentTurnParams {
  store: ProjectStore;
  camp: CampaignSnapshot;
  channelObj: ChatChannel;
  responder: PiAgentProfile;
  promptText: string;
  sticker?: { url: string; name: string };
  autonomousHint?: string;
  replaceMessageId?: string;
}

export class TableOrchestrator {
  readonly freeChatStopRequested = new Set<string>();
  readonly humanPreemptUntil = new Map<string, number>();
  private readonly realtime: RealtimeHub;
  private readonly stickers: StickerService;
  private readonly piPuppetHub: PiPuppetHub;
  private readonly piHub: PiSessionHub;
  private readonly stage: StageOrchestrator;
  private readonly campaignDirector?: CampaignDirectorService;

  constructor(deps: TableOrchestratorDeps) {
    this.realtime = deps.realtime;
    this.stickers = deps.stickers;
    this.piPuppetHub = deps.piPuppetHub;
    this.piHub = deps.piHub;
    this.stage = deps.stage;
    this.campaignDirector = deps.campaignDirector;
  }

  requestStopFreeChat(channelKey: string): void {
    this.freeChatStopRequested.add(channelKey);
    const [projectId, channelId] = channelKey.split(':');
    if (projectId) {
      void this.campaignDirector?.popByKind(projectId, 'free_chat', channelId, 'user_stop');
    }
  }

  /**
   * Records a short human typing preemption window and immediately asks any running
   * autonomous free-chat or cascade relay on `channelId` to yield the floor cleanly.
   */
  preemptChannel(projectId: string, channelId: string, durationMs = 8000): number {
    const key = `${projectId}:${channelId}`;
    const clampedMs = Math.max(1000, Math.min(30000, Math.round(durationMs)));
    const until = Date.now() + clampedMs;
    this.humanPreemptUntil.set(key, until);
    this.requestStopFreeChat(key);
    return until;
  }

  clearHumanPreempt(projectId: string, channelId: string): void {
    this.humanPreemptUntil.delete(`${projectId}:${channelId}`);
  }

  isHumanPreempted(projectId: string, channelId: string): boolean {
    const key = `${projectId}:${channelId}`;
    const until = this.humanPreemptUntil.get(key);
    if (!until) return false;
    if (Date.now() >= until) {
      this.humanPreemptUntil.delete(key);
      return false;
    }
    return true;
  }

  async executeSingleAgentTurn(
    params: ExecuteSingleAgentTurnParams
  ): Promise<{ message: TableMessage; endAutonomousChat?: boolean }> {
    const {
      store,
      camp,
      channelObj,
      responder,
      promptText,
      sticker,
      autonomousHint,
      replaceMessageId,
    } = params;

    const wsFilesCount = responder.workspaceFiles.length;
    const baseSteps = [
      { label: `读取隔离工作区（${wsFilesCount} 个文件）`, done: true },
      { label: `校验频道「${channelObj.name}」可见性防火墙`, done: true },
      {
        label: `调用 ${responder.llmConfig.mode === 'pi_cli_live' ? '本机 Pi CLI' : responder.llmConfig.model} 推演回应`,
        done: false,
      },
    ];
    this.realtime.broadcastAgentActivity(
      camp,
      responder.id,
      'thinking',
      '正在思考回复...',
      baseSteps,
      channelObj.id
    );

    const wsDir = store.getAgentWorkspaceDir(responder.id);
    const stickerCatalog = this.stickers.listProjectStickers(store);
    const attachedSticker = this.stickers.resolveStickerVision(store, sticker);
    const projectFiles = responder.kind === 'kp' ? store.listProjectRelativeFiles(40) : undefined;

    const turn = await runAgentTableTurn({
      campaign: camp,
      channel: channelObj,
      responder,
      workspaceDir: wsDir,
      userText: promptText,
      stickerCatalog,
      attachedSticker,
      projectFiles,
      autonomousHint,
      onRetryProgress: (attempt, maxAttempts, reason) => {
        this.realtime.broadcastAgentActivity(
          camp,
          responder.id,
          'thinking',
          `第 ${attempt}/${maxAttempts} 次自动重试中...`,
          [
            { label: `读取隔离工作区（${wsFilesCount} 个文件）`, done: true },
            { label: `校验频道「${channelObj.name}」可见性防火墙`, done: true },
            {
              label: `上次请求异常（${reason}），正第 ${attempt}/${maxAttempts} 次自动重试`,
              done: false,
            },
          ],
          channelObj.id
        );
      },
    });

    if (turn.selfMutation && responder.allowSelfEdit) {
      applySelfMutation(responder, wsDir, turn.selfMutation, turn.toolTrace);
    }

    let aiStageJumpId: string | undefined;
    let aiRollCard: TableMessage['roll'];
    let aiSticker: TableMessage['sticker'];
    const aiTs = nowLabel();

    for (const act of turn.actions || []) {
      if (act.type === 'roll_dice') {
        if (responder.kind !== 'kp') {
          turn.toolTrace.push({
            tool: 'dice_authority_guard',
            summary: `已拦截普通玩家 ${responder.name} 的私自掷骰（掷骰裁决权仅归 KP 与权威骰娘）`,
          });
          continue;
        }
        const verdict = evaluateAndJudgeCheck({
          expression: act.expression,
          target: act.target,
          ruleDirection: 'auto',
        });
        const actorPuppet = camp.puppets.find((p) => p.id === responder.boundPuppetId);
        aiRollCard = {
          id: `roll-agent-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          actorName: actorPuppet?.name || responder.name,
          skill: act.skill || '桌边检定',
          expression: verdict.evalResult.expression,
          target: verdict.target ?? 0,
          rolled: act.secret ? undefined : verdict.evalResult.total,
          detailRolls: act.secret ? undefined : verdict.evalResult.rolls,
          outcome: act.secret ? undefined : verdict.outcome,
          ruleDirection: verdict.ruleDirection,
          passed: act.secret ? undefined : verdict.passed,
          comparisonText: act.secret ? '暗骰明细已加密，仅 KP 可见' : verdict.comparisonText,
          verdictText: act.secret
            ? '🔒 暗骰已掷出 · 完整点数与成败已密送 KP 裁决'
            : verdict.verdictBanner,
          adjudicatedBy: 'dice_maiden',
          requestedBy: responder.name,
          secret: Boolean(act.secret),
          pending: false,
          reason: `CSPRNG 原始骰面：[${verdict.evalResult.rolls.join(', ')}]`,
        };
        turn.toolTrace.push({
          tool: 'dice_maiden_csprng',
          summary: `${responder.name} 召唤骰娘 ${verdict.verdictBanner}`,
        });
      } else if (act.type === 'send_sticker') {
        const q = act.name.toLowerCase();
        const matched =
          stickerCatalog.find((s) => s.name.toLowerCase() === q) ||
          stickerCatalog.find(
            (s) => s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase())
          );
        if (matched) {
          aiSticker = { name: matched.name, url: matched.url };
          turn.toolTrace.push({
            tool: 'send_sticker',
            summary: `${responder.name} 发送了表情包「${matched.name}」`,
          });
        }
      } else if (act.type === 'direct_puppet') {
        const targetPuppet =
          (responder.kind === 'kp' && act.puppetName
            ? camp.puppets.find((p) => p.name.includes(act.puppetName!))
            : null) || camp.puppets.find((p) => p.id === responder.boundPuppetId);
        if (targetPuppet) {
          this.realtime.broadcastAgentActivity(
            camp,
            responder.id,
            'acting',
            `正导演「${targetPuppet.name}」登台...`,
            [
              { label: `向人偶「${targetPuppet.name}」下发导演意图`, done: true },
              { label: `等待 ${targetPuppet.llmConfig.model} 演绎舞台对白`, done: false },
            ],
            channelObj.id
          );
          const perf = await this.piPuppetHub.performPuppetTurn({
            projectId: camp.id,
            puppet: targetPuppet,
            direction: act.intent,
            camp,
          });
          const stageId = `stage-agent-${Date.now()}`;
          const agentStageEntry: StageEntry = {
            id: stageId,
            speakerId: targetPuppet.id,
            speakerName: targetPuppet.name,
            speakerKind: targetPuppet.roleType === 'npc' ? 'npc' : 'pc',
            speakerAvatarUrl: targetPuppet.avatarUrl,
            outfitName: perf.outfitName,
            ownerNote: `由 ${responder.name} 导演`,
            timestamp: aiTs,
            location: camp.currentLocation,
            modelUsed: perf.modelUsed,
            triggeredLoreIds: perf.triggeredLoreIds,
            ephemeralDirection: act.intent,
            activeSwipe: 0,
            swipes: perf.swipes,
          };
          camp.stageEntries.push(agentStageEntry);
          await this.piPuppetHub.injectStageBeat(camp.id, agentStageEntry, targetPuppet.id);
          aiStageJumpId = stageId;
          turn.toolTrace.push({
            tool: 'direct_puppet',
            summary: `${responder.name} 导演「${targetPuppet.name}」完成舞台演出`,
          });
        }
      } else if (act.type === 'create_channel') {
        const resolvedIds = new Set<string>([responder.id]);
        for (const rawName of act.memberNames) {
          const q = rawName.toLowerCase();
          const found = camp.agents.find(
            (a) =>
              a.name.toLowerCase() === q ||
              (a.boundPuppetName && a.boundPuppetName.toLowerCase() === q) ||
              a.name.toLowerCase().includes(q) ||
              (a.boundPuppetName && a.boundPuppetName.toLowerCase().includes(q))
          );
          if (found) resolvedIds.add(found.id);
        }
        const memberIds = Array.from(resolvedIds);
        if (memberIds.length >= 2) {
          let targetCh =
            act.kind === 'dm' && memberIds.length === 2
              ? camp.channels.find(
                  (c) =>
                    c.kind === 'dm' &&
                    c.memberIds.length === 2 &&
                    memberIds.every((id) => c.memberIds.includes(id))
                )
              : undefined;
          if (!targetCh) {
            const otherNames = memberIds
              .filter((id) => id !== responder.id)
              .map((id) => camp.agents.find((a) => a.id === id)?.name || id);
            targetCh = {
              id: `${act.kind}-${Date.now().toString(36)}`,
              name:
                act.name ||
                (act.kind === 'dm'
                  ? `私聊 · ${responder.name}&${otherNames[0] || '成员'}`
                  : `群聊 · ${otherNames.join('+')}`),
              kind: act.kind,
              memberIds,
              createdBy: responder.id,
              description: `由 ${responder.name} 发起，成员：${memberIds.map((id) => camp.agents.find((a) => a.id === id)?.name || id).join('、')}`,
              createdAt: new Date().toISOString(),
            };
            camp.channels.push(targetCh);
          }
          if (act.openingMessage) {
            camp.tableMessages.push({
              id: `ooc-ch-open-${Date.now()}`,
              channel: targetCh.id,
              authorId: responder.id,
              authorName: responder.name,
              authorAvatarUrl: responder.avatarUrl,
              authorKind: responder.kind === 'kp' ? 'kp' : 'ai_pl',
              roleHint: act.kind === 'dm' ? '发起私聊' : '发起群聊',
              timestamp: aiTs,
              isWhisper: true,
              body: act.openingMessage,
            });
          }
          turn.toolTrace.push({
            tool: 'create_channel',
            summary: `${responder.name} 拉起了${act.kind === 'dm' ? '私聊' : '群聊'}「${targetCh.name}」`,
          });
        }
      } else if (act.type === 'change_outfit') {
        const targetPuppet =
          (responder.kind === 'kp' && act.puppetName
            ? camp.puppets.find((p) => p.name.includes(act.puppetName!))
            : null) || camp.puppets.find((p) => p.id === responder.boundPuppetId);
        if (targetPuppet) {
          const q = act.outfitName.toLowerCase();
          const outfit = targetPuppet.outfits.find(
            (o) =>
              o.name.toLowerCase() === q ||
              o.name.toLowerCase().includes(q) ||
              q.includes(o.name.toLowerCase())
          );
          if (outfit) {
            outfit.unlocked = true;
            targetPuppet.activeOutfitId = outfit.id;
            if (outfit.avatarUrl) targetPuppet.avatarUrl = outfit.avatarUrl;
            turn.toolTrace.push({
              tool: 'change_outfit',
              summary: `${responder.name} 为「${targetPuppet.name}」换装为「${outfit.name}」`,
            });
          }
        }
      } else if (act.type === 'flag_rule') {
        const rule = camp.rules.find(
          (r) => r.clauseNo.includes(act.clauseNo) || act.clauseNo.includes(r.clauseNo)
        );
        if (rule) {
          rule.flagged = true;
          if (act.flagNote) rule.anomalyNote = act.flagNote;
          turn.toolTrace.push({
            tool: 'flag_rule',
            summary: `${responder.name} 在《规则手账》标红了「${rule.clauseNo}」`,
          });
        }
      } else if (act.type === 'kp_narrate' && responder.kind === 'kp') {
        const mins = Math.max(0, Math.min(180, act.advanceMinutes ?? 0));
        if (mins > 0) {
          const [hh, mm] = camp.currentTime.split(':').map(Number);
          const nextTotal =
            (Number.isFinite(hh) ? hh : 16) * 60 + (Number.isFinite(mm) ? mm : 40) + mins;
          camp.currentTime = `${String(Math.floor(nextTotal / 60) % 24).padStart(2, '0')}:${String(nextTotal % 60).padStart(2, '0')}`;
        }
        if (typeof act.advanceClock === 'number' && act.advanceClock !== 0) {
          camp.clockProgress = Math.max(0, Math.min(6, camp.clockProgress + act.advanceClock));
        }
        if (act.location) camp.currentLocation = act.location;
        const stageId = `stage-kp-${Date.now()}`;
        camp.stageEntries.push({
          id: stageId,
          speakerId: responder.id,
          speakerName: '旁白 · KP',
          speakerKind: 'narrator',
          timestamp: aiTs,
          location: camp.currentLocation,
          modelUsed: `KP Tool · ${responder.llmConfig.model}`,
          triggeredLoreIds: [],
          activeSwipe: 0,
          swipes: [act.narration],
        });
        aiStageJumpId = stageId;
        turn.toolTrace.push({
          tool: 'kp_narrate',
          summary: `KP 推进舞台剧情（${camp.currentLocation} ${camp.currentTime}，时钟 ${camp.clockProgress}/6）`,
        });
        this.realtime.broadcastCampaign(camp);

        // Automatically wake up in-scene puppets sequentially via System One to react to KP's new stage beat
        if (!(turn.actions || []).some((a) => a.type === 'direct_puppet')) {
          const reacted = await this.stage.triggerStagePuppetReactions({
            camp,
            narrationSummary: act.narration,
            maxPuppets: Math.min(4, camp.puppets.length),
            channelId: channelObj.id,
          });
          if (reacted.length > 0) {
            turn.toolTrace.push({
              tool: 'stage_auto_react',
              summary: `System One 顺序唤醒舞台人偶接戏：${reacted.join(' → ')}`,
            });
          }
        }
      } else if (act.type === 'kp_request_check' && responder.kind === 'kp') {
        aiRollCard = {
          id: `roll-kp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          actorName: act.actorName,
          skill: act.skill,
          expression: act.expression || '1d100',
          target: act.target ?? 65,
          pending: true,
          reason: act.reason || `KP 要求进行「${act.skill}」检定`,
        };
        turn.toolTrace.push({
          tool: 'kp_request_check',
          summary: `KP 向「${act.actorName}」发起 ${act.skill} (${act.expression || '1d100'} <= ${act.target ?? 65}) 检定`,
        });
      } else if (act.type === 'kp_unlock_lore' && responder.kind === 'kp') {
        const loreEntry = camp.lore.find(
          (l) => l.id === act.loreId || l.title.includes(act.loreId)
        );
        if (loreEntry && !loreEntry.unlocked) {
          loreEntry.unlocked = true;
          turn.toolTrace.push({
            tool: 'kp_unlock_lore',
            summary: `KP 解锁 L2 世界书《${loreEntry.title}》`,
          });
        }
      } else if (act.type === 'kp_update_quest' && responder.kind === 'kp') {
        const quest = camp.quests.find(
          (q) => q.id === act.questTitleOrId || q.title.includes(act.questTitleOrId)
        );
        if (quest) {
          const obj = quest.objectives.find((o) => o.text.includes(act.objectiveText));
          if (obj) obj.done = act.done !== false;
          else {
            quest.objectives.push({
              id: `obj-${Date.now().toString(36)}`,
              text: act.objectiveText,
              done: act.done !== false,
            });
          }
          if (quest.objectives.length > 0 && quest.objectives.every((o) => o.done)) {
            quest.status = 'completed';
          }
          turn.toolTrace.push({
            tool: 'kp_update_quest',
            summary: `KP 更新任务卡《${quest.title}》：${act.objectiveText}`,
          });
        }
      } else if (act.type === 'kp_move_zone' && responder.kind === 'kp') {
        const zone = camp.zones.find((z) => z.name.includes(act.zoneName));
        if (zone) {
          for (const z of camp.zones) {
            if (z.status === 'current') z.status = 'explored';
          }
          zone.status = 'current';
          camp.currentLocation = zone.name.replace('（当前位置）', '');
          turn.toolTrace.push({
            tool: 'kp_move_zone',
            summary: `KP 将小队地图位置切换至「${camp.currentLocation}」`,
          });
        }
      } else if (act.type === 'kp_spawn_widget' && responder.kind === 'kp') {
        if (act.widgetId) {
          const existing = camp.widgets.find((w) => w.id === act.widgetId);
          if (existing) {
            camp.activeWidgetId = existing.id;
            turn.toolTrace.push({
              tool: 'kp_spawn_widget',
              summary: `KP 切换右侧沙箱组件为「${existing.title}」`,
            });
          }
        } else if (act.html && act.title) {
          const newWidgetId = `widget-kp-${Date.now().toString(36)}`;
          camp.widgets.push({
            id: newWidgetId,
            title: act.title,
            description: act.summary || 'KP 热生成的动态沙箱组件',
            author: responder.name,
            html: act.html,
          });
          camp.activeWidgetId = newWidgetId;
          turn.toolTrace.push({
            tool: 'kp_spawn_widget',
            summary: `KP 热生成并挂载了新沙箱组件「${act.title}」`,
          });
        }
      } else if (act.type === 'kp_edit_puppet' && responder.kind === 'kp') {
        const targetPuppet = camp.puppets.find(
          (p) => p.name === act.puppetName || p.name.includes(act.puppetName) || p.id === act.puppetName
        );
        if (targetPuppet) {
          const sp = targetPuppet.stateProjection;
          const notes: string[] = [];
          if (act.skills) {
            sp.skills = { ...(sp.skills || {}), ...act.skills };
            notes.push(
              `补齐技能 ${Object.entries(act.skills)
                .map(([k, v]) => `${k}:${v}`)
                .join('、')}`
            );
          }
          if (typeof act.hpDelta === 'number' && act.hpDelta !== 0) {
            sp.hp = Math.max(0, Math.min(sp.hpMax, sp.hp + act.hpDelta));
            notes.push(`体力 ${act.hpDelta > 0 ? `+${act.hpDelta}` : act.hpDelta}`);
          }
          if (typeof act.cognitionDelta === 'number' && act.cognitionDelta !== 0) {
            sp.cognition = Math.max(0, Math.min(sp.cognitionMax, sp.cognition + act.cognitionDelta));
            notes.push(`认知 ${act.cognitionDelta > 0 ? `+${act.cognitionDelta}` : act.cognitionDelta}`);
          }
          if (act.condition) {
            sp.condition = act.condition;
            notes.push(`状态改为「${act.condition}」`);
          }
          if (act.addInventory?.length) {
            for (const item of act.addInventory) {
              if (!sp.inventory.includes(item)) sp.inventory.push(item);
            }
            notes.push(`新增持物：${act.addInventory.join('、')}`);
          }
          if (act.removeInventory?.length) {
            sp.inventory = sp.inventory.filter((x) => !act.removeInventory!.includes(x));
            notes.push(`移除持物：${act.removeInventory.join('、')}`);
          }
          if (act.descriptionAppend) {
            targetPuppet.description = `${targetPuppet.description.trimEnd()}\n${act.descriptionAppend}`;
            notes.push('补充角色卡设定');
          }
          turn.toolTrace.push({
            tool: 'kp_edit_puppet',
            summary: `KP 临时搓卡/修改「${targetPuppet.name}」：${act.note || notes.join('，') || '已更新角色卡'}`,
          });
        }
      } else if (act.type === 'kp_write_project_file' && responder.kind === 'kp') {
        const rootDir = path.resolve(store.getProjectDir());
        const cleanedRel = act.relativePath.replace(/^\/+/, '');
        const absTarget = path.resolve(rootDir, cleanedRel);
        const isSafe =
          absTarget.startsWith(rootDir + path.sep) &&
          !cleanedRel.includes('..') &&
          !cleanedRel.endsWith('.sqlite') &&
          !cleanedRel.endsWith('.sqlite-wal') &&
          !cleanedRel.endsWith('.sqlite-shm');
        if (isSafe) {
          fs.mkdirSync(path.dirname(absTarget), { recursive: true });
          fs.writeFileSync(absTarget, act.content, 'utf8');
          // Sync back known JSON entity files into live snapshot so store.save() won't overwrite KP's edit
          try {
            if (cleanedRel.startsWith('puppets/') && cleanedRel.endsWith('.json')) {
              const parsed = JSON.parse(act.content) as PuppetCard;
              const idx = camp.puppets.findIndex((p) => p.id === parsed.id);
              if (idx >= 0) camp.puppets[idx] = parsed;
              else if (parsed.id && parsed.name) camp.puppets.push(parsed);
            } else if (cleanedRel.startsWith('lore/') && cleanedRel.endsWith('.json')) {
              const parsed = JSON.parse(act.content) as LoreEntry;
              const idx = camp.lore.findIndex((l) => l.id === parsed.id);
              if (idx >= 0) camp.lore[idx] = parsed;
              else if (parsed.id && parsed.title) camp.lore.push(parsed);
            } else if (cleanedRel.startsWith('quests/') && cleanedRel.endsWith('.json')) {
              const parsed = JSON.parse(act.content) as QuestCard;
              const idx = camp.quests.findIndex((q) => q.id === parsed.id);
              if (idx >= 0) camp.quests[idx] = parsed;
              else if (parsed.id && parsed.title) camp.quests.push(parsed);
            } else if (cleanedRel === 'handouts/rules.json') {
              camp.rules = JSON.parse(act.content) as RuleClause[];
            } else if (cleanedRel === 'map/zones.json') {
              camp.zones = JSON.parse(act.content) as MapZone[];
            }
          } catch {
            // Non-JSON or partial file saved directly to disk
          }
          turn.toolTrace.push({
            tool: 'kp_write_project_file',
            summary: `KP 修改项目文件：${cleanedRel}`,
          });
        }
      }
    }

    responder.sessionCheckpoint = `${turn.checkpointId} · sqlite WAL synced`;
    const hadError = Boolean(turn.failed) || turn.toolTrace.some((t) => t.tool.includes('error'));
    responder.activityState = hadError ? 'error' : 'idle';
    responder.activityChannelId = undefined;
    responder.activitySteps = undefined;
    responder.activityStartedAt = undefined;
    if (!turn.selfMutation?.status) {
      responder.status = hadError ? '模型调用异常' : '待命 · 笔记已落盘';
    }

    const newMsg: TableMessage = {
      id: replaceMessageId || `ooc-ai-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      channel: channelObj.id,
      authorId: responder.id,
      authorName: responder.name,
      authorAvatarUrl: responder.avatarUrl,
      authorKind: responder.kind === 'kp' ? 'kp' : 'ai_pl',
      roleHint:
        channelObj.kind === 'dm'
          ? '私聊回应'
          : responder.kind === 'kp'
            ? '主持人'
            : `控 ${responder.boundPuppetName}`,
      timestamp: aiTs,
      isWhisper: channelObj.kind !== 'main',
      toolTrace: turn.toolTrace,
      body: turn.body,
      roll: aiRollCard,
      sticker: aiSticker,
      stageJumpId: aiStageJumpId,
      failed: hadError || undefined,
      retryContext: {
        promptText,
        responderId: responder.id,
        sticker,
      },
    };

    if (replaceMessageId) {
      const idx = camp.tableMessages.findIndex((m) => m.id === replaceMessageId);
      if (idx >= 0) camp.tableMessages[idx] = newMsg;
      else camp.tableMessages.push(newMsg);
    } else {
      camp.tableMessages.push(newMsg);
    }

    return { message: newMsg, endAutonomousChat: turn.endAutonomousChat };
  }

  async runTableMessageReactions(params: {
    store: ProjectStore;
    camp: CampaignSnapshot;
    channelObj: ChatChannel;
    userMsg: TableMessage;
    senderId: string;
    effectivePromptText: string;
  }): Promise<void> {
    const { store, camp, channelObj, userMsg, senderId, effectivePromptText } = params;

    // 1. System One calibrated decision router evaluates ALL AI members of this channel in parallel!
    const wakePlan = await decideAgentsToWake({
      campaign: camp,
      channel: channelObj,
      latestMsg: userMsg,
    });
    const wokenIds = wakePlan.toWake.map((d) => d.agent.id);

    // 2. Silently inject `trpg_table_message` into non-woken peers (strict firewall, persisted in their .jsonl!)
    await this.piHub.injectTableMessageToPeers(camp.id, userMsg, {
      triggerTurn: false,
      excludeAgentIds: wokenIds,
    });

    // 3. Wake each selected agent with perspective-anchored `trpg_table_message` (no pronoun confusion, no duplicate cascade injection!)
    // Also lock explicitly excluded members (from `@all![...]`) out of this turn's cascade!
    const alreadySpokeIds = new Set<string>([senderId, ...wakePlan.excludedIds]);

    const runWokenList = async (
      list: typeof wakePlan.toWake,
      msgForContent: TableMessage,
      isDirectHumanTurn: boolean,
      alreadyInjectedSilently: boolean
    ): Promise<TableMessage[]> => {
      const postedAll: TableMessage[] = [];
      for (const item of list) {
        const responder = item.agent;
        alreadySpokeIds.add(responder.id);
        const latestCampBefore = store.load();
        const liveChBefore = latestCampBefore.channels.find((c) => c.id === channelObj.id) || channelObj;
        const liveResp = latestCampBefore.agents.find((a) => a.id === responder.id) || responder;

        if (liveResp.llmConfig.mode === 'demo' && !shouldUseAcpForAgent(liveResp, latestCampBefore)) {
          const { message } = await this.executeSingleAgentTurn({
            store,
            camp: latestCampBefore,
            channelObj: liveChBefore,
            responder: liveResp,
            promptText: msgForContent.body || effectivePromptText,
            sticker: msgForContent.sticker,
          });
          store.save(latestCampBefore);
          this.realtime.broadcastCampaign(latestCampBefore);
          postedAll.push(message);
        } else {
          const speakerLabel = formatMessageAuthorForAi(
            latestCampBefore,
            msgForContent,
            liveResp.id
          );
          const contentPayload = alreadyInjectedSilently
            ? `[接麦唤醒 · 频道「${liveChBefore.name}」(channelId=${liveChBefore.id}) · 剧情时间 ${latestCampBefore.currentTime}]\n同桌的「${speakerLabel}」刚刚发送了上一条桌边消息（已在你的上下文中）。请严格站在你自己「${liveResp.name}」${liveResp.kind === 'kp' ? '（主持人）' : `（控「${liveResp.boundPuppetName}」）`}的视角决定是否调用 \`post_table_message(channelId="${liveChBefore.id}", ...)\` 自然接话；无需补充则直接结束本轮。`
            : this.piHub.buildTableCustomMessageContent(
                latestCampBefore,
                store,
                liveChBefore,
                msgForContent,
                { viewerAgentId: liveResp.id, wakeToRespond: true }
              );
          const turnRes = await this.piHub.runAgentTurn({
            projectId: camp.id,
            agentId: liveResp.id,
            channelId: liveChBefore.id,
            customType: alreadyInjectedSilently ? 'trpg_cascade_wake' : 'trpg_table_message',
            content: contentPayload,
            details: {
              channelId: liveChBefore.id,
              channelName: liveChBefore.name,
              authorId: msgForContent.authorId,
              authorName: msgForContent.authorName,
              messageId: msgForContent.id,
              wakeProbability: item.probability,
              wakeSource: item.source,
            },
            forcePostIfUnposted: isDirectHumanTurn && item.source === 'mention',
          });
          const latestCamp = store.load();
          for (const pid of turnRes.postedMessageIds) {
            const found = latestCamp.tableMessages.find((m) => m.id === pid && !m.failed);
            if (found) postedAll.push(found);
          }
        }
      }
      return postedAll;
    };

    const maxCascade = Math.max(
      0,
      Math.min(5, Math.round(camp.modelConfig.systemOne?.maxCascadeDepth ?? 2))
    );
    const cascadeFrame =
      wakePlan.toWake.length > 0
        ? this.campaignDirector?.pushTableCascade(camp.id, {
            channelId: channelObj.id,
            maxSteps: maxCascade + 1,
            detail: `首波唤醒：${wakePlan.toWake.map((w) => w.agent.name).join('、')}`,
          })
        : undefined;

    try {
      let lastWavePosted = await runWokenList(wakePlan.toWake, userMsg, true, false);

      // 4. Natural System One cascade governed by Composable Campaign Director Stack:
      //    If KP pushed a `pending_check` frame in wave 1, `shouldYieldFrame` immediately pauses
      //    outer cascade waves so the floor cleanly returns to the player!
      for (let depth = 0; depth < maxCascade && lastWavePosted.length > 0; depth++) {
        if (this.isHumanPreempted(camp.id, channelObj.id)) {
          break;
        }
        if (cascadeFrame && this.campaignDirector) {
          const gate = await this.campaignDirector.shouldYieldFrame(camp.id, cascadeFrame.id, {
            step: depth + 1,
            maxSteps: maxCascade + 1,
          });
          if (gate.shouldYield) break;
        }
        const triggerMsg = lastWavePosted[lastWavePosted.length - 1];
        const latestCamp = store.load();
        const liveCh = latestCamp.channels.find((c) => c.id === channelObj.id) || channelObj;
        const nextPlan = await decideAgentsToWake({
          campaign: latestCamp,
          channel: liveCh,
          latestMsg: triggerMsg,
          alreadySpokeIds,
        });
        if (nextPlan.yieldToHuman || nextPlan.toWake.length === 0) break;
        if (cascadeFrame) {
          this.campaignDirector?.advanceFrame(camp.id, cascadeFrame.id, {
            step: depth + 2,
            detail: `接力第 ${depth + 1}/${maxCascade} 跳 · ${nextPlan.toWake.map((w) => w.agent.name).join('、')}`,
          });
        }
        // Peers ALREADY received `triggerMsg` silently when `post_table_message` ran — wake cleanly without duplicating `triggerMsg`!
        lastWavePosted = await runWokenList(nextPlan.toWake, triggerMsg, false, true);
      }
    } finally {
      if (cascadeFrame) {
        this.campaignDirector?.finishFrame(camp.id, cascadeFrame.id);
      }
    }
  }

  async runFreeChatLoop(params: {
    store: ProjectStore;
    camp: CampaignSnapshot;
    channelObj: ChatChannel;
    eligibleAll: PiAgentProfile[];
    maxTurns: number;
  }): Promise<number> {
    const { store, camp, channelObj, eligibleAll, maxTurns } = params;

    const stopKey = `${camp.id}:${channelObj.id}`;
    this.freeChatStopRequested.delete(stopKey);

    const freeFrame = this.campaignDirector?.pushFreeChat(camp.id, {
      channelId: channelObj.id,
      maxSteps: maxTurns,
      detail: `频道「${channelObj.name}」自由讨论`,
    });

    let lastSpeakerId =
      camp.tableMessages
        .filter((m) => m.channel === channelObj.id && !m.failed)
        .slice(-1)[0]?.authorId || '';
    let completedTurns = 0;

    try {
      for (let turnIdx = 1; turnIdx <= maxTurns; turnIdx++) {
        if (
          this.freeChatStopRequested.has(stopKey) ||
          this.isHumanPreempted(camp.id, channelObj.id)
        ) {
          break;
        }
        if (freeFrame && this.campaignDirector?.isFrameAborted(freeFrame.id)) break;

        const liveCamp = store.load();
        const liveCh = liveCamp.channels.find((c) => c.id === channelObj.id) || channelObj;
        const latestMsg = liveCamp.tableMessages
          .filter((m) => m.channel === liveCh.id && !m.failed)
          .slice(-1)[0];
        const triggerText = latestMsg
          ? `${latestMsg.authorName}刚刚说：${latestMsg.body}`
          : `大家在「${liveCh.name}」聊一聊当前「${liveCamp.currentLocation}」怎么破局。`;

        let nextResponder: PiAgentProfile | undefined;
        if (latestMsg) {
          const freePlan = await decideAgentsToWake({
            campaign: liveCamp,
            channel: liveCh,
            latestMsg,
            alreadySpokeIds: new Set(lastSpeakerId ? [lastSpeakerId] : []),
          });
          // Natural floor control: stop free chat if System One decides the floor should yield to the human player
          if (turnIdx > 1 && freePlan.yieldToHuman) break;
          nextResponder = freePlan.toWake[0]?.agent || freePlan.allDecisions[0]?.agent;
        }
        if (!nextResponder) {
          nextResponder = selectChannelResponder(liveCamp, liveCh, triggerText, lastSpeakerId) || undefined;
        }
        if (!nextResponder || (eligibleAll.length > 1 && nextResponder.id === lastSpeakerId)) {
          const candidates = eligibleAll.filter((a) => a.id !== lastSpeakerId);
          nextResponder = candidates[(turnIdx - 1) % candidates.length] || eligibleAll[0];
        }

        if (
          this.freeChatStopRequested.has(stopKey) ||
          this.isHumanPreempted(camp.id, channelObj.id)
        ) {
          break;
        }
        if (freeFrame) {
          this.campaignDirector?.advanceFrame(camp.id, freeFrame.id, {
            step: turnIdx,
            detail: `第 ${turnIdx}/${maxTurns} 轮 · ${nextResponder.name}`,
          });
        }

        if (nextResponder.llmConfig.mode === 'demo' && !shouldUseAcpForAgent(nextResponder, liveCamp)) {
          const { message, endAutonomousChat } = await this.executeSingleAgentTurn({
            store,
            camp: liveCamp,
            channelObj: liveCh,
            responder: nextResponder,
            promptText: triggerText,
          });
          store.save(liveCamp);
          this.realtime.broadcastCampaign(liveCamp);
          lastSpeakerId = nextResponder.id;
          completedTurns++;
          if (message.failed || endAutonomousChat || this.freeChatStopRequested.has(stopKey)) break;
        } else {
          const safeTrigger = latestMsg
            ? `${formatMessageAuthorForAi(liveCamp, latestMsg, nextResponder.id)}刚刚说：${latestMsg.body}`
            : triggerText;
          const freeActionHint =
            nextResponder.kind === 'kp'
              ? '接话、吐槽、召唤骰娘裁决、发检定卡、改笔记或推进剧情'
              : '以自己玩家身份接话、吐槽、查笔记、导演自己的角色或向 @KP 申报行动';
          const turnRes = await this.piHub.runAgentTurn({
            projectId: liveCamp.id,
            agentId: nextResponder.id,
            channelId: liveCh.id,
            customType: 'trpg_free_chat_wake',
            content: `[自由开麦 · 频道「${liveCh.name}」(channelId=${liveCh.id}) 第 ${turnIdx}/${maxTurns} 轮 · 剧情时间 ${liveCamp.currentTime}]\n最新动态：${safeTrigger}\n你是「${nextResponder.name}」${nextResponder.kind === 'kp' ? '（主持人）' : `（控「${nextResponder.boundPuppetName}」）`}。如果你想${freeActionHint}，请自由调用工具并通过 \`post_table_message\` 发言；如果你觉得讨论已告一段落或该等人类玩家表态，可以不调 \`post_table_message\` 直接结束本轮（自然停机）。`,
            details: { channelId: liveCh.id, turnIdx, maxTurns },
            forcePostIfUnposted: false,
          });
          lastSpeakerId = nextResponder.id;
          completedTurns++;
          const silent = turnRes.postedMessageIds.length === 0;
          if (freeFrame && this.campaignDirector) {
            const gate = await this.campaignDirector.shouldYieldFrame(camp.id, freeFrame.id, {
              step: turnIdx,
              maxSteps: maxTurns,
              silent,
              failed: turnRes.failed,
            });
            if (gate.shouldYield) break;
          } else if (turnRes.failed || silent || this.freeChatStopRequested.has(stopKey)) {
            break;
          }
        }
      }
    } finally {
      this.freeChatStopRequested.delete(stopKey);
      if (freeFrame) {
        this.campaignDirector?.finishFrame(camp.id, freeFrame.id);
      }
    }
    return completedTurns;
  }
}
