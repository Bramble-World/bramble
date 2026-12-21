import { describe, expect, it } from 'vitest';
import { createRng } from './deal/rng';
import { CRISIS_AGAIN_AFTER } from './guard';
import {
  DISASTERS_BEFORE_FATAL,
  FATAL_PERMIT_CHANCE,
  FINAL_AGE_MAX,
  FINAL_AGE_MIN,
  HEALTH_CRISES_TO_END,
  earlyEnd,
  fatalPermitted,
  healthCrisisRun,
  mayEndEarly,
  rollFinalAge,
  type LifeEndReason,
} from './life-end';
import { RISKS, TIERS, oddsAt, type Tier } from './roll';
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
  const base = {
    ...adult,
    markedFatal: false,
    fatalPermitted: false,
    healthCrisisRun: 0,
    healthCells: 5,
  };

  it('has two causes and nothing else', () => {
    expect(earlyEnd(base)).toBeNull();
    expect(earlyEnd({ ...base, markedFatal: true, fatalPermitted: true })).toBe('accident');
    expect(earlyEnd({ ...base, healthCrisisRun: 2, healthCells: 0 })).toBe('health');
  });

  it('never ends a life before 18', () => {
    expect(mayEndEarly({ age: 17, guest: false })).toBe(false);
    expect(earlyEnd({ ...base, age: 17, markedFatal: true, fatalPermitted: true })).toBeNull();
    expect(earlyEnd({ ...base, age: 17, healthCrisisRun: 3, healthCells: 0 })).toBeNull();
    expect(earlyEnd({ ...base, age: 18, healthCrisisRun: 2, healthCells: 0 })).toBe('health');
  });

  it("never ends a guest's life", () => {
    expect(earlyEnd({ ...base, guest: true, markedFatal: true, fatalPermitted: true })).toBeNull();
    expect(earlyEnd({ ...base, guest: true, healthCrisisRun: 2, healthCells: 0 })).toBeNull();
  });

  it("ignores the writer's fatal mark without the server's permit", () => {
    expect(earlyEnd({ ...base, markedFatal: true, fatalPermitted: false })).toBeNull();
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

describe('the fatal permit', () => {
  const facts = { age: 30, guest: false, risk: 'risky', tier: 'disaster', disastersBefore: 1 };
  /** How many of 2,000 seeds are permitted. */
  const permitted = (over: Partial<typeof facts>, chance?: number) => {
    let n = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      if (fatalPermitted({ ...facts, ...over, seed }, chance)) n += 1;
    }
    return n;
  };

  it('is given at about its stated chance', () => {
    const share = permitted({}) / 2000;
    expect(share).toBeGreaterThan(FATAL_PERMIT_CHANCE * 0.6);
    expect(share).toBeLessThan(FATAL_PERMIT_CHANCE * 1.4);
    expect(permitted({}, 1)).toBe(2000);
  });

  it('is only for a risky choice that rolled a disaster', () => {
    expect(permitted({ risk: 'some' }, 1)).toBe(0);
    expect(permitted({ risk: 'safe' }, 1)).toBe(0);
    expect(permitted({ tier: 'bad' }, 1)).toBe(0);
  });

  it('is never given on the first disaster of a life', () => {
    expect(DISASTERS_BEFORE_FATAL).toBe(1);
    expect(permitted({ disastersBefore: 0 }, 1)).toBe(0);
  });

  it('is never given before 18 or to a guest', () => {
    expect(permitted({ age: 17 }, 1)).toBe(0);
    expect(permitted({ guest: true }, 1)).toBe(0);
  });

  it('says the same for the same roll', () => {
    for (let seed = 1; seed <= 100; seed++) {
      expect(fatalPermitted({ ...facts, seed })).toBe(fatalPermitted({ ...facts, seed }));
    }
  });
});

/**
 * A simulation of whole lives over the roll and the rules, to tune the rates
 * toward about one life in five ending before old age. No model: the writer
 * is a coin that marks a permitted disaster fatal at `WRITER_FATAL_RATE`, the
 * player picks a risk at random with nothing tilting the odds, and health
 * moves by a simple step per tier (`HEALTH_STEPS`), a crisis's own outcome
 * included. The real shares depend on how real writers and players behave.
 */
const WRITER_FATAL_RATE = 0.5;
/** How far health moves on an outcome of each tier, when the outcome touches health at all. */
const HEALTH_STEPS: Record<Tier, number> = { great: 3, fine: 1, bad: -2, disaster: -5 };
/** The share of outcomes that touch health. */
const TOUCHES_HEALTH = 0.3;

function simulateLife(seed: number, permitChance: number): LifeEndReason {
  const rng = createRng(seed);
  let health = rng.int(30, 70);
  let disasters = 0;
  let crisisAt: number | null = null;
  let run = 0;
  let order = 0;
  for (const stage of LIFE_STAGES) {
    const situations = rng.int(TURNING_POINT_FROM, TURNING_POINT_BY);
    const years = (stage.toAge ?? 84) - stage.fromAge + 1;
    for (let n = 1; n <= situations; n++) {
      order += 1;
      const age = stage.fromAge + Math.floor(((n - 1) * years) / situations);
      const empty = statCells(health) === 0;
      if (!empty) crisisAt = null;
      const healthDue = empty && (crisisAt === null || order - crisisAt >= CRISIS_AGAIN_AFTER);
      const thisRun = healthCrisisRun({ healthDue, stillEmpty: crisisAt !== null, lastRun: run });
      if (healthDue) {
        crisisAt = order;
        run = thisRun;
      }
      const risk = rng.pick(RISKS);
      const odds = oddsAt(risk, 0);
      const tier = rng.weighted(TIERS, (t) => odds[t]);
      // A health crisis is about health; any other outcome touches it sometimes.
      if (healthDue || rng.next() < TOUCHES_HEALTH) {
        health = Math.max(0, Math.min(100, health + HEALTH_STEPS[tier]));
      }
      const permitted = fatalPermitted(
        { age, guest: false, risk, tier, disastersBefore: disasters, seed: rng.int(0, 2 ** 31) },
        permitChance
      );
      if (tier === 'disaster') disasters += 1;
      const ended = earlyEnd({
        age,
        guest: false,
        markedFatal: permitted && rng.next() < WRITER_FATAL_RATE,
        fatalPermitted: permitted,
        healthCrisisRun: thisRun,
        healthCells: statCells(health),
      });
      if (ended) return ended;
    }
  }
  return 'old_age';
}

function shares(permitChance: number, lives = 4000): Record<LifeEndReason, number> {
  const counts: Record<LifeEndReason, number> = { old_age: 0, health: 0, accident: 0 };
  for (let seed = 1; seed <= lives; seed++) counts[simulateLife(seed, permitChance)] += 1;
  return {
    old_age: counts.old_age / lives,
    health: counts.health / lives,
    accident: counts.accident / lives,
  };
}

describe('how many lives end early (a simulation)', () => {
  it('is about one in five at the rates set', () => {
    const share = shares(FATAL_PERMIT_CHANCE);
    const early = share.health + share.accident;
    // Reported, so the rates can be tuned against it.
    console.log(
      `life-end simulation: ${(early * 100).toFixed(1)}% end early ` +
        `(accident ${(share.accident * 100).toFixed(1)}%, health ${(share.health * 100).toFixed(1)}%), ` +
        `permit ${FATAL_PERMIT_CHANCE}, writer marks ${WRITER_FATAL_RATE}`
    );
    expect(early).toBeGreaterThan(0.15);
    expect(early).toBeLessThan(0.25);
  }, 60_000);

  it('has no accidents with no permits, and more with more', () => {
    expect(shares(0, 1500).accident).toBe(0);
    expect(shares(0.4, 1500).accident).toBeGreaterThan(shares(0.1, 1500).accident);
  }, 60_000);
});
