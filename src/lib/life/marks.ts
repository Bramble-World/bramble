import { z } from 'zod';
import { LIFE_AREAS } from './areas';

/**
 * What the server decided a life's situation is, beyond its kind (the life
 * game, unit B3), kept on the beat (`story_turns.life_marks`). All of it the
 * server's call: the writer's own marks count only where the rules allow.
 */
const marksSchema = z.object({
  /** The stage's turning point (`landsTurningPoint`): answering it ends the stage. */
  endsStage: z.literal(true).optional(),
  /** The hook the break after it carries, as the writer gave it. */
  hook: z.string().nullable().optional(),
  /** The life's last situation, of old age (`finalDue`): answering it ends the life. */
  last: z.literal(true).optional(),
  /** Which health crisis in a row this situation is (`healthCrisisRun`); absent when none. */
  healthRun: z.number().int().positive().optional(),
  /**
   * The server decided this situation's outcome was fatal (`disasterIsFatal`):
   * set with the outcome, when the choice is settled, so the decision can be
   * read back afterwards and not only worked out again from the roll's seed.
   */
  fatal: z.literal(true).optional(),
  /** Who in the cast died in this situation (a character id), by `deathDue`. */
  died: z.string().optional(),
  /**
   * The area of life the server gave this situation (`pickArea`), so the next
   * one is never the same. Absent on a situation that kept its own subject,
   * and on beats from before areas; one this build can't read is dropped.
   */
  area: z.enum(LIFE_AREAS).optional().catch(undefined),
});

export type LifeMarks = z.infer<typeof marksSchema>;

/** Stored marks, or none when there are none or they can't be read. */
export function readMarks(value: unknown): LifeMarks {
  const parsed = marksSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

/** The marks to store: null when there is nothing to keep. */
export function marksToStore(marks: LifeMarks): LifeMarks | null {
  return Object.keys(marks).length ? marks : null;
}
