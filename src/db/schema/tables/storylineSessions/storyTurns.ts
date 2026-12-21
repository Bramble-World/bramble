import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { storylineSessions } from '../storylineSessions';
import { characters } from '../characters';
import { turnChoices } from './turnChoices';
import { timestamps } from '../../../util/timestamps';
import { date, integer, smallint, timestamp } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm/sql/sql';

export const storyTurns = pgTable(
  'story_turns',
  {
    id: uuid().primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => storylineSessions.id, { onDelete: 'cascade' }),

    turnOrder: integer('turn_order').notNull(),
    narrativeContent: text('narrative_content').notNull(), // what the LLM presented at this decision point
    // The one-sentence hook shown above everything else. Null on turns written
    // before turns had one; those render as narrative and choices alone.
    headline: text(),

    /**
     * The last beat of the story: it offers no choices and is never answered.
     *
     * Its own column rather than "a turn with no choices", because "awaiting an
     * answer" is keyed on `selected_choice_id IS NULL`, and an ending would
     * otherwise read as a turn the reader can never close.
     */
    isEnding: boolean('is_ending').notNull().default(false),

    /**
     * Written without spending energy: the first beat of a story the reader went
     * on to from an ending, so autoplay never spends battery they didn't choose
     * to. It still waits for battery like any beat — free is about the count.
     */
    free: boolean().notNull().default(false),

    // Filled in once the user answers; null while the turn is awaiting a response.
    //
    // The explicit AnyPgColumn return type is required, not stylistic. This and
    // turn_choices.turn_id reference each other, so inferring either table's type
    // needs the other to be resolved first. TypeScript gives up and falls back to
    // `any` (TS7022). Annotating one side of the cycle gives it a fixed point.
    // The arrow alone only defers evaluation at runtime; it does nothing for the
    // type checker.
    selectedChoiceId: uuid('selected_choice_id').references((): AnyPgColumn => turnChoices.id, {
      onDelete: 'set null',
    }),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    /**
     * When this turn's consequences were worked out — whatever they came to.
     *
     * Stamped even when the answer was "nothing changed", which is the whole
     * point. Deciding a turn was already handled by looking for a beat that
     * points at it conflates two different states: consequences never computed,
     * and consequences computed and legitimately empty. The consequence prompt
     * is allowed to return nothing, so the second happens often — and an empty
     * result left no trace, so every retry paid for a fresh generation and could
     * write a beat the second time that the first never produced.
     *
     * Null therefore means "still owed", which is what makes a turn answered but
     * not yet resolved a queryable, resumable state rather than a guess.
     */
    consequencesGeneratedAt: timestamp('consequences_generated_at', { withTimezone: true }),

    /**
     * How many times working out this turn's consequences has been started.
     *
     * Counted because `consequences_generated_at` can say "done" and "owed" and
     * nothing else, and the third real state is "tried, and it will not work".
     * The consequence prompt is a pure function of stored state — this turn's
     * narrative, the chosen and rejected labels, the whole timeline — so a
     * failure on it reproduces exactly on every retry. Without a count, the
     * settle-then-generate loop in `advanceSession` retries the same turn
     * forever and the session can never produce another beat.
     *
     * Incremented before the model call and outside the transaction that writes
     * the result. A counter written inside that transaction would roll back with
     * the very failure it exists to count.
     */
    consequenceAttempts: integer('consequence_attempts').notNull().default(0),
    /**
     * How many tries at this turn's outcome were cut short by the settle's own
     * time limit and taken back (the life game, `FORGIVEN_SETTLE_TRIES`). Past
     * the cap a cut-off counts in `consequence_attempts` like any failure.
     */
    consequenceForgiven: integer('consequence_forgiven').notNull().default(0),

    /**
     * When the attempt in progress started: a short lease, so two requests
     * never work out the same turn's consequences at once and pay for them
     * twice. They are settled after the beat, which takes longer than a reader
     * takes to answer the next one, so the next request routinely finds them
     * still owed. A lease older than `CONSEQUENCE_LEASE_MS` has died with its
     * request and may be taken over; a failed attempt gives it up at once.
     */
    consequencesStartedAt: timestamp('consequences_started_at', { withTimezone: true }),

    /**
     * When we stopped trying.
     *
     * Kept apart from `consequences_generated_at` rather than folded into it:
     * "resolved, and it changed nothing" and "never resolved, and we gave up"
     * are different facts about the story, and a single stamp meaning both would
     * be the same conflation that made the original idempotence bug.
     *
     * Cleared when a later attempt succeeds, so it reads as a current state
     * rather than a historical event — `consequence_attempts` is what keeps the
     * history.
     */
    consequencesAbandonedAt: timestamp('consequences_abandoned_at', { withTimezone: true }),

    /**
     * The story pauses after this beat: the reply to whatever the reader answers
     * comes later, in real time (`soon`, `tonight`, `tomorrow`; see
     * `pauses.ts`). Null for a beat that carries straight on, which is nearly
     * all of them. Set only when a pause was allowed when the beat was written;
     * answering it sets the session's `reply_due_at`.
     */
    replyLater: text('reply_later'),
    /**
     * When the reply sweep set this unanswered beat aside for a reply that
     * came due while the reader was away (pauses.ts). The row stays (its
     * battery, `beat_played`, plans, reports and crossings with it), but it is
     * no longer the open turn, nor in the playthrough's history or the model's
     * context. Null for nearly every beat.
     */
    setAsideAt: timestamp('set_aside_at', { withTimezone: true }),

    /**
     * When "{name} will remember that" for this answered turn's choice was
     * sent on the beat's stream, after `done` (life state, unit 3). Null when
     * it never was. A choice told there is never told again with a later beat.
     */
    rememberedToldAt: timestamp('remembered_told_at', { withTimezone: true }),
    /**
     * In an episodic playthrough (`storyline_sessions.episodic`), the episode
     * this beat is in, 1–4. Null in every other playthrough.
     */
    episode: smallint(),
    /**
     * This beat ends its episode: once it's answered, the app shows the break
     * ("end of episode 2") before the next one. Never on an ending, which ends
     * the last episode with the story.
     */
    endsEpisode: boolean('ends_episode').notNull().default(false),
    /** The hook it ends on, one short lowercase line, for the break. Null when none was written. */
    episodeHook: text('episode_hook'),

    /**
     * Someone blocks the reader in this beat, for the rest of the story
     * (blocks.ts): which character. Every later beat of the playthrough is
     * told so and never has them send anything, and the story may end early
     * (`mayEndEarly`). What the story's writer said happened in the scene, like
     * the beat's own text; never sent to an app. Null for nearly every beat.
     */
    blockedByCharacterId: uuid('blocked_by_character_id').references(
      (): AnyPgColumn => characters.id,
      { onDelete: 'set null' }
    ),

    /**
     * A beat the reply sweep wrote (a pause's reply or a morning text) whose
     * `reply_arrived` notification waits for the reader's play window
     * (push.policy.ts, `nextGoodMoment`): when it goes, and what it says (one
     * of the fixed notification wordings, never a name or a line of story).
     * The beat itself was written on time; only the notification waits, and
     * it's dropped if the reader opens the app or the story first. Cleared
     * when it's sent or dropped. Null for nearly every beat.
     */
    /**
     * Written by the reply sweep (a pause's reply or a morning text), not by
     * the reader's own request. Set when it's written, whatever happens to its
     * notification (sent, held, dropped, or none with notifications off): a
     * morning text never sets such a beat aside (morning-text.ts).
     */
    writtenBySweep: boolean('written_by_sweep').notNull().default(false),
    pushHeldUntil: timestamp('push_held_until', { withTimezone: true }),
    pushHeldMessage: jsonb('push_held_message').$type<{
      title: string;
      body: string;
      /** Already sent once and nothing arrived: not tried again after this. */
      retried?: boolean;
    }>(),

    ...timestamps,

    /**
     * A life's beat (the life game, src/lib/services/life/play.service.ts);
     * all null on every story's beat. `age` and `lifeDate` are the character's
     * age and the date in the life when this situation happens, `jumpMonths`
     * the whole months since the beat before it, and `lifeKind` what kind of
     * situation the writer called it (`LIFE_KINDS`, src/lib/life/play.ts).
     */
    age: smallint(),
    lifeDate: date('life_date'),
    jumpMonths: smallint('jump_months'),
    lifeKind: text('life_kind'),
    /**
     * A life's beat only: the writer called it a big fork when one was due,
     * and after every write its options still couldn't be used, so it was kept
     * as an ordinary situation and the fork's slot is used (`forksUsed`,
     * src/lib/life/forks.ts). Null on every other beat.
     */
    lifeForkSpent: boolean('life_fork_spent'),
    /**
     * A life's beat only: what the server decided this situation is beyond
     * its kind (`LifeMarks`, src/lib/life/marks.ts): the stage's turning point
     * and its hook, the life's last situation, which health crisis in a row,
     * who in the cast died in it. Null on a beat with none, and on every
     * story's beat.
     */
    lifeMarks: jsonb('life_marks').$type<unknown>(),
    /**
     * What the answer to a life's beat came to, written with its consequences
     * (`LifeOutcome`, src/lib/life/play.ts): the rolled tier, the one-line
     * "what happened", how each bar moved (the step, never shown as a
     * number), who moved closer or further, and any bar it emptied. Null
     * until settled, and on every story's beat.
     */
    outcome: jsonb().$type<unknown>(),
  },
  (table) => [
    index('idx_story_turns_session').on(table.sessionId),
    index('idx_story_turns_session_order').on(table.sessionId, table.turnOrder),
    index('idx_story_turns_selected_choice').on(table.selectedChoiceId),
    check(
      'chk_story_turns_ends_episode',
      sql`NOT ${table.endsEpisode} OR (${table.episode} IS NOT NULL AND NOT ${table.isEnding})`
    ),
    check(
      'chk_story_turns_reply_later',
      sql`${table.replyLater} IS NULL OR ${table.replyLater} IN ('soon', 'tonight', 'tomorrow')`
    ),
    // Backs the battery: the times of this reader's spends over the 48-hour
    // lookback (`spentTurnTimesSince`). The read joins through
    // `storyline_sessions.user_id`, since turns carry no owner of their own, and
    // without a `created_at` here the lookback predicate is a filter over every
    // turn in every session they own.
    index('idx_story_turns_session_created').on(table.sessionId, table.createdAt),
    // Finds the turns that still owe consequences — answered, unresolved, and
    // not given up on — which is the retry question and otherwise a full scan.
    //
    // Abandoned turns are excluded here rather than by a budget comparison in
    // the predicate, so raising or lowering the budget stays a code change
    // instead of a migration.
    index('idx_story_turns_owed_consequences')
      .on(table.sessionId)
      .where(
        sql`${table.selectedChoiceId} IS NOT NULL AND ${table.consequencesGeneratedAt} IS NULL AND ${table.consequencesAbandonedAt} IS NULL`
      ),
    // A session has at most one turn awaiting an answer. This makes "open the
    // next turn" a get-or-create against the database rather than a convention,
    // so a lost response cannot leave a session with two unanswered turns and no
    // way to tell which one the user is looking at.
    //
    // An ending is unanswered forever by design, so it is not an open turn;
    // nor is a beat set aside for a reply (pauses.ts).
    uniqueIndex('idx_story_turns_one_open_per_session')
      .on(table.sessionId)
      .where(
        sql`${table.selectedChoiceId} IS NULL AND NOT ${table.isEnding} AND ${table.setAsideAt} IS NULL`
      ),
    // The reply sweep: notifications held for the reader's play window. Partial,
    // so it holds only the handful waiting.
    index('idx_story_turns_push_held')
      .on(table.pushHeldUntil)
      .where(sql`${table.pushHeldUntil} IS NOT NULL`),
    // At most one ending per session, for the same get-or-create reason.
    uniqueIndex('idx_story_turns_one_ending_per_session')
      .on(table.sessionId)
      .where(sql`${table.isEnding}`),
  ]
);
