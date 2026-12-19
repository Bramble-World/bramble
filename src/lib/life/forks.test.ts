import { describe, expect, it } from 'vitest';
import { FORKS_PER_STAGE, forkDue, forkSlots, forksUsed, readFork, tidyHint } from './forks';
import { STAGE_DECISIONS } from './play';

describe('when a big fork is due', () => {
  it('gives every stage two or three, spread over its situations, never the first', () => {
    for (let stage = 1; stage <= 6; stage++) {
      const slots = forkSlots(stage);
      expect(slots.length).toBe(FORKS_PER_STAGE[stage - 1]);
      expect(slots.length).toBeGreaterThanOrEqual(2);
      expect(slots.length).toBeLessThanOrEqual(3);
      expect(slots[0]).toBeGreaterThan(1);
      expect(slots.at(-1)!).toBeLessThan(STAGE_DECISIONS[stage - 1]);
      expect([...slots].sort((a, b) => a - b)).toEqual(slots);
      expect(new Set(slots).size).toBe(slots.length);
    }
    expect(forkSlots(1)).toEqual([4, 8]);
    expect(forkSlots(2)).toEqual([4, 8, 12]);
  });

  it('is due from its slot on, until it has been written, and never past the stage’s share', () => {
    expect(forkDue(1, 3, 0)).toBe(false);
    expect(forkDue(1, 4, 0)).toBe(true);
    // Not written at 4 (a crisis took the beat): still due.
    expect(forkDue(1, 6, 0)).toBe(true);
    // Written: the next waits for its own slot.
    expect(forkDue(1, 6, 1)).toBe(false);
    expect(forkDue(1, 8, 1)).toBe(true);
    // Both written: none however long the stage runs.
    expect(forkDue(1, 40, 2)).toBe(false);
    expect(forkDue(9, 5, 0)).toBe(false);
  });
});

describe('a hint', () => {
  it('is one short lowercase line in words', () => {
    expect(tidyHint('  Close to home,\n and cheap. ')).toBe('close to home, and cheap.');
    expect(tidyHint('')).toBeNull();
    expect(tidyHint(null)).toBeNull();
    expect(tidyHint('x'.repeat(200))).toBeNull();
  });

  it('never carries a number or odds', () => {
    expect(tidyHint('70% chance it works out')).toBeNull();
    expect(tidyHint('pays 40k a year')).toBeNull();
    expect(tidyHint('one in three make it')).toBeNull();
    expect(tidyHint('good odds')).toBeNull();
    expect(tidyHint('a long shot, but yours')).toBe('a long shot, but yours');
  });
});

describe('what counts as a fork', () => {
  const full = [
    { hint: 'close to home', fact: 'You went to Ohio State.' },
    { hint: 'far, and expensive', fact: 'you went to nyu' },
  ];
  it('is a beat the server said is due, the writer called a fork, with a hint and a fact on every option', () => {
    expect(readFork('fork', true, full)).toEqual({
      options: [
        { hint: 'close to home', fact: 'you went to ohio state.' },
        { hint: 'far, and expensive', fact: 'you went to nyu' },
      ],
      fault: null,
    });
  });
  it('is never the writer\u2019s call alone', () => {
    expect(readFork('fork', false, full)).toBeNull();
    expect(readFork('temptation', true, full)).toBeNull();
  });
  it('is still one when a hint can\u2019t be used: that option goes without, and the fault is named', () => {
    for (const hint of [null, '50/50', '70% chance it works out', 'x'.repeat(81), ' ']) {
      expect(readFork('fork', true, [full[0], { hint, fact: 'you stayed' }]), String(hint)).toEqual(
        {
          options: [
            { hint: 'close to home', fact: 'you went to ohio state.' },
            { hint: null, fact: 'you stayed' },
          ],
          fault: 'hint',
        }
      );
    }
  });
  it('is unusable without a fact on every option, or with fewer than two options', () => {
    expect(readFork('fork', true, [full[0], { hint: 'safe', fact: ' ' }])).toEqual({
      options: null,
      fault: 'options',
    });
    expect(readFork('fork', true, [full[0], { hint: '50/50', fact: null }])).toEqual({
      options: null,
      fault: 'options',
    });
    expect(readFork('fork', true, [full[0]])).toEqual({ options: null, fault: 'options' });
  });
});

describe('a fork\u2019s slot', () => {
  it('is used by a fork written, and by one given up on: neither is due again', () => {
    const beat = (kind: string | null, forkSpent = false) => ({ kind, forkSpent });
    expect(forksUsed([beat('temptation'), beat('luck'), beat(null)])).toBe(0);
    expect(forksUsed([beat('fork'), beat('temptation', true), beat('luck')])).toBe(2);
    const [first, second] = forkSlots(1);
    expect(forkDue(1, first, forksUsed([beat('temptation', true)]))).toBe(false);
    expect(forkDue(1, second, forksUsed([beat('temptation', true)]))).toBe(true);
  });
});
