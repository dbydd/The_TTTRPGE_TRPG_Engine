import type { CampaignSnapshot, UserRole } from '../types';
import { projectCampaignForRole } from '../services/visibilityProjection';

export type ExportFormat = 'novel' | 'screenplay' | 'full_md' | 'json';

export function exportCampaignLog(
  rawCampaign: CampaignSnapshot,
  format: ExportFormat,
  viewerRole: UserRole = 'human_pl'
): { filename: string; mime: string; content: string } {
  const campaign = projectCampaignForRole(rawCampaign, viewerRole);
  const safeBase = `tttrpge-${campaign.id}-${format}`;

  if (format === 'json') {
    return {
      filename: `${safeBase}.json`,
      mime: 'application/json; charset=utf-8',
      content: JSON.stringify(campaign, null, 2),
    };
  }

  if (format === 'novel') {
    const lines: string[] = [];
    lines.push(`# 《${campaign.title}》`);
    lines.push('');
    lines.push(`> 导出自 TTTRPGE 纯小说模式 · 仅保留舞台区（IC）叙事与角色演出`);
    lines.push('');

    let lastLoc = '';
    let chapterIdx = 0;

    for (const entry of campaign.stageEntries) {
      if (entry.location && entry.location !== lastLoc) {
        chapterIdx += 1;
        lastLoc = entry.location;
        lines.push(`## 第 ${chapterIdx} 幕 · ${entry.location}（${entry.timestamp}）`);
        lines.push('');
      }
      const prose = (entry.swipes[entry.activeSwipe] || '').trim();
      if (entry.speakerKind === 'narrator') {
        lines.push(prose);
      } else {
        const outfitNote = entry.outfitName ? `（身着：${entry.outfitName}）` : '';
        lines.push(`**${entry.speakerName}**${outfitNote}`);
        lines.push('');
        lines.push(prose);
      }
      lines.push('');
    }

    return {
      filename: `${safeBase}.md`,
      mime: 'text/markdown; charset=utf-8',
      content: lines.join('\n'),
    };
  }

  if (format === 'screenplay') {
    const lines: string[] = [];
    lines.push(`# 【短剧/分场剧本】《${campaign.title}》`);
    lines.push('');
    lines.push(`## 人物与造型表`);
    for (const p of campaign.puppets) {
      const outfit = p.outfits.find((o) => o.id === p.activeOutfitId);
      lines.push(
        `- **${p.name}**（${p.titleLine}）：当前造型「${outfit?.name || '默认'}」 · 性格：${p.personality}`
      );
    }
    lines.push('');
    lines.push(`## 主线与支线任务梗概`);
    for (const q of campaign.quests.filter((x) => x.visibleTo !== 'kp_only')) {
      lines.push(`- **${q.title}**（${q.status === 'completed' ? '已完成' : '进行中'}）：${q.summary}`);
    }
    lines.push('');
    lines.push(`---`);
    lines.push('');

    let sceneNo = 0;
    let lastLoc = '';
    for (const entry of campaign.stageEntries) {
      if (entry.location !== lastLoc) {
        sceneNo += 1;
        lastLoc = entry.location;
        lines.push(`### 场次 ${sceneNo} · 外/内 · ${entry.location} · ${entry.timestamp} · 阴雨`);
        lines.push('');
      }
      const prose = (entry.swipes[entry.activeSwipe] || '').trim();
      if (entry.speakerKind === 'narrator') {
        lines.push(`【镜头 / 环境】`);
        lines.push(prose);
      } else {
        const outfitTag = entry.outfitName ? `［服装：${entry.outfitName}］` : '';
        lines.push(`**${entry.speakerName}** ${outfitTag}`);
        lines.push(prose);
      }
      lines.push('');
    }

    return {
      filename: `${safeBase}.md`,
      mime: 'text/markdown; charset=utf-8',
      content: lines.join('\n'),
    };
  }

  // full_md: Dual-layer replay with both IC Stage & OOC Table + Dice & Quests
  const lines: string[] = [];
  lines.push(`# 《${campaign.title}》完整双区跑团战报`);
  lines.push('');
  lines.push(`- 当前时间：${campaign.currentTime}（剧情时钟 ${campaign.clockProgress}/6）`);
  lines.push(`- 当前地点：${campaign.currentLocation}`);
  lines.push('');
  lines.push(`## 一、角色与玩家对照表`);
  for (const ag of campaign.agents) {
    lines.push(`- **玩家 ${ag.name}**（${ag.titleBadge}）→ 操控人偶「${ag.boundPuppetName}」 · 模型：${ag.model}`);
  }
  lines.push('');
  lines.push(`## 二、舞台区演出实录（IC）`);
  for (const entry of campaign.stageEntries) {
    lines.push(`### [${entry.timestamp}] ${entry.speakerName} @ ${entry.location}`);
    if (entry.outfitName) lines.push(`- 造型：${entry.outfitName}`);
    if (viewerRole === 'human_kp' && entry.ephemeralDirection) {
      lines.push(`- 玩家私有导演指令：${entry.ephemeralDirection}`);
    }
    lines.push('');
    lines.push(entry.swipes[entry.activeSwipe] || '');
    lines.push('');
  }
  lines.push(`## 三、玩家桌边聊天室记录（OOC & 骰点）`);
  for (const msg of campaign.tableMessages.filter((m) => !m.isWhisper)) {
    lines.push(`- **[${msg.timestamp}] ${msg.authorName}**（${msg.roleHint || msg.channel}）：${msg.body}`);
    if (msg.images && msg.images.length > 0) {
      for (const img of msg.images) {
        lines.push(`  - 🖼 ![${img.name}](${img.url})`);
      }
    }
    if (msg.roll) {
      const status = msg.roll.pending
        ? '待掷骰'
        : msg.roll.secret && viewerRole !== 'human_kp'
          ? '暗骰（点数已加密，仅 KP 可见）'
          : `${msg.roll.rolled}/${msg.roll.target} (${msg.roll.outcome})`;
      lines.push(`  - 🎲 检定：${msg.roll.actorName} · ${msg.roll.skill} (${msg.roll.expression}) => ${status}`);
    }
    if (msg.toolTrace && msg.toolTrace.length > 0) {
      for (const step of msg.toolTrace) {
        lines.push(`  - 🛠 Pi 工具：\`${step.tool}\` ${step.summary}`);
      }
    }
  }

  return {
    filename: `${safeBase}.md`,
    mime: 'text/markdown; charset=utf-8',
    content: lines.join('\n'),
  };
}
