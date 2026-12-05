import { z } from 'zod';
import type { ResolvedSurface } from '@/lib/surfaces';
import { isTabActType, tabActFits, type TabAct } from './tab/acts';

/**
 * Choices that act in a phone app: what picking a choice does beside the
 * words it sends. Stored on `turn_choices.act` as `{ type, surface }`, where
 * `surface` is the position of what it acts on among the turn's stored
 * surfaces. Each app owns its types (tab: `./tab/acts.ts`); this is where they
 * meet, so a choice's act is read one way wherever a turn is read.
 */
export type ChoiceAct = TabAct;

/** A stored act, before it has been trusted: any type, a position. */
export const storedActSchema = z.object({
  type: z.string().min(1),
  surface: z.number().int().min(0),
});
export type StoredChoiceAct = z.infer<typeof storedActSchema>;

/**
 * A stored act as the turn is read: its surface's index among the surfaces
 * that resolved (`indexOf`, from `resolveSurfacesIndexed`), or null when it
 * can't be shown: a type this build doesn't know, or a surface that was
 * skipped or isn't what the act acts on. A choice whose act is null is still
 * the choice, with its label and reply.
 */
export function readAct(
  stored: unknown,
  indexOf: ReadonlyArray<number | null>,
  surfaces: readonly ResolvedSurface[]
): ChoiceAct | null {
  if (stored === null || stored === undefined) return null;
  const parsed = storedActSchema.safeParse(stored);
  if (!parsed.success) return null;
  const index = indexOf[parsed.data.surface];
  if (index === null || index === undefined) return null;
  const type = parsed.data.type;
  if (isTabActType(type) && tabActFits(type, surfaces[index])) return { type, surface: index };
  return null;
}
