import { BARS, type Bar, type Bars } from './deal/types';
import { addDays, daysBetween } from './clock';
import { LAST_STAGE, LIFE_STAGES, START_AGE, stageForAge } from './stages';
import type { Tier } from './roll';

/**
 * How a life stage ends (the life game, unit B3). Pure: no database, no model.
 *
 * A stage ends on a **turning point**: a situation the writer lands between
 * the stage's 12th and its 16th, and the 16th is one whatever the writer says.
 * Answering it ends the stage, and the life is then at a **stage break**: the
 * next situation is held back until the app asks for it, and when it is
 * written the clock jumps to the next stage's first age.
 *
 * The last stage has no turning point: it ends with the life (`finalDue`).
 *
 * Inside a stage the clock is held to the stage's ages (`stageEndsOn`) and
 * paced (`paceUntil`), so a stage's time is spread over its situations, the
 * character is never too old for the stage they are in, and there is always
 * time left for a situation still to come.
 */

/** The first situation of a stage that may be its turning point. */
export const TURNING_POINT_FROM = 12;
/** The situation that is the turning point whatever the writer says. */
export const TURNING_POINT_BY = 16;

/** Whether this situation may be, or must be, the stage's turning point. */
export type TurningPoint = 'no' | 'may' | 'must';

/**
 * Where this situation (`inStage`, counted from 1) stands with the stage's
 * turning point. Never in the last stage, which ends with the life.
 */
export function turningPoint(stage: number, inStage: number): TurningPoint {
  if (stage >= LAST_STAGE) return 'no';
  if (inStage >= TURNING_POINT_BY) return 'must';
  return inStage >= TURNING_POINT_FROM ? 'may' : 'no';
}

/**
 * Whether the beat written is the stage's turning point: the server's call.
 * The writer's mark counts only where one may land; where one must, the beat
 * is it whatever the writer marked; anywhere else the mark is ignored.
 */
export function landsTurningPoint(due: TurningPoint, marked: boolean): boolean {
  return due === 'must' || (due === 'may' && marked);
}

type Day = { y: number; m: number; d: number };
const parse = (day: string): Day => {
  const [y, m, d] = day.split('-').map(Number);
  return { y, m, d };
};
const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const format = (day: Day) => `${pad(day.y, 4)}-${pad(day.m)}-${pad(day.d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The birthday on which the character turns `age`: the day the life started, that many years on. */
export function birthdayAt(startedOn: string, age: number): string {
  const { y, m, d } = parse(startedOn);
  const year = y + (age - START_AGE);
  return format({ y: year, m, d: Math.min(d, daysIn(year, m)) });
}

/** The day before `day`. */
function dayBefore(day: string): string {
  const { y, m, d } = parse(day);
  const at = new Date(Date.UTC(y, m - 1, d - 1));
  return format({ y: at.getUTCFullYear(), m: at.getUTCMonth() + 1, d: at.getUTCDate() });
}

/** The first day of a stage: the birthday its first age begins on. */
export function stageStartsOn(startedOn: string, stage: number): string {
  const ages = LIFE_STAGES.find((s) => s.stage === stage) ?? LIFE_STAGES[0];
  return birthdayAt(startedOn, ages.fromAge);
}

/**
 * The last day the clock may reach inside a stage: the day before the
 * character is too old for it. In the last stage, the birthday on which they
 * reach the age the life ends at (`finalAge`); with none rolled yet, there is
 * no end.
 */
export function stageEndsOn(
  startedOn: string,
  stage: number,
  finalAge: number | null = null
): string | null {
  const ages = LIFE_STAGES.find((s) => s.stage === stage) ?? LIFE_STAGES[0];
  if (ages.toAge === null) return finalAge === null ? null : birthdayAt(startedOn, finalAge);
  return dayBefore(birthdayAt(startedOn, ages.toAge + 1));
}

/**
 * The days of a stage kept back for the situations after its 12th: the
 * turning point may land anywhere from the 12th to the 16th, and each of
 * those situations has to have time of its own to happen in.
 */
export const TAIL_RESERVE_DAYS = (stage: number): number => (stage <= 1 ? 28 : 120);

/**
 * The latest day this situation may be stamped with, so a stage's time lasts
 * as long as the stage can: the server's limit on the writer's jump, in days,
 * so no sum of the writer's is ever needed for the date to be legal. Null
 * when the stage has no end (the last stage before its age is rolled).
 *
 * - Before the 12th situation: what is left of the stage, less the days kept
 *   back (`TAIL_RESERVE_DAYS`), shared evenly over the situations before the
 *   12th.
 * - From the 12th to the 15th: what is left, shared evenly over the
 *   situations up to the 16th, so the clock never stands on the stage's last
 *   day while another situation may come.
 * - The 16th, the forced turning point: all that is left.
 *
 * The last stage ends with the life, at the age rolled: its years are shared
 * to the 12th with nothing kept back, and from the 12th all that is left, so
 * the clock reaches that age between the 12th situation and the 16th.
 *
 * Never before `date`: with nothing left to share, no time passes.
 */
export function paceUntil(input: {
  /** The date the clock stands on. */
  date: string;
  /** The stage's last day (`stageEndsOn`). */
  endsOn: string | null;
  stage: number;
  /** Which situation of the stage this one is, from 1. */
  inStage: number;
}): string | null {
  const { date, endsOn, stage, inStage } = input;
  if (endsOn === null) return null;
  const left = daysBetween(date, endsOn);
  const last = stage >= LAST_STAGE;
  let share: number;
  if (inStage < TURNING_POINT_FROM) {
    const usable = Math.max(0, left - (last ? 0 : TAIL_RESERVE_DAYS(stage)));
    // The last stage's 12th takes a share too: nothing is kept back for after it.
    const situations = TURNING_POINT_FROM - inStage + (last ? 1 : 0);
    share = Math.ceil(usable / situations);
  } else if (last || inStage >= TURNING_POINT_BY) {
    share = left;
  } else {
    share = Math.floor(left / (TURNING_POINT_BY - inStage + 1));
  }
  return addDays(date, Math.min(share, left));
}

/**
 * Whether the next situation is the life's last, of old age: only in the last
 * stage, once the clock has reached the age the life ends at, and at the
 * stage's 16th situation whatever the clock says (the clock then jumps to that
 * age). So a life always ends, and always at the age rolled for it.
 */
export function finalDue(input: {
  stage: number;
  inStage: number;
  age: number;
  finalAge: number | null;
}): boolean {
  if (input.stage < LAST_STAGE || input.finalAge === null) return false;
  return input.age >= input.finalAge || input.inStage >= TURNING_POINT_BY;
}

/** The longest a break's hook may be. */
export const MAX_HOOK = 90;

/** A break's hook: one lowercase line, or null when there is none to use. */
export function tidyHook(hook: string | null | undefined): string | null {
  const tidied = (hook ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!tidied) return null;
  return tidied.length <= MAX_HOOK ? tidied : null;
}

/** The hook a break carries when the writer gave none that can be used. */
export function fallbackHook(nextAge: number): string {
  return `you're ${nextAge} now.`;
}

/** Which way a bar went across a stage. Never by how much. */
export type BarMovement = 'up' | 'down' | 'level';

/** Each bar's movement across a stage, from every step its outcomes took. */
export function barMovements(steps: ReadonlyArray<Partial<Bars>>): Record<Bar, BarMovement> {
  return Object.fromEntries(
    BARS.map((bar) => {
      const total = steps.reduce((sum, step) => sum + (step[bar] ?? 0), 0);
      return [bar, total > 0 ? 'up' : total < 0 ? 'down' : 'level'];
    })
  ) as Record<Bar, BarMovement>;
}

/** An answered beat of a stage, as its recap weighs it. */
export type RecapBeat = {
  turnId: string;
  age: number;
  /** The choice picked, as its button said it; null for a typed reply. */
  label: string | null;
  /** The outcome's "what happened" line. */
  line: string | null;
  tier: Tier | null;
  /** A big fork's pick. */
  fork: boolean;
  /** How far the outcome moved each bar. */
  steps: Partial<Bars>;
};

/** How many key choices a recap shows. */
export const RECAP_CHOICES = 3;

/** How much a beat mattered to its stage: a fork most, then a great or a disaster, then how far the bars moved. */
function weight(beat: RecapBeat): number {
  const moved = BARS.reduce((sum, bar) => sum + Math.abs(beat.steps[bar] ?? 0), 0);
  const tier =
    beat.tier === 'disaster' ? 8 : beat.tier === 'great' ? 6 : beat.tier === 'bad' ? 2 : 0;
  return (beat.fork ? 20 : 0) + tier + moved;
}

/**
 * Up to three choices that mattered in a stage, in the order they were made:
 * its forks first, then the ones that came out best or worst and moved the
 * bars furthest. Only a choice the app can show: one with a label (never a
 * typed reply's words) and a result line.
 */
export function keyChoicesOf(
  beats: readonly RecapBeat[],
  most = RECAP_CHOICES
): Array<{ turnId: string; label: string; line: string; age: number }> {
  return beats
    .map((beat, index) => ({ beat, index }))
    .filter(({ beat }) => !!beat.label && !!beat.line)
    .sort((a, b) => weight(b.beat) - weight(a.beat) || a.index - b.index)
    .slice(0, most)
    .sort((a, b) => a.index - b.index)
    .map(({ beat }) => ({
      turnId: beat.turnId,
      label: beat.label!,
      line: beat.line!,
      age: beat.age,
    }));
}

/** What a stage break carries. */
export type StageBreak = {
  /** The stage that ended, 1–5. */
  stage: number;
  /** The stage that comes next, and the age it starts at. */
  nextStage: number;
  nextAge: number;
  hook: string;
  recap: {
    choices: Array<{ label: string; line: string; age: number }>;
    bars: Record<Bar, BarMovement>;
  };
};

/** The break after a stage's turning point is answered. Null for the last stage, which has none. */
export function stageBreakOf(input: {
  stage: number;
  hook: string | null;
  beats: readonly RecapBeat[];
}): StageBreak | null {
  const next = LIFE_STAGES.find((s) => s.stage === input.stage + 1);
  if (!next) return null;
  return {
    stage: input.stage,
    nextStage: next.stage,
    nextAge: next.fromAge,
    hook: tidyHook(input.hook) ?? fallbackHook(next.fromAge),
    recap: {
      choices: keyChoicesOf(input.beats).map(({ label, line, age }) => ({ label, line, age })),
      bars: barMovements(input.beats.map((beat) => beat.steps)),
    },
  };
}

/**
 * Whether a life is at the break between two stages: its latest situation
 * was the stage's turning point, it has been answered, and the next stage
 * has not begun (the session is still in the stage the beat was in). Never
 * after the last stage, which ends with the life, and never in a life that
 * has ended.
 *
 * The one rule, read in both places a break is checked: before anything is
 * spent on a beat (`lifeTail`) and by the beat's writer (`generateLifeTurn`).
 */
export function stageBreakDue(input: {
  /** The life has ended. */
  ended: boolean;
  /** The stage the session is in (`storyline_sessions.stage`). */
  sessionStage: number;
  /** The life's latest situation; null when it has none. */
  last: { endsStage: boolean; answered: boolean; age: number | null } | null;
}): boolean {
  const { last } = input;
  return (
    !input.ended &&
    last !== null &&
    last.endsStage &&
    last.answered &&
    last.age !== null &&
    stageForAge(last.age).stage === input.sessionStage &&
    input.sessionStage < LAST_STAGE
  );
}
