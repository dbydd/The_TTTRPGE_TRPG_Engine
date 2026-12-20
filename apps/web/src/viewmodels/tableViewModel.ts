import type { ObservableStore } from '../mvvm/observableStore';
import {
  applyServerPayload,
  beginTableRound,
  clearTableRoundHighlights,
  dismissTableMessageHighlight,
  getHumanAgent,
  type AppModelState,
} from '../models/appStore';
import type { CampaignRepository } from '../models/campaignRepository';
import type {
  ChatChannel,
  PiAgentProfile,
  StickerItem,
  TableImageAttachment,
  TableMessage,
} from '../types/trpg';

export type MentionSuggestion =
  | { kind: 'broadcast_all'; id: string; label: string; meta: string; rightMeta: string }
  | { kind: 'broadcast_filter'; id: string; label: string; meta: string; rightMeta: string }
  | { kind: 'exclude_agent'; id: string; agent: PiAgentProfile }
  | { kind: 'agent'; id: string; agent: PiAgentProfile };

export interface MentionPopoverState {
  isOpen: boolean;
  isExcludeMode: boolean;
  triggerKey: string;
  suggestions: MentionSuggestion[];
  safeCursor: number;
  beforeCursor: string;
  afterCursor: string;
}

export interface MentionApplyResult {
  nextDraft: string;
  nextCursor: number;
}

const EXCLUDE_BRACKET_RE = /@(?:all|全体成员|所有人)\s*[!！]\s*[\[【]([^\]】]*)$/i;
// Trigger mid-sentence after spaces, punctuation, or CJK characters — only avoid matching inside email addresses (`foo@bar`).
const MENTION_QUERY_RE = /(?:^|[^A-Za-z0-9._%+-])@([^\s@]*)$/;
const MENTION_REPLACE_RE = /(^|[^A-Za-z0-9._%+-])@[^\s@]*$/;

export function computeMentionPopoverState(
  draft: string,
  cursorPos: number,
  peers: PiAgentProfile[]
): MentionPopoverState {
  const safeCursor = Math.max(0, Math.min(cursorPos, draft.length));
  const beforeCursor = draft.slice(0, safeCursor);
  const afterCursor = draft.slice(safeCursor);

  const excludeBracketMatch = beforeCursor.match(EXCLUDE_BRACKET_RE);
  const mentionMatch = !excludeBracketMatch ? beforeCursor.match(MENTION_QUERY_RE) : null;

  const suggestions: MentionSuggestion[] = [];
  const isExcludeMode = Boolean(excludeBracketMatch);

  if (excludeBracketMatch) {
    const inner = excludeBracketMatch[1] || '';
    const parts = inner.split(/[,，、;；|\s]+/);
    const trailingToken = (parts[parts.length - 1] || '').replace(/^@+/, '').toLowerCase();
    const alreadyPicked = new Set(
      parts
        .slice(0, -1)
        .map((p) => p.trim().replace(/^@+/, '').toLowerCase())
        .filter(Boolean)
    );

    for (const ag of peers) {
      const nameL = ag.name.toLowerCase();
      const pupL = (ag.boundPuppetName || '').toLowerCase();
      if (alreadyPicked.has(nameL) || (pupL && alreadyPicked.has(pupL))) continue;
      if (
        !trailingToken ||
        nameL.includes(trailingToken) ||
        pupL.includes(trailingToken) ||
        ag.titleBadge.toLowerCase().includes(trailingToken)
      ) {
        suggestions.push({ kind: 'exclude_agent', id: `ex-${ag.id}`, agent: ag });
      }
    }
  } else if (mentionMatch) {
    const q = (mentionMatch[1] || '').toLowerCase();
    if (peers.length >= 2) {
      if (!q || '全体成员'.includes(q) || '所有人'.includes(q) || 'all'.includes(q)) {
        suggestions.push({
          kind: 'broadcast_all',
          id: '__broadcast_all__',
          label: '@全体成员',
          meta: '唤醒本频道全部成员',
          rightMeta: `${peers.length} 人`,
        });
      }
      if (
        !q ||
        'all!['.includes(q) ||
        'all'.includes(q) ||
        '全体'.includes(q) ||
        q.startsWith('all!')
      ) {
        suggestions.push({
          kind: 'broadcast_filter',
          id: '__broadcast_filter__',
          label: '@all![除外成员]',
          meta: '全体但排除指定成员（逗号分隔）',
          rightMeta: '过滤器',
        });
      }
    }
    for (const ag of peers) {
      if (
        !q ||
        ag.name.toLowerCase().includes(q) ||
        (ag.boundPuppetName || '').toLowerCase().includes(q) ||
        ag.titleBadge.toLowerCase().includes(q)
      ) {
        suggestions.push({ kind: 'agent', id: ag.id, agent: ag });
      }
    }
  }

  const triggerKey = excludeBracketMatch
    ? `ex:${excludeBracketMatch[1]}`
    : mentionMatch
      ? `m:${mentionMatch[1]}`
      : '';

  return {
    isOpen: suggestions.length > 0,
    isExcludeMode,
    triggerKey,
    suggestions,
    safeCursor,
    beforeCursor,
    afterCursor,
  };
}

export function applyMentionChoice(
  draft: string,
  cursorPos: number,
  item: MentionSuggestion
): MentionApplyResult {
  const safeCursor = Math.max(0, Math.min(cursorPos, draft.length));
  const beforeCursor = draft.slice(0, safeCursor);
  const afterCursor = draft.slice(safeCursor);

  let nextBefore = beforeCursor;
  let nextAfter = afterCursor;
  let nextCursor = safeCursor;

  const trailingSpace = nextAfter.startsWith(' ') ? '' : ' ';

  if (item.kind === 'broadcast_all') {
    nextBefore = beforeCursor.replace(MENTION_REPLACE_RE, `$1@全体成员${trailingSpace}`);
    nextCursor = nextBefore.length;
  } else if (item.kind === 'broadcast_filter') {
    nextBefore = beforeCursor.replace(MENTION_REPLACE_RE, '$1@all![');
    nextCursor = nextBefore.length;
    if (!nextAfter.startsWith(']') && !nextAfter.startsWith('】')) {
      nextAfter = `]${trailingSpace}${nextAfter}`;
    }
  } else if (item.kind === 'exclude_agent') {
    nextBefore = beforeCursor.replace(/[^,，、;；|\s\[【]*$/, item.agent.name);
    nextCursor = nextBefore.length;
    if (!nextAfter.startsWith(']') && !nextAfter.startsWith('】')) {
      nextAfter = `]${trailingSpace}${nextAfter}`;
    }
  } else {
    nextBefore = beforeCursor.replace(MENTION_REPLACE_RE, `$1@${item.agent.name}${trailingSpace}`);
    nextCursor = nextBefore.length;
  }

  return {
    nextDraft: nextBefore + nextAfter,
    nextCursor,
  };
}

export function dismissMentionPopover(
  draft: string,
  cursorPos: number,
  isExcludeMode: boolean
): MentionApplyResult {
  const safeCursor = Math.max(0, Math.min(cursorPos, draft.length));
  const beforeCursor = draft.slice(0, safeCursor);
  const afterCursor = draft.slice(safeCursor);

  if (isExcludeMode) {
    const closeIdx = afterCursor.search(/[\]】]/);
    if (closeIdx >= 0) {
      return {
        nextDraft: draft,
        nextCursor: safeCursor + closeIdx + 1,
      };
    }
    return { nextDraft: draft, nextCursor: safeCursor };
  }

  const nextBefore = beforeCursor.replace(/@[^\s@]*$/, '');
  return {
    nextDraft: nextBefore + afterCursor,
    nextCursor: nextBefore.length,
  };
}

export interface TableViewState {
  currentChannel: ChatChannel | undefined;
  visibleMessages: TableMessage[];
  pendingCheckMessages: TableMessage[];
  unadjudicatedSettledBatch: {
    batchId?: string;
    messageIds: string[];
    count: number;
  } | null;
  mySelfId: string;
  otherAgents: PiAgentProfile[];
  channelPeers: PiAgentProfile[];
  activeWorkingAgents: PiAgentProfile[];
  currentMemberNames: string;
  composerPlaceholder: string;
}

export function deriveTableViewState(
  state: Pick<AppModelState, 'campaign' | 'activeChannelId' | 'userRole'>
): TableViewState {
  const channels = state.campaign?.channels ?? [];
  const messages = state.campaign?.tableMessages ?? [];
  const agents = state.campaign?.agents ?? [];

  const currentChannel = channels.find((c) => c.id === state.activeChannelId) || channels[0];
  const visibleMessages = messages.filter((m) => m.channel === currentChannel?.id);
  const pendingCheckMessages = visibleMessages.filter((m) => Boolean(m.roll?.pending));

  // Detect a freshly settled roll batch awaiting manual KP adjudication trigger
  let unadjudicatedSettledBatch: TableViewState['unadjudicatedSettledBatch'] = null;
  if (pendingCheckMessages.length === 0 && visibleMessages.length > 0) {
    const tailDiceNotices: TableMessage[] = [];
    for (let i = visibleMessages.length - 1; i >= 0; i--) {
      const m = visibleMessages[i];
      if (m.authorKind === 'system' && m.roll && !m.roll.pending) {
        tailDiceNotices.push(m);
        continue;
      }
      if (m.authorKind === 'kp' && m.roll && !m.roll.pending) {
        continue;
      }
      break;
    }
    if (tailDiceNotices.length > 0) {
      const latestBatchId = tailDiceNotices[0].roll?.batchId;
      const kpCardsForBatch = visibleMessages.filter(
        (m) =>
          m.authorKind === 'kp' &&
          m.roll &&
          !m.roll.pending &&
          (latestBatchId ? m.roll.batchId === latestBatchId : true)
      );
      const batchCards = latestBatchId
        ? kpCardsForBatch
        : kpCardsForBatch.slice(-tailDiceNotices.length);
      if (batchCards.length > 0) {
        unadjudicatedSettledBatch = {
          batchId: latestBatchId,
          messageIds: batchCards.map((m) => m.id),
          count: batchCards.length,
        };
      }
    }
  }

  const mySelfId =
    state.userRole === 'human_kp'
      ? agents.find((a) => a.kind === 'kp')?.id || 'kp-core'
      : agents.find((a) => a.kind === 'human_pl')?.id || 'pl-human';
  const otherAgents = agents.filter((a) => a.id !== mySelfId);

  const channelMemberSet = new Set(currentChannel?.memberIds || []);
  const channelPeers = otherAgents.filter((ag) => channelMemberSet.has(ag.id));

  const activeWorkingAgents = agents.filter(
    (a) =>
      (a.activityState === 'thinking' ||
        a.activityState === 'tool_calling' ||
        a.activityState === 'acting') &&
      (a.activityChannelId
        ? a.activityChannelId === currentChannel?.id
        : Boolean(currentChannel?.memberIds.includes(a.id)))
  );

  const currentMemberNames = (currentChannel?.memberIds || [])
    .map((id) => agents.find((a) => a.id === id)?.name || id)
    .join('、');

  const composerPlaceholder =
    currentChannel?.kind === 'dm'
      ? `向「${currentChannel.name}」发私聊（输入 @ 可艾特成员）...`
      : currentChannel?.kind === 'group'
        ? `在群聊「${currentChannel.name}」发言（支持 @全体成员 / @all![除外]）...`
        : '在主桌讨论、@KP 推进剧情，或输入 @全体成员 / @all![KP] 过滤唤醒（Shift+Enter 换行）...';

  return {
    currentChannel,
    visibleMessages,
    pendingCheckMessages,
    unadjudicatedSettledBatch,
    mySelfId,
    otherAgents,
    channelPeers,
    activeWorkingAgents,
    currentMemberNames,
    composerPlaceholder,
  };
}

export interface CreateChannelInput {
  kind: 'dm' | 'group';
  name?: string;
  memberIds: string[];
}

export interface CustomRollInput {
  channel: string;
  expression: string;
  skill?: string;
  target?: number | null;
  ruleDirection?: 'auto' | 'lte' | 'gte' | 'raw';
  difficulty?: import('../types/trpg').DiceDifficulty;
  modifiers?: import('../types/trpg').CheckModifier[];
  actorName?: string;
  reason?: string;
  secret?: boolean;
}

export interface RequestChecksInput {
  channel: string;
  checks: Array<{
    actorName: string;
    skill: string;
    expression?: string;
    target?: number | null;
    ruleDirection?: 'auto' | 'lte' | 'gte' | 'raw';
    difficulty?: import('../types/trpg').DiceDifficulty;
    secret?: boolean;
    reason?: string;
    modifiers?: import('../types/trpg').CheckModifier[];
  }>;
}

export interface TableViewModel {
  selectChannel: (channelId: string) => void;
  createChannel: (payload: CreateChannelInput) => Promise<void>;
  deleteChannel: (channelId: string) => Promise<void>;
  /** Resolves `true` once the server has the message; `false` means the draft should be restored. */
  sendMessage: (
    text: string,
    channelId: string,
    sticker?: { url: string; name: string },
    images?: TableImageAttachment[]
  ) => Promise<boolean>;
  uploadChatImages: (files: File[] | FileList) => Promise<TableImageAttachment[]>;
  retryMessage: (messageId: string) => Promise<void>;
  editMessage: (messageId: string, body: string) => Promise<void>;
  deleteMessage: (messageId: string, mode?: 'single' | 'truncate') => Promise<void>;
  preemptChannel: (channelId?: string) => Promise<boolean>;
  requestChecks: (payload: RequestChecksInput) => Promise<void>;
  executeRoll: (rollId: string) => Promise<void>;
  executeRollBatch: (channelId: string, messageIds?: string[], batchId?: string) => Promise<void>;
  adjudicateRolls: (channelId: string, messageIds?: string[], batchId?: string, note?: string) => Promise<void>;
  customRoll: (payload: CustomRollInput) => Promise<void>;
  toggleAiPaused: () => void;
  startFreeChat: (channelId: string) => Promise<void>;
  stopFreeChat: (channelId: string) => Promise<void>;
  clearRoundHighlights: (channelId: string) => void;
  dismissMessageHighlight: (channelId: string, messageId: string) => void;
  loadStickers: () => Promise<{ stickersDir: string; stickers: StickerItem[] }>;
  uploadStickers: (
    files: FileList
  ) => Promise<{ savedCount: number; stickersDir: string; stickers: StickerItem[] }>;
}

export function createTableViewModel(
  store: ObservableStore<AppModelState>,
  repo: CampaignRepository
): TableViewModel {
  const selectChannel = (channelId: string): void => {
    store.setState({ activeChannelId: channelId });
  };

  const createChannel = async (payload: CreateChannelInput): Promise<void> => {
    const state = store.getState();
    const humanAgent = getHumanAgent(state.campaign);
    const createdBy =
      state.userRole === 'human_kp' ? 'kp-core' : humanAgent?.id || 'pl-human';

    const res = await repo.createChannel({
      ...payload,
      createdBy,
    });
    store.setState({
      campaign: res.campaign,
      activeChannelId: res.channel.id,
    });
  };

  const deleteChannel = async (channelId: string): Promise<void> => {
    const res = await repo.deleteChannel(channelId);
    store.setState({
      campaign: res.campaign,
      activeChannelId: 'main',
    });
  };

  const reconcileFromServer = async (): Promise<void> => {
    try {
      const latest = await repo.getCampaign();
      applyServerPayload(store, latest);
    } catch {
      // ignore if offline
    }
  };

  const uploadChatImages = async (files: File[] | FileList): Promise<TableImageAttachment[]> => {
    const res = await repo.uploadTableImages(files);
    return res.images || [];
  };

  const sendMessage = async (
    text: string,
    channelId: string,
    sticker?: { url: string; name: string },
    images?: TableImageAttachment[]
  ): Promise<boolean> => {
    const trimmed = text.trim();
    const attachedImages = images && images.length > 0 ? images : undefined;
    if (!trimmed && !sticker && !attachedImages) return false;

    const state = store.getState();
    const asRole: 'human_kp' | 'human_pl' =
      state.userRole === 'human_kp' ? 'human_kp' : 'human_pl';
    // Used after a failure to tell "never reached the server" (restore draft)
    // apart from "persisted, but the AI round errored" (don't duplicate).
    const countServerCopies = (): number =>
      (store.getState().campaign?.tableMessages || []).filter(
        (m) =>
          !m.id.startsWith('ooc-opt-') &&
          m.body === trimmed &&
          (m.authorKind === 'human_pl' || m.authorKind === 'kp') &&
          m.channel === channelId
      ).length;
    const serverCopiesBefore = countServerCopies();
    let optimisticId: string | null = null;

    // Optimistic UI: show the user's message immediately (0ms latency) before awaiting the AI turn loop.
    // The authoritative WebSocket `campaign_sync` or HTTP response cleanly replaces this optimistic entry.
    if (state.campaign) {
      const camp = state.campaign;
      const ch = camp.channels.find((c) => c.id === channelId) || camp.channels[0];
      const effectiveChannelId = ch?.id || channelId;
      const sender =
        asRole === 'human_kp'
          ? camp.agents.find((a) => a.kind === 'kp') || camp.agents[0]
          : getHumanAgent(camp);
      const senderId = sender?.id || 'pl-human';
      beginTableRound(store, effectiveChannelId, {
        channelId: effectiveChannelId,
        authorId: senderId,
        body: trimmed,
      });
      const now = new Date();
      const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      optimisticId = `ooc-opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const optimisticMsg: TableMessage = {
        id: optimisticId,
        channel: effectiveChannelId,
        authorId: senderId,
        authorName: asRole === 'human_kp' ? 'KP (你)' : sender?.name || '你',
        authorAvatarUrl: sender?.avatarUrl,
        authorKind: asRole === 'human_kp' ? 'kp' : 'human_pl',
        roleHint:
          asRole === 'human_kp'
            ? '主持人'
            : `控 ${sender?.boundPuppetName || '角色'}`,
        timestamp: ts,
        body: trimmed,
        sticker,
        images: attachedImages,
        isWhisper: Boolean(ch && ch.kind !== 'main'),
      };
      store.setState((prev) =>
        prev.campaign
          ? {
              ...prev,
              isBusy: true,
              campaign: {
                ...prev.campaign,
                tableMessages: [...prev.campaign.tableMessages, optimisticMsg],
              },
            }
          : { ...prev, isBusy: true }
      );
    } else {
      beginTableRound(store, channelId);
      store.setState({ isBusy: true });
    }

    try {
      const res = await repo.sendTableMessage({
        text: trimmed,
        channel: channelId,
        asRole,
        aiPaused: state.aiPaused,
        autoActStage: state.userRole === 'human_pl' && state.controlMode === 'auto',
        sticker,
        images: attachedImages,
      });
      store.setState({ campaign: res.campaign });
      return true;
    } catch {
      // The notice centre already surfaced the error (see noticeViewModel).
      await reconcileFromServer();
      if (optimisticId) {
        const staleId = optimisticId;
        store.setState((prev) =>
          prev.campaign
            ? {
                ...prev,
                campaign: {
                  ...prev.campaign,
                  tableMessages: prev.campaign.tableMessages.filter((m) => m.id !== staleId),
                },
              }
            : prev
        );
      }
      return countServerCopies() > serverCopiesBefore;
    } finally {
      store.setState({ isBusy: false });
    }
  };

  const retryMessage = async (messageId: string): Promise<void> => {
    store.setState({ isBusy: true });
    try {
      const res = await repo.retryTableMessage(messageId);
      store.setState({ campaign: res.campaign });
    } catch {
      await reconcileFromServer();
    } finally {
      store.setState({ isBusy: false });
    }
  };

  const editMessage = async (messageId: string, body: string): Promise<void> => {
    const trimmed = body.trim();
    if (!trimmed) return;
    const res = await repo.editTableMessage(messageId, trimmed);
    store.setState({ campaign: res.campaign });
  };

  const deleteMessage = async (
    messageId: string,
    mode: 'single' | 'truncate' = 'single'
  ): Promise<void> => {
    const res = await repo.deleteTableMessage(messageId, mode);
    store.setState({ campaign: res.campaign });
  };

  const preemptChannel = async (channelId?: string): Promise<boolean> => {
    try {
      const targetChannel = channelId || store.getState().activeChannelId || 'main';
      const res = await repo.preemptTableChannel(targetChannel);
      if (res.preempted) {
        store.setState({ freeChatRunning: false });
      }
      return Boolean(res.preempted);
    } catch {
      return false;
    }
  };

  const requestChecks = async (payload: RequestChecksInput): Promise<void> => {
    const res = await repo.requestChecks(payload);
    store.setState({ campaign: res.campaign });
  };

  // Pure CSPRNG roll settles in milliseconds without locking other cards or jumping to Stage!
  const executeRoll = async (rollId: string): Promise<void> => {
    try {
      const res = await repo.executeRoll(rollId);
      store.setState({ campaign: res.campaign });
    } catch {
      await reconcileFromServer();
    }
  };

  const executeRollBatch = async (
    channelId: string,
    messageIds?: string[],
    batchId?: string
  ): Promise<void> => {
    try {
      const res = await repo.executeRollBatch({ channel: channelId, messageIds, batchId });
      store.setState({ campaign: res.campaign });
    } catch {
      await reconcileFromServer();
    }
  };

  const adjudicateRolls = async (
    channelId: string,
    messageIds?: string[],
    batchId?: string,
    note?: string
  ): Promise<void> => {
    beginTableRound(store, channelId);
    store.setState({ isBusy: true });
    try {
      const res = await repo.adjudicateRolls({ channel: channelId, messageIds, batchId, note });
      store.setState({ campaign: res.campaign });
    } catch {
      await reconcileFromServer();
    } finally {
      store.setState({ isBusy: false });
    }
  };

  const customRoll = async (payload: CustomRollInput): Promise<void> => {
    const state = store.getState();
    const res = await repo.customRoll({
      ...payload,
      asRole: state.userRole === 'human_kp' ? 'human_kp' : 'human_pl',
    });
    store.setState({ campaign: res.campaign });
  };

  const toggleAiPaused = (): void => {
    store.setState((prev) => ({ ...prev, aiPaused: !prev.aiPaused }));
  };

  const startFreeChat = async (channelId: string): Promise<void> => {
    const maxTurns = store.getState().campaign?.maxAutonomousTurns || 3;
    beginTableRound(store, channelId);
    store.setState({ isBusy: true, freeChatRunning: true });
    try {
      const res = await repo.startFreeChat({
        channel: channelId,
        maxTurns,
      });
      store.setState({ campaign: res.campaign });
    } catch {
      await reconcileFromServer();
    } finally {
      store.setState({ freeChatRunning: false, isBusy: false });
    }
  };

  const stopFreeChat = async (channelId: string): Promise<void> => {
    await repo.stopFreeChat(channelId);
    store.setState({ freeChatRunning: false });
  };

  const clearRoundHighlights = (channelId: string): void => {
    clearTableRoundHighlights(store, channelId);
  };

  const dismissMessageHighlight = (channelId: string, messageId: string): void => {
    dismissTableMessageHighlight(store, channelId, messageId);
  };

  const loadStickers = () => repo.getStickers();

  const uploadStickers = (files: FileList) => repo.uploadStickers(files);

  return {
    selectChannel,
    createChannel,
    deleteChannel,
    sendMessage,
    uploadChatImages,
    retryMessage,
    editMessage,
    deleteMessage,
    preemptChannel,
    requestChecks,
    executeRoll,
    executeRollBatch,
    adjudicateRolls,
    customRoll,
    toggleAiPaused,
    startFreeChat,
    stopFreeChat,
    clearRoundHighlights,
    dismissMessageHighlight,
    loadStickers,
    uploadStickers,
  };
}
