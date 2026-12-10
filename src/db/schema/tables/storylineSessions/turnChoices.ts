import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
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
     * What picking it does in a phone app, beside its words: `{ type, surface }`
     * (`src/lib/phone/acts.ts`), where `surface` is the position among this
     * turn's surfaces of what it acts on (tab's `bank_pay` and `bank_decline`
     * on a request). Null for nearly every choice. Applied by answering: tab's
     * history reads the picked choice's act, so it is never written twice.
     */
    act: jsonb().$type<unknown>(),
    orderIndex: integer('order_index').notNull(),
    /**
     * The reader wrote this one themselves instead of picking an offered
     * choice: `reply` holds their words (trimmed, NFC, one line, at most 280
     * graphemes) and `label` is "Your own reply". Never offered: every reader
     * that lists, counts or reads back the choices offered skips it, and it is
     * written only as the turn's answer. Never an act, and never without words
     * (CHECK). Its words reach a prompt only as one JSON-quoted line
     * (`renderTypedReply`), never a crossing.
     */
    typed: boolean().notNull().default(false),

    ...timestamps,
  },
  (table) => [
    index('idx_turn_choices_turn').on(table.turnId),
    check(
      'chk_turn_choices_typed',
      sql`NOT ${table.typed} OR (${table.reply} IS NOT NULL AND ${table.act} IS NULL)`
    ),
  ]
);
