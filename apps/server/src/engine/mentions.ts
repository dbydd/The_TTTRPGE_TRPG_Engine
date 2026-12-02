import type { PiAgentProfile } from '../types';

export interface ParsedMentionDirectives {
  /** True when message contains @all, @全体成员, @所有人, or @all![...] */
  hasBroadcast: boolean;
  /** IDs of eligible agents explicitly targeted (via broadcast minus exclusions, or individual @mention) */
  targetIds: Set<string>;
  /** IDs of eligible agents explicitly excluded via `@all![...]` / `@全体成员![...]` */
  excludedIds: Set<string>;
  /** Target agents in original eligible order */
  targetAgents: PiAgentProfile[];
  /** Raw exclusion tokens parsed from inside `![...]` */
  rawExcludeTokens: string[];
}

function matchesAgentToken(agent: PiAgentProfile, rawToken: string): boolean {
  const token = rawToken.trim().replace(/^@+/, '').toLowerCase();
  if (!token) return false;

  const idL = agent.id.toLowerCase();
  const nameL = agent.name.toLowerCase();
  const puppetL = (agent.boundPuppetName || '').toLowerCase();

  if (token === idL || token === nameL || (puppetL && token === puppetL)) {
    return true;
  }
  if (agent.kind === 'kp' && (token === 'kp' || token === 'gm' || token === '主持人' || token === '守密人')) {
    return true;
  }
  // Friendly substring match for tokens >= 2 chars (e.g. partial agent/puppet name or id)
  if (token.length >= 2) {
    if (nameL.includes(token) || (puppetL && puppetL.includes(token))) {
      return true;
    }
  }
  return false;
}

/**
 * Parses `@all` / `@全体成员` / `@所有人`, `@all![除外成员]` / `@全体成员![除外成员]`,
 * and individual `@成员名` / `@角色名` mentions against the channel's eligible agents.
 *
 * Supported exclusion filter forms:
 *   - `@all![KP]`
 *   - `@all![队友A,队友B]` / `@all![队友A、队友B]` / `@all![角色A 角色B]`
 *   - `@全体成员![KP, 队友A]` / `@all！【KP，队友B】` / `@all![@KP]`
 *
 * Note: `@all! 快来看` (exclamation followed by space, without brackets) is treated
 * as normal broadcast `@all` + punctuation, never misparsed as an exclusion filter.
 */
export function parseMentionDirectives(
  rawText: string,
  eligibleAgents: PiAgentProfile[]
): ParsedMentionDirectives {
  const text = rawText || '';
  const targetIds = new Set<string>();
  const excludedIds = new Set<string>();
  const rawExcludeTokens: string[] = [];
  let hasBroadcast = false;

  // 1. Parse broadcast WITH exclusion filter: `@all![...]` / `@全体成员![...]` / `@所有人![...]`
  const broadcastFilterRe = /@(?:all|全体成员|所有人)\s*[!！]\s*[\[【]([^\]】]*)[\]】]/gi;
  let strippedForIndividual = text;
  for (const m of text.matchAll(broadcastFilterRe)) {
    hasBroadcast = true;
    const inner = (m[1] || '').trim();
    if (inner) {
      const tokens = inner
        .split(/[,，、;；|\s]+/)
        .map((t) => t.trim().replace(/^@+/, ''))
        .filter(Boolean);
      for (const tok of tokens) {
        rawExcludeTokens.push(tok);
        for (const ag of eligibleAgents) {
          if (matchesAgentToken(ag, tok)) {
            excludedIds.add(ag.id);
          }
        }
      }
    }
  }
  // Strip filter blocks before scanning plain broadcast / individual @mentions so `@all![@KP]` never positively mentions KP!
  strippedForIndividual = strippedForIndividual.replace(broadcastFilterRe, ' ');

  // 2. Parse plain broadcast: `@all` / `@全体成员` / `@所有人` (works seamlessly mid-sentence in Chinese without spaces)
  const plainCjkBroadcastRe = /(?:^|[^A-Za-z0-9._%+-])@(?:全体成员|所有人)/gi;
  const plainAllBroadcastRe = /(?:^|[^A-Za-z0-9._%+-])@all(?![A-Za-z0-9_-])/gi;
  if (
    plainCjkBroadcastRe.test(strippedForIndividual) ||
    plainAllBroadcastRe.test(strippedForIndividual)
  ) {
    hasBroadcast = true;
  }

  if (hasBroadcast) {
    for (const ag of eligibleAgents) {
      if (!excludedIds.has(ag.id)) {
        targetIds.add(ag.id);
      }
    }
  }

  // 3. Parse individual `@name` / `@boundPuppetName` mentions (excluded agents stay excluded!)
  const lower = strippedForIndividual.toLowerCase();
  for (const ag of eligibleAgents) {
    if (excludedIds.has(ag.id)) continue;
    const nameL = ag.name.toLowerCase();
    const pupL = (ag.boundPuppetName || '').toLowerCase();
    const isMentioned =
      (nameL.length > 0 && lower.includes(`@${nameL}`)) ||
      (pupL.length > 0 && lower.includes(`@${pupL}`));
    if (isMentioned) {
      targetIds.add(ag.id);
    }
  }

  const targetAgents = eligibleAgents.filter((ag) => targetIds.has(ag.id));

  return {
    hasBroadcast,
    targetIds,
    excludedIds,
    targetAgents,
    rawExcludeTokens,
  };
}
