import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  sql,
} from 'drizzle-orm';
import { db } from '@/index';
import {
  persons,
  storylines,
  storylineSessions,
  storyTurns,
  turnChoices,
  users,
} from '@/db/schema/tables';
import {
  resolveSurfacesIndexed,
  surfacePersonIds,
  type ResolvedSurface,
  type StoredTurnSurface,
  type SurfacePerson,
} from '@/lib/surfaces';
import { Executor } from '../executor';
import { readAct, type ChoiceAct } from '@/lib/phone/acts';
import { PublicSession, TurnWithChoices } from './sessions.types';
import { lifeResult, readOutcome } from '@/lib/life/play';
import { outcomePersonIds } from '@/lib/life/play';
import { twistReveals } from '../life/twist-reveal.service';

/** How every turn read loads what travels with it. */
const turnWith = {
  choices: { orderBy: { orderIndex: 'asc' } },
  surfaces: { orderBy: { position: 'asc' } },
} as const;

/**
 * Swaps each turn's stored surfaces for resolved ones.
 *
 * Surfaces store people as ids, so a rename reaches old turns too; this is
 * where the names are looked up, in one query for however many turns. Views
 * cannot do it — they never touch the database — so a turn leaves the reader
 * already resolved. Rows that cannot be read are dropped, never thrown.
 */
export async function resolveTurnSurfaces<
  T extends { surfaces: StoredTurnSurface[]; choices?: Array<{ act?: unknown }> },
>(tx: Executor, turns: T[]): Promise<Array<ResolvedTurn<T>>> {
  const ids = surfacePersonIds(turns.flatMap((turn) => turn.surfaces));
  const people = new Map<string, SurfacePerson>();
  if (ids.length) {
    const rows = await tx
      .select({ id: persons.id, name: persons.name, isSelf: persons.isSelf })
      .from(persons)
      .where(inArray(persons.id, ids));
    for (const person of rows) people.set(person.id, person);
  }
  const resolved = turns.map((turn) => {
    const { surfaces, indexOf } = resolveSurfacesIndexed(turn.surfaces, people);
    // A choice's act points at its surface by stored position: read it against
    // the surfaces that resolved, or not at all (`readAct`).
    const choices = turn.choices?.map((choice) => ({
      ...choice,
      act: readAct(choice.act, indexOf, surfaces),
    }));
    return { ...turn, surfaces, ...(choices ? { choices } : {}) } as ResolvedTurn<T>;
  });
  return withLifeResults(tx, resolved);
}

/**
 * Gives each of a life's beats what came of the choice answered just before
 * it (`PublicTurn.result`, the life game): that beat's stored outcome, as the
 * app is told it. A story's turns are returned as they are, with no query:
 * only a life's beat carries an `age`.
 *
 * Read from what is stored, so a beat read again says the same thing. Null on
 * a life's first beat and until that choice's consequences are in.
 */
async function withLifeResults<T>(tx: Executor, turns: T[]): Promise<T[]> {
  type LifeTurn = { sessionId: string; turnOrder: number; age: number };
  const isLifeTurn = (turn: unknown): turn is LifeTurn =>
    typeof (turn as LifeTurn).age === 'number' &&
    typeof (turn as LifeTurn).sessionId === 'string' &&
    typeof (turn as LifeTurn).turnOrder === 'number';
  const lifeTurns = (turns as unknown[]).filter(isLifeTurn);
  if (lifeTurns.length === 0) return turns;

  const outcomes = await tx
    .select({
      sessionId: storyTurns.sessionId,
      turnOrder: storyTurns.turnOrder,
      outcome: storyTurns.outcome,
    })
    .from(storyTurns)
    .where(
      and(
        inArray(storyTurns.sessionId, [...new Set(lifeTurns.map((turn) => turn.sessionId))]),
        isNotNull(storyTurns.selectedChoiceId),
        isNull(storyTurns.setAsideAt)
      )
    )
    .orderBy(asc(storyTurns.turnOrder));
  const read = outcomes.map((row) => ({ ...row, outcome: readOutcome(row.outcome) }));
  // Everyone an outcome names: moved, joined, drifted, a new partner or an
  // ex, and whoever died.
  const personIds = [
    ...new Set(read.flatMap((row) => (row.outcome ? outcomePersonIds(row.outcome) : []))),
  ];
  const people = new Map<string, SurfacePerson>();
  if (personIds.length) {
    const rows = await tx
      .select({ id: persons.id, name: persons.name, isSelf: persons.isSelf })
      .from(persons)
      .where(inArray(persons.id, personIds));
    for (const person of rows) people.set(person.id, person);
  }
  // Unit B2c: the beat each life's twist came out on.
  const reveals = await twistReveals(tx, [...new Set(lifeTurns.map((turn) => turn.sessionId))]);
  return turns.map((turn) => {
    if (!isLifeTurn(turn)) return turn;
    // The answered beat just before this one, whatever it came to.
    const { sessionId, turnOrder } = turn;
    const before = read.findLast((row) => row.sessionId === sessionId && row.turnOrder < turnOrder);
    const revealed = reveals.get(sessionId)?.turnId === (turn as { id?: string }).id;
    return {
      ...turn,
      result: before?.outcome ? lifeResult(before.outcome, people) : null,
      ...(revealed ? { revealsTwist: true as const } : {}),
    };
  });
}

/** These turns, with what travels with them, oldest first. */
export async function listTurns(tx: Executor, ids: readonly string[]): Promise<TurnWithChoices[]> {
  if (ids.length === 0) return [];
  const turns = await tx.query.storyTurns.findMany({
    where: { id: { in: [...ids] } },
    with: turnWith,
    orderBy: { turnOrder: 'asc' },
  });
  return resolveTurnSurfaces(tx, turns);
}

/** A turn with its surfaces resolved and, when it has choices, their acts read. */
type ResolvedTurn<T> = Omit<T, 'surfaces' | 'choices'> & {
  surfaces: ResolvedSurface[];
} & (T extends { choices: Array<infer C> }
    ? { choices: Array<Omit<C, 'act'> & { act: ChoiceAct | null }> }
    : unknown);

const sessionColumns = {
  id: storylineSessions.id,
  storylineId: storylineSessions.storylineId,
  lastActiveAt: storylineSessions.lastActiveAt,
  playheadOrder: storylineSessions.playheadOrder,
  startedFromEventId: storylineSessions.startedFromEventId,
  endedAt: storylineSessions.endedAt,
  replyDueAt: storylineSessions.replyDueAt,
  replyDueKind: storylineSessions.replyDueKind,
  episodic: storylineSessions.episodic,
  shelvedAt: storylineSessions.shelvedAt,
  resumedAt: storylineSessions.resumedAt,
  droppedAt: storylineSessions.droppedAt,
};

export async function getSession(userId: string, sessionId: string): Promise<PublicSession | null> {
  return getSessionIn(db, userId, sessionId);
}

/**
 * `getSession` against a caller's transaction.
 *
 * Exists because `startSession` has to read the session back after stepping its
 * playhead, and reading it on `db` would land outside that transaction and
 * return the pre-step value.
 */
export async function getSessionIn(
  tx: Executor,
  userId: string,
  sessionId: string
): Promise<PublicSession | null> {
  const [session] = await tx
    .select(sessionColumns)
    .from(storylineSessions)
    .where(and(eq(storylineSessions.userId, userId), eq(storylineSessions.id, sessionId)))
    .limit(1);
  return session ?? null;
}

export async function listSessions(userId: string, storylineId: string): Promise<PublicSession[]> {
  return db
    .select(sessionColumns)
    .from(storylineSessions)
    .where(
      and(eq(storylineSessions.userId, userId), eq(storylineSessions.storylineId, storylineId))
    )
    .orderBy(asc(storylineSessions.createdAt));
}

/**
 * The turn awaiting an answer, if there is one.
 *
 * Since PR #23 a partial unique index guarantees there is at most one, which is
 * what lets "present the next beat" be a get-or-create instead of a convention.
 */
export async function getOpenTurn(
  tx: Executor,
  sessionId: string
): Promise<TurnWithChoices | null> {
  const turn = await tx.query.storyTurns.findFirst({
    // A beat set aside for a reply (pauses.ts) is no longer the open turn.
    where: {
      sessionId,
      selectedChoiceId: { isNull: true },
      isEnding: false,
      setAsideAt: { isNull: true },
    },
    with: turnWith,
  });
  if (!turn) return null;
  const [resolved] = await resolveTurnSurfaces(tx, [turn]);
  return resolved;
}

/** The storyline a playthrough is of, or null. */
export async function storylineIdOfSession(
  tx: Executor,
  sessionId: string
): Promise<string | null> {
  const [row] = await tx
    .select({ storylineId: storylineSessions.storylineId })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId))
    .limit(1);
  return row?.storylineId ?? null;
}

/**
 * Whether a playthrough (by id, or the one a turn is in) was put away for the
 * player's own story (the season swap): shelved or dropped.
 */
export async function isPutAway(
  tx: Executor,
  of: { sessionId: string } | { turnId: string }
): Promise<boolean> {
  const sessionId =
    'sessionId' in of
      ? of.sessionId
      : sql`(select ${storyTurns.sessionId} from ${storyTurns} where ${storyTurns.id} = ${of.turnId})`;
  const [row] = await tx
    .select({ id: storylineSessions.id })
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        sql`(${storylineSessions.shelvedAt} is not null or ${storylineSessions.droppedAt} is not null)`
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether a beat (not set aside) was written in this playthrough after `since`:
 * a resumed season's first beat after it was taken up again is free.
 */
export async function hasTurnSince(tx: Executor, sessionId: string, since: Date): Promise<boolean> {
  const [row] = await tx
    .select({ id: storyTurns.id })
    .from(storyTurns)
    .where(
      and(
        eq(storyTurns.sessionId, sessionId),
        isNull(storyTurns.setAsideAt),
        gt(storyTurns.createdAt, since)
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether this playthrough is the next story some ended one went on to — the
 * case whose first beat is free.
 */
export async function isNextStorySession(tx: Executor, sessionId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: storylineSessions.id })
    .from(storylineSessions)
    .where(eq(storylineSessions.nextSessionId, sessionId))
    .limit(1);
  return row !== undefined;
}

/**
 * The story's last beat, once it has been written.
 *
 * Unanswered by design, so it is never the open turn; a partial unique index
 * keeps it to one per session.
 */
export async function getEndingTurn(
  tx: Executor,
  sessionId: string
): Promise<TurnWithChoices | null> {
  const turn = await tx.query.storyTurns.findFirst({
    where: { sessionId, isEnding: true },
    with: turnWith,
  });
  if (!turn) return null;
  const [resolved] = await resolveTurnSurfaces(tx, [turn]);
  return resolved;
}

export async function getTurn(tx: Executor, turnId: string): Promise<TurnWithChoices | null> {
  const turn = await tx.query.storyTurns.findFirst({
    where: { id: turnId },
    with: turnWith,
  });
  if (!turn) return null;
  const [resolved] = await resolveTurnSurfaces(tx, [turn]);
  return resolved;
}

/**
 * `getTurn`, but only if the turn is in one of this reader's sessions.
 *
 * `storyTurns` has no owner column — ownership runs through
 * `storylineSessions.userId` — so an unscoped `getTurn` with an id from a URL
 * would serve another reader's story. Exists for the self-reconciling answer
 * path, which has to read back a turn it was just refused.
 */
export async function getTurnForUser(
  tx: Executor,
  userId: string,
  turnId: string
): Promise<TurnWithChoices | null> {
  const [owned] = await tx
    .select({ id: storyTurns.id })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(and(eq(storyTurns.id, turnId), eq(storylineSessions.userId, userId)))
    .limit(1);

  return owned ? getTurn(tx, turnId) : null;
}

export async function nextTurnOrder(tx: Executor, sessionId: string): Promise<number> {
  const [row] = await tx
    .select({ highest: max(storyTurns.turnOrder) })
    .from(storyTurns)
    .where(eq(storyTurns.sessionId, sessionId));
  return (row?.highest ?? 0) + 1;
}

/**
 * Sessions nobody has touched for a while.
 *
 * This is the whole reason `lastActiveAt` is denormalised: idleness is inferred
 * by an indexed scan over one column rather than by joining and aggregating
 * every session's turns. Nothing marks a session as finished — people just stop.
 *
 * Deliberately not scoped to a user, because the caller is a background sweep
 * rather than a request.
 */
export async function findIdleSessions(idleSince: Date): Promise<PublicSession[]> {
  return db
    .select(sessionColumns)
    .from(storylineSessions)
    .where(lt(storylineSessions.lastActiveAt, idleSince))
    .orderBy(asc(storylineSessions.lastActiveAt));
}

/**
 * Idle sessions with their owner, for the arc sweep.
 *
 * Separate from `findIdleSessions` because `PublicSession` deliberately omits
 * `userId` — it is an ownership key, not something a caller in a request should
 * be handed. The sweep is not a request: it runs for everyone, and it needs the
 * owner precisely so the summarise call it makes is still ownership-scoped
 * rather than bypassing the check.
 *
 * Guests' sessions are left out. A guest's story is deleted after seven days
 * unless it's saved, so summarising it would pay for a model call that is
 * usually thrown away; once it's saved and played on, it is an account's
 * story and the sweep picks it up like any other.
 */
export async function findIdleSessionOwners(
  idleSince: Date
): Promise<Array<{ storylineId: string; userId: string }>> {
  return db
    .selectDistinct({
      storylineId: storylineSessions.storylineId,
      userId: storylineSessions.userId,
    })
    .from(storylineSessions)
    .innerJoin(users, eq(users.id, storylineSessions.userId))
    .where(
      and(
        lt(storylineSessions.lastActiveAt, idleSince),
        eq(users.isGuest, false),
        // Never a life (the life game): it has no arc; its stages are
        // summarised by its own writer (`summariseStage`).
        isNull(storylineSessions.stage)
      )
    );
}

/** Whether a choice was one of the options offered on that turn: never a typed reply. */
export async function choiceBelongsToTurn(
  tx: Executor,
  turnId: string,
  choiceId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ id: turnChoices.id })
    .from(turnChoices)
    .where(
      and(
        eq(turnChoices.id, choiceId),
        eq(turnChoices.turnId, turnId),
        eq(turnChoices.typed, false)
      )
    )
    .limit(1);
  return row !== undefined;
}

/** Used only to tell an already-answered turn apart from one that never existed. */
export async function turnIsUnanswered(tx: Executor, turnId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: storyTurns.id })
    .from(storyTurns)
    .where(and(eq(storyTurns.id, turnId), isNull(storyTurns.selectedChoiceId)))
    .limit(1);
  return row !== undefined;
}

/**
 * Whether this turn's consequences have already been worked out.
 *
 * Reads the stamp rather than looking for a beat that points at the turn. Those
 * are not the same question: the consequence prompt may legitimately decide a
 * choice changed nothing, and that outcome writes no beat — so "no beat" used
 * to mean both "never ran" and "ran, and nothing happened". Every turn in the
 * second state re-generated on each retry, and could produce a beat the second
 * time that the first had not.
 */
export async function turnHasResolvedConsequences(tx: Executor, turnId: string): Promise<boolean> {
  const [row] = await tx
    .select({ at: storyTurns.consequencesGeneratedAt })
    .from(storyTurns)
    .where(eq(storyTurns.id, turnId))
    .limit(1);

  return row?.at != null;
}

/** Whether trying for this turn's consequences has been given up (`abandonConsequences`). */
export async function turnHasAbandonedConsequences(tx: Executor, turnId: string): Promise<boolean> {
  const [row] = await tx
    .select({ at: storyTurns.consequencesAbandonedAt })
    .from(storyTurns)
    .where(eq(storyTurns.id, turnId))
    .limit(1);

  return row?.at != null;
}

/**
 * Turns in this session that were answered and never resolved.
 *
 * The state a client lands in when it dies between answering and having the
 * consequences written — and the reason `POST /sessions/:id/turn` can be defined
 * as "bring this session to a playable state" rather than as three ordered calls
 * the client has to get right.
 *
 * Ascending, because consequences must be written in the order they were caused:
 * each one's beats become canon the next turn's prompt reads.
 *
 * `idx_story_turns_owed_consequences` is exactly this predicate and has had no
 * caller since it was added.
 */
export async function findTurnsOwedConsequences(
  tx: Executor,
  sessionId: string
): Promise<Array<{ id: string; turnOrder: number }>> {
  return tx
    .select({ id: storyTurns.id, turnOrder: storyTurns.turnOrder })
    .from(storyTurns)
    .where(
      and(
        eq(storyTurns.sessionId, sessionId),
        isNotNull(storyTurns.selectedChoiceId),
        isNull(storyTurns.consequencesGeneratedAt),
        // Turns we gave up on are not owed. Without this the settle-then-
        // generate loop retries an unproducible turn on every request and the
        // session can never reach `generateTurn` again.
        isNull(storyTurns.consequencesAbandonedAt)
      )
    )
    .orderBy(asc(storyTurns.turnOrder));
}

/**
 * How many times this turn's consequences have been attempted.
 *
 * Read after a failure to decide whether there is budget left. A missing turn
 * reports 0 rather than throwing: the caller is already handling an error, and
 * a second one raised while deciding what to do about the first buries it.
 */
export async function consequenceAttempts(tx: Executor, turnId: string): Promise<number> {
  const [row] = await tx
    .select({ attempts: storyTurns.consequenceAttempts })
    .from(storyTurns)
    .where(eq(storyTurns.id, turnId))
    .limit(1);

  return row?.attempts ?? 0;
}

/** How many turns the reader has answered — the only honest progress signal. */
export async function countAnsweredTurns(tx: Executor, sessionId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, sessionId), isNotNull(storyTurns.selectedChoiceId)));

  return row?.n ?? 0;
}

/**
 * When each of these storylines was last played by this reader.
 *
 * Ordering the arc list by recency is the one thing that stops it looking
 * arbitrary, and `lastActiveAt` is the only column that records it —
 * `storylines.createdAt` is when the conversation was imported, which is the
 * same instant for every arc in a single import.
 *
 * Storylines never played are simply absent from the map; the caller decides
 * what a null means rather than being handed an epoch to guess at.
 */
export async function lastPlayedByStoryline(
  userId: string,
  storylineIds: string[]
): Promise<Map<string, Date>> {
  if (storylineIds.length === 0) return new Map();

  const rows = await db
    .select({
      storylineId: storylineSessions.storylineId,
      lastPlayedAt: max(storylineSessions.lastActiveAt),
    })
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.userId, userId),
        inArray(storylineSessions.storylineId, storylineIds)
      )
    )
    .groupBy(storylineSessions.storylineId);

  return new Map(
    rows.flatMap((row) => (row.lastPlayedAt ? [[row.storylineId, row.lastPlayedAt] as const] : []))
  );
}

/**
 * The reader's current story: their most recently active session, whatever it
 * was opened from, or null when they have never played.
 *
 * What the iPhone's desk is built around — the story whose next beat lights the
 * phone. `playthroughsForEvents` cannot answer it, because it only knows
 * sessions opened at a ranked beat, and an iPhone story is not one.
 */
export async function currentPlaythrough(
  userId: string,
  /**
   * How a life (the life game) counts, for `/world`:
   * - `first`, for a client that plays lives: a life in progress is the
   *   current story whatever was played more recently, so a story an older
   *   build started on the same account never hides it.
   * - `never`, for a client that doesn't: a life is never its current story;
   *   it falls to their latest story, or null.
   * Left out, the latest of either, as every other caller reads it.
   */
  { lives }: { lives?: 'first' | 'never' } = {}
): Promise<{
  sessionId: string;
  storylineId: string;
  storylineTitle: string;
  turnsAnswered: number;
  lastActiveAt: Date;
  replyDueAt: Date | null;
  replyDueKind: string | null;
  /** Its latest beat's episode facts, which say whether it's between two episodes. */
  latestTurn?: {
    episode: number | null;
    endsEpisode: boolean;
    episodeHook: string | null;
    isEnding: boolean;
    selectedChoiceId: string | null;
    respondedAt: Date | null;
  };
  /** A shelved season taken up again: its break is over once this is after that beat. */
  resumedAt: Date | null;
} | null> {
  const [row] = await db
    .select({
      sessionId: storylineSessions.id,
      storylineId: storylineSessions.storylineId,
      storylineTitle: storylines.title,
      lastActiveAt: storylineSessions.lastActiveAt,
      replyDueAt: storylineSessions.replyDueAt,
      replyDueKind: storylineSessions.replyDueKind,
      resumedAt: storylineSessions.resumedAt,
      // Literal identifiers for the correlation, for the reason given in
      // playthroughsForEvents: the column helpers drop the outer table's prefix.
      turnsAnswered: sql<number>`(
        select count(*)::int from story_turns t
        where t.session_id = storyline_sessions.id
          and t.selected_choice_id is not null
      )`,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    // Never a season on the shelf, or one replaced or dropped (the season swap,
    // invariants.md): the story the player is in is the one they went on to.
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt),
        lives === 'never' ? isNull(storylineSessions.stage) : undefined
      )
    )
    .orderBy(
      // A life first, and of lives the one still going: a finished life stays
      // the current one only until the next is started.
      ...(lives === 'first'
        ? [
            sql`(${storylineSessions.stage} is not null) desc`,
            sql`(${storylineSessions.endedAt} is null) desc`,
          ]
        : []),
      desc(storylineSessions.lastActiveAt)
    )
    .limit(1);

  if (!row) return null;

  const [latestTurn] = await db
    .select({
      episode: storyTurns.episode,
      endsEpisode: storyTurns.endsEpisode,
      episodeHook: storyTurns.episodeHook,
      isEnding: storyTurns.isEnding,
      selectedChoiceId: storyTurns.selectedChoiceId,
      respondedAt: storyTurns.respondedAt,
    })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, row.sessionId), isNull(storyTurns.setAsideAt)))
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);

  return { ...row, lastActiveAt: new Date(row.lastActiveAt), latestTurn };
}

/**
 * The reader's most recent playthrough of one storyline opened at one beat.
 *
 * The resume key is `startedFromEventId`, not the playhead. The playhead moves as
 * they play, so a session opened at beat 5 and played to beat 9 is
 * indistinguishable from one opened at 9 — the question "is this the playthrough
 * they started from the moment they just tapped" can only be answered by what it
 * was opened at.
 *
 * Most recent by `lastActiveAt`, matching the index, because `mode: 'new'` lets a
 * reader deliberately keep several playthroughs of the same beat and the one they
 * mean is the one they last touched.
 */
export async function latestSessionFromEvent(
  tx: Executor,
  userId: string,
  storylineId: string,
  eventId: string
): Promise<PublicSession | null> {
  const [session] = await tx
    .select(sessionColumns)
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.userId, userId),
        eq(storylineSessions.storylineId, storylineId),
        eq(storylineSessions.startedFromEventId, eventId)
      )
    )
    .orderBy(desc(storylineSessions.lastActiveAt))
    .limit(1);

  return session ?? null;
}

/**
 * Serialises session creation for one storyline, for the caller's transaction.
 *
 * Find-or-create is a race without it: two taps on the same moment both find
 * nothing, both insert, and the reader has two playthroughs of one beat with
 * their progress split between them. A unique index cannot express this, because
 * `mode: 'new'` must still be able to create a second one deliberately.
 *
 * Locks the storyline row, which is the same row `lockStorylineForOrdering`
 * takes. Contending with timeline writes is correct rather than unfortunate —
 * both are deciding where a reader sits in a story.
 */
export async function lockStorylineForSessions(tx: Executor, storylineId: string): Promise<void> {
  await tx
    .select({ id: storylines.id })
    .from(storylines)
    .where(eq(storylines.id, storylineId))
    .for('update');
}

/**
 * The reader's latest playthrough of each of these beats, with its progress.
 *
 * One query for a whole page of ranked moments. The world screen draws twenty of
 * them and each needs to know whether it has been played, so a query per event is
 * twenty round trips on the client's cold-start path.
 *
 * `distinct on` picks the newest row per beat inside the database rather than
 * fetching every session and folding them in JS, which matters for a reader who
 * has replayed a moment several times.
 */
export async function playthroughsForEvents(
  userId: string,
  eventIds: string[]
): Promise<Map<string, { sessionId: string; turnsAnswered: number; lastActiveAt: Date }>> {
  if (eventIds.length === 0) return new Map();

  const rows = await db
    .selectDistinctOn([storylineSessions.startedFromEventId], {
      eventId: storylineSessions.startedFromEventId,
      sessionId: storylineSessions.id,
      lastActiveAt: storylineSessions.lastActiveAt,
      /*
       * Correlated rather than a join and a group by: the outer query is already
       * picking one row per beat, and grouping would fight that.
       *
       * Written with literal identifiers rather than the column helpers, and it
       * has to be. Drizzle renders `storylineSessions.id` as bare `"id"` — the
       * table prefix is dropped for the query's own table — which is correct at
       * the top level and silently wrong here: inside the subquery `"id"` binds
       * to `story_turns.id`, so the correlation compares a turn's session to the
       * turn's own id and matches nothing. The count came back 0 for a session
       * that had demonstrably answered a turn. No interpolation, so nothing here
       * is user input; a column rename is caught by the tests.
       */
      turnsAnswered: sql<number>`(
        select count(*)::int from story_turns t
        where t.session_id = storyline_sessions.id
          and t.selected_choice_id is not null
      )`,
    })
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.userId, userId),
        inArray(storylineSessions.startedFromEventId, eventIds)
      )
    )
    .orderBy(storylineSessions.startedFromEventId, desc(storylineSessions.lastActiveAt));

  return new Map(
    rows.flatMap((row) =>
      row.eventId
        ? [
            [
              row.eventId,
              {
                sessionId: row.sessionId,
                turnsAnswered: row.turnsAnswered,
                lastActiveAt: row.lastActiveAt,
              },
            ] as const,
          ]
        : []
    )
  );
}

/**
 * Every turn in this session the reader has already answered, oldest first.
 *
 * The open turn is excluded by the predicate rather than by a filter afterwards:
 * an unanswered turn has no `selectedChoiceId`, so "answered" and "not the one
 * awaiting a decision" are the same condition, and expressing it once means the
 * two cannot drift apart.
 */
export async function listAnsweredTurns(
  tx: Executor,
  sessionId: string
): Promise<TurnWithChoices[]> {
  const turns = await tx.query.storyTurns.findMany({
    where: { sessionId, selectedChoiceId: { isNotNull: true } },
    with: turnWith,
    orderBy: { turnOrder: 'asc' },
  });
  return resolveTurnSurfaces(tx, turns);
}

/**
 * How many turns that spent a point this reader has created since a point in
 * time: a guest's beats so far (`assertMayPlay`), and the beats in a day for
 * pauses (`pauseFactsFor`).
 *
 * `story_turns` carries no owner — ownership runs through
 * `storyline_sessions.user_id` — so the join predicate is not a filter but the
 * whole of the tenancy guarantee. A plain join rather than a correlated
 * subquery, deliberately: drizzle renders column helpers unqualified, and inside
 * a subquery they bind to the inner table, which is how `turnsAnswered` once
 * silently counted zero (see `playthroughsForEvents`).
 */
export async function turnsCreatedSince(userId: string, since: Date): Promise<{ used: number }> {
  const [row] = await db
    .select({ used: sql<number>`count(*)::int` })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(spentSince(userId, since));

  return { used: row?.used ?? 0 };
}

/**
 * When each turn that spent a point since `since` was created, oldest first:
 * what the battery is computed from (`batteryAt`). The same rows
 * `turnsCreatedSince` counts.
 */
export async function spentTurnTimesSince(userId: string, since: Date): Promise<Date[]> {
  const rows = await db
    .select({ at: storyTurns.createdAt })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(spentSince(userId, since))
    .orderBy(asc(storyTurns.createdAt));
  return rows.map((row) => row.at);
}

/** This reader's turns since `since` that spent a point; the caller joins sessions to turns. */
function spentSince(userId: string, since: Date) {
  return and(
    eq(storylineSessions.userId, userId),
    gte(storyTurns.createdAt, since),
    // A free beat (the first of a story begun from an ending, say) spends nothing.
    eq(storyTurns.free, false)
  );
}

/**
 * Every reply the reader typed in this playthrough (`turn_choices.typed`, the
 * answers only), oldest first: what the crossing quote guard keeps from the
 * other side of a story for two. Set-aside beats too, since their words were
 * sent.
 */
export async function typedRepliesOfSession(tx: Executor, sessionId: string): Promise<string[]> {
  const rows = await tx
    .select({ reply: turnChoices.reply })
    .from(storyTurns)
    .innerJoin(turnChoices, eq(turnChoices.id, storyTurns.selectedChoiceId))
    .where(and(eq(storyTurns.sessionId, sessionId), eq(turnChoices.typed, true)))
    .orderBy(asc(storyTurns.turnOrder));
  return rows.flatMap((row) => (row.reply ? [row.reply] : []));
}
