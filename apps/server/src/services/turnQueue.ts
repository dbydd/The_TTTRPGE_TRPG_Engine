/**
 * Per-campaign serial queue for background AI turns.
 *
 * `/api/table/message` can return as soon as the player's message is persisted
 * and broadcast; the (possibly minutes-long) AI reactions then run here. Jobs for
 * the same campaign run strictly one after another, because AI loops load a
 * campaign snapshot, await model calls and save it back — two overlapping loops
 * would overwrite each other's writes. Progress reaches clients through the
 * existing realtime broadcasts (messages + agent activityState).
 */
export interface TurnQueue {
  enqueue: (campaignId: string, label: string, job: () => Promise<void>) => Promise<void>;
  /** Number of jobs queued or running for a campaign. */
  pending: (campaignId: string) => number;
  /** Resolves once every job queued so far for the campaign has settled (tests / shutdown). */
  idle: (campaignId: string) => Promise<void>;
}

export function createTurnQueue(onError: (campaignId: string, label: string, error: unknown) => void): TurnQueue {
  const tails = new Map<string, Promise<void>>();
  const counts = new Map<string, number>();

  const enqueue: TurnQueue['enqueue'] = (campaignId, label, job) => {
    counts.set(campaignId, (counts.get(campaignId) ?? 0) + 1);
    const prev = tails.get(campaignId) ?? Promise.resolve();
    const run = prev
      .then(job)
      .catch((error) => {
        try {
          onError(campaignId, label, error);
        } catch {
          // never let error reporting break the chain
        }
      })
      .finally(() => {
        const left = (counts.get(campaignId) ?? 1) - 1;
        if (left <= 0) {
          counts.delete(campaignId);
          if (tails.get(campaignId) === run) tails.delete(campaignId);
        } else {
          counts.set(campaignId, left);
        }
      });
    tails.set(campaignId, run);
    return run;
  };

  return {
    enqueue,
    pending: (campaignId) => counts.get(campaignId) ?? 0,
    idle: (campaignId) => tails.get(campaignId) ?? Promise.resolve(),
  };
}
