import { describe, expect, it } from 'vitest';
import {
  applyDelta,
  backfillStepLimit,
  baselineFor,
  cleanText,
  clampStep,
  describeStanding,
  isEmptyChange,
  MAX_BACKFILL_STEP,
  MAX_NEW_FACTS,
  MAX_STEP,
  MAX_TEXT_CHARS,
  NEUTRAL,
  newFacts,
  relationshipKind,
  tidyFact,
} from './standing';

describe('baselineFor', () => {
  it('starts people from what they are to the player', () => {
    expect(baselineFor('crush')).toEqual({ closeness: 35, trust: 50, tension: 30 });
    expect(baselineFor('ex').tension).toBeGreaterThan(baselineFor('crush').tension);
    expect(baselineFor('best_friend').closeness).toBeGreaterThan(baselineFor('ex').closeness);
  });

  it('reads the loose wording templates use', () => {
    expect(baselineFor('your older sister')).toEqual(baselineFor('sibling'));
    expect(baselineFor('Your Ex')).toEqual(baselineFor('ex'));
    expect(baselineFor('college best friend')).toEqual(baselineFor('best_friend'));
    expect(baselineFor('my mom')).toEqual(baselineFor('parent'));
    expect(baselineFor('ex-boyfriend')).toEqual(baselineFor('ex'));
  });

  it('starts anyone else neutral', () => {
    expect(baselineFor(null)).toEqual(NEUTRAL);
    expect(baselineFor('the barista')).toEqual(NEUTRAL);
    expect(baselineFor('')).toEqual(NEUTRAL);
  });
});

describe('clampStep', () => {
  it('keeps a step whole and within the cap', () => {
    expect(clampStep(3)).toBe(3);
    expect(clampStep(25)).toBe(MAX_STEP);
    expect(clampStep(-40)).toBe(-MAX_STEP);
    expect(clampStep(2.6)).toBe(3);
  });

  it('treats nothing, or nonsense, as no movement', () => {
    expect(clampStep(null)).toBe(0);
    expect(clampStep(undefined)).toBe(0);
    expect(clampStep(Number.NaN)).toBe(0);
    expect(clampStep(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('applyDelta', () => {
  it('moves each scale by its clamped step', () => {
    const { after, moved } = applyDelta(
      { closeness: 50, trust: 50, tension: 50 },
      { closeness: 4, trust: -30, tension: 0 }
    );
    expect(after).toEqual({ closeness: 54, trust: 40, tension: 50 });
    expect(moved).toEqual({ closeness: 4, trust: -10, tension: 0 });
  });

  it('stops at the ends, and records only what really moved', () => {
    const { after, moved } = applyDelta(
      { closeness: 96, trust: 3, tension: 100 },
      { closeness: 10, trust: -10, tension: 5 }
    );
    expect(after).toEqual({ closeness: 100, trust: 0, tension: 100 });
    expect(moved).toEqual({ closeness: 4, trust: -3, tension: 0 });
  });

  it('never leaves the scale, whatever it is given', () => {
    for (const start of [0, 1, 50, 99, 100]) {
      for (const step of [-1000, -10, -1, 0, 1, 10, 1000]) {
        const { after, moved } = applyDelta(
          { closeness: start, trust: start, tension: start },
          { closeness: step, trust: step, tension: step }
        );
        expect(after.closeness).toBeGreaterThanOrEqual(0);
        expect(after.closeness).toBeLessThanOrEqual(100);
        expect(start + moved.closeness).toBe(after.closeness);
      }
    }
  });
});

describe("the backfill's steps", () => {
  it('may move a scale as far as the choices it read could have, live', () => {
    expect(backfillStepLimit(0)).toBe(0);
    expect(backfillStepLimit(1)).toBe(MAX_STEP);
    expect(backfillStepLimit(2)).toBe(2 * MAX_STEP);
  });

  it(`never further than ${MAX_BACKFILL_STEP}, however long the story`, () => {
    expect(backfillStepLimit(3)).toBe(MAX_BACKFILL_STEP);
    expect(backfillStepLimit(24)).toBe(MAX_BACKFILL_STEP);
    expect(backfillStepLimit(-2)).toBe(0);
  });

  it('clamps with that limit and keeps the scale whole', () => {
    expect(clampStep(25, backfillStepLimit(24))).toBe(25);
    expect(clampStep(80, backfillStepLimit(24))).toBe(MAX_BACKFILL_STEP);
    expect(clampStep(-15, backfillStepLimit(1))).toBe(-MAX_STEP);
    const { after, moved } = applyDelta(
      { closeness: 90, trust: 50, tension: 20 },
      { closeness: 25, trust: -40, tension: 7 },
      backfillStepLimit(5)
    );
    expect(after).toEqual({ closeness: 100, trust: 20, tension: 27 });
    expect(moved).toEqual({ closeness: 10, trust: -30, tension: 7 });
  });
});

describe('cleanText', () => {
  it('trims, collapses space and turns empty into null', () => {
    expect(cleanText('  still   a bit hurt \n')).toBe('still a bit hurt');
    expect(cleanText('   ')).toBeNull();
    expect(cleanText(null)).toBeNull();
  });

  it('caps what a runaway model writes', () => {
    const long = cleanText('a'.repeat(500))!;
    expect(long.length).toBe(MAX_TEXT_CHARS);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('newFacts', () => {
  it('drops what is already known, repeats and blanks, case-insensitively', () => {
    expect(
      newFacts(
        ['Knows you read the texts.', 'you read the texts', ' ', null],
        ['knows you read the texts']
      )
    ).toEqual([]);
    expect(newFacts(['knows about the party', 'Knows about the party'], [])).toEqual([
      'about the party',
    ]);
  });

  it('keeps at most a few per decision', () => {
    expect(newFacts(['a', 'b', 'c', 'd'], [])).toHaveLength(MAX_NEW_FACTS);
  });
});

describe('tidyFact', () => {
  it('drops the "knows" the prompt already shows, the capital and the full stop', () => {
    expect(tidyFact('Knows you still want to pursue buying the house.')).toBe(
      'you still want to pursue buying the house'
    );
    expect(tidyFact('She knows that you lied to her mom')).toBe('you lied to her mom');
    expect(tidyFact('You promised to call')).toBe('you promised to call');
  });

  it("keeps a name's capital, and turns nothing into null", () => {
    expect(tidyFact("Knows Jordan's secret is out")).toBe("Jordan's secret is out");
    expect(tidyFact('knows')).toBeNull();
    expect(tidyFact('  ')).toBeNull();
  });
});

describe('isEmptyChange', () => {
  const still = { closeness: 0, trust: 0, tension: 0 };
  it('is empty only with no movement and no words', () => {
    expect(isEmptyChange(still, { line: null, memory: null, facts: [] })).toBe(true);
    expect(isEmptyChange({ ...still, trust: 1 }, { line: null, memory: null, facts: [] })).toBe(
      false
    );
    expect(isEmptyChange(still, { line: 'warmer', memory: null, facts: [] })).toBe(false);
    expect(isEmptyChange(still, { line: null, memory: null, facts: ['knows'] })).toBe(false);
  });
});

describe('describeStanding', () => {
  it('reads in words, never the numbers a model would anchor on', () => {
    const words = describeStanding({ closeness: 85, trust: 15, tension: 50 });
    expect(words).toBe('closeness very high, trust very low, tension middling');
    expect(words).not.toMatch(/\d/);
  });
});

describe('relationshipKind', () => {
  it('reads the head noun, never a substring', () => {
    expect(relationshipKind('your boyfriend')).toBe('partner');
    expect(relationshipKind('my girlfriend')).toBe('partner');
    expect(relationshipKind('your wife')).toBe('partner');
    expect(relationshipKind('your partner')).toBe('partner');
    expect(relationshipKind('your lab partner, and your crush')).toBe('crush');
    expect(relationshipKind('your lab partner')).toBeNull();
    expect(relationshipKind('your best friend/roommate')).toBe('best_friend');
    expect(relationshipKind('your friend, your ex')).toBe('ex');
    expect(relationshipKind('your best friend since fourth grade')).toBe('best_friend');
    expect(relationshipKind('your friend in the group chat')).toBe('friend');
    expect(relationshipKind('your new coworker')).toBeNull();
    expect(relationshipKind('your manager')).toBe('boss');
  });

  it("never reads someone else's relation as the reader's", () => {
    expect(relationshipKind("your best friend's brother")).toBeNull();
    expect(relationshipKind("the new girl in kenzie's orbit")).toBeNull();
    expect(relationshipKind("your mom's boss")).toBeNull();
  });

  it('reads history first', () => {
    expect(relationshipKind('your ex-boyfriend')).toBe('ex');
    expect(relationshipKind('ex')).toBe('ex');
    expect(relationshipKind('your ex-friend')).toBe('ex');
  });
});
