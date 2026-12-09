import type { TextingProfile } from '@/lib/voices/texting';
import {
  pgTable,
  uuid,
  index,
  uniqueIndex,
  jsonb,
  text,
  boolean,
  check,
  pgEnum,
  timestamp,
} from 'drizzle-orm/pg-core';
import { timestamps } from '../../../util/timestamps';
import { users } from '../users';
import { sql } from 'drizzle-orm/sql/sql';

/**
 * How central someone is to the player's life, as a TV show's cast is: the main
 * cast the player comes back for, supporting cast who recur now and then, and
 * extras who were there for a scene. Judged when a story ends
 * (`src/lib/services/life/cast.service.ts`), behind `LIFE_STATE`.
 */
export const castTierEnum = pgEnum('cast_tier', ['main', 'supporting', 'extra']);

export const persons = pgTable(
  'persons',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    name: text().notNull(),
    sourceContactRef: text('source_contact_ref'), // pointer to the real contact/handle, not raw content

    // True for exactly one person per user: the account holder themselves,
    // represented as a person so they can be cast as a character, have a
    // voice profile, and participate in relationships like anyone else.
    isSelf: boolean('is_self').notNull().default(false),

    /**
     * How the story refers to them: 'he', 'she' or 'they'. Null when nobody
     * said — every person an import created — and the model is then left to
     * read it from the story. Set by the iPhone's naming screen, where a skipped
     * choice is stored as 'they' because that is what the reader was told the
     * story would use.
     */
    pronouns: text().$type<'he' | 'she' | 'they'>(),

    // Canonical voice, aggregated across all storylines this person appears in.
    voiceProfile: jsonb('voice_profile').$type<{
      vocabulary?: string[];
      tone?: string;
      quirks?: string[];
      // How they text in every story: `src/lib/voices/texting.ts`.
      texting?: TextingProfile;
      sampleTurns?: string[];
    }>(),

    /**
     * Their place in the player's cast (`castTierEnum`). Null until a story
     * they are in has been judged. Only ever raised by a judgment; the one way
     * down is the main cast's cap (`MAIN_CAST_MAX`), which moves the
     * least-involved to supporting. Never set on the player's own person.
     */
    castTier: castTierEnum('cast_tier'),
    castTierAt: timestamp('cast_tier_at', { withTimezone: true }),

    ...timestamps,
  },
  (table) => [
    index('idx_persons_user').on(table.userId),
    uniqueIndex('idx_persons_user_contact').on(table.userId, table.sourceContactRef),
    uniqueIndex('idx_persons_one_self_per_user')
      .on(table.userId)
      .where(sql`${table.isSelf} = true`),
    check('chk_persons_pronouns', sql`${table.pronouns} IN ('he', 'she', 'they')`),
  ]
);
