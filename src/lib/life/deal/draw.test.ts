import { describe, expect, it } from 'vitest';
import {
  CAST_MAX,
  CAST_MIN,
  START_MAX,
  START_MIN,
  dealtIds,
  drawLife,
  rarestOf,
  startingBars,
  twistFits,
} from './draw';
import { FAMILY, MONEY, TWISTS, WHERE } from './ingredients';
import { createRng } from './rng';
import { BARS, RARITY_WEIGHTS, type Rarity } from './types';

/** Every draw the tests look at: enough to see the rare tiers many times over. */
const SEEDS = Array.from({ length: 6000 }, (_, i) => i * 7919 + 13);
const DRAWS = SEEDS.map((seed) => drawLife(seed));

const tiered = (draw: (typeof DRAWS)[number]) => [
  draw.where,
  draw.family,
  draw.money,
  draw.gift,
  draw.twist,
];

describe('the seeded generator', () => {
  it('gives the same numbers for the same seed, and different ones for another', () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const run = (rng: ReturnType<typeof createRng>) => Array.from({ length: 5 }, () => rng.next());
    const first = run(a);
    expect(run(b)).toEqual(first);
    expect(run(c)).not.toEqual(first);
    expect(first.every((n) => n >= 0 && n < 1)).toBe(true);
  });

  it('never picks something with no weight', () => {
    const rng = createRng(7);
    for (let i = 0; i < 500; i++) {
      expect(rng.weighted(['never', 'always'], (item) => (item === 'never' ? 0 : 1))).toBe(
        'always'
      );
    }
  });
});

describe('drawLife', () => {
  it('deals the same life from the same seed', () => {
    expect(drawLife(20261218)).toEqual(drawLife(20261218));
    expect(drawLife(1)).not.toEqual(drawLife(2));
  });

  it('deals most lives common, a few rare and hardly any legendary, by the weights', () => {
    const counts: Record<Rarity, number> = { common: 0, rare: 0, legendary: 0 };
    for (const draw of DRAWS) counts[draw.rarity] += 1;
    for (const rarity of Object.keys(counts) as Rarity[]) {
      const share = (counts[rarity] / DRAWS.length) * 100;
      expect(Math.abs(share - RARITY_WEIGHTS[rarity])).toBeLessThan(3);
    }
    expect(counts.common).toBeGreaterThan(counts.rare);
    expect(counts.rare).toBeGreaterThan(counts.legendary);
    expect(counts.legendary).toBeGreaterThan(0);
  });

  it('gives a life the tier of its rarest ingredient: a common life has nothing rare in it', () => {
    for (const draw of DRAWS) {
      expect(rarestOf(tiered(draw))).toBe(draw.rarity);
      if (draw.rarity === 'rare') {
        expect(tiered(draw).filter((part) => part.rarity === 'rare')).toHaveLength(1);
      }
      if (draw.rarity === 'legendary') {
        expect(tiered(draw).filter((part) => part.rarity === 'legendary')).toHaveLength(1);
        expect(tiered(draw).filter((part) => part.rarity === 'rare')).toHaveLength(1);
      }
      expect(draw.ambition.rarity).toBe('common');
    }
  });

  it('starts every bar inside its range, as a whole number', () => {
    for (const draw of DRAWS) {
      for (const bar of BARS) {
        expect(Number.isInteger(draw.bars[bar])).toBe(true);
        expect(draw.bars[bar]).toBeGreaterThanOrEqual(START_MIN);
        expect(draw.bars[bar]).toBeLessThanOrEqual(START_MAX);
      }
    }
  });

  it('lets the bars follow the draw: rich and cold starts high on money, low on happiness', () => {
    const richAndCold = MONEY.find((m) => m.id === 'rich-and-cold')!;
    const scrapingBy = MONEY.find((m) => m.id === 'scraping-by')!;
    const rich = startingBars([richAndCold]);
    expect(rich.money).toBeGreaterThan(75);
    expect(rich.happiness).toBeLessThan(40);
    expect(startingBars([scrapingBy]).money).toBeLessThan(30);
    // Nothing dealt is the middle, and no stack of ingredients leaves the range.
    expect(startingBars([])).toEqual({ happiness: 50, health: 50, money: 50, reputation: 50 });
    const stacked = startingBars([richAndCold, richAndCold, richAndCold]);
    expect(stacked.money).toBe(START_MAX);
    expect(stacked.happiness).toBe(START_MIN);

    const dealt = DRAWS.filter((d) => d.money.id === 'rich-and-cold');
    expect(dealt.length).toBeGreaterThan(0);
    for (const draw of dealt) expect(draw.bars.money).toBeGreaterThan(draw.bars.happiness);
  });

  it('deals a cast of four to six: the family, a best friend, a crush and a rival', () => {
    for (const draw of DRAWS) {
      expect(draw.cast.length).toBeGreaterThanOrEqual(CAST_MIN);
      expect(draw.cast.length).toBeLessThanOrEqual(CAST_MAX);
      const relationships = draw.cast.map((m) => m.relationship);
      expect(relationships.slice(-3)).toEqual(['best friend', 'crush', 'rival']);
      expect(relationships.slice(0, -3)).toEqual(draw.family.cast.map((m) => m.relationship));
      // Nobody shares a name, with each other or with the character.
      const names = [draw.name, ...draw.cast.map((m) => m.name)];
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it('matches pronouns to the gender dealt, for the character and the cast', () => {
    const pronouns = { female: 'she', male: 'he', nonbinary: 'they' } as const;
    for (const draw of DRAWS) {
      expect(draw.pronouns).toBe(pronouns[draw.gender]);
      for (const member of draw.cast) expect(member.pronouns).toBe(pronouns[member.gender]);
    }
    expect(new Set(DRAWS.map((d) => d.gender))).toEqual(new Set(['female', 'male', 'nonbinary']));
  });

  it('only deals a twist about someone who is in the family dealt with it', () => {
    for (const draw of DRAWS) expect(twistFits(draw.twist, draw.family)).toBe(true);
    const dad = TWISTS.find((t) => t.id === 'dad-second-family')!;
    expect(twistFits(dad, FAMILY.find((f) => f.id === 'two-moms')!)).toBe(false);
    expect(twistFits(dad, FAMILY.find((f) => f.id === 'single-dad')!)).toBe(true);
  });

  it('only ever deals a hometown in the United States, from the list', () => {
    const ids = new Set(WHERE.map((w) => w.id));
    for (const draw of DRAWS) expect(ids.has(draw.where.id)).toBe(true);
  });

  it('reaches every ingredient: nothing on a list is undealable', () => {
    const seen = new Set(DRAWS.flatMap((draw) => dealtIds(draw)));
    const all = [...WHERE, ...FAMILY, ...MONEY, ...TWISTS].map((part) => part.id);
    expect(all.filter((id) => !seen.has(id))).toEqual([]);
  });

  it('never deals again what a re-roll is told to avoid, while anything else is left', () => {
    for (const seed of SEEDS.slice(0, 400)) {
      const first = drawLife(seed);
      const avoid = new Set(dealtIds(first));
      // The same seed again, so only `avoid` can make it differ.
      const second = drawLife(seed, { avoid });
      expect(dealtIds(second).filter((id) => avoid.has(id))).toEqual([]);
    }
  });
});
