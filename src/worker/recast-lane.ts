import { claimNextRecast, RECAST_RUN_MS, runRecast } from '@/lib/services/life/recast.service';

/**
 * A worker lane that recasts next stories with players' own people, beside the
 * import and pool lanes (`src/lib/services/life/recast.service.ts`).
 *
 * The row is the job, and this lane is both halves of its delivery: it picks a
 * new recast up within a poll of being asked for, and, polling the same table,
 * it is the backstop too, retrying after a backoff and taking back a row whose
 * worker died once its lease lapses. No separate sweep: a second process over
 * the same rows would only race this one.
 *
 * Polls faster than the pool lanes: a player is waiting on "finding your next
 * story…". Logs as the other lanes do: ids, attempts, outcomes, durations.
 */

const IDLE_POLL_MS = 2_000;

type Control = { draining: boolean };
type Log = (event: string, fields?: Record<string, string | number | boolean>) => void;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function recastLane(id: number, control: Control, log: Log): Promise<void> {
  while (!control.draining) {
    let claim;
    try {
      claim = await claimNextRecast();
    } catch {
      log('recast_claim_failed', { lane: id });
      await sleep(IDLE_POLL_MS);
      continue;
    }
    if (!claim) {
      await sleep(IDLE_POLL_MS);
      continue;
    }

    const startedAt = Date.now();
    // Past the worst case, and inside the lease, so a stopped run is recorded
    // (as a timeout) before another worker may take the row.
    const signal = AbortSignal.timeout(RECAST_RUN_MS);
    try {
      const outcome = await runRecast(claim, { signal });
      log('recast_finished', {
        lane: id,
        recastId: claim.id,
        attempt: claim.attempts,
        outcome,
        durationMs: Date.now() - startedAt,
      });
    } catch {
      // `runRecast` doesn't throw; if its bookkeeping did, the lease lapses and it's claimed again.
      log('recast_errored', { lane: id, recastId: claim.id, attempt: claim.attempts });
    }
  }
}
