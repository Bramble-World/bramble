import { index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { storyTurns } from './storyTurns';
import { timestamps } from '../../../util/timestamps';

export const turnChoices = pgTable(
  'turn_choices',
  {
    id: uuid().primaryKey().defaultRandom(),
    turnId: uuid('turn_id')
      .notNull()
      .references(() => storyTurns.id, { onDelete: 'cascade' }),

    label: text().notNull(),
    description: text(),
    /**
     * The exact words the reader sends if they pick this: a text to someone in
     * the scene. Null when the choice is an action rather than a text (a call,
     * putting the phone down), and on every choice written before replies.
     */
    reply: text(),
    /**
     * What picking this does in a phone app, `{ type, surface }`: accept a
     * calendar invite (`calendar_accept`), say no to one (`calendar_decline`),
     * and the bank's acts after them. `surface` is the index of what it acts
     * on in this turn's surfaces. Null for nearly every choice. Applied by
     * answering, in the same transaction (`src/lib/phone/acts.ts`).
     */
    act: jsonb().$type<{ type: string; surface: number }>(),
    orderIndex: integer('order_index').notNull(),

    ...timestamps,
  },
  (table) => [index('idx_turn_choices_turn').on(table.turnId)]
);
