import { describe, expect, it } from 'vitest';
import {
  ENDING_CANDIDATES,
  ENDING_LIMITS,
  agesLived,
  closestOf,
  endingCandidates,
  endingChoices,
  readLifeEnd,
  readLifeEnding,
  tidyEndingLine,
  type EndingPerson,
} from './ending';
import type { RecapBeat } from './stage-end';

const beat = (n: number, over: Partial<RecapBeat> = {}): RecapBeat => ({
  turnId: `t${n}`,
  age: 16 + n,
  label: `choice ${n}`,
  line: `outcome ${n}`,
  tier: 'fine',
  fork: false,
  steps: { happiness: 1 },
  ...over,
});
const person = (name: string, closeness: number, died = false): EndingPerson => ({
  personId: name,
  name,
  relationship: 'friend',
  closeness,
  died,
});

describe('who was closest at the end', () => {
  it('is the closest of the living, however close someone who died was', () => {
    const closest = closestOf([person('ana', 95, true), person('bo', 40), person('cy', 60)]);
    expect(closest).toMatchObject({ name: 'cy', died: false });
  });

  it('is the closest of the dead when nobody is left, and nobody when there was nobody', () => {
    expect(closestOf([person('ana', 30, true), person('bo', 70, true)])).toMatchObject({
      name: 'bo',
      died: true,
    });
    expect(closestOf([])).toBeNull();
  });

  it('breaks a tie the same way every time', () => {
    const people = [person('zed', 50), person('abe', 50)];
    expect(closestOf(people)?.name).toBe('abe');
    expect(closestOf([...people].reverse())?.name).toBe('abe');
  });
});

describe('the three choices that mattered', () => {
  const beats = Array.from({ length: 20 }, (_, i) => beat(i + 1));

  it('offers the writer at most fourteen, in the order they were made', () => {
    const candidates = endingCandidates(beats);
    expect(candidates).toHaveLength(ENDING_CANDIDATES);
    expect(candidates.map((c) => c.age)).toEqual(
      [...candidates.map((c) => c.age)].sort((a, b) => a - b)
    );
  });

  it("keeps the writer's three, each once, in the order made", () => {
    const candidates = endingCandidates(beats);
    const { choices, fellBack } = endingChoices([9, 2, 9, 5, 1], candidates, beats);
    expect(fellBack).toBe(false);
    expect(choices).toEqual([candidates[1], candidates[4], candidates[8]]);
  });

  it('falls back to the three that mattered most when the writer picked none that exist', () => {
    const weighted = [
      beat(1),
      beat(2, { fork: true }),
      beat(3),
      beat(4, { tier: 'disaster' }),
      beat(5, { tier: 'great' }),
    ];
    const candidates = endingCandidates(weighted);
    for (const picked of [[], [0], [99, -3]]) {
      const { choices, fellBack } = endingChoices(picked, candidates, weighted);
      expect(fellBack).toBe(true);
      expect(choices.map((c) => c.turnId)).toEqual(['t2', 't4', 't5']);
    }
  });

  it('never offers a choice with nothing to show for it', () => {
    const candidates = endingCandidates([
      beat(1, { label: null }),
      beat(2, { line: null }),
      beat(3),
    ]);
    expect(candidates.map((c) => c.turnId)).toEqual(['t3']);
  });
});

describe('what is stored', () => {
  const end = {
    reason: 'old_age',
    phrase: 'died of old age',
    age: 84,
    stage: 6,
    date: '2094-03-02',
    bars: { health: 20, happiness: 60, money: 55, reputation: 70 },
  };

  it('reads an end and an ending back, and nothing from anything else', () => {
    expect(readLifeEnd(end)).toEqual(end);
    expect(readLifeEnd({ ...end, reason: 'boredom' })).toBeNull();
    expect(readLifeEnd(null)).toBeNull();
    expect(readLifeEnding({ title: 'a life' })).toBeNull();
    expect(readLifeEnding(null)).toBeNull();
  });

  it('says the ages lived, and keeps a line only when it fits', () => {
    expect(agesLived(84)).toBe('16–84');
    expect(tidyEndingLine('  a  quiet   life. ', ENDING_LIMITS.title)).toBe('a quiet life.');
    expect(tidyEndingLine('x'.repeat(ENDING_LIMITS.title + 1), ENDING_LIMITS.title)).toBeNull();
    expect(tidyEndingLine('   ', ENDING_LIMITS.title)).toBeNull();
    expect(tidyEndingLine(null, ENDING_LIMITS.title)).toBeNull();
  });
});
