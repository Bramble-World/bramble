import { describe, expect, it } from 'vitest';
import {
  BASE_ODDS,
  DEFAULT_STAKES,
  LONG_SHOT_CHANCE,
  TIERS,
  oddsFor,
  readRoll,
  readStakes,
  rollOutcome,
  rollTyped,
  typedOdds,
  tiltOf,
  wireTier,
  type ChoiceStakes,
  type RollFacts,
  type Tier,
} from './roll';

const MIDDLE: RollFacts = {
  bars: { happiness: 50, health: 50, money: 50, reputation: 50 },
  closeness: null,
};
const stakes = (over: Partial<ChoiceStakes> = {}): ChoiceStakes => ({ ...DEFAULT_STAKES, ...over });

/** How often each tier comes up over `n` seeds, and how many were long shots. */
function tally(s: ChoiceStakes, facts: RollFacts, n = 40_000) {
  const counts: Record<Tier, number> = { great: 0, fine: 0, bad: 0, disaster: 0 };
  let longShots = 0;
  for (let seed = 1; seed <= n; seed++) {
    const roll = rollOutcome(s, facts, seed * 2654435761);
    counts[roll.tier] += 1;
    if (roll.longShot) longShots += 1;
  }
  const share = Object.fromEntries(TIERS.map((t) => [t, counts[t] / n])) as Record<Tier, number>;
  return { share, longShots: longShots / n };
}

describe('the odds', () => {
  it('are the base table at the middle, with nothing tilting them', () => {
    for (const risk of ['safe', 'some', 'risky'] as const) {
      const odds = oddsFor(stakes({ risk }), MIDDLE);
      const total = TIERS.reduce((sum, t) => sum + BASE_ODDS[risk][t], 0);
      for (const tier of TIERS) expect(odds[tier]).toBeCloseTo(BASE_ODDS[risk][tier] / total, 10);
    }
  });

  it('always add up to one and leave every tier possible, however far they are tilted', () => {
    const extremes: RollFacts[] = [
      { bars: { happiness: 100, health: 100, money: 100, reputation: 100 }, closeness: 100 },
      { bars: { happiness: 0, health: 0, money: 0, reputation: 0 }, closeness: 0 },
    ];
    for (const facts of extremes) {
      for (const risk of ['safe', 'some', 'risky'] as const) {
        const odds = oddsFor(
          stakes({ risk, leansOn: 'money', involves: 'someone', usesGift: true }),
          facts
        );
        expect(TIERS.reduce((sum, t) => sum + odds[t], 0)).toBeCloseTo(1, 10);
        for (const tier of TIERS) expect(odds[tier]).toBeGreaterThan(0.005);
      }
    }
  });

  it('get riskier with the risk: more of both ends, less of the middle', () => {
    const safe = oddsFor(stakes({ risk: 'safe' }), MIDDLE);
    const risky = oddsFor(stakes({ risk: 'risky' }), MIDDLE);
    expect(risky.great).toBeGreaterThan(safe.great);
    expect(risky.disaster).toBeGreaterThan(safe.disaster);
    expect(risky.fine).toBeLessThan(safe.fine);
  });
});

describe('the tilt', () => {
  it('is nothing at the middle and never leaves -1 to 1', () => {
    expect(tiltOf(stakes(), MIDDLE)).toBe(0);
    const best = tiltOf(stakes({ leansOn: 'health', involves: 'x', usesGift: true }), {
      bars: { happiness: 100, health: 100, money: 100, reputation: 100 },
      closeness: 100,
    });
    const worst = tiltOf(stakes({ leansOn: 'health', involves: 'x' }), {
      bars: { happiness: 0, health: 0, money: 0, reputation: 0 },
      closeness: 0,
    });
    expect(best).toBeLessThanOrEqual(1);
    expect(best).toBeGreaterThan(0.9);
    expect(worst).toBeGreaterThanOrEqual(-1);
    expect(worst).toBeLessThan(-0.5);
  });

  it('follows the bar the choice leans on, not the others', () => {
    const rich = { ...MIDDLE, bars: { ...MIDDLE.bars, money: 95 } };
    expect(tiltOf(stakes({ leansOn: 'money' }), rich)).toBeGreaterThan(0.4);
    expect(tiltOf(stakes({ leansOn: 'health' }), rich)).toBe(0);
  });

  it('follows the gift, and closeness only to whoever the choice involves', () => {
    expect(tiltOf(stakes({ usesGift: true }), MIDDLE)).toBeGreaterThan(0.3);
    const close = { ...MIDDLE, closeness: 90 };
    expect(tiltOf(stakes({ involves: 'someone' }), close)).toBeGreaterThan(0.2);
    expect(tiltOf(stakes({ involves: null }), close)).toBe(0);
    expect(tiltOf(stakes({ involves: 'someone' }), { ...MIDDLE, closeness: 10 })).toBeLessThan(
      -0.2
    );
  });

  it('tilts the odds without deciding them: better for a good hand, worse for a bad one', () => {
    const lean = stakes({ risk: 'some', leansOn: 'reputation' });
    const good = oddsFor(lean, { ...MIDDLE, bars: { ...MIDDLE.bars, reputation: 95 } });
    const even = oddsFor(lean, MIDDLE);
    const poor = oddsFor(lean, { ...MIDDLE, bars: { ...MIDDLE.bars, reputation: 5 } });
    expect(good.great).toBeGreaterThan(even.great);
    expect(even.great).toBeGreaterThan(poor.great);
    expect(good.disaster).toBeLessThan(even.disaster);
    expect(even.disaster).toBeLessThan(poor.disaster);
    // Tilted, never decided: the worst hand can still land great, the best still fail.
    expect(poor.great).toBeGreaterThan(0.05);
    expect(good.bad + good.disaster).toBeGreaterThan(0.15);
  });
});

describe('the roll', () => {
  it('is the same for the same seed, and stores what it was rolled from', () => {
    const s = stakes({ risk: 'risky', leansOn: 'money' });
    const a = rollOutcome(s, MIDDLE, 123456);
    expect(rollOutcome(s, MIDDLE, 123456)).toEqual(a);
    expect(a.seed).toBe(123456);
    expect(a.risk).toBe('risky');
    expect(TIERS).toContain(a.tier);
    expect(readRoll(JSON.parse(JSON.stringify(a)))).toEqual(a);
  });

  it('comes out as the odds say, over many seeds', () => {
    for (const risk of ['safe', 'some'] as const) {
      const s = stakes({ risk });
      const { share, longShots } = tally(s, MIDDLE);
      const odds = oddsFor(s, MIDDLE);
      for (const tier of TIERS) expect(Math.abs(share[tier] - odds[tier])).toBeLessThan(0.012);
      // Only a risky choice has a long shot.
      expect(longShots).toBe(0);
    }
  });

  it('gives a risky choice a small long shot at great, on top of its odds', () => {
    const s = stakes({ risk: 'risky' });
    const { share, longShots } = tally(s, MIDDLE);
    const odds = oddsFor(s, MIDDLE);
    expect(Math.abs(longShots - LONG_SHOT_CHANCE)).toBeLessThan(0.006);
    const expected = LONG_SHOT_CHANCE + (1 - LONG_SHOT_CHANCE) * odds.great;
    expect(Math.abs(share.great - expected)).toBeLessThan(0.012);
    // Even at rock bottom it comes up.
    const bottom = tally(s, {
      bars: { happiness: 0, health: 0, money: 0, reputation: 0 },
      closeness: null,
    });
    expect(bottom.longShots).toBeGreaterThan(0.03);
  });

  it('lands great more often for a good hand than a bad one, over many seeds', () => {
    const s = stakes({ risk: 'some', leansOn: 'health', usesGift: true });
    const good = tally(s, { ...MIDDLE, bars: { ...MIDDLE.bars, health: 90 } }, 20_000).share;
    const poor = tally(
      stakes({ risk: 'some', leansOn: 'health' }),
      {
        ...MIDDLE,
        bars: { ...MIDDLE.bars, health: 10 },
      },
      20_000
    ).share;
    expect(good.great).toBeGreaterThan(poor.great + 0.08);
    expect(poor.disaster).toBeGreaterThan(good.disaster + 0.03);
  });
});

describe('what is stored and what is sent', () => {
  it('reads stakes leniently: anything unreadable is an ordinary choice', () => {
    expect(readStakes(null)).toEqual(DEFAULT_STAKES);
    expect(readStakes({ risk: 'wild', leansOn: 'luck' })).toEqual(DEFAULT_STAKES);
    expect(
      readStakes({ risk: 'risky', leansOn: 'money', involves: 'abc', usesGift: true })
    ).toEqual({ risk: 'risky', leansOn: 'money', involves: 'abc', usesGift: true, romance: null });
  });

  it('reads no roll from anything that is not one', () => {
    expect(readRoll(null)).toBeNull();
    expect(readRoll({ tier: 'lucky', seed: 1 })).toBeNull();
  });

  it('names three tiers to the app: fine is ordinary, a disaster is bad', () => {
    expect(wireTier('great')).toBe('great');
    expect(wireTier('fine')).toBe('ordinary');
    expect(wireTier('bad')).toBe('bad');
    expect(wireTier('disaster')).toBe('bad');
  });
});

describe('a typed reply', () => {
  const bars = { happiness: 80, health: 80, money: 5, reputation: 80 };
  const offered = [
    {
      stakes: { risk: 'safe', leansOn: null, involves: null, usesGift: true, romance: null },
      closeness: null,
    },
    {
      stakes: { risk: 'risky', leansOn: 'money', involves: 'c1', usesGift: true, romance: null },
      closeness: 20,
    },
    {
      stakes: {
        risk: 'risky',
        leansOn: 'reputation',
        involves: null,
        usesGift: false,
        romance: null,
      },
      closeness: null,
    },
  ] as const;

  it('rolls at the risk of the riskiest choice offered, never the ordinary odds', () => {
    const typed = typedOdds(offered, bars);
    expect(typed.risk).toBe('risky');
    expect(typedOdds([offered[0]], bars).risk).toBe('safe');
    // Nothing offered that can be read: the riskiest there is.
    expect(typedOdds([], bars).risk).toBe('risky');
  });

  it('never gives better odds than the riskiest offered choice, and never the gift', () => {
    const typed = typedOdds(offered, bars).odds;
    for (const { stakes, closeness } of offered.filter((o) => o.stakes.risk === 'risky')) {
      const picked = oddsFor(stakes, { bars, closeness });
      const ungifted = oddsFor({ ...stakes, usesGift: false }, { bars, closeness });
      expect(typed.great).toBeLessThanOrEqual(ungifted.great + 1e-12);
      expect(typed.disaster).toBeGreaterThanOrEqual(ungifted.disaster - 1e-12);
      expect(typed.bad + typed.disaster).toBeGreaterThanOrEqual(
        ungifted.bad + ungifted.disaster - 1e-12
      );
      expect(typed.disaster).toBeGreaterThanOrEqual(
        Math.min(picked.disaster, ungifted.disaster) - 1e-12
      );
    }
    // And far from what an unmarked choice used to get.
    const ordinary = oddsFor(DEFAULT_STAKES, { bars, closeness: null });
    expect(typed.disaster).toBeGreaterThan(ordinary.disaster);
  });

  it('is rolled from a seed like any choice, and stored with the risk it was rolled at', () => {
    const a = rollTyped(offered, bars, 42);
    expect(rollTyped(offered, bars, 42)).toEqual(a);
    expect(a.risk).toBe('risky');
    const tiers = new Set(
      Array.from({ length: 400 }, (_, seed) => rollTyped(offered, bars, seed).tier)
    );
    expect(tiers).toEqual(new Set(TIERS));
  });
});

describe("a choice's romantic mark", () => {
  it('is read with the stakes, and is none when stakes were stored without it', () => {
    expect(
      readStakes({ risk: 'safe', leansOn: null, involves: null, usesGift: false }).romance
    ).toBeNull();
    expect(
      readStakes({ risk: 'safe', leansOn: null, involves: null, usesGift: false, romance: 'women' })
        .romance
    ).toBe('women');
    expect(DEFAULT_STAKES.romance).toBeNull();
  });
});
