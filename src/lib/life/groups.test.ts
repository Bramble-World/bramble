import { describe, expect, it } from 'vitest';
import { MAX_GROUPS, placeGroup, readGroups, type LifeGroup } from './groups';

const ids = (() => {
  let n = 0;
  return () => `g${++n}`;
})();
const family: LifeGroup = { id: 'fam', name: 'the reyes house', members: ['mom', 'bro'] };

describe('a life’s group chats', () => {
  it('reads what is stored, and nothing it can’t', () => {
    expect(readGroups([family])).toEqual([family]);
    expect(readGroups(null)).toEqual([]);
    expect(readGroups([{ id: 1 }])).toEqual([]);
  });

  it('starts a group with a name and at least two people in it', () => {
    const placed = placeGroup(
      [],
      { groupId: null, name: '  Lunch Table ', members: ['a'], senders: ['b', 'a'] },
      ids
    );
    expect(placed).toEqual({
      group: { id: expect.any(String), name: 'lunch table', members: ['a', 'b'] },
      groups: [{ id: expect.any(String), name: 'lunch table', members: ['a', 'b'] }],
    });
    expect(
      placeGroup([], { groupId: null, name: 'solo', members: [], senders: ['a'] }, ids)
    ).toBeNull();
    expect(
      placeGroup([], { groupId: null, name: ' ', members: ['a', 'b'], senders: ['a'] }, ids)
    ).toBeNull();
    expect(
      placeGroup(
        [],
        { groupId: null, name: 'x'.repeat(80), members: ['a', 'b'], senders: ['a'] },
        ids
      )
    ).toBeNull();
  });

  it('keeps the same group across beats: by its id, or by its name', () => {
    const byId = placeGroup(
      [family],
      { groupId: 'fam', name: 'something else', members: [], senders: ['mom'] },
      ids
    );
    expect(byId!.group).toEqual(family);
    expect(byId!.groups).toEqual([family]);
    const byName = placeGroup(
      [family],
      { groupId: null, name: 'The Reyes House', members: ['mom', 'bro'], senders: ['bro'] },
      ids
    );
    expect(byName!.group.id).toBe('fam');
    expect(byName!.groups).toHaveLength(1);
  });

  it('lets someone new to it in when they send to it', () => {
    const placed = placeGroup(
      [family],
      { groupId: 'fam', name: null, members: [], senders: ['aunt', 'mom'] },
      ids
    );
    expect(placed!.group.members).toEqual(['mom', 'bro', 'aunt']);
    expect(placed!.groups[0].members).toEqual(['mom', 'bro', 'aunt']);
  });

  it('is capped: past the most a life keeps, no new group is started', () => {
    const full = Array.from({ length: MAX_GROUPS }, (_, i) => ({
      id: `g${i}`,
      name: `group ${i}`,
      members: ['a', 'b'],
    }));
    expect(
      placeGroup(
        full,
        { groupId: null, name: 'one more', members: ['a', 'b'], senders: ['a'] },
        ids
      )
    ).toBeNull();
    expect(
      placeGroup(full, { groupId: 'g3', name: null, members: [], senders: ['a'] }, ids)
    ).not.toBeNull();
  });
});
