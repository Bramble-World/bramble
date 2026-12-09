import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  persons,
  playerCanon,
  playerCanonHousehold,
  storylines,
  storyTemplates,
  users,
} from '@/db/schema/tables';
import {
  canonAfter,
  EMPTY_CANON,
  type ProposedCanon,
  type ReaderCanon,
  type StoredCanon,
} from '@/lib/life/canon';
import { failureCode } from '@/lib/life/shown';
import type { Executor } from '../executor';

/**
 * The player's canon (`src/lib/life/canon.ts`): the facts about "you" that
 * hold in every story. Written by the consequence step, after the story's own
 * consequences commit, in a transaction of its own (`recordCanon`), and once by
 * the backfill; read into every prompt that writes "you" (`readerCanon`).
 *
 * For every player (the product owner's call, 2026-12-09: facts for
 * everyone, without the rest of the life layer): every consequence prompt
 * carries it, plain or life. Nothing here is logged but ids and codes: the
 * facts are story text about the player.
 */

/**
 * The player's canon with their people by name, for a prompt; null when
 * nothing is recorded, the account is deleted, or the read failed (logged).
 * Never throws: a prompt without it says nothing is established.
 */
export async function readerCanon(userId: string): Promise<ReaderCanon | null> {
  try {
    const [row] = await db
      .select({
        relationship: playerCanon.relationship,
        partnerPersonId: playerCanon.partnerPersonId,
        partnerName: persons.name,
        home: playerCanon.home,
        schoolOrWork: playerCanon.schoolOrWork,
      })
      .from(playerCanon)
      .innerJoin(users, eq(users.id, playerCanon.userId))
      .leftJoin(
        persons,
        and(eq(persons.id, playerCanon.partnerPersonId), eq(persons.userId, userId))
      )
      .where(and(eq(playerCanon.userId, userId), isNull(users.deletedAt)))
      .limit(1);
    if (!row) return null;
    const household = await db
      .select({
        personId: playerCanonHousehold.personId,
        name: persons.name,
        role: playerCanonHousehold.role,
      })
      .from(playerCanonHousehold)
      .innerJoin(persons, eq(persons.id, playerCanonHousehold.personId))
      .where(and(eq(playerCanonHousehold.userId, userId), eq(persons.userId, userId)))
      .orderBy(asc(playerCanonHousehold.createdAt), asc(playerCanonHousehold.id));
    return {
      relationship: row.relationship,
      partner:
        row.partnerPersonId && row.partnerName
          ? { personId: row.partnerPersonId, name: row.partnerName }
          : null,
      home: row.home,
      schoolOrWork: row.schoolOrWork,
      household,
    };
  } catch (error) {
    logCanonFailure('read', error, { userId });
    return null;
  }
}

/** The canon as stored, by person id; `EMPTY_CANON` when there's no row. Reads under the caller's executor. */
export async function storedCanon(
  userId: string,
  executor: Executor = db
): Promise<{
  canon: StoredCanon;
  exists: boolean;
  backfilledAt: Date | null;
  loveLifeStorylineId: string | null;
}> {
  const [row] = await executor
    .select()
    .from(playerCanon)
    .where(eq(playerCanon.userId, userId))
    .limit(1);
  if (!row) {
    return { canon: EMPTY_CANON, exists: false, backfilledAt: null, loveLifeStorylineId: null };
  }
  const household = await executor
    .select({ personId: playerCanonHousehold.personId, role: playerCanonHousehold.role })
    .from(playerCanonHousehold)
    .where(eq(playerCanonHousehold.userId, userId))
    .orderBy(asc(playerCanonHousehold.createdAt), asc(playerCanonHousehold.id));
  return {
    canon: {
      relationship: row.relationship,
      partnerPersonId: row.partnerPersonId,
      home: row.home,
      schoolOrWork: row.schoolOrWork,
      household,
    },
    exists: true,
    backfilledAt: row.backfilledAt,
    loveLifeStorylineId: row.loveLifeStorylineId,
  };
}

/**
 * Applies a proposal (`canonAfter`: a story's set-up fills only what's
 * unknown, a decision's change overwrites) in one transaction, under the
 * player's canon lock so two decisions settling at once queue. Only the
 * player's own non-self persons are kept as partner or household; anyone else
 * is dropped. Returns whether anything changed.
 *
 * - `storylineId` and `castPersonIds`: the story it came from and its people.
 *   A decision that swaps the partner is believed only when the old one is
 *   in that cast. A story made from what ChatGPT sent (the player's real
 *   life) overwrites the love life the first time it settles it, and is
 *   remembered as having done so (`love_life_storyline_id`).
 * - `backfilled` marks the row read by the backfill, in the same write.
 */
export async function recordCanon(
  input: {
    userId: string;
    proposed: ProposedCanon;
    storylineId?: string;
    castPersonIds?: readonly string[];
    backfilled?: boolean;
  },
  executor: typeof db = db
): Promise<boolean> {
  return executor.transaction(async (tx) => {
    // The player's canon lock, as a guest's claim into their account takes
    // it: two decisions settling at once queue, and neither races the move.
    await lockPlayerCanon(tx, input.userId);
    const { canon: current, loveLifeStorylineId } = await storedCanon(input.userId, tx);
    const proposed = await ownPeopleOnly(tx, input.userId, input.proposed);
    const realLife =
      input.storylineId !== undefined &&
      proposed.relationship !== null &&
      loveLifeStorylineId !== input.storylineId &&
      (await fromRealLife(tx, input.userId, input.storylineId));
    const next = canonAfter(current, proposed, {
      castPersonIds: input.castPersonIds,
      realLife,
    });
    // Nothing new: no row is made (most decisions establish nothing).
    if (!next && !input.backfilled && !realLife) return false;
    await tx
      .insert(playerCanon)
      .values({ userId: input.userId })
      .onConflictDoNothing({ target: playerCanon.userId });

    await tx
      .update(playerCanon)
      .set({
        ...(next
          ? {
              relationship: next.relationship,
              partnerPersonId: next.partnerPersonId,
              home: next.home,
              schoolOrWork: next.schoolOrWork,
            }
          : {}),
        ...(input.backfilled ? { backfilledAt: sql`now()` } : {}),
        // Once per story from real life: later facts from it only fill.
        ...(realLife ? { loveLifeStorylineId: input.storylineId } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(playerCanon.userId, input.userId));

    if (next) {
      const before = new Map(current.household.map((m) => [m.personId, m.role]));
      const after = new Map(next.household.map((m) => [m.personId, m.role]));
      const gone = [...before.keys()].filter((id) => !after.has(id));
      if (gone.length) {
        await tx
          .delete(playerCanonHousehold)
          .where(
            and(
              eq(playerCanonHousehold.userId, input.userId),
              inArray(playerCanonHousehold.personId, gone)
            )
          );
      }
      for (const member of next.household) {
        const role = before.get(member.personId);
        if (role === member.role) continue;
        await tx
          .insert(playerCanonHousehold)
          .values({ userId: input.userId, personId: member.personId, role: member.role })
          .onConflictDoUpdate({
            target: [playerCanonHousehold.userId, playerCanonHousehold.personId],
            set: { role: member.role, updatedAt: sql`now()` },
          });
      }
    }
    return next !== null;
  });
}

/** Whether a story of the player's was made from what ChatGPT sent (`personal.rewrite`). */
async function fromRealLife(tx: Executor, userId: string, storylineId: string): Promise<boolean> {
  const [row] = await tx
    .select({ origin: storyTemplates.origin })
    .from(storylines)
    .innerJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
    .where(and(eq(storylines.id, storylineId), eq(storylines.userId, userId)))
    .limit(1);
  return row?.origin === 'chatgpt';
}

/**
 * A proposal with only the player's own non-self persons in it (invariants.md
 * §3: a canon names nobody from another player's rows, and never the reader).
 */
async function ownPeopleOnly(
  tx: Executor,
  userId: string,
  proposed: ProposedCanon
): Promise<ProposedCanon> {
  const ids = [
    ...new Set(
      [proposed.partnerPersonId, ...proposed.household.map((m) => m.personId)].filter(
        (id): id is string => !!id
      )
    ),
  ];
  const own = ids.length
    ? new Set(
        (
          await tx
            .select({ id: persons.id })
            .from(persons)
            .where(
              and(eq(persons.userId, userId), eq(persons.isSelf, false), inArray(persons.id, ids))
            )
        ).map((p) => p.id)
      )
    : new Set<string>();
  return {
    ...proposed,
    partnerPersonId:
      proposed.partnerPersonId && own.has(proposed.partnerPersonId)
        ? proposed.partnerPersonId
        : null,
    household: proposed.household.filter((m) => own.has(m.personId)),
  };
}

/**
 * Serialises writes to one player's canon (a transaction-scoped advisory lock,
 * held until commit): the consequence step, the backfill and a guest's claim
 * into the account all take it first.
 */
export async function lockPlayerCanon(tx: Executor, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`player_canon:${userId}`}))`);
}

/** Ids and codes only: the error can echo the prompt or the facts. */
export function logCanonFailure(
  stage: 'read' | 'consequence' | 'backfill',
  error: unknown,
  ids: Record<string, string> = {}
): void {
  console.warn(
    JSON.stringify({ event: 'player_canon_failed', stage, ...ids, as: failureCode(error) })
  );
}
