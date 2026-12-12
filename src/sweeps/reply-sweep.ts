import { sweepMorningTexts } from '@/lib/services/generation/morning-text.sweep';
import { sweepReplies } from '@/lib/services/generation/reply.sweep';
import { runSweep } from './run';

/**
 * Sets morning texts for new players who have left (morning-text.ts) and
 * reach-outs for everyone away from their story (reach-out.ts: days 1, 3 and
 * 7), then writes the replies that have come due in stories that paused for
 * one, and those texts, sending a notification for each (the story texts you).
 * Every five minutes. The morning texts' setup never stops the replies: a
 * failure there is logged, and the replies run all the same.
 */
void runSweep('reply-sweep', async () => {
  let morning: Record<string, number> = {};
  try {
    morning = await sweepMorningTexts();
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'morning_sweep_failed',
        error: error instanceof Error ? error.name : 'unknown',
      })
    );
    morning = { failed: 1 };
  }
  const replies = await sweepReplies();
  return {
    ...replies,
    ...Object.fromEntries(Object.entries(morning).map(([key, n]) => [`morningSet_${key}`, n])),
  };
});
