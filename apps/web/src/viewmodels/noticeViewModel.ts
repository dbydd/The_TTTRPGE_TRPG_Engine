import type { ApiActivityEvent, ApiError } from '../api/client';
import { createObservableStore, type ObservableStore } from '../mvvm/observableStore';

/**
 * Notice centre: the single place where transport failures, long AI waits and
 * realtime connection drops become visible to the player.
 *
 * Before this existed, view-models caught errors with `catch {}` and the UI
 * silently did nothing. The VM is DOM-free; timers are injected so the logic
 * is unit-testable.
 */

export type NoticeTone = 'error' | 'warning' | 'info' | 'success' | 'progress';

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  id: string;
  /** Notices sharing a key replace each other instead of stacking. */
  key?: string;
  tone: NoticeTone;
  title: string;
  detail?: string;
  createdAt: number;
  /** Auto-dismiss delay; `null` keeps the notice until dismissed/resolved. */
  ttlMs: number | null;
  action?: NoticeAction;
}

export type ConnectionState = 'connecting' | 'online' | 'reconnecting';

export interface NoticeState {
  notices: Notice[];
  connection: ConnectionState;
}

export interface NoticeScheduler {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface NoticeViewModel {
  store: ObservableStore<NoticeState>;
  push: (notice: Omit<Notice, 'id' | 'createdAt' | 'ttlMs'> & { ttlMs?: number | null }) => string;
  dismiss: (id: string) => void;
  dismissKey: (key: string) => void;
  /** Report an arbitrary failure (e.g. outside `apiJson`). */
  reportError: (title: string, error: unknown, action?: NoticeAction) => void;
  /** Feed transport lifecycle events from `subscribeApiActivity`. */
  handleApiActivity: (event: ApiActivityEvent) => void;
  setConnection: (state: ConnectionState) => void;
  /**
   * Safety net for promise rejections nobody caught (e.g. modal buttons with
   * `try/finally` only). Returns true when the reason was an API failure that
   * is now visible, so the host may suppress the console's default report.
   * Requests already labelled by `describeApiRequest` were reported via the
   * activity stream and are only acknowledged, never shown twice.
   */
  reportUnhandled: (reason: unknown) => boolean;
  dispose: () => void;
}

export const MAX_VISIBLE_NOTICES = 4;
export const DEFAULT_TTL: Record<NoticeTone, number | null> = {
  error: 9000,
  warning: 7000,
  info: 4500,
  success: 3200,
  progress: null,
};
/** A dropped socket must stay down this long before we bother the player. */
export const RECONNECT_GRACE_MS = 2500;

// ---------------------------------------------------------------------------
// Request descriptions (pure, exported for tests)
// ---------------------------------------------------------------------------

export interface ApiRequestDescription {
  /** Short Chinese action label, e.g. 「发送消息」. */
  label: string;
  /** True when the request waits on one or more LLM turns. */
  aiTurn: boolean;
}

const EXACT_DESCRIPTIONS: Record<string, ApiRequestDescription> = {
  'POST /api/table/message': { label: '发送消息', aiTurn: true },
  'POST /api/table/retry': { label: '重试 AI 回复', aiTurn: true },
  'POST /api/table/free-chat': { label: '自由开麦', aiTurn: true },
  'POST /api/table/free-chat/stop': { label: '停止自由开麦', aiTurn: false },
  'POST /api/table/preempt': { label: '抢占桌边发言', aiTurn: false },
  'POST /api/table/request-check': { label: '发起检定', aiTurn: false },
  'POST /api/table/roll': { label: '掷骰', aiTurn: false },
  'POST /api/table/roll-batch': { label: '批量掷骰', aiTurn: false },
  'POST /api/table/custom-roll': { label: '掷骰', aiTurn: false },
  'POST /api/table/adjudicate-rolls': { label: 'KP 裁定检定', aiTurn: true },
  'POST /api/stage/direct': { label: '舞台演出', aiTurn: true },
  'POST /api/stage/free-banter': { label: '人偶连演', aiTurn: true },
  'POST /api/stage/regenerate': { label: '重新生成演出', aiTurn: true },
  'POST /api/stage/stop': { label: '停止演出', aiTurn: false },
  'POST /api/stage/swipe': { label: '切换演出版本', aiTurn: false },
  'POST /api/stage/scene': { label: '更新场景分镜', aiTurn: false },
  'POST /api/widget-templates': { label: '收藏画布模板', aiTurn: false },
  'POST /api/worldbox/connect': { label: '连接 WorldBox', aiTurn: false },
  'POST /api/worldbox/disconnect': { label: '断开 WorldBox', aiTurn: false },
  'POST /api/worldbox/probe': { label: '只读探测 WorldBox', aiTurn: false },
  'POST /api/worldbox/sync': { label: '同步沙盘编年史', aiTurn: false },
  'POST /api/worldbox/control': { label: '控制沙盘时间', aiTurn: false },
  'POST /api/worldbox/action': { label: '施展沙盘神力', aiTurn: false },
  'POST /api/worldbox/blueprint/import': { label: '导入世界蓝图', aiTurn: false },
  'POST /api/worldbox/blueprint/build': { label: '重建 WorldBox 世界', aiTurn: false },
  'POST /api/worldbox/blueprint/load-archive': { label: '快载原生存档', aiTurn: false },
  'POST /api/worldbox/saves': { label: 'WorldBox 存读档', aiTurn: false },
  'POST /api/worldbox/overlay': { label: '更新迷雾与绑定', aiTurn: false },
  'POST /api/widgets': { label: '创建画布标签', aiTurn: false },
  'POST /api/widgets/install-template': { label: '挂载画布模板', aiTurn: false },
  'POST /api/widgets/dispatch': { label: '画布事件转发', aiTurn: false },
  'POST /api/widgets/event': { label: '画布事件', aiTurn: false },
  'POST /api/widgets/select': { label: '切换画布标签', aiTurn: false },
  'POST /api/widgets/cycle': { label: '切换画布标签', aiTurn: false },
  'PATCH /api/campaign/backdrop': { label: '调整场景背景', aiTurn: false },
  'GET /api/campaign': { label: '同步战役状态', aiTurn: false },
};

/**
 * Maps a request to a player-facing label. Returns `null` for requests whose
 * callers already render their own errors (modals, settings, workbench), so
 * the global stack never double-reports.
 */
export function describeApiRequest(method: string, path: string): ApiRequestDescription | null {
  const m = method.toUpperCase();
  const exact = EXACT_DESCRIPTIONS[`${m} ${path}`];
  if (exact) return exact;
  if (path.startsWith('/api/stage/entries/')) {
    if (m === 'PATCH') return { label: '编辑舞台演出', aiTurn: false };
    if (m === 'DELETE') return { label: '删除舞台演出', aiTurn: false };
  }
  if (path.startsWith('/api/table/messages/')) {
    if (m === 'PATCH') return { label: '编辑桌边消息', aiTurn: false };
    if (m === 'DELETE') return { label: '删除桌边消息', aiTurn: false };
  }
  if (path.startsWith('/api/widget-templates/') && m === 'DELETE') {
    return { label: '删除自定义模板', aiTurn: false };
  }
  if (path.startsWith('/api/widgets/') && path.endsWith('/heal') && m === 'POST') {
    return { label: '派发 KP 修复画布', aiTurn: false };
  }
  if (path.startsWith('/api/widgets/') && path !== '/api/widgets/templates') {
    if (m === 'DELETE') return { label: '关闭画布标签', aiTurn: false };
    if (m === 'PUT' || m === 'PATCH') return { label: '保存画布标签', aiTurn: false };
  }
  return null;
}

export function humanizeApiError(error: Pick<ApiError, 'kind' | 'status' | 'message'>): string {
  if (error.kind === 'network') {
    return '连不上后端服务，请确认服务器仍在运行后重试。';
  }
  const msg = (error.message || '').trim();
  if (error.status === 429) return msg ? `上游模型限流：${msg}` : '上游模型限流，请稍后重试。';
  if (error.status >= 500 && (!msg || /^HTTP \d+$/.test(msg))) {
    return `服务器内部错误（HTTP ${error.status}），请查看后端日志。`;
  }
  return msg || `请求失败（HTTP ${error.status}）`;
}

function describeUnknownError(error: unknown): string {
  if (error && typeof error === 'object' && 'kind' in error && 'status' in error) {
    return humanizeApiError(error as ApiError);
  }
  if (error instanceof Error) return error.message || String(error);
  return String(error ?? '未知错误');
}

export interface ModelSetupFields {
  agentMode?: string;
  agentBaseUrl?: string;
  agentModel?: string;
  acpCommand?: string;
}

/**
 * First-run hint: returns a player-facing explanation when the table AI is not
 * wired to a real model (demo mode, or live mode missing URL/model), else null.
 */
export function describeModelSetupHint(config: ModelSetupFields | null | undefined): string | null {
  if (!config) return null;
  if (config.agentMode === 'demo') {
    return '当前是演示模式：KP 与 AI 玩家的回复是预置示例，没有调用真实模型。';
  }
  if (config.agentMode === 'acp_live') {
    if (!config.acpCommand?.trim()) {
      return '尚未配置 ACP 启动命令，AI 回合会失败。';
    }
    return null;
  }
  if (!config.agentBaseUrl?.trim() || !config.agentModel?.trim()) {
    return '尚未配置模型地址或模型名，AI 回合会失败。';
  }
  return null;
}

// ---------------------------------------------------------------------------
// View-model
// ---------------------------------------------------------------------------

const browserScheduler: NoticeScheduler = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createNoticeViewModel(
  scheduler: NoticeScheduler = browserScheduler
): NoticeViewModel {
  const store = createObservableStore<NoticeState>({ notices: [], connection: 'connecting' });
  const expiryTimers = new Map<string, unknown>();
  let seq = 0;
  let reconnectTimer: unknown = null;
  let announcedDisconnect = false;

  const clearExpiry = (id: string) => {
    const handle = expiryTimers.get(id);
    if (handle !== undefined) {
      scheduler.clearTimeout(handle);
      expiryTimers.delete(id);
    }
  };

  const dismiss = (id: string) => {
    clearExpiry(id);
    store.setState((prev) => {
      if (!prev.notices.some((n) => n.id === id)) return prev;
      return { ...prev, notices: prev.notices.filter((n) => n.id !== id) };
    });
  };

  const dismissKey = (key: string) => {
    const hit = store.getState().notices.filter((n) => n.key === key);
    for (const n of hit) dismiss(n.id);
  };

  const push: NoticeViewModel['push'] = (input) => {
    const id = `notice-${++seq}`;
    const ttlMs = input.ttlMs === undefined ? DEFAULT_TTL[input.tone] : input.ttlMs;
    const notice: Notice = { ...input, id, ttlMs, createdAt: scheduler.now() };

    let replaced: Notice[] = [];
    store.setState((prev) => {
      replaced = input.key ? prev.notices.filter((n) => n.key === input.key) : [];
      const kept = prev.notices.filter((n) => !input.key || n.key !== input.key);
      const next = [...kept, notice];
      // Drop the oldest non-progress notices beyond the visible cap.
      while (next.length > MAX_VISIBLE_NOTICES) {
        const idx = next.findIndex((n) => n.tone !== 'progress');
        const victim = next.splice(idx >= 0 ? idx : 0, 1)[0];
        if (victim) replaced.push(victim);
      }
      return { ...prev, notices: next };
    });
    for (const old of replaced) clearExpiry(old.id);

    if (ttlMs !== null && ttlMs > 0) {
      expiryTimers.set(
        id,
        scheduler.setTimeout(() => dismiss(id), ttlMs)
      );
    }
    return id;
  };

  const reportError: NoticeViewModel['reportError'] = (title, error, action) => {
    push({ tone: 'error', title, detail: describeUnknownError(error), action, key: `err:${title}` });
  };

  const handleApiActivity = (event: ApiActivityEvent) => {
    const { request } = event;
    const desc = describeApiRequest(request.method, request.path);
    if (!desc) return;
    const slowKey = `slow:${request.id}`;

    if (event.type === 'slow') {
      // AI turns are expected to be slow; their live progress is shown by the
      // topbar activity pill + chat progress card (driven by agent activityState),
      // so only non-AI requests get a "server is slow" notice.
      if (desc.aiTurn) return;
      push({
        key: slowKey,
        tone: 'progress',
        title: `${desc.label}：服务器响应较慢…`,
        ttlMs: null,
      });
      return;
    }

    if (event.type === 'settled') {
      dismissKey(slowKey);
      return;
    }

    // error
    dismissKey(slowKey);
    const isNetwork = event.error.kind === 'network';
    push({
      key: isNetwork ? 'network' : `err:${desc.label}`,
      tone: 'error',
      title: isNetwork ? '无法连接服务器' : `${desc.label}失败`,
      detail: humanizeApiError(event.error),
    });
  };

  const setConnection = (next: ConnectionState) => {
    const prev = store.getState().connection;
    if (prev === next) return;
    store.setState({ connection: next });

    if (next === 'reconnecting') {
      if (reconnectTimer === null) {
        reconnectTimer = scheduler.setTimeout(() => {
          reconnectTimer = null;
          if (store.getState().connection !== 'online') {
            announcedDisconnect = true;
            push({
              key: 'realtime',
              tone: 'warning',
              title: '实时连接已断开',
              detail: '正在自动重连，期间 AI 进度和他人发言不会实时刷新。',
              ttlMs: null,
            });
          }
        }, RECONNECT_GRACE_MS);
      }
      return;
    }

    if (next === 'online') {
      if (reconnectTimer !== null) {
        scheduler.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (announcedDisconnect) {
        announcedDisconnect = false;
        push({ key: 'realtime', tone: 'success', title: '实时连接已恢复' });
      }
    }
  };

  const reportUnhandled = (reason: unknown): boolean => {
    if (!isApiErrorLike(reason)) return false;
    if (describeApiRequest(reason.method, reason.path)) return true; // already shown
    const isNetwork = reason.kind === 'network';
    push({
      key: isNetwork ? 'network' : `err:unhandled:${reason.method} ${reason.path}`,
      tone: 'error',
      title: isNetwork ? '无法连接服务器' : '操作失败',
      detail: humanizeApiError(reason),
    });
    return true;
  };

  const dispose = () => {
    for (const handle of expiryTimers.values()) scheduler.clearTimeout(handle);
    expiryTimers.clear();
    if (reconnectTimer !== null) scheduler.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  };

  return {
    store,
    push,
    dismiss,
    dismissKey,
    reportError,
    handleApiActivity,
    setConnection,
    reportUnhandled,
    dispose,
  };
}

function isApiErrorLike(
  value: unknown
): value is Pick<ApiError, 'kind' | 'status' | 'message' | 'method' | 'path'> {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    (v.kind === 'http' || v.kind === 'network') &&
    typeof v.status === 'number' &&
    typeof v.method === 'string' &&
    typeof v.path === 'string'
  );
}
