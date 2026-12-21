import { describe, expect, it } from 'vitest';
import {
  ENDING_CANDIDATES,
  ENDING_LIMITS,
  closestOf,
  endingCandidates,
  endingChoices,
  readLifeEnd,
  readLifeEnding,
  heldLine,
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

  it('offers the writer at most fourteen: the ones that mattered most, in the order they were made', () => {
    // Twenty choices, the ones that mattered scattered among them out of order.
    const mixed = beats.map((b, i) =>
      [3, 17].includes(i + 1)
        ? { ...b, fork: true }
        : [19, 6].includes(i + 1)
          ? { ...b, tier: 'disaster' as const }
          : [11].includes(i + 1)
            ? { ...b, tier: 'great' as const }
            : b
    );
    const candidates = endingCandidates(mixed);
    expect(candidates).toHaveLength(ENDING_CANDIDATES);
    // In the order made, not the order they were ranked in.
    const order = candidates.map((c) => Number(c.turnId.slice(1)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The ones that mattered are all kept, late ones too; plain ones are what is left out.
    for (const n of [3, 6, 11, 17, 19]) expect(order).toContain(n);
    const left = mixed.filter((b) => !order.includes(Number(b.turnId.slice(1))));
    expect(left).toHaveLength(mixed.length - ENDING_CANDIDATES);
    for (const b of left) expect(b).toMatchObject({ fork: false, tier: 'fine' });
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

  const ending = {
    title: 'a quiet life',
    summary: 'You stayed. You were loved. It was enough.',
    ambition: { label: 'see the world', met: false, line: 'you never left the county.' },
    keyChoices: [{ turnId: 't2', label: 'stay', line: 'you stayed.', age: 18 }],
    closest: { personId: 'p1', name: 'Ana', relationship: 'sister', died: true },
    cause: 'in your sleep, at 84',
    line: 'you stayed, and it was enough.',
  };

  it('reads an end and an ending back, and nothing from anything else', () => {
    expect(readLifeEnd(end)).toEqual(end);
    expect(readLifeEnd({ ...end, reason: 'boredom' })).toBeNull();
    expect(readLifeEnd(null)).toBeNull();
    expect(readLifeEnding(ending)).toEqual(ending);
    // Nobody close at the end is a page too.
    expect(readLifeEnding({ ...ending, closest: null })).toEqual({ ...ending, closest: null });
    expect(readLifeEnding({ title: 'a life' })).toBeNull();
    expect(readLifeEnding({ ...ending, keyChoices: [{ turnId: 't2' }] })).toBeNull();
    expect(readLifeEnding(null)).toBeNull();
  });

  it('holds a line of the page to its length: tidied, cut and never thrown away, with a fallback for none', () => {
    expect(heldLine('  a  quiet   life. ', ENDING_LIMITS.title, 'x')).toBe('a quiet life.');
    const long = heldLine('word '.repeat(40), ENDING_LIMITS.title, 'x');
    expect(long.length).toBeLessThanOrEqual(ENDING_LIMITS.title);
    expect(long).toBe('word '.repeat(40).trim().slice(0, ENDING_LIMITS.title).trimEnd());
    expect(heldLine('   ', ENDING_LIMITS.title, 'the sheet title')).toBe('the sheet title');
  });
});
