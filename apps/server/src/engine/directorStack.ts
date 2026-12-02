import type { DirectorFrameSnapshot } from '../types';

/**
 * Playbook Ch. 5 — Composable Director Stack Kernel.
 *
 * Anything that keeps control across turns or intercepts a candidate yield
 * belongs in one composable Director primitive arranged in a stack:
 *
 *   prepareInference : outside -> inside (bottom -> top)
 *   onYield          : inside  -> outside (top    -> bottom)
 *
 * Each Director handles a candidate yield with one of 6 atomic decisions:
 *   - pass     : offer the same candidate yield to its parent Director
 *   - continue : consume the yield, optionally inject reminder, run another turn
 *   - yield    : consume the yield and return control to caller/user
 *   - push     : place a child Director on top of itself (either inspect immediately or continue)
 *   - done     : pop itself and offer the same candidate yield to its parent (unless carryYield=false)
 *   - fail     : pop itself with an error (optionally propagating yield to parent)
 */

export type DirectorDecision<TContext, TTurn, TInferReq = Record<string, unknown>> =
  | { type: 'pass' }
  | {
      type: 'continue';
      reminder?: string;
      customType?: string;
      details?: Record<string, unknown>;
    }
  | { type: 'yield'; reason?: string }
  | {
      type: 'push';
      child: Director<TContext, TTurn, TInferReq>;
      continueImmediately?: boolean;
      reminder?: string;
      customType?: string;
    }
  | { type: 'done'; carryYield?: boolean; reason?: string }
  | { type: 'fail'; error: string; carryYield?: boolean };

export interface Director<TContext, TTurn, TInferReq = Record<string, unknown>> {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly scope: 'session' | 'campaign';
  readonly createdAt: string;
  /** Walked outside -> inside (bottom -> top) before inference */
  prepareInference?: (request: TInferReq, ctx: TContext) => TInferReq | void;
  /** Walked inside -> outside (top -> bottom) when a candidate yield occurs */
  onYield: (
    turn: TTurn,
    ctx: TContext
  ) =>
    | DirectorDecision<TContext, TTurn, TInferReq>
    | Promise<DirectorDecision<TContext, TTurn, TInferReq>>;
  /** Called when unwound/aborted externally */
  onAbort?: (reason: string, ctx?: TContext) => void;
  /** Serializable view for checkpointing & Observatory UI */
  snapshot: () => DirectorFrameSnapshot;
}

export type YieldResolution =
  | {
      action: 'continue';
      directorId: string;
      directorKind: string;
      reminder?: string;
      customType?: string;
      details?: Record<string, unknown>;
    }
  | {
      action: 'yield';
      directorId?: string;
      directorKind?: string;
      reason?: string;
    }
  | {
      action: 'fail';
      directorId: string;
      directorKind: string;
      error: string;
    };

let seqCounter = 0;

export function makeDirectorId(kind: string): string {
  seqCounter = (seqCounter + 1) % 100000;
  return `dir-${kind}-${Date.now().toString(36)}-${seqCounter.toString(36)}`;
}

export class DirectorStack<
  TContext = unknown,
  TTurn = unknown,
  TInferReq = Record<string, unknown>,
> {
  private frames: Director<TContext, TTurn, TInferReq>[] = [];
  private readonly onChange?: (snapshots: DirectorFrameSnapshot[]) => void;

  constructor(options?: { onChange?: (snapshots: DirectorFrameSnapshot[]) => void }) {
    this.onChange = options?.onChange;
  }

  get size(): number {
    return this.frames.length;
  }

  isEmpty(): boolean {
    return this.frames.length === 0;
  }

  peek(): Director<TContext, TTurn, TInferReq> | undefined {
    return this.frames[this.frames.length - 1];
  }

  list(): readonly Director<TContext, TTurn, TInferReq>[] {
    return this.frames;
  }

  hasKind(kind: string): boolean {
    return this.frames.some((f) => f.kind === kind);
  }

  findByKind(kind: string): Director<TContext, TTurn, TInferReq> | undefined {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      if (this.frames[i].kind === kind) return this.frames[i];
    }
    return undefined;
  }

  findById(id: string): Director<TContext, TTurn, TInferReq> | undefined {
    return this.frames.find((f) => f.id === id);
  }

  push(director: Director<TContext, TTurn, TInferReq>): Director<TContext, TTurn, TInferReq> {
    this.frames.push(director);
    this.emitChange();
    return director;
  }

  pop(reason?: string, ctx?: TContext): Director<TContext, TTurn, TInferReq> | undefined {
    const popped = this.frames.pop();
    if (popped) {
      if (reason) popped.onAbort?.(reason, ctx);
      this.emitChange();
    }
    return popped;
  }

  /**
   * Unwinds the target frame AND every child stacked above it (top-down abort order).
   */
  popById(
    id: string,
    reason = 'external_pop',
    ctx?: TContext
  ): Director<TContext, TTurn, TInferReq>[] {
    const idx = this.frames.findIndex((f) => f.id === id);
    if (idx < 0) return [];
    const removed = this.frames.splice(idx);
    for (let i = removed.length - 1; i >= 0; i--) {
      removed[i].onAbort?.(reason, ctx);
    }
    this.emitChange();
    return removed;
  }

  removeByKind(
    kind: string,
    reason?: string,
    ctx?: TContext
  ): Director<TContext, TTurn, TInferReq>[] {
    const kept: Director<TContext, TTurn, TInferReq>[] = [];
    const removed: Director<TContext, TTurn, TInferReq>[] = [];
    for (const f of this.frames) {
      if (f.kind === kind) removed.push(f);
      else kept.push(f);
    }
    if (removed.length > 0) {
      this.frames = kept;
      if (reason) {
        for (let i = removed.length - 1; i >= 0; i--) removed[i].onAbort?.(reason, ctx);
      }
      this.emitChange();
    }
    return removed;
  }

  clear(reason?: string, ctx?: TContext): void {
    if (this.frames.length === 0) return;
    const prev = this.frames;
    this.frames = [];
    if (reason) {
      for (let i = prev.length - 1; i >= 0; i--) prev[i].onAbort?.(reason, ctx);
    }
    this.emitChange();
  }

  /**
   * Outside -> inside walk before inference so inner Directors may refine parent requests.
   */
  prepareInference(request: TInferReq, ctx: TContext): TInferReq {
    let current = request;
    for (let i = 0; i < this.frames.length; i++) {
      const fn = this.frames[i].prepareInference;
      if (!fn) continue;
      const next = fn(current, ctx);
      if (next !== undefined) current = next;
    }
    return current;
  }

  /**
   * Inside -> outside walk when the agent proposes to yield control.
   */
  async resolveYield(turn: TTurn, ctx: TContext): Promise<YieldResolution> {
    if (this.frames.length === 0) {
      return { action: 'yield', reason: 'empty_stack' };
    }

    let idx = this.frames.length - 1;
    let safetyHops = 0;
    const maxHops = 32;

    while (idx >= 0 && safetyHops < maxHops) {
      safetyHops++;
      const frame = this.frames[idx];
      if (!frame) {
        idx--;
        continue;
      }

      const decision = await frame.onYield(turn, ctx);

      switch (decision.type) {
        case 'pass': {
          idx--;
          continue;
        }
        case 'continue': {
          this.emitChange();
          return {
            action: 'continue',
            directorId: frame.id,
            directorKind: frame.kind,
            reminder: decision.reminder,
            customType: decision.customType,
            details: decision.details,
          };
        }
        case 'yield': {
          return {
            action: 'yield',
            directorId: frame.id,
            directorKind: frame.kind,
            reason: decision.reason,
          };
        }
        case 'push': {
          // Insert child directly above the pushing frame (usually top of stack)
          const insertAt = idx + 1;
          this.frames.splice(insertAt, 0, decision.child);
          this.emitChange();
          if (decision.continueImmediately) {
            return {
              action: 'continue',
              directorId: decision.child.id,
              directorKind: decision.child.kind,
              reminder: decision.reminder,
              customType: decision.customType,
            };
          }
          // Immediately let the newly pushed child inspect the same candidate yield
          idx = insertAt;
          continue;
        }
        case 'done': {
          this.frames.splice(idx, 1);
          this.emitChange();
          if (decision.carryYield === false) {
            return {
              action: 'yield',
              directorId: frame.id,
              directorKind: frame.kind,
              reason: decision.reason || 'done',
            };
          }
          idx--;
          continue;
        }
        case 'fail': {
          this.frames.splice(idx, 1);
          this.emitChange();
          if (decision.carryYield) {
            idx--;
            continue;
          }
          return {
            action: 'fail',
            directorId: frame.id,
            directorKind: frame.kind,
            error: decision.error,
          };
        }
      }
    }

    return { action: 'yield', reason: safetyHops >= maxHops ? 'max_hops_guard' : 'stack_passed' };
  }

  snapshots(): DirectorFrameSnapshot[] {
    return this.frames.map((f) => f.snapshot());
  }

  private emitChange(): void {
    this.onChange?.(this.snapshots());
  }
}
