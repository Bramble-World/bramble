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
import { noDashes } from '@/lib/ai/noDashes';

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

/** What `canonAfter` knows about where a proposal came from. */
export type ProposalContext = {
  /** The reader's own person: never a partner or someone they live with. */
  selfPersonId?: string;
  /**
   * The people in the story the proposal came from. A decision that swaps
   * the partner for someone else is believed only when the old partner is
   * among them: the breakup could have happened on screen. Unknown
   * (undefined), as for the backfill, which never proposes a `choice`: no swap.
   */
  castPersonIds?: readonly string[];
  /**
   * The story was made from what ChatGPT sent (the player's real life): the
   * facts it hasn't settled yet (`realLifeOverwrites`), which what it says
   * about them overwrites, once each, whatever its source.
   */
  realLife?: readonly CanonFact[];
  /**
   * The facts an earlier story from the player's real life set (their origin
   * is one): a real-life story never wipes them by leaving them out, only
   * replaces what it actually says differently.
   */
  realLifeKnown?: readonly CanonFact[];
};

/**
 * The facts a canon holds, as one story settles them: the love life
 * (relationship and partner), home (with who they live with) and school or
 * work. Each remembers the story that last set it (`CanonOrigins`).
 */
export const CANON_FACTS = ['loveLife', 'home', 'schoolOrWork'] as const;
export type CanonFact = (typeof CANON_FACTS)[number];

/**
 * Which story last set each fact, by storyline id: null when nothing recorded
 * it (the backfill, or a fact from before 2026-12-10, when nothing did). Each
 * person at home has their own, as they can move in from different stories.
 * A story for the player's own real life (`origin: chatgpt`) is told only the
 * facts whose story is one of those (`readerCanon`'s `forRealLife`).
 */
export type CanonOrigins = {
  loveLife: string | null;
  home: string | null;
  schoolOrWork: string | null;
  /** By person id. */
  household: Readonly<Record<string, string | null>>;
};

export const NO_ORIGINS: CanonOrigins = {
  loveLife: null,
  home: null,
  schoolOrWork: null,
  household: {},
};

/**
 * The facts a story from the player's real life may overwrite: those it
 * hasn't set itself yet. Once it has set one, what it says later about that
 * fact follows the usual rules, as any story's does.
 */
export function realLifeOverwrites(origins: CanonOrigins, storylineId: string): CanonFact[] {
  return CANON_FACTS.filter((fact) => origins[fact] !== storylineId);
}

/**
 * The facts a real-life proposal speaks to among those it may overwrite: what
 * it settles now, even where the canon already said the same.
 */
export function settledByRealLife(
  proposed: ProposedCanon,
  overwrites: readonly CanonFact[]
): CanonFact[] {
  const speaks: Record<CanonFact, boolean> = {
    loveLife: proposed.relationship !== null,
    home: cleanCanonPhrase(proposed.home) !== null || proposed.household.length > 0,
    schoolOrWork: cleanCanonPhrase(proposed.schoolOrWork) !== null,
  };
  return overwrites.filter((fact) => speaks[fact]);
}

/**
 * Which story each fact comes from after a write: a fact that changed (or a
 * real-life story settled, `settled`) is this story's (`storylineId`, null for
 * the backfill); the rest keep theirs. A new home makes everyone at home this
 * story's; otherwise only who moved in or changed role is.
 */
export function originsAfter(
  current: StoredCanon,
  next: StoredCanon,
  origins: CanonOrigins,
  storylineId: string | null,
  settled: readonly CanonFact[] = []
): CanonOrigins {
  const changed: Record<CanonFact, boolean> = {
    loveLife:
      current.relationship !== next.relationship ||
      current.partnerPersonId !== next.partnerPersonId,
    home: current.home !== next.home,
    schoolOrWork: current.schoolOrWork !== next.schoolOrWork,
  };
  const ofFact = (fact: CanonFact) =>
    changed[fact] || settled.includes(fact) ? storylineId : origins[fact];
  const before = new Map(current.household.map((m) => [m.personId, m.role]));
  const newHome = changed.home || settled.includes('home');
  return {
    loveLife: ofFact('loveLife'),
    home: ofFact('home'),
    schoolOrWork: ofFact('schoolOrWork'),
    household: Object.fromEntries(
      next.household.map((m) => [
        m.personId,
        newHome || before.get(m.personId) !== m.role
          ? storylineId
          : (origins.household[m.personId] ?? null),
      ])
    ),
  };
}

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

/** The household as kept: each person once, roles cleaned, never the reader. */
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
  return kept;
}

/**
 * Two home phrases that say the same thing ("Lives with dad" and "lives with
 * dad."). Without dashes: a new one is written without them (noDashes.ts), and
 * one saved before that may still have one.
 */
function sameHome(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && noDashes(a).toLowerCase() === noDashes(b).toLowerCase();
}

/**
 * The canon after a proposal, or null when nothing changes.
 *
 * - `story` (the set-up, or anything the story says was already true) fills
 *   only what is unknown: the relationship (with its partner) only while it's
 *   unknown, or just the partner while the reader is with someone unnamed and
 *   the story says the same relationship; home, and the household with it,
 *   only while home is unknown (or, with no home given, the household only
 *   while it's empty); school or work only while unknown. Never over a fact an
 *   earlier story established.
 * - `choice` (this decision changed it) overwrites what it gives: a new
 *   relationship (single has no partner; with someone keeps the current
 *   partner when the model named none). A new partner in place of the current
 *   one only when the current one is in this story's cast (a breakup the
 *   reader could have seen); otherwise the love-life part is dropped. A new
 *   home with the household given (none given: nobody, they moved out); the
 *   same home again, or no home, and anyone given joins the household, the
 *   newest kept when it's full.
 * - `realLife` (a story from what ChatGPT sent): every fact it hasn't set
 *   yet that it speaks to is overwritten, whatever `source`: the love life
 *   (relationship and partner); home, with the household given (a household
 *   without a home replaces who they live with and leaves home unknown, as the
 *   old phrase may name someone else); school or work. What an earlier
 *   real-life story set (`realLifeKnown`) is never wiped by being left out:
 *   the same home with nobody named keeps who they live with, a household
 *   without a home keeps its home, and "together" without a partner the story
 *   could name keeps the partner.
 * - A partner is only kept with `seeing_someone` or `together`, and never the
 *   reader's own person. Someone at home in a romantic role ("girlfriend",
 *   "crush") only when they are the partner.
 */
export function canonAfter(
  current: StoredCanon | null,
  proposed: ProposedCanon,
  context: ProposalContext = {}
): StoredCanon | null {
  const { selfPersonId, castPersonIds, realLife = [], realLifeKnown = [] } = context;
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

  if (proposed.relationship) {
    const withSomeone = isWithSomeone(proposed.relationship);
    if (realLife.includes('loveLife')) {
      // With someone it couldn't name: a partner real life already named stays.
      const keptPartner =
        realLifeKnown.includes('loveLife') && isWithSomeone(now.relationship)
          ? now.partnerPersonId
          : null;
      next.relationship = proposed.relationship;
      next.partnerPersonId = withSomeone ? (partner ?? keptPartner) : null;
    } else if (fills) {
      if (now.relationship === null) {
        next.relationship = proposed.relationship;
        next.partnerPersonId = withSomeone ? partner : null;
      } else if (
        withSomeone &&
        proposed.relationship === now.relationship &&
        now.partnerPersonId === null &&
        partner
      ) {
        // With someone the canon never named: the story names them.
        next.partnerPersonId = partner;
      }
    } else {
      const current = isWithSomeone(now.relationship) ? now.partnerPersonId : null;
      const swaps = withSomeone && partner !== null && current !== null && partner !== current;
      // Someone new in place of a partner this story never showed: no breakup
      // happened on screen, so the love-life part is not believed.
      const believed = !swaps || (castPersonIds?.includes(current!) ?? false);
      if (believed) {
        next.relationship = proposed.relationship;
        next.partnerPersonId = withSomeone ? (partner ?? current) : null;
      }
    }
  }

  const movesHome = home !== null && !sameHome(home, now.home);
  if (realLife.includes('home') && (home !== null || household.length > 0)) {
    // The player's real life: where and with whom they live is what it says,
    // never wiping what an earlier story from real life set by leaving it out.
    const known = realLifeKnown.includes('home');
    if (home !== null && !movesHome) {
      next.home = now.home;
      next.household = household.length || !known ? household : now.household;
    } else if (home !== null) {
      next.home = home;
      next.household = household;
    } else {
      next.home = known ? now.home : null;
      next.household = household;
    }
  } else if (home && movesHome && (!fills || now.home === null)) {
    next.home = home;
    next.household = household;
  } else if (household.length && (!fills || now.household.length === 0)) {
    const added = household.filter((m) => !next.household.some((k) => k.personId === m.personId));
    // Full: the newest stay.
    next.household = [...next.household, ...added].slice(-MAX_HOUSEHOLD);
  }
  next.household = next.household.slice(0, MAX_HOUSEHOLD);

  // Nobody lives with the reader as a romance unless they are the partner.
  const partnerNow = isWithSomeone(next.relationship) ? next.partnerPersonId : null;
  next.household = next.household.filter(
    (m) => !isRomanticRole(m.role) || m.personId === partnerNow
  );

  if (schoolOrWork && (!fills || now.schoolOrWork === null || realLife.includes('schoolOrWork'))) {
    next.schoolOrWork = schoolOrWork;
  }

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
      if (kind === 'crush' && !personId && partnerOffered && !partnerCast) {
        problems.push(
          `Role ${i + 1} (${role.relationshipType}) is a romance, and the reader is with ${nameOf(partner)}: cast ${nameOf(partner)} in it, or cast ${nameOf(partner)} in the story too so the temptation is that mess.`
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

/** Whether a story has a role that is the reader's partner ("your girlfriend"). */
export function hasPartnerRole(story: Pick<StoryTemplate, 'cast'>): boolean {
  return story.cast.some((member) => relationshipKind(member.relationshipType) === 'partner');
}

/**
 * Who a recast may cast, in order, at most `max`: the person the story is for
 * first, then the reader's partner, then the rest as given; nobody the
 * storyteller said to leave out but the partner. The partner is exempt from
 * both, as the person it's for is from the limit: a romantic role can always
 * be theirs (`canonProblems`).
 */
export function recastCandidates<T extends { personId: string }>(
  people: T[],
  steer: { focus: string | null; avoid: readonly string[] },
  partner: string | null,
  max: number
): T[] {
  return people
    .filter((p) => p.personId === partner || !steer.avoid.includes(p.personId))
    .map((p, i) => ({ p, i }))
    .sort(
      (a, b) =>
        Number(b.p.personId === steer.focus) - Number(a.p.personId === steer.focus) ||
        Number(b.p.personId === partner) - Number(a.p.personId === partner) ||
        a.i - b.i
    )
    .map(({ p }) => p)
    .slice(0, max);
}

/** Whether a pool story has a role that is the reader's partner. */
export function partnerRoleIn(row: { content: unknown }): boolean {
  // Read leniently: only the cast's relationships matter here, and a story
  // the deck can't otherwise read is simply not one with a partner role.
  const cast = (row.content as { cast?: unknown } | null)?.cast;
  if (!Array.isArray(cast)) return false;
  return cast.some(
    (member) =>
      typeof member?.relationshipType === 'string' &&
      relationshipKind(member.relationshipType) === 'partner'
  );
}

/**
 * The deck with stories that have a partner role ("your girlfriend") after
 * the rest, keeping the usual order otherwise (players' stories from answers
 * first): for a reader whose canon has a partner, whom such a role would make
 * a second relationship. Only an order: when nothing else is left, they're
 * still offered, and recasting gives the role to the partner.
 */
export function partnerRolesLast<T extends { origin: string; content: unknown }>(rows: T[]): T[] {
  return rows
    .map((row, i) => ({ row, i, reborn: row.origin === 'reborn', partner: partnerRoleIn(row) }))
    .sort(
      (a, b) =>
        Number(b.reborn) - Number(a.reborn) || Number(a.partner) - Number(b.partner) || a.i - b.i
    )
    .map(({ row }) => row);
}
