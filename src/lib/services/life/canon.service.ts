import { and, asc, eq, inArray, isNull, or, sql, type AnyColumn } from 'drizzle-orm';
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
  CANON_FACTS,
  canonAfter,
  EMPTY_CANON,
  isEmptyCanon,
  NO_ORIGINS,
  originsAfter,
  realLifeOverwrites,
  settledByRealLife,
  type CanonFact,
  type CanonOrigins,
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
 * Whether a storyline of this player's was made from what ChatGPT sent (the
 * player's real life), as SQL over a storyline id column: false for null.
 */
function fromRealLifeSql(userId: string, storylineId: AnyColumn) {
  return sql<boolean>`exists (
    select 1 from ${storylines}
    inner join ${storyTemplates} on ${storyTemplates.id} = ${storylines.templateId}
    where ${storylines.id} = ${storylineId}
      and ${storylines.userId} = ${userId}
      and ${storyTemplates.origin} = 'chatgpt'
  )`;
}

/**
 * The player's canon with their people by name, for a prompt; null when
 * nothing is recorded, the account is deleted, or the read failed (logged).
 * Never throws: a prompt without it says nothing is established.
 *
 * `forRealLife`: for a story made from what ChatGPT sent (the player's own
 * life), only the facts a story of that kind set (`CanonOrigins`), never
 * one from the first story, a pool story or the backfill, which are fiction
 * about them: the user's call, 2026-12-10, after a first story's partner was
 * written into every story from someone's real life.
 */
export async function readerCanon(
  userId: string,
  { forRealLife = false }: { forRealLife?: boolean } = {}
): Promise<ReaderCanon | null> {
  try {
    const [row] = await db
      .select({
        relationship: playerCanon.relationship,
        partnerPersonId: playerCanon.partnerPersonId,
        partnerName: persons.name,
        home: playerCanon.home,
        schoolOrWork: playerCanon.schoolOrWork,
        loveLifeReal: fromRealLifeSql(userId, playerCanon.loveLifeStorylineId),
        homeReal: fromRealLifeSql(userId, playerCanon.homeStorylineId),
        schoolOrWorkReal: fromRealLifeSql(userId, playerCanon.schoolOrWorkStorylineId),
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
      .where(
        and(
          eq(playerCanonHousehold.userId, userId),
          eq(persons.userId, userId),
          forRealLife ? fromRealLifeSql(userId, playerCanonHousehold.storylineId) : undefined
        )
      )
      .orderBy(asc(playerCanonHousehold.createdAt), asc(playerCanonHousehold.id));
    const loveLife = !forRealLife || row.loveLifeReal;
    const canon: ReaderCanon = {
      relationship: loveLife ? row.relationship : null,
      partner:
        loveLife && row.partnerPersonId && row.partnerName
          ? { personId: row.partnerPersonId, name: row.partnerName }
          : null,
      home: !forRealLife || row.homeReal ? row.home : null,
      schoolOrWork: !forRealLife || row.schoolOrWorkReal ? row.schoolOrWork : null,
      household,
    };
    // Nothing from real life yet: as if nothing were recorded.
    return forRealLife && isEmptyCanon(canon) ? null : canon;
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
  /** Which story set each fact (`CanonOrigins`). */
  origins: CanonOrigins;
  exists: boolean;
  backfilledAt: Date | null;
}> {
  const [row] = await executor
    .select()
    .from(playerCanon)
    .where(eq(playerCanon.userId, userId))
    .limit(1);
  if (!row) {
    return { canon: EMPTY_CANON, origins: NO_ORIGINS, exists: false, backfilledAt: null };
  }
  const household = await executor
    .select({
      personId: playerCanonHousehold.personId,
      role: playerCanonHousehold.role,
      storylineId: playerCanonHousehold.storylineId,
    })
    .from(playerCanonHousehold)
    .where(eq(playerCanonHousehold.userId, userId))
    .orderBy(asc(playerCanonHousehold.createdAt), asc(playerCanonHousehold.id));
  return {
    canon: {
      relationship: row.relationship,
      partnerPersonId: row.partnerPersonId,
      home: row.home,
      schoolOrWork: row.schoolOrWork,
      household: household.map(({ personId, role }) => ({ personId, role })),
    },
    origins: {
      loveLife: row.loveLifeStorylineId,
      home: row.homeStorylineId,
      schoolOrWork: row.schoolOrWorkStorylineId,
      household: Object.fromEntries(household.map((m) => [m.personId, m.storylineId])),
    },
    exists: true,
    backfilledAt: row.backfilledAt,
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
 *   Every fact it sets remembers that story (`CanonOrigins`). A decision
 *   that swaps the partner is believed only when the old one is in that
 *   cast. A story made from what ChatGPT sent (the player's real life)
 *   overwrites each fact the first time it settles it, whatever it said
 *   before (`canonAfter`'s `realLife`).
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
    const { canon: current, origins } = await storedCanon(input.userId, tx);
    const proposed = await ownPeopleOnly(tx, input.userId, input.proposed);
    const storylineId = input.storylineId ?? null;
    const isRealLife = storylineId !== null && (await fromRealLife(tx, input.userId, storylineId));
    const realLife = isRealLife ? realLifeOverwrites(origins, storylineId!) : [];
    const next = canonAfter(current, proposed, {
      castPersonIds: input.castPersonIds,
      realLife,
      realLifeKnown: isRealLife ? await realLifeFacts(tx, input.userId, origins) : [],
    });
    // What the player's real life settled, even where the canon already said
    // the same: from now on it's that story's, so a story from real life is told it.
    const settled = settledByRealLife(proposed, realLife);
    const after = next ?? current;
    const nextOrigins = originsAfter(current, after, origins, storylineId, settled);
    const householdOrigin = (o: CanonOrigins, personId: string) => o.household[personId] ?? null;
    const movesHouseholdOrigin = after.household.some(
      (m) => householdOrigin(nextOrigins, m.personId) !== householdOrigin(origins, m.personId)
    );
    const movesOrigin =
      nextOrigins.loveLife !== origins.loveLife ||
      nextOrigins.home !== origins.home ||
      nextOrigins.schoolOrWork !== origins.schoolOrWork ||
      movesHouseholdOrigin;
    // Nothing new: no row is made (most decisions establish nothing).
    if (!next && !input.backfilled && !movesOrigin) return false;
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
        loveLifeStorylineId: nextOrigins.loveLife,
        homeStorylineId: nextOrigins.home,
        schoolOrWorkStorylineId: nextOrigins.schoolOrWork,
        ...(input.backfilled ? { backfilledAt: sql`now()` } : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(playerCanon.userId, input.userId));

    // Who lives with them, and where each came from: written whenever either
    // changes, so a real-life story restating the same household takes it over.
    {
      const before = new Map(current.household.map((m) => [m.personId, m.role]));
      const kept = new Set(after.household.map((m) => m.personId));
      const gone = [...before.keys()].filter((id) => !kept.has(id));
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
      for (const member of after.household) {
        const origin = householdOrigin(nextOrigins, member.personId);
        if (
          before.get(member.personId) === member.role &&
          householdOrigin(origins, member.personId) === origin
        ) {
          continue;
        }
        await tx
          .insert(playerCanonHousehold)
          .values({
            userId: input.userId,
            personId: member.personId,
            role: member.role,
            storylineId: origin,
          })
          .onConflictDoUpdate({
            target: [playerCanonHousehold.userId, playerCanonHousehold.personId],
            set: { role: member.role, storylineId: origin, updatedAt: sql`now()` },
          });
      }
    }
    return next !== null;
  });
}

/**
 * Forgets what one story set about the reader, under the canon lock: every
 * fact it was the last to set, and anyone it put at home. For a first story
 * replaced for good by the player's own story at its break (`startAtBreak`):
 * its facts were about a story they'll never finish. `orUnknown` also forgets
 * the facts nothing recorded the story of: a player still in their first
 * story has no others, and facts from before 2026-12-10 recorded none.
 */
export async function forgetCanonFrom(
  tx: Executor,
  userId: string,
  storylineId: string,
  { orUnknown = false }: { orUnknown?: boolean } = {}
): Promise<void> {
  await lockPlayerCanon(tx, userId);
  const from = (column: AnyColumn) =>
    orUnknown ? or(eq(column, storylineId), isNull(column)) : eq(column, storylineId);
  await tx
    .update(playerCanon)
    .set({
      relationship: sql`case when ${from(playerCanon.loveLifeStorylineId)} then null else ${playerCanon.relationship} end`,
      partnerPersonId: sql`case when ${from(playerCanon.loveLifeStorylineId)} then null else ${playerCanon.partnerPersonId} end`,
      loveLifeStorylineId: sql`case when ${from(playerCanon.loveLifeStorylineId)} then null else ${playerCanon.loveLifeStorylineId} end`,
      home: sql`case when ${from(playerCanon.homeStorylineId)} then null else ${playerCanon.home} end`,
      homeStorylineId: sql`case when ${from(playerCanon.homeStorylineId)} then null else ${playerCanon.homeStorylineId} end`,
      schoolOrWork: sql`case when ${from(playerCanon.schoolOrWorkStorylineId)} then null else ${playerCanon.schoolOrWork} end`,
      schoolOrWorkStorylineId: sql`case when ${from(playerCanon.schoolOrWorkStorylineId)} then null else ${playerCanon.schoolOrWorkStorylineId} end`,
      updatedAt: sql`now()`,
    })
    .where(eq(playerCanon.userId, userId));
  await tx
    .delete(playerCanonHousehold)
    .where(and(eq(playerCanonHousehold.userId, userId), from(playerCanonHousehold.storylineId)));
}

/** The facts whose origin is one of the player's stories from real life (`origin: chatgpt`). */
async function realLifeFacts(
  tx: Executor,
  userId: string,
  origins: CanonOrigins
): Promise<CanonFact[]> {
  const ids = [
    ...new Set(CANON_FACTS.map((fact) => origins[fact]).filter((id): id is string => id !== null)),
  ];
  if (!ids.length) return [];
  const real = new Set(
    (
      await tx
        .select({ id: storylines.id })
        .from(storylines)
        .innerJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
        .where(
          and(
            eq(storylines.userId, userId),
            inArray(storylines.id, ids),
            eq(storyTemplates.origin, 'chatgpt')
          )
        )
    ).map((r) => r.id)
  );
  return CANON_FACTS.filter((fact) => origins[fact] !== null && real.has(origins[fact]!));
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
