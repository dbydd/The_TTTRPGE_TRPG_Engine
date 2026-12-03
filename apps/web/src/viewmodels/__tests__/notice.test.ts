import { describe, expect, test } from 'bun:test';
import { ApiError, parseApiErrorBody, type ApiRequestInfo } from '../../api/client';
import {
  MAX_VISIBLE_NOTICES,
  RECONNECT_GRACE_MS,
  createNoticeViewModel,
  describeApiRequest,
  describeModelSetupHint,
  humanizeApiError,
  type NoticeScheduler,
} from '../noticeViewModel';

function fakeScheduler() {
  let now = 1_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const scheduler: NoticeScheduler = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= now && timers.has(id)) {
        timers.delete(id);
        t.fn();
      }
    }
  };
  return { scheduler, advance, pending: () => timers.size };
}

const req = (method: string, path: string, id = 1): ApiRequestInfo => ({
  id,
  method,
  path,
  startedAt: 0,
});

describe('describeApiRequest', () => {
  test('labels play-loop endpoints and flags AI turns', () => {
    expect(describeApiRequest('POST', '/api/table/message')).toEqual({
      label: '发送消息',
      aiTurn: true,
    });
    expect(describeApiRequest('post', '/api/table/custom-roll')?.aiTurn).toBe(false);
    expect(describeApiRequest('DELETE', '/api/widgets/story-clock')?.label).toBe('关闭画布标签');
  });

  test('ignores endpoints whose callers render their own errors', () => {
    expect(describeApiRequest('PUT', '/api/agents/kp-core/llm')).toBeNull();
    expect(describeApiRequest('GET', '/api/widgets/templates')).toBeNull();
    expect(describeApiRequest('GET', '/api/ui/preferences')).toBeNull();
  });
});

describe('error text', () => {
  test('parseApiErrorBody prefers the JSON error field and hides HTML pages', () => {
    expect(parseApiErrorBody('{"error":"未找到消息"}', 404)).toBe('未找到消息');
    expect(parseApiErrorBody('<html>Bad Gateway</html>', 502)).toBe('HTTP 502');
    expect(parseApiErrorBody('', 500)).toBe('HTTP 500');
    expect(parseApiErrorBody('plain failure', 400)).toBe('plain failure');
  });

  test('humanizeApiError explains network, rate-limit and bare 5xx failures', () => {
    expect(humanizeApiError({ kind: 'network', status: 0, message: 'Failed to fetch' })).toContain(
      '连不上后端'
    );
    expect(humanizeApiError({ kind: 'http', status: 429, message: 'slow down' })).toBe(
      '上游模型限流：slow down'
    );
    expect(humanizeApiError({ kind: 'http', status: 500, message: 'HTTP 500' })).toContain(
      '服务器内部错误'
    );
    expect(humanizeApiError({ kind: 'http', status: 400, message: '内容为空' })).toBe('内容为空');
  });
});

describe('notice view-model', () => {
  test('auto-dismisses after ttl and replaces notices sharing a key', () => {
    const { scheduler, advance } = fakeScheduler();
    const vm = createNoticeViewModel(scheduler);
    vm.push({ tone: 'info', title: 'A', key: 'k', ttlMs: 1000 });
    vm.push({ tone: 'info', title: 'B', key: 'k', ttlMs: 1000 });
    expect(vm.store.getState().notices.map((n) => n.title)).toEqual(['B']);
    advance(1001);
    expect(vm.store.getState().notices).toHaveLength(0);
  });

  test('caps visible notices but keeps progress notices', () => {
    const { scheduler } = fakeScheduler();
    const vm = createNoticeViewModel(scheduler);
    vm.push({ tone: 'progress', title: 'waiting' });
    for (let i = 0; i < MAX_VISIBLE_NOTICES + 2; i++) vm.push({ tone: 'error', title: `e${i}` });
    const notices = vm.store.getState().notices;
    expect(notices).toHaveLength(MAX_VISIBLE_NOTICES);
    expect(notices.some((n) => n.title === 'waiting')).toBe(true);
    expect(notices[notices.length - 1]?.title).toBe(`e${MAX_VISIBLE_NOTICES + 1}`);
  });

  test('slow non-AI requests show progress until settled; slow AI turns stay quiet', () => {
    const { scheduler } = fakeScheduler();
    const vm = createNoticeViewModel(scheduler);
    const roll = req('POST', '/api/table/custom-roll', 7);
    vm.handleApiActivity({ type: 'slow', request: roll });
    const [progress] = vm.store.getState().notices;
    expect(progress?.tone).toBe('progress');
    expect(progress?.title).toContain('掷骰');
    vm.handleApiActivity({ type: 'settled', request: roll, ok: true });
    expect(vm.store.getState().notices).toHaveLength(0);

    vm.handleApiActivity({ type: 'slow', request: req('POST', '/api/table/message', 8) });
    expect(vm.store.getState().notices).toHaveLength(0);
  });

  test('errors on labelled endpoints surface; unlabelled ones stay silent', () => {
    const { scheduler } = fakeScheduler();
    const vm = createNoticeViewModel(scheduler);
    const error = new ApiError({
      message: '{"error":"x"}',
      status: 500,
      kind: 'http',
      method: 'POST',
      path: '/api/table/custom-roll',
    });
    vm.handleApiActivity({ type: 'error', request: req('POST', '/api/table/custom-roll'), error });
    vm.handleApiActivity({ type: 'error', request: req('PUT', '/api/agents/x'), error });
    const notices = vm.store.getState().notices;
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toBe('掷骰失败');
    expect(notices[0]?.tone).toBe('error');
  });

  test('network errors collapse into one notice', () => {
    const { scheduler } = fakeScheduler();
    const vm = createNoticeViewModel(scheduler);
    const mk = (path: string) =>
      new ApiError({ message: 'Failed to fetch', status: 0, kind: 'network', method: 'POST', path });
    vm.handleApiActivity({
      type: 'error',
      request: req('POST', '/api/table/message', 1),
      error: mk('/api/table/message'),
    });
    vm.handleApiActivity({
      type: 'error',
      request: req('POST', '/api/stage/direct', 2),
      error: mk('/api/stage/direct'),
    });
    const notices = vm.store.getState().notices;
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toBe('无法连接服务器');
  });

  test('brief socket blips stay silent; long drops warn and then confirm recovery', () => {
    const { scheduler, advance } = fakeScheduler();
    const vm = createNoticeViewModel(scheduler);
    vm.setConnection('online');
    vm.setConnection('reconnecting');
    advance(RECONNECT_GRACE_MS - 100);
    vm.setConnection('online');
    advance(RECONNECT_GRACE_MS);
    expect(vm.store.getState().notices).toHaveLength(0);

    vm.setConnection('reconnecting');
    advance(RECONNECT_GRACE_MS + 1);
    expect(vm.store.getState().notices[0]?.title).toBe('实时连接已断开');
    vm.setConnection('online');
    const notices = vm.store.getState().notices;
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toBe('实时连接已恢复');
    expect(notices[0]?.tone).toBe('success');
  });

  test('reportUnhandled surfaces uncaught API failures once and ignores other errors', () => {
    const { scheduler } = fakeScheduler();
    const vm = createNoticeViewModel(scheduler);
    const modalFailure = new ApiError({
      message: '人偶「林雾」正由真人玩家 你 操控',
      status: 409,
      kind: 'http',
      method: 'POST',
      path: '/api/agents',
    });
    expect(vm.reportUnhandled(modalFailure)).toBe(true);
    expect(vm.store.getState().notices[0]?.title).toBe('操作失败');
    expect(vm.store.getState().notices[0]?.detail).toContain('真人玩家');

    // Labelled endpoints were already reported through the activity stream.
    const labelled = new ApiError({ message: 'x', status: 500, kind: 'http', method: 'POST', path: '/api/table/roll' });
    expect(vm.reportUnhandled(labelled)).toBe(true);
    expect(vm.store.getState().notices).toHaveLength(1);

    expect(vm.reportUnhandled(new Error('render bug'))).toBe(false);
    expect(vm.reportUnhandled(undefined)).toBe(false);
    expect(vm.store.getState().notices).toHaveLength(1);
  });
});

describe('describeModelSetupHint', () => {
  test('flags demo mode and missing live routing only', () => {
    expect(describeModelSetupHint({ agentMode: 'demo' })).toContain('演示模式');
    expect(describeModelSetupHint({ agentMode: 'magpie_live', agentBaseUrl: '', agentModel: 'm' })).toContain('尚未配置');
    expect(
      describeModelSetupHint({ agentMode: 'magpie_live', agentBaseUrl: 'https://x/v1', agentModel: 'm' })
    ).toBeNull();
    expect(describeModelSetupHint(null)).toBeNull();
  });
});
