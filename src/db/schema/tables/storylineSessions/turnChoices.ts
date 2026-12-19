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
    /**
     * A life's choice only (the life game): what the writer marked it as
     * (`ChoiceStakes`, src/lib/life/roll.ts: how risky, which bar it leans on,
     * who it involves, whether it plays to the gift). Never sent to the app.
     */
    stakes: jsonb().$type<unknown>(),
    /**
     * The roll made when this choice was picked (`StoredRoll`,
     * src/lib/life/roll.ts): its tier, the seed it was rolled from and the
     * odds it was rolled against. Written once, in the answer's transaction,
     * and never again: a re-read returns the same roll.
     */
    roll: jsonb().$type<unknown>(),
    /**
     * A big fork's option only (the life game, src/lib/life/forks.ts): the
     * short hint shown under it, in words, never a number or odds. Null on
     * every other choice.
     */
    hint: text(),
    /**
     * A big fork's option only: what picking it makes permanently true of the
     * life ("you went to ohio state"). Added to the life's facts when it is
     * picked (`rollForAnswer`). Never sent to the app.
     */
    fact: text(),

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
