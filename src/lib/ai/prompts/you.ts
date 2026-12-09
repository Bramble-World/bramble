import { describeLife, type LifeStats } from '@/lib/life/your-life';
import type { StorylineContext } from '@/lib/services/generation/generation.types';
import { isEmptyCanon, type ReaderCanon } from '@/lib/life/canon';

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

/** The reader's love life, as the section says it. */
function loveLife(canon: ReaderCanon): string | null {
  const partner = canon.partner?.name;
  switch (canon.relationship) {
    case 'single':
      return 'single.';
    case 'seeing_someone':
      return partner ? `seeing ${partner}.` : 'seeing someone.';
    case 'together':
      return partner ? `together with ${partner}.` : 'in a relationship.';
    default:
      return null;
  }
}

/** The household, by name and role: "Dana (mom), Theo (little brother)". */
function householdLine(canon: ReaderCanon): string | null {
  return canon.household.length
    ? canon.household.map((m) => `${m.name} (${m.role})`).join(', ')
    : null;
}

/** What wins: the canon over a story's set-up. */
const CANON_OVERRIDE =
  "These are true in every story: a new story must fit them, and where its set-up says otherwise, change the set-up's detail to fit, without remarking on it.";

/**
 * For a story written from the player's own notes (`personal.rewrite`): the
 * notes are their own life, so they win where they speak; the canon fills the
 * rest.
 */
const CANON_OVERRIDE_FROM_NOTES =
  "These are true in every story. The notes below are the reader's own life, so where they say otherwise the notes win; everything they don't say must fit these.";

/** What's open, and that it stays true once a story settles it. */
const CANON_UNKNOWN_TAIL = 'Once a story settles one, it stays true in every story after.';

/** The romance rule: drama, but coherent. One partner at a time. */
function romanceRule(canon: ReaderCanon | null): string {
  const partner = canon?.partner?.name ?? 'their partner';
  if (canon?.relationship === 'seeing_someone' || canon?.relationship === 'together') {
    return `Romance: the reader is with ${partner}. A story may tempt them with someone else, but then the story is about that mess: ${partner} exists, knows or finds out, and remembers. Never a quiet second relationship. If the cast lists someone else as the reader's partner, they are a temptation, not a partner.`;
  }
  if (canon?.relationship === 'single') {
    return 'Romance: the reader is single. A story may start something, and the reader may be torn between two people, but ends up with at most one: never a quiet second relationship on the side.';
  }
  return 'Romance: one partner at a time. A story may start something with someone, but if the reader is with someone else, that person exists, knows or finds out, and it is a mess. Never a quiet second relationship.';
}

/**
 * "## About the reader": the player's canon (`src/lib/life/canon.ts`), the
 * facts about "you" that hold in every story, and the romance rule (one
 * partner at a time; a temptation is a mess the partner knows about, never a
 * quiet second relationship). With nothing known, it says so and still gives
 * the romance rule. Rendered in the user section beside "## The reader",
 * never in a system prompt and never before a cache break, so a writer's
 * system prompt and every cached stretch are the same for every reader.
 */
export function renderAboutReader(
  canon: ReaderCanon | null | undefined,
  { notes = false }: { notes?: boolean } = {}
): string[] {
  const known = canon && !isEmptyCanon(canon) ? canon : null;
  if (!known) {
    return [
      '## About the reader',
      `Nothing about the reader's love life, home, or school or work is known yet. ${CANON_UNKNOWN_TAIL}`,
      romanceRule(null),
      '',
    ];
  }
  const love = loveLife(known);
  const household = householdLine(known);
  const home = known.home ? `${known.home}.` : null;
  const school = known.schoolOrWork ? `${known.schoolOrWork}.` : null;
  const unknown = [
    love ? null : 'love life',
    home || household ? null : 'home',
    school ? null : 'school or work',
  ].filter((part): part is string => part !== null);
  return [
    '## About the reader',
    `What stories have settled about the reader. ${notes ? CANON_OVERRIDE_FROM_NOTES : CANON_OVERRIDE}`,
    love ? `- Love life: ${love}` : null,
    home ? `- Home: ${home}` : null,
    household ? `- Lives with: ${household}.` : null,
    school ? `- School or work: ${school}` : null,
    unknown.length ? `Not known yet: ${unknown.join(', ')}. ${CANON_UNKNOWN_TAIL}` : null,
    romanceRule(known),
    '',
  ].filter((line): line is string => line !== null);
}
