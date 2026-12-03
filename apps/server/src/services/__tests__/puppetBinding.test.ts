import { describe, expect, test } from 'bun:test';
import type { CampaignSnapshot, PiAgentProfile, PuppetCard } from '../../types';
import { bindAgentToPuppet, UNBOUND_PUPPET_NAME } from '../puppetBinding';

function agent(id: string, kind: PiAgentProfile['kind'], boundPuppetId = ''): PiAgentProfile {
  return { id, name: id, kind, boundPuppetId, boundPuppetName: boundPuppetId || UNBOUND_PUPPET_NAME } as PiAgentProfile;
}

function puppet(id: string, ownerPlayerId: string): PuppetCard {
  return { id, name: `P-${id}`, ownerPlayerId, ownerDisplayName: ownerPlayerId } as PuppetCard;
}

function makeCamp(): CampaignSnapshot {
  return {
    agents: [agent('kp-core', 'kp'), agent('human', 'human_pl', 'p1'), agent('ai1', 'ai_pl', 'p2'), agent('ai2', 'ai_pl')],
    puppets: [puppet('p1', 'human'), puppet('p2', 'ai1'), puppet('p3', 'kp-core')],
  } as unknown as CampaignSnapshot;
}

describe('bindAgentToPuppet', () => {
  test('binds both directions and returns the previous puppet to KP', () => {
    const camp = makeCamp();
    const ai1 = camp.agents.find((a) => a.id === 'ai1')!;
    const res = bindAgentToPuppet(camp, ai1, 'p3');
    expect(res).toEqual({ ok: true, changed: true, releasedAgentIds: [] });
    expect(ai1.boundPuppetId).toBe('p3');
    expect(ai1.boundPuppetName).toBe('P-p3');
    expect(camp.puppets.find((p) => p.id === 'p3')!.ownerPlayerId).toBe('ai1');
    expect(camp.puppets.find((p) => p.id === 'p2')!.ownerPlayerId).toBe('kp-core');
  });

  test('steals from another AI player but refuses a human-held puppet', () => {
    const camp = makeCamp();
    const ai2 = camp.agents.find((a) => a.id === 'ai2')!;
    const stolen = bindAgentToPuppet(camp, ai2, 'p2');
    expect(stolen.ok && stolen.releasedAgentIds).toEqual(['ai1']);
    const ai1 = camp.agents.find((a) => a.id === 'ai1')!;
    expect(ai1.boundPuppetId).toBe('');
    expect(ai1.boundPuppetName).toBe(UNBOUND_PUPPET_NAME);
    expect(camp.puppets.find((p) => p.id === 'p2')!.ownerPlayerId).toBe('ai2');

    const refused = bindAgentToPuppet(camp, ai2, 'p1');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.status).toBe(409);
    expect(ai2.boundPuppetId).toBe('p2');
  });

  test('empty id unbinds; unknown id is a 404', () => {
    const camp = makeCamp();
    const ai1 = camp.agents.find((a) => a.id === 'ai1')!;
    const missing = bindAgentToPuppet(camp, ai1, 'nope');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.status).toBe(404);
    const res = bindAgentToPuppet(camp, ai1, '');
    expect(res.ok && res.changed).toBe(true);
    expect(ai1.boundPuppetId).toBe('');
    expect(camp.puppets.find((p) => p.id === 'p2')!.ownerPlayerId).toBe('kp-core');
  });
});
