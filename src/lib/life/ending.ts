import { z } from 'zod';
import { BARS, type Bars } from './deal/types';
import { LIFE_END_REASONS } from './life-end';
import { START_AGE } from './stages';
import { keyChoicesOf, type RecapBeat } from './stage-end';

/**
 * The end of a life as it is kept and shown (the life game, unit B3). Pure.
 *
 * Two records on the session: `LifeEnd`, written in the transaction that ends
 * the life (why, the age, the bars as they stood), and `LifeEnding`, the page
 * written after it by the life ending writer.
 */

const barsSchema = z.object(
  Object.fromEntries(BARS.map((bar) => [bar, z.number()])) as Record<
    (typeof BARS)[number],
    z.ZodNumber
  >
);

const endSchema = z.object({
  reason: z.enum(LIFE_END_REASONS),
  /** The reason in a plain phrase, ours (`END_PHRASES`). */
  phrase: z.string(),
  age: z.number().int(),
  stage: z.number().int(),
  /** The date in the life it ended on. */
  date: z.string(),
  /** The four bars as they stood, 0–100. Never sent as numbers. */
  bars: barsSchema,
});
export type LifeEnd = z.infer<typeof endSchema>;

/** A stored `life_end`, or null when there is none or it can't be read. */
export function readLifeEnd(value: unknown): LifeEnd | null {
  const parsed = endSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const endingSchema = z.object({
  title: z.string(),
  /** Three sentences. */
  summary: z.string(),
  ambition: z.object({ label: z.string(), met: z.boolean(), line: z.string() }),
  /** Three choices that mattered: what was picked, what it came to, and at what age. */
  keyChoices: z.array(
    z.object({ turnId: z.string(), label: z.string(), line: z.string(), age: z.number().int() })
  ),
  /** Who was closest at the end; null when there was nobody. */
  closest: z
    .object({
      personId: z.string(),
      name: z.string(),
      relationship: z.string().nullable(),
      /** They had died before the character did. */
      died: z.boolean(),
    })
    .nullable(),
  /** How it ended, in a plain phrase: "in your sleep, at 84". */
  cause: z.string(),
  /** The life in one line: the share image's, and its row among past lives. */
  line: z.string(),
});
/** The life's ending page as written (`storyline_sessions.life_ending`). */
export type LifeEnding = z.infer<typeof endingSchema>;

/** A stored `life_ending`, or null when there is none or it can't be read. */
export function readLifeEnding(value: unknown): LifeEnding | null {
  const parsed = endingSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** How many choices the ending writer is offered to pick its three from. */
export const ENDING_CANDIDATES = 14;
/** How many it keeps. */
export const ENDING_CHOICES = 3;

/** The choices of a whole life the ending writer may pick from: the ones that mattered most, in order. */
export function endingCandidates(beats: readonly RecapBeat[]) {
  return keyChoicesOf(beats, ENDING_CANDIDATES);
}

/**
 * The three choices kept from what the writer picked (numbers into the
 * candidates, from 1): each once, in the order made. When it picked none
 * that exist, the three that mattered most (`keyChoicesOf`).
 */
export function endingChoices(
  picked: readonly number[],
  candidates: ReturnType<typeof endingCandidates>,
  beats: readonly RecapBeat[]
): { choices: ReturnType<typeof endingCandidates>; fellBack: boolean } {
  const indices = [...new Set(picked.map((n) => Math.floor(n) - 1))]
    .filter((i) => i >= 0 && i < candidates.length)
    .slice(0, ENDING_CHOICES)
    .sort((a, b) => a - b);
  if (indices.length > 0) return { choices: indices.map((i) => candidates[i]), fellBack: false };
  return { choices: keyChoicesOf(beats, ENDING_CHOICES), fellBack: true };
}

/** Someone in the life when it ended. */
export type EndingPerson = {
  personId: string;
  name: string;
  relationship: string | null;
  closeness: number;
  died: boolean;
};

/**
 * Who was closest at the end: the server's call, never the writer's. The
 * closest of the living; when everyone has died, the closest of them.
 */
export function closestOf(people: readonly EndingPerson[]): EndingPerson | null {
  const by = (a: EndingPerson, b: EndingPerson) =>
    b.closeness - a.closeness || a.name.localeCompare(b.name);
  const living = people.filter((person) => !person.died).sort(by);
  return living[0] ?? [...people].sort(by)[0] ?? null;
}

/** The ages a life was lived over, as its row says them: "16–84". */
export function agesLived(age: number): string {
  return `${START_AGE}–${age}`;
}

/** The longest an ending's title, one of its lines and its summary may be. */
export const ENDING_LIMITS = { title: 60, line: 120, summary: 420 } as const;

/** One line of an ending, trimmed; null when empty or too long to use. */
export function tidyEndingLine(text: string | null | undefined, max: number): string | null {
  const tidied = (text ?? '').replace(/\s+/g, ' ').trim();
  return tidied && tidied.length <= max ? tidied : null;
}

export type { Bars };
