import { describe, expect, it } from 'vitest';
import { MAX_JOINERS_PER_STAGE, MAX_LIFE_CAST, admitJoiners, isChildRelationship } from './joiners';

const room = { names: ['Dana Reyes', 'Marcus', 'Jo'], castSize: 5, joinedThisStage: 0 };
const person = (name: string, relationship = 'boss') => ({
  name,
  pronouns: 'she',
  relationship,
  description: 'Runs the night shift and misses nothing.',
});

describe('someone new joining a life', () => {
  it('is admitted with a tidy name, pronouns, what they are, and who they are', () => {
    expect(admitJoiners([person('  Carla  ', ' Your Boss ')], room)).toEqual([
      {
        name: 'Carla',
        pronouns: 'she',
        relationship: 'your boss',
        description: 'Runs the night shift and misses nothing.',
      },
    ]);
    expect(admitJoiners([{ ...person('Sam'), pronouns: 'xe', description: ' ' }], room)).toEqual([
      { name: 'Sam', pronouns: 'they', relationship: 'boss', description: null },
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
    for (const r of ['son', 'your daughter', 'baby', 'stepson', 'kid', 'grandchild', 'niece']) {
      expect(isChildRelationship(r)).toBe(true);
    }
    for (const r of ['boss', 'husband', 'mom', 'best friend', 'babysitter', null]) {
      expect(isChildRelationship(r)).toBe(false);
    }
  });
});
