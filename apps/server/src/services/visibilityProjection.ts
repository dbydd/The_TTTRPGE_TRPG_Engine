import type {
  CampaignSnapshot,
  LiveTextStreamEvent,
  RollData,
  TableMessage,
  UserRole,
} from '../types';
import { getHumanAgent } from './context';

export function parseViewerRole(raw?: string | null): UserRole {
  if (raw === 'human_kp' || raw === 'spectator' || raw === 'human_pl') {
    return raw;
  }
  return 'human_pl';
}

function redactRollForNonKp(roll: RollData | undefined): RollData | undefined {
  if (!roll) return undefined;
  const { kpOnlyVerdict: _secret, ...rest } = roll;
  if (!roll.secret) return rest;
  return {
    ...rest,
    rolled: undefined,
    detailRolls: undefined,
    outcome: undefined,
    passed: undefined,
    margin: undefined,
    achievedTierLabel: undefined,
    comparisonText: '暗骰明细已加密，仅 KP 可见',
    verdictText: roll.pending
      ? rest.verdictText
      : '🔒 暗骰已掷出 · 完整点数与成败已密送 KP 裁决',
  };
}

function projectMessageForNonKp(msg: TableMessage): TableMessage {
  if (!msg.roll) return msg;
  return {
    ...msg,
    roll: redactRollForNonKp(msg.roll),
  };
}

/**
 * Server-side role visibility projection (enforces in-campaign privacy firewall over HTTP, WS, and exports):
 * - `human_kp`: full campaign access (including L4 secrets, all channels, secret roll verdicts, all workspaces).
 * - `human_pl`: only joined channels, own workspace, L1/unlocked L2/own puppet L3 lore, public/assigned quests,
 *   redacted secret rolls, and own puppet's stage directions only.
 * - `spectator`: only public `main` channel, L1/unlocked L2 lore, public quests, zero private workspaces,
 *   zero secret roll verdicts, and zero private stage directions.
 */
export function projectCampaignForRole(
  camp: CampaignSnapshot,
  role: UserRole
): CampaignSnapshot {
  if (role === 'human_kp') {
    return camp;
  }

  const human = getHumanAgent(camp);
  const humanId = role === 'human_pl' ? human?.id || '' : '';
  const humanPuppetId = role === 'human_pl' ? human?.boundPuppetId || '' : '';

  const channels = camp.channels.filter((ch) => {
    if (ch.kind === 'main') return true;
    if (role === 'human_pl' && humanId) {
      return ch.memberIds.includes(humanId);
    }
    return false;
  });
  const visibleChannelIds = new Set(channels.map((c) => c.id));

  const tableMessages = camp.tableMessages
    .filter((m) => visibleChannelIds.has(m.channel))
    .map(projectMessageForNonKp);

  const lore = camp.lore.filter((entry) => {
    if (entry.layer === 'L1_public') return true;
    if (entry.layer === 'L2_discovered') return entry.unlocked === true;
    if (entry.layer === 'L3_puppet') {
      return role === 'human_pl' && Boolean(humanPuppetId) && entry.ownerPuppetId === humanPuppetId;
    }
    return false;
  });

  const quests = camp.quests.filter((q) => {
    if (q.kind === 'secret') return false;
    if (q.visibleTo === 'all') return true;
    return role === 'human_pl' && Boolean(humanId) && q.visibleTo === humanId;
  });

  const agents = camp.agents.map((ag) => {
    if (role === 'human_pl' && humanId && ag.id === humanId) {
      return ag;
    }
    return {
      ...ag,
      workspaceFiles: [],
    };
  });

  const stageEntries = camp.stageEntries
    .filter((entry) => {
      if (role !== 'human_pl') return true;
      if (!entry.presentPuppetIds || entry.presentPuppetIds.length === 0) return true;
      return Boolean(humanPuppetId) && entry.presentPuppetIds.includes(humanPuppetId);
    })
    .map((entry) => {
      const canSeeDirection =
        role === 'human_pl' && Boolean(humanPuppetId) && entry.speakerId === humanPuppetId;
      if (canSeeDirection || !entry.ephemeralDirection) return entry;
      const { ephemeralDirection: _hidden, ...rest } = entry;
      return rest;
    });

  const mapBoard = camp.mapBoard
    ? {
        ...camp.mapBoard,
        pins: (camp.mapBoard.pins || []).filter((p) => p.visibility !== 'kp_only'),
        strokes: (camp.mapBoard.strokes || []).filter((s) => s.visibility !== 'kp_only'),
        labels: (camp.mapBoard.labels || []).filter((l) => l.visibility !== 'kp_only'),
      }
    : undefined;

  const safeCamp: CampaignSnapshot = {
    ...camp,
    channels,
    tableMessages,
    lore,
    quests,
    agents,
    stageEntries,
    ...(mapBoard ? { mapBoard } : {}),
  };
  if (safeCamp.worldBox?.perspective === 'kp') {
    delete safeCamp.worldBox;
  }
  return safeCamp;
}

/**
 * Determines whether a live `agent_trace` CoT/tool stream event for `agentId` may be sent
 * to a client viewing with `role`. Prevents leaking KP/other-player private reasoning to PL/spectators.
 */
export function canReceiveAgentTrace(
  camp: CampaignSnapshot,
  agentId: string,
  role: UserRole
): boolean {
  if (role === 'human_kp') return true;
  if (role === 'spectator') return false;
  const human = getHumanAgent(camp);
  return Boolean(human && human.id === agentId);
}

/**
 * Determines whether a live streaming `text_stream` event (Stage performance / KP narration / Table reply)
 * may be delivered to a WebSocket client viewing with `role`.
 * Enforces both private channel isolation (table streams) and split-party presence isolation (stage streams).
 */
export function canReceiveTextStream(
  camp: CampaignSnapshot,
  event: LiveTextStreamEvent,
  role: UserRole
): boolean {
  if (role === 'human_kp') return true;

  if (event.streamType === 'table') {
    const chId = event.channelId || 'main';
    const channel = camp.channels.find((c) => c.id === chId);
    const isMain = chId === 'main' || channel?.kind === 'main';
    if (isMain) return true;
    if (role === 'spectator') return false;
    const human = getHumanAgent(camp);
    return Boolean(human && channel && channel.memberIds.includes(human.id));
  }

  // streamType === 'stage'
  if (role === 'spectator') return true;
  if (event.presentPuppetIds && event.presentPuppetIds.length > 0) {
    const human = getHumanAgent(camp);
    const humanPuppetId = human?.boundPuppetId || '';
    return Boolean(humanPuppetId && event.presentPuppetIds.includes(humanPuppetId));
  }
  return true;
}
