import { z } from 'zod';
import type { NewTurnSurface, ResolvedSurface } from '@/lib/surfaces';
import { TAB_ACT_TYPES, isTabActType, tabActFits, type TabAct } from './tab/acts';
import {
  SOON_ACT_TYPES,
  isSoonActType,
  isStoredInvite,
  soonActFits,
  type SoonAct,
} from './soon/acts';
import { BANK_TYPE, bankPayloadSchema } from '@/lib/surfaces/bank.surface';

/**
 * Choices that act in a phone app: what picking a choice does beside the
 * words it sends. Stored on `turn_choices.act` as `{ type, surface }`, where
 * `surface` is the position of what it acts on among the turn's stored
 * surfaces. Each app owns its types (tab: `./tab/acts.ts`; soon:
 * `./soon/acts.ts`); this is where they meet, so an act is written and read
 * one way for every app (`APPS`). Pure: an app whose act also writes
 * something when it's picked (soon's calendar) does so in `apply-act.ts`.
 *
 * **The extension point** for a phone app's acts: its types, what stored
 * surface they act on, and what resolved one they fit, as an entry in `APPS`;
 * and a handler in `apply-act.ts` if picking it writes anything.
 */
export type ChoiceAct = TabAct | SoonAct;

type AppActs = {
  types: readonly string[];
  is: (type: unknown) => boolean;
  /** The stored surface its acts act on (one that survived its checks). */
  actsOn: (surface: NewTurnSurface | undefined) => boolean;
  /** The resolved surface, as shown, its acts fit. */
  fits: (surface: ResolvedSurface | undefined) => boolean;
};

const APPS: readonly AppActs[] = [
  { types: TAB_ACT_TYPES, is: isTabActType, actsOn: isStoredRequest, fits: tabActFits },
  { types: SOON_ACT_TYPES, is: isSoonActType, actsOn: isStoredInvite, fits: soonActFits },
];

/**
 * What the model may write as a choice's act on the phone-apps writer: none,
 * or any app's act. Offered all together, as the group is.
 */
export const MODEL_ACTS = ['none', ...TAB_ACT_TYPES, ...SOON_ACT_TYPES] as const;
export type ModelAct = (typeof MODEL_ACTS)[number];

/** A stored act, before it has been trusted: any type, a position. */
export const storedActSchema = z.object({
  type: z.string().min(1),
  surface: z.number().int().min(0),
});
export type StoredChoiceAct = z.infer<typeof storedActSchema>;

function appOf(type: unknown): AppActs | undefined {
  return APPS.find((app) => app.is(type));
}

function isStoredRequest(surface: NewTurnSurface | undefined): boolean {
  if (surface?.type !== BANK_TYPE) return false;
  const parsed = bankPayloadSchema.safeParse(surface.payload);
  return parsed.success && parsed.data.kind === 'request';
}

/**
 * The acts to store with a beat's choices, from what the model wrote for each
 * (`act`), against the surfaces actually being stored. An act is kept only
 * when the beat has what it acts on (one that survived its checks), and each
 * type at most once, on the first choice that has it: anything else is the
 * choice without an act, as the model's `none` is.
 */
export function actsFor(
  written: ReadonlyArray<string | null | undefined>,
  surfaces: readonly NewTurnSurface[]
): Array<ChoiceAct | null> {
  const used = new Set<string>();
  return written.map((type) => {
    const app = appOf(type);
    if (!app || used.has(type as string)) return null;
    const surface = surfaces.findIndex((s) => app.actsOn(s));
    if (surface < 0) return null;
    used.add(type as string);
    return { type, surface } as ChoiceAct;
  });
}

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
  const app = appOf(parsed.data.type);
  if (!app || !app.fits(surfaces[index])) return null;
  return { type: parsed.data.type, surface: index } as ChoiceAct;
}
