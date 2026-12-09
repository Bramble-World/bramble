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
  he: 'the reader is never pregnant, never "the girl who…", never called "she"',
  she: 'the reader is never "the guy who…", never called "he"',
  they: 'the reader is never called "he" or "she", and no gendered words for the reader',
};

/** What wins over the rest of the prompt, so a set-up written for anyone never overrides it. */
const OVERRIDE =
  'If anything else in this prompt (your line in the cast, what has happened, the background) implies otherwise, these pronouns win: change that detail to fit, without remarking on it.';

/**
 * With no pronouns: never a gender, and the tie-breaker against anything
 * else in the prompt that implies one (keep the role, drop the gendered word).
 * "Else in this prompt", not "below": in the beat writer the timeline and the
 * background come before it, ahead of the cache breaks.
 */
const UNKNOWN =
  'The reader\'s gender is not known, and that outranks anything else in this prompt that implies one: never give the reader a gender. No gendered words for the reader (girl, guy, bridesmaid, groomsman, girlfriend, boyfriend): keep the role and drop the word ("maid of honor" becomes "in the wedding party"). No plot that needs a gender, and when anyone mentions the reader they say "they".';

/**
 * With no pronouns, for a story written from the player's own notes
 * (`personal.rewrite`): the notes may say who they are, so follow them, and
 * add nothing they don't say.
 */
const UNKNOWN_FROM_NOTES =
  "The reader's gender is not known: follow only what the notes below say about the reader, and never add a gender they don't.";

/**
 * Who the reader is, for every prompt that writes "you" (2026-12-09: stories
 * wrote a male player as female, even a pregnancy, because nothing told the
 * model otherwise). Their pronouns, when they gave them, outrank anything a
 * story's set-up implies; when they didn't, the reader is never given a
 * gender at all, or, from the player's own notes (`unknown: 'notes'`), only
 * what the notes say. Rendered in the user section, never the system prompt, so a writer's
 * system prompt (and its cache) is the same for every reader.
 */
export function renderReader(
  pronouns: ReaderPronouns,
  { unknown = 'never' }: { unknown?: 'never' | 'notes' } = {}
): string[] {
  return [
    '## The reader',
    pronouns
      ? `The reader is ${PRONOUN_LABELS[pronouns]}. Everyone refers to the reader this way, and the reader's body, life and roles fit it: ${NEVER[pronouns]}. ${OVERRIDE}`
      : unknown === 'notes'
        ? UNKNOWN_FROM_NOTES
        : UNKNOWN,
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
