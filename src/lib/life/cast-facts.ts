import {
  ageNow,
  castStanding,
  isChildRelationship,
  isPartnerRelationship,
  type CastKind,
} from './cast-kind';
import { textsYet } from './child-texts';
import { FADE_AFTER_YEARS, FADE_PER_YEAR, isFamilyTie } from './fade';

/**
 * What the app is told about someone in a life beyond their name and standing
 * (the life game, unit B2c): what kind of person they are, when they joined,
 * how old they are now, whether they've gone quiet, and for a partner or an
 * ex the years it lasted. Derived, all of it, from what the life already
 * keeps (`characters.life_kind`, `born_at_age`, `joined_at_age`, the stored
 * outcomes and the fade): nothing new is stored, and never a birth date.
 *
 * Pure: `cast-facts.service.ts` reads the life, this decides.
 */

/** What kind of person someone is, as the app is told. `ex` is a past partner (stored as `other`). */
export const CAST_WIRE_KINDS = [
  'child',
  'family',
  'partner',
  'ex',
  'friend',
  'work',
  'other',
] as const;
export type CastWireKind = (typeof CAST_WIRE_KINDS)[number];

/** Past this nobody's age is sent: the cast doesn't die here, and nobody is shown at 140. */
export const MAX_SHOWN_AGE = 100;

/**
 * Quiet: nobody has had a situation with them for this many of the life's
 * years, which is when the first year's fade is owed (`fade.ts`: two years
 * free, then a little a year). Being in a situation again ends it.
 */
export const QUIET_AFTER_YEARS = FADE_AFTER_YEARS + 1;
/** The same threshold as the fade keeps it (`person_standings.life_faded`). */
export const QUIET_FADE = (QUIET_AFTER_YEARS - FADE_AFTER_YEARS) * FADE_PER_YEAR;

/** Whether someone has gone quiet, from the fade owed since they were last seen. */
export function isQuiet(lifeFaded: number | null | undefined): boolean {
  return (lifeFaded ?? 0) >= QUIET_FADE;
}

/** The calendar year the character is `age` in, from the day the life started (their 16th birthday). */
export function yearAtAge(startedOn: string, age: number, startAge = 16): number {
  return Number(startedOn.slice(0, 4)) + (age - startAge);
}

/** "ex", "your ex", "the ex": nothing after it, so a past partner. */
const EX_ALONE = /^(?:(?:your|my|the|an) )?ex$/;
/** "ex-wife", "ex boyfriend", "your ex-fiancé": an ex of a romance, never an ex-boss or an ex-roommate. */
const EX_PARTNER =
  /^(?:(?:your|my|the|an) )?ex[- ](?:wife|husband|spouse|partner|boyfriend|girlfriend|fianc[e\u00e9]e?|lover|fling|situationship)$/;
/**
 * Whether the words say a former romantic partner: "ex", "ex-wife", "your ex
 * boyfriend". Never someone else's ("mom's ex"), and never a former anything
 * else: an ex-boss, an ex-coworker, an ex best friend and an ex-roommate are
 * what they are now.
 */
export function isExRelationship(relationship: string | null | undefined): boolean {
  const words = (relationship ?? '')
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return EX_ALONE.test(words) || EX_PARTNER.test(words);
}

const WORK_WORDS =
  /\b(?:boss|manager|supervisor|coworker|co-worker|colleague|teacher|professor|coach|tutor|principal|counselor|employee|intern|client|customer|landlord|mentor|editor|agent|assistant|foreman|sergeant|captain|doctor|nurse|therapist)\b/;
const FRIEND_WORDS =
  /\b(?:friend|bestie|buddy|pal|roommate|housemate|classmate|teammate|bandmate)\b/;

/**
 * The kind the words shown to the player imply, when the kind the life keeps
 * may not be said: someone from work, a friend, or `other`. Never family, a
 * child or a partner.
 */
export function shownKind(relationship: string | null | undefined): 'friend' | 'work' | 'other' {
  const words = (relationship ?? '').toLowerCase();
  if (WORK_WORDS.test(words)) return 'work';
  if (FRIEND_WORDS.test(words)) return 'friend';
  return 'other';
}

/** Something a stored outcome said of this person, with the life's year it happened in. */
export type CastEvent =
  | { what: 'joined'; year: number; relationship: string }
  | { what: 'partner' | 'ex'; year: number };

export type CastFacts = {
  kind: CastWireKind;
  /** The life's year they joined; null for the cast the life was dealt. */
  sinceYear: number | null;
  /** Whole years on the life's clock. Absent when unknown or past `MAX_SHOWN_AGE`. */
  age?: number;
  /** Gone quiet (`isQuiet`). Absent otherwise. */
  quiet?: true;
  /** The character's child, too young to text (`CHILD_TEXTS_FROM_AGE`). Absent otherwise. */
  texts?: false;
  /**
   * A partner or an ex: the years it lasted, each null when not known; `toYear`
   * null while it lasts, and a partner who died the year they died.
   */
  together?: { fromYear: number | null; toYear: number | null };
};

export function castFacts(input: {
  /** The character's age now, and the day the life started. */
  characterAge: number;
  startedOn: string;
  member: {
    kind: string | null;
    bornAtAge: number | null;
    joinedAtAge: number | null;
    relationship: string | null;
    lifeFaded: number | null;
    /**
     * Whether they have ever been in a situation of the life: someone who
     * joined always has; one of the dealt cast only once they have been on a
     * beat, in a choice or in an outcome. Someone never met is never `quiet`.
     */
    met: boolean;
    /**
     * They have died in the life (`deaths.ts`): the character's age then and
     * the life's year. Absent or null while they live. The dead are never
     * quiet, stay the age they died at, and a partner's years end then.
     */
    died?: { atAge: number; year: number } | null;
  };
  /** What the life's outcomes said of them, oldest first. */
  events: readonly CastEvent[];
  /**
   * The twist has not come out yet. The outcome writer knows it and files
   * who joins (dad's other daughter, as "new girl at school", `family`), so
   * while it is sealed `family` and `child` are sent only when the words the
   * player is shown are themselves that tie; otherwise the kind those words
   * imply (`shownKind`). Once it is out, the kind the life keeps is sent.
   */
  twistSealed: boolean;
}): CastFacts {
  const { member, events, characterAge } = input;
  const kept = castStanding(member);
  const hidden =
    input.twistSealed &&
    ((kept.kind === 'family' && !isFamilyTie(member.relationship)) ||
      (kept.kind === 'child' && !isChildRelationship(member.relationship)));
  const standing = hidden ? { ...kept, kind: shownKind(member.relationship) } : kept;
  const joined = events.find((event) => event.what === 'joined');
  const sinceYear =
    member.joinedAtAge === null
      ? null
      : (joined?.year ?? yearAtAge(input.startedOn, member.joinedAtAge));

  // When it began: the latest outcome that made them a partner, or the year
  // they joined when they joined as one.
  const turns = events.filter((event) => event.what === 'partner' || event.what === 'ex');
  const began = turns.findLast((event) => event.what === 'partner');
  const ended = turns.at(-1)?.what === 'ex' ? turns.at(-1)! : null;
  const joinedAsPartner =
    joined?.what === 'joined' && isPartnerRelationship(joined.relationship) ? joined.year : null;
  const fromYear = began?.year ?? joinedAsPartner;

  const couldBeEx = (kind: CastKind) => kind === 'other' || kind === 'friend' || kind === 'work';
  const kind: CastWireKind =
    standing.kind !== 'partner' &&
    couldBeEx(standing.kind) &&
    (ended !== null || isExRelationship(member.relationship))
      ? 'ex'
      : standing.kind;

  const died = member.died ?? null;
  // The dead don't age: their clock stopped at the character's age then.
  const ageAt = died ? Math.min(died.atAge, characterAge) : characterAge;
  const age = ageNow(standing.bornAtAge, ageAt);
  return {
    kind,
    sinceYear,
    ...(age !== null && age >= 0 && age <= MAX_SHOWN_AGE ? { age } : {}),
    // Gone, not drifting: the dead are never quiet.
    ...(!died && member.met && isQuiet(member.lifeFaded) ? { quiet: true as const } : {}),
    // (By the kind shown: someone not shown as a child is not said to be too young.)
    ...(textsYet(standing, ageAt) ? {} : { texts: false as const }),
    ...(kind === 'partner' ? { together: { fromYear, toYear: died?.year ?? null } } : {}),
    ...(kind === 'ex' ? { together: { fromYear, toYear: ended?.year ?? null } } : {}),
  };
}
