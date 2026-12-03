import type { CampaignSnapshot, MobileTabId, PiAgentProfile } from '../types/trpg';

/**
 * Flat, shallow-comparable summary of what the AI side of the table is doing
 * right now. Derived from `agent.activityState` (pushed by the server over the
 * realtime socket), so it reflects work triggered by *any* client.
 */
export interface AiActivitySummary {
  busy: boolean;
  /** Number of AI agents currently working. */
  count: number;
  /** Player-facing one-liner, e.g. 「KP 思考中」. Empty when idle. */
  headline: string;
  /** Latest server status text of the lead agent (e.g. tool step). */
  detail: string;
  /** Epoch ms of the earliest active agent's start, if known. */
  since: number | null;
  /** Where the visible result will land; portrait tap navigates there. */
  targetTab: MobileTabId;
}

const ACTIVE_STATES = new Set<NonNullable<PiAgentProfile['activityState']>>([
  'thinking',
  'tool_calling',
  'acting',
]);

const STATE_LABEL: Record<string, string> = {
  thinking: '思考中',
  tool_calling: '调用工具中',
  acting: '演出中',
};

export const IDLE_AI_ACTIVITY: AiActivitySummary = {
  busy: false,
  count: 0,
  headline: '',
  detail: '',
  since: null,
  targetTab: 'table',
};

export function deriveAiActivity(campaign: CampaignSnapshot | null | undefined): AiActivitySummary {
  if (!campaign) return IDLE_AI_ACTIVITY;
  const active = campaign.agents.filter(
    (a) => a.kind !== 'human_pl' && a.activityState && ACTIVE_STATES.has(a.activityState)
  );
  if (active.length === 0) return IDLE_AI_ACTIVITY;

  // Lead with the KP when it is working, otherwise the longest-running agent.
  const sorted = [...active].sort((a, b) => {
    if (a.kind === 'kp' && b.kind !== 'kp') return -1;
    if (b.kind === 'kp' && a.kind !== 'kp') return 1;
    return (a.activityStartedAt ?? Infinity) - (b.activityStartedAt ?? Infinity);
  });
  const lead = sorted[0]!;
  const starts = active
    .map((a) => a.activityStartedAt)
    .filter((t): t is number => typeof t === 'number' && t > 0);
  const onlyActing = active.every((a) => a.activityState === 'acting');

  return {
    busy: true,
    count: active.length,
    headline:
      active.length === 1
        ? `${lead.name} ${STATE_LABEL[lead.activityState || 'thinking'] || '行动中'}`
        : `${lead.name} 等 ${active.length} 位 AI 行动中`,
    detail: (lead.status || '').trim(),
    since: starts.length > 0 ? Math.min(...starts) : null,
    targetTab: onlyActing ? 'stage' : 'table',
  };
}
