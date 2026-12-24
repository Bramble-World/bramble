import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  eventParticipants,
  events,
  lifeDeals,
  personRelationships,
  persons,
  playerLife,
  playerLifeChanges,
  storylineSessions,
  storylines,
  users,
} from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { lifeDealPrompt } from '@/lib/ai/prompts/life-deal.prompt';
import { track } from '@/lib/analytics/analytics';
import { dealtIds, drawLife } from '@/lib/life/deal/draw';
import { newSeed } from '@/lib/life/deal/rng';
import {
  REROLLS_PER_DEAL,
  SheetUnusableError,
  readLifeSheet,
  sheetFrom,
  sheetText,
  type LifeSheet,
} from '@/lib/life/deal/sheet';
import { FIRST_STAGE, LIFE_DECISIONS, START_AGE } from '@/lib/life/stages';
import { STAT_MIDDLE, statMoved, type StatMoved } from '@/lib/life/your-life';
import type { Bar } from '@/lib/life/deal/types';
import { getSafetyCheck, type SafetyCheck } from '@/lib/onboarding/safety';
import {
  GenerationUnusableError,
  DealChangedError,
  LifeInProgressError,
  NoRerollsLeftError,
  NotFoundError,
} from '@/lib/utils/errors';
import { localDate } from '@/lib/utils/local-time';
import { redis } from '@/lib/redis/client';
import { Executor } from '../executor';
import { ensureSelfPerson } from '../persons/self';
import * as sessionWriter from '../sessions/sessions.writer';
import { lockPlayerLife } from './your-life.service';
import { twistRevealOf } from './twist-reveal.service';
import { readFacts } from '@/lib/life/play';
import { soFar } from '@/lib/life/so-far';
import { dealtStanding } from '@/lib/life/deal/dealt-age';
import { twistPlayTells } from '@/lib/life/twist-play-tells';

/**
 * Dealing a life (the life game, unit B1): a player is dealt a random life,
 * may re-roll it twice, and starts it.
 *
 * - **Dealt** by a seeded draw over hand-written ingredients
 *   (`src/lib/life/deal`), then one model call (`life.deal`) that writes the
 *   sheet around the draw. Every fact on the sheet is the draw's; the model
 *   only words it (`sheetFrom`).
 * - **Kept** on `life_deals` until it's started: one open deal per player.
 * - **Started** as a storyline with the sheet on it and one long session: the
 *   cast become the player's persons and the storyline's characters, the
 *   session gets its life clock, and the four bars are set from the sheet.
 *
 * Dealing and re-rolling are free: no battery, and nothing is spent. A guest
 * may do all three (onboarding deals a life before sign-up).
 *
 * Nothing here logs or sends to analytics a name, a town or a word of a
 * sheet: ids, the rarity tier and counts only.
 */

/** The model call's deadline: the player is on the reveal screen waiting for it. */
export const DEAL_DEADLINE_MS = 45_000;

/**
 * How many draws one deal may write before giving up: a writing that doesn't
 * cover its draw, gives its twist away where the player would read it, or
 * that the safety check flags, is thrown away and another life is drawn from
 * a new seed.
 */
export const DEAL_ATTEMPTS = 3;

export type DealDeps = {
  generator?: Generator;
  safety?: SafetyCheck;
  /** The seed for each draw, for tests. A fresh random one otherwise. */
  seed?: () => number;
  signal?: AbortSignal;
};

/** A player's open deal: the life on offer, and how many re-rolls are left. */
export type OpenDeal = {
  id: string;
  sheet: LifeSheet;
  rerollsUsed: number;
  rerollsLeft: number;
};

type Player = { id: string; isGuest: boolean };

/** The life a player is living: its session and storyline. Null when they have none. */
export async function lifeInProgress(
  userId: string,
  executor: Executor = db
): Promise<{ sessionId: string; storylineId: string } | null> {
  const [row] = await executor
    .select({ sessionId: storylineSessions.id, storylineId: storylines.id })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNotNull(storylines.lifeSheet),
        isNull(storylineSessions.endedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(desc(storylineSessions.createdAt))
    .limit(1);
  return row ?? null;
}

/** Whether this session is a life's (it has a life clock), read by primary key. */
export async function isLifeSession(sessionId: string, executor: Executor = db): Promise<boolean> {
  const [row] = await executor
    .select({ stage: storylineSessions.stage })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId))
    .limit(1);
  return row?.stage != null;
}

async function openDealRow(userId: string, executor: Executor = db) {
  const [row] = await executor
    .select()
    .from(lifeDeals)
    .where(and(eq(lifeDeals.userId, userId), isNull(lifeDeals.startedAt)))
    .limit(1);
  return row ?? null;
}

/**
 * The deal as the routes return it, or null when its sheet can't be read (a
 * shape this build doesn't know). An unreadable open deal is treated as no
 * deal at all, never as an error the player is stuck behind: it can't be
 * started or re-rolled (404), and asking for a deal replaces it.
 */
function asOpenDeal(row: { id: string; sheet: unknown; rerollsUsed: number }): OpenDeal | null {
  const sheet = readLifeSheet(row.sheet);
  if (!sheet) return null;
  return {
    id: row.id,
    sheet,
    rerollsUsed: row.rerollsUsed,
    rerollsLeft: Math.max(0, REROLLS_PER_DEAL - row.rerollsUsed),
  };
}

/** What the app says it was showing: the deal, and the re-rolls it had left. */
export type SeenDeal = { dealId: string; rerollsLeft: number };

/**
 * Whether the stored deal is the one the app was showing. A re-roll rewrites
 * the sheet under the same id and uses one re-roll, so the re-rolls left say
 * which sheet of the deal it was.
 */
function isAsSeen(row: { rerollsUsed: number }, seen: SeenDeal): boolean {
  return REROLLS_PER_DEAL - row.rerollsUsed === seen.rerollsLeft;
}

/**
 * What the next deal must not repeat: the hometown and the twist of the life
 * this player ended last (ingredient ids). Empty before any life has ended.
 * Never the same hometown or twist twice in a row, re-rolls included.
 */
export async function lastLifeDealt(
  userId: string,
  executor: Executor = db
): Promise<ReadonlySet<string>> {
  const [last] = await executor
    .select({ sheet: storylines.lifeSheet })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNotNull(storylineSessions.stage),
        isNotNull(storylineSessions.endedAt)
      )
    )
    .orderBy(desc(storylineSessions.endedAt))
    .limit(1);
  const sheet = readLifeSheet(last?.sheet);
  return new Set(sheet ? [sheet.hometown.id, sheet.twist.id] : []);
}

/**
 * Draws a life and has it written: one draw, one model call, the safety
 * check. Outside any transaction, as every model call is.
 *
 * A writing that doesn't cover its draw, or one the safety check flags, is
 * thrown away and another life is drawn, `DEAL_ATTEMPTS` in all; then
 * `GENERATION_UNUSABLE`. A provider failure or the deadline is not retried
 * here: it reaches the caller with its usual code, and nothing is kept.
 */
export async function dealSheet(
  avoid: ReadonlySet<string>,
  deps: DealDeps = {},
  /** Never dealt, whatever is left: the last life's hometown and twist (`lastLifeDealt`). */
  never: ReadonlySet<string> = new Set()
): Promise<{ sheet: LifeSheet; seed: number; dealt: string[] }> {
  const generator = deps.generator ?? getGenerator();
  const safety = deps.safety ?? getSafetyCheck();

  for (let attempt = 1; attempt <= DEAL_ATTEMPTS; attempt++) {
    const seed = (deps.seed ?? newSeed)();
    const draw = drawLife(seed, { avoid, never });
    // Held here too: a draw that could deal nothing else is thrown away
    // before it is written, never shown.
    if (never.has(draw.where.id) || never.has(draw.twist.id)) {
      logUnusable(attempt, 'repeat');
      continue;
    }
    const { value } = await withDeadline(
      (signal) => generator.run(lifeDealPrompt, { draw }, { signal }),
      DEAL_DEADLINE_MS,
      deps.signal
    );

    let sheet: LifeSheet;
    try {
      sheet = sheetFrom(draw, value);
    } catch (error) {
      if (!(error instanceof SheetUnusableError)) throw error;
      logUnusable(attempt, error.reason);
      continue;
    }
    if ((await safety(sheetText(sheet))).flagged) {
      logUnusable(attempt, 'flagged');
      continue;
    }
    return { sheet, seed: draw.seed, dealt: dealtIds(draw) };
  }
  throw new GenerationUnusableError('A life could not be dealt');
}

/**
 * How long one player's sheet-writing lock lives: every attempt `dealSheet`
 * may make at its deadline, and a margin for the safety check and the write.
 * A waiter waits no longer than this; a winner that crashed holding it frees
 * it by expiry.
 */
export const DEAL_LOCK_MS = DEAL_DEADLINE_MS * DEAL_ATTEMPTS + 10_000;

/** How often a request behind another's lock looks for the deal it is writing. */
const DEAL_WAIT_POLL_MS = 500;

/** How long taking the lock may take before Redis is treated as unavailable. */
const DEAL_LOCK_TIMEOUT_MS = 1_000;

const dealLockKey = (userId: string) => `life:deal:${userId}`;

/** Deletes the key only while it still holds this token: never a later winner's lock. */
const RELEASE_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/** Rejects after `ms`, so a Redis that hangs never holds up a deal. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Redis did not answer in time')), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * `held` with the token when this request may write the sheet, `taken` when
 * another request of this player's is writing one, `unavailable` when Redis
 * can't say (no client, an error, too slow).
 */
async function takeDealLock(
  userId: string
): Promise<{ state: 'held'; token: string } | { state: 'taken' | 'unavailable' }> {
  try {
    const token = randomUUID();
    const set = await within(
      redis('one sheet at a time per player needs it').set(
        dealLockKey(userId),
        token,
        'PX',
        DEAL_LOCK_MS,
        'NX'
      ),
      DEAL_LOCK_TIMEOUT_MS
    );
    return set === 'OK' ? { state: 'held', token } : { state: 'taken' };
  } catch {
    return { state: 'unavailable' };
  }
}

/** Whether another request still holds the lock; false when Redis can't say. */
async function dealLockTaken(userId: string): Promise<boolean> {
  try {
    const exists = await within(
      redis('one sheet at a time per player needs it').exists(dealLockKey(userId)),
      DEAL_LOCK_TIMEOUT_MS
    );
    return exists === 1;
  } catch {
    return false;
  }
}

async function releaseDealLock(userId: string, token: string): Promise<void> {
  try {
    await within(
      redis('one sheet at a time per player needs it').eval(
        RELEASE_SCRIPT,
        1,
        dealLockKey(userId),
        token
      ),
      DEAL_LOCK_TIMEOUT_MS
    );
  } catch {
    // Left to expire: the next request waits at most `DEAL_LOCK_MS`.
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One sheet at a time per player: only saves the model call, never decides
 * what is kept (the transaction and the guarded writes still do that).
 *
 * - The request that takes the lock (`SET NX` with a token) checks `settled`
 *   once more, then runs `write`, and lets go only of its own lock.
 * - One that finds it taken waits instead of paying: it looks at `settled`
 *   every `DEAL_WAIT_POLL_MS` and answers with what the other wrote. If the
 *   lock goes away with nothing settled (the writer failed), it tries to take
 *   it and write itself. After `DEAL_LOCK_MS` of waiting it writes regardless.
 * - Without Redis (no client, an error) it writes at once, as before.
 */
async function oneSheetAtATime<T>(
  userId: string,
  settled: () => Promise<T | null>,
  write: () => Promise<T>
): Promise<T> {
  const giveUpAt = Date.now() + DEAL_LOCK_MS;
  for (;;) {
    const lock = await takeDealLock(userId);
    if (lock.state === 'unavailable') return write();
    if (lock.state === 'held') {
      try {
        // Another request may have written it between our read and our lock.
        return (await settled()) ?? (await write());
      } finally {
        await releaseDealLock(userId, lock.token);
      }
    }
    while (Date.now() < giveUpAt) {
      await pause(DEAL_WAIT_POLL_MS);
      const done = await settled();
      if (done) return done;
      if (!(await dealLockTaken(userId))) break;
    }
    if (Date.now() >= giveUpAt) return write();
  }
}

/** A code and a count: never a word of what was written. */
function logUnusable(attempt: number, reason: string): void {
  console.warn(JSON.stringify({ event: 'life_deal_unusable', attempt, reason }));
}

/**
 * The player's row, locked for the rest of the transaction: every write of the
 * life game serialises on it (dealing, starting, and a guest's claim into this
 * account, `guests.claim.ts`), so "one life in progress, one open deal" is
 * checked and written by one of them at a time.
 *
 * `FOR NO KEY UPDATE`: it excludes the others here without blocking the
 * foreign-key checks of everything else that writes rows for this player.
 * Only ever taken on one's own row, except by the claim, which holds the
 * guest's row first and then the account's; nothing takes them the other way
 * round, so there is no deadlock.
 */
export async function lockPlayer(tx: Executor, userId: string): Promise<void> {
  const [row] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .for('no key update');
  if (!row) throw new NotFoundError('User', userId);
}

/**
 * The player's open deal, dealt now if they have none.
 *
 * A repeat is not an error: the reveal screen asks again after a lost
 * response and gets the same life, at no cost.
 *
 * Two requests at once write one sheet (`oneSheetAtATime`, a per-player Redis
 * lock): the second waits for the first's deal and returns it with `created:
 * false`, or deals itself if the first fails. Without Redis both may pay for
 * a sheet; either way, under the player's lock the second finds the first's
 * deal and returns it, so the player only ever sees one.
 *
 * Refused with `LIFE_IN_PROGRESS` while the player is living a life.
 */
export async function getOrCreateDeal(
  player: Player,
  deps: DealDeps = {}
): Promise<{ deal: OpenDeal; created: boolean }> {
  if (await lifeInProgress(player.id)) throw new LifeInProgressError();
  const open = await readableOpenDeal(player.id);
  if (open) return { deal: open, created: false };

  return oneSheetAtATime(
    player.id,
    async () => {
      const dealt = await readableOpenDeal(player.id);
      return dealt ? { deal: dealt, created: false } : null;
    },
    () => dealNow(player, deps)
  );
}

async function readableOpenDeal(userId: string): Promise<OpenDeal | null> {
  const row = await openDealRow(userId);
  return row ? asOpenDeal(row) : null;
}

/** Writes a sheet and keeps it as the open deal, unless one was kept meanwhile. */
async function dealNow(
  player: Player,
  deps: DealDeps
): Promise<{ deal: OpenDeal; created: boolean }> {
  const written = await dealSheet(new Set(), deps, await lastLifeDealt(player.id));

  const result = await db.transaction(async (tx) => {
    await lockPlayer(tx, player.id);
    if (await lifeInProgress(player.id, tx)) throw new LifeInProgressError();
    const raced = await openDealRow(player.id, tx);
    if (raced) {
      const deal = asOpenDeal(raced);
      if (deal) return { deal, created: false };
      // An open deal nobody can read: replaced, so the player is never stuck
      // behind it. The id and nothing of the sheet.
      console.warn(JSON.stringify({ event: 'life_deal_unreadable', dealId: raced.id }));
      await tx.delete(lifeDeals).where(eq(lifeDeals.id, raced.id));
    }
    const [row] = await tx
      .insert(lifeDeals)
      .values({
        userId: player.id,
        sheet: written.sheet,
        seed: written.seed,
        seen: written.dealt,
      })
      .returning();
    return {
      deal: {
        id: row.id,
        sheet: written.sheet,
        rerollsUsed: 0,
        rerollsLeft: REROLLS_PER_DEAL,
      } satisfies OpenDeal,
      created: true,
    };
  });

  if (result.created) {
    await track(player.id, {
      name: 'life_dealt',
      properties: { rarity: result.deal.sheet.rarity, rerolls_used: 0, guest: player.isGuest },
    });
  }
  return result;
}

/**
 * Deals the open deal again: a new life in its place, never repeating an
 * ingredient or the name already shown in this deal while others are left.
 *
 * `seen` is the deal the app was showing: a re-roll is of that sheet, so one
 * that has been replaced since is refused with `DEAL_CHANGED` instead of
 * spending another re-roll on a life the player never saw.
 *
 * `REROLLS_PER_DEAL` per deal, then `NO_REROLLS_LEFT`; 404 with no open deal
 * of that id. A double tap uses one re-roll, not two, and writes one sheet:
 * the second waits behind the first's Redis lock (`oneSheetAtATime`) and is
 * answered with the life the first dealt, which is the re-roll of the sheet
 * it was looking at. Without Redis both write a sheet, and the write, guarded
 * on the count that was read, still keeps only one.
 */
export async function rerollDeal(
  player: Player,
  seen: SeenDeal,
  deps: DealDeps = {}
): Promise<OpenDeal> {
  const current = await openDealRow(player.id);
  if (!current || current.id !== seen.dealId || !asOpenDeal(current)) {
    throw new NotFoundError('Deal', seen.dealId);
  }
  if (!isAsSeen(current, seen)) throw new DealChangedError();
  if (current.rerollsUsed >= REROLLS_PER_DEAL) throw new NoRerollsLeftError();

  return oneSheetAtATime(
    player.id,
    () => rerolledSince(player.id, current),
    () => rerollNow(player, current, deps)
  );
}

/**
 * Null while the deal is as it was read; once another re-roll has changed it,
 * what the loser of a double tap is answered with: the life one re-roll on
 * (the re-roll of the sheet it saw), `DEAL_CHANGED` if more than one landed,
 * 404 if it was started or replaced meanwhile.
 */
async function rerolledSince(
  userId: string,
  current: { id: string; rerollsUsed: number }
): Promise<OpenDeal | null> {
  const now = await openDealRow(userId);
  if (now && now.id === current.id && now.rerollsUsed === current.rerollsUsed) return null;
  const standing = now && now.id === current.id ? asOpenDeal(now) : null;
  if (!standing) throw new NotFoundError('Deal', current.id);
  if (standing.rerollsUsed !== current.rerollsUsed + 1) throw new DealChangedError();
  return standing;
}

async function rerollNow(
  player: Player,
  current: typeof lifeDeals.$inferSelect,
  deps: DealDeps
): Promise<OpenDeal> {
  const written = await dealSheet(new Set(current.seen), deps, await lastLifeDealt(player.id));

  const [updated] = await db
    .update(lifeDeals)
    .set({
      sheet: written.sheet,
      seed: written.seed,
      seen: [...new Set([...current.seen, ...written.dealt])],
      rerollsUsed: current.rerollsUsed + 1,
    })
    .where(
      and(
        eq(lifeDeals.id, current.id),
        eq(lifeDeals.rerollsUsed, current.rerollsUsed),
        isNull(lifeDeals.startedAt)
      )
    )
    .returning();

  if (!updated) {
    // Another re-roll of the same sheet got there first: its life is the
    // answer. Started meanwhile, there is no open deal left to re-roll.
    const standing = await rerolledSince(player.id, current);
    if (!standing) throw new DealChangedError();
    return standing;
  }

  const deal: OpenDeal = {
    id: updated.id,
    sheet: written.sheet,
    rerollsUsed: updated.rerollsUsed,
    rerollsLeft: Math.max(0, REROLLS_PER_DEAL - updated.rerollsUsed),
  };
  await track(player.id, {
    name: 'life_rerolled',
    properties: {
      rarity: deal.sheet.rarity,
      rerolls_used: deal.rerollsUsed,
      guest: player.isGuest,
    },
  });
  return deal;
}

export type StartedLife = {
  sessionId: string;
  storylineId: string;
  /** False when this deal had already been started and its life is returned again. */
  created: boolean;
};

/**
 * Starts the life on a deal: the storyline with its sheet, one session with
 * its life clock, the cast as the player's persons and the storyline's
 * characters, and the four bars set from the sheet. One transaction, under
 * the player's lock: half a life would read as perfectly valid rows.
 *
 * - The deal is named with the re-rolls it had left when it was shown
 *   (`seen`), which is which sheet of the deal it was: a re-roll that landed
 *   meanwhile makes this `DEAL_CHANGED`, so the life started is always the one
 *   the player was looking at. Checked under the deal's row lock, which a
 *   re-roll's write also needs, so the two can't interleave.
 * - **A repeat is answered, not refused**: a deal already started returns the
 *   life it started (a lost response is retried safely).
 * - `LIFE_IN_PROGRESS` when the player is living another life; 404 for a
 *   deal that isn't theirs or isn't there.
 *
 * `timeZone` is the player's, when known: the life starts on today's date
 * there (UTC otherwise), and its clock runs forward from it.
 */
export async function startLife(
  player: Player,
  seen: SeenDeal,
  options: { timeZone?: string | null; now?: Date } = {}
): Promise<StartedLife> {
  const now = options.now ?? new Date();

  const result = await db.transaction(async (tx) => {
    await lockPlayer(tx, player.id);

    const { dealId } = seen;
    const [deal] = await tx
      .select()
      .from(lifeDeals)
      .where(and(eq(lifeDeals.id, dealId), eq(lifeDeals.userId, player.id)))
      .for('update');
    if (!deal) throw new NotFoundError('Deal', dealId);

    const living = await lifeInProgress(player.id, tx);
    if (deal.startedAt) {
      // Started already: the same life again, while it is still being lived.
      if (living && living.storylineId === deal.storylineId) {
        return { ...living, created: false, sheet: null, rerollsUsed: deal.rerollsUsed };
      }
      throw new NotFoundError('Deal', dealId);
    }
    if (living) throw new LifeInProgressError();

    const sheet = readLifeSheet(deal.sheet);
    // Unreadable is absent: asking for a deal again replaces it.
    if (!sheet) throw new NotFoundError('Deal', dealId);
    if (!isAsSeen(deal, seen)) throw new DealChangedError();

    const started = await writeLife(
      tx,
      player.id,
      sheet,
      localDate(now, options.timeZone ?? 'UTC')
    );
    await tx
      .update(lifeDeals)
      .set({ startedAt: now, storylineId: started.storylineId })
      .where(eq(lifeDeals.id, deal.id));
    return { ...started, created: true, sheet, rerollsUsed: deal.rerollsUsed };
  });

  if (result.created && result.sheet) {
    // After the commit, so a rolled-back life is never counted.
    await track(player.id, {
      name: 'life_started',
      properties: {
        rarity: result.sheet.rarity,
        rerolls_used: result.rerollsUsed,
        guest: player.isGuest,
      },
    });
  }
  return {
    sessionId: result.sessionId,
    storylineId: result.storylineId,
    created: result.created,
  };
}

/** The rows of a new life, inside the caller's transaction. */
async function writeLife(
  tx: Executor,
  userId: string,
  sheet: LifeSheet,
  today: string
): Promise<{ sessionId: string; storylineId: string }> {
  const self = await ensureSelfPerson(tx, userId);
  const town = `${sheet.hometown.city}, ${sheet.hometown.state}`;

  const [storyline] = await tx
    .insert(storylines)
    .values({
      userId,
      title: sheet.title,
      // Where the story plays, as every story written by the server says it.
      sourceSurface: 'imessage',
      setting: town,
      // Ready at once: the sheet is the whole set-up, and nothing is extracted.
      status: 'ready',
      // A life's length, not a story's: its stages decide when it ends (B3).
      targetBeats: LIFE_DECISIONS,
      lifeSheet: sheet,
    })
    .returning({ id: storylines.id });

  // "You" in this life: the player's own person, cast as the dealt character.
  // The character's name, gender and pronouns stay on the sheet; the player's
  // own person is not renamed or re-gendered by a life they were dealt.
  const [protagonist] = await tx
    .insert(characters)
    .values({
      storylineId: storyline.id,
      personId: self.id,
      role: 'protagonist',
      description: sheet.premise,
    })
    .returning({ id: characters.id });

  // The starting cast: new people of this player's, each with what they are
  // to "you", cast in this life. A life is its own world, so nobody from an
  // earlier story is reused by name.
  const castIds: string[] = [];
  for (const member of sheet.cast) {
    const [person] = await tx
      .insert(persons)
      .values({ userId, name: member.name, pronouns: member.pronouns })
      .returning({ id: persons.id });
    const [a, b] = [self.id, person.id].sort();
    await tx.insert(personRelationships).values({
      userId,
      personAId: a,
      personBId: b,
      relationshipType: member.relationship,
    });
    const [character] = await tx
      .insert(characters)
      .values({
        storylineId: storyline.id,
        personId: person.id,
        role: member.relationship === 'rival' ? 'antagonist' : 'supporting',
        description: member.description,
        // What kind of person they are and how old, from the deal's own words
        // (`dealtStanding`): what the romance rules read.
        lifeKind: dealtStanding(sheet.family.id, member.relationship).kind,
        bornAtAge: dealtStanding(sheet.family.id, member.relationship).bornAtAge,
      })
      .returning({ id: characters.id });
    castIds.push(character.id);
  }

  // One beat of canon to start from, as a scripted opening has: who you are at
  // 16, with everyone in the starting cast in it, which is what makes them
  // people you have met. Unscored, so the life is not offered as a "moment" on
  // the story game's world screen.
  const [opening] = await tx
    .insert(events)
    .values({
      storylineId: storyline.id,
      narrativeOrder: 1000,
      origin: 'extracted',
      title: 'Where your life starts',
      description: sheet.premise,
    })
    .returning({ id: events.id, narrativeOrder: events.narrativeOrder });
  await tx
    .insert(eventParticipants)
    .values(
      [protagonist.id, ...castIds].map((characterId) => ({ eventId: opening.id, characterId }))
    );

  const session = await sessionWriter.insertSession(tx, userId, storyline.id, opening.id);
  await sessionWriter.raisePlayheadTo(tx, session.id, opening.narrativeOrder);
  // The life clock: 16, the first stage, today.
  await tx
    .update(storylineSessions)
    .set({ age: START_AGE, stage: FIRST_STAGE, lifeDate: today, lifeStartedOn: today })
    .where(eq(storylineSessions.id, session.id));

  await setStartingBars(tx, userId, sheet.bars);

  return { sessionId: session.id, storylineId: storyline.id };
}

/**
 * The four bars, set from the sheet: a new life starts from what was dealt,
 * whatever the last one ended on. Under the "your life" lock, as every write
 * to the one-row-per-player table is.
 *
 * `mood` and `social`, the story game's two scales, are left exactly as they
 * are for a player who has them. One who has no row gets one whose `source`
 * is `deal`: the columns can't be null, so they hold the middle, but a `deal`
 * row means **mood and social were never settled**. "Your life" reads it as
 * no stats at all (`storedStats`), and its backfill still owes and sets the
 * real ones (`your-life.backfill.ts`), exactly as for a player with no row.
 */
async function setStartingBars(tx: Executor, userId: string, bars: LifeSheet['bars']) {
  await lockPlayerLife(tx, userId);
  await tx
    .insert(playerLife)
    .values({ userId, mood: STAT_MIDDLE, social: STAT_MIDDLE, source: 'deal', ...bars })
    .onConflictDoUpdate({
      target: playerLife.userId,
      set: {
        happiness: bars.happiness,
        health: bars.health,
        money: bars.money,
        reputation: bars.reputation,
        updatedAt: sql`now()`,
      },
    });
}

/** A life as its routes return it: the sheet, the clock and the four bars. */
export type Life = {
  storylineId: string;
  sessionId: string;
  sheet: LifeSheet;
  age: number;
  stage: number;
  /** The date it is in the life, `YYYY-MM-DD`. */
  date: string;
  /** The bars as they stand now, each 0–100. */
  bars: LifeSheet['bars'];
};

/** The player's life on this session, or null when it isn't a life (or isn't theirs). */
export async function lifeOf(userId: string, sessionId: string): Promise<Life | null> {
  const [row] = await db
    .select({
      storylineId: storylines.id,
      sheet: storylines.lifeSheet,
      age: storylineSessions.age,
      stage: storylineSessions.stage,
      date: storylineSessions.lifeDate,
      happiness: playerLife.happiness,
      health: playerLife.health,
      money: playerLife.money,
      reputation: playerLife.reputation,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .leftJoin(playerLife, eq(playerLife.userId, storylineSessions.userId))
    .where(and(eq(storylineSessions.id, sessionId), eq(storylineSessions.userId, userId)))
    .limit(1);
  const sheet = row ? readLifeSheet(row.sheet) : null;
  if (!row || !sheet || row.age === null || row.stage === null || row.date === null) return null;
  return {
    storylineId: row.storylineId,
    sessionId,
    sheet,
    age: row.age,
    stage: row.stage,
    date: row.date,
    bars: {
      happiness: row.happiness ?? sheet.bars.happiness,
      health: row.health ?? sheet.bars.health,
      money: row.money ?? sheet.bars.money,
      reputation: row.reputation ?? sheet.bars.reputation,
    },
  };
}

/** A life as it stands, with which way each bar's latest change in it went. */
export type LifeNow = Life & {
  moved: Record<Bar, StatMoved>;
  /** Whether the twist has been revealed in play (`twist_revealed_at`). */
  twistRevealed: boolean;
  /** The beat it came out on (`twistRevealOf`); null while it is sealed. */
  twistReveal?: { revealedAtAge: number; line: string | null } | null;
  /** "So far" (`so-far.ts`): the newest facts of the life as lines, oldest first. */
  soFar?: string[];
};

/**
 * The life this player is in, as it stands now, or null when they are in
 * none: what `GET /api/v1/me/life` and `/world` tell an app that plays lives.
 * A guest's too. Each bar's `moved` is the latest change this life made to it
 * (never by how much), null before any.
 */
export async function lifeNow(userId: string): Promise<LifeNow | null> {
  const going = await lifeInProgress(userId);
  if (!going) return null;
  const life = await lifeOf(userId, going.sessionId);
  if (!life) return null;
  const changes = await db
    .select({
      happiness: playerLifeChanges.happinessDelta,
      health: playerLifeChanges.healthDelta,
      money: playerLifeChanges.moneyDelta,
      reputation: playerLifeChanges.reputationDelta,
    })
    .from(playerLifeChanges)
    .where(
      and(eq(playerLifeChanges.userId, userId), eq(playerLifeChanges.sessionId, going.sessionId))
    )
    .orderBy(desc(playerLifeChanges.createdAt), desc(playerLifeChanges.id))
    .limit(MOVED_LOOKBACK);
  const latest = (bar: Bar) => changes.find((change) => (change[bar] ?? 0) !== 0)?.[bar];
  const [session] = await db
    .select({
      revealedAt: storylineSessions.twistRevealedAt,
      facts: storylineSessions.lifeFacts,
    })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, going.sessionId));
  const reveal = session?.revealedAt != null ? await twistRevealOf(db, going.sessionId) : null;
  return {
    ...life,
    twistRevealed: session?.revealedAt != null,
    twistReveal: reveal ? { revealedAtAge: reveal.revealedAtAge, line: reveal.line } : null,
    // While the twist is sealed, a fact that says it is left out.
    soFar: soFar(readFacts(session?.facts), {
      sealed: session?.revealedAt != null ? [] : twistPlayTells(life.sheet),
    }),
    moved: {
      happiness: statMoved(latest('happiness')),
      health: statMoved(latest('health')),
      money: statMoved(latest('money')),
      reputation: statMoved(latest('reputation')),
    },
  };
}

/** How many of a life's latest changes are read for which way a bar last moved. */
const MOVED_LOOKBACK = 20;
