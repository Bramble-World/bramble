/**
 * Who among a player's people is the same person twice: the rules for merging
 * duplicates (`src/lib/services/life/merge-people.service.ts`) and for reusing
 * someone when a new story is copied, rather than minting them again. Pure, so
 * every rule is tested on its own.
 *
 * Two of a player's persons are one person when they have the same name (any
 * case, any spacing) and a compatible relationship to the player: the same
 * kind, or one of them unknown or neutral. Conservative on purpose: two
 * different people can share a name, and merging two real people is worse
 * than meeting one twice. So different pronouns, two people in one story, two
 * different imported contacts, or two different relationships ("Maya, your
 * sister" and "Maya, your coworker") are never one person.
 */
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

/** The same kind of relationship, or one of them unknown or neutral. */
export function relationshipsCompatible(a: string | null, b: string | null): boolean {
  const ka = relationshipKey(a);
  const kb = relationshipKey(b);
  return ka === null || kb === null || ka === kb;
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
 * who share the same known relationship and pronouns, and may be one person,
 * are merged among themselves; anyone whose relationship is unknown is left
 * alone, because there is no telling which of them they are.
 */
export function findDuplicates(people: readonly PersonRecord[]): {
  groups: DuplicateGroup[];
  conflicts: DuplicateConflict[];
} {
  const byName = new Map<string, PersonRecord[]>();
  for (const person of people) {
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
        const relationship = relationshipKey(person.relationshipType);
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
 * make someone new: the same name, a compatible relationship and pronouns,
 * and, when several match, only if they could all be one person themselves
 * (then the one a merge would keep). `people` is who may be reused at all.
 */
export function findReusable(role: RoleRecord, people: readonly PersonRecord[]): string | null {
  const name = normalizeName(role.name);
  if (!name) return null;
  const candidates = people.filter(
    (person) =>
      normalizeName(person.name) === name &&
      pronounsCompatible(person.pronouns, role.pronouns) &&
      relationshipsCompatible(person.relationshipType, role.relationshipType)
  );
  if (candidates.length === 0) return null;
  if (candidates.length > 1 && allCompatible(candidates)) return null;
  return pickSurvivor(candidates).personId;
}

/**
 * The relationship type a merged person keeps: the survivor's, unless it says
 * nothing and another does. `types` are the survivor's first.
 */
export function mergedRelationshipType(types: readonly (string | null)[]): string | null {
  return types.find((type) => relationshipKey(type) !== null) ?? types.find((t) => !!t) ?? null;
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
