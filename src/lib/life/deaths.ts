import { createRng } from './deal/rng';
import { START_AGE } from './stages';

/**
 * People in a life's cast dying as the character ages (the life game, unit
 * B3). Pure: no database, no model.
 *
 * The server decides who dies and when (`deathDue`), from each person's age
 * on the life's clock, and tells the writer, whose situation is then that
 * death and what the character does in its wake. The writer cannot kill
 * anyone on its own, and no outcome can: there is no field for it.
 *
 * - Only someone whose age is known (`bornAtAge`) and who is 50 or over. So
 *   never a child, and never the character's own child while under 18.
 * - Never the last person living: the cast never dies out at once.
 * - At most one death a stage in stages 1 to 3, two in each stage after.
 * - One death in a situation, and never in a situation that is already
 *   something else (a crisis, the twist's reveal, a fork, the life's last).
 */

/** Nobody younger than this dies as the character ages. */
export const DEATH_MIN_AGE = 50;
/** From this age the chance is certain: nobody is left very old for ever. */
export const DEATH_CERTAIN_AGE = 105;

/**
 * The chance someone dies in one situation, by their age then. The first
 * band whose `under` their age is below.
 */
export const DEATH_CHANCES: ReadonlyArray<{ under: number; chance: number }> = [
  { under: DEATH_MIN_AGE, chance: 0 },
  { under: 65, chance: 0.01 },
  { under: 75, chance: 0.03 },
  { under: 85, chance: 0.07 },
  { under: 95, chance: 0.15 },
  { under: DEATH_CERTAIN_AGE, chance: 0.3 },
];

/** The chance someone of this age dies in one situation. */
export function deathChance(age: number): number {
  return DEATH_CHANCES.find((band) => age < band.under)?.chance ?? 1;
}

/** The most deaths one stage holds. */
export function maxDeathsInStage(stage: number): number {
  return stage <= 3 ? 1 : 2;
}

export type MortalCastMember = {
  characterId: string;
  /** `child` is the character's own child (`cast-kind.ts`). */
  kind: string;
  /** How old the character was when they were born; null when their age isn't known. */
  bornAtAge: number | null;
  /** The character's age when they died; null while they live. */
  diedAtAge: number | null;
};

/** Whether this person may die of age in this situation at all. */
export function mayDie(member: MortalCastMember, characterAge: number): boolean {
  if (member.diedAtAge !== null || member.bornAtAge === null) return false;
  const age = characterAge - member.bornAtAge;
  // Stated on its own, though the minimum age already covers it: the
  // character's child is never taken while under 18.
  if (member.kind === 'child' && age < 18) return false;
  return age >= DEATH_MIN_AGE;
}

/**
 * Who dies in this situation, or null: the server's call. The oldest are
 * asked first, each on their own draw, and the first whose draw comes up is
 * the one. Seeded, so the same situation asked for again says the same.
 */
export function deathDue(input: {
  stage: number;
  /** The character's age at this situation. */
  characterAge: number;
  cast: readonly MortalCastMember[];
  /** How many of the cast have already died in this stage. */
  deathsInStage: number;
  /** The situation is already something else (`situationTaken`). */
  taken: boolean;
  seed: number;
}): string | null {
  if (input.taken || input.deathsInStage >= maxDeathsInStage(input.stage)) return null;
  const living = input.cast.filter((member) => member.diedAtAge === null);
  // Never the last one living.
  if (living.length <= 1) return null;
  const rng = createRng(input.seed);
  const mortal = living
    .filter((member) => mayDie(member, input.characterAge))
    .sort((a, b) => a.bornAtAge! - b.bornAtAge! || a.characterId.localeCompare(b.characterId));
  for (const member of mortal) {
    if (rng.next() < deathChance(input.characterAge - member.bornAtAge!)) {
      return member.characterId;
    }
  }
  return null;
}

/** A stable seed for a situation: the same session and beat always draw the same. */
export function situationSeed(sessionId: string, turnOrder: number): number {
  let hash = 0x811c9dc5;
  for (const char of `${sessionId}:${turnOrder}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** The year someone was born, from the day the life started and how old the character was then. */
export function bornYear(startedOn: string, bornAtAge: number | null): number | null {
  if (bornAtAge === null) return null;
  return Number(startedOn.slice(0, 4)) - START_AGE + bornAtAge;
}

/** When someone died, as the app is told: the year and month of the life's date. */
export function diedWhen(diedOn: string): { year: number; month: number } {
  return { year: Number(diedOn.slice(0, 4)), month: Number(diedOn.slice(5, 7)) };
}

/**
 * Whether a situation is already something else, so nobody dies in it: a
 * death is its own situation, and never shares a beat with
 *
 * - the life's first situation, a stage's opening one, or the life's last;
 * - a fork, the twist's reveal, or a crisis;
 * - a situation the stage's turning point may land on (from the 12th) or
 *   must (the 16th).
 *
 * A death is not lost by it: whoever was due is asked again on the next
 * situation that is free.
 */
export function situationTaken(input: {
  /** The life's first situation. */
  first: boolean;
  /** The first situation of a stage, after its break. */
  opensStage: boolean;
  /** The life's last situation, of old age. */
  final: boolean;
  fork: boolean;
  /** The twist must come out in this situation. */
  mustReveal: boolean;
  /** An empty bar's crisis is due in it. */
  crisis: boolean;
  /** Whether the stage's turning point may or must land on it (`turningPoint`). */
  turning: 'no' | 'may' | 'must';
}): boolean {
  return (
    input.first ||
    input.opensStage ||
    input.final ||
    input.fork ||
    input.mustReveal ||
    input.crisis ||
    input.turning !== 'no'
  );
}
