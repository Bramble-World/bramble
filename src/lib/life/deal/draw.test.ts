import { describe, expect, it } from 'vitest';
import {
  BIG_CITY_SHARE,
  CAST_MAX,
  CAST_MIN,
  START_MAX,
  START_MIN,
  dealtIds,
  drawLife,
  rarestOf,
  fits,
  startingBars,
} from './draw';
import { AMBITIONS, FAMILY, MONEY, TWISTS, WHERE } from './ingredients';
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

  it('deals a cast of four to six: the family, a best friend, two classmates and a rival', () => {
    for (const draw of DRAWS) {
      expect(draw.cast.length).toBeGreaterThanOrEqual(CAST_MIN);
      expect(draw.cast.length).toBeLessThanOrEqual(CAST_MAX);
      const relationships = draw.cast.map((m) => m.relationship);
      expect(relationships.slice(-4)).toEqual(['best friend', 'classmate', 'classmate', 'rival']);
      expect(relationships.slice(0, -4)).toEqual(draw.family.cast.map((m) => m.relationship));
      // Nobody shares a name, with each other or with the character.
      const names = [draw.name, ...draw.cast.map((m) => m.name)];
      expect(new Set(names).size).toBe(names.length);
    }
    expect(CAST_MIN).toBe(4);
    expect(CAST_MAX).toBe(6);
  });

  /**
   * Who the character is into is the player's to decide, by their first
   * romantic choice in the life (B2). The deal only puts two people at school
   * they could fall for, a girl and a boy, whoever the character is.
   */
  it('deals no crush and no orientation: two classmates, one of each gender, for every character', () => {
    const order = new Set<string>();
    for (const draw of DRAWS) {
      expect(draw.cast.map((m) => m.relationship)).not.toContain('crush');
      const classmates = draw.cast.filter((m) => m.relationship === 'classmate');
      expect(classmates.map((m) => m.gender).sort()).toEqual(['female', 'male']);
      order.add(`${draw.gender}:${classmates[0].gender}`);
    }
    // Which of the two comes first owes nothing to the character's own gender.
    for (const gender of ['female', 'male', 'nonbinary']) {
      expect(order.has(`${gender}:female`)).toBe(true);
      expect(order.has(`${gender}:male`)).toBe(true);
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

  /**
   * Checked from the dealt life alone, not with `fits`: the words of the twist
   * and ambition against the cast and the place, so a wrong rule can't pass
   * its own test.
   */
  it('never deals a twist or an ambition the rest of the life contradicts', () => {
    const NEWCOMERS = [
      'military-family',
      'aunt-and-uncle',
      'foster-home',
      'off-grid',
      'circus-family',
    ];
    for (const draw of DRAWS) {
      const relationships = draw.cast.map((m) => m.relationship);
      const label = draw.twist.label;
      // "your dad…" / "your mom…": that exact person is in the cast (a stepdad is not a dad).
      for (const person of ['dad', 'mom']) {
        if (new RegExp(`\\byour ${person}\\b`).test(label)) {
          expect({
            twist: draw.twist.id,
            family: draw.family.id,
            has: relationships.includes(person),
          }).toEqual({
            twist: draw.twist.id,
            family: draw.family.id,
            has: true,
          });
        }
      }
      // "this town" is only ever said of a town.
      for (const words of [label, draw.ambition.label]) {
        if (/\bthis town\b/.test(words))
          expect([draw.where.id, draw.where.size]).toEqual([draw.where.id, 'town']);
      }
      // A family history here needs a family that has been here.
      if (['town-founder-fraud', 'bad-last-name', 'new-names'].includes(draw.twist.id)) {
        expect(NEWCOMERS).not.toContain(draw.family.id);
      }
      if (draw.twist.id === 'uncle-getting-out') expect(relationships).not.toContain('uncle');
      if (draw.twist.id === 'mom-was-famous') expect(draw.family.id).not.toBe('famous-mom');
    }
    // The draws looked at really do include the cases that used to go wrong.
    const twists = new Set(DRAWS.map((d) => d.twist.id));
    for (const id of [
      'dad-second-family',
      'mom-secret-debt',
      'town-founder-fraud',
      'bad-last-name',
    ]) {
      expect(twists.has(id)).toBe(true);
    }
    expect(DRAWS.some((d) => d.family.id === 'blended')).toBe(true);
    expect(DRAWS.some((d) => d.ambition.id === 'run-this-town')).toBe(true);
  });

  it('matches a needed person exactly, a needed place by size, and roots by the family', () => {
    const family = (id: string) => FAMILY.find((f) => f.id === id)!;
    const where = (id: string) => WHERE.find((w) => w.id === id)!;
    const town = where('paducah-ky');
    const city = where('queens-ny');
    // A stepdad is not a dad; a stepmom or a foster mom is not a mom.
    expect(fits({ person: 'dad' }, town, family('blended'))).toBe(false);
    expect(fits({ person: 'dad' }, town, family('two-moms'))).toBe(false);
    expect(fits({ person: 'dad' }, town, family('single-dad'))).toBe(true);
    expect(fits({ person: 'mom' }, town, family('dad-remarried'))).toBe(false);
    expect(fits({ person: 'mom' }, town, family('foster-home'))).toBe(false);
    expect(fits({ person: 'mom' }, town, family('blended'))).toBe(true);
    const founders = TWISTS.find((t) => t.id === 'town-founder-fraud')!.needs;
    expect(fits(founders, town, family('single-dad'))).toBe(true);
    expect(fits(founders, city, family('single-dad'))).toBe(false);
    expect(fits(founders, where('plano-tx'), family('single-dad'))).toBe(false);
    expect(fits(founders, town, family('military-family'))).toBe(false);
    expect(fits(undefined, city, family('military-family'))).toBe(true);
  });

  it('only ever deals a hometown in the United States, from the list', () => {
    const ids = new Set(WHERE.map((w) => w.id));
    for (const draw of DRAWS) expect(ids.has(draw.where.id)).toBe(true);
  });

  it('starts a quarter of all lives in a big city, rare hometowns counted', () => {
    expect(BIG_CITY_SHARE).toBe(0.25);
    const big = DRAWS.filter((draw) => draw.where.big).length / DRAWS.length;
    expect(big).toBeGreaterThan(0.23);
    expect(big).toBeLessThan(0.27);
  });

  it('has the big cities a player expects, each a city and an ordinary hometown', () => {
    const big = WHERE.filter((w) => w.big);
    expect(big.length).toBeGreaterThanOrEqual(15);
    for (const place of big)
      expect([place.id, place.size, place.rarity]).toEqual([place.id, 'city', 'common']);
    for (const id of [
      'brooklyn-ny',
      'manhattan-ny',
      'los-angeles-ca',
      'chicago',
      'houston-tx',
      'atlanta-ga',
      'miami-fl',
    ]) {
      expect(big.some((w) => w.id.startsWith(id) || w.id.includes(id))).toBe(true);
    }
  });

  it('reaches every ingredient: nothing on a list is undealable', () => {
    const seen = new Set(DRAWS.flatMap((draw) => dealtIds(draw)));
    const all = [...WHERE, ...FAMILY, ...MONEY, ...TWISTS, ...AMBITIONS].map((part) => part.id);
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

  /**
   * By id, not by the rule under test: a home that is poor by its own words
   * is never dealt comfortable or rich money, and a famous one never poor.
   */
  it('never deals money a family could not have', () => {
    const POOR_HOMES = ['single-mom-two-jobs', 'foster-home', 'raised-by-sister', 'off-grid'];
    const PLENTY = ['comfortable', 'well-off', 'rich-and-cold', 'new-money', 'absurdly-rich'];
    const LITTLE = ['scraping-by', 'paycheck-to-paycheck', 'getting-by', 'feast-or-famine'];
    const pairs = new Set(DRAWS.map((d) => `${d.family.id}+${d.money.id}`));
    for (const draw of DRAWS) {
      const pair = `${draw.family.id}+${draw.money.id}`;
      if (POOR_HOMES.includes(draw.family.id))
        expect([pair, PLENTY.includes(draw.money.id)]).toEqual([pair, false]);
      if (draw.family.id === 'famous-mom')
        expect([pair, LITTLE.includes(draw.money.id)]).toEqual([pair, false]);
      if (draw.family.id === 'circus-family')
        expect([pair, PLENTY.slice(1).includes(draw.money.id)]).toEqual([pair, false]);
    }
    // The draws looked at include these homes, and they still get more than one kind of money.
    for (const home of [...POOR_HOMES, 'famous-mom']) {
      expect([...pairs].filter((p) => p.startsWith(`${home}+`)).length).toBeGreaterThan(1);
    }
  });

  it('keeps the oldest-families twist to towns it reads fairly on', () => {
    const dealt = DRAWS.filter((d) => d.twist.id === 'town-founder-fraud');
    expect(dealt.length).toBeGreaterThan(0);
    for (const draw of dealt) {
      expect(draw.where.size).toBe('town');
      expect(['utqiagvik-ak', 'hilo-hi']).not.toContain(draw.where.id);
    }
    const founders = TWISTS.find((t) => t.id === 'town-founder-fraud')!.needs;
    const rooted = FAMILY.find((f) => f.id === 'single-dad')!;
    for (const id of ['utqiagvik-ak', 'hilo-hi']) {
      expect([id, fits(founders, WHERE.find((w) => w.id === id)!, rooted)]).toEqual([id, false]);
    }
    expect(fits(founders, WHERE.find((w) => w.id === 'paducah-ky')!, rooted)).toBe(true);
  });
});

describe('what is never dealt twice running (the next life)', () => {
  it("never deals the last life's hometown or twist, across every seed", () => {
    // The commonest of each: the ones most likely to come round again.
    const count = (ids: string[]) =>
      [...ids.reduce((m, id) => m.set(id, (m.get(id) ?? 0) + 1), new Map<string, number>())].sort(
        (a, b) => b[1] - a[1]
      )[0];
    const [where, whereSeen] = count(DRAWS.map((d) => d.where.id));
    const [twist, twistSeen] = count(DRAWS.map((d) => d.twist.id));
    expect(whereSeen).toBeGreaterThan(0);
    expect(twistSeen).toBeGreaterThan(0);
    const never = new Set([where, twist]);
    for (const seed of SEEDS) {
      const draw = drawLife(seed, { never });
      expect(draw.where.id).not.toBe(where);
      expect(draw.twist.id).not.toBe(twist);
    }
  }, 60_000);

  it('holds even when it is the only one of its rarity left, and still deals a twist that fits', () => {
    // Every hometown of a rarity but one kept out along with the life's own:
    // the one left is the only one of its rarity, and it is kept out too.
    const rarities = [...new Set(WHERE.map((w) => w.rarity))];
    let lone = 0;
    for (const rarity of rarities) {
      const [last, ...others] = WHERE.filter((w) => w.rarity === rarity);
      const never = new Set([last.id, ...others.map((w) => w.id)]);
      const seeds = SEEDS.slice(0, 2000).filter((seed) => drawLife(seed).where.rarity === rarity);
      // The test means nothing unless deals of this rarity are among them.
      expect(seeds.length).toBeGreaterThan(0);
      for (const seed of seeds) {
        lone += 1;
        const draw = drawLife(seed, { never });
        expect(never.has(draw.where.id)).toBe(false);
        expect(fits(draw.twist.needs, draw.where, draw.family)).toBe(true);
      }
    }
    expect(lone).toBeGreaterThan(rarities.length);
    for (const seed of SEEDS.slice(0, 500)) {
      const first = drawLife(seed);
      const next = drawLife(seed, { never: new Set([first.where.id, first.twist.id]) });
      expect(fits(next.twist.needs, next.where, next.family)).toBe(true);
    }
  }, 60_000);

  it('changes nothing for a deal with nothing to keep out', () => {
    for (const seed of SEEDS.slice(0, 200)) {
      expect(drawLife(seed, { never: new Set() })).toEqual(drawLife(seed));
    }
  });
});
