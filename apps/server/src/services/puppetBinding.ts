import type { CampaignSnapshot, PiAgentProfile } from '../types';

export const UNBOUND_PUPPET_NAME = '暂未绑定人偶';

export type BindPuppetResult =
  | { ok: true; changed: boolean; releasedAgentIds: string[] }
  | { ok: false; status: number; error: string };

/**
 * 统一维护「玩家 ↔ 人偶」的双向绑定。
 *
 * 舞台顺演按 `puppet.ownerPlayerId` 选择操控者，桌边按 `agent.boundPuppetId` 找自己的角色；
 * 两边以前分别写入，导致新增/改绑后人偶仍由 KP 或旧玩家驱动。这里一次性改齐：
 * - 旧人偶若归属当前玩家，则交还 KP；
 * - 新人偶若被另一名 AI 玩家操控，则解除对方绑定；被真人玩家操控时拒绝（409）；
 * - 新人偶的 owner 字段指向当前玩家。
 *
 * 传入空字符串表示解除绑定。函数原地修改 `camp`，由调用方负责保存与广播。
 */
export function bindAgentToPuppet(
  camp: CampaignSnapshot,
  agent: PiAgentProfile,
  puppetId: string
): BindPuppetResult {
  const targetId = puppetId.trim();
  const kp = camp.agents.find((a) => a.kind === 'kp');
  const releaseToKp = (pid: string) => {
    const prev = camp.puppets.find((p) => p.id === pid);
    if (prev && prev.ownerPlayerId === agent.id) {
      prev.ownerPlayerId = kp?.id || 'kp-core';
      prev.ownerDisplayName = kp?.name || 'KP';
    }
  };

  if (!targetId) {
    const changed = Boolean(agent.boundPuppetId);
    if (agent.boundPuppetId) releaseToKp(agent.boundPuppetId);
    agent.boundPuppetId = '';
    agent.boundPuppetName = UNBOUND_PUPPET_NAME;
    return { ok: true, changed, releasedAgentIds: [] };
  }

  const puppet = camp.puppets.find((p) => p.id === targetId);
  if (!puppet) return { ok: false, status: 404, error: '未找到要绑定的人偶' };

  const holders = camp.agents.filter(
    (a) => a.id !== agent.id && a.kind !== 'kp' && a.boundPuppetId === targetId
  );
  const humanHolder = holders.find((a) => a.kind === 'human_pl');
  if (humanHolder) {
    return {
      ok: false,
      status: 409,
      error: `人偶「${puppet.name}」正由真人玩家 ${humanHolder.name} 操控，请先为其改绑`,
    };
  }

  const changed = agent.boundPuppetId !== targetId || puppet.ownerPlayerId !== agent.id;
  if (agent.boundPuppetId && agent.boundPuppetId !== targetId) releaseToKp(agent.boundPuppetId);
  for (const other of holders) {
    other.boundPuppetId = '';
    other.boundPuppetName = UNBOUND_PUPPET_NAME;
  }
  agent.boundPuppetId = puppet.id;
  agent.boundPuppetName = puppet.name;
  puppet.ownerPlayerId = agent.id;
  puppet.ownerDisplayName = agent.name;
  return { ok: true, changed, releasedAgentIds: holders.map((a) => a.id) };
}
