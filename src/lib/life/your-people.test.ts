import { describe, expect, it } from 'vitest';
import { AROUND_YOU_MAX, YOUR_PEOPLE_MAX, peopleInYourLife, type LifePerson } from './your-people';
import type { CastTier } from './cast';

const standing = { cells: 4, line: null, remembers: null, moved: null } as const;

let n = 0;
function person(name: string, tier: CastTier | null, seenMinutesAgo: number): LifePerson {
  n += 1;
  return {
    personId: `p${n}`,
    name,
    tier,
    relationshipType: null,
    lastSeenIn: {
      storylineId: `s${n}`,
      title: `story ${n}`,
      at: new Date(Date.UTC(2026, 11, 4, 12) - seenMinutesAgo * 60_000),
    },
    standing,
  };
}

const names = (people: readonly LifePerson[]) => people.map((p) => p.name);

describe('peopleInYourLife', () => {
  it('puts the main cast in your people and the supporting cast around you', () => {
    const life = peopleInYourLife([
      person('Maya', 'main', 5),
      person('Jordan', 'supporting', 10),
      person('Theo', 'main', 20),
    ]);
    expect(names(life.yourPeople)).toEqual(['Maya', 'Theo']);
    expect(names(life.aroundYou)).toEqual(['Jordan']);
  });

  it('never shows extras, or anyone not yet judged', () => {
    const life = peopleInYourLife([
      person('Maya', 'main', 5),
      person('The barista', 'extra', 1),
      person('Sam', null, 2),
    ]);
    expect(names(life.yourPeople)).toEqual(['Maya']);
    expect(life.aroundYou).toEqual([]);
  });

  it('orders each section by who was seen most recently, then by name', () => {
    const life = peopleInYourLife([
      person('Zoe', 'supporting', 30),
      person('Ana', 'supporting', 30),
      person('Lu', 'supporting', 1),
    ]);
    expect(names(life.aroundYou)).toEqual(['Lu', 'Ana', 'Zoe']);
  });

  it('keeps your people to five, the most recently seen; any over it are around you', () => {
    const main = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name, i) => person(name, 'main', i * 10));
    const life = peopleInYourLife([...main, person('Sup', 'supporting', 15)]);
    expect(YOUR_PEOPLE_MAX).toBe(5);
    expect(names(life.yourPeople)).toEqual(['A', 'B', 'C', 'D', 'E']);
    // F (50 min) and G (60 min) step down, ordered with the rest by recency.
    expect(names(life.aroundYou)).toEqual(['Sup', 'F', 'G']);
  });

  it('keeps around you to its cap, dropping the least recently seen', () => {
    const many = Array.from({ length: AROUND_YOU_MAX + 3 }, (_, i) =>
      person(`S${i}`, 'supporting', i)
    );
    const life = peopleInYourLife(many);
    expect(life.aroundYou).toHaveLength(AROUND_YOU_MAX);
    expect(life.aroundYou.at(-1)?.name).toBe(`S${AROUND_YOU_MAX - 1}`);
  });

  it('is empty with nobody', () => {
    expect(peopleInYourLife([])).toEqual({ yourPeople: [], aroundYou: [] });
  });
});
