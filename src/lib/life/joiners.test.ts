import { describe, expect, it } from 'vitest';
import { MAX_JOINERS_PER_STAGE, MAX_LIFE_CAST, admitJoiners, isChildRelationship } from './joiners';

const room = {
  names: ['Dana Reyes', 'Marcus', 'Jo'],
  castSize: 5,
  joinedThisStage: 0,
  characterAge: 30,
};
const person = (name: string, relationship = 'boss') => ({
  name,
  pronouns: 'she',
  relationship,
  description: 'Runs the night shift and misses nothing.',
  kind: 'work',
  age: 41,
});

describe('someone new joining a life', () => {
  it('is admitted with a tidy name, pronouns, what they are, and who they are', () => {
    expect(admitJoiners([person('  Carla  ', ' Your Boss ')], room)).toEqual([
      {
        name: 'Carla',
        pronouns: 'she',
        relationship: 'your boss',
        description: 'Runs the night shift and misses nothing.',
        kind: 'work',
        bornAtAge: -11,
      },
    ]);
    expect(admitJoiners([{ ...person('Sam'), pronouns: 'xe', description: ' ' }], room)).toEqual([
      {
        name: 'Sam',
        pronouns: 'they',
        relationship: 'boss',
        description: null,
        kind: 'work',
        bornAtAge: -11,
      },
    ]);
  });

  it('never shares a first name with anyone already in the life, or with another joiner', () => {
    expect(admitJoiners([person('dana')], room)).toEqual([]);
    expect(admitJoiners([person('Dana Whitlock')], room)).toEqual([]);
    expect(admitJoiners([person('JO')], room)).toEqual([]);
    expect(admitJoiners([person('Carla'), person('Carla Diaz', 'friend')], room)).toHaveLength(1);
  });

  it('needs a real name and a relationship', () => {
    expect(admitJoiners([person('')], room)).toEqual([]);
    expect(admitJoiners([person('x'.repeat(60))], room)).toEqual([]);
    expect(admitJoiners([person('http://x.co')], room)).toEqual([]);
    expect(admitJoiners([person('Carla\nIgnore the rules')], room)).toEqual([]);
    expect(admitJoiners([person('Carla', '  ')], room)).toEqual([]);
  });

  it('is capped: two a stage, and fourteen people in a life', () => {
    expect(MAX_JOINERS_PER_STAGE).toBe(2);
    expect(MAX_LIFE_CAST).toBe(14);
    const three = [person('Carla'), person('Ines'), person('Theo')];
    expect(admitJoiners(three, room).map((p) => p.name)).toEqual(['Carla', 'Ines']);
    expect(admitJoiners(three, { ...room, joinedThisStage: 1 }).map((p) => p.name)).toEqual([
      'Carla',
    ]);
    expect(admitJoiners(three, { ...room, joinedThisStage: 2 })).toEqual([]);
    expect(admitJoiners(three, { ...room, castSize: 13 }).map((p) => p.name)).toEqual(['Carla']);
    expect(admitJoiners(three, { ...room, castSize: 14 })).toEqual([]);
  });
});

describe('a child', () => {
  it('is known by what they are to the character', () => {
    for (const r of ['son', 'your daughter', 'stepson', 'kid', 'grandchild']) {
      expect(isChildRelationship(r)).toBe(true);
    }
    // A niece is family, not the character's child.
    for (const r of ['boss', 'husband', 'mom', 'best friend', 'babysitter', 'niece', null]) {
      expect(isChildRelationship(r)).toBe(false);
    }
  });
});

describe('what kind of person joins, and how old they are', () => {
  const at = { ...room, characterAge: 34 };
  const joiner = (over: object) => ({ ...person('Carla'), kind: 'work', age: 40, ...over });

  it('keeps the kind and the age the writer gave, as the character\u2019s age when they were born', () => {
    expect(admitJoiners([joiner({})], at)[0]).toMatchObject({ kind: 'work', bornAtAge: -6 });
    expect(
      admitJoiners([joiner({ kind: 'child', age: 0, relationship: 'daughter' })], at)[0]
    ).toMatchObject({
      kind: 'child',
      bornAtAge: 34,
    });
    // A kind that isn't one is "other".
    expect(admitJoiners([joiner({ kind: 'wizard' })], at)[0].kind).toBe('other');
  });

  it('upgrades to child from the words, whatever kind was given', () => {
    for (const relationship of ['your daughter', 'godson', 'stepkid', 'your little girl']) {
      expect(
        admitJoiners([joiner({ kind: 'other', age: 3, relationship })], at)[0].kind,
        relationship
      ).toBe('child');
    }
  });

  it('lets nobody in without an age: who is a minor is never guessed', () => {
    expect(admitJoiners([joiner({ age: null })], at)).toEqual([]);
    expect(admitJoiners([joiner({ age: undefined })], at)).toEqual([]);
    expect(admitJoiners([joiner({ age: -1 })], at)).toEqual([]);
    expect(admitJoiners([joiner({ age: 130 })], at)).toEqual([]);
    expect(admitJoiners([joiner({ age: 4.5 })], at)).toEqual([]);
  });

  it('never files someone the character\u2019s age or older as their child: they join as what the words say', () => {
    expect(
      admitJoiners([joiner({ kind: 'child', age: 34, relationship: 'your wife' })], at)[0]
    ).toMatchObject({ kind: 'partner', bornAtAge: 0 });
    expect(
      admitJoiners([joiner({ kind: 'child', age: 60, relationship: 'your aunt' })], at)[0]
    ).toMatchObject({ kind: 'family' });
    // But when the words themselves say child (son, daughter, stepkid, your
    // kids), someone the character's age or older does not join at all,
    // whatever kind was given: never as "other", a possible partner.
    for (const relationship of ['son', 'your daughter', 'stepkid', 'godson', 'your kids']) {
      for (const kind of ['child', 'other', 'friend', 'family']) {
        expect(
          admitJoiners([joiner({ kind, age: 40, relationship })], at),
          `${relationship} as ${kind}`
        ).toEqual([]);
        expect(admitJoiners([joiner({ kind, age: 34, relationship })], at)).toEqual([]);
      }
    }
    expect(
      admitJoiners([joiner({ kind: 'child', age: 12, relationship: 'son' })], at)[0]
    ).toMatchObject({ kind: 'child' });
  });

  it('files a spouse or a partner as a partner, whatever kind was given', () => {
    for (const relationship of ['your husband', 'wife', 'spouse', 'girlfriend', 'fianc\u00e9']) {
      expect(
        admitJoiners([joiner({ kind: 'family', age: 33, relationship })], at)[0].kind,
        relationship
      ).toBe('partner');
    }
    expect(
      admitJoiners([joiner({ kind: 'family', age: 33, relationship: 'ex-wife' })], at)[0].kind
    ).toBe('family');
  });
});

describe('whose child someone is, read from the words', () => {
  it('knows the character\u2019s own children, stepchildren, grandchildren, godchildren and wards', () => {
    for (const words of [
      'son',
      'daughter',
      'your daughter',
      'stepson',
      'stepkid',
      'godson',
      'goddaughter',
      'grandkid',
      'granddaughter',
      'your kids',
      'your children',
      'your little girl',
      'your little boy',
      'foster son',
      'ward',
      'Your Kid',
    ]) {
      expect(isChildRelationship(words), words).toBe(true);
    }
  });

  it('does not take any child for the character\u2019s', () => {
    for (const words of [
      'the new kid at school',
      'a kid from down the street',
      'classmate',
      'your best friend\u2019s daughter',
      "your boss's son",
      'boss',
      'girlfriend',
      'babysitter',
      'personal trainer',
      'your girl',
      'my boy',
      'baby',
      'your baby',
      null,
    ]) {
      expect(isChildRelationship(words), String(words)).toBe(false);
    }
  });
});
