import { sweepEndings } from '@/lib/services/endings/ending.sweep';
import { sweepCastTiers } from '@/lib/services/life/cast.sweep';
import { runSweep } from './run';

/**
 * Writes the ending pages nothing else got to, then judges the casts of
 * stories that have ended. Every five minutes.
 *
 * The backstop for an ending whose write was cut short (a deploy, a restart)
 * or failed, for a reader who isn't there to read the session again. Bounded
 * per run, and each session to `ENDING_MAX_ATTEMPTS` in all. The cast tiers
 * (life state, behind `LIFE_STATE`) run after, in their own try: a failure in
 * one never stops the other, and only the endings' fails the run.
 */
void runSweep('ending-sweep', async () => {
  let endings: Record<string, number> = {};
  let endingsFailed: unknown = null;
  try {
    endings = await sweepEndings();
  } catch (error) {
    endingsFailed = error;
  }

  let casts: Record<string, number>;
  try {
    casts = await sweepCastTiers();
  } catch {
    // Nothing from the error: it can carry a query with story rows in it.
    casts = { castSweepFailed: 1 };
  }

  if (endingsFailed) throw endingsFailed;
  return { ...endings, ...casts };
});
