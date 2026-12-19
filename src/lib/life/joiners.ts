import { firstName } from './shown';

/**
 * New people joining a life (the life game, unit B2b): a partner, a boss, a
 * child, a new friend. A life spans decades, so its cast grows; the outcome
 * writer says who a choice brought in, and this decides who is let in. Pure.
 *
 * Children are never romantic or sexual subjects: `isChildRelationship` is
 * how the guard knows one (`romanceWithChild`, guard.ts).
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
};

/** A joiner as the outcome writer gives one. */
export type ProposedJoiner = {
  name?: string | null;
  pronouns?: string | null;
  relationship?: string | null;
  description?: string | null;
};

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
  room: { names: readonly string[]; castSize: number; joinedThisStage: number }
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
    taken.add(first);
    admitted.push({
      name,
      pronouns: person.pronouns === 'she' || person.pronouns === 'he' ? person.pronouns : 'they',
      relationship,
      description: description ? description.slice(0, JOINER_LIMITS.description).trimEnd() : null,
    });
  }
  return admitted;
}

const CHILD =
  /\b(son|daughter|child|kid|baby|toddler|newborn|stepson|stepdaughter|stepchild|grandson|granddaughter|grandchild|niece|nephew)\b/;

/** Whether what someone is to the character makes them a child of the life. */
export function isChildRelationship(relationship: string | null | undefined): boolean {
  return CHILD.test((relationship ?? '').toLowerCase());
}
