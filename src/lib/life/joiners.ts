import { firstName } from './shown';

/**
 * New people joining a life (the life game, unit B2b): a partner, a boss, a
 * child, a new friend. A life spans decades, so its cast grows; the outcome
 * writer says who a choice brought in, and this decides who is let in. Pure.
 *
 * Children are never romantic or sexual subjects: each joiner has a kind and
 * an age from the writer's schema, and the server refuses romance by them
 * (`romanceRefusal`, cast-kind.ts). `isChildRelationship` is the backstop.
 */

/** The most people a life's cast holds, the character aside: the four to six dealt, and who joined. */
export const MAX_LIFE_CAST = 14;
/** The most who may join in one life stage. */
export const MAX_JOINERS_PER_STAGE = 2;

export const JOINER_LIMITS = { name: 40, relationship: 40, description: 220 } as const;

export type Joiner = {
  name: string;
  pronouns: 'she' | 'he' | 'they';
  /** What they are to the character, lowercase: "boss", "your husband", "daughter". */
  relationship: string;
  description: string | null;
  /** What kind of person they are (`cast-kind.ts`); the words can upgrade it to `child`. */
  kind: JoinerKind;
  /** How old the character was when they were born: negative for someone older. */
  bornAtAge: number;
};

const KINDS = ['child', 'family', 'partner', 'friend', 'work', 'other'] as const;
type JoinerKind = (typeof KINDS)[number];

/** A joiner as the outcome writer gives one. */
export type ProposedJoiner = {
  name?: string | null;
  pronouns?: string | null;
  relationship?: string | null;
  description?: string | null;
  kind?: string | null;
  /** Their age, in whole years, when they join. */
  age?: number | null;
};

/** The oldest anyone joins at. */
const MAX_JOINER_AGE = 110;

/** Letters, with the marks names have. Nothing else is a name. */
const NAME = /^\p{L}[\p{L}'’. -]*$/u;

const oneLine = (value: string | null | undefined) => (value ?? '').replace(/[ \t]+/g, ' ').trim();

/**
 * Who of the proposed may join, in the order given. Each needs a real name
 * (letters, one line, at most 40) whose first name nobody in the life has
 * (`names`: the cast's and the character's own) and no earlier joiner here
 * has, and what they are to the character. Pronouns that aren't she, he or
 * they are they. Then the caps: `MAX_JOINERS_PER_STAGE` in a stage,
 * `MAX_LIFE_CAST` in the life.
 */
export function admitJoiners(
  proposed: readonly ProposedJoiner[],
  room: {
    names: readonly string[];
    castSize: number;
    joinedThisStage: number;
    /** The character's age when they join. */
    characterAge: number;
  }
): Joiner[] {
  const taken = new Set(room.names.map((name) => firstName(name).toLowerCase()));
  const left = Math.min(
    MAX_JOINERS_PER_STAGE - room.joinedThisStage,
    MAX_LIFE_CAST - room.castSize
  );
  const admitted: Joiner[] = [];
  for (const person of proposed) {
    if (admitted.length >= left) break;
    const raw = person.name ?? '';
    const name = oneLine(raw);
    if (/[\r\n]/.test(raw) || !name || name.length > JOINER_LIMITS.name || !NAME.test(name)) {
      continue;
    }
    const first = firstName(name).toLowerCase();
    if (taken.has(first)) continue;
    const relationship = oneLine(person.relationship).replace(/\s+/g, ' ').toLowerCase();
    if (!relationship || relationship.length > JOINER_LIMITS.relationship) continue;
    const description = oneLine((person.description ?? '').replace(/\s+/g, ' '));
    // Without an age nobody joins: who is under 18 is never guessed.
    const age = person.age;
    if (typeof age !== 'number' || !Number.isInteger(age) || age < 0 || age > MAX_JOINER_AGE) {
      continue;
    }
    const given = (KINDS as readonly string[]).includes(person.kind ?? '')
      ? (person.kind as JoinerKind)
      : 'other';
    // The words are a backstop that can only protect: they make a child of
    // someone the writer filed under anything else, never the other way.
    const kind = isChildRelationship(relationship) ? 'child' : given;
    // A child of the character is younger than the character.
    if (kind === 'child' && age >= room.characterAge) continue;
    taken.add(first);
    admitted.push({
      name,
      pronouns: person.pronouns === 'she' || person.pronouns === 'he' ? person.pronouns : 'they',
      relationship,
      description: description ? description.slice(0, JOINER_LIMITS.description).trimEnd() : null,
      kind,
      bornAtAge: room.characterAge - age,
    });
  }
  return admitted;
}

/** Words that are a child of the character's whoever says them. */
const OWN_CHILD =
  /\b(?:step|god|grand|foster[ -]?)?(?:son|daughter)s?\b|\b(?:step|god|grand|foster[ -]?)(?:child|children|kid|kids|baby|babies)\b|\bward\b/;
/** Words that are one only when they are the character's ("your kid", "my little girl"). */
const THEIR_CHILD =
  /\b(?:your|my|our|their|her|his)\s+(?:own\s+|little\s+|baby\s+|eldest\s+|youngest\s+|oldest\s+|first\s+|second\s+|only\s+|newborn\s+)*(?:child|children|kid|kids|baby|babies|girl|boy|girls|boys|toddler|newborn|twins)\b/;

/**
 * Whether what someone is to the character reads as the character's own
 * child, stepchild, grandchild, godchild or ward. A backstop beside the kind
 * the writer gives (`cast-kind.ts`): it can make someone a `child`, never
 * unmake one. "The new kid at school" is somebody's child, not the
 * character's, and neither is someone else's ("your boss's son").
 */
export function isChildRelationship(relationship: string | null | undefined): boolean {
  const words = (relationship ?? '')
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .trim();
  if (!words || /'s\s/.test(words)) return false;
  if (/^(?:child|kid|baby|newborn|toddler)$/.test(words)) return true;
  return OWN_CHILD.test(words) || THEIR_CHILD.test(words);
}
