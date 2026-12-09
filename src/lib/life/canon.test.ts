import { describe, expect, it } from 'vitest';
import type { StoryTemplate } from '@/lib/pool/template';
import {
  canonAfter,
  canonPersonIds,
  canonProblems,
  cleanCanonPhrase,
  cleanHouseholdRole,
  EMPTY_CANON,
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
  schoolOrWork: 'senior at westfield high',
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
        schoolOrWork: 'senior at westfield high',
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
        'self'
      )
    ).toEqual({ ...EMPTY_CANON, relationship: 'together' });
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
