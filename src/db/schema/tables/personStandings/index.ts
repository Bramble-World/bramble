import {
  check,
  date,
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
import { persons } from '../persons';
import { storylines } from '../storylines';
import { storyTurns } from '../storylineSessions/storyTurns';

/**
 * Life state: how each person in a player's life sees them. Kept per person, so
 * it carries from one story to the next wherever a story reuses its people
 * (today every new story still casts new persons; unit 2 of the life build
 * changes that).
 *
 * Everything here is about one person's view of the player, so the player is
 * implied by `user_id` and never stored as a second person: there is no pair to
 * sort, and the guest merge only has to re-point `user_id`. The player's own
 * person (`is_self`) never has a standing.
 *
 * Written by the consequence step (`src/lib/services/life`), behind
 * `LIFE_STATE`. Read by the beat writer, and shown to the player only as a
 * closeness bar, the line and the memory (`on-screen.service.ts`, behind
 * `STANDING_ON_SCREEN`; never trust, tension or facts). Like every story row, it is the player's alone
 * (invariants.md §3) and never reaches analytics or another player.
 */

/**
 * Where a standing or change came from. `drift` is closeness lost while the
 * player didn't see someone (`driftedStanding`), written down when they are
 * next seen, just before anything that decision moved; never a fact's source.
 */
export const standingSourceEnum = pgEnum('standing_source', ['consequence', 'backfill', 'drift']);

/**
 * One row per person: where they stand with the player now.
 *
 * `line` is how things stand in a few plain words ("still a bit hurt about the
 * party"), `memory` the one thing they'd bring up about you ("you covered for
 * her with her mom"). Both are story text, written by the model.
 */
export const personStandings = pgTable(
  'person_standings',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'cascade' }),

    /** The three hidden scales, each 0–100. See `src/lib/life/standing.ts`. */
    closeness: smallint().notNull(),
    trust: smallint().notNull(),
    tension: smallint().notNull(),

    line: text(),
    memory: text(),

    /**
     * When they were last in a beat the player played (met by its playhead in
     * a decision's consequence step). Closeness drifts from here on read
     * (`driftedStanding`); seeing them again writes any drift down first.
     */
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * Closeness as the last choice (or the backfill) left it, before any drift
     * written down since: drift's 15-point cap counts from here. Null reads as
     * `closeness` (a row from before drift, or one nothing has moved).
     */
    chosenCloseness: smallint('chosen_closeness'),
    /**
     * A life's person only (the life game): the date in the life they were
     * last in a situation, `YYYY-MM-DD`. Closeness fades from here by
     * life-years (src/lib/life/fade.ts), never by real days. Null for a
     * story's person.
     */
    lifeSeenOn: date('life_seen_on'),
    /** Closeness already taken by fading since `lifeSeenOn` (`fadeStep`). */
    lifeFaded: smallint('life_faded').notNull().default(0),

    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_person_standings_person').on(table.personId),
    index('idx_person_standings_user').on(table.userId),
    check('chk_person_standings_closeness', sql`${table.closeness} BETWEEN 0 AND 100`),
    check('chk_person_standings_trust', sql`${table.trust} BETWEEN 0 AND 100`),
    check('chk_person_standings_tension', sql`${table.tension} BETWEEN 0 AND 100`),
    check('chk_person_standings_chosen_closeness', sql`${table.chosenCloseness} BETWEEN 0 AND 100`),
  ]
);

/**
 * Every change to a standing, and the beat that caused it.
 *
 * What later units read to show what moved at a story's end, and to know a
 * person's standing as of any beat, so a prompt never sees state from past the
 * reader's playhead. The `*_after` columns are the standing once this change
 * landed; the deltas are what moved.
 */
export const personStandingChanges = pgTable(
  'person_standing_changes',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'cascade' }),
    /** The story it happened in. Kept when the story goes: the change still happened. */
    storylineId: uuid('storyline_id').references(() => storylines.id, { onDelete: 'set null' }),
    /** The answered beat whose consequences moved it. Null for a backfill. */
    turnId: uuid('turn_id').references(() => storyTurns.id, { onDelete: 'set null' }),
    source: standingSourceEnum().notNull(),

    closenessDelta: smallint('closeness_delta').notNull(),
    trustDelta: smallint('trust_delta').notNull(),
    tensionDelta: smallint('tension_delta').notNull(),
    closenessAfter: smallint('closeness_after').notNull(),
    trustAfter: smallint('trust_after').notNull(),
    tensionAfter: smallint('tension_after').notNull(),

    /** The line and memory as this change set them; null when it left them alone. */
    line: text(),
    memory: text(),

    ...timestamps,
  },
  (table) => [
    index('idx_person_standing_changes_person').on(table.personId, table.createdAt),
    index('idx_person_standing_changes_user').on(table.userId),
    index('idx_person_standing_changes_turn').on(table.turnId),
    check('chk_person_standing_changes_closeness', sql`${table.closenessAfter} BETWEEN 0 AND 100`),
    check('chk_person_standing_changes_trust', sql`${table.trustAfter} BETWEEN 0 AND 100`),
    check('chk_person_standing_changes_tension', sql`${table.tensionAfter} BETWEEN 0 AND 100`),
  ]
);

/**
 * What a person knows about the player ("you read the texts"; shown after "knows:").
 *
 * Never shown as a list: later units surface facts in the story, when someone
 * brings them up. Kept to the newest `MAX_FACTS_PER_PERSON` per person.
 */
export const personFacts = pgTable(
  'person_facts',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'cascade' }),
    storylineId: uuid('storyline_id').references(() => storylines.id, { onDelete: 'set null' }),
    turnId: uuid('turn_id').references(() => storyTurns.id, { onDelete: 'set null' }),
    source: standingSourceEnum().notNull(),
    content: text().notNull(),

    ...timestamps,
  },
  (table) => [
    index('idx_person_facts_person').on(table.personId, table.createdAt),
    index('idx_person_facts_user').on(table.userId),
  ]
);
