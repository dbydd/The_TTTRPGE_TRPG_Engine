import type { ProjectManager } from '../db/projectManager';
import { callSingleTurnCompletion } from '../engine/llmParams';
import type { PiPuppetHub } from '../engine/piPuppetHub';
import { resolveModelProtocol } from '../engine/providerProtocol';
import { decideNextStagePuppet } from '../engine/systemOne';
import type { BridgeLogItem, CampaignSnapshot, ModelApiProtocol, PiAgentProfile, StageEntry } from '../types';
import type { CampaignDirectorService } from './campaignDirectorService';
import { getHumanBoundPuppet, getKpAgent, nowLabel } from './context';
import type { RealtimeHub } from './realtimeHub';

export interface StageOrchestratorDeps {
  projects: ProjectManager;
  realtime: RealtimeHub;
  piPuppetHub: PiPuppetHub;
  injectStageEventToAll: (projectId: string, entry: StageEntry, excludeAgentId?: string) => Promise<void>;
  campaignDirector?: CampaignDirectorService;
}

export interface PublishStageEntryParams {
  camp: CampaignSnapshot;
  entry: StageEntry;
  excludePuppetId?: string;
  excludeAgentId?: string;
  bridgeLog?: BridgeLogItem;
}

export interface TriggerStagePuppetReactionsParams {
  camp: CampaignSnapshot;
  narrationSummary: string;
  primaryActorName?: string;
  excludePuppetIds?: string[];
  maxPuppets?: number;
  /** Explicit multi-beat budget (can exceed puppet count when `allowReentry` is true). */
  maxBeats?: number;
  /** Allow characters to speak multiple times across beats for back-and-forth dramatic interplay. */
  allowReentry?: boolean;
  /** Whether System One may end the scene early before `maxBeats` is exhausted (default `!allowReentry`). */
  respectEarlyEnd?: boolean;
  /** Last speaker ID before this run started (prevents immediate back-to-back monologue without permanent lockout). */
  initialLastSpeakerId?: string;
  channelId?: string;
  respectManualMode?: boolean;
  requireFirstActor?: boolean;
}

export class StageOrchestrator {
  readonly stageCascadeStopSet = new Set<string>();
  private readonly projects: ProjectManager;
  private readonly realtime: RealtimeHub;
  private readonly piPuppetHub: PiPuppetHub;
  private readonly injectStageEventToAll: (
    projectId: string,
    entry: StageEntry,
    excludeAgentId?: string
  ) => Promise<void>;
  private readonly campaignDirector?: CampaignDirectorService;

  constructor(deps: StageOrchestratorDeps) {
    this.projects = deps.projects;
    this.realtime = deps.realtime;
    this.piPuppetHub = deps.piPuppetHub;
    this.injectStageEventToAll = deps.injectStageEventToAll;
    this.campaignDirector = deps.campaignDirector;
  }

  /**
   * Single canonical Stage publishing pipeline:
   * append entry -> optional bridge log -> persist -> broadcast -> stream to puppets -> stream to OOC agents.
   */
  async publishStageEntry(params: PublishStageEntryParams): Promise<StageEntry> {
    const { camp, entry, excludePuppetId, excludeAgentId, bridgeLog } = params;
    if (
      entry.presentPuppetIds === undefined &&
      camp.presentPuppetIds &&
      camp.presentPuppetIds.length > 0
    ) {
      entry.presentPuppetIds = [...camp.presentPuppetIds];
    }
    camp.stageEntries.push(entry);
    if (bridgeLog) {
      camp.bridgeLogs.push(bridgeLog);
    }
    this.projects.getStore().save(camp);
    this.realtime.broadcastCampaign(camp);
    await this.piPuppetHub.injectStageBeat(camp.id, entry, excludePuppetId);
    await this.injectStageEventToAll(camp.id, entry, excludeAgentId);
    return entry;
  }

  stopStageCascade(projectId: string): void {
    this.stageCascadeStopSet.add(projectId);
    void this.campaignDirector?.popByKind(projectId, 'stage_beat', undefined, 'stage_stop');
  }

  async generateKpStageNarration(
    camp: CampaignSnapshot,
    kpAgent: PiAgentProfile | undefined,
    scenarioPrompt: string,
    fallbackText: string
  ): Promise<{ text: string; modelUsed: string }> {
    const candidates: Array<{
      baseUrl: string;
      apiKey: string;
      model: string;
      api: ModelApiProtocol;
    }> = [];
    if (
      kpAgent &&
      kpAgent.llmConfig.mode === 'openai_live' &&
      kpAgent.llmConfig.baseUrl &&
      kpAgent.llmConfig.model
    ) {
      candidates.push({
        baseUrl: kpAgent.llmConfig.baseUrl,
        apiKey: kpAgent.llmConfig.apiKey || '',
        model: kpAgent.llmConfig.model,
        api: resolveModelProtocol(
          kpAgent.llmConfig.api,
          kpAgent.llmConfig.baseUrl,
          camp.modelConfig.providers,
          camp.modelConfig.agentApi
        ),
      });
    }
    const fbUrl =
      kpAgent?.llmConfig.fallbackBaseUrl ||
      camp.modelConfig.fallbackBaseUrl ||
      camp.modelConfig.puppetBaseUrl;
    const fbModel =
      kpAgent?.llmConfig.fallbackModel ||
      camp.modelConfig.fallbackModel ||
      camp.modelConfig.puppetModel;
    const fbKey =
      kpAgent?.llmConfig.fallbackApiKey ||
      camp.modelConfig.fallbackApiKey ||
      camp.modelConfig.puppetApiKey ||
      '';
    const fbApi = resolveModelProtocol(
      kpAgent?.llmConfig.fallbackApi || camp.modelConfig.fallbackApi || camp.modelConfig.puppetApi,
      fbUrl,
      camp.modelConfig.providers
    );
    if (fbUrl && fbModel && !candidates.some((c) => c.baseUrl === fbUrl && c.model === fbModel)) {
      candidates.push({ baseUrl: fbUrl, apiKey: fbKey, model: fbModel, api: fbApi });
    }

    const recentStage = camp.stageEntries
      .slice(-6)
      .map((e) => `${e.speakerName}：${e.swipes[e.activeSwipe]}`)
      .join('\n\n');
    const recentTable = camp.tableMessages
      .filter((m) => !m.failed)
      .slice(-6)
      .map((m) => `${m.authorName}：${m.body}`)
      .join('\n');

    const systemPrompt = `你是跑团《${camp.title}》的主持人 KP（人偶舞台区旁白视角）。当前地点：${camp.currentLocation}，时间：${camp.currentTime}，时钟 ${camp.clockProgress}/6。请用纯中文第三人称文学叙事（150~280字）把刚刚在桌边敲定的动作或检定结果完整演绎出来，不要出现 OOC 说明或协议标签。`;
    const userPrompt = `[最近舞台画面]\n${recentStage}\n\n[最近桌边讨论与行动]\n${recentTable}\n\n[本轮需要完整同步至舞台的结果]\n${scenarioPrompt}`;

    for (const cand of candidates) {
      const result = await callSingleTurnCompletion({
        api: cand.api,
        baseUrl: cand.baseUrl,
        apiKey: cand.apiKey,
        model: cand.model,
        systemPrompt,
        userPrompt,
        temperature: kpAgent?.llmConfig.temperature ?? 0.8,
        knobs: kpAgent?.llmConfig,
        timeoutMs: 90000,
      });
      if (result.ok && result.text) {
        return { text: result.text, modelUsed: `Live · ${result.modelUsed}` };
      }
    }
    return { text: fallbackText, modelUsed: 'KP Bridge (role: user)' };
  }

  async triggerStagePuppetReactions(
    params: TriggerStagePuppetReactionsParams
  ): Promise<string[]> {
    const {
      camp,
      narrationSummary,
      primaryActorName,
      excludePuppetIds = [],
      maxPuppets,
      maxBeats,
      allowReentry = false,
      respectEarlyEnd,
      initialLastSpeakerId,
      channelId,
      respectManualMode = true,
      requireFirstActor = true,
    } = params;
    const kpAgent = getKpAgent(camp);
    const humanPuppet = getHumanBoundPuppet(camp);
    const reactedNames: string[] = [];
    const alreadyActedIds: string[] = [];
    const speakCounts: Record<string, number> = {};
    let lastSpeakerId = initialLastSpeakerId;

    this.stageCascadeStopSet.delete(camp.id);

    // Respect split-party scene presence: exclude absent puppets when `camp.presentPuppetIds` is set.
    const effectiveExclude = new Set(excludePuppetIds);
    const hasSplitParty = Boolean(camp.presentPuppetIds && camp.presentPuppetIds.length > 0);
    if (hasSplitParty) {
      const presentSet = new Set(camp.presentPuppetIds!);
      for (const p of camp.puppets) {
        if (!presentSet.has(p.id)) {
          effectiveExclude.add(p.id);
        }
      }
    }

    // Respect human `亲演` (manual) mode: do not hijack human's puppet during automatic reactions,
    // unless excluding it would leave zero eligible puppets on stage.
    if (respectManualMode && camp.humanControlMode === 'manual' && humanPuppet) {
      const others = camp.puppets.filter(
        (p) => p.id !== humanPuppet.id && !effectiveExclude.has(p.id)
      );
      if (others.length > 0) {
        effectiveExclude.add(humanPuppet.id);
      }
    }

    const eligibleCount = Math.max(
      1,
      camp.puppets.filter((p) => !effectiveExclude.has(p.id)).length
    );
    const requestedBeats = maxBeats ?? maxPuppets;
    const cap = allowReentry
      ? Math.max(1, Math.min(20, Math.round(requestedBeats ?? 4)))
      : Math.max(
          1,
          Math.min(requestedBeats ?? Math.min(4, eligibleCount), eligibleCount)
        );
    const effectiveRespectEarlyEnd = respectEarlyEnd ?? !allowReentry;
    const originBeat = narrationSummary;
    let currentLatestBeat = narrationSummary;
    const stageFrame = this.campaignDirector?.pushStageBeat(camp.id, {
      channelId: channelId || 'main',
      maxSteps: cap,
      detail: allowReentry ? `自由多轮顺演（${cap} 拍）` : `逐拍顺演（最多 ${cap} 拍）`,
    });

    try {
      for (let step = 0; step < cap; step++) {
        if (this.stageCascadeStopSet.has(camp.id)) {
          break;
        }
        if (stageFrame && this.campaignDirector?.isFrameAborted(stageFrame.id)) {
          break;
        }

        // System One Sequential Stage Director picks the next puppet beat-by-beat (supporting multi-round interplay!)
        const decision = await decideNextStagePuppet({
          campaign: camp,
          originBeat,
          latestBeat: currentLatestBeat,
          alreadyActedPuppetIds: alreadyActedIds,
          excludePuppetIds: [...effectiveExclude],
          primaryActorName,
          stepIndex: step,
          requireFirstActor,
          allowReentry,
          lastSpeakerId,
          speakCounts,
          respectEarlyEnd: effectiveRespectEarlyEnd,
        });

        if (decision.endSceneBeat || !decision.nextPuppet) {
          break;
        }

        const puppet = decision.nextPuppet;
        if (stageFrame) {
          this.campaignDirector?.advanceFrame(camp.id, stageFrame.id, {
            step: step + 1,
            detail: `第 ${step + 1}/${cap} 拍 · ${puppet.name}`,
          });
        }
        const ts = nowLabel();
        const ownerAgent = camp.agents.find((a) => a.id === puppet.ownerPlayerId) || kpAgent;

        if (ownerAgent) {
          this.realtime.broadcastAgentActivity(
            camp,
            ownerAgent.id,
            'acting',
            `驱动「${puppet.name}」在舞台顺演对戏（第 ${step + 1}/${cap} 拍）...`,
            [
              {
                label: `${decision.reason}（${decision.engineUsed}）`,
                done: true,
              },
              { label: `唤醒「${puppet.name}」Pi 人偶会话演绎反应`, done: false },
            ],
            channelId
          );
        }

        const prevSpeakerName = reactedNames[reactedNames.length - 1];
        const hasSpokenBefore = (speakCounts[puppet.id] ?? 0) > 0;
        const cueDirection =
          step === 0
            ? `承接刚刚发生的舞台画面与事件：「${originBeat.slice(0, 280)}」。请以「${puppet.name}」的身份自然做出戏内动作与台词回应，严守信息边界。`
            : hasSpokenBefore
              ? `承接刚刚「${prevSpeakerName}」的回应与当前舞台互动，轮到「${puppet.name}」继续接话、推进动作或追问新细节，推动对话往前发展而非重复自己先前说过的内容，严守信息边界。`
              : `承接本幕舞台进展与刚刚「${prevSpeakerName}」的演出，轮到「${puppet.name}」按顺序自然接戏做出反应、互动或推进细节，避免重复前人已说的内容，严守信息边界。`;

        const perf = await this.piPuppetHub.performPuppetTurn({
          projectId: camp.id,
          puppet,
          direction: cueDirection,
          camp,
        });

        if (ownerAgent) {
          ownerAgent.activityState = 'idle';
          ownerAgent.activityChannelId = undefined;
          ownerAgent.activitySteps = undefined;
          ownerAgent.activityStartedAt = undefined;
          ownerAgent.status =
            ownerAgent.kind === 'kp'
              ? '待命中 · 监控双区事件'
              : ownerAgent.kind === 'human_pl'
                ? `在线 · ${camp.humanControlMode === 'auto' ? '托演' : '导演'}模式`
                : '待命 · 舞台已接戏';
        }

        const reactEntry: StageEntry = {
          id: `stage-react-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          speakerId: puppet.id,
          speakerName: puppet.name,
          speakerKind: puppet.roleType === 'npc' ? 'npc' : 'pc',
          speakerAvatarUrl: puppet.avatarUrl,
          outfitName: perf.outfitName,
          ownerNote:
            puppet.roleType === 'npc'
              ? 'KP 调度 NPC 顺演'
              : puppet.id === humanPuppet?.id
                ? '我方人偶自动顺演'
                : `${puppet.ownerDisplayName} 自动顺演`,
          timestamp: ts,
          location: camp.currentLocation,
          modelUsed: perf.modelUsed,
          triggeredLoreIds: perf.triggeredLoreIds,
          activeSwipe: 0,
          swipes: perf.swipes,
        };

        alreadyActedIds.push(puppet.id);
        speakCounts[puppet.id] = (speakCounts[puppet.id] ?? 0) + 1;
        lastSpeakerId = puppet.id;
        reactedNames.push(puppet.name);
        currentLatestBeat = `${puppet.name}：${perf.swipes[0]}`;

        if (stageFrame) {
          camp.directorStack = this.campaignDirector!.getStackSnapshots(camp.id);
        }
        await this.publishStageEntry({
          camp,
          entry: reactEntry,
          excludePuppetId: puppet.id,
        });

        if (stageFrame && this.campaignDirector) {
          const check = await this.campaignDirector.shouldYieldFrame(camp.id, stageFrame.id, {
            step: step + 1,
            maxSteps: cap,
          });
          if (check.shouldYield) break;
        }
      }
    } finally {
      this.stageCascadeStopSet.delete(camp.id);
      if (stageFrame) {
        camp.directorStack = this.campaignDirector!.finishFrame(camp.id, stageFrame.id);
      }
    }
    return reactedNames;
  }
}
