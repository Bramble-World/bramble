import { pgTable, uuid, text, timestamp, index, pgEnum, integer, jsonb } from 'drizzle-orm/pg-core';
import type { LifeSheet } from '@/lib/life/deal/sheet';
import { timestamps } from '../../../util/timestamps';
import { users } from '../users';
import { storyTemplates } from '../storyTemplates';
import { duets } from '../duets';
import { type AnyPgColumn } from 'drizzle-orm/pg-core';

export const storylineStatusEnum = pgEnum('storyline_status', [
  'pending',
  'generating',
  'ready',
  'failed',
]);

export const storylines = pgTable(
  'storylines',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text().notNull(),

    sourceSurface: text('source_surface').notNull(), // 'imessage' | 'email' | ...
    setting: text(),
    tone: text(),
    status: storylineStatusEnum().notNull().default('pending'),
    failureReason: text('failure_reason'), // set when status is 'failed'; debugging/user-facing error detail

    // Derived/summary field, recomputed periodically (not on every event) —
    // see arcSummaryGeneratedAt for staleness tracking.
    arcSummary: text('arc_summary'),
    arcSummaryGeneratedAt: timestamp('arc_summary_generated_at', {
      withTimezone: true,
    }), // compare against the latest event's createdAt to know if it's stale

    /**
     * Roughly how many beats this story should take before it ends.
     *
     * A soft budget, not an outline: the model decides when the story lands,
     * and this only says when it may start closing and when it must have closed
     * (see `storyPhase`). Every storyline has one, old ones included, so there
     * is no endless kind of story left to special-case.
     */
    targetBeats: integer('target_beats').notNull().default(20),

    /**
     * The scripted opening this story was written from: set on the first story,
     * the one a guest starts from the 1:47 am phone (`createGuestStory`), and
     * null on every other. It is what makes that story the short one: it ends
     * exactly on its `targetBeats` (5: `FIRST_STORY_BEATS`),
     * where every other story ends between beats 16 and 24
     * (`endingBounds`). A column rather than a guess from the beat count or the
     * title, so nothing else can be mistaken for it.
     */
    openingId: text('opening_id'),

    /**
     * Which premise behind the opening the first story was written from
     * (`src/lib/onboarding/premises.ts`: `wedding`, `moving_away`, …). Set with
     * `openingId` on first stories written since 2026-12-07, null on every other.
     * A first story told as a season (`storyline_sessions.episodic`) reads its
     * hand-written season arc from it from episode 2 on (`seasonArc`).
     */
    premiseId: text('premise_id'),

    /**
     * The pool story this was copied from. Null for an imported or scripted story.
     *
     * `set null`: when the author leaves, their template goes and this copy stays
     * — it is the player's own story by then. Also how the pool knows what a
     * player has already played.
     */
    templateId: uuid('template_id').references((): AnyPgColumn => storyTemplates.id, {
      onDelete: 'set null',
    }),

    /** One side of a story for two (`duets`), when it is one. Null otherwise. */
    duetId: uuid('duet_id').references((): AnyPgColumn => duets.id, { onDelete: 'set null' }),

    /**
     * The life sheet this storyline was dealt (the life game,
     * `src/lib/life/deal/sheet.ts`): the character, their background, cast,
     * starting bars and a hook per life stage. **A storyline with a sheet is a
     * life**; null on every story. Copied from the deal when the life starts
     * and never rewritten. Read through `readLifeSheet`, so a sheet this build
     * can't read is treated as unreadable, never thrown.
     */
    lifeSheet: jsonb('life_sheet').$type<LifeSheet>(),

    ...timestamps,
  },
  (table) => [
    index('idx_storylines_user').on(table.userId),
    index('idx_storylines_template').on(table.userId, table.templateId),
  ]
);
