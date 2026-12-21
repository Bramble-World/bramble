import { describe, expect, it } from 'vitest';
import {
  MAX_SHOWN_AGE,
  QUIET_AFTER_YEARS,
  QUIET_FADE,
  castFacts,
  isExRelationship,
  isQuiet,
  yearAtAge,
  type CastEvent,
} from './cast-facts';
import { FADE_AFTER_YEARS, FADE_PER_YEAR, fadeOwed } from './fade';

const STARTED = '2026-12-18';
const member = (over: object = {}) => ({
  kind: null as string | null,
  bornAtAge: null as number | null,
  joinedAtAge: null as number | null,
  relationship: null as string | null,
  lifeFaded: 0,
  ...over,
});
const facts = (
  over: object,
  {
    age = 30,
    events = [] as CastEvent[],
    twistSealed = false,
  }: { age?: number; events?: CastEvent[]; twistSealed?: boolean } = {}
) =>
  castFacts({
    characterAge: age,
    startedOn: STARTED,
    member: member({ met: true, ...over }),
    events,
    twistSealed,
  });

describe('quiet', () => {
  it('is three of the life’s years unseen: the year the first fade is owed, and not before', () => {
    expect(QUIET_AFTER_YEARS).toBe(FADE_AFTER_YEARS + 1);
    expect(QUIET_FADE).toBe(FADE_PER_YEAR);
    // By the fade's own arithmetic: unseen from the start of 2030.
    const fadedBy = (date: string) => fadeOwed('2030-01-01', date);
    expect(isQuiet(fadedBy('2030-06-01'))).toBe(false);
    expect(isQuiet(fadedBy('2032-12-31'))).toBe(false);
    expect(isQuiet(fadedBy('2033-01-01'))).toBe(true);
    expect(isQuiet(fadedBy('2050-01-01'))).toBe(true);
    // Seen again, the fade starts over (`markSeenInLife` sets it to 0).
    expect(isQuiet(0)).toBe(false);
    expect(isQuiet(null)).toBe(false);
  });

  it('is on the person only while it is true', () => {
    expect(facts({ kind: 'friend', lifeFaded: QUIET_FADE })).toMatchObject({ quiet: true });
    expect(facts({ kind: 'friend', lifeFaded: QUIET_FADE - 1 })).not.toHaveProperty('quiet');
  });
});

describe('what kind of person someone is', () => {
  it('is the kind the life keeps, and the dealt cast’s from what they are', () => {
    for (const kind of ['child', 'family', 'partner', 'friend', 'work', 'other']) {
      expect(facts({ kind, bornAtAge: 20, relationship: 'someone' }).kind).toBe(kind);
    }
    // Dealt with the life, before kinds were kept: read from the relationship.
    expect(facts({ relationship: 'mom' }).kind).toBe('family');
    expect(facts({ relationship: 'best friend' }).kind).toBe('friend');
    expect(facts({ relationship: 'rival' }).kind).toBe('other');
  });

  it('says ex for a past partner, by the outcome that ended it or by the words', () => {
    const ended: CastEvent[] = [
      { what: 'partner', year: 2033 },
      { what: 'ex', year: 2035 },
    ];
    expect(
      facts({ kind: 'other', relationship: 'ex-girlfriend' }, { events: ended })
    ).toMatchObject({ kind: 'ex', together: { fromYear: 2033, toYear: 2035 } });
    // The words alone, with no outcome on record: an ex, the years not known.
    expect(facts({ kind: 'other', relationship: 'ex-wife' })).toMatchObject({
      kind: 'ex',
      together: { fromYear: null, toYear: null },
    });
    // Back together: a partner again, since the latest time.
    expect(
      facts(
        { kind: 'partner', relationship: 'wife' },
        { events: [...ended, { what: 'partner', year: 2040 }] }
      )
    ).toMatchObject({ kind: 'partner', together: { fromYear: 2040, toYear: null } });
    // Never family or a child, whatever the words; never someone else's ex.
    expect(facts({ kind: 'family', relationship: 'ex-stepdad' }).kind).toBe('family');
    expect(
      facts({ kind: 'child', bornAtAge: 20, relationship: 'son' }, { events: ended }).kind
    ).toBe('child');
    expect(isExRelationship("maya's ex")).toBe(false);
    expect(isExRelationship('your ex')).toBe(true);
    expect(isExRelationship('ex boyfriend')).toBe(true);
    expect(isExRelationship('executive')).toBe(false);
    expect(isExRelationship('next door neighbor')).toBe(false);
    // Nobody else has years together.
    expect(facts({ kind: 'friend', relationship: 'roommate' })).not.toHaveProperty('together');
  });

  it('dates a partner from the year they joined as one, or the outcome that made them one', () => {
    expect(
      facts(
        { kind: 'partner', relationship: 'girlfriend', joinedAtAge: 26, bornAtAge: 1 },
        { events: [{ what: 'joined', year: 2036, relationship: 'girlfriend' }] }
      )
    ).toMatchObject({
      kind: 'partner',
      sinceYear: 2036,
      together: { fromYear: 2036, toYear: null },
    });
    // Joined as a friend, a partner later: in the life since one year, together since another.
    expect(
      facts(
        { kind: 'partner', relationship: 'husband', joinedAtAge: 22, bornAtAge: -2 },
        {
          events: [
            { what: 'joined', year: 2032, relationship: 'gym friend' },
            { what: 'partner', year: 2036 },
          ],
        }
      )
    ).toMatchObject({ sinceYear: 2032, together: { fromYear: 2036, toYear: null } });
  });
});

describe('when they joined, and how old they are', () => {
  it('has no year for the cast the life was dealt, and the life’s year for anyone who joined', () => {
    expect(facts({ relationship: 'mom' }).sinceYear).toBeNull();
    expect(
      facts(
        { kind: 'work', joinedAtAge: 24 },
        { events: [{ what: 'joined', year: 2035, relationship: 'boss' }] }
      ).sinceYear
    ).toBe(2035);
    // No outcome to read it from: the year the character was that age.
    expect(yearAtAge(STARTED, 16)).toBe(2026);
    expect(facts({ kind: 'work', joinedAtAge: 24 }).sinceYear).toBe(2034);
  });

  it('counts whole years on the life’s clock, and sends none past 100 or when unknown', () => {
    // Born when the character was 28: a child of 2 at 30, always sent.
    expect(facts({ kind: 'child', bornAtAge: 28, relationship: 'daughter' }, { age: 30 }).age).toBe(
      2
    );
    expect(facts({ kind: 'child', bornAtAge: 30, relationship: 'son' }, { age: 30 }).age).toBe(0);
    // A dealt mom is about 28 years older; a dealt friend the character's age.
    expect(facts({ relationship: 'mom' }, { age: 40 }).age).toBe(68);
    expect(facts({ relationship: 'best friend' }, { age: 40 }).age).toBe(40);
    expect(facts({ relationship: 'grandma' }, { age: 45 }).age).toBe(MAX_SHOWN_AGE);
    expect(facts({ relationship: 'grandma' }, { age: 46 })).not.toHaveProperty('age');
    expect(facts({ kind: 'other', relationship: 'landlord' })).not.toHaveProperty('age');
  });

  it('says a child under twelve does not text yet, and nobody else', () => {
    const child = { kind: 'child', bornAtAge: 28, relationship: 'daughter' };
    expect(facts(child, { age: 39 })).toMatchObject({ age: 11, texts: false });
    expect(facts(child, { age: 40 })).not.toHaveProperty('texts');
    expect(facts({ relationship: 'little brother' }, { age: 16 })).not.toHaveProperty('texts');
  });

  it('never has a birth date or a year of birth', () => {
    const sent = facts(
      { kind: 'child', bornAtAge: 28, joinedAtAge: 28, relationship: 'daughter' },
      { age: 30, events: [{ what: 'joined', year: 2038, relationship: 'daughter' }] }
    );
    expect(Object.keys(sent).sort()).toEqual(['age', 'kind', 'sinceYear', 'texts']);
  });
});

describe('someone who has died', () => {
  // Died in 2070, when the character was 60.
  const died = { atAge: 60, year: 2070 };

  it('is never quiet: they are gone, not drifting', () => {
    expect(
      facts({ kind: 'family', relationship: 'mom', bornAtAge: -28, lifeFaded: 30, died })
    ).not.toHaveProperty('quiet');
  });

  it('stays the age they died at, however old the character gets', () => {
    const mom = { kind: 'family', relationship: 'mom', bornAtAge: -28, died };
    expect(facts(mom, { age: 60 }).age).toBe(88);
    expect(facts(mom, { age: 75 }).age).toBe(88);
  });

  it('ends a partner’s years together in the year they died', () => {
    expect(
      facts(
        { kind: 'partner', relationship: 'husband', joinedAtAge: 22, bornAtAge: -2, died },
        { age: 64, events: [{ what: 'joined', year: 2032, relationship: 'husband' }] }
      )
    ).toMatchObject({ kind: 'partner', together: { fromYear: 2032, toYear: 2070 } });
    // An ex keeps the year it ended, before they died.
    expect(
      facts(
        { kind: 'other', relationship: 'ex-husband', bornAtAge: -2, died },
        {
          age: 64,
          events: [
            { what: 'partner', year: 2033 },
            { what: 'ex', year: 2040 },
          ],
        }
      )
    ).toMatchObject({ kind: 'ex', together: { fromYear: 2033, toYear: 2040 } });
  });
});

describe('someone never met on screen', () => {
  it('is never quiet, however long the life has run past them', () => {
    expect(
      facts({ kind: 'family', relationship: 'dad', lifeFaded: 30, met: false })
    ).not.toHaveProperty('quiet');
    expect(facts({ kind: 'family', relationship: 'dad', lifeFaded: 30, met: true })).toMatchObject({
      quiet: true,
    });
  });
});

describe('a kind that could give the sealed twist away', () => {
  const sealed = { twistSealed: true };
  it('is sent as family or child only when the words shown say so, while the twist is sealed', () => {
    // Dad's other daughter joins as "new girl at school", filed as family.
    const secret = {
      kind: 'family',
      relationship: 'new girl at school',
      joinedAtAge: 16,
      bornAtAge: 0,
    };
    expect(facts(secret, sealed).kind).toBe('other');
    expect(facts({ ...secret, relationship: 'your lab partner' }, sealed).kind).toBe('other');
    expect(facts({ ...secret, relationship: 'new friend from the bus' }, sealed).kind).toBe(
      'friend'
    );
    expect(facts({ ...secret, relationship: 'your shift manager' }, sealed).kind).toBe('work');
    expect(facts({ ...secret, relationship: 'coworker' }, sealed).kind).toBe('work');
    expect(facts({ ...secret, relationship: 'your teacher' }, sealed).kind).toBe('work');
    // A child of the character's nobody has been told is theirs.
    const kid = {
      kind: 'child',
      relationship: 'the neighbor’s toddler',
      joinedAtAge: 30,
      bornAtAge: 28,
    };
    expect(facts(kid, sealed).kind).toBe('other');
    // Too young to text is the server's rule; it is not said of someone shown as no child.
    expect(facts(kid, sealed)).not.toHaveProperty('texts');
    expect(facts(kid, { twistSealed: false })).toMatchObject({ kind: 'child', texts: false });
  });

  it('is sent as it is when the words shown are themselves the tie', () => {
    for (const relationship of [
      'mom',
      'older sister',
      'your aunt',
      'stepdad',
      'cousin',
      'foster mom',
    ]) {
      expect(facts({ kind: 'family', relationship }, sealed).kind).toBe('family');
    }
    for (const relationship of ['daughter', 'your son', 'stepdaughter', 'your kid']) {
      expect(facts({ kind: 'child', relationship, bornAtAge: 28 }, sealed).kind).toBe('child');
    }
    // Kinds that say nothing about family are never touched.
    expect(facts({ kind: 'friend', relationship: 'new girl at school' }, sealed).kind).toBe(
      'friend'
    );
    expect(facts({ kind: 'partner', relationship: 'girlfriend' }, sealed).kind).toBe('partner');
    // The dealt cast, read from its own words, is the same sealed or not.
    for (const relationship of ['mom', 'best friend', 'classmate', 'rival', 'grandma']) {
      expect(facts({ relationship }, sealed).kind).toBe(facts({ relationship }).kind);
    }
  });

  it('is the kind the life keeps once the twist is out', () => {
    const secret = { kind: 'family', relationship: 'new girl at school', joinedAtAge: 16 };
    expect(facts(secret, { twistSealed: false }).kind).toBe('family');
  });
});

describe('an ex is a former partner, and nobody else', () => {
  it('reads the words for a past romance only', () => {
    for (const words of [
      'ex',
      'your ex',
      'ex-wife',
      'ex husband',
      'ex-boyfriend',
      'your ex girlfriend',
      'ex-fiancé',
      'ex-partner',
      'the ex',
    ]) {
      expect(isExRelationship(words), words).toBe(true);
    }
    for (const words of [
      'ex-boss',
      'ex-coworker',
      'ex best friend',
      'ex-roommate',
      'ex-teammate',
      'your ex-landlord',
      'ex business partner',
      'ex-lab partner',
      'mom’s ex',
      'ex-stepdad',
      'example',
    ]) {
      expect(isExRelationship(words), words).toBe(false);
    }
  });

  it('gives no ex and no years to a former boss or roommate', () => {
    for (const relationship of ['ex-boss', 'ex-roommate', 'ex best friend']) {
      const sent = facts({ kind: 'other', relationship });
      expect(sent.kind).toBe('other');
      expect(sent).not.toHaveProperty('together');
    }
    expect(facts({ kind: 'work', relationship: 'ex-coworker' }).kind).toBe('work');
  });
});
