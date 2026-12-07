/**
 * Who among a player's people is the same person twice: the rules for merging
 * duplicates (`src/lib/services/life/merge-people.service.ts`) and for reusing
 * someone when a new story is copied, rather than minting them again. Pure, so
 * every rule is tested on its own.
 *
 * Two of a player's persons are one person when they have the same name (any
 * case, any spacing), unless something clearly makes them two: different
 * pronouns, two people in one story, two different imported contacts, or
 * relationships to the player that one person can't move between ("Maya, your
 * sister" and "Maya, your coworker"; `relationshipsCompatible`). A recurring
 * pool character's relationship moves on between stories (your partner in
 * one, your ex in the next), and to the player that's one person, whose
 * relationship is now the newest (`newestRelationshipType`).
 */
import { isRoleName } from '@/lib/people/role-name';
import { MAX_FACTS_PER_PERSON, relationshipKind, tidyFact } from './standing';
import { highestTier, type CastTier } from './cast';

/** One of the player's persons, as the duplicate rules see them. */
export type PersonRecord = {
  personId: string;
  name: string;
  pronouns: 'he' | 'she' | 'they' | null;
  /** What they are to the player (their relationship with the self person), as stored. */
  relationshipType: string | null;
  /** The hashed contact an import made them from; null for everyone on iPhone. */
  sourceContactRef: string | null;
  /** The storylines they are cast in. */
  storylineIds: readonly string[];
  /**
   * Cast in a story made from the player's ChatGPT stories: a real person,
   * by their real name. One is only ever the same person as another such
   * person, never someone a pool story invented (as `matchByName` holds for
   * new ChatGPT stories).
   */
  fromChatGPT: boolean;
  /**
   * When the most recently active of their stories was last played (its
   * sessions' `last_active_at`, else when it was made); null for none.
   */
  storyActiveAt: Date | null;
  /** When their newest standing change was recorded; null for none. */
  lastChangeAt: Date | null;
  createdAt: Date;
};

/** Why two same-name people were kept apart. A code, never text. */
export type ConflictReason = 'relationship' | 'pronouns' | 'same_story' | 'contact' | 'chatgpt';

/** A name as it's compared: any case, no spacing. "Ivo", " ivo " and "I vo" are one name. */
export function normalizeName(name: string): string {
  return name.normalize('NFC').toLowerCase().replace(/\s+/g, '');
}

/** Relationship words that say nothing about who someone is to the player. */
const NEUTRAL_RELATIONSHIPS = new Set([
  'someone',
  'somebody',
  'someone you know',
  'person',
  'acquaintance',
  'contact',
  'unknown',
  'other',
  'none',
  'nobody',
]);

/** Where a relationship phrase's head ends and what qualifies it begins (as `standing.ts` reads it). */
const QUALIFIER = /,|\s(since|from|in|at|who|that|and|of|on|with|for)\s/;

/**
 * What a relationship type is, as the duplicate rules compare it: the kind
 * `relationshipKind` reads ("your older sister" and "sibling" are both
 * `sibling`), else the phrase's head in plain words ("your coworker at the
 * café" is `coworker`), or null when it says nothing (no type, or a neutral
 * word like "someone").
 */
export function relationshipKey(relationshipType: string | null | undefined): string | null {
  if (!relationshipType) return null;
  const kind = relationshipKind(relationshipType);
  if (kind) return kind;
  const head = relationshipType
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/_/g, ' ')
    .split(QUALIFIER)[0]
    .replace(/^((your|my|an?|the)\s+)+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!head || NEUTRAL_RELATIONSHIPS.has(head)) return null;
  return head;
}

/**
 * The broad kinds of relationship one person can move between: a partner
 * becomes an ex, a friend a best friend, a crush a partner, a coworker a boss.
 * Family is fixed: a sister is never also a mother, so within family only the
 * same kind of relative matches.
 */
export type RelationshipCategory = 'family' | 'romantic_close' | 'work_school' | 'other';

/** Family words, as the kind of relative they name. */
const FAMILY: Record<string, string> = {
  family: '',
  relative: '',
  sibling: 'sibling',
  sister: 'sibling',
  brother: 'sibling',
  twin: 'sibling',
  stepsister: 'sibling',
  stepbrother: 'sibling',
  stepsibling: 'sibling',
  parent: 'parent',
  mom: 'parent',
  mum: 'parent',
  mother: 'parent',
  dad: 'parent',
  father: 'parent',
  stepmom: 'parent',
  stepdad: 'parent',
  stepmother: 'parent',
  stepfather: 'parent',
  child: 'child',
  kid: 'child',
  son: 'child',
  daughter: 'child',
  stepson: 'child',
  stepdaughter: 'child',
  cousin: 'cousin',
  aunt: 'aunt',
  auntie: 'aunt',
  aunty: 'aunt',
  uncle: 'uncle',
  niece: 'niece',
  nephew: 'nephew',
  grandparent: 'grandparent',
  grandma: 'grandparent',
  grandmother: 'grandparent',
  granny: 'grandparent',
  nan: 'grandparent',
  nana: 'grandparent',
  grandpa: 'grandparent',
  grandfather: 'grandparent',
  grandchild: 'grandchild',
  granddaughter: 'grandchild',
  grandson: 'grandchild',
};

/** Romance and closeness: who someone you're close to can become. */
const ROMANTIC_CLOSE = new Set([
  'partner',
  'crush',
  'ex',
  'best_friend',
  'old_friend',
  'friend',
  'roommate',
  'flatmate',
  'housemate',
  'bestie',
  'date',
  'situationship',
  'fling',
  'lover',
]);

/**
 * Work and school. Peers (a coworker, a classmate) are often also a friend or
 * a crush, so they match romance and closeness; anyone else at work or school
 * (a boss, a teacher, a student) never does: your teacher is never also your ex.
 */
const WORK_SCHOOL_PEERS = new Set([
  'coworker',
  'co-worker',
  'colleague',
  'classmate',
  'schoolmate',
  'teammate',
  'labmate',
  'lab partner',
  'project partner',
  'study partner',
  'business partner',
  'debate partner',
]);
/** Over the player: a boss, a teacher. Never also someone under them, or someone they're romantic or close with. */
const WORK_SCHOOL_ABOVE = new Set([
  'boss',
  'manager',
  'supervisor',
  'employer',
  'teacher',
  'professor',
  'coach',
  'tutor',
  'mentor',
  'principal',
]);
/** Under the player: an employee, a student. */
const WORK_SCHOOL_BELOW = new Set(['employee', 'intern', 'student', 'trainee']);
/** Work and school, neither over nor under. */
const WORK_SCHOOL_OTHERS = new Set(['client', 'customer']);

/**
 * A relationship's category, and the kind within it that matters: for
 * family, which relative; for work and school, `peer`, `above` (a boss, a
 * teacher) or `below` (an employee, a student).
 */
type Category = { category: RelationshipCategory; kind: string | null };

const ROMANTIC: Category = { category: 'romantic_close', kind: null };
const OTHER: Category = { category: 'other', kind: null };

/** One word or phrase, if it's listed. */
function lookup(word: string): Category | null {
  if (Object.hasOwn(FAMILY, word)) return { category: 'family', kind: FAMILY[word] || null };
  if (ROMANTIC_CLOSE.has(word)) return ROMANTIC;
  if (WORK_SCHOOL_PEERS.has(word)) return { category: 'work_school', kind: 'peer' };
  if (WORK_SCHOOL_ABOVE.has(word)) return { category: 'work_school', kind: 'above' };
  if (WORK_SCHOOL_BELOW.has(word)) return { category: 'work_school', kind: 'below' };
  if (WORK_SCHOOL_OTHERS.has(word)) return { category: 'work_school', kind: null };
  return null;
}

/** A relationship key's category: the whole phrase first ("lab partner" isn't a partner), then its last word ("older cousin"). */
function categoryOfKey(key: string): Category {
  const whole = lookup(key);
  if (whole) return whole;
  const words = key.split(/\s+/);
  const last = words[words.length - 1] ?? '';
  // "your tennis partner": `relationshipKind` already said it isn't romance.
  if (last === 'partner' && words.length > 1) return OTHER;
  return lookup(last) ?? OTHER;
}

/** What a relationship type is, as the duplicate rules sort it, or null when it says nothing. */
function categorize(relationshipType: string | null | undefined): Category | null {
  const key = relationshipKey(relationshipType);
  if (key === null || !relationshipType) return null;
  const phrase = relationshipType.toLowerCase().replace(/’/g, "'").replace(/_/g, ' ');
  // "your ex's sister", "your best friend's mom": someone else's, not the player's own.
  if (key.includes("'")) return OTHER;
  // "your sister-in-law", "your mother in law": family, their own kind of relative.
  const inLaw = /([a-z]+)[\s-]+in[\s-]+law\b/.exec(phrase);
  if (inLaw) {
    const relative = lookup(relationshipKey(inLaw[1]) ?? inLaw[1]);
    return { category: 'family', kind: `${relative?.kind ?? inLaw[1]}_in_law` };
  }
  // "your ex-boss", "your ex-stepbrother": what they were, unless that was romance.
  if (key === 'ex') {
    const was = /\bex[\s-]+([a-z]+)/.exec(phrase)?.[1];
    const before = was ? categoryOfKey(relationshipKey(was) ?? was) : OTHER;
    return before.category === 'other' ? ROMANTIC : before;
  }
  return categoryOfKey(key);
}

/**
 * Which broad kind of relationship a relationship type is, or null when it
 * says nothing (no type, or a neutral word like "someone"). Anything not
 * listed (a neighbour, a stranger, someone else's sister) is `other`.
 */
export function relationshipCategory(
  relationshipType: string | null | undefined
): RelationshipCategory | null {
  return categorize(relationshipType)?.category ?? null;
}

/**
 * Whether one person could be both: unless the relationships clearly make
 * them two people. One unknown or neutral, or two kinds one person can move
 * between (`RelationshipCategory`), match. Never: family and anything else,
 * two different kinds of relative, someone over the player at work or school
 * and someone under them (a teacher and a student), or a boss or teacher and
 * someone the player is romantic or close with. `other` (a neighbour) matches
 * anything but family.
 */
export function relationshipsCompatible(a: string | null, b: string | null): boolean {
  const ca = categorize(a);
  const cb = categorize(b);
  if (ca === null || cb === null) return true;
  if (ca.category === 'family' || cb.category === 'family') {
    return (
      ca.category === cb.category && (ca.kind === null || cb.kind === null || ca.kind === cb.kind)
    );
  }
  if (ca.category === 'other' || cb.category === 'other') return true;
  if (ca.category === 'work_school' && cb.category === 'work_school') {
    const kinds = new Set([ca.kind, cb.kind]);
    return !(kinds.has('above') && kinds.has('below'));
  }
  if (ca.category === cb.category) return true;
  // Romance and closeness with work and school: only a peer.
  return (ca.category === 'work_school' ? ca : cb).kind === 'peer';
}

/**
 * Who the same people surely are in a conflict: the same kind of
 * relationship within its category (for family, the same relative; for work
 * and school, the same standing), or null when it says too little to tell.
 */
function sureRelationship(relationshipType: string | null): string | null {
  const found = categorize(relationshipType);
  if (found === null) return null;
  const { category, kind } = found;
  if (category === 'family') return kind === null ? null : `family:${kind}`;
  if (category === 'work_school') return `work_school:${kind ?? 'other'}`;
  return category;
}

/** The same pronouns, or one of them unsaid. */
export function pronounsCompatible(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b;
}

/**
 * Whether two same-name persons may be one person, and if not, why. Never
 * checks the name: callers only compare people whose names already match.
 */
export function conflictBetween(a: PersonRecord, b: PersonRecord): ConflictReason | null {
  // Two people in one story are two people, whatever they're called.
  if (a.storylineIds.some((id) => b.storylineIds.includes(id))) return 'same_story';
  // A real person from a ChatGPT story is never someone a pool story made up.
  if (a.fromChatGPT !== b.fromChatGPT) return 'chatgpt';
  if (a.sourceContactRef && b.sourceContactRef && a.sourceContactRef !== b.sourceContactRef) {
    return 'contact';
  }
  if (!pronounsCompatible(a.pronouns, b.pronouns)) return 'pronouns';
  if (!relationshipsCompatible(a.relationshipType, b.relationshipType)) return 'relationship';
  return null;
}

/** Whether every pair in `people` may be one person. */
function allCompatible(people: readonly PersonRecord[]): ConflictReason | null {
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      const reason = conflictBetween(people[i], people[j]);
      if (reason) return reason;
    }
  }
  return null;
}

/**
 * Who stays when a group is merged: the one with the most recent standing
 * change, or, if none has one, the most recently created; the id breaks a tie,
 * so the same group always keeps the same person.
 */
export function pickSurvivor<
  T extends Pick<PersonRecord, 'personId' | 'lastChangeAt' | 'createdAt'>,
>(people: readonly T[]): T {
  if (people.length === 0) throw new Error('pickSurvivor needs at least one person');
  return [...people].sort(
    (a, b) =>
      (b.lastChangeAt?.getTime() ?? -Infinity) - (a.lastChangeAt?.getTime() ?? -Infinity) ||
      b.createdAt.getTime() - a.createdAt.getTime() ||
      (a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0)
  )[0];
}

export type DuplicateGroup = { survivorId: string; duplicateIds: string[] };
export type DuplicateConflict = { personIds: string[]; reason: ConflictReason };

/**
 * A player's duplicate people: groups to merge, and same-name people kept
 * apart (with why). `people` must be one player's, never their self person.
 *
 * Within one name: everyone, when every pair may be one person. Otherwise
 * (a sister Maya and a coworker Maya) the name is a conflict, and only people
 * who share the same broad kind of relationship (`sureRelationship`) and
 * pronouns, and may be one person, are merged among themselves; anyone whose
 * relationship is unknown is left alone, because there is no telling which of
 * them they are.
 */
export function findDuplicates(people: readonly PersonRecord[]): {
  groups: DuplicateGroup[];
  conflicts: DuplicateConflict[];
} {
  const byName = new Map<string, PersonRecord[]>();
  for (const person of people) {
    // Someone known only by their role is never merged by it: two "your ex"
    // are two people (role-name.ts).
    if (isRoleName(person.name)) continue;
    const key = normalizeName(person.name);
    if (!key) continue;
    byName.set(key, [...(byName.get(key) ?? []), person]);
  }

  const groups: DuplicateGroup[] = [];
  const conflicts: DuplicateConflict[] = [];
  const merge = (members: PersonRecord[]) => {
    const survivor = pickSurvivor(members);
    groups.push({
      survivorId: survivor.personId,
      duplicateIds: members
        .filter((p) => p.personId !== survivor.personId)
        .map((p) => p.personId)
        .sort(),
    });
  };

  for (const sameName of byName.values()) {
    if (sameName.length < 2) continue;
    // ChatGPT stories' real people and everyone else are merged apart, never
    // with each other: a pair across the two is kept apart, and said so.
    const real = sameName.filter((p) => p.fromChatGPT);
    const invented = sameName.filter((p) => !p.fromChatGPT);
    if (real.length && invented.length) {
      conflicts.push({ personIds: sameName.map((p) => p.personId).sort(), reason: 'chatgpt' });
    }
    for (const named of [real, invented]) {
      if (named.length < 2) continue;
      const reason = allCompatible(named);
      if (!reason) {
        merge(named);
        continue;
      }
      conflicts.push({ personIds: named.map((p) => p.personId).sort(), reason });

      const sure = new Map<string, PersonRecord[]>();
      for (const person of named) {
        const relationship = sureRelationship(person.relationshipType);
        if (relationship === null || person.pronouns === null) continue;
        const key = `${relationship}\u0000${person.pronouns}`;
        sure.set(key, [...(sure.get(key) ?? []), person]);
      }
      for (const members of sure.values()) {
        if (members.length >= 2 && !allCompatible(members)) merge(members);
      }
    }
  }
  return { groups, conflicts };
}

/** Someone a new story's role would be, as the copy knows them. */
export type RoleRecord = Pick<PersonRecord, 'name' | 'pronouns' | 'relationshipType'>;

/**
 * Who a new story's role already is among the player's people, or null to
 * make someone new: the same name, a compatible relationship and pronouns
 * (the same rules as a merge, so last story's partner is this one's ex),
 * and, when several match, only if they could all be one person themselves
 * (then the one a merge would keep). `people` is who may be reused at all.
 */
export function findReusable(role: RoleRecord, people: readonly PersonRecord[]): string | null {
  const name = normalizeName(role.name);
  if (!name || isRoleName(role.name)) return null;
  const candidates = people.filter(
    (person) =>
      !isRoleName(person.name) &&
      normalizeName(person.name) === name &&
      pronounsCompatible(person.pronouns, role.pronouns) &&
      relationshipsCompatible(person.relationshipType, role.relationshipType)
  );
  if (candidates.length === 0) return null;
  if (candidates.length > 1 && allCompatible(candidates)) return null;
  return pickSurvivor(candidates).personId;
}

/**
 * The relationship type a merged person keeps with someone else in the
 * player's world: the survivor's, unless it says nothing and another does.
 * `types` are the survivor's first. (With the player, `newestRelationshipType`.)
 */
export function mergedRelationshipType(types: readonly (string | null)[]): string | null {
  return types.find((type) => relationshipKey(type) !== null) ?? types.find((t) => !!t) ?? null;
}

/**
 * What a merged person is to the player: the relationship from their most
 * recently active story, so the ex they are now wins over the partner they
 * were. Only a relationship that says something counts; with none, the first
 * given that's set. `people` are the survivor's first, which breaks a tie.
 */
export function newestRelationshipType(
  people: readonly Pick<PersonRecord, 'relationshipType' | 'storyActiveAt'>[]
): string | null {
  let newest: Pick<PersonRecord, 'relationshipType' | 'storyActiveAt'> | null = null;
  for (const person of people) {
    if (relationshipKey(person.relationshipType) === null) continue;
    const at = person.storyActiveAt?.getTime() ?? -Infinity;
    if (!newest || at > (newest.storyActiveAt?.getTime() ?? -Infinity)) newest = person;
  }
  return (
    newest?.relationshipType ?? people.find((p) => !!p.relationshipType)?.relationshipType ?? null
  );
}

/** The highest cast tier among a group: main over supporting over extra. */
export function mergedTier(tiers: readonly (CastTier | null)[]): CastTier | null {
  return highestTier(...tiers);
}

/** One fact as stored. */
export type FactRecord = { id: string; content: string; createdAt: Date };

/**
 * A merged person's facts: every one tidied (`tidyFact`, so an old "Knows you
 * read the texts." reads "you read the texts"), the same fact (any case) kept
 * once, its newest copy, and the newest `MAX_FACTS_PER_PERSON` kept. Returns
 * what to rewrite and what to delete.
 */
export function mergedFacts(facts: readonly FactRecord[]): {
  rewrite: { id: string; content: string }[];
  remove: string[];
} {
  const newestFirst = [...facts].sort(
    (a, b) =>
      b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
  const seen = new Set<string>();
  const rewrite: { id: string; content: string }[] = [];
  const remove: string[] = [];
  let kept = 0;
  for (const fact of newestFirst) {
    const tidy = tidyFact(fact.content);
    const key = tidy?.toLowerCase();
    if (!tidy || !key || seen.has(key) || kept >= MAX_FACTS_PER_PERSON) {
      remove.push(fact.id);
      continue;
    }
    seen.add(key);
    kept += 1;
    if (tidy !== fact.content) rewrite.push({ id: fact.id, content: tidy });
  }
  return { rewrite, remove };
}
