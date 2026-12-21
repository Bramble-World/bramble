import {
  and,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import {
  characters,
  duetCrossings,
  events,
  storylineSessions,
  storyTurns,
  turnChoices,
  turnSurfaces,
} from '@/db/schema/tables';
import { Executor } from '../executor';
import { MORNING_KIND } from '../generation/morning-text';
import { NewTurn, PublicSession } from './sessions.types';
import { TYPED_REPLY_LABEL } from './typed-reply';

export async function insertSession(
  tx: Executor,
  userId: string,
  storylineId: string,
  startedFromEventId?: string,
  { episodic = false }: { episodic?: boolean } = {}
): Promise<PublicSession> {
  const [session] = await tx
    .insert(storylineSessions)
    .values({ userId, storylineId, startedFromEventId, episodic })
    .returning({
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
    });
  return session;
}

/**
 * Writes a turn, the options offered on it, and the surfaces it plays out on.
 *
 * Three steps, because `story_turns.selected_choice_id` and `turn_choices.turn_id`
 * reference each other and there is no single atomic row for a turn with its
 * choices (invariants.md §5). They still commit together: a turn visible without
 * its options is a decision point the user cannot answer, and the partial unique
 * index would then block any attempt to open a replacement. A turn without the
 * surface it was written around would read as a reaction to nothing.
 *
 * `selectedChoiceId` starts null by construction — that is what "open" means,
 * and it is the column the index keys on.
 *
 * Returns only the id. Surfaces are stored with people as ids, and resolving
 * them is the reader's job, so the caller reads the turn back through it.
 */
export async function insertTurn(
  tx: Executor,
  sessionId: string,
  turnOrder: number,
  turn: NewTurn
): Promise<string> {
  const [written] = await tx
    .insert(storyTurns)
    .values({
      sessionId,
      turnOrder,
      narrativeContent: turn.narrativeContent,
      headline: turn.headline,
      isEnding: turn.isEnding ?? false,
      free: turn.free ?? false,
      writtenBySweep: turn.writtenBySweep ?? false,
      replyLater: turn.replyLater ?? null,
      episode: turn.episode ?? null,
      endsEpisode: turn.endsEpisode ?? false,
      episodeHook: turn.endsEpisode ? (turn.episodeHook ?? null) : null,
      blockedByCharacterId: turn.blockedByCharacterId ?? null,
      // A life's beat: when it happens in the life (the life game).
      age: turn.life?.age ?? null,
      lifeDate: turn.life?.date ?? null,
      jumpMonths: turn.life?.jumpMonths ?? null,
      lifeKind: turn.life?.kind ?? null,
      lifeForkSpent: turn.life?.forkSpent ? true : null,
      lifeMarks: turn.life?.marks ?? null,
    })
    .returning({ id: storyTurns.id });

  // A closing beat can legitimately offer nothing, and drizzle rejects an empty
  // values(). The same goes for a text-only beat and its surfaces.
  if (turn.choices.length) {
    await tx.insert(turnChoices).values(
      turn.choices.map((choice, orderIndex) => ({
        turnId: written.id,
        label: choice.label,
        description: choice.description,
        reply: choice.reply,
        act: choice.act ?? null,
        stakes: choice.stakes ?? null,
        hint: choice.hint ?? null,
        fact: choice.fact ?? null,
        orderIndex,
      }))
    );
  }
  if (turn.surfaces.length) {
    await tx.insert(turnSurfaces).values(
      turn.surfaces.map((surface, position) => ({
        turnId: written.id,
        position,
        type: surface.type,
        version: surface.version,
        payload: surface.payload,
      }))
    );
  }

  return written.id;
}

/**
 * Adds the reader's own reply to a turn, as a choice of its own
 * (`turn_choices.typed`), after the choices offered. Only `answerTypedTurn`
 * calls this, under the session's lock and once the words have passed
 * moderation; the answer itself is then `answerTurnGuarded` with its id.
 */
export async function insertTypedChoice(
  tx: Executor,
  turnId: string,
  words: string
): Promise<string> {
  const [last] = await tx
    .select({ order: max(turnChoices.orderIndex) })
    .from(turnChoices)
    .where(eq(turnChoices.turnId, turnId));
  const [row] = await tx
    .insert(turnChoices)
    .values({
      turnId,
      label: TYPED_REPLY_LABEL,
      reply: words,
      typed: true,
      orderIndex: (last?.order ?? -1) + 1,
    })
    .returning({ id: turnChoices.id });
  return row.id;
}

/**
 * Records the user's answer, in one guarded statement.
 *
 * Every condition is in the WHERE clause rather than in a preceding read,
 * because a read-then-write here is a race: two clicks on the same turn would
 * both pass a prior check and the second would overwrite the first's answer and
 * timestamp. Affecting zero rows is therefore the *only* failure signal, and it
 * covers four distinct cases at once:
 *
 *   - the turn does not exist
 *   - it has already been answered           (idempotency, invariants.md §5)
 *   - the choice was never offered on it     (invariants.md §3, the hot path)
 *   - the session belongs to another user
 *
 * `respondedAt` is set in the same statement as `selectedChoiceId` because §4
 * requires them together — an answered turn with no timestamp reads as valid.
 *
 * The caller distinguishes the cases afterwards if it needs to; the write itself
 * deliberately does not care which one it was.
 */
export async function answerTurnGuarded(
  tx: Executor,
  userId: string,
  turnId: string,
  choiceId: string
): Promise<{ id: string; sessionId: string } | null> {
  const choiceWasOffered = exists(
    tx
      .select({ one: sql`1` })
      .from(turnChoices)
      .where(and(eq(turnChoices.id, choiceId), eq(turnChoices.turnId, turnId)))
  );

  const sessionIsOwned = exists(
    tx
      .select({ one: sql`1` })
      .from(storylineSessions)
      .where(
        and(eq(storylineSessions.id, storyTurns.sessionId), eq(storylineSessions.userId, userId))
      )
  );

  const [row] = await tx
    .update(storyTurns)
    .set({ selectedChoiceId: choiceId, respondedAt: new Date() })
    .where(
      and(
        eq(storyTurns.id, turnId),
        isNull(storyTurns.selectedChoiceId),
        // A beat set aside for a reply (pauses.ts) is never answered.
        isNull(storyTurns.setAsideAt),
        choiceWasOffered,
        sessionIsOwned
      )
    )
    .returning({ id: storyTurns.id, sessionId: storyTurns.sessionId });

  return row ?? null;
}

/**
 * Moves a session's idle clock.
 *
 * The only place `lastActiveAt` is written, and it must stay that way. Touching
 * it anywhere else — on opening a turn, say — keeps a session looking active
 * forever so its arc summary never recomputes; touching it nowhere makes a
 * session look idle while someone is mid-decision, so the summary recomputes
 * underneath them. invariants.md §5 names the second failure by name.
 */
/**
 * Moves a life's clock to the beat just written (the life game): the age,
 * stage and date it is in the life now. In the transaction that writes the
 * beat, so the clock and the latest beat never disagree. Only ever forward:
 * the guard keeps a late writer from walking it back.
 */
export async function advanceLifeClock(
  tx: Executor,
  sessionId: string,
  clock: {
    age: number;
    stage: number;
    date: string;
    /** This beat reveals the life's twist: stamped once, never moved. */
    revealsTwist?: boolean;
    /** The crisis record as of this beat (`crisisDue`). */
    crises?: Record<string, number>;
    /** The life's group chats as of this beat (`placeGroup`), when it changed them. */
    groups?: unknown;
  }
): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({
      age: clock.age,
      stage: clock.stage,
      lifeDate: clock.date,
      ...(clock.crises ? { lifeCrises: clock.crises } : {}),
      ...(clock.groups ? { lifeGroups: clock.groups } : {}),
      ...(clock.revealsTwist
        ? { twistRevealedAt: sql`coalesce(${storylineSessions.twistRevealedAt}, now())` }
        : {}),
    })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        isNotNull(storylineSessions.lifeDate),
        lte(storylineSessions.lifeDate, clock.date)
      )
    );
}

/**
 * Someone in a life's cast dies in the beat just written (the life game,
 * `deathDue`): stamped with the character's age and the life's date, in the
 * beat's own transaction. Only someone of this session's life who is still
 * living; a second stamp changes nothing.
 */
export async function markCastDied(
  tx: Executor,
  sessionId: string,
  died: { characterId: string; age: number; date: string }
): Promise<void> {
  await tx
    .update(characters)
    .set({ diedAtAge: died.age, diedOn: died.date })
    .where(
      and(
        eq(characters.id, died.characterId),
        isNull(characters.diedAtAge),
        sql`${characters.storylineId} = (select storyline_id from storyline_sessions where id = ${sessionId})`
      )
    );
}

/**
 * Ends a life on the beat whose answer ended it (the life game, unit B3):
 * that beat becomes the session's ending turn, the session is marked ended,
 * and how it ended is kept (`life_end`). One transaction with the outcome
 * that ended it. A session already ended is left as it is.
 */
export async function endLife(
  tx: Executor,
  sessionId: string,
  turnId: string,
  end: unknown
): Promise<boolean> {
  const ended = await tx
    .update(storylineSessions)
    .set({ endedAt: new Date(), lifeEnd: end })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        isNull(storylineSessions.endedAt),
        isNotNull(storylineSessions.stage)
      )
    )
    .returning({ id: storylineSessions.id });
  if (ended.length === 0) return false;
  await tx.update(storyTurns).set({ isEnding: true }).where(eq(storyTurns.id, turnId));
  return true;
}

/**
 * Ends a try at a turn's consequences that was cut short by the caller's own
 * time limit, not by a failure. The lease is given up either way. The first
 * `cap` such tries on a turn are taken back (the count goes down again, and
 * `consequence_forgiven` up); after that the try stays counted, so an outcome
 * that is always too slow still runs out of attempts. One statement, so two
 * requests can't both take the last free one.
 *
 * Returns the attempts now counted, or null when there was nothing to end
 * (already settled, or this try never started an attempt).
 */
export async function endCutOffConsequenceAttempt(
  tx: Executor,
  turnId: string,
  /** The count before the try: nothing changes unless it went up since. */
  attemptsBefore: number,
  cap: number
): Promise<number | null> {
  const free = sql`${storyTurns.consequenceForgiven} < ${cap}`;
  const [row] = await tx
    .update(storyTurns)
    .set({
      consequenceAttempts: sql`case when ${free} then greatest(${storyTurns.consequenceAttempts} - 1, 0) else ${storyTurns.consequenceAttempts} end`,
      consequenceForgiven: sql`case when ${free} then ${storyTurns.consequenceForgiven} + 1 else ${storyTurns.consequenceForgiven} end`,
      consequencesStartedAt: null,
    })
    .where(
      and(
        eq(storyTurns.id, turnId),
        isNull(storyTurns.consequencesGeneratedAt),
        isNull(storyTurns.consequencesAbandonedAt),
        gt(storyTurns.consequenceAttempts, attemptsBefore)
      )
    )
    .returning({ attempts: storyTurns.consequenceAttempts });
  return row?.attempts ?? null;
}

/**
 * Marks the playthrough as ended. Written in the transaction that writes its
 * ending turn, so an ended session always has one to show.
 */
export async function markSessionEnded(tx: Executor, sessionId: string): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({ endedAt: new Date() })
    .where(and(eq(storylineSessions.id, sessionId), isNull(storylineSessions.endedAt)));
}

/**
 * Takes the session's row lock, first thing in a transaction that will write it.
 *
 * Answering a turn and settling a choice's consequences both write the session
 * row (the playhead), and since consequences are settled after the beat they
 * can run while the reader answers the next one. Each took other row locks
 * first, in different orders, and Postgres found the deadlock. Taking this one
 * first in both makes them queue on the session instead: two short
 * transactions, one after the other.
 */
export async function lockSession(tx: Executor, sessionId: string): Promise<void> {
  await tx.execute(
    sql`SELECT 1 FROM ${storylineSessions} WHERE ${storylineSessions.id} = ${sessionId} FOR UPDATE`
  );
}

/** `lockSession` for the session a turn belongs to, before anything else is touched. */
export async function lockSessionOfTurn(tx: Executor, turnId: string): Promise<void> {
  await tx.execute(
    sql`SELECT 1 FROM ${storylineSessions}
         WHERE ${storylineSessions.id} = (SELECT ${storyTurns.sessionId} FROM ${storyTurns} WHERE ${storyTurns.id} = ${turnId})
         FOR UPDATE`
  );
}

export async function touchSession(tx: Executor, sessionId: string): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({ lastActiveAt: new Date() })
    .where(eq(storylineSessions.id, sessionId));
}

/**
 * Steps the playhead to the next beat above where it is.
 *
 * One statement rather than read-then-write, for the same reason
 * `answerTurnGuarded` is: two answers landing together would both read the same
 * value and the second would write a position the first had already passed. The
 * subquery is correlated against the row being updated, so the step is computed
 * from the value at write time.
 *
 * `COALESCE(..., playhead_order)` is what makes running out of story a no-op
 * rather than a failure. A playthrough that has passed the last beat simply
 * stays there, and the filter then shows it everything — which is correct, since
 * everything is what it has been through.
 */
export async function advancePlayhead(tx: Executor, sessionId: string): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({
      playheadOrder: sql`COALESCE((
        SELECT MIN(${events.narrativeOrder}) FROM ${events}
         WHERE ${events.storylineId} = ${storylineSessions.storylineId}
           AND ${events.narrativeOrder} > ${storylineSessions.playheadOrder}
      ), ${storylineSessions.playheadOrder})`,
    })
    .where(eq(storylineSessions.id, sessionId));
}

/**
 * Raises the playhead to cover a beat the reader's own choice just caused.
 *
 * Without this the consequence of a decision is filed at a position the reader
 * has not reached, so the one beat they are guaranteed to care about is the one
 * beat they cannot see.
 *
 * The `<` guard makes it a raise rather than a set: retries and out-of-order
 * calls cannot walk the playhead backwards, which matters because
 * `generateConsequences` is safe to retry by design.
 */
export async function raisePlayheadTo(
  tx: Executor,
  sessionId: string,
  order: number
): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({ playheadOrder: order })
    .where(and(eq(storylineSessions.id, sessionId), lt(storylineSessions.playheadOrder, order)));
}

/**
 * Claims a turn's consequences, in one guarded statement.
 *
 * Returns true to exactly one caller. Everyone else — a retry, a second tab, a
 * queue redelivery — gets false and must not write.
 *
 * The claim is a write rather than a read for the same reason `answerTurnGuarded`
 * is: checking first and writing second lets two callers both pass the check,
 * and the loser then appends a second set of beats for one decision. Affecting
 * zero rows is the only signal, and it means somebody else already has it.
 *
 * Deliberately stamped whatever the consequences came to, including nothing at
 * all — "computed and empty" is a real outcome and it has to leave a trace, or
 * it is indistinguishable from never having run.
 */
export async function claimConsequences(
  tx: Executor,
  turnId: string,
  /**
   * `unlessAbandoned`, for a life (the life game): an abandoned outcome is
   * final there. The next beat was written without it, so a try that lands
   * late must not move the bars after the fact; its claim fails and it writes
   * nothing. A story keeps the late result, as below.
   */
  { unlessAbandoned = false }: { unlessAbandoned?: boolean } = {}
): Promise<boolean> {
  const [row] = await tx
    .update(storyTurns)
    // Abandonment is cleared, not kept alongside the stamp. It describes a
    // current state — "we are not going to work this one out" — and a turn that
    // has just been worked out is no longer in it. `consequence_attempts` keeps
    // the history of how hard it was.
    .set({ consequencesGeneratedAt: new Date(), consequencesAbandonedAt: null })
    .where(
      and(
        eq(storyTurns.id, turnId),
        isNull(storyTurns.consequencesGeneratedAt),
        unlessAbandoned ? isNull(storyTurns.consequencesAbandonedAt) : undefined
      )
    )
    .returning({ id: storyTurns.id });

  return row !== undefined;
}

/**
 * How long an attempt at a turn's consequences holds it before another request
 * may take it over: the model call's own deadline (60 s) with room to write.
 */
export const CONSEQUENCE_LEASE_MS = 90_000;

/**
 * Starts an attempt at this turn's consequences, unless one is already under
 * way: counts it and takes the lease in one statement, and says whether it did.
 *
 * On `db`, never in a transaction: the work it counts either commits together or
 * rolls back together, so a count written inside that boundary would be undone
 * by the very failure it exists to count.
 *
 * What it returns is the lease it took (the moment stamped on the turn), or
 * null when another attempt holds one: `takeBackConsequenceAttempt` gives back
 * only the lease it is handed, never one a later attempt has taken since.
 */
export async function startConsequenceAttempt(tx: Executor, turnId: string): Promise<Date | null> {
  const lease = new Date();
  const [row] = await tx
    .update(storyTurns)
    .set({
      consequenceAttempts: sql`${storyTurns.consequenceAttempts} + 1`,
      consequencesStartedAt: lease,
    })
    .where(
      and(
        eq(storyTurns.id, turnId),
        isNull(storyTurns.consequencesGeneratedAt),
        or(
          isNull(storyTurns.consequencesStartedAt),
          lt(storyTurns.consequencesStartedAt, new Date(Date.now() - CONSEQUENCE_LEASE_MS))
        )
      )
    )
    .returning({ id: storyTurns.id });
  return row !== undefined ? lease : null;
}

/**
 * Takes back an attempt that never got as far as failing: the check on what
 * was written couldn't run (moderation is down), which says nothing about the
 * outcome. The count goes back down and the lease is given up, so an outage
 * can never use up a turn's attempts. Apart from `endCutOffConsequenceAttempt`:
 * it doesn't touch the forgiven-tries count.
 *
 * Only the attempt that started it: `lease` is what `startConsequenceAttempt`
 * returned. An attempt that outlived its lease (a slow check) and comes back
 * after another has started must not undo that one's count or give up its
 * lease, so anything but its own lease still on the turn is left alone.
 */
export async function takeBackConsequenceAttempt(
  tx: Executor,
  turnId: string,
  lease: Date
): Promise<void> {
  await tx
    .update(storyTurns)
    .set({
      consequenceAttempts: sql`greatest(${storyTurns.consequenceAttempts} - 1, 0)`,
      consequencesStartedAt: null,
    })
    .where(
      and(
        eq(storyTurns.id, turnId),
        eq(storyTurns.consequencesStartedAt, lease),
        isNull(storyTurns.consequencesGeneratedAt),
        isNull(storyTurns.consequencesAbandonedAt)
      )
    );
}

/** Gives the lease up after a failed attempt, so the next one needn't wait it out. */
export async function releaseConsequenceLease(tx: Executor, turnId: string): Promise<void> {
  await tx
    .update(storyTurns)
    .set({ consequencesStartedAt: null })
    .where(and(eq(storyTurns.id, turnId), isNull(storyTurns.consequencesGeneratedAt)));
}

/**
 * Stops trying to work out this turn's consequences.
 *
 * The escape from the only unrecoverable state the loop had. The story continues
 * one beat poorer, which is a far better outcome than a session that can never
 * produce another turn — and the stamp says plainly that this happened, so the
 * gap is visible rather than inferred from an absence.
 *
 * Guarded on both stamps being null so it cannot overwrite a success that landed
 * concurrently, and so a second call is a no-op rather than a fresh timestamp.
 */
export async function abandonConsequences(tx: Executor, turnId: string): Promise<void> {
  await tx
    .update(storyTurns)
    .set({ consequencesAbandonedAt: new Date() })
    .where(
      and(
        eq(storyTurns.id, turnId),
        isNull(storyTurns.consequencesGeneratedAt),
        isNull(storyTurns.consequencesAbandonedAt)
      )
    );
}

/** A reply in the story is owed: no next beat for this playthrough until `dueAt`. */
export async function setReplyDue(
  tx: Executor,
  sessionId: string,
  dueAt: Date,
  kind: string
): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({ replyDueAt: dueAt, replyDueKind: kind })
    .where(eq(storylineSessions.id, sessionId));
}

/**
 * The owed reply has been written (by the sweep, or by the reader arriving
 * first). A morning text not yet due that a beat replaced was dropped, not
 * given: its marker goes too, so it doesn't count toward the day's one.
 */
export async function clearReplyDue(tx: Executor, sessionId: string): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({
      replyDueAt: null,
      replyDueKind: null,
      morningTextDueAt: sql`case when ${storylineSessions.replyDueKind} = ${MORNING_KIND} and ${storylineSessions.replyDueAt} > now() then null else ${storylineSessions.morningTextDueAt} end`,
    })
    .where(and(eq(storylineSessions.id, sessionId), isNotNull(storylineSessions.replyDueAt)));
}

/**
 * A morning text not yet due is dropped: the player came back and asked for
 * a beat on their own (morning-text.ts). One already due stays, and is the
 * beat their request writes. Returns whether one was dropped.
 */
export async function dropMorningTextNotDue(
  tx: Executor,
  userId: string,
  sessionId: string,
  now = new Date()
): Promise<boolean> {
  const dropped = await tx
    .update(storylineSessions)
    // Dropped, not given: it doesn't count toward the day's one.
    .set({ replyDueAt: null, replyDueKind: null, morningTextDueAt: null })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        eq(storylineSessions.userId, userId),
        eq(storylineSessions.replyDueKind, MORNING_KIND),
        gt(storylineSessions.replyDueAt, now)
      )
    )
    .returning({ id: storylineSessions.id });
  return dropped.length > 0;
}

/**
 * Drops a morning text whatever its due time (morning-text.ts): the reply
 * sweep found a beat open, or the player's own story at the break, or the
 * player took their own story there. Never given, so its marker goes too.
 */
export async function dropMorningText(tx: Executor, sessionId: string): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({ replyDueAt: null, replyDueKind: null, morningTextDueAt: null })
    .where(
      and(eq(storylineSessions.id, sessionId), eq(storylineSessions.replyDueKind, MORNING_KIND))
    );
}

/**
 * Sets a morning text due (morning-text.ts), only while nothing is owed in
 * the playthrough, it is still going, and its latest beat is as the sweep
 * read it: between beats (`openTurnId` null) with none open, or that open
 * beat (`openTurnId`) still unanswered and not set aside. A beat, an answer
 * or a pause that landed since the sweep read it wins. Takes the session's
 * lock first, as `/turn` writing a beat and answering do, so it can't race a
 * beat being committed. Returns whether it was set.
 */
export async function setMorningText(
  tx: Executor,
  sessionId: string,
  dueAt: Date,
  openTurnId: string | null = null
): Promise<boolean> {
  await lockSession(tx, sessionId);
  const openBeat = tx
    .select({ id: storyTurns.id })
    .from(storyTurns)
    .where(
      and(
        eq(storyTurns.sessionId, sessionId),
        isNull(storyTurns.selectedChoiceId),
        isNull(storyTurns.setAsideAt)
      )
    );
  const set = await tx
    .update(storylineSessions)
    .set({ replyDueAt: dueAt, replyDueKind: MORNING_KIND, morningTextDueAt: dueAt })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        isNull(storylineSessions.replyDueAt),
        isNull(storylineSessions.endedAt),
        isNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt),
        openTurnId === null
          ? notExists(openBeat)
          : exists(
              tx
                .select({ id: storyTurns.id })
                .from(storyTurns)
                .where(
                  and(
                    eq(storyTurns.id, openTurnId),
                    eq(storyTurns.sessionId, sessionId),
                    isNull(storyTurns.selectedChoiceId),
                    isNull(storyTurns.setAsideAt)
                  )
                )
            )
      )
    )
    .returning({ id: storylineSessions.id });
  return set.length > 0;
}

/**
 * Sets an unanswered beat aside for a reply that came due while the reader was
 * away (pauses.ts). The row stays; it is no longer the open turn, nor history.
 */
export async function setTurnAside(tx: Executor, turnId: string): Promise<number> {
  const changed = await tx
    .update(storyTurns)
    .set({ setAsideAt: new Date() })
    .where(
      and(
        eq(storyTurns.id, turnId),
        isNull(storyTurns.selectedChoiceId),
        isNull(storyTurns.setAsideAt)
      )
    )
    .returning({ id: storyTurns.id });
  if (changed.length) {
    // A crossing delivered on it was never seen: it waits for a later beat.
    await tx
      .update(duetCrossings)
      .set({ status: 'queued', deliveredTurnId: null })
      .where(and(eq(duetCrossings.deliveredTurnId, turnId), eq(duetCrossings.status, 'delivered')));
  }
  return changed.length;
}

/** How stale `lastSeenAt` may get before a read writes it again. */
export const SEEN_EVERY_MS = 60 * 1000;

/**
 * The reader is reading this playthrough now (pauses.ts: a due reply never
 * sets aside a beat they read in the last 10 minutes). Their own session
 * only, and at most once a minute, so frequent reads cost a no-op UPDATE.
 */
export async function markSeen(
  tx: Executor,
  userId: string,
  sessionId: string,
  now = new Date()
): Promise<void> {
  await tx
    .update(storylineSessions)
    .set({ lastSeenAt: now })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        eq(storylineSessions.userId, userId),
        or(
          isNull(storylineSessions.lastSeenAt),
          lt(storylineSessions.lastSeenAt, new Date(now.getTime() - SEEN_EVERY_MS))
        )
      )
    );
}
