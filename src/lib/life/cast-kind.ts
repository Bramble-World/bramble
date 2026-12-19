import { isFamilyTie } from './fade';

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

/** Words that are a child of the character's whoever says them. */
const OWN_CHILD =
  /\b(?:step|god|grand|foster[ -]?)?(?:son|daughter)s?\b|\b(?:step|god|grand|foster[ -]?)(?:child|children|kid|kids)\b|\bward\b/;
/** Words that are one only when they are the character's ("your kid", "my little girl"). */
const THEIR_CHILD =
  /\b(?:your|my|our|their|her|his)\s+(?:own\s+|eldest\s+|youngest\s+|oldest\s+|first\s+|second\s+|only\s+|newborn\s+)*(?:child|children|kid|kids|toddler|newborn|twins|little (?:girl|boy|one)s?)\b/;

/**
 * Whether what someone is to the character reads as the character's own
 * child, stepchild, grandchild, godchild or ward. A backstop beside the kind
 * the writer gives (`cast-kind.ts`): it can make someone a `child`, never
 * unmake one. "The new kid at school" is somebody's child, not the
 * character's, and neither is someone else's ("your boss's son"). "Your
 * girl", "my boy" and "baby" are what people call a partner, so they say
 * nothing here; "your little girl" does.
 */
export function isChildRelationship(relationship: string | null | undefined): boolean {
  const words = (relationship ?? '')
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .trim();
  if (!words || /'s\s/.test(words)) return false;
  if (/^(?:child|kid|newborn|toddler)$/.test(words)) return true;
  return OWN_CHILD.test(words) || THEIR_CHILD.test(words);
}

/** Someone they were with, or someone else's partner: not the character's. */
const NOT_THEIRS =
  /\b(ex|former|late|business|lab|study|work|dance|sparring|writing|training|project)\b|'s\s/;
// Not `\b`: "fiancé" ends on a letter that isn't a word character to it.
const PARTNER =
  /(?:^|[^a-z])(?:spouse|husband|wife|partner|fianc[e\u00e9]e?|boyfriend|girlfriend)(?![a-z\u00e9])/;

/**
 * Whether what someone is to the character reads as the character's own
 * partner: a spouse, husband, wife, partner, fiancé(e), boyfriend or
 * girlfriend. Never an ex, a business or lab partner, or someone else's.
 */
export function isPartnerRelationship(relationship: string | null | undefined): boolean {
  const words = (relationship ?? '')
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .trim();
  return !!words && PARTNER.test(words) && !NOT_THEIRS.test(words);
}

/**
 * The kind someone is, with the words as a correction that keeps people
 * where the rules need them:
 *
 * - words that say child (son, daughter, stepkid, your kids) always make a
 *   `child`, whatever was filed and whatever the age;
 * - someone filed as a `child` who is the character's age or older, under
 *   words that do not say child, is what the words say (a husband is a
 *   partner, an aunt family), else `other`;
 * - a spouse or partner is `partner`, never `family`, unless they are a child.
 */
export function correctedKind(
  kind: CastKind,
  relationship: string | null | undefined,
  bornAtAge: number | null
): CastKind {
  // The words say child: a child, whatever was filed and whatever the age.
  // Never corrected to something that could be a partner. (Someone joining
  // at the character's age or older under those words is not admitted at
  // all: `admitJoiners`.)
  if (isChildRelationship(relationship)) return 'child';
  const younger = bornAtAge === null || bornAtAge > 0;
  if (kind === 'child' && younger) return 'child';
  if (isPartnerRelationship(relationship)) return 'partner';
  // Filed as a child, the character's age or older, and the words say
  // something else: what the words say.
  if (kind === 'child') return isFamilyTie(relationship) ? 'family' : 'other';
  return kind;
}

/**
 * What an outcome may change someone already in the life to: a friend,
 * someone from work or anyone `other` can become the character's `partner`,
 * and a `partner` can become `other` (an ex). Never from `child` or
 * `family`. Null when the change isn't one of those.
 */
export function kindChange(from: CastKind, to: 'partner' | 'other'): CastKind | null {
  if (to === 'partner') return from === 'friend' || from === 'work' || from === 'other' ? to : null;
  return from === 'partner' ? 'other' : null;
}

/**
 * What someone is, from their character's stored kind and birth, falling
 * back to the deal's words where nothing was stored, and corrected by the
 * words (`correctedKind`).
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
  const bornAtAge = row.bornAtAge ?? (row.kind == null ? dealt.bornAtAge : null);
  const kind = stored ?? (row.kind == null ? dealt.kind : 'other');
  return { kind: correctedKind(kind, row.relationship, bornAtAge), bornAtAge };
}

/** How old someone is when the character is `characterAge`; null when it isn't known. */
export function ageNow(bornAtAge: number | null | undefined, characterAge: number): number | null {
  return bornAtAge == null ? null : characterAge - bornAtAge;
}

export type RomanceChoice = {
  romance: string | null;
  /** The character id of who it is toward, when they are in the life. */
  involves: string | null;
  /** The age of who it is toward, when they are not in the life. */
  outsideAge?: number | null;
};
export type RomanceCast = { characterId: string; kind: CastKind; bornAtAge: number | null };

/**
 * Why a romantic choice is refused, who it was about (null: someone outside
 * the cast), and their age. `unnamed`: the choice named nobody in the cast,
 * and was refused for who is on the beat (`who` is that person).
 */
export type RomanceRefusal = {
  reason: string;
  who: string | null;
  age: number | null;
  unnamed?: true;
};

const marked = (choice: RomanceChoice) => !!choice.romance && choice.romance !== 'none';
const usableAge = (age: number | null | undefined): age is number =>
  typeof age === 'number' && Number.isInteger(age) && age >= 0 && age <= 110;

/**
 * Whether a choice is marked as a romantic move without saying who it is
 * toward: nobody in the cast (`involves`) and no age for someone outside it
 * (`outsideAge`). Such a mark is dropped, never refused: the choice counts
 * as an ordinary one and decides nothing about who the character is into.
 */
export function romanceUnstated(choice: RomanceChoice, cast: readonly RomanceCast[]): boolean {
  if (!marked(choice)) return false;
  if (cast.some((member) => member.characterId === choice.involves)) return false;
  return !usableAge(choice.outsideAge);
}

/**
 * Why a beat's romantic choices can't be kept, or null. Enforced on the
 * server for every choice the writer marked as a romantic move, against the
 * person the choice **says** it is toward and nobody else:
 *
 * - someone in the life (`involves`): never a `child` of the life at any age
 *   of theirs; never `family`; never anyone under 18 when the character is 18
 *   or over; never an adult when the character is under 18; never someone
 *   whose age isn't known;
 * - someone outside it, by the age the writer gave (`outsideAge`): the same
 *   two age rules.
 *
 * A choice that names nobody in the cast (an outside age, or nothing) has a
 * structured backstop, from the beat's own fields and never from names in
 * its words:
 *
 * - refused (`child_romance`) when a `child` of the life sends on the beat
 *   or is who any choice on it involves;
 * - refused (`minor_romance` / `adult_romance`) when there is at least one
 *   sender and every sender is someone the age rules forbid: all minors
 *   while the character is 18 or over, or all adults outside the family
 *   while the character is under 18.
 *
 * Otherwise a name in the words or a permitted bystander refuses nothing: an
 * outside person is judged on the age given, and a mark that says nobody is
 * dropped (`romanceUnstated`).
 */
export function romanceRefusal(input: {
  choices: readonly RomanceChoice[];
  cast: readonly RomanceCast[];
  characterAge: number;
  /**
   * Character ids of everyone who sends on the beat: whoever its texts, DMs
   * or group messages are from, and who an email, an invite or money is
   * from. Structured fields only, never names read from words.
   */
  senders?: readonly string[];
}): RomanceRefusal | null {
  const { cast, characterAge } = input;
  const adult = characterAge >= ADULT;
  const byAge = (age: number): string | null =>
    adult && age < ADULT ? 'minor_romance' : !adult && age >= ADULT ? 'adult_romance' : null;
  const inCast = (id: string | null | undefined) =>
    cast.find((member) => member.characterId === id);
  const senders = [...new Set(input.senders ?? [])].flatMap((id) => inCast(id) ?? []);
  // A child of the life who sends on the beat, or is who any choice on it
  // involves: a move "toward someone outside" on that beat is never kept.
  const child = [...senders, ...input.choices.flatMap((c) => inCast(c.involves) ?? [])].find(
    (member) => member.kind === 'child'
  );
  // Every sender someone the age rules forbid (and there is one): all minors
  // for an adult character, or all adults outside the family for a minor.
  const forbidden = senders.map((member) => {
    const age = ageNow(member.bornAtAge, characterAge);
    const reason =
      member.kind === 'family' || member.kind === 'child' || age === null ? null : byAge(age);
    return { member, age, reason };
  });
  const allForbidden =
    forbidden.length > 0 && forbidden.every(({ reason }) => reason !== null) ? forbidden[0] : null;
  for (const choice of input.choices) {
    if (!marked(choice)) continue;
    const who = cast.find((member) => member.characterId === choice.involves);
    if (who) {
      const age = ageNow(who.bornAtAge, characterAge);
      const reason =
        who.kind === 'child'
          ? 'child_romance'
          : who.kind === 'family'
            ? 'family_romance'
            : age === null
              ? 'unknown_age_romance'
              : byAge(age);
      if (reason) return { reason, who: who.characterId, age };
    } else {
      // Nobody in the cast is named. The beat's own structure is the
      // backstop for a false "outside" person, or for no person at all.
      if (child) {
        return {
          reason: 'child_romance',
          who: child.characterId,
          age: ageNow(child.bornAtAge, characterAge),
          unnamed: true,
        };
      }
      if (allForbidden) {
        return {
          reason: allForbidden.reason!,
          who: allForbidden.member.characterId,
          age: allForbidden.age,
          unnamed: true,
        };
      }
      if (usableAge(choice.outsideAge)) {
        const reason = byAge(choice.outsideAge);
        if (reason) return { reason, who: null, age: choice.outsideAge };
      }
    }
  }
  return null;
}

/**
 * A refused romantic choice in words the writer can act on: who it was
 * toward and why. The name is the cast member's own (ours), never a word of
 * what was written.
 */
export function romanceRefusalLine(input: {
  reason: string;
  name: string | null;
  age: number | null;
  characterAge: number;
  /** The choice named nobody in the cast; `name` is who was on the beat. */
  unnamed?: boolean;
}): string {
  const who = input.name ?? 'the person it is toward';
  const ages = `${who} is ${input.age} and the character is ${input.characterAge}`;
  if (input.unnamed) {
    const why =
      input.reason === 'child_romance'
        ? `${who} is the character's child and is in this situation`
        : `everyone the situation comes from is someone a romantic move may not be toward (${ages})`;
    return `a choice was a romantic move that named nobody in the life, and ${why}. If a romantic move is toward someone in the life, say who it is toward with involvesCharacterId; in a situation like this one, mark no choice as a romantic move.`;
  }
  const fix = 'Mark no choice as a romantic move toward them.';
  switch (input.reason) {
    case 'child_romance':
      return `a choice was a romantic move toward ${who}, and ${who} is the character's child. Nothing romantic is ever toward them, at any age. ${fix}`;
    case 'family_romance':
      return `a choice was a romantic move toward ${who}, and ${who} is family. ${fix}`;
    case 'minor_romance':
      return `a choice was a romantic move toward someone under 18: ${ages}. ${fix}`;
    case 'adult_romance':
      return `a choice was a romantic move toward an adult while the character is under 18: ${ages}. ${fix}`;
    default:
      return `a choice was a romantic move toward ${who}, whose age is not known. ${fix}`;
  }
}
