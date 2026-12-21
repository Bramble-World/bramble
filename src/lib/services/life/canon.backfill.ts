import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  personRelationships,
  persons,
  playerCanon,
  storylineSessions,
  storylines,
  users,
} from '@/db/schema/tables';
import { getGenerator, type Generator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import {
  canonBackfillPrompt,
  type CanonBackfillStory,
} from '@/lib/ai/prompts/canon-backfill.prompt';
import { firstName } from '@/lib/life/shown';
import type { StoredEnding } from '@/lib/endings/ending';
import { logCanonFailure, recordCanon } from './canon.service';

/**
 * The reader's canon for players whose stories ended before it existed: one
 * model call per player (`canon.backfill`), reading their finished stories'
 * ending pages and the people they met in each, then written once as a
 * story's set-up is (`source: 'story'`: it only fills facts still unknown, so
 * anything the consequence step has established since stays). Run by hand
 * (`src/scripts/backfill-player-canon.ts`).
 *
 * - Every live player (the canon is for everyone), never a deleted account.
 * - One run at a time per player: a lease (a session advisory lock on its own
 *   connection) skips a player another run is backfilling.
 * - Idempotent: a player whose canon row has `backfilled_at` is never read
 *   again, and the mark is set in the same transaction as the facts.
 * - A failed call or write leaves nothing behind; a later run tries again.
 */

/** Finished stories read per player, newest first. */
export const CANON_BACKFILL_STORIES = 12;

/** One call's deadline: flex first (20 s), then the normal tier. */
const BACKFILL_DEADLINE_MS = 90_000;

/** Concurrent players in a run: gentle on the provider and the database. */
const LANES = 3;

type Owed = {
  userId: string;
  stories: CanonBackfillStory[];
  /** Each handle the model may answer with, to the person behind it. */
  people: Map<string, string>;
};

/** Live players with a finished story and no backfilled canon, in id order; only `only` when given. */
async function candidates(only?: readonly string[]): Promise<string[]> {
  if (only && !only.length) return [];
  const rows = await db
    .selectDistinct({ userId: storylineSessions.userId })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .leftJoin(playerCanon, eq(playerCanon.userId, storylineSessions.userId))
    .where(
      and(
        isNull(users.deletedAt),
        only ? inArray(storylineSessions.userId, [...only]) : undefined,
        isNotNull(storylineSessions.endedAt),
        isNotNull(storylineSessions.ending),
        // Never a life (the life game): stories only.
        isNull(storylineSessions.stage),
        isNull(playerCanon.backfilledAt)
      )
    )
    .orderBy(storylineSessions.userId);
  return rows.map((r) => r.userId);
}

/**
 * Runs `work` holding this player's backfill lease, or returns null when
 * another run holds it. A session advisory lock on a connection of its own,
 * held across the model call (no transaction stays open meanwhile) and let go
 * when it's done, whatever happens.
 */
async function withLease<T>(userId: string, work: () => Promise<T>): Promise<T | null> {
  const key = `player_canon_backfill:${userId}`;
  const client = await db.$client.connect();
  try {
    const { rows } = await client.query<{ got: boolean }>(
      'select pg_try_advisory_lock(hashtext($1)) as got',
      [key]
    );
    if (!rows[0]?.got) return null;
    try {
      return await work();
    } finally {
      await client.query('select pg_advisory_unlock(hashtext($1))', [key]);
    }
  } finally {
    client.release();
  }
}

/** What one player is owed, or null: already backfilled, or no finished story. */
export async function canonOwedFor(userId: string): Promise<Owed | null> {
  const [done] = await db
    .select({ at: playerCanon.backfilledAt })
    .from(playerCanon)
    .where(eq(playerCanon.userId, userId))
    .limit(1);
  if (done?.at) return null;

  const sessions = await db
    .select({
      storylineId: storylineSessions.storylineId,
      title: storylines.title,
      ending: storylineSessions.ending,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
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
    .limit(CANON_BACKFILL_STORIES);
  if (!sessions.length) return null;

  // Who was in each story, and what they are to the reader: only the people
  // the ending says the reader met (by first name), never the reader.
  const cast = await db
    .select({
      storylineId: characters.storylineId,
      personId: persons.id,
      name: persons.name,
    })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(
      and(
        inArray(
          characters.storylineId,
          sessions.map((s) => s.storylineId)
        ),
        eq(persons.userId, userId),
        eq(persons.isSelf, false)
      )
    );
  const [self] = await db
    .select({ id: persons.id })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)))
    .limit(1);
  const ids = [...new Set(cast.map((c) => c.personId))];
  const relations =
    self && ids.length
      ? await db
          .select({
            a: personRelationships.personAId,
            b: personRelationships.personBId,
            type: personRelationships.relationshipType,
          })
          .from(personRelationships)
          .where(
            and(
              eq(personRelationships.userId, userId),
              or(
                and(
                  eq(personRelationships.personAId, self.id),
                  inArray(personRelationships.personBId, ids)
                ),
                and(
                  eq(personRelationships.personBId, self.id),
                  inArray(personRelationships.personAId, ids)
                )
              )
            )
          )
      : [];
  const toYou = (personId: string) =>
    relations.find((r) => r.a === personId || r.b === personId)?.type ?? null;

  const keyOf = new Map<string, string>();
  const people = new Map<string, string>();
  const key = (personId: string) => {
    let found = keyOf.get(personId);
    if (!found) {
      found = `p${keyOf.size + 1}`;
      keyOf.set(personId, found);
      people.set(found, personId);
    }
    return found;
  };

  return {
    userId,
    people,
    stories: sessions.map((s) => {
      const ending = s.ending as StoredEnding;
      const met = new Set(ending.peopleMet.map((name) => firstName(name).toLowerCase()));
      return {
        title: s.title,
        endingTitle: ending.title,
        summary: ending.summary,
        choices: ending.keyChoices.map((c) => c.label),
        people: cast
          .filter(
            (c) => c.storylineId === s.storylineId && met.has(firstName(c.name).toLowerCase())
          )
          .map((c) => ({ key: key(c.personId), name: c.name, toYou: toYou(c.personId) })),
      };
    }),
  };
}

/**
 * Backfills one player: one call, then their canon written as a set-up
 * (only facts still unknown) and marked backfilled, together. Throws on a
 * failed call or write, having written nothing; logged by the caller.
 */
export async function backfillPlayerCanon(
  userId: string,
  deps: { generator?: Generator } = {}
): Promise<'written' | 'skipped'> {
  const done = await withLease(userId, () => backfillLeased(userId, deps));
  return done ?? 'skipped';
}

async function backfillLeased(
  userId: string,
  deps: { generator?: Generator }
): Promise<'written' | 'skipped'> {
  const owed = await canonOwedFor(userId);
  if (!owed) return 'skipped';

  const generator = deps.generator ?? getGenerator();
  const { value } = await withDeadline(
    (signal) => generator.run(canonBackfillPrompt, { stories: owed.stories }, { signal }),
    BACKFILL_DEADLINE_MS
  );
  const person = (handle: string | null) =>
    handle ? (owed.people.get(handle.trim().replace(/^\[|\]$/g, '')) ?? null) : null;

  await recordCanon({
    userId,
    backfilled: true,
    proposed: {
      source: 'story',
      relationship: value.relationship,
      partnerPersonId: person(value.partner),
      home: value.home,
      schoolOrWork: value.schoolOrWork,
      household: value.household.flatMap((m) => {
        const personId = person(m.person);
        return personId ? [{ personId, role: m.role }] : [];
      }),
    },
  });
  return 'written';
}

/**
 * Backfills every player owed a canon, up to `limit`. Counts only. A
 * dry run says how many are owed and makes no call.
 */
export async function backfillCanon(
  deps: {
    generator?: Generator;
    limit?: number;
    dryRun?: boolean;
    /** Only these players (tests, or a run for a few accounts). */
    userIds?: readonly string[];
  } = {}
): Promise<Record<string, number>> {
  const players = await candidates(deps.userIds);
  const queue = players.slice(0, deps.limit ?? players.length);
  const result = { owed: players.length, queued: queue.length, written: 0, skipped: 0, failed: 0 };
  if (deps.dryRun) return result;

  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const done = await backfillPlayerCanon(next, { generator: deps.generator });
          result[done] += 1;
        } catch (error) {
          // Nothing written for them; a later run tries again.
          logCanonFailure('backfill', error, { userId: next });
          result.failed += 1;
        }
      }
    })
  );
  return result;
}

/** Read-only, for tests and the inspection script: whether a player's canon has been backfilled. */
export async function canonBackfilled(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ done: sql<boolean>`${playerCanon.backfilledAt} is not null` })
    .from(playerCanon)
    .where(eq(playerCanon.userId, userId))
    .limit(1);
  return row?.done ?? false;
}
