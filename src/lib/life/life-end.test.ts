import { describe, expect, it } from 'vitest';
import { createRng } from './deal/rng';
import { CRISIS_AGAIN_AFTER, crisisDue, healthStillEmpty } from './guard';
import {
  DISASTERS_BEFORE_FATAL,
  FATAL_CHANCE,
  FINAL_AGE_MAX,
  FINAL_AGE_MIN,
  HEALTH_CRISES_TO_END,
  HEALTH_CRISIS_AGAIN_AFTER,
  disasterIsFatal,
  earlyEnd,
  healthCrisisRun,
  mayEndEarly,
  rollFinalAge,
  type LifeEndReason,
} from './life-end';
import { RISKS, TIERS, oddsAt, tiltOf } from './roll';
import { drawLife } from './deal/draw';
import { BARS } from './deal/types';
import { fitToTier } from './play';
import { LIFE_STAGES } from './stages';
import { TURNING_POINT_BY, TURNING_POINT_FROM } from './stage-end';
import { statCells } from './your-life';

describe('the age a life ends at', () => {
  it('is always between 78 and 95', () => {
    for (let seed = 1; seed <= 500; seed++) {
      for (const health of [0, 37, 100, -5, 400]) {
        const age = rollFinalAge(health, seed);
        expect(age).toBeGreaterThanOrEqual(FINAL_AGE_MIN);
        expect(age).toBeLessThanOrEqual(FINAL_AGE_MAX);
      }
    }
  });

  it('is the same for the same seed, and reaches both ends of the range', () => {
    expect(rollFinalAge(60, 42)).toBe(rollFinalAge(60, 42));
    const ages = new Set<number>();
    for (let seed = 1; seed <= 2000; seed++) {
      ages.add(rollFinalAge(0, seed));
      ages.add(rollFinalAge(100, seed));
    }
    expect(ages.has(FINAL_AGE_MIN)).toBe(true);
    expect(ages.has(FINAL_AGE_MAX)).toBe(true);
  });

  it('is weighted by health: the healthy outlive the sick on average, and never by rule', () => {
    const mean = (health: number) => {
      let sum = 0;
      for (let seed = 1; seed <= 2000; seed++) sum += rollFinalAge(health, seed);
      return sum / 2000;
    };
    expect(mean(100) - mean(0)).toBeGreaterThan(5);
    expect(mean(50)).toBeGreaterThan(mean(0));
    // Some character with no health left outlives some with all of it.
    let outlived = false;
    for (let a = 1; a <= 200 && !outlived; a++) {
      for (let b = 1; b <= 200 && !outlived; b++) {
        outlived = rollFinalAge(0, a) > rollFinalAge(100, b);
      }
    }
    expect(outlived).toBe(true);
  });
});

describe('ending early', () => {
  const adult = { age: 30, guest: false };
  const base = { ...adult, fatal: false, healthCrisisRun: 0, healthCells: 5 };

  it('has two causes and nothing else', () => {
    expect(earlyEnd(base)).toBeNull();
    expect(earlyEnd({ ...base, fatal: true })).toBe('accident');
    expect(earlyEnd({ ...base, healthCrisisRun: 2, healthCells: 0 })).toBe('health');
  });

  it('never ends a life before 18', () => {
    expect(mayEndEarly({ age: 17, guest: false })).toBe(false);
    expect(earlyEnd({ ...base, age: 17, fatal: true })).toBeNull();
    expect(earlyEnd({ ...base, age: 17, healthCrisisRun: 3, healthCells: 0 })).toBeNull();
    expect(earlyEnd({ ...base, age: 18, healthCrisisRun: 2, healthCells: 0 })).toBe('health');
  });

  it("never ends a guest's life", () => {
    expect(earlyEnd({ ...base, guest: true, fatal: true })).toBeNull();
    expect(earlyEnd({ ...base, guest: true, healthCrisisRun: 2, healthCells: 0 })).toBeNull();
  });

  it('needs a second health crisis in a row, with health still at zero after it', () => {
    expect(HEALTH_CRISES_TO_END).toBe(2);
    expect(earlyEnd({ ...base, healthCrisisRun: 1, healthCells: 0 })).toBeNull();
    expect(earlyEnd({ ...base, healthCrisisRun: 2, healthCells: 1 })).toBeNull();
  });

  it('counts health crises in a row, starting again when health recovers', () => {
    expect(healthCrisisRun({ healthDue: false, stillEmpty: true, lastRun: 1 })).toBe(0);
    expect(healthCrisisRun({ healthDue: true, stillEmpty: false, lastRun: 0 })).toBe(1);
    expect(healthCrisisRun({ healthDue: true, stillEmpty: true, lastRun: 1 })).toBe(2);
    expect(healthCrisisRun({ healthDue: true, stillEmpty: true, lastRun: 2 })).toBe(3);
    expect(healthCrisisRun({ healthDue: true, stillEmpty: false, lastRun: 2 })).toBe(1);
  });
});

/** An adult since the life's first situation: the health rules as they are from 18. */
const ADULT = 0;

describe('a health crisis, and how soon the second follows', () => {
  const empty = { happiness: 50, health: 0, money: 50, reputation: 50 };
  const back = { ...empty, health: 30 };

  it('comes back like any bar’s while the character is under 18: six situations, not two', () => {
    const first = crisisDue(empty, {}, 3, null);
    expect(first.due).toEqual(['health']);
    for (let order = 4; order < 3 + CRISIS_AGAIN_AFTER; order++) {
      expect(crisisDue(empty, first.announced, order, null).due).toEqual([]);
    }
    expect(crisisDue(empty, first.announced, 3 + CRISIS_AGAIN_AFTER, null).due).toEqual(['health']);
  });

  it('starts counting afresh at 18: the first adult situation is a first crisis', () => {
    // Announced at 17 (situation 10); the first situation at 18 is the 11th.
    const at18 = crisisDue(empty, { health: 10 }, 11, 11);
    expect(at18.due).toEqual(['health']);
    expect(at18.announced).toEqual({ health: 11 });
    // A crisis from before 18 is not the first of a run.
    expect(healthStillEmpty({ health: 10 }, 11)).toBe(false);
    expect(
      healthCrisisRun({
        healthDue: true,
        stillEmpty: healthStillEmpty({ health: 10 }, 11),
        lastRun: 1,
      })
    ).toBe(1);
    // From there, two situations to the next, which is the second in a row.
    expect(crisisDue(empty, at18.announced, 12, 11).due).toEqual([]);
    expect(crisisDue(empty, at18.announced, 13, 11).due).toEqual(['health']);
    expect(healthStillEmpty(at18.announced, 11)).toBe(true);
    // Under 18 a run still counts on (it can't end the life there).
    expect(healthStillEmpty({ health: 10 }, null)).toBe(true);
    expect(healthStillEmpty({}, 11)).toBe(false);
  });

  it('is the situation after health empties, and again two situations later if it is still empty', () => {
    expect(HEALTH_CRISIS_AGAIN_AFTER).toBe(2);
    const first = crisisDue(empty, {}, 10, ADULT);
    expect(first.due).toEqual(['health']);
    // The situation between them is an ordinary one: a chance to recover.
    expect(crisisDue(empty, first.announced, 11, ADULT).due).toEqual([]);
    const second = crisisDue(empty, first.announced, 12, ADULT);
    expect(second.due).toEqual(['health']);
    expect(healthCrisisRun({ healthDue: true, stillEmpty: true, lastRun: 1 })).toBe(2);
  });

  it('starts again from one when health came back between them', () => {
    const first = crisisDue(empty, {}, 10, ADULT);
    const recovered = crisisDue(back, first.announced, 11, ADULT);
    expect(recovered).toEqual({ due: [], announced: {} });
    const next = crisisDue(empty, recovered.announced, 12, ADULT);
    expect(next.due).toEqual(['health']);
    expect(
      healthCrisisRun({
        healthDue: true,
        stillEmpty: recovered.announced.health !== undefined,
        lastRun: 1,
      })
    ).toBe(1);
  });

  it("leaves every other bar's crisis as it was: once, and again six situations later", () => {
    const broke = { happiness: 50, health: 50, money: 0, reputation: 50 };
    const first = crisisDue(broke, {}, 10, ADULT);
    for (let order = 11; order < 10 + CRISIS_AGAIN_AFTER; order++) {
      expect(crisisDue(broke, first.announced, order, ADULT).due).toEqual([]);
    }
    expect(crisisDue(broke, first.announced, 10 + CRISIS_AGAIN_AFTER, ADULT).due).toEqual([
      'money',
    ]);
  });
});

describe("whether a disaster is fatal: the server's call", () => {
  const facts = {
    age: 30,
    guest: false,
    risk: 'risky',
    tier: 'disaster',
    typed: false,
    disastersBefore: 1,
    situation: { fork: false, turningPoint: false, healthCrisis: false, death: false },
  };
  /** How many of 2,000 seeds are fatal. */
  const fatal = (over: Partial<typeof facts>, chance?: number) => {
    let n = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      if (disasterIsFatal({ ...facts, ...over, seed }, chance)) n += 1;
    }
    return n;
  };

  it('happens at about its stated chance', () => {
    const share = fatal({}) / 2000;
    expect(share).toBeGreaterThan(FATAL_CHANCE * 0.6);
    expect(share).toBeLessThan(FATAL_CHANCE * 1.4);
    expect(fatal({}, 1)).toBe(2000);
  });

  it('is only for a risky choice that rolled a disaster', () => {
    expect(fatal({ risk: 'some' }, 1)).toBe(0);
    expect(fatal({ risk: 'safe' }, 1)).toBe(0);
    expect(fatal({ tier: 'bad' }, 1)).toBe(0);
  });

  it('is never for a reply the player typed, whatever it was rolled as', () => {
    expect(fatal({ typed: true }, 1)).toBe(0);
  });

  it('is never the first disaster of a life', () => {
    expect(DISASTERS_BEFORE_FATAL).toBe(1);
    expect(fatal({ disastersBefore: 0 }, 1)).toBe(0);
  });

  it('is never before 18 or for a guest', () => {
    expect(fatal({ age: 17 }, 1)).toBe(0);
    expect(fatal({ guest: true }, 1)).toBe(0);
  });

  it('is never on a fork, a turning point, a health crisis or a death: those are their own situations', () => {
    const plain = facts.situation;
    expect(fatal({ situation: { ...plain, fork: true } }, 1)).toBe(0);
    expect(fatal({ situation: { ...plain, turningPoint: true } }, 1)).toBe(0);
    expect(fatal({ situation: { ...plain, healthCrisis: true } }, 1)).toBe(0);
    expect(fatal({ situation: { ...plain, death: true } }, 1)).toBe(0);
    expect(fatal({ situation: plain }, 1)).toBe(2000);
  });

  it('says the same for the same roll', () => {
    for (let seed = 1; seed <= 100; seed++) {
      expect(disasterIsFatal({ ...facts, seed })).toBe(disasterIsFatal({ ...facts, seed }));
    }
  });
});

/**
 * A simulation of whole lives, to tune `FATAL_CHANCE` toward about one life
 * in five ending before old age. No model and no writer's judgement: every
 * rule that ends a life is the server's, and the ones here are the real ones
 * (`drawLife`'s starting bars, `tiltOf` and `oddsAt`, `fitToTier`,
 * `crisisDue`, `healthCrisisRun`, `disasterIsFatal`, `earlyEnd`).
 *
 * What is assumed is the play, and it is the plainest there is: every
 * situation offers the three risks and the player picks one at random; each
 * choice leans on one of the four bars at random (a health crisis's on
 * health); and the outcome moves the bars by the server's own default for
 * its tier when the writer moves nothing (`fitToTier` of no steps: a great
 * +3, a bad -2, a disaster -5 on the bar leaned on, an ordinary one nothing).
 * Real shares depend on how real players pick and how the writer moves bars.
 */
const NO_STEPS = { happiness: null, health: null, money: null, reputation: null };

/** How one simulated life ended, and whether an adult's health ever emptied in it. */
function simulateLife(seed: number, chance: number): { ended: LifeEndReason; emptied: boolean } {
  const rng = createRng(seed);
  const bars = { ...drawLife(seed).bars };
  let disasters = 0;
  let announced: Record<string, number> = {};
  let run = 0;
  let order = 0;
  let adultFrom: number | null = null;
  let emptied = false;
  for (const stage of LIFE_STAGES) {
    const situations = rng.int(TURNING_POINT_FROM, TURNING_POINT_BY);
    const years = (stage.toAge ?? 84) - stage.fromAge + 1;
    for (let n = 1; n <= situations; n++) {
      order += 1;
      const age = stage.fromAge + Math.floor(((n - 1) * years) / situations);
      if (age >= 18 && adultFrom === null) adultFrom = order;
      const stillEmpty = healthStillEmpty(announced, adultFrom);
      const crisis = crisisDue(bars, announced, order, adultFrom);
      const healthDue = crisis.due.includes('health');
      const thisRun = healthCrisisRun({ healthDue, stillEmpty, lastRun: run });
      announced = crisis.announced;
      if (healthDue) run = thisRun;
      if (healthDue && age >= 18) emptied = true;
      const risk = rng.pick(RISKS);
      const leansOn = healthDue ? 'health' : rng.pick(BARS);
      const tilt = tiltOf(
        { risk, leansOn, involves: null, usesGift: false, romance: null },
        { bars, closeness: null }
      );
      const odds = oddsAt(risk, tilt);
      const tier = rng.weighted(TIERS, (t) => odds[t]);
      const steps = fitToTier(NO_STEPS, tier, leansOn);
      for (const bar of BARS) bars[bar] = Math.max(0, Math.min(100, bars[bar] + steps[bar]));
      const fatal = disasterIsFatal(
        {
          age,
          guest: false,
          risk,
          tier,
          typed: false,
          disastersBefore: disasters,
          situation: { fork: false, turningPoint: false, healthCrisis: healthDue, death: false },
          seed: rng.int(0, 2 ** 31),
        },
        chance
      );
      if (tier === 'disaster') disasters += 1;
      const ended = earlyEnd({
        age,
        guest: false,
        fatal,
        healthCrisisRun: thisRun,
        healthCells: statCells(bars.health),
      });
      if (ended) return { ended, emptied };
    }
  }
  return { ended: 'old_age', emptied };
}

function shares(chance: number, lives = 4000) {
  const counts: Record<LifeEndReason, number> = { old_age: 0, health: 0, accident: 0 };
  let emptied = 0;
  for (let seed = 1; seed <= lives; seed++) {
    const life = simulateLife(seed, chance);
    counts[life.ended] += 1;
    if (life.emptied) emptied += 1;
  }
  return {
    old_age: counts.old_age / lives,
    health: counts.health / lives,
    accident: counts.accident / lives,
    /** Lives in which an adult's health emptied at all. */
    emptied: emptied / lives,
  };
}

describe('how many lives end early (a simulation)', () => {
  it('is about one in five at the chance set', () => {
    const share = shares(FATAL_CHANCE);
    const early = share.health + share.accident;
    // Reported, so the chance can be tuned against it.
    console.log(
      `life-end simulation: ${(early * 100).toFixed(1)}% end early ` +
        `(accident ${(share.accident * 100).toFixed(1)}%, health ${(share.health * 100).toFixed(1)}%; ` +
        `health emptied in ${(share.emptied * 100).toFixed(1)}% of lives), fatal chance ${FATAL_CHANCE}`
    );
    expect(early).toBeGreaterThan(0.17);
    expect(early).toBeLessThan(0.23);
  }, 120_000);

  it('ends by health most of the lives in which health empties and no accident comes first', () => {
    // With no accidents at all, every early end is health's.
    const share = shares(0);
    console.log(
      `life-end simulation, no accidents: health ${(share.health * 100).toFixed(1)}% of lives, ` +
        `emptied in ${(share.emptied * 100).toFixed(1)}%`
    );
    expect(share.accident).toBe(0);
    expect(share.emptied).toBeGreaterThan(0);
    // The rule is reachable as written: once an adult's health has emptied,
    // the second crisis comes two situations later and usually ends it.
    expect(share.health / share.emptied).toBeGreaterThan(0.5);
  }, 120_000);

  it('has no accidents at no chance, and more with more', () => {
    expect(shares(0, 1500).accident).toBe(0);
    expect(shares(0.4, 1500).accident).toBeGreaterThan(shares(0.1, 1500).accident);
  }, 120_000);
});
