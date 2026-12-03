export interface AgentHistoryTurn {
  index: number; // 1-based chronological index
  entryId: string;
  timestamp: string;
  kind:
    | 'table_message'
    | 'stage_event'
    | 'user'
    | 'assistant'
    | 'tool_result'
    | 'compaction'
    | 'campaign_switch'
    | 'other';
  label: string;
  text: string;
  detailText?: string;
  thinkingText?: string;
  isBeforeLatestCompaction: boolean;
}

export interface AgentHistorySearchMatch {
  index: number;
  timestamp: string;
  label: string;
  kind: AgentHistoryTurn['kind'];
  isBeforeLatestCompaction: boolean;
  excerpt: string;
  score: number;
}

export interface AgentHistorySearchResult {
  totalTurns: number;
  preCompactionTurns: number;
  latestCompactionIndex: number | null;
  matches: AgentHistorySearchMatch[];
  formatted: string;
}

export interface AgentHistoryReadResult {
  totalTurns: number;
  preCompactionTurns: number;
  latestCompactionIndex: number | null;
  fromIndex: number;
  toIndex: number;
  turns: AgentHistoryTurn[];
  formatted: string;
}

function formatShortTs(raw?: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return raw.replace('T', ' ').replace(/\.\d+Z$/, 'Z').slice(0, 19);
}

function compactText(raw: string, maxChars: number): string {
  const clean = raw.replace(/\r\n/g, '\n').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}… [截断，共 ${clean.length} 字]`;
}

function summarizeToolCallCompact(name: string, args: unknown): {
  summary: string;
  detail: string;
} {
  const obj = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const rawJson = (() => {
    try {
      return JSON.stringify(obj);
    } catch {
      return String(args ?? '');
    }
  })();

  if (name === 'post_table_message') {
    const ch = typeof obj.channelId === 'string' && obj.channelId ? obj.channelId : 'main';
    const body = typeof obj.body === 'string' ? obj.body.trim() : '';
    const stk = typeof obj.stickerName === 'string' && obj.stickerName ? ` [表情:${obj.stickerName}]` : '';
    const imgs =
      Array.isArray(obj.imagePaths) && obj.imagePaths.length > 0
        ? ` [发图:${obj.imagePaths.join(', ')}]`
        : '';
    return {
      summary: `[发言→${ch}] ${body}${stk}${imgs}`.trim(),
      detail: `post_table_message(${compactText(rawJson, 1200)})`,
    };
  }

  if (name === 'direct_puppet') {
    const target = typeof obj.puppetName === 'string' ? obj.puppetName : String(obj.puppetId || '');
    const dir = typeof obj.direction === 'string' ? obj.direction.trim() : '';
    return {
      summary: `[导演人偶 ${target}] ${dir}`.trim(),
      detail: `direct_puppet(${compactText(rawJson, 1200)})`,
    };
  }

  if (name === 'kp_dice' || name === 'resolve_pending_check') {
    const reason = typeof obj.reason === 'string' ? obj.reason : '';
    const skill = typeof obj.skillName === 'string' ? obj.skillName : '';
    const actor = typeof obj.actorName === 'string' ? obj.actorName : '';
    return {
      summary: `[检定 ${name}] ${[actor, skill, reason].filter(Boolean).join(' · ') || compactText(rawJson, 180)}`,
      detail: `${name}(${compactText(rawJson, 1200)})`,
    };
  }

  return {
    summary: `[调工具 ${name}] ${compactText(rawJson, 220)}`,
    detail: `${name}(${compactText(rawJson, 1400)})`,
  };
}

function extractBlocksText(content: unknown): {
  text: string;
  thinking: string;
  toolSummaries: string[];
  toolDetails: string[];
} {
  if (typeof content === 'string') {
    return { text: content.trim(), thinking: '', toolSummaries: [], toolDetails: [] };
  }
  if (!Array.isArray(content)) {
    return { text: '', thinking: '', toolSummaries: [], toolDetails: [] };
  }

  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolSummaries: string[] = [];
  const toolDetails: string[] = [];

  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      textParts.push(b.text.trim());
    } else if (b.type === 'image') {
      textParts.push('[图片附件]');
    } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
      thinkingParts.push(b.thinking.trim());
    } else if (b.type === 'toolCall' && typeof b.name === 'string') {
      const { summary, detail } = summarizeToolCallCompact(b.name, b.arguments);
      toolSummaries.push(summary);
      toolDetails.push(detail);
    }
  }

  return {
    text: textParts.join('\n').trim(),
    thinking: thinkingParts.join('\n').trim(),
    toolSummaries,
    toolDetails,
  };
}

/**
 * Extracts a clean, self-scoped chronological transcript from an agent's own Pi SessionManager branch.
 * Includes ALL entries before and after compaction boundaries while stripping raw base64 payloads.
 */
export function buildAgentHistoryTurns(rawEntries: readonly unknown[]): {
  turns: AgentHistoryTurn[];
  latestCompactionIndex: number | null;
  preCompactionTurns: number;
} {
  const turns: AgentHistoryTurn[] = [];
  let latestCompactionIndex: number | null = null;

  for (let i = 0; i < rawEntries.length; i++) {
    const raw = rawEntries[i];
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    const type = typeof entry.type === 'string' ? entry.type : '';
    const entryId = typeof entry.id === 'string' ? entry.id : `e-${i}`;
    const timestamp = formatShortTs(entry.timestamp);

    if (type === 'compaction') {
      const idx = turns.length + 1;
      latestCompactionIndex = idx;
      const before =
        typeof entry.tokensBefore === 'number' && Number.isFinite(entry.tokensBefore)
          ? `（压缩前 ${Math.round(entry.tokensBefore)} tokens）`
          : '';
      const summary = typeof entry.summary === 'string' ? entry.summary.trim() : '';
      turns.push({
        index: idx,
        entryId,
        timestamp,
        kind: 'compaction',
        label: `上下文压缩边界${before}`,
        text: summary ? compactText(summary, 900) : '已触发上下文自动压缩',
        isBeforeLatestCompaction: false,
      });
      continue;
    }

    if (type === 'custom_message') {
      const customType = typeof entry.customType === 'string' ? entry.customType : '';
      if (customType === 'trpg_compaction_history_hint') continue;
      const extracted = extractBlocksText(entry.content);
      if (!extracted.text) continue;

      let kind: AgentHistoryTurn['kind'] = 'other';
      let label = customType || '系统消息';
      const details =
        entry.details && typeof entry.details === 'object'
          ? (entry.details as Record<string, unknown>)
          : {};

      if (customType === 'trpg_table_message') {
        kind = 'table_message';
        const ch = typeof details.channelName === 'string' ? details.channelName : '';
        label = ch ? `桌边消息 · ${ch}` : '桌边消息';
      } else if (customType === 'trpg_stage_event') {
        kind = 'stage_event';
        const sp = typeof details.speakerName === 'string' ? details.speakerName : '';
        label = sp ? `舞台直播 · ${sp}` : '舞台直播';
      } else if (customType === 'trpg_campaign_switch') {
        kind = 'campaign_switch';
        label = '跨团换桌同步';
      } else if (customType === 'trpg_session_bootstrap') {
        kind = 'other';
        label = '建团初始同步';
      } else if (customType === 'trpg_free_chat_wake' || customType === 'trpg_cascade_wake') {
        kind = 'other';
        label = '桌边唤醒';
      }

      turns.push({
        index: turns.length + 1,
        entryId,
        timestamp,
        kind,
        label,
        text: extracted.text,
        isBeforeLatestCompaction: false,
      });
      continue;
    }

    if (type === 'message' && entry.message && typeof entry.message === 'object') {
      const msg = entry.message as Record<string, unknown>;
      const role = typeof msg.role === 'string' ? msg.role : '';
      const extracted = extractBlocksText(msg.content);

      if (role === 'user') {
        if (!extracted.text) continue;
        turns.push({
          index: turns.length + 1,
          entryId,
          timestamp,
          kind: 'user',
          label: '输入提示',
          text: extracted.text,
          isBeforeLatestCompaction: false,
        });
      } else if (role === 'assistant') {
        const combined = [...extracted.toolSummaries, extracted.text].filter(Boolean).join('\n');
        if (!combined && !extracted.thinking) continue;
        turns.push({
          index: turns.length + 1,
          entryId,
          timestamp,
          kind: 'assistant',
          label: '我的回复/行动',
          text: combined || '[纯内心思考回合]',
          ...(extracted.toolDetails.length > 0
            ? { detailText: extracted.toolDetails.join('\n') }
            : {}),
          ...(extracted.thinking ? { thinkingText: extracted.thinking } : {}),
          isBeforeLatestCompaction: false,
        });
      } else if (role === 'toolResult') {
        const toolName = typeof msg.toolName === 'string' ? msg.toolName : 'tool';
        // Skip noisy history-recall echo results to avoid recursion bloat
        if (toolName === 'search_my_history' || toolName === 'read_my_history') continue;
        if (!extracted.text) continue;
        turns.push({
          index: turns.length + 1,
          entryId,
          timestamp,
          kind: 'tool_result',
          label: `工具返回 · ${toolName}`,
          text: compactText(extracted.text, 360),
          detailText: compactText(extracted.text, 2400),
          isBeforeLatestCompaction: false,
        });
      }
    }
  }

  let preCompactionTurns = 0;
  if (latestCompactionIndex !== null) {
    for (const t of turns) {
      if (t.index < latestCompactionIndex) {
        t.isBeforeLatestCompaction = true;
        preCompactionTurns += 1;
      }
    }
  }

  return { turns, latestCompactionIndex, preCompactionTurns };
}

function buildMatchExcerpt(text: string, terms: string[], maxChars = 280): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= maxChars) return flat;
  const lower = flat.toLowerCase();
  let hitPos = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (hitPos === -1 || idx < hitPos)) {
      hitPos = idx;
    }
  }
  if (hitPos === -1) return `${flat.slice(0, maxChars)}…`;
  const start = Math.max(0, hitPos - Math.floor(maxChars * 0.35));
  const end = Math.min(flat.length, start + maxChars);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

export function searchAgentSessionHistory(
  rawEntries: readonly unknown[],
  params: {
    query: string;
    limit?: number;
    scope?: 'all' | 'before_compaction' | 'messages' | 'tools';
  }
): AgentHistorySearchResult {
  const { turns, latestCompactionIndex, preCompactionTurns } = buildAgentHistoryTurns(rawEntries);
  const cleanQuery = (params.query || '').trim();
  const limit = Math.max(1, Math.min(30, Math.round(params.limit ?? 12)));
  const scope = params.scope || 'all';

  if (!cleanQuery) {
    return {
      totalTurns: turns.length,
      preCompactionTurns,
      latestCompactionIndex,
      matches: [],
      formatted: `请提供搜索关键词（当前个人历史共 ${turns.length} 条${
        preCompactionTurns > 0 ? `，含压缩前 ${preCompactionTurns} 条` : ''
      }）。若想按序号浏览，请直接调用 read_my_history。`,
    };
  }

  const lowerQuery = cleanQuery.toLowerCase();
  const terms = lowerQuery.split(/\s+/).filter(Boolean);
  const scored: AgentHistorySearchMatch[] = [];

  for (const t of turns) {
    if (scope === 'before_compaction' && !t.isBeforeLatestCompaction) continue;
    if (scope === 'messages' && t.kind === 'tool_result') continue;
    if (scope === 'tools' && t.kind !== 'tool_result' && !t.detailText) continue;

    const hay = `${t.label}\n${t.text}\n${t.detailText || ''}`.toLowerCase();
    let score = 0;
    if (hay.includes(lowerQuery)) score += 100;
    let matchedTerms = 0;
    for (const term of terms) {
      if (hay.includes(term)) {
        matchedTerms += 1;
        score += 20;
      }
    }
    if (matchedTerms === 0) continue;
    if (terms.length > 1 && matchedTerms === terms.length) score += 40;
    if (t.kind === 'table_message' || t.kind === 'assistant' || t.kind === 'stage_event') {
      score += 5;
    }

    scored.push({
      index: t.index,
      timestamp: t.timestamp,
      label: t.label,
      kind: t.kind,
      isBeforeLatestCompaction: t.isBeforeLatestCompaction,
      excerpt: buildMatchExcerpt(t.text, terms),
      score,
    });
  }

  scored.sort((a, b) => b.score - a.score || b.index - a.index);
  const matches = scored.slice(0, limit);

  const header = [
    `个人历史检索结果（关键词：「${cleanQuery}」，命中 ${scored.length} 条，展示前 ${matches.length} 条；总历史 ${turns.length} 条${
      latestCompactionIndex !== null
        ? `，最近压缩边界 #${latestCompactionIndex}，压缩前保留 ${preCompactionTurns} 条`
        : ''
    }）：`,
  ];

  if (matches.length === 0) {
    header.push(
      '未命中匹配条目。建议换用更短的关键词（如人名、地名、道具名），或调用 read_my_history(startIndex=...) 分段浏览。'
    );
  } else {
    for (const m of matches) {
      const compTag = m.isBeforeLatestCompaction ? '[压缩前] ' : '';
      const ts = m.timestamp ? `${m.timestamp} ` : '';
      header.push(`- #${m.index} ${compTag}[${ts}${m.label}] ${m.excerpt}`);
    }
    header.push('提示：调用 read_my_history(aroundIndex=<编号>, limit=12) 可精读命中条目的完整上下文。');
  }

  return {
    totalTurns: turns.length,
    preCompactionTurns,
    latestCompactionIndex,
    matches,
    formatted: header.join('\n'),
  };
}

export function readAgentSessionHistory(
  rawEntries: readonly unknown[],
  params: {
    startIndex?: number;
    aroundIndex?: number;
    limit?: number;
    includeToolDetails?: boolean;
    includeThinking?: boolean;
  } = {}
): AgentHistoryReadResult {
  const { turns, latestCompactionIndex, preCompactionTurns } = buildAgentHistoryTurns(rawEntries);
  const total = turns.length;
  const limit = Math.max(1, Math.min(40, Math.round(params.limit ?? 12)));

  if (total === 0) {
    return {
      totalTurns: 0,
      preCompactionTurns: 0,
      latestCompactionIndex: null,
      fromIndex: 0,
      toIndex: 0,
      turns: [],
      formatted: '当前个人会话尚无历史条目。',
    };
  }

  let start0: number;
  if (typeof params.aroundIndex === 'number' && Number.isFinite(params.aroundIndex)) {
    const center = Math.max(1, Math.min(total, Math.round(params.aroundIndex)));
    start0 = Math.max(0, center - 1 - Math.floor(limit / 2));
    if (start0 + limit > total) {
      start0 = Math.max(0, total - limit);
    }
  } else if (typeof params.startIndex === 'number' && Number.isFinite(params.startIndex)) {
    start0 = Math.max(0, Math.min(total - 1, Math.round(params.startIndex) - 1));
  } else {
    start0 = Math.max(0, total - limit);
  }

  const slice = turns.slice(start0, start0 + limit);
  const fromIndex = slice[0]?.index ?? 0;
  const toIndex = slice[slice.length - 1]?.index ?? 0;

  const lines: string[] = [
    `个人完整历史窗口 #${fromIndex}~#${toIndex}（共 ${total} 条${
      latestCompactionIndex !== null
        ? `；最近压缩边界 #${latestCompactionIndex}，压缩前保留 ${preCompactionTurns} 条`
        : ''
    }）：`,
  ];

  const perEntryMax = params.includeToolDetails ? 2200 : 1000;
  for (const t of slice) {
    if (t.kind === 'compaction') {
      lines.push(`\n=== #${t.index} [${t.timestamp}] ${t.label} ===\n${compactText(t.text, 900)}\n`);
      continue;
    }
    const compTag = t.isBeforeLatestCompaction ? '[压缩前] ' : '';
    const ts = t.timestamp ? `${t.timestamp} ` : '';
    lines.push(`#${t.index} ${compTag}[${ts}${t.label}]`);
    lines.push(compactText(t.text, perEntryMax));
    if (params.includeToolDetails && t.detailText && t.detailText !== t.text) {
      lines.push(`  ↳ 工具明细：${compactText(t.detailText, 1200)}`);
    }
    if (params.includeThinking && t.thinkingText) {
      lines.push(`  ↳ 当时内心思路：${compactText(t.thinkingText, 800)}`);
    }
  }

  if (fromIndex > 1) {
    lines.push(`\n（更早历史可调用 read_my_history(startIndex=${Math.max(1, fromIndex - limit)}, limit=${limit})）`);
  }
  if (toIndex < total) {
    lines.push(`（后续历史可调用 read_my_history(startIndex=${toIndex + 1}, limit=${limit})）`);
  }

  return {
    totalTurns: total,
    preCompactionTurns,
    latestCompactionIndex,
    fromIndex,
    toIndex,
    turns: slice,
    formatted: lines.join('\n'),
  };
}
