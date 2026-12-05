import type { z } from 'zod';
import {
  IMESSAGE_TYPE,
  IMESSAGE_VERSION,
  imessageFromModel,
  imessageHistoryLine,
  imessagePayloadSchema,
  imessagePersonIds,
  resolveImessage,
  type ImessageModelFields,
} from './imessage.surface';
import {
  EMAIL_TYPE,
  EMAIL_VERSION,
  emailFromModel,
  emailHistoryLine,
  emailPayloadSchema,
  emailPersonIds,
  resolveEmail,
  type EmailModelFields,
} from './email.surface';
import {
  BOARDING_PASS_TYPE,
  BOARDING_PASS_VERSION,
  boardingPassFromModel,
  boardingPassHistoryLine,
  boardingPassPayloadSchema,
  resolveBoardingPass,
  type BoardingPassModelFields,
} from './boarding-pass.surface';
import {
  DM_TYPE,
  DM_VERSION,
  dmFromModel,
  dmHistoryLine,
  dmPayloadSchema,
  dmPersonIds,
  resolveDm,
} from './dm.surface';
import {
  CALENDAR_INVITE_TYPE,
  CALENDAR_INVITE_VERSION,
  calendarInviteFromModel,
  calendarInviteHistoryLine,
  calendarInvitePayloadSchema,
  calendarInvitePersonIds,
  resolveCalendarInvite,
  type CalendarInviteModelFields,
  type PlanClock,
} from './calendar-invite.surface';
import type {
  NewTurnSurface,
  ResolvedSurface,
  StoredTurnSurface,
  SurfaceCastMember,
  SurfacePerson,
} from './surfaces.types';

export type * from './surfaces.types';

/**
 * The registry: one entry per surface type.
 *
 * Adding a surface is an entry here, its own `*.surface.ts`, a member of
 * `ResolvedSurface`, a case in `surfaceHistoryLine` and in the view — and never
 * a migration, because `turn_surfaces.type` is text and `payload` is jsonb.
 */
type Definition<Payload> = {
  version: number;
  schema: z.ZodType<Payload>;
  personIds: (payload: Payload) => string[];
  resolve: (payload: Payload, people: ReadonlyMap<string, SurfacePerson>) => ResolvedSurface | null;
};

/** Erases each definition's payload type so they can share one map. */
function define<Payload>(definition: Definition<Payload>) {
  return {
    version: definition.version,
    read(payload: unknown) {
      const parsed = definition.schema.safeParse(payload);
      if (!parsed.success) return null;
      return {
        personIds: definition.personIds(parsed.data),
        resolve: (people: ReadonlyMap<string, SurfacePerson>) =>
          definition.resolve(parsed.data, people),
      };
    },
  };
}

const REGISTRY: Record<string, ReturnType<typeof define>> = {
  [IMESSAGE_TYPE]: define({
    version: IMESSAGE_VERSION,
    schema: imessagePayloadSchema,
    personIds: imessagePersonIds,
    resolve: resolveImessage,
  }),
  [EMAIL_TYPE]: define({
    version: EMAIL_VERSION,
    schema: emailPayloadSchema,
    personIds: emailPersonIds,
    resolve: resolveEmail,
  }),
  [BOARDING_PASS_TYPE]: define({
    version: BOARDING_PASS_VERSION,
    schema: boardingPassPayloadSchema,
    personIds: () => [],
    resolve: resolveBoardingPass,
  }),
  [DM_TYPE]: define({
    version: DM_VERSION,
    schema: dmPayloadSchema,
    personIds: dmPersonIds,
    resolve: resolveDm,
  }),
  [CALENDAR_INVITE_TYPE]: define({
    version: CALENDAR_INVITE_VERSION,
    schema: calendarInvitePayloadSchema,
    personIds: calendarInvitePersonIds,
    resolve: resolveCalendarInvite,
  }),
};

/**
 * What the turn prompt lets the model choose from by default: every reader,
 * every app. `none` means text only. Which further kinds a reader may be
 * written is `receivableSurfaceKinds` (receivable.ts).
 */
export const SURFACE_KINDS = ['none', IMESSAGE_TYPE] as const;

/**
 * The gated surface kinds, in groups that come and go together: each is
 * offered only through `receivableSurfaceKinds` (its own switch and client
 * gate), and adds `.<name>` to the beat writer's name (`turnPromptFor`).
 *
 * **The extension point** for a new gated kind (`dm_messages` next): a group
 * here (`{ name: 'phone_apps', kinds: [DM_TYPE] }`), its gate in
 * receivable.ts, its prompt part in turn.prompt.ts (`GROUP_PROMPTS`: how it is
 * described and its rules), its fixture in fixtures.ts, plus what any new kind
 * needs: its `*.surface.ts`, a case in `surfacesFromModel`, and its fields in
 * the schema and beat-draft.ts if it has its own.
 */
export const SURFACE_GROUPS = [
  { name: 'more_surfaces', kinds: [EMAIL_TYPE, BOARDING_PASS_TYPE] },
  // Phone apps: DMs (gleam), then calendar invites (soon). Gated by
  // `PHONE_APPS`, the app's build and an account; every app of the phone
  // comes and goes together.
  { name: 'phone_apps', kinds: [DM_TYPE, CALENDAR_INVITE_TYPE] },
] as const;
export type SurfaceGroupName = (typeof SURFACE_GROUPS)[number]['name'];

/**
 * Every kind the writer can ever be offered, whatever the switches and the
 * app: `SURFACE_KINDS`, then every group's.
 */
export const ALL_SURFACE_KINDS = [
  ...SURFACE_KINDS,
  ...SURFACE_GROUPS.flatMap((group) => group.kinds),
] as const;
export type SurfaceKind = (typeof ALL_SURFACE_KINDS)[number];

export { EMAIL_TYPE, BOARDING_PASS_TYPE, DM_TYPE, CALENDAR_INVITE_TYPE };
export type { PlanClock };

/**
 * The flattened surface fields of the turn output. A kind's own fields are
 * optional: the writer has them only when that kind was offered.
 */
export type SurfaceModelFields = ImessageModelFields &
  Partial<EmailModelFields & BoardingPassModelFields & CalendarInviteModelFields> & {
    surfaceKind: SurfaceKind;
  };

/**
 * What the model asked to show, validated, ready to store.
 *
 * The model picks at most one surface per turn for now; the table and the API
 * already carry a list, so a turn with two (an email with a boarding pass
 * attached) is a prompt change, not a schema one.
 */
export function surfacesFromModel(
  fields: SurfaceModelFields,
  cast: SurfaceCastMember[],
  /**
   * When and where the beat is being written, for an invite's real date.
   * Without it an invite can't be dated, and is dropped.
   */
  clock?: PlanClock
): NewTurnSurface[] {
  switch (fields.surfaceKind) {
    case 'none':
      return [];
    case IMESSAGE_TYPE: {
      const surface = imessageFromModel(fields, cast);
      return surface ? [surface] : [];
    }
    case EMAIL_TYPE: {
      const surface = emailFromModel(
        {
          emailFromCharacterId: fields.emailFromCharacterId ?? null,
          emailFrom: fields.emailFrom ?? null,
          emailTimeLabel: fields.emailTimeLabel ?? null,
          emailSubject: fields.emailSubject ?? null,
          emailBody: fields.emailBody ?? null,
        },
        cast
      );
      return surface ? [surface] : [];
    }
    case BOARDING_PASS_TYPE: {
      const surface = boardingPassFromModel({
        tripFromCode: fields.tripFromCode ?? null,
        tripFromCity: fields.tripFromCity ?? null,
        tripToCode: fields.tripToCode ?? null,
        tripToCity: fields.tripToCity ?? null,
        tripDateLabel: fields.tripDateLabel ?? null,
        tripBoardsLabel: fields.tripBoardsLabel ?? null,
        tripGate: fields.tripGate ?? null,
        tripSeat: fields.tripSeat ?? null,
        tripFlight: fields.tripFlight ?? null,
        tripWhenLabel: fields.tripWhenLabel ?? null,
      });
      return surface ? [surface] : [];
    }
    case DM_TYPE: {
      const surface = dmFromModel(fields, cast);
      return surface ? [surface] : [];
    }
    case CALENDAR_INVITE_TYPE: {
      const surface = calendarInviteFromModel(
        {
          inviteFromCharacterId: fields.inviteFromCharacterId ?? null,
          inviteTitle: fields.inviteTitle ?? null,
          inviteDay: fields.inviteDay ?? null,
          inviteWeekday: fields.inviteWeekday ?? null,
          inviteInDays: fields.inviteInDays ?? null,
          inviteMonth: fields.inviteMonth ?? null,
          inviteDayOfMonth: fields.inviteDayOfMonth ?? null,
          inviteTime: fields.inviteTime ?? null,
          invitePlace: fields.invitePlace ?? null,
          inviteNote: fields.inviteNote ?? null,
          inviteGoingCharacterIds: fields.inviteGoingCharacterIds ?? [],
        },
        cast,
        fields.clockTime,
        clock
      );
      return surface ? [surface] : [];
    }
  }
}

/**
 * Reads stored rows back. A row of a type this build does not know, of a
 * version it cannot read, or whose payload no longer fits its schema is
 * skipped: one unreadable surface must never make a turn unplayable.
 */
function readable(stored: StoredTurnSurface) {
  const entry = REGISTRY[stored.type];
  if (!entry || entry.version !== stored.version) return null;
  return entry.read(stored.payload);
}

/** Every person the stored surfaces mention, so they can be looked up in one query. */
export function surfacePersonIds(stored: StoredTurnSurface[]): string[] {
  return [...new Set(stored.flatMap((s) => readable(s)?.personIds ?? []))];
}

export function resolveSurfaces(
  stored: StoredTurnSurface[],
  people: ReadonlyMap<string, SurfacePerson>
): ResolvedSurface[] {
  return stored.flatMap((s) => {
    const resolved = readable(s)?.resolve(people);
    return resolved ? [resolved] : [];
  });
}

/** One line about a surface, for prompts that need to remember what was on screen. */
export function surfaceHistoryLine(surface: ResolvedSurface): string {
  switch (surface.type) {
    case IMESSAGE_TYPE:
      return imessageHistoryLine(surface);
    case EMAIL_TYPE:
      return emailHistoryLine(surface);
    case BOARDING_PASS_TYPE:
      return boardingPassHistoryLine(surface);
    case DM_TYPE:
      return dmHistoryLine(surface);
    case CALENDAR_INVITE_TYPE:
      return calendarInviteHistoryLine(surface);
  }
}

/**
 * What an app that can't show phone apps is sent instead, so it never gets a
 * type it doesn't know: a DM as the same person's texts, so the beat still
 * reads; a calendar invite not at all (the beat's narrative and its choices
 * still say what it is, and an app that can't show the calendar has nowhere to
 * put it). Only a reader whose app was gated (`clientShowsPhoneApps`) is
 * written either, so this is for that reader opening the same story on an
 * older app.
 */
export function withoutPhoneApps(surfaces: ResolvedSurface[]): ResolvedSurface[] {
  return surfaces.flatMap((surface): ResolvedSurface[] => {
    if (surface.type === DM_TYPE) {
      return [
        {
          type: IMESSAGE_TYPE,
          clockTime: surface.clockTime,
          dateLabel: surface.dateLabel,
          notifications: surface.messages.map((m) => ({ sender: surface.sender, text: m.text })),
        },
      ];
    }
    if (surface.type === CALENDAR_INVITE_TYPE) return [];
    return [surface];
  });
}
