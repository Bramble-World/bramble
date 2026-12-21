import { applyChoiceAct, writesOnAnswer } from '@/lib/phone/apply-act';
import { db } from '@/index';
import {
  AppError,
  ConflictError,
  InternalServerError,
  NotFoundError,
  ReplyFlaggedError,
  ReplyNotTypableError,
  SetAsideLostError,
  StoryNotCurrentError,
  UpstreamBusyError,
  ValidationError,
} from '@/lib/utils/errors';
import { getReplyCheck, type ReplyCheck } from '@/lib/onboarding/safety';
import {
  beatIsTypable,
  normaliseTypedReply,
  typedLengthBucket,
  typedReplySurface,
} from './typed-reply';
import { failureCode } from '@/lib/life/shown';
import { assertUnderReplyFlagLimit, countReplyFlag } from './reply-flags';
import * as storylineReader from '../storylines/storylines.reader';
import * as timelineReader from '../timeline/timeline.reader';
import * as reader from './sessions.reader';
import * as writer from './sessions.writer';
import { Executor } from '../executor';
import { NewTurn, PublicSession, TurnWithChoices } from './sessions.types';
import { dueFor, sweepAction } from '../generation/pauses';
import { storylineSessions, storyTurns } from '@/db/schema/tables';
import { and, eq } from 'drizzle-orm';
import { track } from '@/lib/analytics/analytics';
import { rollForAnswer, trackRoll } from '../life/roll.service';
import type { StoredRoll } from '@/lib/life/roll';

export const findIdleSessions = reader.findIdleSessions;
export const listSessions = reader.listSessions;

/**
 * Begins a playthrough, optionally at a beat the reader picked.
 *
 * `fromEventId` is what makes the world screen's "play from here" work: the
 * reader is shown twenty moments and starts a session at the one they chose.
 * The session's playhead lands **on** that beat, so the story continues from it —
 * the same relationship an ordinary new session has with the first beat.
 *
 * Starting a *new* session rather than moving an existing one is deliberate and
 * is what keeps `raisePlayheadTo` monotonic. A reader who picked an earlier beat
 * than they had reached would otherwise need the playhead walked backwards, and
 * that guard exists so a retried `generateConsequences` cannot do exactly that.
 * A fresh session has nowhere to walk back from.
 */
export async function startSession(
  userId: string,
  storylineId: string,
  fromEventId?: string
): Promise<PublicSession> {
  const storyline = await storylineReader.getStoryline(userId, storylineId);
  if (!storyline) throw new NotFoundError('Storyline', storylineId);
  if (storyline.status !== 'ready') {
    throw new ValidationError(`This storyline is not ready to play (status: ${storyline.status})`);
  }

  // Resolved against *this* storyline, which is what stops an event id from one
  // story positioning a session in another. The storyline was proved to be the
  // reader's above, so pairing the two is the whole of the ownership check.
  const startAt = fromEventId
    ? await timelineReader.narrativeOrderOf(storylineId, fromEventId)
    : null;
  if (fromEventId && startAt === null) throw new NotFoundError('Event', fromEventId);

  // One transaction, because a session inserted at playhead 0 is a session that
  // would render no history at all — the two writes are one fact.
  return db.transaction((tx) => insertSessionIn(tx, userId, storylineId, startAt, fromEventId));
}

/**
 * Creates a playthrough inside a caller's transaction.
 *
 * Split out so the find-or-create in `resumeOrStart` can hold one lock across
 * both the look-up and the insert. Two taps on the same moment would otherwise
 * both find nothing, both insert, and split the reader's progress across two
 * playthroughs of one beat.
 */
async function insertSessionIn(
  tx: Executor,
  userId: string,
  storylineId: string,
  startAt: number | null,
  fromEventId?: string
): Promise<PublicSession> {
  const session = await writer.insertSession(tx, userId, storylineId, fromEventId);

  if (startAt === null) {
    // Lands on the first beat: a new session has nothing above 0 but the
    // timeline itself, so the ordinary step does the initialising and there is
    // no separate first-run branch to keep in sync.
    await writer.advancePlayhead(tx, session.id);
  } else {
    // A raise rather than a set, and it is one here too: the session was just
    // created at 0, so every real beat is above it.
    await writer.raisePlayheadTo(tx, session.id, startAt);
  }

  const started = await reader.getSessionIn(tx, userId, session.id);
  if (!started) throw new NotFoundError('Session', session.id);
  return started;
}

/**
 * The playthrough a reader is currently in, if any.
 *
 * "Most recently created" is the rule the lab page already uses inline
 * (`allSessions.at(-1)`). Moving it here makes it one definition rather than a
 * convention each caller re-derives — and the API is about to be a second
 * caller, so the moment to do that is now.
 */
export async function currentSession(
  userId: string,
  storylineId: string
): Promise<PublicSession | null> {
  const sessions = await reader.listSessions(userId, storylineId);
  return sessions.at(-1) ?? null;
}

/**
 * Refuses a playthrough put away for the player's own story (the season swap,
 * `shelvedAt` or `droppedAt`): 409 `STORY_NOT_CURRENT`. Under the session's
 * lock, so it can't be put away between this check and the write.
 */
export async function assertSessionCurrent(tx: Executor, sessionId: string): Promise<void> {
  if (await reader.isPutAway(tx, { sessionId })) throw new StoryNotCurrentError();
}

/**
 * Opens the storyline for play, resuming rather than restarting by default.
 *
 * A client that taps "start" twice — a double tap, a retried request, a screen
 * restored from the background — would otherwise get two playthroughs of the
 * same storyline, each with its own playhead, and the reader would silently lose
 * their place. Resuming is what almost every caller means.
 *
 * `mode: 'new'` keeps deliberate replays available, which is the other half of
 * what sessions are for.
 */
export async function resumeOrStart(
  userId: string,
  storylineId: string,
  mode: 'resume' | 'new' = 'resume',
  fromEventId?: string
): Promise<PublicSession> {
  if (!fromEventId) {
    if (mode === 'resume') {
      const existing = await currentSession(userId, storylineId);
      // Put away for the player's own story (the season swap): not resumed here.
      if (existing && (existing.shelvedAt || existing.droppedAt)) throw new StoryNotCurrentError();
      if (existing) return existing;
    }
    return startSession(userId, storylineId);
  }

  // Validated here rather than inside the transaction, so a bad id costs a read
  // instead of a lock. `startSession` re-checks on the create path.
  const storyline = await storylineReader.getStoryline(userId, storylineId);
  if (!storyline) throw new NotFoundError('Storyline', storylineId);
  if (storyline.status !== 'ready') {
    throw new ValidationError(`This storyline is not ready to play (status: ${storyline.status})`);
  }
  const startAt = await timelineReader.narrativeOrderOf(storylineId, fromEventId);
  if (startAt === null) throw new NotFoundError('Event', fromEventId);

  if (mode === 'new') {
    return db.transaction((tx) => insertSessionIn(tx, userId, storylineId, startAt, fromEventId));
  }

  // One playthrough per moment. The look-up and the insert share a transaction
  // and a lock, because without them two taps on the same moment both find
  // nothing, both insert, and the reader's progress is split across two
  // playthroughs of one beat with no way to merge them.
  return db.transaction(async (tx) => {
    await reader.lockStorylineForSessions(tx, storylineId);

    const existing = await reader.latestSessionFromEvent(tx, userId, storylineId, fromEventId);
    if (existing) return existing;

    return insertSessionIn(tx, userId, storylineId, startAt, fromEventId);
  });
}

export async function getSession(userId: string, sessionId: string): Promise<PublicSession> {
  const session = await reader.getSession(userId, sessionId);
  if (!session) throw new NotFoundError('Session', sessionId);
  return session;
}

export async function getOpenTurn(
  userId: string,
  sessionId: string
): Promise<TurnWithChoices | null> {
  await getSession(userId, sessionId);
  return reader.getOpenTurn(db, sessionId);
}

/**
 * Presents the next beat, or returns the one already awaiting an answer.
 *
 * Get-or-create rather than create, because a session has at most one open turn
 * (enforced since PR #23) and a retried or duplicated request should return the
 * decision the user is already looking at rather than fail. That matters most
 * for the caller this exists for: generating a turn costs a model call, and a
 * lost response must not produce a second one.
 *
 * The check and the write share a transaction so two concurrent callers cannot
 * both find nothing open and both insert; the loser hits the unique index.
 */
export type OpenTurnDeps = {
  /**
   * Called only when this call actually wrote the turn.
   *
   * Get-or-create hides which branch ran, and a caller cannot tell from the
   * result — `PublicTurn` does not even carry `createdAt`. That matters for
   * anything counting beats: the resumed branch and the race loser both return
   * a perfectly good turn that this call did not produce, and counting those
   * would inflate every figure derived from them.
   *
   * Mirrors `onStorylineCreated` in `extractStoryline`, which exists for the
   * same reason. Awaited, and whatever it does must not throw.
   */
  onCreated?: (turn: TurnWithChoices) => Promise<void>;
  /**
   * A beat written while a reply is pending and not yet due (the story goes
   * on, pauses.ts): the reply stays owed. Every other beat written is the reply.
   */
  keepsReplyDue?: boolean;
  /**
   * The open beat to set aside for this one, the reply that came due while
   * the reader was away (pauses.ts): marked here, in the same transaction.
   * Any other open beat is returned as usual.
   */
  setAside?: string;
};

export async function openTurn(
  userId: string,
  sessionId: string,
  turn: NewTurn,
  deps: OpenTurnDeps = {}
): Promise<TurnWithChoices> {
  // A turn with nothing to choose is a dead end, and a dead end is what a
  // shipped client cannot recover from: a screen with no buttons and no next
  // request to make. `turnOutputSchema` already enforces `.min(2)` on the model,
  // so nothing on the live path reaches this — but an empty array was writable
  // through here, and the only reason it never shipped was that no client
  // existed to be killed by it.
  //
  // Zero, not `< 2`: one option is a degenerate turn but a renderable one, and
  // the minimum that makes a turn interesting belongs to the model's schema
  // rather than to the column's integrity.
  //
  // The one exception is the story's ending, which is a different kind of turn
  // rather than a dead end: it is never answered, and the session is marked
  // ended with it, so a client knows to show "the end" instead of buttons.
  if (turn.isEnding) {
    if (turn.choices.length > 0) throw new ValidationError('An ending offers no choices');
  } else if (turn.choices.length === 0) {
    throw new ValidationError('A turn must offer at least one choice');
  }

  await getSession(userId, sessionId);

  return db.transaction(async (tx) => {
    // The session first, as answering takes it first (`answerTurn`: the
    // session, then the turn), so the two never deadlock. Always, since the
    // season swap: taking the player's own story at a break holds this lock
    // while it shelves the season, so a beat written meanwhile is either in
    // before it (and the break is gone) or refused here, never saved (or
    // charged: battery is counted from saved beats) into a shelved season.
    await writer.lockSession(tx, sessionId);
    await assertSessionCurrent(tx, sessionId);

    // An ended story has nothing more to write; whoever asks gets its ending.
    const ending = await reader.getEndingTurn(tx, sessionId);
    if (ending) return ending;

    // The beat to set aside must still be unanswered: if the reader answered it
    // while the reply was being written, the reply would ignore their answer.
    // Rolled back; their own request writes the reply after it (pauses.ts).
    // Nor may the reader have come back to it since the sweep read the session:
    // read again under the lock, by the same rule (`sweepAction`), so a beat
    // they're on now is never taken from them.
    if (deps.setAside) {
      const [here] = await tx
        .select({
          lastActiveAt: storylineSessions.lastActiveAt,
          lastSeenAt: storylineSessions.lastSeenAt,
          openTurnAt: storyTurns.createdAt,
        })
        .from(storyTurns)
        .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
        .where(and(eq(storyTurns.id, deps.setAside), eq(storyTurns.sessionId, sessionId)));
      const away =
        here !== undefined &&
        sweepAction({ ...here, now: new Date(), goesOn: 'on' }) === 'set_aside';
      if (!away || (await writer.setTurnAside(tx, deps.setAside)) === 0) {
        throw new SetAsideLostError();
      }
    }

    const open = await reader.getOpenTurn(tx, sessionId);
    if (open) return open;

    const turnOrder = await reader.nextTurnOrder(tx, sessionId);
    const turnId = await writer.insertTurn(tx, sessionId, turnOrder, turn);
    if (turn.isEnding) await writer.markSessionEnded(tx, sessionId);
    // A life's beat moves the life's clock with it (the life game).
    if (turn.life) await writer.advanceLifeClock(tx, sessionId, turn.life);
    // Someone in the cast dies in this situation (the life game, deaths.ts).
    if (turn.life?.died) {
      await writer.markCastDied(tx, sessionId, {
        characterId: turn.life.died.characterId,
        age: turn.life.age,
        date: turn.life.date,
      });
    }
    // A beat written is the reply that was owed, whoever wrote it: the reply
    // sweep, or the reader asking once it was due and before the sweep ran.
    if (!deps.keepsReplyDue) await writer.clearReplyDue(tx, sessionId);
    // Read back rather than assembled here, so a fresh turn and a resumed one
    // are the same shape by construction — surfaces resolved, choices ordered.
    const written = await reader.getTurn(tx, turnId);
    if (!written)
      throw new InternalServerError(`Turn ${turnId} vanished inside its own transaction`);

    // Inside the transaction, so a turn that is rolled back is never counted as
    // played. The hook is documented as non-throwing; `track` swallows its own
    // failures precisely so a telemetry problem cannot roll back a reader's turn.
    await deps.onCreated?.(written);

    return written;
  });
}

/**
 * Records the user's decision.
 *
 * This is the fast, user-visible half of answering a turn. Everything it does is
 * one guarded UPDATE plus the session touch, both in one short transaction — no
 * model call happens here, because the user is waiting and because a failure
 * afterwards must not undo their answer.
 *
 * `lastActiveAt` is touched here and nowhere else. It means "the user answered",
 * not "something happened to this session".
 */
export async function answerTurn(
  userId: string,
  turnId: string,
  choiceId: string
): Promise<TurnWithChoices> {
  const { turn, roll } = await db.transaction(async (tx) => {
    // The session first, as consequences settling after the last beat take it
    // first too: they may be writing it right now. See `lockSession`.
    await writer.lockSessionOfTurn(tx, turnId);
    if (await reader.isPutAway(tx, { turnId })) throw new StoryNotCurrentError();
    const answered = await writer.answerTurnGuarded(tx, userId, turnId, choiceId);

    if (!answered) {
      // The guard covers four cases in one statement, so the reason is worked
      // out only once it has already failed — off the happy path, where an extra
      // read costs nothing and a clear error is worth a lot.
      // An ending is never answered. Refused as a conflict rather than a bad
      // choice: the request is well-formed, the story is just over.
      const refused = await reader.getTurnForUser(tx, userId, turnId);
      if (refused?.isEnding) {
        throw new ConflictError('This story has ended');
      }
      // Set aside for a reply that came due while the reader was away (pauses.ts).
      if (refused?.setAsideAt) {
        throw new ConflictError('This beat was set aside for a reply');
      }
      if (!(await reader.turnIsUnanswered(tx, turnId))) {
        // Self-reconciling: a retry of a request whose response was lost finds
        // its own answer already recorded. Failing that with a 409 would strand
        // a client on an operation that succeeded, with no way to tell the two
        // apart — and the retry is the likeliest caller, not the rarest, since
        // the client fires the next turn immediately after answering.
        //
        // Scoped read: `storyTurns` has no owner column, so an unscoped one here
        // would answer "yes, already answered" about a stranger's turn.
        const existing = await reader.getTurnForUser(tx, userId, turnId);
        if (existing?.selectedChoiceId === choiceId) return { turn: existing, roll: null };
        throw new ConflictError('This turn has already been answered');
      }
      if (!(await reader.choiceBelongsToTurn(tx, turnId, choiceId))) {
        throw new ValidationError('That choice was not offered on this turn');
      }
      // Unanswered, the choice is real, so the session is not the caller's.
      throw new NotFoundError('Turn', turnId);
    }

    await settleAnswer(tx, answered.sessionId);

    const turn = await reader.getTurn(tx, turnId);
    if (!turn) throw new NotFoundError('Turn', turnId);

    // A life's choice is rolled as it's picked (the life game): once, here,
    // on the answer that made the turn answered. Nothing for a story's turn.
    const roll = await rollForAnswer(tx, userId, turn, choiceId);

    // A request in tab answered: the pick is what pays or declines it (tab's
    // history reads it back, `ledger.ts`), so there is nothing more to write.
    // Counted here, on the answer that made the turn answered, never on a retry.
    const request = turn.surfaces.findIndex(
      (s) => s.type === 'bank_transaction' && s.kind === 'request'
    );
    if (request >= 0) {
      const act = turn.choices.find((c) => c.id === choiceId)?.act;
      const outcome =
        act?.surface === request ? (act.type === 'bank_pay' ? 'paid' : 'declined') : 'other';
      await track(userId, { name: 'tab_request_answered', properties: { outcome } });
    }

    // What the choice writes in a phone app (accepting an invite puts it on
    // soon's calendar), in this same transaction, so the calendar can never
    // disagree with the story. Only on the answer that made the turn answered.
    if (writesOnAnswer(turn.choices.find((c) => c.id === choiceId)?.act)) {
      const storylineId = await reader.storylineIdOfSession(tx, answered.sessionId);
      if (storylineId) await applyChoiceAct(tx, userId, turn, storylineId, choiceId);
    }

    await pauseIfDue(tx, userId, answered.sessionId, turn);
    return { turn, roll };
  });
  // Counted now the answer is saved: a rolled-back roll was never made.
  await trackRoll(userId, roll);
  return turn;
}

/**
 * What answering a turn writes besides the answer, in its transaction: the
 * session's idle clock, a morning text dropped, the playhead.
 */
async function settleAnswer(tx: Executor, sessionId: string): Promise<void> {
  await writer.touchSession(tx, sessionId);
  // They're here, playing: a morning text set for them is dropped, due or
  // not (morning-text.ts), and doesn't count toward the day's one. If the
  // reply sweep is writing it now, its set-aside of this beat fails on this
  // answer (`SetAsideLostError`) and nothing is written.
  await writer.dropMorningText(tx, sessionId);
  // Third write of the three that make up answering a turn (invariants.md §5).
  // The beat the reader has just lived through becomes history for the next
  // turn; skip it and the playthrough's view of its own story freezes.
  await writer.advancePlayhead(tx, sessionId);
}

/**
 * The story pauses here: the next beat is someone replying later, in real
 * time, so none is written until it's due (pauses.ts). Only on the answer
 * that made the turn answered: a repeat of the same answer returns before it.
 */
async function pauseIfDue(
  tx: Executor,
  userId: string,
  sessionId: string,
  turn: TurnWithChoices
): Promise<void> {
  const kind = turn.replyLater;
  if (kind === 'soon' || kind === 'tonight' || kind === 'tomorrow') {
    const due = await dueFor(tx, userId, kind);
    await writer.setReplyDue(tx, sessionId, due, kind);
    await track(userId, { name: 'reply_paused', properties: { delay: kind } });
  }
}

export type TypedAnswerOptions = {
  /** The app shows phone apps (`ClientSurfaces.phoneApps`): a DM beat takes a typed reply. */
  phoneApps: boolean;
  /** An account on an app that can type (`ClientSurfaces.typing`). */
  typing: boolean;
  /** The app plays lives (`ClientSurfaces.lives`): a life's group chat takes a typed reply. */
  lives?: boolean;
  /** The reply check. The process's own (`getReplyCheck`) unless a test says. */
  check?: ReplyCheck;
};

/**
 * Answers a turn with the reader's own words instead of a choice offered
 * (`POST .../answer` with `text`). The words are normalised (400 if they
 * can't be sent), the beat checked (`typable`), then moderation runs, outside
 * any transaction: flagged (`REPLY_FLAGGED`, `care` or `blocked`) or not
 * checked (`UPSTREAM_BUSY`), nothing is written. Passed, one transaction
 * locks the session, checks it all again, writes the reply as a choice of its
 * own (`turn_choices.typed`) and answers the turn with it, exactly as a
 * choice is answered (`answerTurn`) but with no act to apply.
 *
 * Self-reconciling like `answerTurn`: the same words again on a turn already
 * answered with them return it (200), without moderating them again; anything
 * else on an answered turn is a 409.
 *
 * The words are never logged, never put in an error or its cause, and never
 * sent to analytics (`reply_typed` carries an outcome and a length bucket).
 */
export async function answerTypedTurn(
  userId: string,
  sessionId: string,
  turnId: string,
  rawText: string,
  { phoneApps, typing, lives = false, check = getReplyCheck() }: TypedAnswerOptions
): Promise<TurnWithChoices> {
  const text = normaliseTypedReply(rawText);

  // Read once before moderating, so a beat that can't take the reply (or a
  // retry of one already sent) costs no moderation call.
  const before = await reader.getTurnForUser(db, userId, turnId);
  // Another session's turn reads as no turn, as on the choice path.
  if (!before || before.sessionId !== sessionId) throw new NotFoundError('Turn', turnId);
  const told = (outcome: 'sent' | 'held' | 'unchecked' | 'not_typable') =>
    track(userId, {
      name: 'reply_typed',
      properties: {
        outcome,
        length_bucket: typedLengthBucket(text),
        surface: typedReplySurface(before.surfaces),
        turn_order: before.turnOrder,
      },
    });
  const refusal = typedRefusal(before, text, { phoneApps, typing, lives });
  if (refusal === 'same') return before;
  if (refusal) {
    if (refusal instanceof ReplyNotTypableError) await told('not_typable');
    throw refusal;
  }
  if (await reader.isPutAway(db, { turnId })) throw new StoryNotCurrentError();

  await assertUnderReplyFlagLimit(userId);
  const verdict = await check(text);
  if (verdict.verdict === 'care' || verdict.verdict === 'blocked') {
    await countReplyFlag(userId);
    // A count, for the logs: the kind only, never who or what.
    console.log(JSON.stringify({ event: 'reply_held', kind: verdict.verdict }));
    await told('held');
    throw new ReplyFlaggedError(verdict.verdict);
  }
  if (verdict.verdict === 'unchecked') {
    await told('unchecked');
    throw new UpstreamBusyError(verdict.retryAfter);
  }

  let answered: { turn: TurnWithChoices; fresh: boolean; roll?: StoredRoll | null };
  try {
    answered = await db.transaction(async (tx) => {
      // The session first, as `answerTurn` and the consequence step take it.
      await writer.lockSessionOfTurn(tx, turnId);
      if (await reader.isPutAway(tx, { turnId })) throw new StoryNotCurrentError();
      // Again under the lock: it may have been answered, set aside or ended
      // while the words were being checked.
      const now = await reader.getTurnForUser(tx, userId, turnId);
      if (!now) throw new NotFoundError('Turn', turnId);
      const late = typedRefusal(now, text, { phoneApps, typing, lives });
      if (late === 'same') return { turn: now, fresh: false };
      if (late) throw late;

      const choiceId = await writer.insertTypedChoice(tx, turnId, text);
      const recorded = await writer.answerTurnGuarded(tx, userId, turnId, choiceId);
      // Can't happen under the lock with the checks above; refused rather than
      // leaving a typed row that answers nothing.
      if (!recorded) throw new ConflictError('This turn has already been answered');
      await settleAnswer(tx, recorded.sessionId);
      const turn = await reader.getTurn(tx, turnId);
      if (!turn) throw new NotFoundError('Turn', turnId);
      // In a life, their own words are rolled as the riskiest choice offered.
      const roll = await rollForAnswer(tx, userId, turn, choiceId);
      await pauseIfDue(tx, userId, recorded.sessionId, turn);
      return { turn, fresh: true, roll };
    });
  } catch (error) {
    // Refused under the lock (the beat changed while the words were checked).
    if (error instanceof ReplyNotTypableError) await told('not_typable');
    if (error instanceof AppError) throw error;
    // Anything else is a failed query, and a failed query's error carries its
    // parameters: the words. Logged and thrown as a fixed error with no
    // cause, so they reach neither the logs nor Sentry.
    console.error(JSON.stringify({ event: 'typed_reply_write_failed', as: failureCode(error) }));
    throw new InternalServerError('The reply could not be saved');
  }

  if (answered.fresh) await told('sent');
  // Counted now the answer is saved: a rolled-back roll was never made.
  await trackRoll(userId, answered.roll ?? null);
  return answered.turn;
}

/**
 * Why this turn can't be answered with these words now, or `same` when it
 * already was (a retry), or null when it can.
 */
function typedRefusal(
  turn: TurnWithChoices,
  text: string,
  { phoneApps, typing, lives }: { phoneApps: boolean; typing: boolean; lives: boolean }
): 'same' | ConflictError | ReplyNotTypableError | null {
  if (turn.selectedChoiceId !== null) {
    const chosen = turn.choices.find((choice) => choice.id === turn.selectedChoiceId);
    if (chosen?.typed && chosen.reply === text) return 'same';
    return new ConflictError('This turn has already been answered');
  }
  // Set aside for a reply that came due while the reader was away (pauses.ts).
  if (turn.setAsideAt) return new ConflictError('This beat was set aside for a reply');
  if (!typing || !beatIsTypable(turn, { phoneApps, groups: lives })) {
    return new ReplyNotTypableError();
  }
  return null;
}

/**
 * Where a playthrough is, and what to show — the resume probe.
 *
 * Four states with one remedy each: answer, ask for a turn, wait, or read the
 * ending and move on. A client that died between
 * answering and having consequences written, one that died after, and a session
 * that has only just started are all `awaiting_turn`: the remedy is identical, so
 * telling them apart would give a shipped binary a branch to get wrong forever.
 *
 * Free and instant on purpose — no model call — so a client can call it on every
 * launch rather than guessing from local state.
 */
export async function sessionSnapshot(
  userId: string,
  sessionId: string
): Promise<{
  session: PublicSession;
  state: 'awaiting_answer' | 'awaiting_turn' | 'blocked' | 'ended';
  turnsAnswered: number;
  turn: TurnWithChoices | null;
  /**
   * Every turn already answered, oldest first.
   *
   * The reader is resuming a moment they opened days ago, so the screen has to
   * show them what they have already lived through rather than dropping them
   * into a narrative that refers to decisions they cannot see.
   */
  history: TurnWithChoices[];
}> {
  const session = await getSession(userId, sessionId);

  const [storyline, open, turnsAnswered, history] = await Promise.all([
    storylineReader.getStoryline(userId, session.storylineId),
    // An ended session shows its ending where an open turn would go.
    session.endedAt ? reader.getEndingTurn(db, sessionId) : reader.getOpenTurn(db, sessionId),
    reader.countAnsweredTurns(db, sessionId),
    reader.listAnsweredTurns(db, sessionId),
  ]);

  // A storyline can fail after a session has begun, so this is a live check
  // rather than something settled at start. `blocked` still carries the open
  // turn if there is one — it is already the reader's to see, and hiding it
  // would blank a screen they were mid-way through.
  //
  // `ended` comes first: a finished story stays finished whatever happens to
  // its storyline afterwards, and its ending is already the reader's.
  const state = session.endedAt
    ? 'ended'
    : !storyline || storyline.status !== 'ready'
      ? 'blocked'
      : open
        ? 'awaiting_answer'
        : 'awaiting_turn';

  return { session, state, turnsAnswered, turn: open, history };
}
