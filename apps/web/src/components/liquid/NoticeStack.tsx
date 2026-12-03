import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Loader2, TriangleAlert, X } from 'lucide-react';
import { useNoticeSelector, useNoticeViewModel } from '../../viewmodels';
import type { Notice, NoticeTone } from '../../viewmodels';

const TONE_ICON: Record<NoticeTone, typeof Info> = {
  error: AlertCircle,
  warning: TriangleAlert,
  info: Info,
  success: CheckCircle2,
  progress: Loader2,
};

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Ticks once a second while any progress notice is visible. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const handle = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(handle);
  }, [active]);
  return now;
}

function NoticeCard({ notice, now }: { notice: Notice; now: number }) {
  const vm = useNoticeViewModel();
  const Icon = TONE_ICON[notice.tone];
  const assertive = notice.tone === 'error' || notice.tone === 'warning';
  return (
    <div
      className={`lg-notice is-${notice.tone}`}
      role={assertive ? 'alert' : 'status'}
      aria-live={assertive ? 'assertive' : 'polite'}
      data-lg-lit=""
    >
      <span className="lg-notice-icon" aria-hidden="true">
        <Icon size={16} className={notice.tone === 'progress' ? 'spin-icon' : undefined} />
      </span>
      <div className="lg-notice-body">
        <div className="lg-notice-title">
          <span>{notice.title}</span>
          {notice.tone === 'progress' && (
            <span className="lg-notice-elapsed tabular">{formatElapsed(now - notice.createdAt)}</span>
          )}
        </div>
        {notice.detail && <div className="lg-notice-detail">{notice.detail}</div>}
        {notice.action && (
          <button
            type="button"
            className="lg-notice-action"
            onClick={() => {
              notice.action?.run();
              vm.dismiss(notice.id);
            }}
          >
            {notice.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        className="lg-notice-close"
        aria-label="关闭提示"
        onClick={() => vm.dismiss(notice.id)}
      >
        <X size={14} />
      </button>
      {notice.ttlMs !== null && notice.ttlMs > 0 && (
        <span
          className="lg-notice-timer"
          aria-hidden="true"
          style={{ animationDuration: `${notice.ttlMs}ms` }}
        />
      )}
    </div>
  );
}

/** Floating glass toast stack for transport errors, slow AI turns and reconnects. */
export function NoticeStack() {
  const notices = useNoticeSelector((s) => s.notices);
  const hasProgress = notices.some((n) => n.tone === 'progress');
  const now = useNow(hasProgress);
  if (notices.length === 0) return null;
  return (
    <div className="lg-notice-stack" aria-label="系统提示">
      {notices.map((n) => (
        <NoticeCard key={n.id} notice={n} now={now} />
      ))}
    </div>
  );
}

/** Small status dot for the campaign chip: green online, amber reconnecting. */
export function RealtimeDot({ status }: { status: 'connecting' | 'online' | 'reconnecting' }) {
  const label =
    status === 'online' ? '实时连接正常' : status === 'connecting' ? '正在连接…' : '实时连接断开，重连中…';
  return <span className={`lg-live-dot lg-realtime-dot is-${status}`} role="img" aria-label={label} title={label} />;
}
