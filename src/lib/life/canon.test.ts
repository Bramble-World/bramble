import { describe, expect, it } from 'vitest';
import type { StoryTemplate } from '@/lib/pool/template';
import {
  CANON_FACTS,
  canonAfter,
  originsAfter,
  realLifeOverwrites,
  settledByRealLife,
  type CanonOrigins,
  canonPersonIds,
  canonProblems,
  cleanCanonPhrase,
  cleanHouseholdRole,
  EMPTY_CANON,
  hasPartnerRole,
  partnerRolesLast,
  recastCandidates,
  MAX_HOUSEHOLD,
  householdWord,
  isRomanticRole,
  storedFromReader,
  type ProposedCanon,
  type StoredCanon,
} from './canon';

const nothing: ProposedCanon = {
  source: 'story',
  relationship: null,
  partnerPersonId: null,
  home: null,
  schoolOrWork: null,
  household: [],
};

const known: StoredCanon = {
  relationship: 'together',
  partnerPersonId: 'jordan',
  home: 'lives with mom and her little brother',
  schoolOrWork: 'high school senior',
  household: [
    { personId: 'dana', role: 'mom' },
    { personId: 'theo', role: 'little brother' },
  ],
};

describe('a story’s set-up seeds the canon', () => {
  it('fills every fact that is unknown', () => {
    expect(
      canonAfter(null, {
        source: 'story',
        relationship: 'together',
        partnerPersonId: 'jordan',
        home: '  lives with mom and her little brother. ',
        schoolOrWork: 'high school senior',
        household: [
          { personId: 'dana', role: 'Your Mom' },
          { personId: 'theo', role: 'little brother' },
        ],
      })
    ).toEqual(known);
  });

  it('never overwrites a fact an earlier story settled', () => {
    expect(
      canonAfter(known, {
        source: 'story',
        relationship: 'single',
        partnerPersonId: null,
        home: 'lives with two roommates downtown',
        schoolOrWork: 'works at a law firm',
        household: [{ personId: 'kai', role: 'roommate' }],
      })
    ).toBeNull();
  });

  it('fills only what is still unknown, leaving the rest', () => {
    const partly: StoredCanon = { ...EMPTY_CANON, relationship: 'single' };
    expect(
      canonAfter(partly, {
        source: 'story',
        relationship: 'together',
        partnerPersonId: 'jordan',
        home: 'lives with dad',
        schoolOrWork: null,
        household: [{ personId: 'sam', role: 'dad' }],
      })
    ).toEqual({
      ...partly,
      home: 'lives with dad',
      household: [{ personId: 'sam', role: 'dad' }],
    });
  });

  it('adds who they live with only while nobody is known', () => {
    const withHome: StoredCanon = { ...EMPTY_CANON, home: 'lives with mom' };
    expect(
      canonAfter(withHome, { ...nothing, household: [{ personId: 'dana', role: 'mom' }] })
    ).toEqual({ ...withHome, household: [{ personId: 'dana', role: 'mom' }] });
    expect(
      canonAfter(known, { ...nothing, household: [{ personId: 'kai', role: 'roommate' }] })
    ).toBeNull();
  });

  it('records nothing for a proposal that says nothing', () => {
    expect(canonAfter(null, nothing)).toBeNull();
    expect(canonAfter(known, { ...nothing, source: 'choice' })).toBeNull();
  });
});

describe('a decision changes the canon', () => {
  it('overwrites what it changed: a breakup drops the partner', () => {
    expect(canonAfter(known, { ...nothing, source: 'choice', relationship: 'single' })).toEqual({
      ...known,
      relationship: 'single',
      partnerPersonId: null,
    });
  });

  it('a new partner replaces the old one', () => {
    expect(
      canonAfter(
        { ...known, relationship: 'single', partnerPersonId: null },
        { ...nothing, source: 'choice', relationship: 'seeing_someone', partnerPersonId: 'riley' }
      )
    ).toEqual({ ...known, relationship: 'seeing_someone', partnerPersonId: 'riley' });
  });

  it('keeps the partner when only the status moves (seeing them → together)', () => {
    expect(
      canonAfter(
        { ...known, relationship: 'seeing_someone' },
        { ...nothing, source: 'choice', relationship: 'together' }
      )
    ).toEqual(known);
  });

  it('a move replaces the household', () => {
    expect(
      canonAfter(known, {
        ...nothing,
        source: 'choice',
        home: 'lives in a dorm with a roommate',
        household: [{ personId: 'kai', role: 'roommate' }],
      })
    ).toEqual({
      ...known,
      home: 'lives in a dorm with a roommate',
      household: [{ personId: 'kai', role: 'roommate' }],
    });
  });

  it('someone moving in joins the household', () => {
    expect(
      canonAfter(known, {
        ...nothing,
        source: 'choice',
        household: [{ personId: 'nana', role: 'grandma' }],
      })?.household
    ).toEqual([...known.household, { personId: 'nana', role: 'grandma' }]);
  });

  it('never keeps the reader as their own partner or housemate', () => {
    expect(
      canonAfter(
        null,
        {
          ...nothing,
          source: 'choice',
          relationship: 'together',
          partnerPersonId: 'self',
          household: [{ personId: 'self', role: 'me' }],
        },
        { selfPersonId: 'self' }
      )
    ).toEqual({ ...EMPTY_CANON, relationship: 'together' });
  });
});

describe('the love life holds together', () => {
  it('believes a decision that swaps the partner only when the old one is in this story', () => {
    const swap: ProposedCanon = {
      ...nothing,
      source: 'choice',
      relationship: 'together',
      partnerPersonId: 'riley',
      schoolOrWork: 'shifts at a boba place',
    };
    // Jordan never appeared: no breakup happened on screen. The rest still lands.
    expect(canonAfter(known, swap, { castPersonIds: ['riley'] })).toEqual({
      ...known,
      schoolOrWork: 'shifts at a boba place',
    });
    expect(canonAfter(known, swap)).toEqual({ ...known, schoolOrWork: 'shifts at a boba place' });
    // Jordan was there: it happened.
    expect(canonAfter(known, swap, { castPersonIds: ['riley', 'jordan'] })).toEqual({
      ...known,
      partnerPersonId: 'riley',
      schoolOrWork: 'shifts at a boba place',
    });
    // A breakup with nobody new needs no witness.
    expect(
      canonAfter(
        known,
        { ...nothing, source: 'choice', relationship: 'single' },
        {
          castPersonIds: [],
        }
      )?.relationship
    ).toBe('single');
  });

  it('lets a set-up name a partner the canon knew of but never named', () => {
    const unnamed: StoredCanon = { ...known, partnerPersonId: null };
    expect(
      canonAfter(unnamed, { ...nothing, relationship: 'together', partnerPersonId: 'jordan' })
    ).toEqual(known);
    // Only for the same relationship, and never over a named one.
    expect(
      canonAfter(unnamed, { ...nothing, relationship: 'seeing_someone', partnerPersonId: 'jordan' })
    ).toBeNull();
    expect(
      canonAfter(known, { ...nothing, relationship: 'together', partnerPersonId: 'riley' })
    ).toBeNull();
  });

  it('a story from real life sets the love life, whatever the canon said', () => {
    const real: ProposedCanon = {
      ...nothing,
      source: 'story',
      relationship: 'together',
      partnerPersonId: 'sam',
    };
    expect(canonAfter(known, real)).toBeNull();
    expect(canonAfter(known, real, { realLife: CANON_FACTS })).toEqual({
      ...known,
      partnerPersonId: 'sam',
    });
    expect(
      canonAfter(
        known,
        { ...real, relationship: 'single', partnerPersonId: null },
        { realLife: CANON_FACTS }
      )
    ).toEqual({ ...known, relationship: 'single', partnerPersonId: null });
    // Once it has set the love life, what it says later only fills, as any story's.
    expect(canonAfter(known, real, { realLife: ['home', 'schoolOrWork'] })).toBeNull();
  });
});

describe('a story from real life', () => {
  const real: ProposedCanon = { ...nothing, source: 'story' };

  it('overwrites every fact it speaks to: home, who they live with, school or work', () => {
    expect(
      canonAfter(
        known,
        {
          ...real,
          home: 'shares a flat near campus',
          household: [{ personId: 'sam', role: 'roommate' }],
          schoolOrWork: 'college sophomore',
        },
        { realLife: CANON_FACTS }
      )
    ).toEqual({
      ...known,
      home: 'shares a flat near campus',
      household: [{ personId: 'sam', role: 'roommate' }],
      schoolOrWork: 'college sophomore',
    });
  });

  it('replaces who they live with, leaving home unknown, when it names no home', () => {
    expect(
      canonAfter(
        known,
        { ...real, household: [{ personId: 'sam', role: 'roommate' }] },
        {
          realLife: CANON_FACTS,
        }
      )
    ).toEqual({ ...known, home: null, household: [{ personId: 'sam', role: 'roommate' }] });
  });

  it('leaves what it says nothing about', () => {
    expect(canonAfter(known, real, { realLife: CANON_FACTS })).toBeNull();
    expect(
      canonAfter(known, { ...real, schoolOrWork: 'college sophomore' }, { realLife: CANON_FACTS })
    ).toEqual({ ...known, schoolOrWork: 'college sophomore' });
  });

  it('may overwrite only the facts it has not set itself', () => {
    const origins: CanonOrigins = {
      loveLife: 'chatgpt-a',
      home: 'pool',
      schoolOrWork: null,
      household: { dana: 'pool', theo: 'pool' },
    };
    expect(realLifeOverwrites(origins, 'chatgpt-a')).toEqual(['home', 'schoolOrWork']);
    expect(realLifeOverwrites(origins, 'chatgpt-b')).toEqual(CANON_FACTS);
  });

  it('settles what it speaks to, even where the canon already said the same', () => {
    const same: ProposedCanon = { ...real, relationship: 'together', partnerPersonId: 'jordan' };
    expect(canonAfter(known, same, { realLife: CANON_FACTS })).toBeNull();
    expect(settledByRealLife(same, CANON_FACTS)).toEqual(['loveLife']);
    expect(settledByRealLife(same, ['home'])).toEqual([]);
    expect(
      settledByRealLife(
        { ...real, household: [{ personId: 'sam', role: 'roommate' }] },
        CANON_FACTS
      )
    ).toEqual(['home']);
  });
});

describe('a story from real life after another one', () => {
  const real: ProposedCanon = { ...nothing, source: 'story' };
  const known_: { realLife: typeof CANON_FACTS; realLifeKnown: typeof CANON_FACTS } = {
    realLife: CANON_FACTS,
    realLifeKnown: CANON_FACTS,
  };

  it('keeps who they live with when it restates the home and names nobody', () => {
    expect(canonAfter(known, { ...real, home: known.home }, known_)).toBeNull();
    // From fiction, nobody is kept: they would be told to a story from real life.
    expect(canonAfter(known, { ...real, home: known.home }, { realLife: CANON_FACTS })).toEqual({
      ...known,
      household: [],
    });
  });

  it('keeps the home real life set when it names only who they live with', () => {
    expect(
      canonAfter(known, { ...real, household: [{ personId: 'sam', role: 'roommate' }] }, known_)
    ).toEqual({ ...known, household: [{ personId: 'sam', role: 'roommate' }] });
  });

  it('keeps the partner real life named when it says "together" without one', () => {
    const together: ProposedCanon = { ...real, relationship: 'together', partnerPersonId: null };
    expect(canonAfter(known, together, known_)).toBeNull();
    // A partner from fiction is never kept for it.
    expect(canonAfter(known, together, { realLife: CANON_FACTS })).toEqual({
      ...known,
      partnerPersonId: null,
    });
  });

  it('replaces what it says differently', () => {
    expect(canonAfter(known, { ...real, schoolOrWork: 'college sophomore' }, known_)).toEqual({
      ...known,
      schoolOrWork: 'college sophomore',
    });
  });
});

describe('where each fact came from', () => {
  const origins: CanonOrigins = {
    loveLife: 'first',
    home: 'first',
    schoolOrWork: null,
    household: { dana: 'first', theo: 'first' },
  };

  it('is the story that changed it; the rest keep theirs', () => {
    const next = { ...known, schoolOrWork: 'college sophomore' };
    expect(originsAfter(known, next, origins, 'pool')).toEqual({
      ...origins,
      schoolOrWork: 'pool',
    });
  });

  it('is the real-life story that settled it, though nothing changed', () => {
    expect(originsAfter(known, known, origins, 'chatgpt', ['loveLife'])).toEqual({
      ...origins,
      loveLife: 'chatgpt',
    });
  });

  it('moves everyone at home with a new home; otherwise only who moved in', () => {
    const moved = {
      ...known,
      home: 'lives with dad',
      household: [{ personId: 'dana', role: 'mom' }],
    };
    expect(originsAfter(known, moved, origins, 'pool').household).toEqual({ dana: 'pool' });
    const joined = {
      ...known,
      household: [...known.household, { personId: 'sam', role: 'roommate' }],
    };
    expect(originsAfter(known, joined, origins, 'pool').household).toEqual({
      dana: 'first',
      theo: 'first',
      sam: 'pool',
    });
  });

  it('is unknown for the backfill', () => {
    const next = { ...known, schoolOrWork: 'college sophomore' };
    expect(originsAfter(known, next, origins, null).schoolOrWork).toBeNull();
  });
});

describe('the household holds together', () => {
  it('a decision restating home with nobody named leaves who they live with', () => {
    expect(
      canonAfter(known, {
        ...nothing,
        source: 'choice',
        home: 'Lives with mom and her little brother.',
      })
    ).toBeNull();
    // A real move with nobody named: they moved out.
    expect(canonAfter(known, { ...nothing, source: 'choice', home: 'lives alone' })).toEqual({
      ...known,
      home: 'lives alone',
      household: [],
    });
  });

  it('a home saved with a dash is the same home written without one', () => {
    const dashed: StoredCanon = { ...known, home: 'lives with mom — and her little brother' };
    expect(
      canonAfter(dashed, {
        ...nothing,
        source: 'choice',
        home: 'lives with mom, and her little brother',
      })
    ).toBeNull();
  });

  it('keeps nobody at home in a romantic role but the partner', () => {
    expect(
      canonAfter(known, {
        ...nothing,
        source: 'choice',
        household: [
          { personId: 'riley', role: 'girlfriend' },
          { personId: 'jordan', role: 'boyfriend' },
        ],
      })?.household
    ).toEqual([...known.household, { personId: 'jordan', role: 'boyfriend' }]);
    // A breakup takes the ex out of the romantic role at home.
    expect(
      canonAfter(
        { ...known, household: [{ personId: 'jordan', role: 'girlfriend' }] },
        { ...nothing, source: 'choice', relationship: 'single' }
      )?.household
    ).toEqual([]);
  });

  it('keeps the newest when someone moves into a full house', () => {
    const full: StoredCanon = {
      ...known,
      household: Array.from({ length: MAX_HOUSEHOLD }, (_, i) => ({
        personId: `p${i}`,
        role: 'roommate',
      })),
    };
    const after = canonAfter(full, {
      ...nothing,
      source: 'choice',
      household: [{ personId: 'new', role: 'roommate' }],
    });
    expect(after?.household).toHaveLength(MAX_HOUSEHOLD);
    expect(after?.household.at(-1)).toEqual({ personId: 'new', role: 'roommate' });
    expect(after?.household.map((m) => m.personId)).not.toContain('p0');
  });
});

describe('phrases', () => {
  it('are one short line, without a closing stop; too long is dropped', () => {
    expect(cleanCanonPhrase('  works at\n the boba place. ')).toBe('works at the boba place');
    expect(cleanCanonPhrase('x'.repeat(121))).toBeNull();
    expect(cleanCanonPhrase('')).toBeNull();
    expect(cleanCanonPhrase(7)).toBeNull();
  });

  it('household roles are short and lowercase, without "your"', () => {
    expect(cleanHouseholdRole('Your Little Brother')).toBe('little brother');
    expect(cleanHouseholdRole('the person who has lived with them since the fire last year')).toBe(
      null
    );
  });
});

describe('who a role is', () => {
  it('a romance now is a partner or a crush, never an ex', () => {
    expect(isRomanticRole('your girlfriend')).toBe(true);
    expect(isRomanticRole('your crush from chem')).toBe(true);
    expect(isRomanticRole('your ex')).toBe(false);
    expect(isRomanticRole('your lab partner')).toBe(false);
    expect(isRomanticRole('your best friend')).toBe(false);
  });

  it('a household word is what they are at home', () => {
    expect(householdWord('your mom')).toBe('mom');
    expect(householdWord('mother')).toBe('mom');
    expect(householdWord('your little brother')).toBe('brother');
    expect(householdWord('your roommate since freshman year')).toBe('roommate');
    expect(householdWord("your best friend's mom")).toBeNull();
    expect(householdWord('your ex-stepbrother')).toBeNull();
    expect(householdWord('your boss')).toBeNull();
  });
});

/** A story's cast, as far as the canon checks read it. */
const story = (...relationships: string[]): Pick<StoryTemplate, 'cast'> => ({
  cast: relationships.map(
    (relationshipType, i) =>
      ({ name: `Role${i}`, relationshipType }) as StoryTemplate['cast'][number]
  ),
});
const people = [
  { personId: 'jordan', name: 'Jordan' },
  { personId: 'riley', name: 'Riley' },
  { personId: 'dana', name: 'Dana' },
  { personId: 'theo', name: 'Theo' },
];

describe('recasting within the canon', () => {
  it('rejects a second romance: someone else as the partner', () => {
    expect(
      canonProblems(story('your boyfriend', 'your best friend'), ['riley', null], people, known)
    ).toEqual([
      "Role 1 (your boyfriend) is the reader's partner, and the reader is with Jordan: cast Jordan in it.",
    ]);
    // The partner isn't on offer: still never someone else.
    expect(canonProblems(story('your boyfriend'), ['riley'], people.slice(1), known)).toEqual([
      "The reader is already with someone else: Riley can't be their partner (role 1).",
    ]);
  });

  it('rejects a crush on someone else unless the partner is in the story too', () => {
    expect(
      canonProblems(story('your crush', 'your friend'), ['riley', null], people, known)
    ).toEqual([
      "The reader is with Jordan: Riley can be a temptation (role 1) only in a story that keeps Jordan in the cast and is about that mess. Cast Jordan too, or don't cast Riley in a romantic role.",
    ]);
    expect(
      canonProblems(story('your crush', 'your boyfriend'), ['riley', 'jordan'], people, known)
    ).toEqual([]);
  });

  it('never leaves a romantic role to the story while the partner sits out', () => {
    expect(
      canonProblems(story('your crush', 'your friend'), [null, 'riley'], people, known)
    ).toEqual([
      'Role 1 (your crush) is a romance, and the reader is with Jordan: cast Jordan in it, or cast Jordan in the story too so the temptation is that mess.',
    ]);
    expect(canonProblems(story('your boyfriend'), [null], people, known)).toEqual([
      "Role 1 (your boyfriend) is the reader's partner, and the reader is with Jordan: cast Jordan in it.",
    ]);
    // With Jordan in the story, the story's own crush is that mess.
    expect(
      canonProblems(story('your crush', 'your best friend'), [null, 'jordan'], people, known)
    ).toEqual([]);
  });

  it('knows a story with a partner role', () => {
    expect(hasPartnerRole(story('your girlfriend', 'your mom'))).toBe(true);
    expect(hasPartnerRole(story('your crush', 'your ex-boyfriend'))).toBe(false);
  });

  it('never casts the partner as an ex', () => {
    expect(canonProblems(story('your ex'), ['jordan'], people, known)).toEqual([
      "Jordan is the reader's partner now, not their ex: don't cast them in role 1.",
    ]);
  });

  it('gives the partner their role, and lets a single reader date anyone', () => {
    expect(canonProblems(story('your boyfriend'), ['jordan'], people, known)).toEqual([]);
    const single: StoredCanon = { ...EMPTY_CANON, relationship: 'single' };
    expect(
      canonProblems(story('your crush', 'your boyfriend'), ['riley', 'jordan'], people, single)
    ).toEqual([]);
    expect(canonProblems(story('your crush'), ['riley'], people, null)).toEqual([]);
  });

  it('gives the mom role to their mom, and never casts her as someone else’s relative', () => {
    expect(canonProblems(story('your mom'), [null], people, known)).toEqual([
      "Role 1 (your mom) is the reader's mom, who is Dana: cast them in it.",
    ]);
    expect(canonProblems(story('your mom'), ['dana'], people, known)).toEqual([]);
    expect(canonProblems(story('your aunt'), ['dana'], people, known)).toEqual([
      "Dana is the reader's mom, not their aunt: don't cast them in role 1.",
    ]);
    // Their mom isn't on offer (left out of this story): the role stays as written.
    expect(canonProblems(story('your mom'), [null], people.slice(0, 2), known)).toEqual([]);
  });

  it('never checks a fixed role', () => {
    expect(
      canonProblems(story('your boyfriend', 'your mom'), [null, null], people, known, [0, 1])
    ).toEqual([]);
  });
});

describe('who a recast may cast', () => {
  const p = (personId: string) => ({ personId });
  const many = ['a', 'b', 'c', 'd', 'jordan'].map(p);

  it('never leaves the partner out, whatever the storyteller avoids or the limit', () => {
    expect(
      recastCandidates(many, { focus: null, avoid: ['jordan', 'b'] }, 'jordan', 3).map(
        (x) => x.personId
      )
    ).toEqual(['jordan', 'a', 'c']);
    // The person it's for first, then the partner.
    expect(
      recastCandidates(many, { focus: 'd', avoid: [] }, 'jordan', 3).map((x) => x.personId)
    ).toEqual(['d', 'jordan', 'a']);
    // Without a partner, as before.
    expect(
      recastCandidates(many, { focus: null, avoid: ['jordan'] }, null, 3).map((x) => x.personId)
    ).toEqual(['a', 'b', 'c']);
  });
});

describe('the next story for a reader with a partner', () => {
  const row = (id: string, origin: string, ...roles: string[]) => ({
    id,
    origin,
    content: { ...story(...roles), title: id } as unknown,
  });

  it('puts stories with a partner role last, never out, keeping the usual order', () => {
    const rows = [
      row('reborn-gf', 'reborn', 'your girlfriend'),
      row('seed-bf', 'seed', 'your boyfriend', 'your mom'),
      row('reborn-friend', 'reborn', 'your best friend'),
      row('seed-crush', 'seed', 'your crush'),
    ];
    expect(partnerRolesLast(rows).map((r) => r.id)).toEqual([
      'reborn-friend',
      'reborn-gf',
      'seed-crush',
      'seed-bf',
    ]);
  });
});

describe('the canon a recast reads', () => {
  it('is the prompt’s canon by person id, with its people offered a role', () => {
    const stored = storedFromReader({
      relationship: 'together',
      partner: { personId: 'jordan', name: 'Jordan' },
      home: 'lives with mom',
      schoolOrWork: null,
      household: [{ personId: 'dana', name: 'Dana', role: 'mom' }],
    });
    expect(stored).toEqual({
      relationship: 'together',
      partnerPersonId: 'jordan',
      home: 'lives with mom',
      schoolOrWork: null,
      household: [{ personId: 'dana', role: 'mom' }],
    });
    expect(canonPersonIds(stored)).toEqual(['jordan', 'dana']);
    expect(canonPersonIds({ ...stored!, relationship: 'single' })).toEqual(['dana']);
    expect(storedFromReader(null)).toBeNull();
  });
});
