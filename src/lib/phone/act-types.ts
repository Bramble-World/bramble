import { z } from 'zod';
import { CALENDAR_INVITE_TYPE } from '@/lib/surfaces/calendar-invite.surface';
import type { NewTurnSurface, ResolvedSurface } from '@/lib/surfaces/surfaces.types';

/**
 * Choices that act in a phone app: what picking one does beside the words it
 * sends (accept an invite, pay a request). Pure: the shapes, what the model
 * may write, and what a client is shown. Applying an act is `acts.ts`.
 *
 * Stored on the choice (`turn_choices.act`) as `{ type, surface }`, where
 * `surface` is the index, in the same turn's surfaces, of what it acts on: the
 * date, the person and the amount live on the surface only, never twice.
 *
 * **The extension point** for a phone app's acts: its surface kind and act
 * types in `SURFACE_ACTS`, and a handler in `acts.ts`'s `HANDLERS`.
 */
export type ChoiceAct = { type: string; surface: number };

export const choiceActSchema = z.object({
  type: z.string().min(1).max(40),
  surface: z.number().int().min(0).max(15),
});

/** Each phone app's acts, by the surface kind they act on. */
export const SURFACE_ACTS = {
  [CALENDAR_INVITE_TYPE]: ['calendar_accept', 'calendar_decline'],
} as const satisfies Record<string, readonly string[]>;

export type ActSurfaceKind = keyof typeof SURFACE_ACTS;
export type ActType = (typeof SURFACE_ACTS)[ActSurfaceKind][number];

/** The acts on offer to a writer that may write these surface kinds, in a fixed order. */
export function actsFor(kinds: readonly string[]): ActType[] {
  return (Object.keys(SURFACE_ACTS) as ActSurfaceKind[])
    .filter((kind) => kinds.includes(kind))
    .flatMap((kind) => [...SURFACE_ACTS[kind]]);
}

/** The surface kind an act acts on, or null for a type this build doesn't know. */
export function surfaceKindOf(type: string): ActSurfaceKind | null {
  for (const kind of Object.keys(SURFACE_ACTS) as ActSurfaceKind[]) {
    if ((SURFACE_ACTS[kind] as readonly string[]).includes(type)) return kind;
  }
  return null;
}

/**
 * The act a model wrote on a choice, made safe to store: only a known act,
 * and only when this beat really has the surface it acts on (the first of its
 * kind). `none`, null, anything unknown, or an act with nothing to act on is
 * no act: the choice is just its label and reply.
 */
export function actFromModel(
  written: string | null | undefined,
  surfaces: readonly NewTurnSurface[]
): ChoiceAct | null {
  if (!written || written === 'none') return null;
  const kind = surfaceKindOf(written);
  if (!kind) return null;
  const surface = surfaces.findIndex((s) => s.type === kind);
  return surface >= 0 ? { type: written, surface } : null;
}

/**
 * A stored act read back, or null when it isn't one this build can apply or
 * show: an unknown type, a shape that doesn't parse, or an index whose
 * surface isn't the kind the act is for.
 */
export function readAct(
  stored: unknown,
  surfaces: readonly Pick<ResolvedSurface, 'type'>[]
): ChoiceAct | null {
  if (stored === null || stored === undefined) return null;
  const parsed = choiceActSchema.safeParse(stored);
  if (!parsed.success) return null;
  const kind = surfaceKindOf(parsed.data.type);
  if (!kind || surfaces[parsed.data.surface]?.type !== kind) return null;
  return parsed.data;
}
