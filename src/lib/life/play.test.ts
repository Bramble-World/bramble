import { describe, expect, it } from 'vitest';
import {
  FULL_BEATS,
  LINE_BEATS,
  MAX_LIFE_FACTS,
  STAGE_DECISIONS,
  addFacts,
  applyBarSteps,
  crisisBars,
  fitToTier,
  leastJumpMonths,
  lifeResult,
  readOutcome,
  shapeHistory,
  tidyLine,
  type LifeBeat,
} from './play';
import { LIFE_DECISIONS, LIFE_STAGES } from './stages';
import { MAX_STAT_STEP } from './your-life';

const steps = (
  s: Partial<Record<'happiness' | 'health' | 'money' | 'reputation', number | null>>
) => ({
  happiness: null,
  health: null,
  money: null,
  reputation: null,
  ...s,
});
const total = (s: Record<string, number>) => Object.values(s).reduce((a, b) => a + b, 0);

describe('the decisions in a life', () => {
  it('are shared out over the six stages, about twelve in the first', () => {
    expect(STAGE_DECISIONS).toHaveLength(LIFE_STAGES.length);
    expect(STAGE_DECISIONS.reduce((a, b) => a + b, 0)).toBe(LIFE_DECISIONS);
    expect(STAGE_DECISIONS[0]).toBe(12);
  });
});

describe('a stage that has had its share of situations', () => {
  it('asks nothing before then, and a real jump after', () => {
    expect(leastJumpMonths(1, 12)).toBe(0);
    expect(leastJumpMonths(1, 13)).toBeGreaterThan(0);
    expect(leastJumpMonths(3, 16)).toBe(0);
    expect(leastJumpMonths(3, 17)).toBeGreaterThanOrEqual(12);
  });
});

describe('fitting the steps to the tier rolled', () => {
  it('holds every step to five either way', () => {
    const fitted = fitToTier(steps({ happiness: 40, money: -30 }), 'fine', null);
    expect(Math.abs(fitted.happiness)).toBeLessThanOrEqual(MAX_STAT_STEP);
    expect(Math.abs(fitted.money)).toBeLessThanOrEqual(MAX_STAT_STEP);
    expect(fitToTier(steps({ health: 9 }), 'great', null).health).toBe(MAX_STAT_STEP);
  });

  it('keeps what the writer said when it already fits', () => {
    expect(fitToTier(steps({ happiness: 4, money: -1 }), 'great', null)).toEqual({
      happiness: 4,
      health: 0,
      money: -1,
      reputation: 0,
    });
    expect(fitToTier(steps({ health: -2, money: -1 }), 'bad', null)).toEqual({
      happiness: 0,
      health: -2,
      money: -1,
      reputation: 0,
    });
  });

  it('never lets a great roll come out behind, or a bad one ahead', () => {
    const great = fitToTier(steps({ happiness: -3, money: 1 }), 'great', 'money');
    expect(total(great)).toBeGreaterThan(0);
    expect(Object.values(great).every((v) => v >= 0)).toBe(true);
    const bad = fitToTier(steps({ happiness: 4, reputation: -1 }), 'bad', null);
    expect(total(bad)).toBeLessThan(0);
    expect(Object.values(bad).every((v) => v <= 0)).toBe(true);
  });

  it('moves the bar the choice leaned on when the writer moved nothing', () => {
    expect(fitToTier(steps({}), 'great', 'reputation').reputation).toBeGreaterThan(0);
    expect(fitToTier(steps({}), 'bad', 'health').health).toBeLessThan(0);
    expect(fitToTier(steps({}), 'bad', null).happiness).toBeLessThan(0);
  });

  it('makes a disaster cost something big', () => {
    const disaster = fitToTier(steps({ money: -1 }), 'disaster', 'money');
    expect(Math.min(...Object.values(disaster))).toBeLessThanOrEqual(-4);
    expect(total(disaster)).toBeLessThan(0);
  });

  it('keeps an ordinary outcome small', () => {
    const fine = fitToTier(steps({ happiness: 5, health: -5 }), 'fine', null);
    expect(Math.abs(fine.happiness)).toBeLessThanOrEqual(3);
    expect(Math.abs(fine.health)).toBeLessThanOrEqual(3);
  });
});

describe('moving the bars', () => {
  const bars = { happiness: 98, health: 2, money: 50, reputation: 50 };

  it('stays in 0 to 100 and says what really moved', () => {
    const { after, moved } = applyBarSteps(bars, {
      happiness: 5,
      health: -5,
      money: 3,
      reputation: 0,
    });
    expect(after).toEqual({ happiness: 100, health: 0, money: 53, reputation: 50 });
    expect(moved).toEqual({ happiness: 2, health: -2, money: 3, reputation: 0 });
  });

  it('calls a bar with no cells left a crisis', () => {
    expect(crisisBars(bars)).toEqual(['health']);
    expect(crisisBars({ ...bars, health: 40 })).toEqual([]);
  });
});

describe('what the app is told happened', () => {
  const people = new Map([['dana', { id: 'dana', name: 'Dana', isSelf: false }]]);
  const stored = {
    tier: 'disaster' as const,
    line: 'you got caught. everyone knows.',
    bars: [
      { bar: 'reputation' as const, delta: -5, reason: 'rumor' },
      { bar: 'happiness' as const, delta: -2, reason: null },
      { bar: 'money' as const, delta: 0, reason: null },
    ],
    people: [
      { personId: 'dana', moved: 'further' as const },
      { personId: 'gone', moved: 'closer' as const },
    ],
    empties: ['reputation' as const],
  };

  it('is directions and words, never a number', () => {
    const result = lifeResult(readOutcome(JSON.parse(JSON.stringify(stored)))!, people);
    expect(result).toEqual({
      tier: 'bad',
      line: 'you got caught. everyone knows.',
      bars: [
        { bar: 'reputation', moved: 'down', reason: 'rumor' },
        { bar: 'happiness', moved: 'down' },
      ],
      people: [{ person: { id: 'dana', name: 'Dana', isSelf: false }, moved: 'further' }],
      empties: ['reputation'],
    });
    expect(JSON.stringify(result)).not.toMatch(/\d/);
  });

  it('reads nothing from something that is not an outcome', () => {
    expect(readOutcome(null)).toBeNull();
    expect(readOutcome({ tier: 'amazing', line: 'x' })).toBeNull();
  });

  it('tidies the line: lowercase, short, one line', () => {
    expect(tidyLine('  You Got The Job.\nEveryone clapped. ')).toBe(
      'you got the job. everyone clapped.'
    );
    expect(tidyLine('x'.repeat(400))!.length).toBeLessThanOrEqual(140);
    expect(tidyLine('   ')).toBeNull();
  });
});

describe('the facts of a life', () => {
  it('adds new ones, lowercase, without repeating one already known', () => {
    const facts = addFacts(
      [{ text: 'you dropped out of band', age: 16 }],
      ['You dropped out of band', 'you kissed dana'],
      17
    );
    expect(facts).toEqual([
      { text: 'you dropped out of band', age: 16 },
      { text: 'you kissed dana', age: 17 },
    ]);
  });

  it('keeps no more than the cap, dropping the oldest', () => {
    let facts: ReturnType<typeof addFacts> = [];
    for (let i = 0; i < MAX_LIFE_FACTS + 30; i++)
      facts = addFacts(facts, [`you did thing ${i}`], 20);
    expect(facts).toHaveLength(MAX_LIFE_FACTS);
    expect(facts.at(-1)!.text).toBe(`you did thing ${MAX_LIFE_FACTS + 29}`);
  });
});

describe('what a situation is shown of the life so far', () => {
  const beat = (n: number, stage: number): LifeBeat => ({
    turnOrder: n,
    stage,
    age: 16 + stage,
    date: '2027-01-01',
    kind: 'temptation',
    headline: `headline ${n}`,
    narrative: `narrative ${n}`,
    texts: [],
    choices: ['a', 'b'],
    picked: 'a',
    typed: false,
    tier: 'fine',
    line: `line ${n}`,
  });

  it('shows the current stage in full up to a window, older beats of it as their lines, and earlier stages as summaries', () => {
    const beats = [
      ...Array.from({ length: 14 }, (_, i) => beat(i, 1)),
      ...Array.from({ length: FULL_BEATS + LINE_BEATS + 9 }, (_, i) => beat(14 + i, 2)),
    ];
    const shaped = shapeHistory(beats, 2, { '1': 'the summary of sixteen and seventeen.' });
    expect(shaped.recent).toHaveLength(FULL_BEATS);
    expect(shaped.recent.at(-1)!.turnOrder).toBe(beats.at(-1)!.turnOrder);
    expect(shaped.earlier).toHaveLength(LINE_BEATS);
    expect(shaped.summaries).toEqual([{ stage: 1, text: 'the summary of sixteen and seventeen.' }]);
  });

  it('stands in the last few lines for a stage whose summary is not written yet', () => {
    const beats = [...Array.from({ length: 14 }, (_, i) => beat(i, 1)), beat(14, 2)];
    const shaped = shapeHistory(beats, 2, {});
    expect(shaped.summaries).toHaveLength(1);
    expect(shaped.summaries[0].text).toContain('line 13');
    expect(shaped.summaries[0].text).not.toContain('line 0.');
    expect(shaped.summaries[0].text.length).toBeLessThanOrEqual(700);
  });
});
