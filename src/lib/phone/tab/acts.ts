import type { NewTurnSurface, ResolvedSurface } from '@/lib/surfaces';
import { BANK_TYPE, bankPayloadSchema } from '@/lib/surfaces/bank.surface';

/**
 * Choices that act in tab (phone apps, phase 2): on a request, one choice pays
 * it (`bank_pay`) and one turns it down (`bank_decline`). Pure.
 *
 * An act names its surface by index and nothing else: the amount, the person
 * and the note live on the surface alone. Picking the choice is what applies
 * it (`POST .../answer` records the pick, in its one transaction), and tab's
 * history reads the pick back (`ledger.ts`), so paying is never a second write
 * that could be lost, repeated or disagree with the story.
 */
export const TAB_ACT_TYPES = ['bank_pay', 'bank_decline'] as const;
export type TabActType = (typeof TAB_ACT_TYPES)[number];

/** `{ type: 'bank_pay', surface: 0 }`: stored on `turn_choices.act`, by the surface's position. */
export type TabAct = { type: TabActType; surface: number };

/** What the model may write as a choice's act on the phone-apps writer: none, or a tab act. */
export const MODEL_ACTS = ['none', ...TAB_ACT_TYPES] as const;
export type ModelAct = (typeof MODEL_ACTS)[number];

export function isTabActType(type: unknown): type is TabActType {
  return typeof type === 'string' && (TAB_ACT_TYPES as readonly string[]).includes(type);
}

/** Whether a stored surface is a request, the only thing a tab act can act on. */
function isRequest(surface: NewTurnSurface | undefined): boolean {
  if (surface?.type !== BANK_TYPE) return false;
  const parsed = bankPayloadSchema.safeParse(surface.payload);
  return parsed.success && parsed.data.kind === 'request';
}

/**
 * The acts to store with a beat's choices, from what the model wrote for each
 * (`act`), against the surfaces actually being stored. An act is kept only
 * when the beat has a request to act on (one that survived its checks and the
 * balance), and each type at most once, on the first choice that has it:
 * anything else is the choice without an act, as the model's `none` is.
 */
export function tabActsFor(
  written: ReadonlyArray<string | null | undefined>,
  surfaces: readonly NewTurnSurface[]
): Array<TabAct | null> {
  const surface = surfaces.findIndex((s) => isRequest(s));
  const used = new Set<TabActType>();
  return written.map((type) => {
    if (surface < 0 || !isTabActType(type) || used.has(type)) return null;
    used.add(type);
    return { type, surface };
  });
}

/** Whether a tab act (pay or decline: both act on a request) can act on this surface, as shown. */
export function tabActFits(surface: ResolvedSurface | undefined): boolean {
  return surface?.type === BANK_TYPE && surface.kind === 'request';
}
