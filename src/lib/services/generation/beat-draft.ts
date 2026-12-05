import type { DeepPartial } from '@/lib/ai/prompt';
import type { TurnOutput } from '@/lib/ai/prompts/turn.prompt';
import {
  BOARDING_PASS_TYPE,
  CALENDAR_INVITE_TYPE,
  DM_TYPE,
  EMAIL_TYPE,
  resolveSurfaces,
  surfacesFromModel,
  type ResolvedSurface,
  type SurfaceCastMember,
  type SurfaceKind,
  type SurfaceModelFields,
  type SurfacePerson,
  type PlanClock,
} from '@/lib/surfaces';

/**
 * A beat while the model is still writing it: only the pieces it has finished.
 *
 * Streamed to the reader so the first text lands in seconds rather than when
 * the whole beat is done. Never half a text: a field counts as finished once
 * the model has moved on to a later one, which is why the turn schema writes
 * the headline, then the texts, then the narrative, with the choices last (they
 * arrive only with the finished beat, after its checks).
 *
 * Built with the same functions as the saved turn, so a streamed text has the
 * same sender, the same splitting and the same limits as the one that's kept:
 * a sender the reader hasn't met is dropped here exactly as it is there.
 */
export type BeatDraft = {
  /**
   * What the beat is, once the model has said: texts on the phone, an email
   * or a boarding pass (only for a reader offered them), or none (a plain
   * beat). Null until then. Lets a client show a plain beat from its headline
   * without mistaking a beat whose surface is still coming for one.
   */
  kind: SurfaceKind | null;
  headline: string | null;
  surfaces: ResolvedSurface[];
  narrative: string | null;
};

/** The turn schema's field order, which is the order the model writes in. */
const ORDER = [
  'isEnding',
  // Only in episodes (turnOutputSchemaFor), as is episodeHook below.
  'endsEpisode',
  'headline',
  'surfaceKind',
  'clockTime',
  'dateLabel',
  'notifications',
  // Only in the schema of a writer that offers them (turnOutputSchemaFor),
  // in this order, after the texts and before the narrative.
  'emailFromCharacterId',
  'emailFrom',
  'emailTimeLabel',
  'emailSubject',
  'emailBody',
  'tripFromCode',
  'tripFromCity',
  'tripToCode',
  'tripToCity',
  'tripDateLabel',
  'tripBoardsLabel',
  'tripGate',
  'tripSeat',
  'tripFlight',
  'tripWhenLabel',
  'inviteFromCharacterId',
  'inviteTitle',
  'inviteDay',
  'inviteWeekday',
  'inviteInDays',
  'inviteMonth',
  'inviteDayOfMonth',
  'inviteTime',
  'invitePlace',
  'inviteNote',
  'inviteGoingCharacterIds',
  'narrative',
  'episodeHook',
  'replyLater',
  'choices',
] as const satisfies readonly (keyof TurnOutput)[];

/** Whether the model has started on any field after `key`, so `key` is done. */
function finished(partial: DeepPartial<TurnOutput>, key: (typeof ORDER)[number]): boolean {
  return ORDER.slice(ORDER.indexOf(key) + 1).some((later) => partial[later] !== undefined);
}

export type DraftCastMember = SurfaceCastMember & { name: string };

export function beatDraft(
  partial: DeepPartial<TurnOutput>,
  cast: readonly DraftCastMember[],
  /** When and where the beat is written, for an invite's real date (as the saved one). */
  clock?: PlanClock
): BeatDraft {
  const kind = finished(partial, 'surfaceKind') ? (partial.surfaceKind ?? null) : null;
  const headline = finished(partial, 'headline') ? partial.headline?.trim() || null : null;
  const narrative = finished(partial, 'narrative') ? partial.narrative?.trim() || null : null;

  const people = () =>
    new Map(cast.map((c) => [c.personId, { id: c.personId, name: c.name, isSelf: c.isSelf }]));

  let surfaces: ResolvedSurface[] = [];
  // An email or a boarding pass is shown whole or not at all: only once its
  // last field is finished, and through the same checks as the saved one.
  if (partial.surfaceKind === EMAIL_TYPE && finished(partial, 'emailBody')) {
    surfaces = whole(partial, cast, people());
  } else if (partial.surfaceKind === BOARDING_PASS_TYPE && finished(partial, 'tripWhenLabel')) {
    surfaces = whole(partial, cast, people());
  } else if (
    partial.surfaceKind === CALENDAR_INVITE_TYPE &&
    finished(partial, 'inviteGoingCharacterIds')
  ) {
    // An invite, likewise, only once its last field (who's going) is done.
    surfaces = whole(partial, cast, people(), clock);
  } else if (
    (partial.surfaceKind === 'imessage_notifications' || partial.surfaceKind === DM_TYPE) &&
    finished(partial, 'dateLabel')
  ) {
    const written = partial.notifications ?? [];
    // The last one may still be mid-word until something follows it.
    const done = finished(partial, 'notifications') ? written : written.slice(0, -1);
    const notifications = done.flatMap((n) =>
      n?.senderCharacterId && n.text
        ? [{ senderCharacterId: n.senderCharacterId, text: n.text }]
        : []
    );
    if (notifications.length) {
      const fields: SurfaceModelFields = {
        // Texts or DMs: both are written in the same fields.
        surfaceKind: partial.surfaceKind,
        clockTime: partial.clockTime ?? null,
        dateLabel: partial.dateLabel ?? null,
        notifications,
      };
      surfaces = resolveSurfaces(surfacesFromModel(fields, [...cast]), people());
    }
  }

  return { kind, headline, surfaces, narrative };
}

/** A finished email or boarding pass, checked as the saved one is; nothing if it fails them. */
function whole(
  partial: DeepPartial<TurnOutput>,
  cast: readonly DraftCastMember[],
  people: ReadonlyMap<string, SurfacePerson>,
  clock?: PlanClock
): ResolvedSurface[] {
  const fields: SurfaceModelFields = {
    surfaceKind: partial.surfaceKind!,
    // Only an invite shows the lock screen's clock; an email and a pass carry their own.
    clockTime: partial.surfaceKind === CALENDAR_INVITE_TYPE ? (partial.clockTime ?? null) : null,
    dateLabel: null,
    notifications: [],
    emailFromCharacterId: partial.emailFromCharacterId ?? null,
    emailFrom: partial.emailFrom ?? null,
    emailTimeLabel: partial.emailTimeLabel ?? null,
    emailSubject: partial.emailSubject ?? null,
    emailBody: partial.emailBody ?? null,
    tripFromCode: partial.tripFromCode ?? null,
    tripFromCity: partial.tripFromCity ?? null,
    tripToCode: partial.tripToCode ?? null,
    tripToCity: partial.tripToCity ?? null,
    tripDateLabel: partial.tripDateLabel ?? null,
    tripBoardsLabel: partial.tripBoardsLabel ?? null,
    tripGate: partial.tripGate ?? null,
    tripSeat: partial.tripSeat ?? null,
    tripFlight: partial.tripFlight ?? null,
    tripWhenLabel: partial.tripWhenLabel ?? null,
    inviteFromCharacterId: partial.inviteFromCharacterId ?? null,
    inviteTitle: partial.inviteTitle ?? null,
    inviteDay: partial.inviteDay ?? null,
    inviteWeekday: partial.inviteWeekday ?? null,
    inviteInDays: partial.inviteInDays ?? null,
    inviteMonth: partial.inviteMonth ?? null,
    inviteDayOfMonth: partial.inviteDayOfMonth ?? null,
    inviteTime: partial.inviteTime ?? null,
    invitePlace: partial.invitePlace ?? null,
    inviteNote: partial.inviteNote ?? null,
    inviteGoingCharacterIds: (partial.inviteGoingCharacterIds ?? []).filter(
      (id): id is string => typeof id === 'string'
    ),
  };
  return resolveSurfaces(surfacesFromModel(fields, [...cast], clock), people);
}

/** Nothing finished yet: not worth sending. */
export function isEmptyDraft(draft: BeatDraft): boolean {
  return !draft.headline && draft.surfaces.length === 0 && !draft.narrative;
}
