import {
  index,
  jsonb,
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
import { storylineSessions } from '../storylineSessions';
import { storyTemplates } from '../storyTemplates';
import type { StoryTemplate } from '@/lib/pool/template';

/**
 * A next story recast with the player's own people (unit 2 of the life build):
 * the template a session's next story was chosen from, rewritten so the
 * player's main cast takes the roles that fit, and who took which.
 *
 * The row is also the job: the worker claims `pending` rows (and `running` ones
 * whose lease ran out) with `for update skip locked`, as it does templates. See
 * `src/lib/services/life/recast.service.ts`.
 *
 * Story text, the player's alone (invariants.md §3): only ever copied into this
 * player's own rows, and cascades with them.
 */

/**
 * - `pending`: waiting for the worker (first try, or a retry after a backoff).
 * - `running`: a worker has it, under a lease.
 * - `ready`: written and checked; the next story starts from it.
 * - `used`: started (copied into the player's rows).
 * - `skipped`: nothing to recast (no cast, nobody fits, the switch or the breaker).
 * - `failed`: every attempt failed.
 * - `expired`: not ready within the wait, so the plain story was offered.
 */
export const recastStatusEnum = pgEnum('recast_status', [
  'pending',
  'running',
  'ready',
  'used',
  'skipped',
  'failed',
  'expired',
]);

/** Why the last attempt failed, or why the recast was skipped. A code, never text. */
export const recastReasonEnum = pgEnum('recast_reason', [
  'provider',
  'invalid',
  'moderation',
  'timeout',
  'breaker',
  'no_cast',
  'no_fit',
  'off',
]);

export const storyRecasts = pgTable(
  'story_recasts',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The ended session whose next story this is. */
    sessionId: uuid('session_id')
      .notNull()
      .references(() => storylineSessions.id, { onDelete: 'cascade' }),
    templateId: uuid('template_id')
      .notNull()
      .references(() => storyTemplates.id, { onDelete: 'cascade' }),
    status: recastStatusEnum().notNull().default('pending'),
    reason: recastReasonEnum(),
    attempts: smallint().notNull().default(0),
    /** When a `pending` row may next be claimed. Null: at once. */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    /** When the current or last attempt was claimed: the lease. */
    attemptedAt: timestamp('attempted_at', { withTimezone: true }),
    /** The recast story, in the template's own shape. */
    content: jsonb().$type<StoryTemplate>(),
    /** Per cast member, in the template's order: the person who took the role, or null. */
    assignments: jsonb().$type<(string | null)[]>(),
    /**
     * The next-story card's one line, written with the recast about the
     * player's own people ("ivo hasn't forgotten the wedding."), naming only
     * people cast in it. Null when the model's line didn't pass
     * (`cleanTeaser`): the card falls back on the story's own.
     */
    teaser: text(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_story_recasts_session_template').on(table.sessionId, table.templateId),
    index('idx_story_recasts_user').on(table.userId),
    index('idx_story_recasts_template').on(table.templateId),
    index('idx_story_recasts_claimable')
      .on(table.createdAt)
      .where(sql`${table.status} in ('pending', 'running')`),
  ]
);
