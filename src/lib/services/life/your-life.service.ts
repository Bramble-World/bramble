import { storiesOnly, type Reading } from './reading';
import { and, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  lifeStoryLines,
  playerLife,
  playerLifeChanges,
  storylineSessions,
  storylines,
  storyTurns,
  users,
} from '@/db/schema/tables';
import type { Executor } from '../executor';
import type { PublicUser } from '../users/users.types';
import * as userReader from '../users/users.reader';
import type { LifeStateRollout } from './life.service';
import { lifeScreenCovers, type LifeScreenRollout } from './your-people.service';
import { failureCode, names } from '@/lib/life/shown';
import { EPISODES_PER_STORY } from '../generation/story-phase';
import {
  applyStatSteps,
  clampStatStep,
  cleanLine,
  currentEpisode,
  driftedStats,
  favoursReconnect,
  moodWord,
  socialWord,
  STAT_MIDDLE,
  statsOnScreen,
  type LifeStats,
  type LifeStatsOnScreen,
  type MoodWord,
  type SocialWord,
} from '@/lib/life/your-life';

/**
 * "Your life" (unit 7 of the life build): the player's own mood and social
 * standing, and a line for each finished story, for the players `LIFE_SCREEN`
 * and `LIFE_STATE` both cover.
 *
 * - **Moved** by the consequence step, in the same call that moves standings
 *   (`consequence.life.you`), after the story's own consequences commit and in
 *   a transaction of its own (`recordLifeStats`). The beat never waits for it.
 * - **Drift** back toward the middle is worked out on read (`driftedStats`),
 *   from when they were last set. Nothing runs to move them.
 * - **Read** by the beat writer as one line of words (`youForBeat`), by the
 *   storyteller (`lifeStatsFor`), and shown to the player as cells and words
 *   (`yourLife`, `GET /api/v1/me/life`).
 * - **Timeline lines** are written with the ending page (`ending.summarise.life`)
 *   or by the one-off backfill (`your-life.backfill.ts`).
 *
 * Every read is the player's own rows. A failure is logged (ids and codes
 * only) and read as nothing: "your life" never costs a beat, a consequence or
 * an ending.
 */

// One switch for the life screens: "who's in your life?" (unit 5) and this.
export { lifeScreenCovers, type LifeScreenRollout };

/** `lifeScreenCovers`, reading whether the player is an admin. */
export async function hasYourLife(
  userId: string,
  rollout: LifeScreenRollout = env.LIFE_SCREEN,
  lifeState: LifeStateRollout = env.LIFE_STATE
): Promise<boolean> {
  if (rollout === 'off' || lifeState === 'off') return false;
  if (rollout === 'on' && lifeState === 'on') return true;
  return lifeScreenCovers(await userReader.isAdmin(userId), rollout, lifeState);
}

/**
 * The players both switches cover, as a predicate on `users` (live accounts
 * and guests), or null when nobody is. For the backfill.
 */
export function coveredByYourLife(
  rollout: LifeScreenRollout = env.LIFE_SCREEN,
  lifeState: LifeStateRollout = env.LIFE_STATE
) {
  if (rollout === 'off' || lifeState === 'off') return null;
  const live = isNull(users.deletedAt);
  return rollout === 'on' && lifeState === 'on' ? live : and(live, eq(users.role, 'admin'));
}

type StoredStats = LifeStats & { settledAt: Date };

/**
 * The stored scales, or null when none were ever settled: no row, or a row a
 * dealt life made for its four bars (`source: 'deal'`, `setStartingBars`),
 * whose mood and social are only placeholders. Such a player reads exactly as
 * one with no row, and is still owed the backfill's starting point.
 */
async function storedStats(userId: string, executor: Executor = db): Promise<StoredStats | null> {
  const [row] = await executor
    .select({ mood: playerLife.mood, social: playerLife.social, settledAt: playerLife.settledAt })
    .from(playerLife)
    .where(and(eq(playerLife.userId, userId), ne(playerLife.source, 'deal')))
    .limit(1);
  return row ?? null;
}

/** The player's scales as of `now`, drifted; null when nothing is recorded. */
export async function statsNow(userId: string, now = new Date()): Promise<LifeStats | null> {
  const row = await storedStats(userId);
  return row ? driftedStats(row, row.settledAt, now) : null;
}

/** What the storyteller reads of a player's life. */
export type LifeStatsForStoryteller = {
  /** 0–100, drifted to now. Server-side only: never returned to a client. */
  mood: number;
  social: number;
  moodWord: MoodWord;
  socialWord: SocialWord;
  /** Social standing is low: a reconnect story fits ("a bit on the outside" or below). */
  favoursReconnect: boolean;
};

/**
 * The storyteller's hook: a player's life as of now, or null when "your life"
 * doesn't cover them or it can't be read (logged). A covered player with
 * nothing recorded is at the middle of both. Never throws, so picking a story
 * never fails on it:
 *
 *   const reconnect = (await lifeStatsFor(userId))?.favoursReconnect ?? false;
 */
export async function lifeStatsFor(
  userId: string,
  deps: { now?: Date; rollout?: LifeScreenRollout; lifeState?: LifeStateRollout } = {}
): Promise<LifeStatsForStoryteller | null> {
  try {
    if (!(await hasYourLife(userId, deps.rollout, deps.lifeState))) return null;
    const stats = (await statsNow(userId, deps.now)) ?? { mood: STAT_MIDDLE, social: STAT_MIDDLE };
    return {
      ...stats,
      moodWord: moodWord(stats.mood),
      socialWord: socialWord(stats.social),
      favoursReconnect: favoursReconnect(stats),
    };
  } catch (error) {
    logYourLifeFailure('storyteller', error);
    return null;
  }
}

/**
 * What the beat writer is shown: the player's scales as of now, when "your
 * life" covers them and something is recorded. Undefined otherwise, or when
 * it can't be read (logged): never a reason not to write the beat.
 */
export async function youForBeat(
  userId: string,
  sessionId: string,
  isAdmin: boolean
): Promise<LifeStats | undefined> {
  try {
    if (!lifeScreenCovers(isAdmin)) return undefined;
    return (await statsNow(userId)) ?? undefined;
  } catch (error) {
    logYourLifeFailure('turn', error, { sessionId });
    return undefined;
  }
}

/**
 * What the consequence step is shown: the player's scales as of now (the
 * middle when nothing is recorded yet), or undefined when "your life" doesn't
 * cover them or it can't be read (logged).
 */
export async function youForConsequence(userId: string): Promise<LifeStats | undefined> {
  try {
    if (!(await hasYourLife(userId))) return undefined;
    return (await statsNow(userId)) ?? { mood: STAT_MIDDLE, social: STAT_MIDDLE };
  } catch (error) {
    logYourLifeFailure('consequence', error);
    return undefined;
  }
}

/**
 * Records how one decision moved the player's own scales. Applied to the
 * values as drifted to `now`, clamped (`applyStatSteps`), and logged with what
 * really moved. Nothing is written when nothing moves, so drift carries on
 * from the last real change. Safe to call once per decision: the caller only
 * calls it after winning the consequence claim. True when it recorded a change.
 */
export async function recordLifeStats(
  input: {
    userId: string;
    storylineId: string;
    sessionId: string;
    turnId: string;
    moodStep: number | null;
    socialStep: number | null;
  },
  now = new Date(),
  executor: typeof db = db
): Promise<boolean> {
  // Most decisions move neither: no row is made for them, so a player whose
  // scales never moved is still owed the backfill's starting point.
  if (clampStatStep(input.moodStep) === 0 && clampStatStep(input.socialStep) === 0) return false;
  return executor.transaction(async (tx) => {
    // The same lock a guest's claim into this account takes (`guests.claim.ts`).
    await lockPlayerLife(tx, input.userId);
    // Created at the middle, then locked, so two decisions settling at once
    // each apply their step to the other's result.
    await tx
      .insert(playerLife)
      .values({
        userId: input.userId,
        mood: STAT_MIDDLE,
        social: STAT_MIDDLE,
        settledAt: now,
        source: 'consequence',
      })
      .onConflictDoNothing({ target: playerLife.userId });
    const [current] = await tx
      .select()
      .from(playerLife)
      .where(eq(playerLife.userId, input.userId))
      .for('update');
    if (!current) return false;

    const { after, moved } = applyStatSteps(driftedStats(current, current.settledAt, now), {
      mood: input.moodStep,
      social: input.socialStep,
    });
    if (moved.mood === 0 && moved.social === 0) return false;

    await tx
      .update(playerLife)
      .set({ ...after, settledAt: now, source: 'consequence' })
      .where(eq(playerLife.id, current.id));
    await tx.insert(playerLifeChanges).values({
      userId: input.userId,
      storylineId: input.storylineId,
      sessionId: input.sessionId,
      turnId: input.turnId,
      moodDelta: moved.mood,
      socialDelta: moved.social,
      moodAfter: after.mood,
      socialAfter: after.social,
    });
    return true;
  });
}

/**
 * A transaction-long lock on one player's "your life" row, taken before it is
 * created or a guest's is moved onto it, so the two never race on the
 * one-row-per-player index.
 */
export async function lockPlayerLife(tx: Executor, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`player_life:${userId}`}))`);
}

/**
 * A finished story's timeline line, kept once: tidied (`cleanLine`), and
 * dropped when it names anyone in `unmet` (people in the story the player
 * never met). When none can be kept, the story is still marked as tried
 * (a row with no line), so the backfill never pays for it again. The first
 * row written for a playthrough stays. True when a line was kept.
 */
export async function recordStoryLine(
  input: {
    userId: string;
    sessionId: string;
    line: string | null;
    unmet: readonly string[];
    source: 'ending' | 'backfill';
  },
  executor: Executor = db
): Promise<boolean> {
  const line = lineFor(input.line, input.unmet);
  const written = await executor
    .insert(lifeStoryLines)
    .values({ userId: input.userId, sessionId: input.sessionId, line, source: input.source })
    .onConflictDoNothing({ target: lifeStoryLines.sessionId })
    .returning({ id: lifeStoryLines.id });
  return line !== null && written.length > 0;
}

/** A line as kept, or null when it's empty or names someone the player never met. */
export function lineFor(text: string | null, unmet: readonly string[]): string | null {
  const line = cleanLine(text);
  if (!line) return null;
  return unmet.some((name) => names(line, name)) ? null : line;
}

/** The life screen, as `GET /api/v1/me/life` returns it. */
export type YourLife = {
  stats: LifeStatsOnScreen;
  /**
   * The story the player is in now, or null between stories. `episode` and
   * `episodes` ("episode 3 of 4") only in a story told in episodes; null in
   * any other.
   */
  current: {
    sessionId: string;
    storylineId: string;
    title: string;
    episode: number | null;
    episodes: number | null;
  } | null;
  /** Finished stories, newest first. */
  timeline: Array<{
    sessionId: string;
    storylineId: string;
    title: string;
    /** How it went for the player ("you danced"), or null when none was written. */
    line: string | null;
    endedAt: Date;
  }>;
};

/** Finished stories the life screen lists, at most. */
export const TIMELINE_LIMIT = 50;

/**
 * The life screen for one player, or null for a guest, when "your life"
 * doesn't cover them, or when it can't be read (logged). Only ever their own rows: in a story for
 * two, the other player's stats and lines are never read.
 */
export async function yourLife(
  user: PublicUser,
  now = new Date(),
  reading: Reading = {}
): Promise<YourLife | null> {
  // Accounts only, as with "who's in your life?": the notebook is the desk's,
  // and a guest's scales wait for the account they sign up into.
  if (user.isGuest) return null;
  if (!lifeScreenCovers(user.role === 'admin')) return null;
  try {
    const [stored, sessions] = await Promise.all([
      storedStats(user.id),
      db
        .select({
          sessionId: storylineSessions.id,
          storylineId: storylineSessions.storylineId,
          title: storylines.title,
          endedAt: storylineSessions.endedAt,
          line: lifeStoryLines.line,
        })
        .from(storylineSessions)
        .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
        .leftJoin(lifeStoryLines, eq(lifeStoryLines.sessionId, storylineSessions.id))
        .where(
          and(
            eq(storylineSessions.userId, user.id),
            isNotNull(storylineSessions.endedAt),
            // Stories only, whoever reads: a finished life is a past life
            // (`pastLives`, life/ending.service.ts), never a story's row.
            isNull(storylineSessions.stage)
          )
        )
        .orderBy(desc(storylineSessions.endedAt))
        .limit(TIMELINE_LIMIT),
    ]);
    const latest = await latestSession(user.id, reading);

    const stats = stored
      ? driftedStats(stored, stored.settledAt, now)
      : { mood: STAT_MIDDLE, social: STAT_MIDDLE };
    // Which way each last moved: the latest change in the player's latest
    // playthrough (going or just ended), so an arrow never outlives it.
    const going = latest && latest.endedAt === null ? latest : null;
    const [lastChange, episode] = await Promise.all([
      latest ? latestChangeIn(user.id, latest.sessionId) : null,
      going?.episodic
        ? latestEpisodeIn(going.sessionId).then((latestEpisode) =>
            currentEpisode({ episodic: true, latestEpisode }, EPISODES_PER_STORY)
          )
        : null,
    ]);

    return {
      stats: statsOnScreen(stats, lastChange),
      current: going
        ? {
            sessionId: going.sessionId,
            storylineId: going.storylineId,
            title: going.title,
            episode: episode?.episode ?? null,
            episodes: episode?.episodes ?? null,
          }
        : null,
      timeline: sessions.map((s) => ({
        sessionId: s.sessionId,
        storylineId: s.storylineId,
        title: s.title,
        line: s.line,
        endedAt: s.endedAt!,
      })),
    };
  } catch (error) {
    logYourLifeFailure('read', error);
    return null;
  }
}

/** The player's most recently active session: the desk's story. */
async function latestSession(userId: string, reading: Reading = {}) {
  const [row] = await db
    .select({
      sessionId: storylineSessions.id,
      storylineId: storylineSessions.storylineId,
      title: storylines.title,
      endedAt: storylineSessions.endedAt,
      episodic: storylineSessions.episodic,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    // Never a season on the shelf, or one replaced or dropped (the season swap).
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt),
        storiesOnly(reading)
      )
    )
    .orderBy(desc(storylineSessions.lastActiveAt))
    .limit(1);
  return row ?? null;
}

/** The episode of a playthrough's latest written beat, or null before any. */
async function latestEpisodeIn(sessionId: string): Promise<number | null> {
  const [row] = await db
    .select({ episode: storyTurns.episode })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, sessionId), isNull(storyTurns.setAsideAt)))
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  return row?.episode ?? null;
}

async function latestChangeIn(
  userId: string,
  sessionId: string
): Promise<{ mood: number; social: number } | null> {
  const [row] = await db
    .select({ mood: playerLifeChanges.moodDelta, social: playerLifeChanges.socialDelta })
    .from(playerLifeChanges)
    .where(and(eq(playerLifeChanges.userId, userId), eq(playerLifeChanges.sessionId, sessionId)))
    .orderBy(desc(playerLifeChanges.createdAt), desc(playerLifeChanges.id))
    .limit(1);
  return row ?? null;
}

/**
 * "Your life" failed somewhere and was read or written as nothing. The stage,
 * the error's code and ids only: the error can echo a prompt, which holds the
 * story.
 */
export function logYourLifeFailure(
  stage: 'turn' | 'consequence' | 'ending' | 'read' | 'storyteller' | 'backfill',
  error: unknown,
  ids: { sessionId?: string; turnId?: string; userId?: string } = {}
): void {
  console.warn(
    JSON.stringify({ event: 'your_life_failed', stage, ...ids, as: failureCode(error) })
  );
}
