import { describe, expect, it } from 'vitest';
import { FAMILY } from './deal/ingredients';
import {
  ageNow,
  castStanding,
  dealtCast,
  isPartnerRelationship,
  kindChange,
  romanceRefusal,
  romanceRefusalLine,
  romanceUnstated,
  type RomanceCast,
} from './cast-kind';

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
    { characterId: 'wife', kind: 'partner', bornAtAge: 1 },
    { characterId: 'unknown', kind: 'other', bornAtAge: null },
  ];
  const toward = (
    involves: string | null,
    characterAge: number,
    outsideAge: number | null = null
  ) =>
    romanceRefusal({
      choices: [{ romance: 'women', involves, outsideAge }],
      cast,
      characterAge,
    });

  it('is never toward a child of the life, at any age of theirs', () => {
    expect(toward('kid', 34)).toEqual({ reason: 'child_romance', who: 'kid', age: 4 });
    expect(toward('grown-kid', 60)?.reason).toBe('child_romance');
  });

  it('is never toward family, and a partner is not family', () => {
    expect(toward('mom', 16)).toEqual({ reason: 'family_romance', who: 'mom', age: 44 });
    expect(toward('mom', 40)?.reason).toBe('family_romance');
    expect(toward('wife', 40)).toBeNull();
  });

  it('is never toward a minor once the character is 18, and ages out', () => {
    expect(toward('teen', 36)).toEqual({ reason: 'minor_romance', who: 'teen', age: 16 });
    expect(toward('teen', 38)).toBeNull();
    expect(toward('classmate', 18)).toBeNull();
    expect(toward('classmate', 16)).toBeNull();
  });

  it('is never between a character under 18 and an adult', () => {
    expect(toward('teacher', 16)).toEqual({ reason: 'adult_romance', who: 'teacher', age: 36 });
    expect(toward('teacher', 18)).toBeNull();
    expect(toward('coworker', 16)).toBeNull();
  });

  it('is refused toward someone in the cast whose age nobody knows', () => {
    expect(toward('unknown', 40)?.reason).toBe('unknown_age_romance');
  });

  it('checks someone outside the cast by the age the writer gave, the same way', () => {
    expect(toward(null, 30, 16)).toEqual({ reason: 'minor_romance', who: null, age: 16 });
    expect(toward(null, 16, 22)).toEqual({ reason: 'adult_romance', who: null, age: 22 });
    expect(toward(null, 16, 17)).toBeNull();
    expect(toward(null, 30, 41)).toBeNull();
    // Someone named who is in the cast is who it is toward, whatever age was given.
    expect(toward('kid', 34, 30)?.reason).toBe('child_romance');
    // Someone named who isn't in the cast is nobody named.
    expect(toward('nobody', 30, 16)?.reason).toBe('minor_romance');
  });

  it('never refuses for who merely appears: a mark with nobody stated is dropped instead', () => {
    expect(toward(null, 34)).toBeNull();
    expect(toward(null, 16)).toBeNull();
    const stated = { romance: 'women', involves: 'classmate', outsideAge: null };
    expect(romanceUnstated(stated, cast)).toBe(false);
    expect(romanceUnstated({ romance: 'men', involves: null, outsideAge: 31 }, cast)).toBe(false);
    expect(romanceUnstated({ romance: 'men', involves: null, outsideAge: null }, cast)).toBe(true);
    expect(romanceUnstated({ romance: 'men', involves: 'nobody', outsideAge: null }, cast)).toBe(
      true
    );
    // An age nobody has is no statement.
    expect(romanceUnstated({ romance: 'men', involves: null, outsideAge: -3 }, cast)).toBe(true);
    expect(romanceUnstated({ romance: 'men', involves: null, outsideAge: 300 }, cast)).toBe(true);
    // Not a romantic choice at all.
    expect(romanceUnstated({ romance: 'none', involves: null, outsideAge: null }, cast)).toBe(
      false
    );
    expect(romanceUnstated({ romance: null, involves: null, outsideAge: null }, cast)).toBe(false);
  });

  describe('a move toward nobody in the cast, on a beat with cast people on it', () => {
    const unnamed = (
      characterAge: number,
      on: { senders?: string[]; involved?: string[] },
      outsideAge: number | null
    ) =>
      romanceRefusal({
        choices: [
          { romance: 'women', involves: null, outsideAge },
          ...(on.involved ?? []).map((id) => ({ romance: 'none', involves: id, outsideAge: null })),
        ],
        cast,
        characterAge,
        senders: on.senders ?? [],
      });

    it('is refused when a child of the life sends on the beat or is who another choice involves', () => {
      // A false "outside adult" on the child's own beat does not get through.
      expect(unnamed(34, { senders: ['kid'] }, 33)).toEqual({
        reason: 'child_romance',
        who: 'kid',
        age: 4,
        unnamed: true,
      });
      expect(unnamed(34, { involved: ['kid'] }, 33)?.reason).toBe('child_romance');
      // With no target at all (before the mark is dropped), the same.
      expect(unnamed(34, { senders: ['kid'] }, null)?.reason).toBe('child_romance');
      expect(unnamed(34, { senders: ['wife', 'kid'] }, 33)?.reason).toBe('child_romance');
      // Grown, still the character's child.
      expect(unnamed(60, { senders: ['grown-kid'] }, 40)?.reason).toBe('child_romance');
    });

    it('is refused when every sender is someone the age rules forbid', () => {
      expect(unnamed(36, { senders: ['teen'] }, 30)).toEqual({
        reason: 'minor_romance',
        who: 'teen',
        age: 16,
        unnamed: true,
      });
      expect(unnamed(16, { senders: ['teacher'] }, 16)).toMatchObject({
        reason: 'adult_romance',
        who: 'teacher',
        unnamed: true,
      });
      expect(unnamed(36, { senders: ['teen'] }, null)?.reason).toBe('minor_romance');
    });

    it('is judged on the stated age alone with no senders, or with any permitted sender', () => {
      // Nobody sends.
      expect(unnamed(36, {}, 30)).toBeNull();
      expect(unnamed(36, {}, 16)?.reason).toBe('minor_romance');
      expect(unnamed(36, {}, null)).toBeNull();
      // A permitted bystander sends too.
      expect(unnamed(36, { senders: ['teen', 'wife'] }, 30)).toBeNull();
      expect(unnamed(16, { senders: ['teacher', 'classmate'] }, 16)).toBeNull();
      // Family is not who the age rule is about: a parent texting a 16-year-old.
      expect(unnamed(16, { senders: ['mom'] }, 16)).toBeNull();
      // A minor merely involved in another choice is a bystander, not a sender.
      expect(unnamed(36, { involved: ['teen'] }, 30)).toBeNull();
      // Someone who sends and isn't in the cast is nobody.
      expect(unnamed(36, { senders: ['nobody'] }, 30)).toBeNull();
    });

    it('never applies to a move that names someone in the cast', () => {
      expect(
        romanceRefusal({
          choices: [{ romance: 'women', involves: 'wife', outsideAge: null }],
          cast,
          characterAge: 34,
          senders: ['kid'],
        })
      ).toBeNull();
    });

    it('tells the writer to say who it is toward with involvesCharacterId', () => {
      const line = romanceRefusalLine({
        reason: 'child_romance',
        name: 'Ivy',
        age: 4,
        characterAge: 34,
        unnamed: true,
      });
      expect(line).toMatch(/Ivy is the character's child/);
      expect(line).toMatch(/say who it is toward with involvesCharacterId/);
      expect(
        romanceRefusalLine({ reason: 'child_romance', name: 'Ivy', age: 4, characterAge: 34 })
      ).not.toMatch(/involvesCharacterId/);
    });
  });

  it('only reads choices marked as romance', () => {
    expect(
      romanceRefusal({
        choices: [
          { romance: 'none', involves: 'kid', outsideAge: null },
          { romance: null, involves: 'teacher', outsideAge: 40 },
        ],
        cast,
        characterAge: 16,
      })
    ).toBeNull();
  });

  it('says why in words the writer can act on: who, and the ages', () => {
    const line = (reason: string, name: string | null, age: number | null) =>
      romanceRefusalLine({ reason, name, age, characterAge: 19 });
    expect(line('minor_romance', 'Ivy', 17)).toMatch(/Ivy is 17 and the character is 19/);
    expect(line('child_romance', 'Ivy', 4)).toMatch(/Ivy is the character's child/);
    expect(line('family_romance', 'Rosa', 47)).toMatch(/Rosa is family/);
    expect(
      romanceRefusalLine({ reason: 'adult_romance', name: 'Mr Hale', age: 36, characterAge: 16 })
    ).toMatch(/Mr Hale is 36 and the character is 16/);
    expect(line('minor_romance', null, 16)).toMatch(
      /the person it is toward is 16 and the character is 19/
    );
  });
});

describe('a partner is a partner, never family', () => {
  it('reads the words: spouse, husband, wife, partner, fianc\u00e9, boyfriend, girlfriend', () => {
    for (const words of [
      'spouse',
      'your husband',
      'wife',
      'partner',
      'your fianc\u00e9',
      'fiancee',
      'boyfriend',
      'your girlfriend',
    ]) {
      expect(isPartnerRelationship(words), words).toBe(true);
      expect(castStanding({ kind: 'family', bornAtAge: 1, relationship: words }).kind, words).toBe(
        'partner'
      );
    }
    for (const words of [
      'ex-husband',
      'your ex girlfriend',
      'former wife',
      'business partner',
      'lab partner',
      'your best friend\u2019s husband',
      "your boss's wife",
      'mom',
      null,
    ]) {
      expect(isPartnerRelationship(words), String(words)).toBe(false);
    }
    // Never from a child.
    expect(castStanding({ kind: 'child', bornAtAge: 30, relationship: 'partner' }).kind).toBe(
      'child'
    );
  });

  it('lets an outcome make someone the partner, or an ex, and nothing else', () => {
    expect(kindChange('friend', 'partner')).toBe('partner');
    expect(kindChange('work', 'partner')).toBe('partner');
    expect(kindChange('other', 'partner')).toBe('partner');
    expect(kindChange('partner', 'other')).toBe('other');
    expect(kindChange('child', 'partner')).toBeNull();
    expect(kindChange('family', 'partner')).toBeNull();
    expect(kindChange('family', 'other')).toBeNull();
    expect(kindChange('child', 'other')).toBeNull();
    expect(kindChange('friend', 'other')).toBeNull();
    expect(kindChange('partner', 'partner')).toBeNull();
  });

  it('corrects a child who is not younger only when the words do not say child', () => {
    // Filed as a child, the character's age or older, and the words say
    // something else: corrected by the words.
    expect(castStanding({ kind: 'child', bornAtAge: 0, relationship: 'your wife' }).kind).toBe(
      'partner'
    );
    expect(castStanding({ kind: 'child', bornAtAge: -20, relationship: 'aunt' }).kind).toBe(
      'family'
    );
    expect(castStanding({ kind: 'child', bornAtAge: -2, relationship: 'neighbor' }).kind).toBe(
      'other'
    );
    // The words say child: a child, whatever the age and whatever was filed.
    // Never "other", which could be a partner.
    expect(castStanding({ kind: 'other', bornAtAge: -4, relationship: 'your daughter' }).kind).toBe(
      'child'
    );
    expect(castStanding({ kind: 'child', bornAtAge: 0, relationship: 'son' }).kind).toBe('child');
    expect(castStanding({ kind: 'other', bornAtAge: 30, relationship: 'your daughter' }).kind).toBe(
      'child'
    );
  });
});
