import { describe, expect, it } from 'vitest';
import {
  AREA_WEIGHTS,
  LIFE_AREAS,
  areaTaken,
  areaWeights,
  areaWords,
  pickArea,
  type LifeArea,
} from './areas';
import { situationSeed } from './deaths';

const free = {
  fork: false,
  crisis: false,
  dies: false,
  mustReveal: false,
  turning: 'no',
  final: false,
} as const;

/** Plays `n` situations in a row at one age, each never the last one's area. */
function playMany(age: number, n: number): Record<LifeArea, number> {
  const counts = Object.fromEntries(LIFE_AREAS.map((a) => [a, 0])) as Record<LifeArea, number>;
  let previous: LifeArea | null = null;
  for (let order = 1; order <= n; order++) {
    const area = pickArea({ age, previous, taken: false, seed: situationSeed('s-many', order) })!;
    counts[area]++;
    previous = area;
  }
  return counts;
}

describe("a situation's area of life", () => {
  it('has the weights the product owner set, by age band', () => {
    expect(areaWeights(16)).toEqual({
      love: 25,
      friends: 25,
      family: 20,
      work: 10,
      body: 10,
      money: 10,
    });
    expect(areaWeights(17)).toEqual(areaWeights(16));
    expect(areaWeights(18)).toEqual({
      love: 25,
      friends: 20,
      body: 15,
      work: 15,
      money: 15,
      family: 10,
    });
    expect(areaWeights(34)).toEqual(areaWeights(18));
    expect(areaWeights(35)).toEqual({
      family: 25,
      love: 20,
      friends: 15,
      body: 15,
      work: 15,
      money: 10,
    });
    expect(areaWeights(90)).toEqual(areaWeights(35));
    for (const band of AREA_WEIGHTS) {
      expect(Object.values(band.weights).reduce((a, b) => a + b, 0)).toBe(100);
    }
  });

  it.each([16, 25, 50])('roughly keeps to the weights over many situations at %i', (age) => {
    const n = 20_000;
    const counts = playMany(age, n);
    const weights = areaWeights(age);
    // Never twice running pulls the common areas down a little and lifts the
    // rare ones, so the shares are near the weights, not on them.
    for (const area of LIFE_AREAS) {
      expect(Math.abs(counts[area] / n - weights[area] / 100)).toBeLessThan(0.05);
    }
    // And the order holds: the heaviest area comes up more than the lightest.
    const heaviest = LIFE_AREAS.reduce((a, b) => (weights[b] > weights[a] ? b : a));
    const lightest = LIFE_AREAS.reduce((a, b) => (weights[b] < weights[a] ? b : a));
    expect(counts[heaviest]).toBeGreaterThan(counts[lightest]);
  });

  it('is mostly not about work', () => {
    for (const age of [16, 25, 50]) {
      const counts = playMany(age, 5_000);
      expect(counts.work / 5_000).toBeLessThan(0.2);
    }
  });

  it('is never the same area twice running', () => {
    for (const age of [16, 17, 18, 30, 35, 70]) {
      let previous: LifeArea | null = null;
      for (let order = 1; order <= 2_000; order++) {
        const area = pickArea({ age, previous, taken: false, seed: situationSeed('s', order) });
        expect(area).not.toBeNull();
        expect(area).not.toBe(previous);
        previous = area;
      }
    }
  });

  it('draws the same area for the same situation, and differs across situations', () => {
    const seed = situationSeed('session-a', 7);
    const once = pickArea({ age: 22, previous: 'love', taken: false, seed });
    const again = pickArea({ age: 22, previous: 'love', taken: false, seed });
    expect(again).toBe(once);
    const drawn = new Set(
      Array.from({ length: 50 }, (_, i) =>
        pickArea({ age: 22, previous: null, taken: false, seed: situationSeed('session-a', i) })
      )
    );
    expect(drawn.size).toBeGreaterThan(3);
  });

  it('leaves a situation that is already something else its own subject', () => {
    expect(areaTaken(free)).toBe(false);
    expect(areaTaken({ ...free, turning: 'may' })).toBe(false);
    expect(areaTaken({ ...free, fork: true })).toBe(true);
    expect(areaTaken({ ...free, crisis: true })).toBe(true);
    expect(areaTaken({ ...free, dies: true })).toBe(true);
    expect(areaTaken({ ...free, mustReveal: true })).toBe(true);
    expect(areaTaken({ ...free, turning: 'must' })).toBe(true);
    expect(areaTaken({ ...free, final: true })).toBe(true);
    expect(pickArea({ age: 20, previous: null, taken: true, seed: 1 })).toBeNull();
  });

  it('is said with examples fit for the age: school before 18, nothing sexual for 16 and 17', () => {
    expect(areaWords('work', 16)).toMatch(/^school/);
    expect(areaWords('work', 18)).toMatch(/^work/);
    expect(areaWords('love', 17)).not.toMatch(/hookup|cheating/);
    expect(areaWords('love', 18)).toMatch(/hookups/);
    expect(areaWords('body', 17)).not.toMatch(/STD|pregnancy/);
    expect(areaWords('body', 18)).toMatch(/STD scares/);
    expect(areaWords('body', 18)).toMatch(/pregnancy scares/);
    for (const area of LIFE_AREAS) {
      expect(areaWords(area, 16)).toMatch(/\(.+\)$/);
      expect(areaWords(area, 40)).toMatch(/\(.+\)$/);
    }
  });
});
