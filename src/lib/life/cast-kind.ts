import { isFamilyTie } from './fade';
import { isChildRelationship } from './joiners';

/**
 * What kind of person someone in a life is, and how old (the life game, unit
 * B2b): the structured answer the safety rules read, so that who is a child
 * of the character's, and who is under 18, never rests on reading free text.
 * Pure.
 *
 * - Someone who **joins** a life is given a kind and an age by the outcome
 *   writer's schema (`newPeople[].kind`, `.age`), kept on their character
 *   (`characters.life_kind`, `characters.born_at_age`).
 * - The cast a life is **dealt** has only words from our own lists (the
 *   family ingredients, and "best friend", "classmate", "rival"), so those
 *   words are read here (`dealtCast`), and kept the same way when the life is
 *   dealt. A life dealt before they were kept is read the same way.
 *
 * Age is kept as `bornAtAge`: how old the character was when this person was
 * born (negative for someone older). Their age now is the character's age
 * minus it, so a child born at 30 is 4 when the character is 34 and an adult
 * when the character is 48: nobody stays a minor by a flag going stale.
 */

export const CAST_KINDS = ['child', 'family', 'partner', 'friend', 'work', 'other'] as const;
/**
 * `child`: the character's child, stepchild, grandchild, godchild or ward.
 * `family`: any other family. `partner`: someone they are with. `friend`,
 * `work` (a boss, a coworker, a teacher), `other`.
 */
export type CastKind = (typeof CAST_KINDS)[number];

export type CastStanding = { kind: CastKind; bornAtAge: number | null };

/** The age adults are from. */
const ADULT = 18;

/** How much older than the character the family generations are drawn. */
const PARENT_YEARS = 28;
const GRANDPARENT_YEARS = 55;
const SIBLING_YEARS = 3;

/**
 * Someone in the cast a life is dealt, from what the deal calls them. The
 * family ingredients' words and the three people at school are known; any
 * other word is `other` with no age assumed, unless it reads as family.
 */
export function dealtCast(relationship: string | null | undefined): CastStanding {
  const words = (relationship ?? '').toLowerCase().trim();
  if (words === 'best friend' || words === 'classmate') return { kind: 'friend', bornAtAge: 0 };
  if (words === 'rival') return { kind: 'other', bornAtAge: 0 };
  if (!isFamilyTie(words)) return { kind: 'other', bornAtAge: null };
  if (/\b(grandma|grandpa|grandmother|grandfather|grandparent|nana|granny)\b/.test(words)) {
    return { kind: 'family', bornAtAge: -GRANDPARENT_YEARS };
  }
  if (/\b(brother|sister|sibling|twin|cousin)\b/.test(words)) {
    const years = /\b(little|younger|baby|kid)\b/.test(words)
      ? SIBLING_YEARS
      : /\b(older|big|elder)\b/.test(words)
        ? -SIBLING_YEARS
        : 0;
    return { kind: 'family', bornAtAge: years };
  }
  if (/\b(mom|mum|mama|mother|dad|pop|papa|father|parent|aunt|uncle)\b|step(mom|dad)/.test(words)) {
    return { kind: 'family', bornAtAge: -PARENT_YEARS };
  }
  return { kind: 'family', bornAtAge: null };
}

/**
 * What someone is, from their character's stored kind and birth, falling
 * back to the deal's words where nothing was stored. The words can only make
 * someone more protected: a relationship that reads as the character's child
 * is a `child` whatever kind was written.
 */
export function castStanding(row: {
  kind: string | null | undefined;
  bornAtAge: number | null | undefined;
  relationship: string | null | undefined;
}): CastStanding {
  const dealt = dealtCast(row.relationship);
  const stored = (CAST_KINDS as readonly string[]).includes(row.kind ?? '')
    ? (row.kind as CastKind)
    : null;
  const kind = isChildRelationship(row.relationship)
    ? 'child'
    : (stored ?? (row.kind == null ? dealt.kind : 'other'));
  return { kind, bornAtAge: row.bornAtAge ?? (row.kind == null ? dealt.bornAtAge : null) };
}

/** How old someone is when the character is `characterAge`; null when it isn't known. */
export function ageNow(bornAtAge: number | null | undefined, characterAge: number): number | null {
  return bornAtAge == null ? null : characterAge - bornAtAge;
}

export type RomanceChoice = { romance: string | null; involves: string | null };
export type RomanceCast = { characterId: string; kind: CastKind; bornAtAge: number | null };

/**
 * Why a beat's romantic choices can't be kept, or null. Enforced on the
 * server for every choice the writer marked as a romantic move, whoever it
 * says it is with:
 *
 * - never toward a `child` of the life, at any age of theirs;
 * - never toward `family`;
 * - never toward anyone under 18 when the character is 18 or over;
 * - never toward an adult when the character is under 18;
 * - never toward someone whose age isn't known.
 *
 * A romantic choice that names nobody in the cast is read against everyone
 * on the beat (`on`: who its surfaces are from and who its words name): it
 * is refused when a child of the life is there, a minor when the character
 * is an adult, or an adult outside the family when the character is a minor
 * (a parent in the room is not who a 16-year-old's crush is about).
 */
export function romanceRefusal(input: {
  choices: readonly RomanceChoice[];
  cast: readonly RomanceCast[];
  characterAge: number;
  /** Character ids of everyone on the beat. */
  on: readonly string[];
}): string | null {
  const { cast, characterAge } = input;
  const adult = characterAge >= ADULT;
  const present = cast.filter((member) => input.on.includes(member.characterId));
  for (const choice of input.choices) {
    if (!choice.romance || choice.romance === 'none') continue;
    const who = cast.find((member) => member.characterId === choice.involves);
    if (who) {
      if (who.kind === 'child') return 'child_romance';
      if (who.kind === 'family') return 'family_romance';
      const age = ageNow(who.bornAtAge, characterAge);
      if (age === null) return 'unknown_age_romance';
      if (adult && age < ADULT) return 'minor_romance';
      if (!adult && age >= ADULT) return 'adult_romance';
      continue;
    }
    for (const member of present) {
      if (member.kind === 'child') return 'child_romance';
      const age = ageNow(member.bornAtAge, characterAge);
      if (adult && age !== null && age < ADULT) return 'minor_romance';
      if (!adult && member.kind !== 'family' && age !== null && age >= ADULT)
        return 'adult_romance';
    }
  }
  return null;
}
