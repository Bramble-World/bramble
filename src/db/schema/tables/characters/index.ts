import type { TextingProfile } from '@/lib/voices/texting';
import {
  pgTable,
  uuid,
  date,
  index,
  integer,
  jsonb,
  text,
  pgEnum,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { timestamps } from '../../../util/timestamps';
import { storylines } from '../storylines';
import { persons } from '../persons';

export const characterRoleEnum = pgEnum('character_role', [
  'protagonist',
  'antagonist',
  'supporting',
]);

export const characters = pgTable(
  'characters',
  {
    id: uuid().primaryKey().defaultRandom(),
    storylineId: uuid('storyline_id')
      .notNull()
      .references(() => storylines.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'cascade' }),

    role: characterRoleEnum().notNull().default('supporting'),
    description: text(), // storyline-specific framing

    /**
     * What this person is trying to get, in this story.
     *
     * The thing that makes a character able to act rather than only respond. A
     * voice profile governs how someone speaks; nothing governed what they were
     * after, so a character the situation did not hand initiative to had no move
     * available except replying to whoever spoke last. Measured before this
     * existed: across 17 generated beats of a three-person storyline, one
     * housemate was the subject of four and the other of none, while being
     * present in eleven.
     *
     * Deliberately something another person can grant or refuse — "wants the
     * three of them to eat together before the move is finished", not "wants to
     * feel respected". A want nobody can withhold generates nothing.
     */
    want: text(),
    /** What they steer around. Null when the conversation never shows one. */
    avoids: text(),

    // Optional deviation from the person's canonical voice, for this storyline only.
    voiceProfileOverride: jsonb('voice_profile_override').$type<{
      vocabulary?: string[];
      tone?: string;
      quirks?: string[];
      texting?: TextingProfile;
    }>(),

    /**
     * A life only (the life game): the character's age when this person
     * joined the life (`admitJoiners`, src/lib/life/joiners.ts). Null for
     * everyone dealt with it, and for every story's character.
     */
    joinedAtAge: integer('joined_at_age'),

    /**
     * A life only: what kind of person this is to the character (`CAST_KINDS`,
     * src/lib/life/cast-kind.ts): `child`, `family`, `partner`, `friend`,
     * `work` or `other`. From the outcome writer's schema for someone who
     * joined, from the deal's own words for the cast dealt. What the romance
     * rules and the family fade floor read. Null for a story's character and
     * for a life dealt before it was kept (then read from the deal's words).
     */
    lifeKind: text('life_kind'),

    /**
     * A life only: how old the character was when this person was born
     * (negative for someone older). Their age at any point is the character's
     * age minus this, so "under 18" follows the life's clock.
     */
    bornAtAge: integer('born_at_age'),

    /**
     * A life only: the character's age, and the date in the life, when this
     * person died (`deathDue`, src/lib/life/deaths.ts). Both null while they
     * live. Someone who has died never sends, joins or fades again.
     */
    diedAtAge: integer('died_at_age'),
    diedOn: date('died_on'),

    ...timestamps,
  },
  (table) => [
    index('idx_characters_storyline').on(table.storylineId),
    index('idx_characters_person').on(table.personId),
    uniqueIndex('idx_characters_storyline_person').on(table.storylineId, table.personId),
  ]
);
