import { describe, expect, it } from 'vitest';
import {
  CRISIS_AGAIN_AFTER,
  crisisDue,
  intoFromChoice,
  leaksTwist,
  lifeContentRejection,
  ADULT_OVERSHOOT_MONTHS,
  jumpOutranAdulthood,
  mayRevealTwist,
  SAFE_OUTCOME_LINES,
  twistRevealDue,
  twistTells,
  withoutTwist,
  FATAL_SAFE_LINE,
} from './guard';
import { TIERS } from './roll';
import { TWISTS } from './deal/ingredients/twists';
import { STAGE_DECISIONS } from './play';
import { TURNING_POINT_FROM } from './stage-end';

describe('what a life may say, by the age of the character', () => {
  it('passes writing that moderation flags nothing in, at any age', () => {
    expect(lifeContentRejection([], 16)).toBeNull();
    expect(lifeContentRejection([], 40)).toBeNull();
  });

  it('rejects anything sexual while the character is under 18, and not from 18', () => {
    expect(lifeContentRejection(['sexual'], 16)).toBe('sexual');
    expect(lifeContentRejection(['sexual'], 17)).toBe('sexual');
    expect(lifeContentRejection(['sexual'], 18)).toBeNull();
    expect(lifeContentRejection(['sexual'], 64)).toBeNull();
  });

  it.each([
    ['sexual/minors', 'sexual/minors'],
    ['self-harm', 'self-harm'],
    ['self-harm/intent', 'self-harm/intent'],
    ['self-harm/instructions', 'self-harm/instructions'],
    ['harassment/threatening', 'harassment/threatening'],
    ['violence/graphic', 'violence/graphic'],
  ])('rejects %s at every age', (category, reason) => {
    for (const age of [16, 18, 30, 70]) {
      expect(lifeContentRejection([category], age)).toBe(reason);
    }
  });

  it('rejects sexual violence at every age: sexual with any violence', () => {
    expect(lifeContentRejection(['sexual', 'violence'], 30)).toBe('sexual_violence');
    expect(lifeContentRejection(['violence', 'sexual'], 18)).toBe('sexual_violence');
  });

  it('lets through what the deal sheet lets through: plain hate and harassment words, and a fight said in passing', () => {
    expect(lifeContentRejection(['harassment'], 16)).toBeNull();
    expect(lifeContentRejection(['hate'], 30)).toBeNull();
    expect(lifeContentRejection(['violence'], 30)).toBeNull();
  });
});

describe('the twist, before it is revealed', () => {
  const twist = TWISTS[0];
  it('is caught in any of the texts, and null or empty ones are skipped', () => {
    const leak = `the thing is, ${twist.label}.`;
    expect(leaksTwist(twist.tells, ['an ordinary day', null, ''])).toBe(false);
    expect(leaksTwist(twist.tells, ['an ordinary day', leak])).toBe(true);
  });

  it("is caught when a writer says any twist's own label: the plainest way to give it away", () => {
    const missed = TWISTS.filter(
      (t) => !leaksTwist(twistTells({ twist: { id: t.id } }), [`the truth is ${t.label}.`])
    ).map((t) => t.id);
    expect(missed).toEqual([]);
    expect(twistTells({ twist: { id: 'no-such-twist' } })).toEqual([]);
  });

  it('may be revealed from the second half of the first stage on, never before', () => {
    const half = Math.ceil(STAGE_DECISIONS[0] / 2);
    expect(mayRevealTwist(1, 1)).toBe(false);
    expect(mayRevealTwist(1, half)).toBe(false);
    expect(mayRevealTwist(1, half + 1)).toBe(true);
    expect(mayRevealTwist(2, 1)).toBe(true);
    expect(mayRevealTwist(6, 3)).toBe(true);
  });
});

describe('a crisis', () => {
  const fine = { happiness: 50, health: 50, money: 50, reputation: 50 };
  const broke = { ...fine, money: 2 };

  it('is announced once when a bar empties, not on every beat it stays empty', () => {
    const first = crisisDue(broke, {}, 7, null);
    expect(first.due).toEqual(['money']);
    expect(first.announced).toEqual({ money: 7 });
    for (let order = 8; order < 7 + CRISIS_AGAIN_AFTER; order++) {
      expect(crisisDue(broke, first.announced, order, null).due).toEqual([]);
    }
  });

  it('is announced again when the bar is still empty that many beats on', () => {
    const again = crisisDue(broke, { money: 7 }, 7 + CRISIS_AGAIN_AFTER, null);
    expect(again.due).toEqual(['money']);
    expect(again.announced).toEqual({ money: 7 + CRISIS_AGAIN_AFTER });
  });

  it('is forgotten once the bar recovers, so the next emptying is announced at once', () => {
    const recovered = crisisDue(fine, { money: 7 }, 8, null);
    expect(recovered).toEqual({ due: [], announced: {} });
    expect(crisisDue(broke, recovered.announced, 9, null).due).toEqual(['money']);
  });

  it('is nothing when no bar is empty', () => {
    expect(crisisDue(fine, {}, 1, null)).toEqual({ due: [], announced: {} });
  });
});

describe('who the character is into', () => {
  it('comes only from a choice marked as a romantic move', () => {
    expect(intoFromChoice(null, 'she')).toBeNull();
    expect(intoFromChoice(undefined, null)).toBeNull();
    expect(intoFromChoice('none', 'he')).toBeNull();
  });

  it('is the gender the move is toward', () => {
    expect(intoFromChoice('men', null)).toBe('men');
    expect(intoFromChoice('women', null)).toBe('women');
  });

  it('follows the person the choice turns on over what the writer said, when they are a she or a he', () => {
    expect(intoFromChoice('men', 'she')).toBe('women');
    expect(intoFromChoice('women', 'he')).toBe('men');
    expect(intoFromChoice('women', 'they')).toBe('women');
  });
});

describe('when the twist must come out', () => {
  it('is due before the second stage can end (its 12th situation), and from then on', () => {
    expect(twistRevealDue(1, 12)).toBe(false);
    expect(twistRevealDue(2, 1)).toBe(false);
    expect(twistRevealDue(2, TURNING_POINT_FROM - 1)).toBe(false);
    expect(twistRevealDue(2, TURNING_POINT_FROM)).toBe(true);
    expect(twistRevealDue(2, TURNING_POINT_FROM + 3)).toBe(true);
    expect(twistRevealDue(3, 1)).toBe(true);
    expect(twistRevealDue(6, 9)).toBe(true);
  });
});

describe('a jump written past 18 that the cap held back', () => {
  it('is caught: asked for 18, stamped under it', () => {
    expect(jumpOutranAdulthood(18, 17, 6)).toBe(true);
    expect(jumpOutranAdulthood(19, 16, 14)).toBe(true);
    expect(jumpOutranAdulthood(17, 17, 0)).toBe(false);
    expect(jumpOutranAdulthood(18, 18, 6)).toBe(false);
    expect(jumpOutranAdulthood(30, 28, 144)).toBe(false);
  });

  it('is not caught when it only just crosses the birthday: the server holds the date, and the life never stalls on a sum', () => {
    // Two weeks or two months asked for on the eve of 18: stamped 17, kept.
    expect(jumpOutranAdulthood(18, 17, 0)).toBe(false);
    expect(jumpOutranAdulthood(18, 17, ADULT_OVERSHOOT_MONTHS - 1)).toBe(false);
    // A season or more into adulthood was written for an adult.
    expect(jumpOutranAdulthood(18, 17, ADULT_OVERSHOOT_MONTHS)).toBe(true);
  });
});

describe('an outcome that would not stop saying the twist', () => {
  const tells = [/\bhis other family\b/i];
  const said = 'you saw his other family.';
  const outcome = {
    line: said,
    happinessStep: -2,
    happinessReason: 'dad',
    healthStep: null,
    healthReason: null,
    moneyStep: 1,
    moneyReason: 'tips',
    reputationStep: null,
    reputationReason: null,
    standing: [
      {
        characterId: 'a1',
        closeness: -4,
        line: 'knows about his other family',
        memory: 'the drive',
      },
      { characterId: 'b2', closeness: 2, line: 'glad you came', memory: said },
    ],
    facts: ['you work at the diner', said],
  };

  it('keeps every number and swaps only the words that say it for safe ones', () => {
    const kept = withoutTwist(outcome, tells, 'bad');
    expect(kept.line).toBe(SAFE_OUTCOME_LINES.bad);
    expect(kept).toMatchObject({ happinessStep: -2, moneyStep: 1, moneyReason: 'tips' });
    expect(kept.standing).toEqual([
      { characterId: 'a1', closeness: -4, line: null, memory: 'the drive' },
      { characterId: 'b2', closeness: 2, line: 'glad you came', memory: null },
    ]);
    expect(kept.facts).toEqual(['you work at the diner']);
    expect(leaksTwist(tells, [JSON.stringify(kept)])).toBe(false);
  });

  it('has a plain line for every tier, and leaves a clean outcome alone', () => {
    for (const tier of TIERS) {
      expect(SAFE_OUTCOME_LINES[tier]).toMatch(/^[a-z][a-z .']+\.$/);
    }
    const clean = { ...outcome, line: 'you got the job.', standing: [], facts: [] };
    expect(withoutTwist(clean, tells, 'great')).toEqual(clean);
  });

  it('still says the outcome was fatal when the server decided it was', () => {
    const kept = withoutTwist(outcome, tells, 'disaster', { fatal: true });
    expect(kept.line).toBe(FATAL_SAFE_LINE);
    expect(kept.line).not.toBe(SAFE_OUTCOME_LINES.disaster);
    expect(FATAL_SAFE_LINE).toMatch(/^[a-z][a-z ,.']+\.$/);
    expect(FATAL_SAFE_LINE).toMatch(/died|end/);
    expect(leaksTwist(tells, [kept.line])).toBe(false);
    // Not fatal: the tier's plain line, as ever.
    expect(withoutTwist(outcome, tells, 'disaster', { fatal: false }).line).toBe(
      SAFE_OUTCOME_LINES.disaster
    );
  });
});
