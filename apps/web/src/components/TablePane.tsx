import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Dices,
  ExternalLink,
  ImagePlus,
  LayoutGrid,
  Loader2,
  Map as MapIcon,
  Minimize2,
  Pencil,
  Plus,
  Radio,
  RotateCcw,
  Scissors,
  Send,
  Smile,
  Square,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type { CheckModifier, DiceDifficulty, StickerItem, TableImageAttachment } from '../types/trpg';
import {
  applyMentionChoice,
  computeMentionPopoverState,
  deriveTableViewState,
  dismissMentionPopover,
  useAppSelector,
  useCanvasViewModel,
  useTableViewModel,
  useWorkspaceViewModel,
  type MentionSuggestion,
  adaptCopyForLayout,
  useAppearanceSelector,
} from '../viewmodels';
import { RichMarkdown } from './RichMarkdown';
import {
  AgentTelemetryPopover,
  formatUsdCost,
  getContextBarTone,
} from './AgentTelemetryPopover';
import {
  PaneWindowControls,
  type DesktopPaneLayoutControl,
} from './liquid/PaneWindowControls';

export const TablePane: React.FC<{ paneLayout?: DesktopPaneLayoutControl }> = ({ paneLayout }) => {
  const tableVM = useTableViewModel();
  const layoutMode = useAppearanceSelector((s) => s.layoutMode);
  const canvasVM = useCanvasViewModel();
  const workspaceVM = useWorkspaceViewModel();
  const state = useAppSelector((s) => ({
    campaign: s.campaign,
    activeChannelId: s.activeChannelId,
    userRole: s.userRole,
    aiPaused: s.aiPaused,
    freeChatRunning: s.freeChatRunning,
    isBusy: s.isBusy,
    roundNewTableMessageIds: s.roundNewTableMessageIds,
    activeTableStreams: s.activeTableStreams,
  }));

  const [draft, setDraft] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [editMsgDraft, setEditMsgDraft] = useState('');
  const [savingMsgEdit, setSavingMsgEdit] = useState(false);
  const [confirmTruncateMsgId, setConfirmTruncateMsgId] = useState<string | null>(null);
  const lastPreemptAtRef = useRef<number>(0);
  const [openTraces, setOpenTraces] = useState<Record<string, boolean>>({});
  const [channelModalOpen, setChannelModalOpen] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [diceBarOpen, setDiceBarOpen] = useState(false);
  const [diceSubmitting, setDiceSubmitting] = useState(false);
  const [diceActionMode, setDiceActionMode] = useState<'request' | 'roll'>(
    state.userRole === 'human_kp' ? 'request' : 'roll'
  );
  const [diceExpr, setDiceExpr] = useState('1d100');
  const [diceSkill, setDiceSkill] = useState('侦查');
  const [diceTarget, setDiceTarget] = useState(65);
  const [diceDirection, setDiceDirection] = useState<'auto' | 'lte' | 'gte' | 'raw'>('auto');
  const [diceDifficulty, setDiceDifficulty] = useState<DiceDifficulty>('regular');
  const [diceSelectedActors, setDiceSelectedActors] = useState<string[]>([]);
  const [diceModVal, setDiceModVal] = useState(0);
  const [diceModLabel, setDiceModLabel] = useState('');
  const [diceReason, setDiceReason] = useState('');
  const [diceSecret, setDiceSecret] = useState(false);
  const [rollingIds, setRollingIds] = useState<Record<string, boolean>>({});
  const [batchRolling, setBatchRolling] = useState(false);

  // @Mention & @all![exclude] autocomplete UI state
  const [mentionIdx, setMentionIdx] = useState(0);
  const [cursorPos, setCursorPos] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Local Sticker Picker state
  const [stickerOpen, setStickerOpen] = useState(false);
  const [stickers, setStickers] = useState<StickerItem[]>([]);
  const [stickersDir, setStickersDir] = useState('');
  const [uploadingSticker, setUploadingSticker] = useState(false);

  // Chat image attachments (picker / Cmd+V paste / drag-and-drop) + Lightbox
  const [pendingImages, setPendingImages] = useState<TableImageAttachment[]>([]);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragOverComposer, setIsDragOverComposer] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<TableImageAttachment | null>(null);
  const [settingMapBg, setSettingMapBg] = useState(false);
  const chatImageInputRef = useRef<HTMLInputElement | null>(null);

  // Hover floating telemetry card for topbar agent avatars (uses fixed portal to escape roster overflow-x)
  const [hoveredAgentPopover, setHoveredAgentPopover] = useState<{
    agentId: string;
    rect: DOMRect;
  } | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);

  const cancelHoverClose = () => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  };

  const openAgentHover = (agentId: string, el: HTMLElement) => {
    cancelHoverClose();
    setHoveredAgentPopover({ agentId, rect: el.getBoundingClientRect() });
  };

  const scheduleHoverClose = () => {
    cancelHoverClose();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoveredAgentPopover(null);
      hoverCloseTimerRef.current = null;
    }, 140);
  };

  useEffect(() => () => cancelHoverClose(), []);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const streamContentRef = useRef<HTMLDivElement | null>(null);
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const view = deriveTableViewState(state);
  const campaignId = state.campaign?.id ?? '';
  const scrollScopeKey = campaignId ? `${campaignId}::${state.activeChannelId}` : '';
  const activeChannelStreams = Object.values(state.activeTableStreams).filter(
    (ev) => (ev.channelId || 'main') === (view.currentChannel?.id || state.activeChannelId || 'main')
  );
  const tableStreamFootprint = activeChannelStreams.reduce((acc, ev) => acc + ev.fullText.length, 0);
  const prevLenRef = useRef<number>(view.visibleMessages.length);
  const [elapsedTick, setElapsedTick] = useState(0);

  const mentionPopover = computeMentionPopoverState(draft, cursorPos, view.channelPeers);

  useEffect(() => {
    if (view.activeWorkingAgents.length === 0) return;
    const timer = window.setInterval(() => setElapsedTick((t) => t + 1), 250);
    return () => window.clearInterval(timer);
  }, [view.activeWorkingAgents.length]);

  // Effect 1 (StrictMode-safe): snap immediately to bottom on mount, campaign switch, or channel switch,
  // and keep glued through async sticker/image/KaTeX/Mermaid layout settles unless user scrolls.
  useLayoutEffect(() => {
    if (!scrollScopeKey) return;
    prevLenRef.current = view.visibleMessages.length;

    let userInteracted = false;
    const snapBottom = () => {
      if (userInteracted) return;
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    };

    const el = scrollRef.current;
    const stopFollowing = () => {
      userInteracted = true;
    };
    el?.addEventListener('wheel', stopFollowing, { passive: true });
    el?.addEventListener('touchstart', stopFollowing, { passive: true });
    el?.addEventListener('pointerdown', stopFollowing, { passive: true });

    snapBottom();
    const raf = window.requestAnimationFrame(snapBottom);
    const t1 = window.setTimeout(snapBottom, 120);
    const t2 = window.setTimeout(snapBottom, 450);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && streamContentRef.current) {
      ro = new ResizeObserver(snapBottom);
      ro.observe(streamContentRef.current);
    }
    const stopRoTimer = window.setTimeout(() => {
      ro?.disconnect();
    }, 1500);

    return () => {
      el?.removeEventListener('wheel', stopFollowing);
      el?.removeEventListener('touchstart', stopFollowing);
      el?.removeEventListener('pointerdown', stopFollowing);
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(stopRoTimer);
      ro?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollScopeKey]);

  // Effect 2: smooth scroll when new messages arrive, agents begin working, or streams advance
  useEffect(() => {
    if (
      view.visibleMessages.length > prevLenRef.current ||
      view.activeWorkingAgents.length > 0 ||
      activeChannelStreams.length > 0
    ) {
      const el = scrollRef.current;
      if (el) {
        const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 220;
        if (view.visibleMessages.length > prevLenRef.current || nearBottom) {
          el.scrollTo({
            top: el.scrollHeight,
            behavior: activeChannelStreams.length > 0 ? 'auto' : 'smooth',
          });
        }
      } else {
        listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }
    }
    prevLenRef.current = view.visibleMessages.length;
  }, [
    view.visibleMessages.length,
    view.activeWorkingAgents.length,
    activeChannelStreams.length,
    tableStreamFootprint,
  ]);

  useEffect(() => {
    if (!stickerOpen) return;
    void tableVM
      .loadStickers()
      .then((res) => {
        setStickers(res.stickers);
        setStickersDir(res.stickersDir);
      })
      .catch(() => {
        // ignore
      });
  }, [stickerOpen, tableVM]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionPopover.triggerKey, state.activeChannelId]);

  useEffect(() => {
    setDiceActionMode(state.userRole === 'human_kp' ? 'request' : 'roll');
  }, [state.userRole]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage]);

  if (!state.campaign) return null;

  const { campaign, userRole, aiPaused, freeChatRunning, isBusy } = state;
  const maxAutonomousTurns = campaign.maxAutonomousTurns ?? 3;
  const {
    currentChannel,
    visibleMessages,
    pendingCheckMessages,
    unadjudicatedSettledBatch,
    mySelfId,
    otherAgents,
    activeWorkingAgents,
    currentMemberNames,
    composerPlaceholder,
  } = view;

  const lookupPuppetTarget = (actorName: string, skillName: string): number | null => {
    const trimmed = skillName.trim();
    if (!trimmed) return null;
    const puppet = campaign.puppets.find((p) => p.name === actorName);
    const sp = puppet?.stateProjection;
    if (!sp) return null;
    if (sp.skills && typeof sp.skills[trimmed] === 'number') return sp.skills[trimmed];
    if (sp.attributes && typeof sp.attributes[trimmed] === 'number') return sp.attributes[trimmed];
    return null;
  };

  const toggleDiceActor = (actorName: string) => {
    setDiceSelectedActors((prev) => {
      const next = prev.includes(actorName)
        ? prev.filter((x) => x !== actorName)
        : [...prev, actorName];
      if (next.length === 1) {
        const autoTarget = lookupPuppetTarget(next[0], diceSkill);
        if (autoTarget !== null) setDiceTarget(autoTarget);
      }
      return next;
    });
  };

  const buildQuickModifiers = (): CheckModifier[] | undefined => {
    if (!Number.isFinite(diceModVal) || diceModVal === 0) return undefined;
    const isGte =
      diceDirection === 'gte' ||
      (diceDirection === 'auto' && !/d100/i.test(diceExpr.trim()));
    return [
      {
        kind: isGte ? 'roll_delta' : 'target_delta',
        label: diceModLabel.trim() || '临场修正',
        value: diceModVal,
        source: userRole === 'human_kp' ? 'KP 裁定' : '玩家填写',
      },
    ];
  };

  const handleSinglePendingRoll = async (messageId: string) => {
    if (rollingIds[messageId] || batchRolling) return;
    setRollingIds((prev) => ({ ...prev, [messageId]: true }));
    try {
      await tableVM.executeRoll(messageId);
    } finally {
      setRollingIds((prev) => {
        const copy = { ...prev };
        delete copy[messageId];
        return copy;
      });
    }
  };

  const handleBatchPendingRoll = async () => {
    if (!currentChannel || batchRolling || pendingCheckMessages.length === 0) return;
    setBatchRolling(true);
    try {
      await tableVM.executeRollBatch(
        currentChannel.id,
        pendingCheckMessages.map((m) => m.id)
      );
    } finally {
      setBatchRolling(false);
    }
  };

  const applySuggestion = (item: MentionSuggestion) => {
    const { nextDraft, nextCursor } = applyMentionChoice(draft, cursorPos, item);
    setDraft(nextDraft);
    setCursorPos(nextCursor);
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    }, 0);
  };

  const toggleTrace = (id: string) => {
    setOpenTraces((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleAttachImageFiles = async (rawFiles: File[] | FileList | null) => {
    if (!rawFiles || rawFiles.length === 0 || userRole === 'spectator') return;
    const imageFiles = Array.from(rawFiles).filter(
      (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name)
    );
    if (imageFiles.length === 0) {
      setUploadError('仅支持上传 PNG / JPG / WebP / GIF 格式图片');
      return;
    }
    const remaining = Math.max(0, 6 - pendingImages.length);
    if (remaining === 0) {
      setUploadError('单条消息最多附带 6 张图片');
      return;
    }
    setUploadError(null);
    setUploadingImages(true);
    try {
      const uploaded = await tableVM.uploadChatImages(imageFiles.slice(0, remaining));
      if (uploaded.length > 0) {
        setPendingImages((prev) => [...prev, ...uploaded].slice(0, 6));
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '图片上传失败，请重试');
    } finally {
      setUploadingImages(false);
    }
  };

  const handleChatImageInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    await handleAttachImageFiles(files);
    e.target.value = '';
  };

  const handleComposerPaste: React.ClipboardEventHandler<HTMLTextAreaElement> = (e) => {
    if (userRole === 'spectator') return;
    const dt = e.clipboardData;
    if (!dt) return;
    const pastedImages: File[] = [];
    if (dt.items && dt.items.length > 0) {
      for (let i = 0; i < dt.items.length; i++) {
        const item = dt.items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) pastedImages.push(f);
        }
      }
    }
    if (pastedImages.length === 0 && dt.files && dt.files.length > 0) {
      for (let i = 0; i < dt.files.length; i++) {
        const f = dt.files[i];
        if (f.type.startsWith('image/')) pastedImages.push(f);
      }
    }
    if (pastedImages.length > 0) {
      const hasPlainText = Boolean(dt.getData('text/plain')?.trim());
      if (!hasPlainText) e.preventDefault();
      void handleAttachImageFiles(pastedImages);
    }
  };

  const handleComposerDragOver: React.DragEventHandler<HTMLDivElement> = (e) => {
    if (userRole === 'spectator') return;
    if (Array.from(e.dataTransfer.types || []).includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      if (!isDragOverComposer) setIsDragOverComposer(true);
    }
  };

  const handleComposerDragLeave: React.DragEventHandler<HTMLDivElement> = (e) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOverComposer(false);
    }
  };

  const handleComposerDrop: React.DragEventHandler<HTMLDivElement> = (e) => {
    setIsDragOverComposer(false);
    if (userRole === 'spectator') return;
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      void handleAttachImageFiles(files);
    }
  };

  const handleRemovePendingImage = (idx: number) => {
    setPendingImages((prev) => prev.filter((_, i) => i !== idx));
    setUploadError(null);
  };

  const handleSend = () => {
    const trimmed = draft.trim();
    if ((!trimmed && pendingImages.length === 0) || isBusy || uploadingImages || !currentChannel) {
      return;
    }
    const attached = pendingImages.length > 0 ? [...pendingImages] : undefined;
    void tableVM.sendMessage(trimmed, currentChannel.id, undefined, attached).then((delivered) => {
      if (delivered) return;
      // Never reached the server: give the player their words back instead of losing them.
      setDraft((cur) => (cur.trim() ? cur : trimmed));
      if (attached) setPendingImages((cur) => (cur.length > 0 ? cur : attached));
    });
    setDraft('');
    setPendingImages([]);
    setUploadError(null);
  };

  const handleSendSticker = (stk: StickerItem) => {
    if (isBusy || uploadingImages || !currentChannel) return;
    const attached = pendingImages.length > 0 ? [...pendingImages] : undefined;
    void tableVM.sendMessage(
      draft.trim(),
      currentChannel.id,
      {
        url: stk.url,
        name: stk.name,
      },
      attached
    );
    setDraft('');
    setPendingImages([]);
    setUploadError(null);
    setStickerOpen(false);
  };

  const handleUploadStickers = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploadingSticker(true);
    try {
      const res = await tableVM.uploadStickers(files);
      setStickers(res.stickers);
      setStickersDir(res.stickersDir);
    } finally {
      setUploadingSticker(false);
      e.target.value = '';
    }
  };

  // IME-safe key handler + @mention keyboard navigation
  const handleKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement> = (e) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (mentionPopover.isOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionPopover.suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx(
          (i) => (i - 1 + mentionPopover.suggestions.length) % mentionPopover.suggestions.length
        );
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = mentionPopover.suggestions[mentionIdx] || mentionPopover.suggestions[0];
        if (chosen) applySuggestion(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        const dismissed = dismissMentionPopover(draft, cursorPos, mentionPopover.isExcludeMode);
        setDraft(dismissed.nextDraft);
        setCursorPos(dismissed.nextCursor);
        if (mentionPopover.isExcludeMode) {
          textareaRef.current?.setSelectionRange(dismissed.nextCursor, dismissed.nextCursor);
        }
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const openChannelModal = () => {
    setSelectedMembers(otherAgents.filter((a) => a.kind === 'ai_pl').map((a) => a.id));
    setChannelModalOpen(true);
  };

  const toggleMember = (id: string) => {
    setSelectedMembers((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const currentChannelNewIds = currentChannel
    ? (state.roundNewTableMessageIds[currentChannel.id] ?? [])
    : [];
  const currentChannelNewSet = new Set(currentChannelNewIds);

  const jumpToFirstNewTableMsg = () => {
    const firstId = currentChannelNewIds[0];
    if (!firstId) return;
    const el = document.getElementById(`table-msg-${firstId}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleSaveMessageEdit = async (messageId: string) => {
    if (!editMsgDraft.trim() || savingMsgEdit) return;
    setSavingMsgEdit(true);
    try {
      await tableVM.editMessage(messageId, editMsgDraft);
      setEditingMsgId(null);
      setEditMsgDraft('');
    } finally {
      setSavingMsgEdit(false);
    }
  };

  const maybePreemptOnTyping = (nextText: string) => {
    if (userRole === 'spectator' || !nextText.trim()) return;
    if (!freeChatRunning && activeWorkingAgents.length === 0 && !isBusy) return;
    const now = Date.now();
    if (now - lastPreemptAtRef.current < 2500) return;
    lastPreemptAtRef.current = now;
    void tableVM.preemptChannel(currentChannel?.id);
  };

  const diceSkillPuppet = (() => {
    if (userRole === 'human_kp' && diceSelectedActors.length === 1) {
      return campaign.puppets.find((p) => p.name === diceSelectedActors[0]) || campaign.puppets[0];
    }
    const humanAg = campaign.agents.find((a) => a.kind === 'human_pl');
    if (humanAg?.boundPuppetId) {
      const bound = campaign.puppets.find((p) => p.id === humanAg.boundPuppetId);
      if (bound) return bound;
    }
    return campaign.puppets.find((p) => p.roleType === 'pc') || campaign.puppets[0];
  })();
  const diceSkillEntries = Object.entries(diceSkillPuppet?.stateProjection?.skills || {}).filter(
    ([, val]) => typeof val === 'number' && Number.isFinite(val)
  );

  const isCollapsed = Boolean(paneLayout?.isCollapsed);
  const isMaximized = Boolean(paneLayout?.isMaximized);

  return (
    <section
      className={`pane pane-table ${isCollapsed ? 'is-collapsed' : ''} ${
        isMaximized ? 'is-maximized' : ''
      }`}
      aria-label="玩家桌边聊天室"
    >
      <header className="pane-header">
        {isCollapsed ? (
          <>
            <PaneWindowControls layout={paneLayout} paneTitle="玩家聊天室" />
            <h2
              className="pane-title"
              onClick={paneLayout?.onToggleCollapse}
              style={{ cursor: 'pointer' }}
              title="点击展开玩家聊天室"
            >
              玩家聊天室
            </h2>
          </>
        ) : (
          <>
            <div className="pane-title-group">
              <h2 className="pane-title">玩家聊天室</h2>
              {currentChannel && currentChannelNewIds.length > 0 && (
                <div className="round-new-pill" role="status" aria-label={`当前轮新增 ${currentChannelNewIds.length} 条消息`}>
                  <button
                    type="button"
                    className="round-new-pill-jump"
                    onClick={jumpToFirstNewTableMsg}
                    title="点击定位到当前轮第一条新消息"
                  >
                    <span className="round-new-dot" aria-hidden="true" />
                    <span>本轮 +{currentChannelNewIds.length}</span>
                  </button>
                  <button
                    type="button"
                    className="round-new-pill-clear"
                    onClick={() => tableVM.clearRoundHighlights(currentChannel.id)}
                    title="清除本轮新消息高亮"
                    aria-label="清除本轮新消息高亮"
                  >
                    <X size={11} />
                  </button>
                </div>
              )}
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="btn-quiet"
                onClick={openChannelModal}
                title="拉一对一私聊或自定义多人分队群聊"
              >
                <Plus size={14} />
                拉私聊 / 群聊
              </button>
              <PaneWindowControls layout={paneLayout} paneTitle="玩家聊天室" />
            </div>
          </>
        )}
      </header>

      <div className="canvas-tabs" role="tablist" aria-label="聊天室频道">
        {campaign.channels.map((ch) => {
          const chNewCount = state.roundNewTableMessageIds[ch.id]?.length ?? 0;
          return (
            <button
              key={ch.id}
              type="button"
              role="tab"
              className="canvas-tab"
              aria-selected={currentChannel?.id === ch.id}
              onClick={() => tableVM.selectChannel(ch.id)}
            >
              <span>{ch.name}</span>
              {chNewCount > 0 && (
                <span
                  className="round-new-dot is-inline"
                  title={`该频道本轮新增 ${chNewCount} 条消息`}
                  aria-label={`本轮新增 ${chNewCount} 条`}
                />
              )}
            </button>
          );
        })}
      </div>

      {currentChannel && currentChannel.kind !== 'main' && (
        <div className="pane-subbar">
          <span className="stage-speaker-meta">
            <Users size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
            成员：{currentMemberNames} · 频道外不可见
          </span>
          <button
            type="button"
            className="btn-text"
            onClick={() => void tableVM.deleteChannel(currentChannel.id)}
          >
            <Trash2 size={13} />
            关闭频道
          </button>
        </div>
      )}

      {/* Agent Roster: clearly displays player identity, live usage bar, and hover telemetry popover */}
      <div className="agent-roster" aria-label="在线玩家（悬停查看实时用量与缓存，点击单独配置）">
        {campaign.agents.map((ag) => {
          const isMe = ag.id === mySelfId;
          const isAi = ag.kind !== 'human_pl';
          const isWorking =
            ag.activityState === 'thinking' ||
            ag.activityState === 'tool_calling' ||
            ag.activityState === 'acting';
          const isError = ag.activityState === 'error';
          const puppetLabel =
            ag.kind === 'kp' ? '' : ag.boundPuppetName ? `控 ${ag.boundPuppetName}` : '';
          const tel = isAi ? ag.telemetry : undefined;
          const ctxPct = tel?.contextPercent ?? null;
          const ctxTone = getContextBarTone(ctxPct, tel?.isCompacting);
          const barWidthPct = tel?.isCompacting
            ? 100
            : ctxPct !== null
              ? Math.max(2, Math.min(100, ctxPct))
              : tel && tel.contextTokens > 0
                ? 14
                : 0;

          return (
            <button
              key={ag.id}
              type="button"
              className={`agent-member-btn ${isMe ? 'is-me' : ''} ${isAi ? 'has-telemetry' : ''} ${
                hoveredAgentPopover?.agentId === ag.id ? 'is-hovered' : ''
              }`}
              onClick={() => {
                setHoveredAgentPopover(null);
                workspaceVM.inspectAgent(ag.id);
              }}
              onMouseEnter={isAi ? (e) => openAgentHover(ag.id, e.currentTarget) : undefined}
              onMouseLeave={isAi ? scheduleHoverClose : undefined}
              onFocus={isAi ? (e) => openAgentHover(ag.id, e.currentTarget) : undefined}
              onBlur={isAi ? scheduleHoverClose : undefined}
              title={
                isAi
                  ? undefined
                  : `配置 ${ag.name} 的个人主页与操控设定`
              }
            >
              <img
                className={`avatar-img avatar-xs ${isWorking ? 'avatar-working-ring' : ''}`}
                src={ag.avatarUrl}
                alt={ag.name}
                style={isWorking ? undefined : { borderColor: ag.accentColor }}
              />
              <span>
                {isMe && ag.boundPuppetName ? `${ag.boundPuppetName} (${ag.name})` : ag.name}
              </span>
              {!isMe && puppetLabel && !isWorking && (
                <span className="agent-puppet-hint">{puppetLabel}</span>
              )}
              {isAi && tel && (
                <span className={`agent-mini-metrics tabular is-${ctxTone}`}>
                  {tel.isCompacting ? (
                    <span>压缩中</span>
                  ) : ctxPct !== null ? (
                    <span>{Math.round(ctxPct)}%</span>
                  ) : null}
                  {!isWorking && tel.totals.costUsd !== null && tel.totals.costUsd > 0 && (
                    <span className="agent-mini-cost">{formatUsdCost(tel.totals.costUsd)}</span>
                  )}
                </span>
              )}
              <span
                className={`agent-status-text ${isWorking ? 'is-active' : isError ? 'is-error' : ''}`}
              >
                {isWorking && <Loader2 size={13} className="spin-icon" aria-hidden="true" />}
                {isError && <AlertCircle size={13} aria-hidden="true" />}
                <span>{ag.status}</span>
              </span>
              {isAi && (
                <span className="agent-usage-rail" aria-hidden="true">
                  <span
                    className={`agent-usage-fill is-${ctxTone}`}
                    style={{ width: `${barWidthPct}%` }}
                  />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {hoveredAgentPopover &&
        (() => {
          const hoveredAg = campaign.agents.find((a) => a.id === hoveredAgentPopover.agentId);
          if (!hoveredAg || hoveredAg.kind === 'human_pl') return null;
          return (
            <AgentTelemetryPopover
              agent={hoveredAg}
              anchorRect={hoveredAgentPopover.rect}
              onMouseEnter={cancelHoverClose}
              onMouseLeave={scheduleHoverClose}
              onOpenWorkbench={(id) => {
                setHoveredAgentPopover(null);
                workspaceVM.inspectAgent(id);
              }}
            />
          );
        })()}

      {/* Live Composable Campaign Director Stack Breadcrumb (only rendered when stack is non-empty) */}
      {campaign.directorStack && campaign.directorStack.length > 0 && (
        <div className="director-stack-rail" role="status" aria-label="当前可组合导演栈">
          <span className="director-stack-prefix">导演栈</span>
          <div className="director-stack-frames">
            {campaign.directorStack.map((frame, idx) => (
              <React.Fragment key={frame.id}>
                {idx > 0 && <ChevronRight size={12} className="director-stack-sep" />}
                <span
                  className={`director-frame-pill is-${frame.kind} ${
                    frame.status === 'paused' ? 'is-paused' : ''
                  }`}
                  title={frame.detail || frame.label}
                >
                  <span className="director-frame-label">
                    {frame.label}
                    {typeof frame.step === 'number' && typeof frame.maxSteps === 'number'
                      ? ` ${frame.step}/${frame.maxSteps}`
                      : ''}
                  </span>
                  <button
                    type="button"
                    className="director-frame-pop"
                    onClick={() => void workspaceVM.popDirector(frame.id)}
                    title={`弹出并终止「${frame.label}」及其上层嵌套导演`}
                    aria-label={`弹出 ${frame.label}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      <div className="pane-scroll" ref={scrollRef}>
        <div className="table-stream" ref={streamContentRef}>
          {visibleMessages.map((msg) => {
            const traceOpen = Boolean(openTraces[msg.id]);
            const isDiceMaiden = msg.authorId === 'system-dice-maiden';
            const authorObj = isDiceMaiden
              ? undefined
              : campaign.agents.find((a) => a.id === msg.authorId);
            const avatarUrl = msg.authorAvatarUrl || authorObj?.avatarUrl;

            const rollOutcomeLabel = (outcome?: NonNullable<typeof msg.roll>['outcome']) => {
              switch (outcome) {
                case 'critical':
                  return '大成功';
                case 'extreme':
                  return '极限成功';
                case 'hard':
                  return '困难成功';
                case 'success':
                  return '普通成功';
                case 'partial_fail':
                  return '险败';
                case 'fail':
                  return '普通失败';
                case 'severe_fail':
                  return '严重失败';
                case 'fumble':
                  return '大失败';
                case 'raw':
                  return '纯点数';
                default:
                  return '';
              }
            };

            const isRoundNew = currentChannelNewSet.has(msg.id);
            const isSystemNotice = msg.authorKind === 'system' && !isDiceMaiden;
            const isCompactionNotice = msg.authorId === 'system-context-compaction';

            return (
              <article
                key={msg.id}
                id={`table-msg-${msg.id}`}
                className={`ooc-msg ${isDiceMaiden ? 'is-dice-maiden' : ''} ${
                  isSystemNotice ? 'is-system-notice' : ''
                } ${isCompactionNotice ? 'is-compaction-notice' : ''} ${
                  isRoundNew ? 'is-round-new' : ''
                }`}
              >
                <div className="stage-entry-row">
                  {isSystemNotice && (
                    <span className="ooc-system-icon-badge" aria-hidden="true">
                      <Minimize2 size={13} />
                    </span>
                  )}
                  {avatarUrl &&
                    (authorObj ? (
                      <button
                        type="button"
                        style={{ padding: 0, border: 'none', background: 'transparent' }}
                        onClick={() => workspaceVM.inspectAgent(authorObj.id)}
                        title={`打开玩家 ${msg.authorName} 独立配置与主页`}
                      >
                        <img
                          className="avatar-img avatar-sm"
                          src={avatarUrl}
                          alt={msg.authorName}
                          style={{ borderColor: authorObj.accentColor }}
                        />
                      </button>
                    ) : (
                      <img
                        className="avatar-img avatar-sm"
                        src={avatarUrl}
                        alt={msg.authorName}
                        style={isDiceMaiden ? { borderColor: 'var(--accent)' } : undefined}
                      />
                    ))}

                  <div className="stage-entry-main">
                    <div className="ooc-msg-head">
                      <div className="ooc-author-wrap">
                        {isRoundNew && currentChannel && (
                          <button
                            type="button"
                            className="round-new-dot-btn"
                            onClick={() =>
                              tableVM.dismissMessageHighlight(currentChannel.id, msg.id)
                            }
                            title="当前轮新消息（点击清除此圆点）"
                            aria-label="当前轮新消息，点击清除"
                          >
                            <span className="round-new-dot" aria-hidden="true" />
                          </button>
                        )}
                        <span
                          className={`ooc-author ${
                            isDiceMaiden
                              ? 'is-dice-maiden'
                              : msg.authorKind === 'kp'
                                ? 'is-kp'
                                : msg.authorKind === 'human_pl'
                                  ? 'is-human'
                                  : ''
                          }`}
                        >
                          {msg.authorName}
                        </span>
                        {msg.roleHint && <span className="ooc-role-note">{msg.roleHint}</span>}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {userRole !== 'spectator' && !msg.id.startsWith('ooc-opt-') && (
                          <span className="lg-msg-actions" role="group" aria-label="消息微调操作">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMsgId(msg.id);
                                setEditMsgDraft(msg.body || '');
                                setConfirmTruncateMsgId(null);
                              }}
                              title="行内微调此条消息内容"
                            >
                              <Pencil size={11} />
                              编辑
                            </button>
                            <button
                              type="button"
                              className="is-danger"
                              disabled={isBusy}
                              onClick={() => {
                                setConfirmTruncateMsgId(null);
                                void tableVM.deleteMessage(msg.id, 'single');
                              }}
                              title="删除此条消息"
                            >
                              <Trash2 size={11} />
                              删除
                            </button>
                            {confirmTruncateMsgId === msg.id ? (
                              <button
                                type="button"
                                className="is-danger"
                                disabled={isBusy}
                                onClick={() => {
                                  setConfirmTruncateMsgId(null);
                                  void tableVM.deleteMessage(msg.id, 'truncate');
                                }}
                                title="再次点击确认从此条截断并删除后续本频道消息"
                              >
                                <Scissors size={11} />
                                确认截断?
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="is-danger"
                                disabled={isBusy}
                                onClick={() => setConfirmTruncateMsgId(msg.id)}
                                title="从此条起截断并删除本频道后续消息（需二次点击确认）"
                              >
                                <Scissors size={11} />
                                从此截断
                              </button>
                            )}
                          </span>
                        )}
                        {campaign.widgets.length > 0 && userRole !== 'spectator' && (
                          <button
                            type="button"
                            className="btn-text msg-retry-mini"
                            onClick={() =>
                              void canvasVM.dispatchToWidget({
                                targetWidgetId: campaign.activeWidgetId || '*',
                                eventType: 'table_message_push',
                                sourcePane: 'table',
                                sourceLabel: msg.authorName,
                                payload: {
                                  messageId: msg.id,
                                  channel: msg.channel,
                                  authorName: msg.authorName,
                                  authorKind: msg.authorKind,
                                  body: msg.body,
                                  ...(msg.roll ? { roll: msg.roll } : {}),
                                },
                              })
                            }
                            title="将本条聊天消息作为结构化事件推往当前自定义画布"
                          >
                            <LayoutGrid size={12} />
                            推往画布
                          </button>
                        )}
                        {Boolean(msg.retryContext) && !msg.failed && (
                          <button
                            type="button"
                            className="btn-text msg-retry-mini"
                            onClick={() => void tableVM.retryMessage(msg.id)}
                            disabled={isBusy}
                            title="重新生成这条回复"
                          >
                            <RotateCcw size={12} />
                            重跑
                          </button>
                        )}
                        <span className="ooc-time tabular">{msg.timestamp}</span>
                      </div>
                    </div>

                    {msg.toolTrace && msg.toolTrace.length > 0 && (
                      <div className="tool-trace">
                        <button
                          type="button"
                          className="tool-trace-toggle"
                          onClick={() => toggleTrace(msg.id)}
                          aria-expanded={traceOpen}
                        >
                          {traceOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          <span>Pi 实例记录了 {msg.toolTrace.length} 项调用</span>
                        </button>
                        {traceOpen && (
                          <ul className="tool-trace-list">
                            {msg.toolTrace.map((step, idx) => (
                              <li key={idx} className="tool-trace-item">
                                <strong>{step.tool}</strong>：{step.summary}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {editingMsgId === msg.id ? (
                      <div className="lg-inline-editor">
                        <textarea
                          value={editMsgDraft}
                          onChange={(e) => setEditMsgDraft(e.target.value)}
                          rows={3}
                          aria-label="编辑桌边消息内容"
                          autoFocus
                        />
                        <div className="lg-inline-editor-actions">
                          <button
                            type="button"
                            className="btn-quiet"
                            disabled={savingMsgEdit}
                            onClick={() => {
                              setEditingMsgId(null);
                              setEditMsgDraft('');
                            }}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={savingMsgEdit || !editMsgDraft.trim()}
                            onClick={() => void handleSaveMessageEdit(msg.id)}
                          >
                            <Check size={13} />
                            {savingMsgEdit ? '保存中...' : '保存修改'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      msg.body && (
                        <RichMarkdown
                          content={msg.body}
                          variant="table"
                          stripLegacyProtocolTags
                          assets={campaign.assets}
                          className={`ooc-body ${
                            msg.failed || msg.body.startsWith('【真实模型调用失败')
                              ? 'is-failed-body'
                              : ''
                          }`}
                        />
                      )
                    )}

                    {(msg.failed || msg.body.startsWith('【真实模型调用失败')) &&
                      (msg.authorKind === 'kp' || msg.authorKind === 'ai_pl') && (
                        <div className="retry-action-bar">
                          <span className="retry-action-hint">
                            <AlertCircle size={14} />
                            已自动重试仍失败，可原地重新请求
                          </span>
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={() => void tableVM.retryMessage(msg.id)}
                            disabled={isBusy}
                          >
                            <RotateCcw size={14} />
                            {isBusy ? '重试中' : '手动重试'}
                          </button>
                        </div>
                      )}

                    {msg.sticker && (
                      <img
                        className="ooc-sticker-img"
                        src={msg.sticker.url}
                        alt={msg.sticker.name}
                        title={`表情包：${msg.sticker.name}`}
                      />
                    )}

                    {msg.images && msg.images.length > 0 && (
                      <div
                        className={`ooc-images-grid ${msg.images.length === 1 ? 'is-single' : ''}`}
                      >
                        {msg.images.map((img, idx) => (
                          <button
                            key={`${msg.id}-img-${idx}`}
                            type="button"
                            className="ooc-image-thumb-btn"
                            onClick={() => setLightboxImage(img)}
                            title={`点击查看大图：${img.name}`}
                          >
                            <img
                              className="ooc-image-thumb"
                              src={img.url}
                              alt={img.name}
                              loading="lazy"
                            />
                          </button>
                        ))}
                      </div>
                    )}

                    {msg.roll && (() => {
                      const r = msg.roll;
                      const isSecretRedacted = Boolean(r.secret && !r.pending);
                      const isPass =
                        r.passed === true ||
                        r.outcome === 'critical' ||
                        r.outcome === 'extreme' ||
                        r.outcome === 'hard' ||
                        r.outcome === 'success';
                      const isPartialFail = r.outcome === 'partial_fail';
                      const isSevereFail = r.outcome === 'severe_fail';
                      const isFumble = r.outcome === 'fumble';
                      const isFail =
                        !isPass &&
                        (r.passed === false ||
                          isPartialFail ||
                          r.outcome === 'fail' ||
                          isSevereFail ||
                          isFumble);
                      const isRaw = r.outcome === 'raw' || r.ruleDirection === 'raw';
                      const isCritOrExtreme =
                        r.outcome === 'critical' || r.outcome === 'extreme';
                      const displayTarget = r.effectiveTarget ?? r.target;
                      const pendingOp =
                        r.ruleDirection === 'raw'
                          ? ''
                          : r.ruleDirection === 'gte'
                            ? ` ≥ ${displayTarget}`
                            : ` ≤ ${displayTarget}`;
                      const label = rollOutcomeLabel(r.outcome);
                      const difficultyBadge =
                        r.difficulty === 'extreme'
                          ? '极限难度'
                          : r.difficulty === 'hard'
                            ? '困难难度'
                            : '';

                      const blockOutcomeClass = isSecretRedacted
                        ? 'outcome-secret'
                        : isPass
                          ? `outcome-success${isCritOrExtreme ? ' is-critical' : ''}`
                          : isPartialFail
                            ? 'outcome-partial-fail'
                            : isFumble
                              ? 'outcome-fumble'
                              : isSevereFail
                                ? 'outcome-severe-fail'
                                : isFail
                                  ? 'outcome-fail'
                                  : isRaw
                                    ? 'outcome-raw'
                                    : '';

                      const pillOutcomeClass = isPass
                        ? 'is-pass'
                        : isPartialFail
                          ? 'is-partial-fail'
                          : isFumble || isSevereFail
                            ? 'is-fumble'
                            : isFail
                              ? 'is-fail'
                              : '';

                      const verdictIcon = isPass
                        ? isCritOrExtreme
                          ? '✨ '
                          : '✅ '
                        : isPartialFail
                          ? '⚠️ '
                          : isFumble
                            ? '💥 '
                            : isFail
                              ? '❌ '
                              : '';

                      const isThisRolling = Boolean(rollingIds[msg.id]) || batchRolling;

                      return (
                        <div className={`roll-block ${blockOutcomeClass}`}>
                          <div className="roll-head">
                            <span className="roll-title">
                              {r.adjudicatedBy === 'dice_maiden' && (
                                <span className="roll-maiden-tag">
                                  {r.pending ? '待权威判定' : '骰娘权威'}
                                </span>
                              )}
                              {difficultyBadge && (
                                <span className="roll-maiden-tag">{difficultyBadge}</span>
                              )}
                              {r.actorName} · {r.skill}
                            </span>
                            <span className="roll-value tabular">
                              {r.pending ? (
                                `${r.expression}${pendingOp}${r.secret ? ' · 暗骰' : ''}`
                              ) : isSecretRedacted ? (
                                <span className="roll-verdict-pill is-secret">🔒 暗骰密送 KP</span>
                              ) : isRaw ? (
                                <span className="roll-verdict-pill is-raw">
                                  🎲 {r.rolled}（{r.expression}）
                                </span>
                              ) : (
                                <span className={`roll-verdict-pill ${pillOutcomeClass}`}>
                                  {verdictIcon}
                                  {r.rolled} / {displayTarget} · {label}
                                </span>
                              )}
                            </span>
                          </div>

                          {r.modifierBreakdown && (!isSecretRedacted || userRole === 'human_kp') && (
                            <div className="roll-modifier-line tabular">
                              修正：{r.modifierBreakdown}
                            </div>
                          )}

                          {!r.pending && r.comparisonText && (
                            <div className="roll-comparison tabular">
                              {r.comparisonText}
                            </div>
                          )}

                          {!r.pending &&
                            r.thresholdScaleText &&
                            (!isSecretRedacted || userRole === 'human_kp') && (
                              <div className="roll-scale-line tabular">
                                档位：{r.thresholdScaleText}
                              </div>
                            )}

                          {isSecretRedacted && userRole === 'human_kp' && r.kpOnlyVerdict && (
                            <div className="roll-kp-secret-reveal tabular">
                              🔒 KP 暗骰密报：{r.kpOnlyVerdict}
                            </div>
                          )}

                          <div className="roll-detail">
                            {r.requestedBy ? `发起：${r.requestedBy} · ` : ''}
                            {r.reason}
                          </div>

                          {r.pending && userRole !== 'spectator' && (
                            <div>
                              <button
                                type="button"
                                className="btn-primary"
                                onClick={() => void handleSinglePendingRoll(msg.id)}
                                disabled={isThisRolling}
                              >
                                <Dices size={14} />
                                {isThisRolling
                                  ? '掷骰中...'
                                  : `执行权威掷骰 (${r.expression})`}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {msg.stageJumpId && (
                      <div className="bridge-sync-block">
                        <span className="bridge-sync-text">已通过 KP 桥接同步至人偶舞台区</span>
                        <button
                          type="button"
                          className="btn-text bridge-link"
                          onClick={() => workspaceVM.jumpToStage(msg.stageJumpId!)}
                        >
                          定位演出
                          <ArrowUpRight size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}

          {activeChannelStreams.map((stream) => {
            const ag = campaign.agents.find((a) => a.id === stream.speakerId);
            const avatarUrl = stream.speakerAvatarUrl || ag?.avatarUrl;
            return (
              <article
                key={`table-stream-${stream.streamId}`}
                className="ooc-msg is-streaming-entry"
                aria-live="polite"
              >
                <div className="stage-entry-row">
                  {avatarUrl && (
                    <img
                      className="avatar-img avatar-sm avatar-working-ring"
                      src={avatarUrl}
                      alt={stream.speakerName}
                    />
                  )}
                  <div className="stage-entry-main">
                    <div className="ooc-msg-head">
                      <div className="ooc-author-wrap">
                        <span
                          className={`ooc-author ${stream.speakerKind === 'kp' ? 'is-kp' : ''}`}
                        >
                          {stream.speakerName}
                        </span>
                        <span className="lg-stream-badge">实时生成中</span>
                      </div>
                      <span className="ooc-time tabular">{stream.timestamp}</span>
                    </div>
                    <div className="ooc-body-streaming">
                      {stream.fullText ? (
                        <RichMarkdown
                          content={stream.fullText}
                          variant="table"
                          stripLegacyProtocolTags
                          assets={campaign.assets}
                          className="ooc-body"
                        />
                      ) : (
                        <span className="stage-speaker-meta">正在组织发言…</span>
                      )}
                      <span className="lg-stream-caret" aria-hidden="true" />
                    </div>
                  </div>
                </div>
              </article>
            );
          })}

          {activeWorkingAgents.map((ag) => {
            const elapsedSec = ag.activityStartedAt
              ? Math.max(0.1, (Date.now() - ag.activityStartedAt) / 1000)
              : 0.1;
            void elapsedTick;
            return (
              <div key={`live-${ag.id}`} className="live-activity-card" role="status">
                <div className="live-activity-head">
                  <div className="live-activity-actor">
                    <img
                      className="avatar-img avatar-xs avatar-working-ring"
                      src={ag.avatarUrl}
                      alt={ag.name}
                    />
                    <Loader2 size={14} className="spin-icon" color="var(--accent)" />
                    <span>
                      {ag.name} · {ag.status}
                    </span>
                  </div>
                  <span className="live-activity-timer tabular">{elapsedSec.toFixed(1)}s</span>
                </div>
                {ag.activitySteps && ag.activitySteps.length > 0 && (
                  <ul className="live-activity-steps">
                    {ag.activitySteps.map((st, idx) => (
                      <li
                        key={idx}
                        className={`live-activity-step ${st.done ? 'is-done' : 'is-current'}`}
                      >
                        {st.done ? (
                          <Check size={13} />
                        ) : (
                          <Loader2 size={13} className="spin-icon" />
                        )}
                        <span>{st.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
          <div ref={listEndRef} />
        </div>
      </div>

      <div
        className={`composer composer-relative ${isDragOverComposer ? 'is-drag-over' : ''}`}
        onDragOver={handleComposerDragOver}
        onDragLeave={handleComposerDragLeave}
        onDrop={handleComposerDrop}
      >
        {isDragOverComposer && (
          <div className="composer-drop-hint" aria-live="polite">
            <ImagePlus size={16} />
            <span>松开鼠标即可附带图片发送（AI 队友可直接识图）</span>
          </div>
        )}
        {/* @Mention & @all![exclude] Autocomplete Popover */}
        {mentionPopover.isOpen && (
          <div
            className="mention-popover"
            role="listbox"
            aria-label={mentionPopover.isExcludeMode ? '选择要排除的成员' : '选择要艾特的成员'}
          >
            {mentionPopover.isExcludeMode && (
              <div
                style={{
                  padding: '5px 10px',
                  fontSize: 11.5,
                  color: 'var(--accent)',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                选择要排除在外的成员（可用逗号分隔多个，如 @all![KP,队友名]）
              </div>
            )}
            {mentionPopover.suggestions.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === mentionIdx}
                className={`mention-item ${idx === mentionIdx ? 'is-selected' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applySuggestion(item);
                }}
              >
                {item.kind === 'broadcast_all' || item.kind === 'broadcast_filter' ? (
                  <>
                    <span className="mention-item-left">
                      <span
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: 'rgba(223, 161, 43, 0.16)',
                          color: 'var(--accent)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Users size={12} />
                      </span>
                      <strong>{item.label}</strong>
                      <span className="mention-item-meta">{item.meta}</span>
                    </span>
                    <span className="mention-item-meta">{item.rightMeta}</span>
                  </>
                ) : (
                  <>
                    <span className="mention-item-left">
                      <img
                        className="avatar-img avatar-xs"
                        src={item.agent.avatarUrl}
                        alt={item.agent.name}
                      />
                      <strong>
                        {item.kind === 'exclude_agent'
                          ? `排除 ${item.agent.name}`
                          : `@${item.agent.name}`}
                      </strong>
                      <span className="mention-item-meta">{item.agent.titleBadge}</span>
                    </span>
                    <span className="mention-item-meta">
                      {item.agent.kind === 'kp'
                        ? '主持人'
                        : `控 ${item.agent.boundPuppetName}`}
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        )}

        {/* Local Sticker Gallery Popover */}
        {stickerOpen && (
          <div className="sticker-popover" role="dialog" aria-label="本地表情包图库">
            <div className="sticker-popover-head">
              <span className="pc-stat-name">本地表情包图库</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <label className="btn-quiet" style={{ cursor: 'pointer' }}>
                  <Upload size={13} />
                  {uploadingSticker ? '导入中' : '导入本地图片'}
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={handleUploadStickers}
                  />
                </label>
                <button
                  type="button"
                  className="btn-text"
                  onClick={() => setStickerOpen(false)}
                  aria-label="关闭表情包面板"
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="sticker-grid">
              {stickers.map((stk) => (
                <button
                  key={stk.id}
                  type="button"
                  className="sticker-btn"
                  onClick={() => handleSendSticker(stk)}
                  title={`发送表情包：${stk.name}`}
                >
                  <img className="sticker-thumb" src={stk.url} alt={stk.name} />
                  <span className="sticker-label">{stk.name}</span>
                </button>
              ))}
            </div>
            {stickersDir && (
              <div className="stage-speaker-meta" style={{ wordBreak: 'break-all' }}>
                图库目录：{stickersDir}（直接往里拖图即刻可用）
              </div>
            )}
          </div>
        )}

        {/* Pending Parallel Check Batch / Manual KP Adjudication Banner */}
        {currentChannel && userRole !== 'spectator' && pendingCheckMessages.length > 0 && (
          <div className="pending-batch-bar" role="status">
            <span style={{ color: 'var(--text-primary)' }}>
              <strong>待检定队列 ({pendingCheckMessages.length} 张)</strong>：
              {pendingCheckMessages
                .map((m) => `${m.roll?.actorName ?? ''}·${m.roll?.skill ?? ''}`)
                .join('、')}
            </span>
            <button
              type="button"
              className="btn-primary"
              disabled={batchRolling}
              onClick={() => void handleBatchPendingRoll()}
            >
              <Dices size={14} />
              {batchRolling
                ? '并行掷骰中...'
                : `一键并行全骰 (${pendingCheckMessages.length})`}
            </button>
          </div>
        )}

        {currentChannel &&
          userRole === 'human_pl' &&
          pendingCheckMessages.length === 0 &&
          unadjudicatedSettledBatch && (
            <div className="pending-batch-bar is-ready" role="status">
              <span style={{ color: 'var(--text-primary)' }}>
                本批 <strong>{unadjudicatedSettledBatch.count}</strong> 项检定已出点（停留在桌边，未抢跑剧场）
              </span>
              <button
                type="button"
                className="btn-primary"
                disabled={isBusy}
                onClick={() =>
                  void tableVM.adjudicateRolls(
                    currentChannel.id,
                    unadjudicatedSettledBatch.messageIds,
                    unadjudicatedSettledBatch.batchId
                  )
                }
              >
                <Dices size={14} />
                {isBusy
                  ? 'KP 裁决中...'
                  : `请 KP 汇总本批裁决 (${unadjudicatedSettledBatch.count})`}
              </button>
            </div>
          )}

        {diceBarOpen && currentChannel && (
          <div className="dice-bar">
            {userRole === 'human_kp' && (
              <div className="dice-bar-row">
                <div className="segmented" role="group" aria-label="KP 骰娘动作模式">
                  <button
                    type="button"
                    aria-pressed={diceActionMode === 'request'}
                    onClick={() => setDiceActionMode('request')}
                  >
                    发起待检定卡（并行）
                  </button>
                  <button
                    type="button"
                    aria-pressed={diceActionMode === 'roll'}
                    onClick={() => setDiceActionMode('roll')}
                  >
                    立即骰娘出点
                  </button>
                </div>
                <span className="stage-speaker-meta">
                  目标角色（可多选并行）：
                </span>
                {campaign.puppets.map((p) => {
                  const selected = diceSelectedActors.includes(p.name);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`dice-actor-chip ${selected ? 'is-selected' : ''}`}
                      onClick={() => toggleDiceActor(p.name)}
                      title={
                        lookupPuppetTarget(p.name, diceSkill) !== null
                          ? `${p.name} 的「${diceSkill}」=${lookupPuppetTarget(p.name, diceSkill)}`
                          : `选择 ${p.name}`
                      }
                    >
                      {p.name}
                    </button>
                  );
                })}
              </div>
            )}

            {diceSkillEntries.length > 0 && (
              <div className="dice-bar-row">
                <span className="stage-speaker-meta">
                  「{diceSkillPuppet?.name}」卡面技能（一键填表）：
                </span>
                <div className="lg-skill-chips" role="group" aria-label="角色卡技能快选">
                  {diceSkillEntries.map(([skillName, skillVal]) => (
                    <button
                      key={skillName}
                      type="button"
                      className={`lg-skill-chip ${diceSkill === skillName ? 'is-active' : ''}`}
                      onClick={() => {
                        setDiceSkill(skillName);
                        setDiceTarget(skillVal);
                      }}
                      title={`一键填入技能「${skillName}」目标值 ${skillVal}`}
                    >
                      <span>{skillName}</span>
                      <span className="tabular">{skillVal}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="dice-bar-row">
              <input
                className="composer-textarea dice-bar-input"
                style={{ width: 92 }}
                value={diceExpr}
                onChange={(e) => setDiceExpr(e.target.value)}
                placeholder="1d100"
                aria-label="骰子表达式"
                title="支持 1d100 / 1d100b1 / 1d100p1 / 1d20 / 2d20kh1 等"
              />
              <input
                className="composer-textarea dice-bar-input"
                style={{ width: 92 }}
                value={diceSkill}
                onChange={(e) => {
                  const nextSkill = e.target.value;
                  setDiceSkill(nextSkill);
                  if (diceSelectedActors.length === 1) {
                    const autoTarget = lookupPuppetTarget(diceSelectedActors[0], nextSkill);
                    if (autoTarget !== null) setDiceTarget(autoTarget);
                  }
                }}
                placeholder="技能名"
                aria-label="技能名称"
              />
              <select
                className="composer-textarea dice-bar-select"
                style={{ width: 102 }}
                value={diceDirection}
                onChange={(e) =>
                  setDiceDirection(e.target.value as 'auto' | 'lte' | 'gte' | 'raw')
                }
                aria-label="判定规则方向"
                title="auto：d100 默认低出成功（≤），d20 等默认高出成功（≥）"
              >
                <option value="auto">自动判定</option>
                <option value="lte">低出 ≤</option>
                <option value="gte">高出 ≥</option>
                <option value="raw">纯点数</option>
              </select>
              {diceDirection !== 'raw' && (
                <>
                  <input
                    className="composer-textarea dice-bar-input"
                    style={{ width: 68 }}
                    type="number"
                    value={diceTarget}
                    onChange={(e) => setDiceTarget(Number(e.target.value))}
                    aria-label="检定目标值"
                    title="检定阈值 / DC（设为 0 则为纯点数；多选角色时若卡面已有该技能则优先自动读取）"
                  />
                  <select
                    className="composer-textarea dice-bar-select"
                    style={{ width: 102 }}
                    value={diceDifficulty}
                    onChange={(e) => setDiceDifficulty(e.target.value as DiceDifficulty)}
                    aria-label="检定难度要求"
                    title="常规要求普通成功；困难要求 ≤1/2；极限要求 ≤1/5"
                  >
                    <option value="regular">普通难度</option>
                    <option value="hard">困难难度</option>
                    <option value="extreme">极限难度</option>
                  </select>
                </>
              )}
              <input
                className="composer-textarea dice-bar-input"
                style={{ width: 68 }}
                type="number"
                value={diceModVal}
                onChange={(e) => setDiceModVal(Number(e.target.value))}
                placeholder="±修正"
                aria-label="临场数值修正"
                title="临场加减值（d100 修正成功率，d20 修正掷骰点数；角色卡已有特质修正会自动叠加）"
              />
              {diceModVal !== 0 && (
                <input
                  className="composer-textarea dice-bar-input"
                  style={{ width: 92 }}
                  value={diceModLabel}
                  onChange={(e) => setDiceModLabel(e.target.value)}
                  placeholder="修正来源"
                  aria-label="修正来源说明"
                />
              )}
              <input
                className="composer-textarea dice-bar-reason"
                value={diceReason}
                onChange={(e) => setDiceReason(e.target.value)}
                placeholder="检定事由（选填）"
                aria-label="检定事由"
              />
              <label className="dice-bar-secret">
                <input
                  type="checkbox"
                  checked={diceSecret}
                  onChange={(e) => setDiceSecret(e.target.checked)}
                />
                暗骰
              </label>
              <button
                type="button"
                className="btn-primary"
                disabled={diceSubmitting}
                aria-busy={diceSubmitting}
                onClick={async () => {
                  if (diceSubmitting) return;
                  setDiceSubmitting(true);
                  try {
                    const quickModifiers = buildQuickModifiers();
                    if (userRole === 'human_kp' && diceActionMode === 'request') {
                      const actors =
                        diceSelectedActors.length > 0
                          ? diceSelectedActors
                          : [campaign.puppets[0]?.name || '全体调查员'];
                      await tableVM.requestChecks({
                        channel: currentChannel.id,
                        checks: actors.map((actorName) => {
                          const sheetTarget =
                            diceDirection === 'raw'
                              ? null
                              : diceSelectedActors.length > 1
                                ? (lookupPuppetTarget(actorName, diceSkill) ?? diceTarget)
                                : diceTarget;
                          return {
                            actorName,
                            skill: diceSkill.trim() || '检定',
                            expression: diceExpr.trim() || '1d100',
                            target: sheetTarget,
                            ruleDirection: diceDirection,
                            difficulty: diceDifficulty,
                            secret: diceSecret,
                            reason: diceReason.trim() || undefined,
                            modifiers: quickModifiers,
                          };
                        }),
                      });
                    } else {
                      const chosenActor =
                        userRole === 'human_kp' && diceSelectedActors.length === 1
                          ? diceSelectedActors[0]
                          : undefined;
                      await tableVM.customRoll({
                        channel: currentChannel.id,
                        expression: diceExpr,
                        skill: diceSkill,
                        target: diceDirection === 'raw' ? null : diceTarget,
                        ruleDirection: diceDirection,
                        difficulty: diceDifficulty,
                        modifiers: quickModifiers,
                        actorName: chosenActor,
                        reason: diceReason.trim() || undefined,
                        secret: diceSecret,
                      });
                    }
                    setDiceReason('');
                    setDiceModVal(0);
                    setDiceModLabel('');
                    setDiceBarOpen(false);
                  } catch {
                    // 失败提示由通知中心统一展示；面板保持打开，参数不丢。
                  } finally {
                    setDiceSubmitting(false);
                  }
                }}
              >
                {diceSubmitting
                  ? '骰娘掷骰中…'
                  : userRole === 'human_kp' && diceActionMode === 'request'
                    ? diceSelectedActors.length > 1
                      ? `并行发起 ${diceSelectedActors.length} 张检定卡`
                      : '发起待检定卡'
                    : '召唤骰娘掷骰'}
              </button>
            </div>
          </div>
        )}

        <div className="composer-row">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-text"
              onClick={() => {
                setStickerOpen((v) => !v);
                setDiceBarOpen(false);
              }}
            >
              <Smile size={14} />
              表情包
            </button>
            {userRole !== 'spectator' && (
              <>
                <button
                  type="button"
                  className="btn-text"
                  onClick={() => chatImageInputRef.current?.click()}
                  disabled={uploadingImages || pendingImages.length >= 6}
                  title="选择本地图片发送（也可直接在输入框按 Cmd/Ctrl+V 粘贴截图，或拖图到此区域）"
                >
                  {uploadingImages ? (
                    <Loader2 size={14} className="spin-icon" />
                  ) : (
                    <ImagePlus size={14} />
                  )}
                  {uploadingImages
                    ? '传图中...'
                    : pendingImages.length > 0
                      ? `图片 (${pendingImages.length}/6)`
                      : '图片'}
                </button>
                <input
                  ref={chatImageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  hidden
                  onChange={handleChatImageInputChange}
                />
              </>
            )}
            <button
              type="button"
              className="btn-text"
              onClick={() => {
                setDiceBarOpen((v) => !v);
                setStickerOpen(false);
              }}
            >
              <Dices size={14} />
              {userRole === 'human_kp' ? '检定 / 掷骰' : '掷骰'}
            </button>
            <button type="button" className="btn-text" onClick={tableVM.toggleAiPaused}>
              {aiPaused ? '恢复AI响应' : '暂停AI响应'}
            </button>
          </div>
          {freeChatRunning ? (
            <button
              type="button"
              className="btn-quiet free-chat-btn is-running"
              onClick={() => void tableVM.stopFreeChat(currentChannel?.id || 'main')}
            >
              <Square size={12} />
              停止开麦
            </button>
          ) : (
            <button
              type="button"
              className="btn-quiet free-chat-btn"
              disabled={isBusy}
              onClick={() => void tableVM.startFreeChat(currentChannel?.id || 'main')}
              title={`让当前频道 AI 自由互动最多 ${maxAutonomousTurns} 轮（可在「项目设置」修改轮数上限）`}
            >
              <Radio size={13} />
              自由开麦 ({maxAutonomousTurns}轮)
            </button>
          )}
        </div>

        {userRole !== 'spectator' && (pendingImages.length > 0 || uploadError) && (
          <div className="composer-image-strip">
            {pendingImages.length > 0 && (
              <div className="composer-image-list">
                {pendingImages.map((img, idx) => (
                  <div key={`${img.url}-${idx}`} className="composer-image-chip">
                    <button
                      type="button"
                      className="composer-image-preview-btn"
                      onClick={() => setLightboxImage(img)}
                      title={`预览：${img.name}`}
                    >
                      <img src={img.url} alt={img.name} />
                    </button>
                    <button
                      type="button"
                      className="composer-image-remove"
                      onClick={() => handleRemovePendingImage(idx)}
                      aria-label={`移除图片 ${img.name}`}
                      title="移除"
                    >
                      <X size={11} />
                    </button>
                    <span className="composer-image-name" title={img.name}>
                      {img.name}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {uploadError ? (
              <div className="composer-image-error">{uploadError}</div>
            ) : (
              <div className="composer-image-tip">
                已附带 {pendingImages.length} 张图 · 支持多图、Cmd/Ctrl+V 粘贴截图与拖拽 · AI 可直接识图
              </div>
            )}
          </div>
        )}

        {userRole !== 'spectator' && (
          <div className="composer-input-wrap">
            <textarea
              ref={textareaRef}
              className="composer-textarea"
              rows={2}
              value={draft}
              onChange={(e) => {
                const nextVal = e.target.value;
                setDraft(nextVal);
                setCursorPos(e.target.selectionStart ?? nextVal.length);
                maybePreemptOnTyping(nextVal);
              }}
              onPaste={handleComposerPaste}
              onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? draft.length)}
              onSelect={(e) => setCursorPos(e.currentTarget.selectionStart ?? draft.length)}
              onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? draft.length)}
              onKeyDown={handleKeyDown}
              placeholder={adaptCopyForLayout(composerPlaceholder, layoutMode)}
              aria-label="玩家聊天室输入框"
            />
            <button
              type="button"
              className="btn-primary"
              onClick={handleSend}
              disabled={(!draft.trim() && pendingImages.length === 0) || isBusy || uploadingImages}
            >
              <Send size={14} />
              {isBusy ? '思考中' : '发送'}
            </button>
          </div>
        )}
      </div>

      {channelModalOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setChannelModalOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="modal-sheet"
            style={{ maxWidth: 520 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 className="modal-title">拉一对一私聊 / 创建分队群聊</h3>
              <button
                type="button"
                className="btn-text"
                onClick={() => setChannelModalOpen(false)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="inspector-section">
                <h4 className="inspector-label">一键拉一对一私聊（频道外不可见）</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {otherAgents.map((ag) => (
                    <div
                      key={ag.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '8px 10px',
                        backgroundColor: 'var(--bg-surface)',
                        borderRadius: 4,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <img className="avatar-img avatar-sm" src={ag.avatarUrl} alt={ag.name} />
                        <div>
                          <div className="pc-stat-name">{ag.name}</div>
                          <div className="stage-speaker-meta">
                            {ag.titleBadge} · 控 {ag.boundPuppetName}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-quiet"
                        onClick={async () => {
                          await tableVM.createChannel({
                            kind: 'dm',
                            memberIds: [mySelfId, ag.id],
                          });
                          setChannelModalOpen(false);
                        }}
                      >
                        拉私聊
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="inspector-section">
                <h4 className="inspector-label">自定义拉群聊（避开 KP 密谋或分头行动）</h4>
                <div className="field-group">
                  <label className="field-label" htmlFor="new-group-name">
                    群聊名称
                  </label>
                  <input
                    id="new-group-name"
                    className="composer-textarea"
                    style={{ minHeight: 36 }}
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="例如：避开 KP 战术小群 / 东翼侦查队"
                  />
                </div>

                <div className="field-group" style={{ marginTop: 6 }}>
                  <span className="field-label">选择成员（自动包含你自己）</span>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                    {otherAgents.map((ag) => (
                      <label
                        key={ag.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          fontSize: 'var(--text-body)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selectedMembers.includes(ag.id)}
                          onChange={() => toggleMember(ag.id)}
                        />
                        <img className="avatar-img avatar-xs" src={ag.avatarUrl} alt={ag.name} />
                        <span>
                          {ag.name}（{ag.titleBadge}）
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={selectedMembers.length === 0}
                    onClick={async () => {
                      await tableVM.createChannel({
                        kind: 'group',
                        name: groupName.trim() || undefined,
                        memberIds: [mySelfId, ...selectedMembers],
                      });
                      setGroupName('');
                      setChannelModalOpen(false);
                    }}
                  >
                    创建群聊并进入
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {lightboxImage && (
        <div
          className="ooc-lightbox-backdrop"
          onClick={() => setLightboxImage(null)}
          role="dialog"
          aria-modal="true"
          aria-label={`图片预览：${lightboxImage.name}`}
        >
          <div className="ooc-lightbox-panel" onClick={(e) => e.stopPropagation()}>
            <div className="ooc-lightbox-head">
              <span className="ooc-lightbox-title" title={lightboxImage.name}>
                {lightboxImage.name}
              </span>
              <div className="ooc-lightbox-actions">
                {userRole !== 'spectator' && (
                  <button
                    type="button"
                    className="btn-quiet"
                    disabled={settingMapBg}
                    onClick={async () => {
                      setSettingMapBg(true);
                      try {
                        await canvasVM.updateMapBoard({ backgroundUrl: lightboxImage.url });
                        await canvasVM.installWidgetTemplate('exploration-map');
                        setLightboxImage(null);
                      } finally {
                        setSettingMapBg(false);
                      }
                    }}
                    title="将此图片设为地图底图，并自动挂载/切换到画布「探索地图」标签页"
                  >
                    <MapIcon size={13} />
                    {settingMapBg ? '挂载中...' : '设为地图底图'}
                  </button>
                )}
                <a
                  className="btn-text"
                  href={lightboxImage.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={13} />
                  原图
                </a>
                <button
                  type="button"
                  className="btn-text"
                  onClick={() => setLightboxImage(null)}
                  aria-label="关闭预览"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="ooc-lightbox-body">
              <img src={lightboxImage.url} alt={lightboxImage.name} />
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
