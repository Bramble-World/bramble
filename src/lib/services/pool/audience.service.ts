import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/index';
import { storyTemplates } from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { failureFields } from '@/lib/ai/failure';
import {
  audiencePrompt,
  pooledAudiencePrompt,
  type AudienceOutput,
} from '@/lib/ai/prompts/audience.prompt';
import { personalTemplateSchema, type StoryTemplate } from '@/lib/pool/template';
import { failureKind } from '../endings/ending.service';

/**
 * Whether a story fits Bramble's audience (16 to 24, some of them minors), and
 * who "you" is written as in it (`story.audience`).
 *
 * - A pool story (from an answer, a Reddit story) whose premise hands the
 *   player adult-only life is retired: `status: rejected`, `reason:
 *   adult_life`. A player's own story from ChatGPT never is (the user's call,
 *   2026-12-09): it's about their own life and only ever theirs, so a verdict
 *   of `adult_life` on one is ignored, and only who "you" is is recorded.
 * - `you_pronouns` records a story that genders the player, and `choose()`
 *   offers a pool story only to players it fits.
 *
 * Judged in the pool job beside the story's check (`judgeAudience`); for a
 * ChatGPT story, which the player is waiting on, at the normal tier and for
 * at most `URGENT_DEADLINE_MS`, otherwise at flex. Stories written before it,
 * Reddit stories (written outside the job) and any whose judgment failed are
 * judged by `judgePoolAudience`: by hand with `judge-pool-audience`, and a few
 * each hour by the arc sweep. A judgment that fails costs a story nothing:
 * it's marked ready unjudged. Seeds carry the team's own verdict
 * (`SEED_AUDIENCE`), and a story for two's sides are never judged: their
 * premise is the server's own, and retiring one side would leave the other
 * player's story without its partner.
 *
 * Logs ids and codes only: never a word of the story.
 */

/** The judge's deadline beside a ChatGPT story's check: past it, the story goes on unjudged. */
export const URGENT_DEADLINE_MS = 15_000;
/** Elsewhere: past flex's 60 s, and one try at the normal tier. */
const POOLED_DEADLINE_MS = 120_000;

type Judgment = { value: AudienceOutput } | { failed: { error: string; status?: number } };

async function judge(
  story: StoryTemplate,
  deps: { generator?: Generator; signal?: AbortSignal; urgent?: boolean }
): Promise<Judgment> {
  try {
    const generator = deps.generator ?? getGenerator();
    const spec = deps.urgent ? audiencePrompt : pooledAudiencePrompt;
    const { value } = await withDeadline(
      (signal) => generator.run(spec, { story }, { signal }),
      deps.urgent ? URGENT_DEADLINE_MS : POOLED_DEADLINE_MS,
      deps.signal
    );
    return { value };
  } catch (error) {
    const status = failureKind(error).status ?? failureFields(error).status;
    return { failed: { ...failureKind(error), ...(status ? { status } : {}) } };
  }
}

/**
 * Judges a story; null when the judgment couldn't be had (logged as a kind of
 * failure). `urgent`: a player is waiting on this story (one from ChatGPT).
 */
export async function judgeAudience(
  story: StoryTemplate,
  deps: { generator?: Generator; signal?: AbortSignal; templateId?: string; urgent?: boolean } = {}
): Promise<AudienceOutput | null> {
  const judged = await judge(story, deps);
  if ('value' in judged) return judged.value;
  console.warn(
    JSON.stringify({
      event: 'story_audience_failed',
      templateId: deps.templateId ?? null,
      ...judged.failed,
    })
  );
  return null;
}

/** Whether a verdict of adult life retires a story of this origin: never a player's own. */
export function retiresForAdultLife(origin: string): boolean {
  return origin !== 'chatgpt';
}

/** Where the audit can find stories: every ready one but a story for two's side. */
const AUDITED_ORIGINS = ['seed', 'reborn', 'reddit', 'chatgpt'] as const;

export type AudienceOutcome =
  | 'fits'
  | 'adult_life'
  /** A ChatGPT story judged adult life: kept, only who "you" is recorded. */
  | 'adult_life_kept'
  | 'skipped'
  /** Its content doesn't read as a story: never sent to the model. */
  | 'unreadable'
  | 'failed';

export type AudienceJudged = {
  outcome: AudienceOutcome;
  youPronouns?: AudienceOutput['youPronouns'];
};

/** Backoff on the provider's 429s: waits before each retry of the same story. */
const BACKOFF_MS = [30_000, 60_000, 120_000];

export type JudgeDeps = {
  generator?: Generator;
  signal?: AbortSignal;
  dryRun?: boolean;
  /** How a backoff waits; a test passes one that doesn't. */
  sleep?: (ms: number) => Promise<void>;
};

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Judges one ready story not judged yet, and writes the verdict: retires a
 * pool story for adult life, and records who "you" is either way. Only over a
 * row still ready and unjudged, so two runs can't both write. Waits and tries
 * again on the provider's 429s. `dryRun` judges and writes nothing.
 */
export async function judgeTemplateAudience(
  templateId: string,
  deps: JudgeDeps = {}
): Promise<AudienceJudged> {
  const unjudged = and(
    eq(storyTemplates.id, templateId),
    eq(storyTemplates.status, 'ready'),
    isNull(storyTemplates.audienceCheckedAt)
  );
  const [row] = await db
    .select({ content: storyTemplates.content, origin: storyTemplates.origin })
    .from(storyTemplates)
    .where(unjudged);
  if (!row?.content) return { outcome: 'skipped' };
  // The looser shape reads both: a pool story's names are invented, a
  // ChatGPT story's given, and the audit reads only the words.
  const parsed = personalTemplateSchema.safeParse(row.content);
  if (!parsed.success) return { outcome: 'unreadable' };

  const sleep = deps.sleep ?? realSleep;
  let judged = await judge(parsed.data, deps);
  for (const wait of BACKOFF_MS) {
    if ('value' in judged || judged.failed.status !== 429) break;
    await sleep(wait);
    judged = await judge(parsed.data, deps);
  }
  if (!('value' in judged)) {
    console.warn(JSON.stringify({ event: 'story_audience_failed', templateId, ...judged.failed }));
    return { outcome: 'failed' };
  }
  const value = judged.value;
  const retire = value.verdict === 'adult_life' && retiresForAdultLife(row.origin);
  const outcome: AudienceOutcome =
    value.verdict === 'adult_life' ? (retire ? 'adult_life' : 'adult_life_kept') : 'fits';
  if (deps.dryRun) return { outcome, youPronouns: value.youPronouns };

  const now = new Date();
  await db
    .update(storyTemplates)
    .set(
      retire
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
      retired: retire,
      youPronouns: value.youPronouns,
    })
  );
  return { outcome, youPronouns: value.youPronouns };
}

/**
 * Ready stories not judged yet: oldest first, or at random for a sample (a
 * dry run with a limit, so it reads across the pool rather than its oldest).
 */
export async function audienceOwed(
  order: 'oldest' | 'sample' = 'oldest'
): Promise<{ id: string; origin: string }[]> {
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
    .orderBy(order === 'sample' ? sql`random()` : asc(storyTemplates.createdAt));
}

/** Concurrent judgments in the backfill: gentle on the provider. */
const LANES = 3;

/**
 * Judges every ready story not judged yet, up to `limit`, and returns counts
 * only: by outcome, adult life by origin, and who "you" is written as among
 * those kept. A dry run judges the same stories (a random sample of them, with
 * a limit) and writes nothing, so it says what a real run would retire. Safe
 * to run again: a judged story is never judged twice, and a failed one is
 * tried on the next run.
 */
export async function judgePoolAudience(
  deps: Omit<JudgeDeps, 'signal'> & { limit?: number } = {}
): Promise<Record<string, number>> {
  const owed = await audienceOwed(deps.dryRun && deps.limit ? 'sample' : 'oldest');
  const queue = owed.slice(0, deps.limit ?? owed.length);
  const result: Record<string, number> = {
    owed: owed.length,
    queued: queue.length,
    fits: 0,
    adult_life: 0,
    adult_life_kept: 0,
    unreadable: 0,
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
        const judged = await judgeTemplateAudience(next.id, deps);
        count(judged.outcome);
        if (judged.outcome === 'adult_life') count(`adult_life_${next.origin}`);
        if (judged.outcome === 'fits' || judged.outcome === 'adult_life_kept')
          count(`you_${judged.youPronouns ?? 'anyone'}`);
      }
    })
  );
  return result;
}

/**
 * `judge-pool-audience`'s arguments: `--dry-run`, and `--limit N` or
 * `--limit=N`. Null for anything else, so a typo stops it rather than
 * judging the whole pool.
 */
export function parseAudienceArgs(args: string[]): { dryRun: boolean; limit?: number } | null {
  let dryRun = false;
  let limit: number | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--limit' || arg.startsWith('--limit=')) {
      if (limit !== undefined) return null;
      const raw = arg === '--limit' ? args[++i] : arg.slice('--limit='.length);
      if (raw === undefined || !/^[1-9][0-9]*$/.test(raw)) return null;
      limit = Number(raw);
    } else return null;
  }
  return limit === undefined ? { dryRun } : { dryRun, limit };
}
