import { and, asc, eq, isNull } from 'drizzle-orm';
import { db } from '@/index';
import { storyTemplates } from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { cardPrompt } from '@/lib/ai/prompts/card.prompt';
import { cleanTeaser } from '@/lib/life/storyteller';
import { storyTemplateSchema } from '@/lib/pool/template';
import { failureKind } from '../endings/ending.service';

/**
 * A story's card for the storyteller (unit 6 of the life build): its weight and
 * a teaser naming nobody, judged once by `story.card` when the story is ready.
 *
 * Never costs a story anything: it runs after the story is ready and announced,
 * a failure is logged and leaves the card empty (the storyteller then doesn't
 * know the story's weight, and the next-story card falls back on its hook), and
 * `judge-story-cards` fills what's missing.
 *
 * Logs ids, the weight and codes only: never a word of the story.
 */

/** The model call's deadline, past flex's 60 s and one try at the normal tier. */
const CARD_DEADLINE_MS = 120_000;

export type CardOutcome = 'judged' | 'skipped' | 'failed';

/** Judges one ready story's card, unless it has one. */
export async function judgeCard(
  templateId: string,
  deps: { generator?: Generator; signal?: AbortSignal } = {}
): Promise<CardOutcome> {
  try {
    const [row] = await db
      .select({ content: storyTemplates.content })
      .from(storyTemplates)
      .where(
        and(
          eq(storyTemplates.id, templateId),
          eq(storyTemplates.status, 'ready'),
          isNull(storyTemplates.weight)
        )
      );
    if (!row?.content) return 'skipped';
    const story = storyTemplateSchema.parse(row.content);

    const generator = deps.generator ?? getGenerator();
    const { value } = await withDeadline(
      (signal) => generator.run(cardPrompt, { story }, { signal }),
      CARD_DEADLINE_MS,
      deps.signal
    );
    // Nobody in a story is met before it starts, so no name may be in its line.
    const teaser = cleanTeaser(
      value.teaser,
      story.cast.map((m) => m.name)
    );
    await db
      .update(storyTemplates)
      .set({ weight: value.weight, teaser })
      .where(and(eq(storyTemplates.id, templateId), isNull(storyTemplates.weight)));
    console.log(
      JSON.stringify({
        event: 'story_card_judged',
        templateId,
        weight: value.weight,
        teaser: teaser !== null,
      })
    );
    return 'judged';
  } catch (error) {
    console.warn(JSON.stringify({ event: 'story_card_failed', templateId, ...failureKind(error) }));
    return 'failed';
  }
}

/** Ready stories without a card, oldest first. */
export async function cardsOwed(): Promise<string[]> {
  const rows = await db
    .select({ id: storyTemplates.id })
    .from(storyTemplates)
    .where(and(eq(storyTemplates.status, 'ready'), isNull(storyTemplates.weight)))
    .orderBy(asc(storyTemplates.createdAt));
  return rows.map((r) => r.id);
}

/** Concurrent judgments in the backfill: gentle on the provider. */
const LANES = 3;

/** Judges every ready story without a card, up to `limit`; counts only. */
export async function judgeStoryCards(
  deps: { generator?: Generator; limit?: number; dryRun?: boolean } = {}
): Promise<Record<string, number>> {
  const owed = await cardsOwed();
  const queue = owed.slice(0, deps.limit ?? owed.length);
  const result = { owed: owed.length, queued: queue.length, judged: 0, failed: 0, skipped: 0 };
  if (deps.dryRun) return result;

  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        result[await judgeCard(next, { generator: deps.generator })] += 1;
      }
    })
  );
  return result;
}
