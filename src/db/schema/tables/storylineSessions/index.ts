import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { StoredEnding } from '@/lib/endings/ending';
import { storylines } from '../storylines';
import { timestamps } from '../../../util/timestamps';
import { users } from '../users';
import { events } from '../events';
import { storyTemplates } from '../storyTemplates';
import { persons } from '../persons';

/**
 * Why the storyteller picked a next story (`src/lib/life/storyteller.ts`, whose
 * `PICK_REASONS` must match): the player's own story from ChatGPT or for two,
 * a repair arc, someone of theirs reaching out while their social standing is
 * low (reconnect), someone in their main cast they haven't seen in a while
 * reaching out (`drift`: a repair arc only drift calls for, capped), relief after a heavy story or while their mood is low, a
 * twist after a light one, the best fit for their cast, the deck's usual
 * order, or a season the player shelved for their own story (`resume`).
 */
export const nextPickReasonEnum = pgEnum('next_pick_reason', [
  'chatgpt',
  'duet',
  'repair',
  'reconnect',
  'drift',
  'relief',
  'twist',
  'fit',
  'deck',
  'resume',
]);

export const storylineSessions = pgTable(
  'storyline_sessions',
  {
    id: uuid().primaryKey().defaultRandom(),
    storylineId: uuid('storyline_id')
      .notNull()
      .references(() => storylines.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lastActiveAt: timestamp('last_active_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * When the reader last read this playthrough (`GET /sessions/{id}`, `/world`
     * returning it as `current`, `POST .../turn`), at most once a minute
     * (`markSeen`). A due reply never sets aside a beat they read in the last
     * 10 minutes (pauses.ts). Null until first read after it was added.
     */
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    /**
     * How far this playthrough has advanced through the storyline's timeline.
     *
     * Holds a `events.narrativeOrder`, and the turn prompt is shown only beats at
     * or below it — without this the model receives the whole source
     * conversation, including events the reader has not reached, and narrates
     * those instead of inventing what happens next.
     *
     * `0` means "before everything", matching the convention `gapOrderAfter`
     * already uses for an empty timeline. It only ever rises; see invariants.md §6.
     */
    playheadOrder: integer('playhead_order').notNull().default(0),

    /**
     * The beat this playthrough was opened at, when the reader picked one.
     *
     * Null for a session begun from the top, which is every session created
     * before the world screen existed and every one started without a moment.
     *
     * It is the resume key. The reader taps a moment, leaves, taps the same
     * moment a week later and expects to find their playthrough — so "which
     * session is this one" has to be answerable from the id they tapped, and
     * `playheadOrder` cannot answer it: it moves as they play, so a session
     * opened at beat 5 and played to beat 9 is indistinguishable from one opened
     * at 9.
     *
     * `set null` rather than cascade: if the beat is deleted the playthrough is
     * still a real thing the reader did, and erasing it would be a worse answer
     * than orphaning it. It simply stops being resumable from a moment that no
     * longer exists.
     */
    /*
     * The explicit AnyPgColumn return type is required, not stylistic. This
     * closes a cycle — sessions reference events, events reference storyTurns,
     * and storyTurns reference sessions — so inferring any one of them needs the
     * others resolved first and TypeScript falls back to `any` (TS7022). The
     * same annotation on `storyTurns.selectedChoiceId` exists for the same
     * reason. The arrow alone only defers evaluation at runtime; it does nothing
     * for the type checker, and the symptom is distant: unrelated files start
     * reporting implicit `any` on perfectly ordinary callbacks.
     */
    startedFromEventId: uuid('started_from_event_id').references((): AnyPgColumn => events.id, {
      onDelete: 'set null',
    }),

    /**
     * When this playthrough's ending was written. Null while the story is going.
     *
     * Set in the same transaction as the ending turn, so an ended session always
     * has one to show.
     */
    endedAt: timestamp('ended_at', { withTimezone: true }),

    /**
     * How the story ended, for the notebook's ending page: a title, two
     * sentences, the choices that led there and a few facts.
     *
     * Written once, after the ending turn, by a model that is shown only this
     * playthrough — so unlike `storylines.arc_summary` it describes nothing the
     * reader hasn't lived. Null until it's written, which is moments after the
     * ending. A failed write is tried again by the next read of the session and
     * by the ending sweep, up to `ENDING_MAX_ATTEMPTS` in all.
     */
    ending: jsonb().$type<StoredEnding>(),
    /**
     * How many times writing `ending` has been started, and when the last one
     * was. Together they are the lease that keeps two web pods (or a pod and
     * the sweep) from paying for the same ending at once: an attempt is claimed
     * by a conditional UPDATE only when the last one is older than
     * `ENDING_LEASE_MS`, and never past the cap. See `ending.service.ts`.
     */
    endingAttempts: integer('ending_attempts').notNull().default(0),
    endingAttemptedAt: timestamp('ending_attempted_at', { withTimezone: true }),

    /**
     * When this playthrough's cast was last judged into tiers
     * (`persons.cast_tier`), and the attempts at it: the same lease as the
     * ending's, so the sweep and the backfill never pay for one judgment twice.
     * A story judged before it ended (the backfill) is judged again once it
     * has; the backfill's attempts aren't counted. Null until judged; a failure
     * never touches the ending or the story. See `cast.service.ts`.
     */
    castJudgedAt: timestamp('cast_judged_at', { withTimezone: true }),
    castAttempts: smallint('cast_attempts').notNull().default(0),
    castAttemptedAt: timestamp('cast_attempted_at', { withTimezone: true }),

    /**
     * When the standings backfill read this playthrough into life state (the
     * people in it start from what already happened, `standings.backfill.ts`),
     * and when it last claimed it: a lease, so two runs never pay for one story
     * twice. Set in the same transaction as what it writes, so a failed attempt
     * leaves it null and nothing written. Only ever set on a ChatGPT story's
     * session, once.
     */
    standingsBackfilledAt: timestamp('standings_backfilled_at', { withTimezone: true }),
    standingsBackfillAttemptedAt: timestamp('standings_backfill_attempted_at', {
      withTimezone: true,
    }),

    /**
     * The pool story offered after this one ended, chosen once so the card the
     * reader saw and the story they get are the same. `set null` if it leaves
     * the pool before they start it; a new one is chosen then.
     */
    nextTemplateId: uuid('next_template_id').references((): AnyPgColumn => storyTemplates.id, {
      onDelete: 'set null',
    }),
    /**
     * Why the storyteller picked `next` (`src/lib/life/storyteller.ts`), for
     * players `STORYTELLER` covers; null for everyone else. Chosen with
     * `nextTemplateId`, in the same write. A code, never text.
     */
    nextPickReason: nextPickReasonEnum('next_pick_reason'),
    /**
     * Who `next` was picked for (a repair arc): recasting casts them. Always one
     * of this player's own persons; `set null` if they go.
     */
    nextFocusPersonId: uuid('next_focus_person_id').references((): AnyPgColumn => persons.id, {
      onDelete: 'set null',
    }),
    /**
     * People recasting leaves out of `next`: they were in the heavy story that
     * just ended, and this one may be heavy too. The player's own persons; one
     * deleted since is simply nobody.
     */
    nextAvoidPersonIds: uuid('next_avoid_person_ids').array(),
    /** The playthrough started from `next`, so starting it twice starts it once. */
    nextSessionId: uuid('next_session_id').references((): AnyPgColumn => storylineSessions.id, {
      onDelete: 'set null',
    }),

    /**
     * Someone in the story replies later, in real time: until then no next beat
     * is written for this playthrough, and at it the reply sweep writes it and
     * says so by notification. Set when a beat with `reply_later` is answered,
     * cleared when its reply is written. `reply_due_kind` is that beat's
     * `reply_later`, so the app can say roughly when without reading the turn.
     */
    replyDueAt: timestamp('reply_due_at', { withTimezone: true }),
    replyDueKind: text('reply_due_kind'),
    /**
     * When the last morning text given in this playthrough was due
     * (morning-text.ts): a new player away between beats hears from someone
     * in the story the next day. The text itself is `reply_due_at` with
     * `reply_due_kind` `morning`; this stays once it's written, so a player
     * gets at most one per local day it lands on, across their stories, and
     * is cleared when one is dropped before it lands (they came back first),
     * which then doesn't count. Null until one is set.
     */
    morningTextDueAt: timestamp('morning_text_due_at', { withTimezone: true }),

    /**
     * This playthrough is told in episodes (story-phase.ts): four of about five
     * beats, with a break between them. Decided once, when it starts (a pool
     * or ChatGPT story, while `EPISODES` covers the player), so flipping the
     * switch never changes a story mid-way. False for every playthrough
     * started before episodes existed.
     */
    episodic: boolean().notNull().default(false),

    /**
     * The season swap (next.service.ts): the player took their own ChatGPT
     * story at this pool season's episode break, so the season waits on the
     * shelf to be resumed later (`resume`). Never `current`, and skipped by
     * the reply and push sweeps while shelved (invariants.md). Cleared when it
     * is resumed, or dropped when shelving another leaves more than
     * `MAX_SHELVED` on the shelf (the oldest goes). One shelved longer than
     * `SHELF_DAYS` stays shelved but is never offered again, and goes when two
     * newer ones push it off. A shelved season hasn't ended (the CHECK below).
     * `shelved_episode` is the episode it was shelved after.
     */
    shelvedAt: timestamp('shelved_at', { withTimezone: true }),
    shelvedEpisode: smallint('shelved_episode'),
    /**
     * When a shelved season was taken up again. Its break (the beat it was
     * shelved at) is read as over once this is after that beat, so the app
     * shows no second break card, and the next beat (episode N+1, beat 1) is
     * free, like a next story's first.
     */
    resumedAt: timestamp('resumed_at', { withTimezone: true }),
    /**
     * Never to be played again: a first story replaced by the player's own
     * story at its episode break, or a shelved season dropped from the shelf.
     * Never `current`, never resumed, skipped by the sweeps.
     */
    droppedAt: timestamp('dropped_at', { withTimezone: true }),

    /**
     * The life clock (the life game): set together when a life starts, and
     * null on every story's playthrough. `age` is the character's age now
     * (16 at the start), `stage` the life stage it falls in (1–6,
     * `src/lib/life/stages.ts`), and `lifeDate` the date it is in the life,
     * which starts on the real day the life was started and runs forward with
     * the life, not with the calendar. A session with a `stage` is a life's.
     */
    age: smallint(),
    stage: smallint(),
    lifeDate: date('life_date'),
    /**
     * The day the life started, which is the character's 16th birthday: their
     * age is counted from it (`ageOn`, src/lib/life/clock.ts). Set with the
     * clock and never moved.
     */
    lifeStartedOn: date('life_started_on'),
    /**
     * What is permanently true of the life so far, newest last
     * (`LifeFact[]`, src/lib/life/play.ts), written by its consequences and
     * read into every later situation. Capped (`MAX_LIFE_FACTS`).
     */
    lifeFacts: jsonb('life_facts').$type<unknown>(),
    /**
     * Each finished stage in a few sentences, by stage number
     * (`Record<string, string>`), written once the life has moved past it:
     * what a later situation is shown in place of that stage's beats.
     */
    lifeSummaries: jsonb('life_summaries').$type<unknown>(),
    /**
     * Who the character is into (`men`, `women` or `both`), decided by the
     * player's first romantic choice and never assumed before it. Null until
     * then.
     */
    lifeInto: text('life_into'),
    /**
     * When the life's twist was revealed to the player: set with the beat the
     * writer marked as the reveal (`revealsTwist`), once. Null until then,
     * and while it is null nothing the life sends the app may give the twist
     * away (`leaksTwist`).
     */
    twistRevealedAt: timestamp('twist_revealed_at', { withTimezone: true }),
    /**
     * Per empty bar, the beat (`turn_order`) its crisis was last announced on
     * (`crisisDue`): a crisis is announced once per emptying, not every beat.
     */
    lifeCrises: jsonb('life_crises').$type<unknown>(),
    /**
     * A life's group chats (`LifeGroup[]`, src/lib/life/groups.ts): each one's
     * id, name and who is in it (character ids), so a group is the same thread
     * beat after beat. Written with the beat that starts or adds to one.
     */
    lifeGroups: jsonb('life_groups').$type<unknown>(),
    /**
     * The age this life ends at of old age (78–95), rolled once by the server
     * when its last stage starts, weighted by the health bar then
     * (`rollFinalAge`, src/lib/life/life-end.ts). Never sent to the app.
     */
    lifeFinalAge: smallint('life_final_age'),
    /**
     * How the life ended, written in the transaction that ends it
     * (`LifeEnd`, src/lib/life/ending.ts): why, the age reached, and the four
     * bars as they stood, which the next life's deal overwrites. Null while
     * the life is going, and on every story.
     */
    lifeEnd: jsonb('life_end').$type<unknown>(),
    /**
     * The life's ending page (`LifeEnding`, src/lib/life/ending.ts), written
     * once after it ends by the life ending writer, with `ending`.
     */
    lifeEnding: jsonb('life_ending').$type<unknown>(),

    ...timestamps,
  },
  (table) => [
    // The life clock is all there or not there at all.
    check(
      'chk_storyline_sessions_life_clock',
      sql`(${table.age} IS NULL AND ${table.stage} IS NULL AND ${table.lifeDate} IS NULL) OR (${table.age} >= 16 AND ${table.stage} BETWEEN 1 AND 6 AND ${table.lifeDate} IS NOT NULL)`
    ),
    check(
      'storyline_sessions_shelved_not_ended',
      sql`${table.shelvedAt} IS NULL OR ${table.endedAt} IS NULL`
    ),
    // The shelf: this player's shelved seasons, newest first. Partial: a handful.
    index('idx_storyline_sessions_shelved')
      .on(table.userId, table.shelvedAt)
      .where(sql`${table.shelvedAt} IS NOT NULL`),
    index('idx_storyline_sessions_storyline').on(table.storylineId),
    index('idx_storyline_sessions_user').on(table.userId),
    // Supports the idle sweep: WHERE last_active_at < now() - <threshold>.
    index('idx_storyline_sessions_last_active').on(table.lastActiveAt),
    // The ending sweep: ended sessions whose ending is still owed. Partial, so
    // it holds only the handful waiting rather than every finished story.
    // The reply sweep: playthroughs with a reply owed. Partial, so it holds only
    // the few waiting.
    index('idx_storyline_sessions_reply_due')
      .on(table.replyDueAt)
      .where(sql`${table.replyDueAt} IS NOT NULL`),
    // The cast sweep: ended stories with an ending whose cast is owed a
    // judgment: never judged, or judged (by the backfill) before they ended.
    index('idx_storyline_sessions_cast_owed')
      .on(table.endedAt)
      .where(
        sql`${table.endedAt} IS NOT NULL AND ${table.ending} IS NOT NULL AND (${table.castJudgedAt} IS NULL OR ${table.castJudgedAt} < ${table.endedAt})`
      ),
    index('idx_storyline_sessions_ending_owed')
      .on(table.endedAt)
      .where(sql`${table.endedAt} IS NOT NULL AND ${table.ending} IS NULL`),
    // The resume lookup: this reader's sessions for one beat, most recent first.
    // Ordered to match the query so the newest row is the index's first hit
    // rather than something found after a sort.
    index('idx_storyline_sessions_from_event').on(
      table.userId,
      table.startedFromEventId,
      table.lastActiveAt.desc()
    ),
  ]
);
