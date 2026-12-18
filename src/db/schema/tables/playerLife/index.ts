import {
  check,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm/sql/sql';
import { timestamps } from '../../../util/timestamps';
import { users } from '../users';
import { storylines } from '../storylines';
import { storylineSessions } from '../storylineSessions';
import { storyTurns } from '../storylineSessions/storyTurns';

/**
 * "Your life" (unit 7 of the life build): the player's own character, and how
 * each finished story went for them. See `src/lib/life/your-life.ts`.
 *
 * Written by the consequence step and the ending step (and once by the
 * backfill), behind `LIFE_SCREEN`, which needs `LIFE_STATE` too. Shown only to
 * the player, as cells and fixed words (`GET /api/v1/me/life`); the 0–100
 * numbers never leave the server. Like every story row, it is the player's
 * alone (invariants.md §3) and never reaches analytics or another player.
 */

/**
 * Who wrote a row: a decision, the ending step, the one-off backfill, or a
 * dealt life starting (`deal`: the four bars set from its sheet).
 */
export const lifeSourceEnum = pgEnum('life_source', ['consequence', 'ending', 'backfill', 'deal']);

/**
 * One row per player: their mood and social standing, each 0–100, as of
 * `settledAt`. What is shown drifts toward the middle from then
 * (`drifted`), so the stored values are only ever the last ones set.
 */
export const playerLife = pgTable(
  'player_life',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    mood: smallint().notNull(),
    social: smallint().notNull(),
    /**
     * The life game's four bars, each 0–100: set from the dealt sheet when a
     * life starts (`startLife`), and null for a player who has never started
     * one. They never drift. `mood` and `social` above are the story game's
     * and are left as they are for the builds that still play it.
     */
    happiness: smallint(),
    health: smallint(),
    money: smallint(),
    reputation: smallint(),
    /** When `mood` and `social` were last set: drift is measured from here. */
    settledAt: timestamp('settled_at', { withTimezone: true }).notNull().defaultNow(),
    /** Who set them last: a decision (`consequence`) or the one-off backfill. */
    source: lifeSourceEnum().notNull(),

    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_player_life_user').on(table.userId),
    check('chk_player_life_mood', sql`${table.mood} BETWEEN 0 AND 100`),
    check('chk_player_life_social', sql`${table.social} BETWEEN 0 AND 100`),
    check('chk_player_life_happiness', sql`${table.happiness} BETWEEN 0 AND 100`),
    check('chk_player_life_health', sql`${table.health} BETWEEN 0 AND 100`),
    check('chk_player_life_money', sql`${table.money} BETWEEN 0 AND 100`),
    check('chk_player_life_reputation', sql`${table.reputation} BETWEEN 0 AND 100`),
  ]
);

/**
 * Every change a decision made to the player's own scales, and the beat that
 * made it. The deltas are what really moved (from the drifted values); the
 * `*_after` columns are the scales once it landed. What `moved` is read from.
 */
export const playerLifeChanges = pgTable(
  'player_life_changes',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The story it happened in. Kept when the story goes: the change still happened. */
    storylineId: uuid('storyline_id').references(() => storylines.id, { onDelete: 'set null' }),
    /** The playthrough it happened in, so a new playthrough of the same story starts without an arrow. */
    sessionId: uuid('session_id').references(() => storylineSessions.id, { onDelete: 'set null' }),
    /** The answered beat whose consequences moved it. */
    turnId: uuid('turn_id').references(() => storyTurns.id, { onDelete: 'set null' }),

    moodDelta: smallint('mood_delta').notNull(),
    socialDelta: smallint('social_delta').notNull(),
    moodAfter: smallint('mood_after').notNull(),
    socialAfter: smallint('social_after').notNull(),

    /**
     * What a decision moved each of a life's four bars by (the life game).
     * Null on every change a story made, and on a bar a decision left alone.
     * Nothing writes them yet: life situations are unit B2.
     */
    happinessDelta: smallint('happiness_delta'),
    healthDelta: smallint('health_delta'),
    moneyDelta: smallint('money_delta'),
    reputationDelta: smallint('reputation_delta'),

    ...timestamps,
  },
  (table) => [
    index('idx_player_life_changes_user').on(table.userId, table.createdAt),
    index('idx_player_life_changes_storyline').on(table.storylineId),
    index('idx_player_life_changes_session').on(table.sessionId),
    index('idx_player_life_changes_turn').on(table.turnId),
    check('chk_player_life_changes_mood', sql`${table.moodAfter} BETWEEN 0 AND 100`),
    check('chk_player_life_changes_social', sql`${table.socialAfter} BETWEEN 0 AND 100`),
  ]
);

/**
 * How one finished story went for the player, in one short line ("you
 * danced"): the life screen's timeline. Written with the ending page
 * (`ending.summarise.life`), or by the backfill for a story that ended before
 * this existed. One per playthrough; goes with it, so a deleted story leaves
 * no line behind. Never names anyone the player hadn't met in it.
 */
export const lifeStoryLines = pgTable(
  'life_story_lines',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => storylineSessions.id, { onDelete: 'cascade' }),
    /**
     * Null when one was asked for and none could be kept (it named someone
     * the player never met, or came back empty): the story has been tried, so
     * the backfill doesn't pay for it again.
     */
    line: text(),
    /** `ending` when the story ended, `backfill` for one that ended before this existed. */
    source: lifeSourceEnum().notNull(),

    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_life_story_lines_session').on(table.sessionId),
    index('idx_life_story_lines_user').on(table.userId),
  ]
);
