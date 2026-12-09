import { describeLife, type LifeStats } from '@/lib/life/your-life';
import type { StorylineContext } from '@/lib/services/generation/generation.types';

/**
 * How the reader is doing lately ("your life", `src/lib/life/your-life.ts`),
 * as a prompt is shown it: one line of fixed words, never the numbers behind
 * them. Shared by the consequence step and the beat writer, so both read the
 * same words.
 */
export function renderYou(you: LifeStats): string[] {
  return ['## How the reader is lately', describeLife(you), ''];
}

/** The reader's own pronouns: their self person's (`persons.pronouns`), null when unset. */
export type ReaderPronouns = 'he' | 'she' | 'they' | null;

/** How a cast line states someone's pronouns. Shared by every prompt that states them. */
export const PRONOUN_LABELS = { he: 'he/him', she: 'she/her', they: 'they/them' } as const;

/** What each set of pronouns rules out for the reader, as examples the model can't miss. */
const NEVER: Record<NonNullable<ReaderPronouns>, string> = {
  he: 'never a pregnancy, never "the girl who…", never "she"',
  she: 'never "the guy who…", never "he"',
  they: 'never "he" or "she", and no gendered words for them (girl, guy, bridesmaid, groomsman)',
};

/**
 * Who the reader is, for every prompt that writes "you" (2026-12-09: stories
 * wrote a male player as female, even a pregnancy, because nothing told the
 * model otherwise). Their pronouns, when they gave them, outrank anything a
 * story's set-up implies; when they didn't, the reader is never given a
 * gender at all. Rendered in the user section, never the system prompt, so a
 * writer's system prompt (and its cache) is the same for every reader.
 */
export function renderReader(pronouns: ReaderPronouns): string[] {
  return [
    '## The reader',
    pronouns
      ? `The reader is ${PRONOUN_LABELS[pronouns]}. Everyone refers to the reader this way, and the reader's body, life and roles fit it (${NEVER[pronouns]}). Where the set-up implies otherwise, follow this.`
      : 'The reader\'s gender is not known, so never give them one: no gendered words for the reader (girl, guy, bridesmaid, groomsman, girlfriend, boyfriend), no "he" or "she" for them, and no plot that needs a gender.',
    '',
  ];
}

/**
 * The reader's pronouns in a storyline: those of its self character, whose
 * person is the player's self person (every story casts them). A story without
 * one has no reader to describe, so null.
 */
export function readerPronouns(storyline: Pick<StorylineContext, 'characters'>): ReaderPronouns {
  return storyline.characters.find((c) => c.isSelf)?.pronouns ?? null;
}
