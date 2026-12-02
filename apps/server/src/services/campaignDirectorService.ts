import type { ProjectManager } from '../db/projectManager';
import {
  type Director,
  type DirectorDecision,
  DirectorStack,
  makeDirectorId,
} from '../engine/directorStack';
import type { CampaignSnapshot, DirectorFrameSnapshot } from '../types';
import type { RealtimeHub } from './realtimeHub';

export type CampaignDirectorKind =
  | 'table_cascade'
  | 'free_chat'
  | 'pending_check'
  | 'stage_beat'
  | string;

export interface CampaignYieldTurn {
  frameId: string;
  step: number;
  maxSteps?: number;
  yieldToHuman?: boolean;
  silent?: boolean;
  endSceneBeat?: boolean;
  failed?: boolean;
}

export interface CampaignDirectorContext {
  projectId: string;
}

export interface CampaignDirectorDeps {
  projects: ProjectManager;
  realtime: Pick<RealtimeHub, 'broadcastCampaign'>;
  onAbortChannel?: (projectId: string, channelId: string) => Promise<void> | void;
}

interface MutableCampaignFrame {
  director: Director<CampaignDirectorContext, CampaignYieldTurn>;
  state: DirectorFrameSnapshot;
  blocking: boolean;
}

const TRANSIENT_KINDS = new Set<string>(['table_cascade', 'free_chat', 'stage_beat']);

/**
 * Campaign-Level Composable Director Stack Service (Playbook Ch. 5 Macro-Loop):
 *
 * Unifies Table Cascade, Free Chat, Pending Check floor-pausing, and Sequential Stage Beats
 * into one inspectable, checkpoint-persisted Director stack per project.
 *
 * - Pushing a `pending_check` Director on top of `free_chat` or `table_cascade` automatically
 *   pauses/yields the outer loop so AI teammates never talk over an unresolved dice check.
 * - Unwinding any frame via `popFrame` / `popTop` / `popByKind` cleanly signals cancellation
 *   without scattered boolean flags or `Set<string>` stop maps.
 * - Persisted inside `CampaignSnapshot.directorStack` -> `runtime.sqlite#director_frames`,
 *   so `kp_checkpoint` snapshots & rewinds restore durable Director state automatically.
 */
export class CampaignDirectorService {
  private readonly projects: ProjectManager;
  private readonly realtime: Pick<RealtimeHub, 'broadcastCampaign'>;
  private readonly onAbortChannel?: (projectId: string, channelId: string) => Promise<void> | void;

  private readonly stacks = new Map<
    string,
    DirectorStack<CampaignDirectorContext, CampaignYieldTurn>
  >();
  private readonly framesById = new Map<string, MutableCampaignFrame>();
  private readonly abortedIds = new Set<string>();

  constructor(deps: CampaignDirectorDeps) {
    this.projects = deps.projects;
    this.realtime = deps.realtime;
    this.onAbortChannel = deps.onAbortChannel;
  }

  private getOrCreateStack(
    projectId: string
  ): DirectorStack<CampaignDirectorContext, CampaignYieldTurn> {
    let stack = this.stacks.get(projectId);
    if (!stack) {
      stack = new DirectorStack<CampaignDirectorContext, CampaignYieldTurn>();
      this.stacks.set(projectId, stack);
    }
    return stack;
  }

  private persistAndBroadcast(projectId: string, shouldBroadcast = true): DirectorFrameSnapshot[] {
    const snaps = this.getStackSnapshots(projectId);
    try {
      const store = this.projects.getStore(projectId);
      if (store.exists()) {
        const camp = store.load();
        camp.directorStack = snaps;
        store.save(camp);
        if (shouldBroadcast) {
          this.realtime.broadcastCampaign(camp);
        }
      }
    } catch {
      // ignore if project is mid-reset
    }
    return snaps;
  }

  getStackSnapshots(projectId: string): DirectorFrameSnapshot[] {
    const stack = this.stacks.get(projectId);
    return stack ? stack.snapshots() : [];
  }

  /**
   * Rehydrates durable frames (e.g. unresolved `pending_check` or custom persistent Directors)
   * from disk / checkpoint snapshot while clearing stale transient runtime loops.
   */
  rehydrateProject(projectId: string, camp?: CampaignSnapshot): DirectorFrameSnapshot[] {
    const store = this.projects.getStore(projectId);
    const snapshot = camp ?? (store.exists() ? store.load() : null);
    const stack = this.getOrCreateStack(projectId);
    for (const f of stack.list()) {
      this.abortedIds.add(f.id);
      this.framesById.delete(f.id);
    }
    stack.clear('rehydrate');
    if (!snapshot) return [];

    // Reconstruct durable non-transient frames from saved snapshot + reconcile live pending checks
    const saved = snapshot.directorStack || [];
    const seenPendingMsgIds = new Set<string>();

    for (const raw of saved) {
      if (TRANSIENT_KINDS.has(raw.kind)) continue;
      if (raw.kind === 'pending_check') {
        const msgId = typeof raw.meta?.messageId === 'string' ? raw.meta.messageId : '';
        const stillPending = msgId
          ? snapshot.tableMessages.some((m) => m.id === msgId && m.roll?.pending)
          : false;
        if (!stillPending) continue;
        seenPendingMsgIds.add(msgId);
      }
      this.registerFrame(projectId, { ...raw, status: raw.kind === 'pending_check' ? 'paused' : 'active' }, raw.kind === 'pending_check', false);
    }

    // Ensure every unresolved pending check in `tableMessages` has a matching `pending_check` frame
    for (const msg of snapshot.tableMessages) {
      if (!msg.roll?.pending || seenPendingMsgIds.has(msg.id)) continue;
      this.pushPendingCheck(
        projectId,
        {
          messageId: msg.id,
          channelId: msg.channel,
          actorName: msg.roll.actorName,
          skill: msg.roll.skill,
        },
        false
      );
    }

    return this.persistAndBroadcast(projectId, false);
  }

  private registerFrame(
    projectId: string,
    initial: DirectorFrameSnapshot,
    blocking: boolean,
    sync = true
  ): DirectorFrameSnapshot {
    const stack = this.getOrCreateStack(projectId);
    const state: DirectorFrameSnapshot = { ...initial };
    const director: Director<CampaignDirectorContext, CampaignYieldTurn> = {
      id: state.id,
      kind: state.kind,
      label: state.label,
      scope: 'campaign',
      createdAt: state.createdAt,
      onYield: (turn): DirectorDecision<CampaignDirectorContext, CampaignYieldTurn> => {
        if (this.abortedIds.has(state.id)) {
          return { type: 'done', carryYield: false, reason: 'aborted' };
        }
        if (blocking) {
          // Blocking wait frames (like pending_check) ALWAYS yield the floor to the player
          return { type: 'yield', reason: `blocked_by_${state.kind}` };
        }
        if (turn.frameId !== state.id) {
          return { type: 'pass' };
        }
        if (
          turn.failed ||
          turn.silent ||
          turn.yieldToHuman ||
          turn.endSceneBeat ||
          (typeof turn.maxSteps === 'number' && turn.step >= turn.maxSteps)
        ) {
          return { type: 'yield', reason: 'completed_or_yielded' };
        }
        return { type: 'continue' };
      },
      onAbort: () => {
        this.abortedIds.add(state.id);
        this.framesById.delete(state.id);
      },
      snapshot: () => ({ ...state }),
    };

    this.framesById.set(state.id, { director, state, blocking });
    stack.push(director);
    if (sync) this.persistAndBroadcast(projectId, true);
    return { ...state };
  }

  pushTableCascade(
    projectId: string,
    params: { channelId: string; maxSteps: number; detail?: string }
  ): DirectorFrameSnapshot {
    const frame: DirectorFrameSnapshot = {
      id: makeDirectorId('table_cascade'),
      kind: 'table_cascade',
      label: '桌边接力',
      scope: 'campaign',
      status: 'active',
      channelId: params.channelId,
      step: 0,
      maxSteps: params.maxSteps,
      detail: params.detail || 'System One 评估同桌接话',
      createdAt: new Date().toISOString(),
    };
    return this.registerFrame(projectId, frame, false, true);
  }

  pushFreeChat(
    projectId: string,
    params: { channelId: string; maxSteps: number; detail?: string }
  ): DirectorFrameSnapshot {
    const frame: DirectorFrameSnapshot = {
      id: makeDirectorId('free_chat'),
      kind: 'free_chat',
      label: '自由开麦',
      scope: 'campaign',
      status: 'active',
      channelId: params.channelId,
      step: 0,
      maxSteps: params.maxSteps,
      detail: params.detail || `自动讨论（最多 ${params.maxSteps} 轮）`,
      createdAt: new Date().toISOString(),
    };
    return this.registerFrame(projectId, frame, false, true);
  }

  pushPendingCheck(
    projectId: string,
    params: { messageId: string; channelId: string; actorName: string; skill: string },
    sync = true
  ): DirectorFrameSnapshot {
    // Deduplicate by messageId
    const existing = this.getOrCreateStack(projectId)
      .list()
      .find(
        (d) =>
          d.kind === 'pending_check' &&
          d.snapshot().meta?.messageId === params.messageId
      );
    if (existing) return existing.snapshot();

    const frame: DirectorFrameSnapshot = {
      id: makeDirectorId('pending_check'),
      kind: 'pending_check',
      label: `等待检定 · ${params.actorName}·${params.skill}`,
      scope: 'campaign',
      status: 'paused',
      channelId: params.channelId,
      detail: `待检定卡 ${params.messageId}`,
      meta: {
        messageId: params.messageId,
        actorName: params.actorName,
        skill: params.skill,
      },
      createdAt: new Date().toISOString(),
    };
    return this.registerFrame(projectId, frame, true, sync);
  }

  pushStageBeat(
    projectId: string,
    params: { channelId?: string; maxSteps: number; detail?: string }
  ): DirectorFrameSnapshot {
    const frame: DirectorFrameSnapshot = {
      id: makeDirectorId('stage_beat'),
      kind: 'stage_beat',
      label: '舞台顺演',
      scope: 'campaign',
      status: 'active',
      channelId: params.channelId || 'main',
      step: 0,
      maxSteps: params.maxSteps,
      detail: params.detail || 'System One 逐拍调度在场人偶',
      createdAt: new Date().toISOString(),
    };
    return this.registerFrame(projectId, frame, false, true);
  }

  advanceFrame(
    projectId: string,
    frameId: string,
    patch: { step?: number; detail?: string; status?: DirectorFrameSnapshot['status'] }
  ): void {
    const entry = this.framesById.get(frameId);
    if (!entry) return;
    if (typeof patch.step === 'number') entry.state.step = patch.step;
    if (typeof patch.detail === 'string') entry.state.detail = patch.detail;
    if (patch.status) entry.state.status = patch.status;
    this.persistAndBroadcast(projectId, true);
  }

  /**
   * Checks whether the given running Campaign Director frame is allowed to continue:
   * - Returns `true` (yield/stop) if aborted externally OR if a blocking frame (e.g. `pending_check`)
   *   was pushed above it on the stack!
   */
  async shouldYieldFrame(
    projectId: string,
    frameId: string,
    turn: Omit<CampaignYieldTurn, 'frameId'>
  ): Promise<{ shouldYield: boolean; reason?: string }> {
    if (this.abortedIds.has(frameId)) {
      return { shouldYield: true, reason: 'aborted' };
    }
    const stack = this.stacks.get(projectId);
    if (!stack) return { shouldYield: true, reason: 'no_stack' };

    const list = stack.list();
    const myIdx = list.findIndex((f) => f.id === frameId);
    if (myIdx < 0) {
      return { shouldYield: true, reason: 'frame_popped' };
    }

    // Check if any blocking Director frame sits ABOVE us on the stack (e.g., `pending_check` pushed mid-turn!)
    for (let i = list.length - 1; i > myIdx; i--) {
      const aboveEntry = this.framesById.get(list[i].id);
      if (aboveEntry?.blocking) {
        return { shouldYield: true, reason: `blocked_by_${aboveEntry.state.kind}` };
      }
    }

    const res = await stack.resolveYield({ frameId, ...turn }, { projectId });
    if (res.action === 'continue') {
      return { shouldYield: false };
    }
    return { shouldYield: true, reason: res.action === 'yield' ? res.reason : res.error };
  }

  isFrameAborted(frameId: string): boolean {
    return this.abortedIds.has(frameId);
  }

  /**
   * Cleanly removes ONLY this completed frame without disturbing any durable child frames
   * (such as a `pending_check` pushed during the turn that must stay on the stack!).
   */
  finishFrame(projectId: string, frameId: string): DirectorFrameSnapshot[] {
    const stack = this.stacks.get(projectId);
    if (!stack) return [];
    const list = stack.list();
    const idx = list.findIndex((f) => f.id === frameId);
    if (idx < 0) {
      this.abortedIds.delete(frameId);
      this.framesById.delete(frameId);
      return this.getStackSnapshots(projectId);
    }

    // Remove just this single frame while keeping frames above/below intact
    const remaining = list.filter((f) => f.id !== frameId);
    stack.clear();
    for (const f of remaining) stack.push(f);
    this.abortedIds.delete(frameId);
    this.framesById.delete(frameId);
    return this.persistAndBroadcast(projectId, true);
  }

  /**
   * Resolves (Done + pop) a `pending_check` frame when DiceMaidenService settles the roll.
   */
  resolvePendingCheck(projectId: string, pendingMessageId?: string): DirectorFrameSnapshot[] {
    if (!pendingMessageId) return this.getStackSnapshots(projectId);
    const stack = this.stacks.get(projectId);
    if (!stack) return [];
    const target = stack
      .list()
      .find(
        (f) =>
          f.kind === 'pending_check' &&
          f.snapshot().meta?.messageId === pendingMessageId
      );
    if (!target) return this.getStackSnapshots(projectId);
    return this.finishFrame(projectId, target.id);
  }

  /**
   * External unwind (UI "× 弹出" / Stop button): pops the target frame AND anything stacked above it,
   * flagging running loops to stop and optionally aborting active Pi channel runs.
   */
  async popFrame(
    projectId: string,
    frameId?: string,
    reason = 'user_pop'
  ): Promise<{ popped: DirectorFrameSnapshot[]; remaining: DirectorFrameSnapshot[] }> {
    const stack = this.stacks.get(projectId);
    if (!stack || stack.isEmpty()) {
      return { popped: [], remaining: [] };
    }

    const removed = frameId
      ? stack.popById(frameId, reason, { projectId })
      : (() => {
          const top = stack.pop(reason, { projectId });
          return top ? [top] : [];
        })();

    const poppedSnaps = removed.map((r) => r.snapshot());
    const channelsToAbort = new Set<string>();
    for (const snap of poppedSnaps) {
      this.abortedIds.add(snap.id);
      this.framesById.delete(snap.id);
      if (snap.channelId && (snap.kind === 'free_chat' || snap.kind === 'table_cascade')) {
        channelsToAbort.add(snap.channelId);
      }
    }

    for (const chId of channelsToAbort) {
      await this.onAbortChannel?.(projectId, chId);
    }

    const remaining = this.persistAndBroadcast(projectId, true);
    return { popped: poppedSnaps, remaining };
  }

  async popByKind(
    projectId: string,
    kind: CampaignDirectorKind,
    channelId?: string,
    reason = 'stop_requested'
  ): Promise<{ popped: DirectorFrameSnapshot[]; remaining: DirectorFrameSnapshot[] }> {
    const stack = this.stacks.get(projectId);
    if (!stack || stack.isEmpty()) {
      return { popped: [], remaining: [] };
    }
    const match = [...stack.list()]
      .reverse()
      .find(
        (f) =>
          f.kind === kind &&
          (!channelId || f.snapshot().channelId === channelId)
      );
    if (!match) {
      return { popped: [], remaining: this.getStackSnapshots(projectId) };
    }
    return this.popFrame(projectId, match.id, reason);
  }

  async clearProject(projectId: string, reason = 'clear_all'): Promise<DirectorFrameSnapshot[]> {
    const stack = this.stacks.get(projectId);
    if (!stack) return [];
    const allSnaps = stack.snapshots();
    const channels = new Set<string>();
    for (const s of allSnaps) {
      this.abortedIds.add(s.id);
      this.framesById.delete(s.id);
      if (s.channelId) channels.add(s.channelId);
    }
    stack.clear(reason, { projectId });
    for (const chId of channels) {
      await this.onAbortChannel?.(projectId, chId);
    }
    return this.persistAndBroadcast(projectId, true);
  }
}
