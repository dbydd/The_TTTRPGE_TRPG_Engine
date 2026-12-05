import fs from 'node:fs';
import path from 'node:path';
import type {
  CampaignSnapshot,
  ChatChannel,
  PiAgentProfile,
  ToolTraceStep,
} from '../types';
import { parseMentionDirectives } from './mentions';

export interface AgentSelfMutation {
  bio?: string;
  titleBadge?: string;
  avatarUrl?: string;
  accentColor?: string;
  status?: string;
  workspaceAppend?: { path: string; content: string };
}

export type AgentToolAction =
  | {
      type: 'roll_dice';
      expression: string;
      skill?: string;
      target?: number;
      secret?: boolean;
    }
  | {
      type: 'send_sticker';
      name: string;
    }
  | {
      type: 'direct_puppet';
      intent: string;
      puppetName?: string;
    }
  | {
      type: 'create_channel';
      kind: 'dm' | 'group';
      memberNames: string[];
      name?: string;
      openingMessage?: string;
    }
  | {
      type: 'change_outfit';
      outfitName: string;
      puppetName?: string;
    }
  | {
      type: 'flag_rule';
      clauseNo: string;
      flagNote?: string;
    }
  | {
      type: 'kp_narrate';
      narration: string;
      advanceMinutes?: number;
      advanceClock?: number;
      location?: string;
    }
  | {
      type: 'kp_request_check';
      actorName: string;
      skill: string;
      expression?: string;
      target?: number;
      reason?: string;
    }
  | {
      type: 'kp_unlock_lore';
      loreId: string;
    }
  | {
      type: 'kp_update_quest';
      questTitleOrId: string;
      objectiveText: string;
      done?: boolean;
    }
  | {
      type: 'kp_move_zone';
      zoneName: string;
    }
  | {
      type: 'kp_spawn_widget';
      widgetId?: string;
      title?: string;
      summary?: string;
      html?: string;
    }
  | {
      type: 'kp_edit_puppet';
      puppetName: string;
      skills?: Record<string, number>;
      hpDelta?: number;
      cognitionDelta?: number;
      condition?: string;
      addInventory?: string[];
      removeInventory?: string[];
      descriptionAppend?: string;
      note?: string;
    }
  | {
      type: 'kp_write_project_file';
      relativePath: string;
      content: string;
    };

export interface StickerCatalogEntry {
  id: string;
  name: string;
  url: string;
  caption?: string;
  source: 'project' | 'shared' | 'builtin';
}

export interface AttachedStickerVision {
  name: string;
  url: string;
  caption?: string;
  dataUrl?: string;
  filePath?: string;
}

export interface AgentTurnResult {
  responder: PiAgentProfile;
  body: string;
  toolTrace: ToolTraceStep[];
  checkpointId: string;
  selfMutation?: AgentSelfMutation;
  actions?: AgentToolAction[];
  failed?: boolean;
  endAutonomousChat?: boolean;
}

function nowTime(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Picks which AI member inside a channel should respond, respecting strict channel firewall.
 */
export function selectChannelResponder(
  campaign: CampaignSnapshot,
  channel: ChatChannel,
  userText: string,
  senderId: string
): PiAgentProfile | null {
  const eligible = campaign.agents.filter(
    (a) => a.id !== senderId && a.kind !== 'human_pl' && channel.memberIds.includes(a.id)
  );
  if (eligible.length === 0) return null;

  const lower = userText.toLowerCase();

  // 1. Explicit @all / @all![exclude] / @mention takes highest priority
  const parsedMentions = parseMentionDirectives(userText, eligible);
  if (parsedMentions.targetAgents.length > 0) {
    return parsedMentions.targetAgents[0];
  }
  const nonExcluded = eligible.filter((a) => !parsedMentions.excludedIds.has(a.id));
  if (parsedMentions.hasBroadcast && nonExcluded.length === 0) {
    return null;
  }
  const candidatePool = nonExcluded.length > 0 ? nonExcluded : eligible;

  // 2. Plain name or puppet mention
  for (const ag of candidatePool) {
    const nameLower = ag.name.toLowerCase();
    const puppetLower = (ag.boundPuppetName || '').toLowerCase();
    if (lower.includes(nameLower) || (puppetLower && lower.includes(puppetLower))) {
      return ag;
    }
  }

  // 3. In a 1v1 DM, the only other member responds
  if (channel.kind === 'dm') return candidatePool[0] ?? null;

  // 4. Progression / rules / check cues route to KP if in channel
  if (/kp|推进|剧情|下一步|继续|规则|检定|暗骰|守则|裁决|时间|发生了什么/.test(lower)) {
    const kp = candidatePool.find((a) => a.kind === 'kp');
    if (kp) return kp;
  }

  // 5. KP is also a fellow table player and can naturally chime in during open discussion
  const recentAiAuthors = campaign.tableMessages
    .filter(
      (m) => m.channel === channel.id && m.authorKind !== 'human_pl' && m.authorKind !== 'system'
    )
    .slice(-2)
    .map((m) => m.authorId);
  const fresh = candidatePool.filter((a) => !recentAiAuthors.includes(a.id));
  const finalPool = fresh.length > 0 ? fresh : candidatePool;
  return finalPool[userText.length % finalPool.length] ?? null;
}

/**
 * Applies a self-edit mutation cleanly to an agent's profile & real disk workspace.
 */
export function applySelfMutation(
  agent: PiAgentProfile,
  workspaceDir: string,
  mutation: AgentSelfMutation,
  toolTrace: ToolTraceStep[]
): void {
  const ts = nowTime();
  const changes: string[] = [];

  if (mutation.titleBadge && mutation.titleBadge !== agent.titleBadge) {
    agent.titleBadge = mutation.titleBadge;
    changes.push(`头衔改为「${mutation.titleBadge}」`);
  }
  if (mutation.bio && mutation.bio !== agent.bio) {
    agent.bio = mutation.bio;
    changes.push('更新个性签名');
  }
  if (mutation.avatarUrl && mutation.avatarUrl !== agent.avatarUrl) {
    agent.avatarUrl = mutation.avatarUrl;
    changes.push('更换个人头像');
  }
  if (mutation.accentColor && mutation.accentColor !== agent.accentColor) {
    agent.accentColor = mutation.accentColor;
    changes.push('切换名片主题色');
  }
  if (mutation.status) {
    agent.status = mutation.status;
  }

  if (mutation.workspaceAppend) {
    const rel = mutation.workspaceAppend.path.replace(/^\/+/, '').replace(/\.\./g, '');
    const normalizedPath = rel.startsWith('workspace/') ? rel : `workspace/${rel}`;
    const existing = agent.workspaceFiles.find((f) => f.path === normalizedPath);
    if (existing) {
      existing.content = `${existing.content.trimEnd()}\n\n${mutation.workspaceAppend.content}`;
    } else {
      agent.workspaceFiles.push({
        path: normalizedPath,
        content: mutation.workspaceAppend.content,
      });
    }
    const diskFile = path.join(path.dirname(workspaceDir), normalizedPath);
    fs.mkdirSync(path.dirname(diskFile), { recursive: true });
    fs.writeFileSync(
      diskFile,
      existing ? existing.content : mutation.workspaceAppend.content,
      'utf8'
    );
    changes.push(`自主写入 ${normalizedPath}`);
    toolTrace.push({
      tool: 'self_edit_workspace',
      summary: `${agent.name} 自主更新隔离文件 ${normalizedPath}`,
    });
  }

  if (changes.length > 0) {
    const summary = changes.join('，');
    agent.selfEditLogs = [
      { id: `se-${Date.now().toString(36)}`, time: ts, summary },
      ...(agent.selfEditLogs || []),
    ].slice(0, 12);
    toolTrace.push({
      tool: 'self_update_profile',
      summary: `${agent.name} 自主修改自身数据：${summary}`,
    });
  }
}

/**
 * Pure offline/demo table-turn generator.
 * All live AI Agent runs execute natively inside persistent Pi SDK sessions (`PiSessionHub`).
 */
export async function runAgentTableTurn(params: {
  campaign: CampaignSnapshot;
  channel: ChatChannel;
  responder: PiAgentProfile;
  workspaceDir: string;
  userText: string;
  stickerCatalog?: StickerCatalogEntry[];
  attachedSticker?: AttachedStickerVision;
  projectFiles?: string[];
  autonomousHint?: string;
  onRetryProgress?: (attempt: number, maxAttempts: number, reason: string) => void;
}): Promise<AgentTurnResult> {
  const { campaign, channel, responder, userText } = params;
  const checkpointId = `ckpt-${Date.now().toString(36).slice(-5)}`;
  const memberNames = channel.memberIds
    .map((id) => campaign.agents.find((a) => a.id === id)?.name || id)
    .join('、');

  const asksSelfEdit = /改.*签名|改.*头衔|换.*头像|记.*笔记|更新.*笔记|改自己|打扮/.test(userText);
  let selfMutation: AgentSelfMutation | undefined;
  if (asksSelfEdit && responder.allowSelfEdit) {
    selfMutation = buildDemoSelfMutation(responder, campaign, userText);
  }

  if (channel.kind === 'dm') {
    if (responder.kind === 'kp') {
      return {
        responder,
        checkpointId,
        selfMutation,
        toolTrace: [
          { tool: 'channel_firewall', summary: `一对一私聊隔离：仅 ${memberNames} 可见` },
          { tool: 'workspace_read', summary: '核对 KP 私有工作区' },
        ],
        body: `【KP 私聊】收到，当前频道仅 ${memberNames} 可见。请先在「项目设置 → 模型路由」配置模型供应商以启用完整实时推演。`,
      };
    }
    return {
      responder,
      checkpointId,
      selfMutation,
      toolTrace: [
        { tool: 'channel_firewall', summary: `私聊隔离中：仅 ${memberNames} 可见（KP 与其他队友不可见）` },
        { tool: 'workspace_read', summary: `读取 ${responder.workspaceFiles[0]?.path || 'workspace'}` },
      ],
      body: `【私聊给你】收到，咱们在「${channel.name}」先单独对齐当前地点「${campaign.currentLocation}」的行动思路。${selfMutation ? '我已同步更新了自己的私有笔记与名片状态。' : ''}`,
    };
  }

  if (channel.kind === 'group') {
    return {
      responder,
      checkpointId,
      selfMutation,
      toolTrace: [
        { tool: 'channel_firewall', summary: `自定义群聊「${channel.name}」：成员 ${memberNames}` },
        { tool: 'workspace_read', summary: `同步群聊推理到 ${responder.name} 的隔离工作区` },
      ],
      body: `收到，小群「${channel.name}」已同步当前场景「${campaign.currentLocation}」的讨论。${selfMutation ? '我已顺手整理完私有工作区笔记。' : '你们觉得谁先在舞台区打头阵？'}`,
    };
  }

  return {
    responder,
    checkpointId,
    selfMutation,
    toolTrace: [
      { tool: 'workspace_read', summary: `读取 ${responder.workspaceFiles[0]?.path || 'workspace'}` },
      { tool: 'demo_runtime', summary: `离线演示模式回复（${checkpointId}）` },
    ],
    body: `收到！围绕《${campaign.title}》当前场景「${campaign.currentLocation}」，${selfMutation ? '我已先更新自己的工作区笔记与桌边名片，' : ''}我们可以定好分工后再在舞台区展开行动。`,
  };
}

export function buildDemoSelfMutation(
  agent: PiAgentProfile,
  campaign: CampaignSnapshot,
  triggerNote?: string
): AgentSelfMutation {
  const ts = nowTime();
  const defaultFile = agent.workspaceFiles[0]?.path || 'workspace/notes.md';
  return {
    titleBadge: agent.titleBadge || (agent.kind === 'kp' ? '主持人' : '推理玩家'),
    bio: agent.bio || `正在参与《${campaign.title}》的跑团推演。`,
    accentColor: agent.accentColor || '#44b5ad',
    status: '已自主整理工作区笔记',
    workspaceAppend: {
      path: defaultFile,
      content: `\n## [${ts}] ${agent.name} 自主记录\n- 当前场景：${campaign.currentLocation}（${campaign.currentTime}）\n- 触发备注：${triggerNote || '自主整理最新线索与行动计划'}\n`,
    },
  };
}
