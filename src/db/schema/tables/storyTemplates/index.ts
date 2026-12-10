import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm/sql/sql';
import { timestamps } from '../../../util/timestamps';
import { users } from '../users';
import { rebornAnswers } from '../rebornAnswers';
import { chatgptContexts } from '../chatgptContexts';
import type { StoryTemplate } from '@/lib/pool/template';
import { duets } from '../duets';

/**
 * Where a story came from. `reddit` is reserved for the later source.
 *
 * `chatgpt` is not a pool story: it was written for its `user_id` from what
 * ChatGPT sent, keeps the names it was given, and is only ever that player's
 * (invariants.md §3). `choose()` never offers one to anyone else.
 *
 * `duet` is one side of a story for two (`duets`): written for its `user_id`
 * from a duet premise, with the other player cast by the first name they gave.
 * Like `chatgpt`, only ever that player's, and offered before the pool.
 */
export const storyTemplateOriginEnum = pgEnum('story_template_origin', [
  'seed',
  'reborn',
  'reddit',
  'chatgpt',
  'duet',
]);

/**
 * A template's way through the job, and its outcome.
 *
 * `declined` and `rejected` are final and are not failures: the first is the
 * writer saying an answer cannot carry a story, the second the check refusing
 * what was written. Quality over quantity — neither is retried.
 */
export const storyTemplateStatusEnum = pgEnum('story_template_status', [
  'pending',
  'generating',
  'ready',
  'declined',
  'rejected',
  'failed',
]);

/**
 * Why a template is not in the pool. A code, never text: the reasons a model
 * gives are written about the answer, and the answer may not be stored twice.
 */
export const storyTemplateReasonEnum = pgEnum('story_template_reason', [
  // The writer declined.
  'too_thin',
  'not_a_story',
  'unclear',
  // The check rejected.
  'identifier',
  'minors',
  'abuse',
  'self_harm',
  'quotes_answer',
  'spoils_opening',
  // A `chatgpt` story had a real person do or reveal something the player didn't say.
  // Given until 2026-12-10, with `spoils_opening` and `low_quality` for `chatgpt` stories:
  // kept for the rows it's on; a `chatgpt` story is now refused only for safety.
  'harms_real_person',
  'low_quality',
  'moderation',
  // The job gave up.
  'generation_failed',
  // The team pulled it after a player's report (src/scripts/review-reports.ts).
  'reported',
  // The audience check (`story.audience`): the premise makes the player hold
  // adult-only life (their own marriage, a pregnancy, a mortgage, a lease, a
  // business, divorce). The audience is 16 to 24, some of them minors.
  'adult_life',
]);

/**
 * How heavy a story is, for the storyteller's "tension then relief"
 * (`src/lib/life/storyteller.ts`): `light` (warm, funny, low stakes), `twist`
 * (a secret, a surprise, something tense but not a crisis) or `heavy` (a
 * crisis: a betrayal, a breakup, a loss).
 */
export const storyWeightEnum = pgEnum('story_weight', ['light', 'twist', 'heavy']);

/**
 * The shared pool of stories, the stories written for one player from ChatGPT,
 * and the queue that fills both.
 *
 * The row is the queue, as `imports` is: a worker claims the oldest claimable
 * row with `for update skip locked`. See `src/lib/services/pool`.
 */
export const storyTemplates = pgTable(
  'story_templates',
  {
    id: uuid().primaryKey().defaultRandom(),
    origin: storyTemplateOriginEnum().notNull(),

    /**
     * The author: the player whose answer this was written from. Null for a seed.
     * For a `chatgpt` story, the player it was written for, and the only one who
     * plays it.
     *
     * Named `user_id` so the account purge and the guest merge (`USER_OWNED_TABLES`)
     * cover it like every other table a player owns. Deleting the author deletes
     * their templates; players already playing a copy keep it, because a copy is
     * their own rows and only `storylines.template_id` points here, `set null`.
     */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),

    /**
     * The answer it was written from. Withdrawing or replacing the answer, or the
     * guest expiring, deletes the template with it.
     */
    sourceAnswerId: uuid('source_answer_id').references((): AnyPgColumn => rebornAnswers.id, {
      onDelete: 'cascade',
    }),

    /**
     * What ChatGPT sent, for a `chatgpt` story. Deleted once the story is
     * written or refused, which leaves this null on every finished row.
     */
    sourceContextId: uuid('source_context_id').references((): AnyPgColumn => chatgptContexts.id, {
      onDelete: 'set null',
    }),

    /**
     * The `chatgpt` stories asked for together, from one link with several
     * situations in it (`POST /api/v1/stories/from-chatgpt`), share this, so
     * the player is told once that their stories are ready rather than once
     * for each. Null for a story asked for on its own.
     */
    batchId: uuid('batch_id'),

    /** A seed's stable name, so the seed script can upsert it. Null otherwise. */
    slug: text().unique(),

    status: storyTemplateStatusEnum().notNull().default('pending'),
    reason: storyTemplateReasonEnum(),

    /** The check's 1–5 score. Kept on rejections too, so the bar can be tuned. */
    qualityScore: smallint('quality_score'),

    /**
     * The story itself, validated by `storyTemplateSchema`. Present only once
     * `ready`: a declined or rejected story is not kept, since it was written
     * from an answer and serves nothing.
     */
    content: jsonb().$type<StoryTemplate>(),

    /**
     * How heavy it is, and one short line of what's coming that names nobody
     * ("your ex has someone new. you know that hoodie."): judged once when the
     * story is ready (`story.card`, `src/lib/services/pool/card.service.ts`),
     * written by hand for seeds, and filled for older stories by
     * `judge-story-cards`. Null until judged; the storyteller treats that as
     * not knowing, and the card falls back on the hook.
     */
    weight: storyWeightEnum(),
    teaser: text(),

    /**
     * Who "you" is written as in this story (`story.audience`,
     * `src/lib/services/pool/audience.service.ts`): `he` or `she` when the
     * story genders the player ("the girl who…", "she" about you), `they` when
     * it calls the player "they" as their pronoun, and null when it never
     * genders them, so it works for anyone. `choose()` offers a gendered story
     * only to a player whose own pronouns match.
     *
     * Only meaningful once `audience_checked_at` is set: null before that is
     * "not judged yet", not "anyone".
     */
    youPronouns: text('you_pronouns').$type<'he' | 'she' | 'they'>(),
    /**
     * When `story.audience` judged this story (or, for a seed, when its
     * hand-written verdict was recorded): null until then. The backfill
     * (`judge-pool-audience`) judges only stories without one, so it's safe to
     * run again; a judgment that failed in the pool job leaves it null for the
     * backfill to fill.
     */
    audienceCheckedAt: timestamp('audience_checked_at', { withTimezone: true }),

    /** For a `duet` template, the story for two it is one side of. */
    duetId: uuid('duet_id').references((): AnyPgColumn => duets.id, { onDelete: 'set null' }),

    attempts: integer().notNull().default(0),
    /** Not claimable before this. Also the settle delay after an answer is saved. */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),

    ...timestamps,
  },
  (table) => [
    check('chk_story_templates_you_pronouns', sql`${table.youPronouns} IN ('he', 'she', 'they')`),
    index('idx_story_templates_user').on(table.userId),
    index('idx_story_templates_answer').on(table.sourceAnswerId),
    index('idx_story_templates_context').on(table.sourceContextId),
    index('idx_story_templates_claimable')
      .on(table.createdAt)
      .where(sql`${table.status} IN ('pending', 'generating')`),
    index('idx_story_templates_ready')
      .on(table.origin)
      .where(sql`${table.status} = 'ready'`),
  ]
);
