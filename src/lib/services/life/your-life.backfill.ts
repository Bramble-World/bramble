import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  lifeStoryLines,
  persons,
  playerLife,
  storylineSessions,
  storylines,
  users,
} from '@/db/schema/tables';
import { getGenerator, type Generator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { lifeBackfillPrompt, type BackfillStory } from '@/lib/ai/prompts/life-backfill.prompt';
import { firstName } from '@/lib/life/shown';
import { MOOD_WORDS, SOCIAL_WORDS, startingValue } from '@/lib/life/your-life';
import type { StoredEnding } from '@/lib/endings/ending';
import type { LifeStateRollout } from './life.service';
import {
  coveredByYourLife,
  lineFor,
  logYourLifeFailure,
  type LifeScreenRollout,
} from './your-life.service';

/**
 * "Your life" for players whose stories ended before it existed: one model
 * call per player (`life.backfill`), reading their finished stories' ending
 * pages, to set where their mood and social standing start and a timeline
 * line for each story without one. Run by hand (`src/scripts/backfill-life.ts`).
 *
 * - Only players `LIFE_SCREEN` and `LIFE_STATE` both cover; off, nothing.
 * - Idempotent: a player with stats and every story in the window tried (a
 *   line kept, or none that could be)  *   is skipped without a call, and a second run writes nothing new.
 * - Never overwrites stats: they're inserted only when the player has none,
 *   so anything the consequence step has set stays.
 * - All or nothing per player: the lines and the stats are written in one
 *   transaction after the call, so a failure leaves nothing behind.
 */

/** Finished stories read per player, newest first. Older ones keep no line. */
export const BACKFILL_STORIES = 20;

/** One call's deadline. A few labels and two words. */
const BACKFILL_DEADLINE_MS = 60_000;

/** Concurrent players in a run: gentle on the provider and the database. */
const LANES = 3;

type Owed = {
  userId: string;
  needsStats: boolean;
  stories: Array<BackfillStory & { sessionId: string; unmet: string[] }>;
};

/** Covered players with at least one finished story whose ending page is written. */
async function candidates(rollout?: LifeScreenRollout, lifeState?: LifeStateRollout) {
  const covered = coveredByYourLife(rollout, lifeState);
  if (!covered) return [];
  const rows = await db
    .selectDistinct({ userId: storylineSessions.userId })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(
      and(
        covered,
        isNotNull(storylineSessions.endedAt),
        isNotNull(storylineSessions.ending),
        // Never a life (the life game): stories only.
        isNull(storylineSessions.stage)
      )
    )
    .orderBy(storylineSessions.userId);
  return rows.map((r) => r.userId);
}

/** What one player is owed, or null when they're owed nothing. */
export async function owedFor(userId: string): Promise<Owed | null> {
  const [stats, sessions] = await Promise.all([
    // A row a dealt life made for its four bars (`source: 'deal'`) has no
    // mood or social of its own yet: the starting point is still owed.
    db
      .select({ id: playerLife.id })
      .from(playerLife)
      .where(and(eq(playerLife.userId, userId), ne(playerLife.source, 'deal')))
      .limit(1),
    db
      .select({
        sessionId: storylineSessions.id,
        storylineId: storylineSessions.storylineId,
        title: storylines.title,
        ending: storylineSessions.ending,
        tried: lifeStoryLines.id,
      })
      .from(storylineSessions)
      .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
      .leftJoin(lifeStoryLines, eq(lifeStoryLines.sessionId, storylineSessions.id))
      .where(
        and(
          eq(storylineSessions.userId, userId),
          isNotNull(storylineSessions.endedAt),
          isNotNull(storylineSessions.ending),
          // Never a life (the life game): stories only.
          isNull(storylineSessions.stage)
        )
      )
      .orderBy(desc(storylineSessions.endedAt))
      .limit(BACKFILL_STORIES),
  ]);
  const needsStats = stats.length === 0;
  if (sessions.length === 0) return null;
  if (!needsStats && sessions.every((s) => s.tried !== null)) return null;

  // Whoever was in each story but never met, by first name: a line naming
  // them is dropped, as the life screen only shows what the player reached.
  const cast = await db
    .select({ storylineId: characters.storylineId, name: persons.name, isSelf: persons.isSelf })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(
      inArray(
        characters.storylineId,
        sessions.map((s) => s.storylineId)
      )
    );

  return {
    userId,
    needsStats,
    stories: sessions.map((s, i) => {
      const ending = s.ending as StoredEnding;
      const met = new Set(ending.peopleMet.map((name) => firstName(name).toLowerCase()));
      const unmet = [
        ...new Set(
          cast
            .filter((c) => c.storylineId === s.storylineId && !c.isSelf)
            .map((c) => firstName(c.name))
            .filter((name) => name && !met.has(name.toLowerCase()))
        ),
      ];
      return {
        key: `s${i + 1}`,
        sessionId: s.sessionId,
        title: s.title,
        endingTitle: ending.title,
        summary: ending.summary,
        choices: ending.keyChoices.map((c) => c.label),
        needsLine: s.tried === null,
        unmet,
      };
    }),
  };
}

export type BackfillOutcome = 'written' | 'skipped';

/**
 * Backfills one player: one call, then their lines and (only if they have
 * none) their stats, together. Throws on a failed call or write, having
 * written nothing; logged by the caller.
 */
export async function backfillPlayer(
  userId: string,
  deps: { generator?: Generator } = {}
): Promise<{ outcome: BackfillOutcome; lines: number; stats: boolean }> {
  const owed = await owedFor(userId);
  if (!owed) return { outcome: 'skipped', lines: 0, stats: false };

  const generator = deps.generator ?? getGenerator();
  const { value } = await withDeadline(
    (signal) =>
      generator.run(
        lifeBackfillPrompt,
        {
          stories: owed.stories.map((s) => ({
            key: s.key,
            title: s.title,
            endingTitle: s.endingTitle,
            summary: s.summary,
            choices: s.choices,
            needsLine: s.needsLine,
          })),
        },
        { signal }
      ),
    BACKFILL_DEADLINE_MS
  );

  // Every story that asked for a line gets a row, so it's never asked about
  // again: its line when one can be kept (once, never naming anyone the
  // player didn't meet in it), otherwise none.
  const answers = new Map<string, string>();
  for (const answer of value.lines) {
    const key = answer.story.trim();
    if (!answers.has(key)) answers.set(key, answer.line);
  }
  const rows = owed.stories
    .filter((s) => s.needsLine)
    .map((s) => ({ sessionId: s.sessionId, line: lineFor(answers.get(s.key) ?? null, s.unmet) }));

  return db.transaction(async (tx) => {
    let written = 0;
    if (rows.length) {
      const inserted = await tx
        .insert(lifeStoryLines)
        .values(rows.map((r) => ({ userId, ...r, source: 'backfill' as const })))
        .onConflictDoNothing({ target: lifeStoryLines.sessionId })
        .returning({ line: lifeStoryLines.line });
      written = inserted.filter((r) => r.line !== null).length;
    }
    // Never over stats already set (by a decision since, or an earlier run).
    const stats = await tx
      .insert(playerLife)
      .values({
        userId,
        mood: startingValue(value.mood, MOOD_WORDS),
        social: startingValue(value.social, SOCIAL_WORDS),
        source: 'backfill',
      })
      // Over nothing but a dealt life's placeholders: its four bars stay.
      .onConflictDoUpdate({
        target: playerLife.userId,
        set: {
          mood: startingValue(value.mood, MOOD_WORDS),
          social: startingValue(value.social, SOCIAL_WORDS),
          source: 'backfill',
          settledAt: sql`now()`,
        },
        setWhere: eq(playerLife.source, 'deal'),
      })
      .returning({ id: playerLife.id });
    const set = stats.length > 0;
    return {
      outcome: written > 0 || set ? ('written' as const) : ('skipped' as const),
      lines: written,
      stats: set,
    };
  });
}

/**
 * Backfills every covered player owed something, up to `limit`. Counts only.
 * A dry run says how many are owed and makes no call.
 */
export async function backfillLife(
  deps: {
    generator?: Generator;
    limit?: number;
    dryRun?: boolean;
    rollout?: LifeScreenRollout;
    lifeState?: LifeStateRollout;
  } = {}
): Promise<Record<string, number>> {
  const players = await candidates(deps.rollout, deps.lifeState);
  const owed: string[] = [];
  for (const userId of players) {
    if (await owedFor(userId)) owed.push(userId);
  }
  const queue = owed.slice(0, deps.limit ?? owed.length);
  const result = {
    owed: owed.length,
    queued: queue.length,
    written: 0,
    skipped: 0,
    failed: 0,
    lines: 0,
    stats: 0,
  };
  if (deps.dryRun) return result;

  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const done = await backfillPlayer(next, { generator: deps.generator });
          if (done.outcome === 'written') result.written += 1;
          else result.skipped += 1;
          result.lines += done.lines;
          if (done.stats) result.stats += 1;
        } catch (error) {
          // Nothing written for them; a later run tries again.
          logYourLifeFailure('backfill', error, { userId: next });
          result.failed += 1;
        }
      }
    })
  );
  return result;
}
