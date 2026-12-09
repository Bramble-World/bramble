import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/index';
import { storyTemplates } from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { audiencePrompt, type AudienceOutput } from '@/lib/ai/prompts/audience.prompt';
import { personalTemplateSchema, type StoryTemplate } from '@/lib/pool/template';
import { failureKind } from '../endings/ending.service';

/**
 * Whether a story fits Bramble's audience (16 to 24, some of them minors), and
 * who "you" is written as in it (`story.audience`).
 *
 * - A story whose premise hands the player adult-only life is retired:
 *   `status: rejected`, `reason: adult_life`, wherever it came from, a
 *   player's own story from ChatGPT included.
 * - `you_pronouns` records a story that genders the player, and `choose()`
 *   offers it only to players it fits. A player's own story is never retired
 *   for that: it's only ever theirs.
 *
 * Judged in the pool job beside the story's check (`judgeAudience`), and for
 * stories written before it by `judge-pool-audience` (`judgePoolAudience`).
 * A judgment that fails costs a story nothing: it's marked ready unjudged, and
 * the backfill judges it later.
 *
 * Logs ids and codes only: never a word of the story.
 */

/** The model call's deadline: it runs beside the check, which a player may be waiting on. */
const AUDIENCE_DEADLINE_MS = 60_000;

/** Judges a story; null when the judgment couldn't be had (logged as a kind of failure). */
export async function judgeAudience(
  story: StoryTemplate,
  deps: { generator?: Generator; signal?: AbortSignal; templateId?: string } = {}
): Promise<AudienceOutput | null> {
  try {
    const generator = deps.generator ?? getGenerator();
    const { value } = await withDeadline(
      (signal) => generator.run(audiencePrompt, { story }, { signal }),
      AUDIENCE_DEADLINE_MS,
      deps.signal
    );
    return value;
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: 'story_audience_failed',
        templateId: deps.templateId ?? null,
        ...failureKind(error),
      })
    );
    return null;
  }
}

/** Where the audit can find stories: every ready one but a story for two's side. */
const AUDITED_ORIGINS = ['seed', 'reborn', 'reddit', 'chatgpt'] as const;

export type AudienceOutcome = 'fits' | 'adult_life' | 'skipped' | 'failed';

export type AudienceJudged = {
  outcome: AudienceOutcome;
  youPronouns?: AudienceOutput['youPronouns'];
};

/**
 * Judges one ready story not judged yet, and writes the verdict: retires it
 * for adult life, and records who "you" is either way. Only over a row still
 * ready and unjudged, so two runs can't both write. `dryRun` judges and
 * writes nothing.
 */
export async function judgeTemplateAudience(
  templateId: string,
  deps: { generator?: Generator; signal?: AbortSignal; dryRun?: boolean } = {}
): Promise<AudienceJudged> {
  const unjudged = and(
    eq(storyTemplates.id, templateId),
    eq(storyTemplates.status, 'ready'),
    isNull(storyTemplates.audienceCheckedAt)
  );
  const [row] = await db
    .select({ content: storyTemplates.content })
    .from(storyTemplates)
    .where(unjudged);
  if (!row?.content) return { outcome: 'skipped' };
  // The looser shape reads both: a pool story's names are invented, a
  // ChatGPT story's given, and the audit reads only the words.
  const parsed = personalTemplateSchema.safeParse(row.content);
  if (!parsed.success) return { outcome: 'failed' };

  const value = await judgeAudience(parsed.data, { ...deps, templateId });
  if (!value) return { outcome: 'failed' };
  if (deps.dryRun) return { outcome: value.verdict, youPronouns: value.youPronouns };

  const now = new Date();
  await db
    .update(storyTemplates)
    .set(
      value.verdict === 'adult_life'
        ? {
            status: 'rejected',
            reason: 'adult_life',
            youPronouns: value.youPronouns,
            audienceCheckedAt: now,
            updatedAt: now,
          }
        : { youPronouns: value.youPronouns, audienceCheckedAt: now, updatedAt: now }
    )
    .where(unjudged);
  console.log(
    JSON.stringify({
      event: 'story_audience_judged',
      templateId,
      verdict: value.verdict,
      youPronouns: value.youPronouns,
    })
  );
  return { outcome: value.verdict, youPronouns: value.youPronouns };
}

/** Ready stories not judged yet, oldest first. */
export async function audienceOwed(): Promise<{ id: string; origin: string }[]> {
  return db
    .select({ id: storyTemplates.id, origin: storyTemplates.origin })
    .from(storyTemplates)
    .where(
      and(
        eq(storyTemplates.status, 'ready'),
        inArray(storyTemplates.origin, [...AUDITED_ORIGINS]),
        isNull(storyTemplates.audienceCheckedAt)
      )
    )
    .orderBy(asc(storyTemplates.createdAt));
}

/** Concurrent judgments in the backfill: gentle on the provider. */
const LANES = 3;

/**
 * Judges every ready story not judged yet, up to `limit`, and returns counts
 * only: by outcome, adult life by origin, and who "you" is written as among
 * those that fit. A dry run judges the same stories and writes nothing, so it
 * says what a real run would retire. Safe to run again: a judged story is
 * never judged twice.
 */
export async function judgePoolAudience(
  deps: { generator?: Generator; limit?: number; dryRun?: boolean } = {}
): Promise<Record<string, number>> {
  const owed = await audienceOwed();
  const queue = owed.slice(0, deps.limit ?? owed.length);
  const result: Record<string, number> = {
    owed: owed.length,
    queued: queue.length,
    fits: 0,
    adult_life: 0,
    failed: 0,
    skipped: 0,
    you_she: 0,
    you_he: 0,
    you_they: 0,
    you_anyone: 0,
  };
  const count = (key: string) => (result[key] = (result[key] ?? 0) + 1);

  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const judged = await judgeTemplateAudience(next.id, {
          generator: deps.generator,
          dryRun: deps.dryRun,
        });
        count(judged.outcome);
        if (judged.outcome === 'adult_life') count(`adult_life_${next.origin}`);
        if (judged.outcome === 'fits') count(`you_${judged.youPronouns ?? 'anyone'}`);
      }
    })
  );
  return result;
}
