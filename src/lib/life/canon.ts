/**
 * The player's canon: facts about "you" that hold in every story (2026-12-09,
 * the product owner's call, after one account's life had four love interests,
 * five homes and a marriage alongside dating). Pure, so every rule is tested on
 * its own; reads and writes are in `src/lib/services/life/canon.service.ts`.
 *
 * Four facts, each unknown (null) until a story establishes it: where the
 * reader's love life stands and with whom, where and with whom they live, and
 * their school or work. A story's set-up (anything the story says was already
 * true) only fills facts still unknown; a decision that changes one overwrites
 * it. Model-written from stories only, never typed by the player.
 */
import type { StoryTemplate } from '@/lib/pool/template';
import { relationshipKind } from './standing';
import type { CastPerson } from './recast';

export const CANON_RELATIONSHIPS = ['single', 'seeing_someone', 'together'] as const;
export type CanonRelationship = (typeof CANON_RELATIONSHIPS)[number];

/** Longest home or school-or-work phrase kept. Longer is a paragraph, not a fact: dropped. */
export const MAX_CANON_PHRASE = 120;
/** Longest household role kept ("mom", "little brother", "stepdad"). */
export const MAX_HOUSEHOLD_ROLE = 30;
/** Most people kept in the reader's household. */
export const MAX_HOUSEHOLD = 6;

/** One person the reader lives with. */
export type HouseholdMember = { personId: string; role: string };

/** The canon as stored, by person id. */
export type StoredCanon = {
  relationship: CanonRelationship | null;
  partnerPersonId: string | null;
  home: string | null;
  schoolOrWork: string | null;
  household: HouseholdMember[];
};

/** The canon as a prompt shows it: the people by name. */
export type ReaderCanon = {
  relationship: CanonRelationship | null;
  partner: { personId: string; name: string } | null;
  home: string | null;
  schoolOrWork: string | null;
  household: Array<{ personId: string; name: string; role: string }>;
};

export const EMPTY_CANON: StoredCanon = {
  relationship: null,
  partnerPersonId: null,
  home: null,
  schoolOrWork: null,
  household: [],
};

/**
 * What the consequence step (or the backfill) proposed, its people already
 * resolved from the handles the model used (unknown handles are null or left
 * out). `source` says why: `story` for what the story says was already true
 * (its set-up, or something revealed), which only fills what is unknown;
 * `choice` for what this decision changed, which overwrites.
 */
export type ProposedCanon = {
  source: 'story' | 'choice';
  relationship: CanonRelationship | null;
  partnerPersonId: string | null;
  home: string | null;
  schoolOrWork: string | null;
  household: HouseholdMember[];
};

/** A phrase as it's kept: one line, trimmed, at most `max` characters; null when empty or too long. */
export function cleanCanonPhrase(text: unknown, max = MAX_CANON_PHRASE): string | null {
  if (typeof text !== 'string') return null;
  const cleaned = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,]+$/, '')
    .trim();
  if (!cleaned || cleaned.length > max) return null;
  return cleaned;
}

/** A household role as it's kept: lowercase, short, without "your" or "the reader's". */
export function cleanHouseholdRole(role: unknown): string | null {
  const cleaned = cleanCanonPhrase(role, MAX_HOUSEHOLD_ROLE + 20);
  if (!cleaned) return null;
  const bare = cleaned
    .toLowerCase()
    .replace(/^(?:your|their|the reader's|my)\s+/, '')
    .trim();
  return bare && bare.length <= MAX_HOUSEHOLD_ROLE ? bare : null;
}

/** Whether a canon says nothing at all. */
export function isEmptyCanon(canon: Omit<StoredCanon, 'partnerPersonId'> | ReaderCanon): boolean {
  return (
    canon.relationship === null &&
    canon.home === null &&
    canon.schoolOrWork === null &&
    canon.household.length === 0
  );
}

/** Whether the reader is with someone: seeing them or together. */
export function isWithSomeone(relationship: CanonRelationship | null): boolean {
  return relationship === 'seeing_someone' || relationship === 'together';
}

/** The household as kept: each person once, roles cleaned, never the reader, at most `MAX_HOUSEHOLD`. */
function tidyHousehold(members: HouseholdMember[], selfPersonId?: string): HouseholdMember[] {
  const seen = new Set<string>();
  const kept: HouseholdMember[] = [];
  for (const member of members) {
    const role = cleanHouseholdRole(member.role);
    if (!role || !member.personId || member.personId === selfPersonId) continue;
    if (seen.has(member.personId)) continue;
    seen.add(member.personId);
    kept.push({ personId: member.personId, role });
  }
  return kept.slice(0, MAX_HOUSEHOLD);
}

/**
 * The canon after a proposal, or null when nothing changes.
 *
 * - `story` (the set-up, or anything the story says was already true) fills
 *   only what is unknown: the relationship (with its partner) only while it's
 *   unknown; home, and the household with it, only while home is unknown (or,
 *   with no home given, the household only while it's empty); school or work
 *   only while unknown. Never over a fact an earlier story established.
 * - `choice` (this decision changed it) overwrites what it gives: a new
 *   relationship (single has no partner; with someone keeps the current
 *   partner when the model named none and the reader was already with them), a
 *   new home with the household given (none given: nobody, they moved out),
 *   and, without a new home, anyone given joins the household.
 * - A partner is only kept with `seeing_someone` or `together`, and never the
 *   reader's own person.
 */
export function canonAfter(
  current: StoredCanon | null,
  proposed: ProposedCanon,
  selfPersonId?: string
): StoredCanon | null {
  const now = current ?? EMPTY_CANON;
  const next: StoredCanon = { ...now, household: [...now.household] };
  const home = cleanCanonPhrase(proposed.home);
  const schoolOrWork = cleanCanonPhrase(proposed.schoolOrWork);
  const household = tidyHousehold(proposed.household, selfPersonId);
  const partner =
    proposed.partnerPersonId && proposed.partnerPersonId !== selfPersonId
      ? proposed.partnerPersonId
      : null;
  const fills = proposed.source === 'story';

  if (proposed.relationship && (!fills || now.relationship === null)) {
    next.relationship = proposed.relationship;
    next.partnerPersonId = isWithSomeone(proposed.relationship)
      ? (partner ??
        (isWithSomeone(now.relationship) && !fills ? now.partnerPersonId : null) ??
        null)
      : null;
  }

  if (home && (!fills || now.home === null)) {
    next.home = home;
    next.household = household;
  } else if (household.length && (!fills || now.household.length === 0)) {
    const known = new Set(next.household.map((m) => m.personId));
    next.household = [...next.household, ...household.filter((m) => !known.has(m.personId))].slice(
      0,
      MAX_HOUSEHOLD
    );
  }

  if (schoolOrWork && (!fills || now.schoolOrWork === null)) next.schoolOrWork = schoolOrWork;

  return sameCanon(now, next) ? null : next;
}

function sameCanon(a: StoredCanon, b: StoredCanon): boolean {
  const members = (canon: StoredCanon) =>
    canon.household
      .map((m) => `${m.personId}:${m.role}`)
      .sort()
      .join('|');
  return (
    a.relationship === b.relationship &&
    a.partnerPersonId === b.partnerPersonId &&
    a.home === b.home &&
    a.schoolOrWork === b.schoolOrWork &&
    members(a) === members(b)
  );
}

// ---------------------------------------------------------------------------
// Recasting: what the canon rules out

/** Kinds of role that are a romance now. An ex is history, not a second relationship. */
const ROMANTIC_KINDS = new Set(['partner', 'crush']);

/** Whether a relationship phrase is a romance now ("your girlfriend", "your crush"). */
export function isRomanticRole(relationshipType: string | null | undefined): boolean {
  const kind = relationshipKind(relationshipType);
  return kind !== null && ROMANTIC_KINDS.has(kind);
}

/** The words a household role can be, by what they mean at home. */
const HOUSEHOLD_WORDS: Record<string, string> = {
  mom: 'mom',
  mum: 'mom',
  mother: 'mom',
  mama: 'mom',
  dad: 'dad',
  father: 'dad',
  papa: 'dad',
  stepmom: 'stepmom',
  stepmother: 'stepmom',
  stepdad: 'stepdad',
  stepfather: 'stepdad',
  sister: 'sister',
  stepsister: 'sister',
  brother: 'brother',
  stepbrother: 'brother',
  grandma: 'grandma',
  grandmother: 'grandma',
  nana: 'grandma',
  grandpa: 'grandpa',
  grandfather: 'grandpa',
  aunt: 'aunt',
  uncle: 'uncle',
  cousin: 'cousin',
  roommate: 'roommate',
  flatmate: 'roommate',
  housemate: 'roommate',
};

/**
 * What a relationship phrase or household role is at home, by its head word
 * ("your little brother" → `brother`, "mom" → `mom`), or null: someone else's
 * relative ("your best friend's mom") is nobody's at home, and so is an
 * ex-anything.
 */
export function householdWord(phrase: string | null | undefined): string | null {
  if (!phrase) return null;
  const clause = phrase
    .toLowerCase()
    .replace(/’/g, "'")
    .split(/,|\/|\s+and\s+|\s(?:since|from|in|at|who|that|of|on|with|for)\s/)[0]
    .trim();
  if (!clause || clause.includes("'") || /(^|\s)ex(\s|-|$)/.test(clause)) return null;
  const words = clause
    .replace(/^((your|my|their|an?|the)\s+)+/, '')
    .split(/[\s-]+/)
    .filter(Boolean);
  const last = words.at(-1);
  return last && Object.hasOwn(HOUSEHOLD_WORDS, last) ? HOUSEHOLD_WORDS[last] : null;
}

/**
 * What's wrong with a recast against the reader's canon, in words the model
 * can act on; empty when it fits. `assignments` is per role, in order.
 *
 * - With a partner: their role is theirs. A romantic role of the kind
 *   `partner` ("your girlfriend") goes to nobody but them, when they're among
 *   the people offered; a crush role may go to someone else only in a story
 *   that keeps the partner in the cast (it's about the temptation, and they're
 *   in it); and the partner is never cast as an ex.
 * - The household: a role that is one of the household's ("your mom") goes to
 *   that person when they're offered, and a household member is never cast as
 *   a different relative ("your aunt").
 *
 * Fixed roles (the other side of a story for two) are never checked: nobody
 * may recast them anyway.
 */
export function canonProblems(
  story: Pick<StoryTemplate, 'cast'>,
  assignments: (string | null)[],
  people: Pick<CastPerson, 'personId' | 'name'>[],
  canon: StoredCanon | null,
  fixed: readonly number[] = []
): string[] {
  if (!canon) return [];
  const problems: string[] = [];
  const byId = new Map(people.map((p) => [p.personId, p]));
  const nameOf = (personId: string) => byId.get(personId)?.name ?? 'someone';
  const partner = isWithSomeone(canon.relationship) ? canon.partnerPersonId : null;
  const partnerOffered = partner !== null && byId.has(partner);
  const partnerCast = partner !== null && assignments.includes(partner);

  story.cast.forEach((role, i) => {
    if (fixed.includes(i)) return;
    const personId = assignments[i] ?? null;
    const kind = relationshipKind(role.relationshipType);

    if (partner) {
      if (kind === 'partner' && personId !== partner && partnerOffered) {
        problems.push(
          `Role ${i + 1} (${role.relationshipType}) is the reader's partner, and the reader is with ${nameOf(partner)}: cast ${nameOf(partner)} in it.`
        );
      } else if (kind === 'partner' && personId && personId !== partner) {
        problems.push(
          `The reader is already with someone else: ${nameOf(personId)} can't be their partner (role ${i + 1}).`
        );
      }
      if (kind === 'crush' && personId && personId !== partner && !partnerCast) {
        problems.push(
          `The reader is with ${nameOf(partner)}: ${nameOf(personId)} can be a temptation (role ${i + 1}) only in a story that keeps ${nameOf(partner)} in the cast and is about that mess. Cast ${nameOf(partner)} too, or don't cast ${nameOf(personId)} in a romantic role.`
        );
      }
      if (kind === 'ex' && personId === partner) {
        problems.push(
          `${nameOf(partner)} is the reader's partner now, not their ex: don't cast them in role ${i + 1}.`
        );
      }
    }

    const word = householdWord(role.relationshipType);
    if (word) {
      const members = canon.household.filter((m) => householdWord(m.role) === word);
      const offered = members.filter((m) => byId.has(m.personId));
      if (offered.length && !offered.some((m) => m.personId === personId)) {
        problems.push(
          `Role ${i + 1} (${role.relationshipType}) is the reader's ${word}, who is ${offered.map((m) => nameOf(m.personId)).join(' or ')}: cast them in it.`
        );
      }
    }
    if (personId) {
      const member = canon.household.find((m) => m.personId === personId);
      const theirs = member ? householdWord(member.role) : null;
      if (theirs && word && theirs !== word) {
        problems.push(
          `${nameOf(personId)} is the reader's ${member!.role}, not their ${word}: don't cast them in role ${i + 1}.`
        );
      }
    }
  });

  return [...new Set(problems)];
}

/** A prompt's canon as stored, by person id: what `canonProblems` checks against. */
export function storedFromReader(canon: ReaderCanon | null): StoredCanon | null {
  if (!canon) return null;
  return {
    relationship: canon.relationship,
    partnerPersonId: canon.partner?.personId ?? null,
    home: canon.home,
    schoolOrWork: canon.schoolOrWork,
    household: canon.household.map(({ personId, role }) => ({ personId, role })),
  };
}

/** The people a canon names (partner and household): recasting offers them a role. */
export function canonPersonIds(canon: StoredCanon | null): string[] {
  if (!canon) return [];
  return [
    ...new Set(
      [
        isWithSomeone(canon.relationship) ? canon.partnerPersonId : null,
        ...canon.household.map((m) => m.personId),
      ].filter((id): id is string => !!id)
    ),
  ];
}
