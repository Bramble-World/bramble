import { MAX_FACT, STAGE_DECISIONS, tidyLine } from './play';

/**
 * Big forks (the life game, unit B2b): the few situations in each stage whose
 * choices are concrete, named options (which school, which job offer, which
 * city, who to marry, the baby's name), each with a hint in words, and whose
 * pick becomes a permanent fact of the life.
 *
 * The server decides when one is due and tells the writer; the writer cannot
 * make an ordinary beat a fork by calling it one (`readFork`). Pure.
 */

/** How many forks each of the six stages holds: two or three. Fifteen in a life. */
export const FORKS_PER_STAGE: readonly number[] = [2, 3, 3, 3, 2, 2];

/**
 * The situations of a stage (counted from 1) at which its forks come due:
 * spread evenly over the stage's share of situations (`STAGE_DECISIONS`), so
 * a stage of 12 with two forks has them at its 4th and 8th, and one of 16
 * with three at its 4th, 8th and 12th. Never the first situation of a stage.
 */
export function forkSlots(stage: number): number[] {
  const about = STAGE_DECISIONS[stage - 1];
  const forks = FORKS_PER_STAGE[stage - 1];
  if (about === undefined || forks === undefined) return [];
  return Array.from({ length: forks }, (_, k) => Math.round((about * (k + 1)) / (forks + 1)));
}

/**
 * Whether this situation is a fork: the stage's next fork (after the
 * `forksInStage` already used, `forksUsed`) has reached its slot. A fork that
 * wasn't written at its slot (a crisis took the beat, or the writer wrote
 * something else) stays due until it is. Once a stage has had its forks there are no
 * more, however long it runs.
 */
export function forkDue(stage: number, inStage: number, forksInStage: number): boolean {
  const next = forkSlots(stage)[forksInStage];
  return next !== undefined && inStage >= next;
}

/** The longest a hint may be. */
export const MAX_HINT = 80;

/** Numbers and the language of odds: what a hint never carries. */
const NOT_WORDS =
  /\d|%|\b(odds|chances?|percent|probab\w*|likel\w*|unlikel\w*)\b|\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+(in|out of)\s+(a|an|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million)\b/i;

/**
 * A fork option's hint: one short lowercase line in words, or null when it
 * can't be used. Never a number, never odds: a hint with either is no hint.
 */
export function tidyHint(hint: string | null | undefined): string | null {
  const tidied = (hint ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!tidied || tidied.length > MAX_HINT || NOT_WORDS.test(tidied)) return null;
  return tidied;
}

/**
 * What a fork's option carries beside its label: the hint shown, when it has
 * one that can be, and the fact its pick becomes.
 */
export type ForkOption = { hint: string | null; fact: string };

/**
 * What is wrong with a fork as written. `hint`: an option's hint can't be
 * shown (missing, a number, odds, too long). `options`: the fork itself
 * can't be used (an option with no fact, or fewer than two options).
 */
export type ForkFault = 'hint' | 'options';

/** A written beat read as a fork: its options when it can be one, and what was wrong with it. */
export type ForkRead = { options: ForkOption[] | null; fault: ForkFault | null };

/**
 * The fork a written beat is, or null when it isn't one: only when the server
 * said one is due AND the writer called it one. A beat the writer called
 * something else is an ordinary beat, and the fork stays due.
 *
 * A fork needs the fact every option makes permanently true; without one on
 * every option, or with fewer than two options, it can't be used
 * (`fault: 'options'`, no options). A hint is not needed: an option whose
 * hint can't be shown goes without one (`fault: 'hint'`), so the fork is
 * still a fork and its pick is still recorded. Either fault is first written
 * again, the writer told why (`FORK_FAULT_LINES`); what is done with one that
 * is still there after the last write is the caller's (play.service.ts).
 */
export function readFork(
  kind: string,
  due: boolean,
  choices: ReadonlyArray<{ hint?: string | null; fact?: string | null }>
): ForkRead | null {
  if (!due || kind !== 'fork') return null;
  const options: ForkOption[] = [];
  let fault: ForkFault | null = null;
  for (const choice of choices) {
    const hint = tidyHint(choice.hint);
    const fact = tidyLine(choice.fact, MAX_FACT);
    if (!fact) return { options: null, fault: 'options' };
    if (!hint) fault = 'hint';
    options.push({ hint, fact });
  }
  return options.length >= 2 ? { options, fault } : { options: null, fault: 'options' };
}

/** What the writer is told when its last fork was thrown away, by what was wrong. */
export const FORK_FAULT_LINES: Record<ForkFault, string> = {
  hint: `Your last writing was thrown away because a hint could not be shown. Every option's hint is words only: no digits, under ${MAX_HINT} characters, and no odds words (odds, chance, percent, likely, "one in ten").`,
  options:
    'Your last writing was thrown away because the fork could not be used. A fork has at least two options, and every option has a fact: what picking it makes permanently true, lowercase, starting with "you".',
};

/**
 * How many of a stage's forks its situations have used: every fork written,
 * and every one given up on (`forkSpent`: the writer called it a fork, and
 * after every write its options still couldn't be used). A slot given up on
 * is not due again; the stage's next fork comes at its own slot.
 */
export function forksUsed(
  beats: ReadonlyArray<{ kind: string | null; forkSpent?: boolean | null }>
): number {
  return beats.filter((beat) => beat.kind === 'fork' || beat.forkSpent === true).length;
}
