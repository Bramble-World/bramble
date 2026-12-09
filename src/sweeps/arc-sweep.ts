import { sweepIdleSessions } from '@/lib/services/generation/arc.service';
import { judgePoolAudience } from '@/lib/services/pool/audience.service';
import { runSweep } from './run';

/**
 * Stories the audience check (`story.audience`) owes a judgment, judged each
 * hour alongside: one whose judgment failed in the pool job (it went ready
 * unjudged), and Reddit stories, written outside the job. A few at a time, so
 * the hour's run stays short; `judge-pool-audience` is the bulk backfill.
 */
const AUDIENCE_PER_RUN = 10;

/**
 * How long a session must sit untouched before its storyline is summarised.
 *
 * Nothing marks a session as finished — people just stop — so idleness is
 * inferred from `lastActiveAt`, which is why that column is denormalised and
 * indexed. Thirty minutes is long enough that a pause for coffee does not
 * trigger a recompute underneath someone still playing, and short enough that a
 * summary is current again before they come back.
 */
const IDLE_FOR = 30 * 60 * 1000;

/**
 * Recomputes arc summaries for storylines nobody is playing. Hourly.
 *
 * `arcSummary` is fed back into the turn prompt as "So far", so it is how the
 * model knows what the story has become. Hourly rather than continuously,
 * because the work is only worth doing once a session has gone quiet, and
 * `summarizeArc` skips any storyline whose summary is already newer than its
 * newest beat — so a pass over nothing costs one query per storyline and no
 * model calls at all.
 */
void runSweep('arc-sweep', async () => {
  const arcs = await sweepIdleSessions(IDLE_FOR);
  const audience = await judgePoolAudience({ limit: AUDIENCE_PER_RUN });
  return {
    ...arcs,
    ...Object.fromEntries(Object.entries(audience).map(([k, v]) => [`audience_${k}`, v])),
  };
});
