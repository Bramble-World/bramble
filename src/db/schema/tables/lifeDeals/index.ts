import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm/sql/sql';
import type { LifeSheet } from '@/lib/life/deal/sheet';
import { timestamps } from '../../../util/timestamps';
import { users } from '../users';
import { storylines } from '../storylines';

/**
 * A life dealt to a player and not started yet (the life game, unit B1), and
 * afterwards the record that it was started.
 *
 * A player has at most one open deal (`started_at` null; the partial unique
 * index). Re-rolling replaces its sheet in place, at most twice
 * (`REROLLS_PER_DEAL`, held by the CHECK as well as the service). Starting it
 * copies the sheet onto a new storyline (`storylines.life_sheet`) and stamps
 * this row, which is what makes a retried start return the life it started
 * rather than a second one.
 *
 * The sheet is fiction dealt from hand-written lists and written by the
 * model: nothing of the player's own. It is still theirs alone, like every
 * story row: it goes with the account, moves with a guest who signs up, and
 * never reaches analytics (ids, the rarity tier and counts only).
 */
export const lifeDeals = pgTable(
  'life_deals',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** The sheet on offer: the latest draw, written up. */
    sheet: jsonb().$type<LifeSheet>().notNull(),
    /** The seed the sheet's draw was made from (an unsigned 32-bit number). */
    seed: bigint({ mode: 'number' }).notNull(),
    /**
     * Ingredient ids and names shown so far in this deal, so a re-roll never
     * deals one of them again while anything else is left.
     */
    seen: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** How many re-rolls this deal has used. */
    rerollsUsed: smallint('rerolls_used').notNull().default(0),

    /** When the life was started. Null while the deal is still open. */
    startedAt: timestamp('started_at', { withTimezone: true }),
    /** The life it became. `set null` if that storyline is deleted. */
    storylineId: uuid('storyline_id').references(() => storylines.id, { onDelete: 'set null' }),

    ...timestamps,
  },
  (table) => [
    // One open deal per player: get-or-create rests on it.
    uniqueIndex('idx_life_deals_open')
      .on(table.userId)
      .where(sql`${table.startedAt} IS NULL`),
    index('idx_life_deals_user').on(table.userId, table.createdAt),
    index('idx_life_deals_storyline').on(table.storylineId),
    check('chk_life_deals_rerolls', sql`${table.rerollsUsed} BETWEEN 0 AND 2`),
  ]
);
