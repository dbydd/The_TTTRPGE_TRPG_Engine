import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { AiActivitySummary } from '../../viewmodels';

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Topbar pill that tells the player the AI is working — visible from every
 * pane/tab, unlike the in-chat progress card. Tapping it (portrait) jumps to
 * the tab where the result will appear.
 */
export function AiActivityPill({
  activity,
  onActivate,
}: {
  activity: AiActivitySummary;
  onActivate?: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!activity.busy) return;
    setNow(Date.now());
    const handle = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(handle);
  }, [activity.busy]);

  if (!activity.busy) return null;
  const elapsed = activity.since ? formatElapsed(now - activity.since) : null;
  const title = [activity.headline, activity.detail].filter(Boolean).join(' · ');

  return (
    <button
      type="button"
      className="lg-ai-pill"
      onClick={onActivate}
      title={title}
      aria-label={`${title}${elapsed ? `，已用时 ${elapsed}` : ''}`}
      aria-live="polite"
    >
      <span className="lg-ai-pill-orb" aria-hidden="true">
        <Sparkles size={12} />
      </span>
      <span className="lg-ai-pill-text">{activity.headline}</span>
      {elapsed && <span className="lg-ai-pill-time tabular">{elapsed}</span>}
    </button>
  );
}
