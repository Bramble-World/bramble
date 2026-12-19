import { describe, expect, it } from 'vitest';
import {
  LIFE_KINDS,
  MAX_LIFE_FACTS,
  addFacts,
  addForkFact,
  lifeResult,
  readFacts,
  readOutcome,
  withBankStep,
  type LifeFact,
} from './play';
import { withoutTwist } from './guard';

describe('a fork’s pick is a permanent fact', () => {
  it('is a kind the life has', () => {
    expect(LIFE_KINDS).toContain('fork');
  });

  it('is kept, marked, and read back', () => {
    const facts = addForkFact(
      [{ text: 'you moved out', age: 18 }],
      ' You went to Ohio State. ',
      18
    );
    expect(facts).toEqual([
      { text: 'you moved out', age: 18 },
      { text: 'you went to ohio state.', age: 18, fork: true },
    ]);
    expect(readFacts(JSON.parse(JSON.stringify(facts)))).toEqual(facts);
    // The same pick recorded twice is one fact.
    expect(addForkFact(facts, 'you went to ohio state.', 18)).toEqual(facts);
    expect(addForkFact(facts, '  ', 18)).toEqual(facts);
  });

  it('is never pushed out by later facts, however many', () => {
    let facts: LifeFact[] = addForkFact([], 'you went to ohio state.', 18);
    for (let i = 0; i < MAX_LIFE_FACTS + 20; i++)
      facts = addFacts(facts, [`you did thing ${i}`], 20);
    expect(facts[0]).toEqual({ text: 'you went to ohio state.', age: 18, fork: true });
    expect(facts.filter((fact) => !fact.fork)).toHaveLength(MAX_LIFE_FACTS);
    expect(facts.at(-1)!.text).toBe(`you did thing ${MAX_LIFE_FACTS + 19}`);
  });
});

describe('a bank beat decides the money step', () => {
  const none = { happiness: 0, health: 0, money: 0, reputation: 0 };
  it('puts the bank’s step in place of the outcome’s', () => {
    expect(withBankStep({ ...none, money: 3, happiness: 2 }, 'fine', null, -2)).toEqual({
      ...none,
      money: -2,
      happiness: 2,
    });
  });
  it('still agrees with the roll: a great outcome is never left behind, a bad one never ahead', () => {
    const great = withBankStep({ ...none, money: 3 }, 'great', 'money', -1);
    expect(great.money).toBe(-1);
    expect(great.happiness + great.health + great.money + great.reputation).toBeGreaterThan(0);
    const bad = withBankStep({ ...none, money: -2 }, 'bad', null, 2);
    expect(bad.money).toBe(2);
    expect(bad.happiness + bad.health + bad.money + bad.reputation).toBeLessThan(0);
    const disaster = withBankStep({ ...none, reputation: -5 }, 'disaster', 'reputation', 1);
    expect(disaster.reputation + disaster.money).toBeLessThan(0);
    // Whatever the bank moved, however big: every tier still holds.
    for (const bank of [-5, -3, -1, 1, 3, 5]) {
      for (const leansOn of [null, 'money', 'health'] as const) {
        const sum = (b: typeof none) => b.happiness + b.health + b.money + b.reputation;
        const up = withBankStep({ ...none, health: -3 }, 'great', leansOn, bank);
        expect(up.money).toBe(bank);
        expect(sum(up)).toBeGreaterThan(0);
        const down = withBankStep({ ...none, health: 3 }, 'disaster', leansOn, bank);
        expect(down.money).toBe(bank);
        expect(sum(down)).toBeLessThan(0);
        for (const bar of ['happiness', 'health', 'reputation'] as const) {
          expect(Math.abs(up[bar])).toBeLessThanOrEqual(5);
          expect(Math.abs(down[bar])).toBeLessThanOrEqual(5);
        }
      }
    }
  });
});

describe('an outcome that brought someone in', () => {
  const people = new Map([['carla', { id: 'carla', name: 'Carla', isSelf: false }]]);
  const stored = {
    tier: 'fine',
    line: 'you took the job.',
    bars: [{ bar: 'money', delta: 2, reason: 'wages' }],
    people: [],
    empties: [],
    joined: [{ personId: 'carla', relationship: 'boss' }],
    moneyCents: 30_000,
  };
  it('tells the app who joined and what they are, and never the money', () => {
    const result = lifeResult(readOutcome(JSON.parse(JSON.stringify(stored)))!, people);
    expect(result.joined).toEqual([
      { person: { id: 'carla', name: 'Carla', isSelf: false }, relationship: 'boss' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/\d/);
  });
  it('says money went down whenever a debit was written, even with the bar already empty', () => {
    const owed = {
      ...stored,
      joined: [],
      // The bar had nowhere to go; the account was still debited.
      bars: [{ bar: 'money', delta: 0, reason: 'rent' }],
      moneyCents: -4_500,
    };
    expect(lifeResult(readOutcome(owed)!, people).bars).toEqual([
      { bar: 'money', moved: 'down', reason: 'rent' },
    ]);
    // No reason kept: still said.
    expect(lifeResult(readOutcome({ ...owed, bars: [] })!, people).bars).toEqual([
      { bar: 'money', moved: 'down' },
    ]);
    // Nothing debited: nothing said.
    expect(lifeResult(readOutcome({ ...owed, moneyCents: null })!, people).bars).toEqual([]);
    // A bar that did move is said once.
    expect(
      lifeResult(
        readOutcome({ ...owed, bars: [{ bar: 'money', delta: -2, reason: 'rent' }] })!,
        people
      ).bars
    ).toEqual([{ bar: 'money', moved: 'down', reason: 'rent' }]);
  });
  it('reads an outcome stored before anyone could join', () => {
    const old: Record<string, unknown> = { ...stored };
    delete old.joined;
    delete old.moneyCents;
    const outcome = readOutcome(old)!;
    expect(outcome.joined).toEqual([]);
    expect(outcome.moneyCents).toBeNull();
    expect(lifeResult(outcome, people)).not.toHaveProperty('joined');
  });
});

describe('the guard and the new fields', () => {
  it('makes a joiner’s description safe when it says the twist', () => {
    const tells = [/\bhis other family\b/i];
    const made = withoutTwist(
      {
        line: 'you met someone.',
        happinessReason: null,
        healthReason: null,
        moneyReason: null,
        reputationReason: null,
        standing: [],
        facts: [],
        newPeople: [
          { name: 'Ines', description: 'She is from his other family.' },
          { name: 'Theo', description: 'A neighbour.' },
        ],
      },
      tells,
      'fine'
    );
    expect(made.newPeople).toEqual([
      { name: 'Ines', description: null },
      { name: 'Theo', description: 'A neighbour.' },
    ]);
  });
});

describe('someone whose name or what they are says the twist does not join', () => {
  it('drops that joiner from the outcome, and keeps the others', () => {
    const tells = [/other family/i];
    const made = withoutTwist(
      {
        line: 'ok',
        happinessReason: null,
        healthReason: null,
        moneyReason: null,
        reputationReason: null,
        standing: [],
        facts: [],
        newPeople: [
          { name: 'Ines', relationship: 'sister from his other family', description: 'New here.' },
          { name: 'Other Family Dan', relationship: 'neighbour', description: null },
          { name: 'Theo', relationship: 'neighbour', description: 'From the other family.' },
        ],
      },
      tells,
      'fine'
    );
    expect(made.newPeople).toEqual([
      { name: 'Theo', relationship: 'neighbour', description: null },
    ]);
  });
});

describe('every tier’s rules hold on a bank beat', () => {
  const none = { happiness: 0, health: 0, money: 0, reputation: 0 };
  const sum = (b: typeof none) => b.happiness + b.health + b.money + b.reputation;
  const written = [
    none,
    { ...none, health: -2 },
    { ...none, health: 2 },
    { ...none, happiness: 5, reputation: 5, health: 5 },
    { ...none, happiness: -5, reputation: -5, health: -5 },
    { ...none, money: 5, happiness: 1 },
  ];
  const tiers = ['great', 'fine', 'bad', 'disaster'] as const;
  const cases = tiers.flatMap((tier) =>
    (['in', 'out'] as const).map((way) => [tier, way] as const)
  );

  it.each(cases)('%s, money %s', (tier, way) => {
    for (const size of [1, 3, 5]) {
      const bank = way === 'in' ? size : -size;
      for (const steps of written) {
        for (const leansOn of [null, 'money', 'health', 'reputation'] as const) {
          const out = withBankStep(steps, tier, leansOn, bank);
          const where = JSON.stringify({ steps, leansOn, bank, out });
          // The money goes the bank's way, never more than the tier allows.
          expect(Math.sign(out.money), where).toBe(Math.sign(bank));
          expect(Math.abs(out.money), where).toBe(Math.min(size, tier === 'fine' ? 3 : 5));
          for (const bar of ['happiness', 'health', 'money', 'reputation'] as const) {
            expect(Math.abs(out[bar]), where).toBeLessThanOrEqual(tier === 'fine' ? 3 : 5);
          }
          if (tier === 'great') expect(sum(out), where).toBeGreaterThan(0);
          if (tier === 'bad' || tier === 'disaster') expect(sum(out), where).toBeLessThan(0);
          // A disaster costs something big, whatever the bank brought in.
          if (tier === 'disaster') {
            expect(
              Math.min(out.happiness, out.health, out.money, out.reputation),
              where
            ).toBeLessThanOrEqual(-4);
          }
        }
      }
    }
  });
});
