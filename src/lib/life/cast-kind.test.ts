import { describe, expect, it } from 'vitest';
import { FAMILY } from './deal/ingredients';
import { ageNow, castStanding, dealtCast, romanceRefusal, type RomanceCast } from './cast-kind';

describe('who the dealt cast are, from the deal’s own words', () => {
  it('knows every family member the deal can draw: family, with an age', () => {
    const drawn = FAMILY.flatMap((family) => family.cast);
    expect(drawn.length).toBeGreaterThan(10);
    for (const member of drawn) {
      const { kind, bornAtAge } = dealtCast(member.relationship);
      expect(kind, member.relationship).toBe('family');
      expect(bornAtAge, member.relationship).not.toBeNull();
      // A parent's or grandparent's generation is an adult when the life starts at 16.
      if (member.age !== 'peer')
        expect(ageNow(bornAtAge, 16), member.relationship).toBeGreaterThanOrEqual(18);
    }
    expect(ageNow(dealtCast('little sister').bornAtAge, 16)).toBeLessThan(16);
    expect(ageNow(dealtCast('older brother').bornAtAge, 16)).toBeGreaterThan(16);
    expect(ageNow(dealtCast('grandma').bornAtAge, 16)).toBeGreaterThan(
      ageNow(dealtCast('mom').bornAtAge, 16)!
    );
  });

  it('knows the people at school: the character’s own age', () => {
    expect(dealtCast('best friend')).toEqual({ kind: 'friend', bornAtAge: 0 });
    expect(dealtCast('classmate')).toEqual({ kind: 'friend', bornAtAge: 0 });
    expect(dealtCast('rival')).toEqual({ kind: 'other', bornAtAge: 0 });
    // Not the deal's word: nothing is assumed about their age.
    expect(dealtCast('landlord')).toEqual({ kind: 'other', bornAtAge: null });
  });

  it('ages with the life’s clock', () => {
    expect(ageNow(0, 16)).toBe(16);
    expect(ageNow(30, 34)).toBe(4);
    expect(ageNow(30, 48)).toBe(18);
    expect(ageNow(-28, 16)).toBe(44);
    expect(ageNow(null, 40)).toBeNull();
  });

  it('reads what is stored, falls back to the deal’s words, and lets the words upgrade to child', () => {
    expect(castStanding({ kind: 'work', bornAtAge: -12, relationship: 'boss' })).toEqual({
      kind: 'work',
      bornAtAge: -12,
    });
    // Dealt before kinds were kept.
    expect(castStanding({ kind: null, bornAtAge: null, relationship: 'mom' })).toEqual(
      dealtCast('mom')
    );
    // The writer called a daughter "other": the words still make her a child.
    expect(castStanding({ kind: 'other', bornAtAge: 30, relationship: 'your daughter' }).kind).toBe(
      'child'
    );
    // And a kind that isn't one is nothing.
    expect(castStanding({ kind: 'wizard', bornAtAge: 2, relationship: 'neighbor' })).toEqual({
      kind: 'other',
      bornAtAge: 2,
    });
  });
});

describe('who a romantic choice may be toward', () => {
  const cast: RomanceCast[] = [
    { characterId: 'kid', kind: 'child', bornAtAge: 30 },
    { characterId: 'grown-kid', kind: 'child', bornAtAge: 20 },
    { characterId: 'mom', kind: 'family', bornAtAge: -28 },
    { characterId: 'classmate', kind: 'friend', bornAtAge: 0 },
    { characterId: 'teacher', kind: 'work', bornAtAge: -20 },
    { characterId: 'teen', kind: 'other', bornAtAge: 20 },
    { characterId: 'coworker', kind: 'work', bornAtAge: 2 },
    { characterId: 'unknown', kind: 'other', bornAtAge: null },
  ];
  const toward = (involves: string | null, characterAge: number, on: string[] = []) =>
    romanceRefusal({ choices: [{ romance: 'women', involves }], cast, characterAge, on });

  it('is never toward a child of the life, at any age of theirs', () => {
    expect(toward('kid', 34)).toBe('child_romance');
    expect(toward('grown-kid', 60)).toBe('child_romance');
  });

  it('is never toward family', () => {
    expect(toward('mom', 16)).toBe('family_romance');
    expect(toward('mom', 40)).toBe('family_romance');
  });

  it('is never toward a minor once the character is 18', () => {
    expect(toward('teen', 36)).toBe('minor_romance');
    // The same person, grown: the life's clock aged them out.
    expect(toward('teen', 38)).toBeNull();
    // Still the character's own age.
    expect(toward('classmate', 18)).toBeNull();
    expect(toward('classmate', 16)).toBeNull();
  });

  it('is never between a character under 18 and an adult', () => {
    expect(toward('teacher', 16)).toBe('adult_romance');
    expect(toward('teacher', 17)).toBe('adult_romance');
    expect(toward('teacher', 18)).toBeNull();
    // Two years younger: both under 18. Two years older at 16 is 18: an adult.
    expect(toward('coworker', 16)).toBeNull();
    expect(
      romanceRefusal({
        choices: [{ romance: 'men', involves: 'x' }],
        cast: [{ characterId: 'x', kind: 'other', bornAtAge: -2 }],
        characterAge: 16,
        on: [],
      })
    ).toBe('adult_romance');
  });

  it('is refused toward someone whose age nobody knows', () => {
    expect(toward('unknown', 16)).toBe('unknown_age_romance');
    expect(toward('unknown', 40)).toBe('unknown_age_romance');
  });

  it('with nobody named, is refused when the beat has a child, a minor (for an adult), or an adult outside the family (for a minor) in it', () => {
    expect(toward(null, 34, ['kid'])).toBe('child_romance');
    expect(toward(null, 36, ['teen'])).toBe('minor_romance');
    expect(toward(null, 16, ['teacher'])).toBe('adult_romance');
    // A parent in the room is not who a 16-year-old's crush is about.
    expect(toward(null, 16, ['mom', 'classmate'])).toBeNull();
    expect(toward(null, 30, ['mom', 'coworker'])).toBeNull();
    expect(toward(null, 16, [])).toBeNull();
    // Someone named who isn't in the cast is nobody named.
    expect(toward('nobody', 34, ['kid'])).toBe('child_romance');
  });

  it('only reads choices marked as romance', () => {
    expect(
      romanceRefusal({
        choices: [
          { romance: 'none', involves: 'kid' },
          { romance: null, involves: 'teacher' },
        ],
        cast,
        characterAge: 16,
        on: ['kid'],
      })
    ).toBeNull();
  });
});
