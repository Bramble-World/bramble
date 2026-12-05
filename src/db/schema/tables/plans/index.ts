import {
  boolean,
  date,
  index,
  pgEnum,
  pgTable,
  primaryKey,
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
import { storylineSessions } from '../storylineSessions';
import { storyTurns } from '../storylineSessions/storyTurns';

/**
 * soon, the phone's calendar (phone apps, phase 3): the plans the player's
 * stories make, on real dates in the player's time zone. See
 * `src/lib/phone/soon`.
 *
 * Written two ways: by the consequence step, when a decision makes a plan
 * (`consequence`, status `planned`), and by answering a beat's calendar invite
 * (`invite`, `accepted` or `declined`). A plan whose day has gone by becomes
 * `past` and stays, for life. Only display for now; later, a plan's day will
 * start a beat of its story, so the exact local date and time, the zone and
 * the story are all kept.
 *
 * Like every story row it is the player's alone (invariants.md §3): it goes
 * with its story (the storyline, the playthrough or the beat), and with the
 * account. Never shown to anyone but the player, nor sent to analytics.
 */
export const planSourceEnum = pgEnum('plan_source', ['consequence', 'invite']);
export const planStatusEnum = pgEnum('plan_status', ['planned', 'accepted', 'declined', 'past']);

export const plans = pgTable(
  'plans',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    storylineId: uuid('storyline_id')
      .notNull()
      .references(() => storylines.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => storylineSessions.id, { onDelete: 'cascade' }),
    /** The beat that made it: the decision (consequence) or the invite's beat. */
    turnId: uuid('turn_id')
      .notNull()
      .references(() => storyTurns.id, { onDelete: 'cascade' }),

    source: planSourceEnum().notNull(),
    status: planStatusEnum().notNull(),

    /** Lowercase, short: "party at maya's". */
    title: text().notNull(),
    place: text(),
    /** An invite's note ("bring snacks or bring vibes"), or null. */
    note: text(),
    /** Who invited the player: an invite's sender. Null for a consequence plan. */
    fromPersonId: uuid('from_person_id').references(() => persons.id, { onDelete: 'set null' }),

    /** The real local date it's on, in `timeZone`. */
    localDate: date('local_date', { mode: 'string' }).notNull(),
    /** 24-hour `HH:MM`, or null when no time was said. */
    localTime: text('local_time'),
    /** The IANA zone the date was worked out in: the player's, or `UTC`. */
    timeZone: text('time_zone').notNull(),
    /** Worked out in UTC, the player's zone not being known: the day may be off by one. */
    approximate: boolean().notNull().default(false),
    /** The instant `localDate` and `localTime` are in `timeZone`; null without a time. */
    startsAt: timestamp('starts_at', { withTimezone: true }),

    ...timestamps,
  },
  (table) => [
    index('idx_plans_user_date').on(table.userId, table.localDate),
    index('idx_plans_session').on(table.sessionId),
    // The cascades' lookups: deleting a story or a beat finds its plans.
    index('idx_plans_storyline').on(table.storylineId),
    index('idx_plans_turn').on(table.turnId),
    // One answer to an invite: answering is in the answer's transaction, and a
    // turn is answered once, but a second write would show the plan twice.
    uniqueIndex('idx_plans_invite_turn')
      .on(table.turnId)
      .where(sql`${table.source} = 'invite'`),
  ]
);

/** Who a plan is with: people the player had met when it was made. Never the player. */
export const planPeople = pgTable(
  'plan_people',
  {
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.planId, table.personId] }),
    // Deleting a person finds the plans they're on.
    index('idx_plan_people_person').on(table.personId),
  ]
);
