import type { NewTurnSurface, ResolvedSurface } from '@/lib/surfaces';
import {
  CALENDAR_INVITE_TYPE,
  calendarInvitePayloadSchema,
} from '@/lib/surfaces/calendar-invite.surface';

/**
 * Choices that act in soon (phone apps, phase 3): on a calendar invite, one
 * choice accepts it (`calendar_accept`) and one says no (`calendar_decline`).
 * Pure. Applied by answering, in the answer's own transaction
 * (`../apply-act.ts`, `./answer.ts`): accepting puts it on the calendar.
 */
export const SOON_ACT_TYPES = ['calendar_accept', 'calendar_decline'] as const;
export type SoonActType = (typeof SOON_ACT_TYPES)[number];

/** `{ type: 'calendar_accept', surface: 0 }`: stored on `turn_choices.act`, by the surface's position. */
export type SoonAct = { type: SoonActType; surface: number };

export function isSoonActType(type: unknown): type is SoonActType {
  return typeof type === 'string' && (SOON_ACT_TYPES as readonly string[]).includes(type);
}

/** Whether a stored surface is an invite, the only thing a soon act can act on. */
export function isStoredInvite(surface: NewTurnSurface | undefined): boolean {
  return (
    surface?.type === CALENDAR_INVITE_TYPE &&
    calendarInvitePayloadSchema.safeParse(surface.payload).success
  );
}

/** Whether a soon act can act on this surface, as shown. */
export function soonActFits(surface: ResolvedSurface | undefined): boolean {
  return surface?.type === CALENDAR_INVITE_TYPE;
}
