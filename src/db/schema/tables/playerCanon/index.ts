import {
  check,
  index,
  pgEnum,
  pgTable,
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

/**
 * The player's canon: facts about "you" that hold in every story (2026-12-09:
 * one account's life had four love interests and five homes at once, because
 * nothing carried who the reader is from one story to the next). See
 * `src/lib/life/canon.ts`.
 *
 * Model-written facts about the player's fictional life, drawn only from what
 * their stories established: never free text from the player. Written by the
 * consequence step (every `consequence.*` prompt, for every player) and once by the
 * backfill; read into every prompt that writes "you" ("## About the reader").
 * Never shown in the app yet, never logged, never sent to analytics. Like every
 * story row, the player's alone (invariants.md §3).
 */

/** Where the reader's love life stands. Null on the row: not known yet. */
export const canonRelationshipEnum = pgEnum('canon_relationship', [
  'single',
  'seeing_someone',
  'together',
]);

/**
 * One row per player. Each fact is null until a story establishes it; a new
 * story's set-up fills only facts still null, and a decision that changes one
 * overwrites it.
 */
export const playerCanon = pgTable(
  'player_canon',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    relationship: canonRelationshipEnum(),
    /**
     * Who they're seeing or with: one of the player's own persons (never their
     * self). Null with `single`, when not known, or when that person is gone.
     */
    partnerPersonId: uuid('partner_person_id').references(() => persons.id, {
      onDelete: 'set null',
    }),
    /**
     * The story that last set the love life (`relationship` and partner), and
     * likewise `home_storyline_id` (home and who moved in with it) and
     * `school_or_work_storyline_id`: where each fact came from. Null when
     * nothing recorded it (the backfill; and, before 2026-12-10, every fact
     * but a love life from real life) or that story is gone. A story made from
     * what ChatGPT sent (the player's real life) is told only the facts whose
     * story is one of those, and overwrites each other fact once, the first
     * time it settles it (`canonAfter`'s `realLife`).
     */
    loveLifeStorylineId: uuid('love_life_storyline_id').references(() => storylines.id, {
      onDelete: 'set null',
    }),
    /** Where and with whom the reader lives, a short phrase: "lives with mom and her little brother". */
    home: text(),
    homeStorylineId: uuid('home_storyline_id').references(() => storylines.id, {
      onDelete: 'set null',
    }),
    /** School or work, a short phrase: "high school senior, shifts at a boba place" (never an institution's name). */
    schoolOrWork: text('school_or_work'),
    schoolOrWorkStorylineId: uuid('school_or_work_storyline_id').references(() => storylines.id, {
      onDelete: 'set null',
    }),
    /** When `backfill-player-canon` read this player's finished stories: it never reads them twice. */
    backfilledAt: timestamp('backfilled_at', { withTimezone: true }),

    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_player_canon_user').on(table.userId),
    index('idx_player_canon_partner').on(table.partnerPersonId),
    check(
      'chk_player_canon_partner',
      sql`${table.partnerPersonId} IS NULL OR ${table.relationship} IN ('seeing_someone', 'together')`
    ),
  ]
);

/**
 * Who the reader lives with (part of `home`): one of the player's own persons
 * and what they are at home ("mom", "brother", "roommate"). Replaced whenever
 * `home` changes.
 */
export const playerCanonHousehold = pgTable(
  'player_canon_household',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'cascade' }),
    role: text().notNull(),
    /** The story that put them there, as `player_canon`'s per-fact origins; null when nothing recorded it. */
    storylineId: uuid('storyline_id').references(() => storylines.id, { onDelete: 'set null' }),

    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_player_canon_household_person').on(table.userId, table.personId),
    index('idx_player_canon_household_person_id').on(table.personId),
  ]
);
