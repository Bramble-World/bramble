import { z } from 'zod';
import type { NewTurnSurface, ResolvedBoardingPass } from './surfaces.types';

export const BOARDING_PASS_TYPE = 'boarding_pass';
export const BOARDING_PASS_VERSION = 1;

const AIRPORT = /^[A-Z]{3}$/;
const MAX_CITY = 40;
const MAX_LABEL = 16;
const MAX_GATE = 6;
const MAX_SEAT = 5;
const MAX_FLIGHT = 10;
const MAX_WHEN = 40;

/**
 * What is stored, and what is shown: a boarding pass names no one, so the
 * payload is the view. Labels arrive formatted ("FRI 10/03", "9:40 PM"), as
 * `clockTime` does on texts.
 */
export const boardingPassPayloadSchema = z.object({
  fromCode: z.string().regex(AIRPORT),
  fromCity: z.string().min(1).max(MAX_CITY),
  toCode: z.string().regex(AIRPORT),
  toCity: z.string().min(1).max(MAX_CITY),
  dateLabel: z.string().min(1).max(MAX_LABEL),
  boardsLabel: z.string().min(1).max(MAX_LABEL),
  gate: z.string().min(1).max(MAX_GATE),
  seat: z.string().min(1).max(MAX_SEAT),
  flight: z.string().min(1).max(MAX_FLIGHT),
  whenLabel: z.string().min(1).max(MAX_WHEN).nullable(),
});

export type BoardingPassPayload = z.infer<typeof boardingPassPayloadSchema>;

/** The model's half of the turn output that describes this surface. */
export type BoardingPassModelFields = {
  tripFromCode: string | null;
  tripFromCity: string | null;
  tripToCode: string | null;
  tripToCity: string | null;
  tripDateLabel: string | null;
  tripBoardsLabel: string | null;
  tripGate: string | null;
  tripSeat: string | null;
  tripFlight: string | null;
  tripWhenLabel: string | null;
};

/**
 * Turns what the model wrote into something safe to store, or nothing. Every
 * printed field is needed (a pass with no gate isn't one), except how far off
 * the trip is. Airport codes are read in any case. Anything missing, too long
 * or not a code drops the surface; the beat plays as text.
 */
export function boardingPassFromModel(fields: BoardingPassModelFields): NewTurnSurface | null {
  const candidate = {
    fromCode: fields.tripFromCode?.trim().toUpperCase(),
    fromCity: fields.tripFromCity?.trim(),
    toCode: fields.tripToCode?.trim().toUpperCase(),
    toCity: fields.tripToCity?.trim(),
    dateLabel: fields.tripDateLabel?.trim(),
    boardsLabel: fields.tripBoardsLabel?.trim(),
    gate: fields.tripGate?.trim(),
    seat: fields.tripSeat?.trim(),
    flight: fields.tripFlight?.trim(),
    whenLabel: fields.tripWhenLabel?.trim() || null,
  };
  const parsed = boardingPassPayloadSchema.safeParse(candidate);
  if (!parsed.success) {
    // Only how far off it is may be dropped on its own.
    if (candidate.whenLabel === null) return null;
    const withoutWhen = boardingPassPayloadSchema.safeParse({ ...candidate, whenLabel: null });
    return withoutWhen.success ? stored(withoutWhen.data) : null;
  }
  return stored(parsed.data);
}

function stored(payload: BoardingPassPayload): NewTurnSurface {
  return { type: BOARDING_PASS_TYPE, version: BOARDING_PASS_VERSION, payload };
}

export function resolveBoardingPass(payload: BoardingPassPayload): ResolvedBoardingPass {
  return { type: BOARDING_PASS_TYPE, ...payload };
}

/** `Your boarding pass — new york (JFK) to lisbon (LIS), FRI 10/03, boards 9:40 PM, six days from now`. */
export function boardingPassHistoryLine(surface: ResolvedBoardingPass): string {
  return [
    `Your boarding pass — ${surface.fromCity} (${surface.fromCode}) to ${surface.toCity} (${surface.toCode})`,
    surface.dateLabel,
    `boards ${surface.boardsLabel}`,
    ...(surface.whenLabel ? [surface.whenLabel] : []),
  ].join(', ');
}
