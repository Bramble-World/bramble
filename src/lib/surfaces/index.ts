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
  DM_TYPE,
  DM_VERSION,
  dmFromModel,
  dmHistoryLine,
  dmPayloadSchema,
  dmPersonIds,
  resolveDm,
} from './dm.surface';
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
  [DM_TYPE]: define({
    version: DM_VERSION,
    schema: dmPayloadSchema,
    personIds: dmPersonIds,
    resolve: resolveDm,
  }),
};

/** What the turn prompt lets the model choose from. `none` means text only. */
export const SURFACE_KINDS = ['none', IMESSAGE_TYPE] as const;

/**
 * With phone apps (`PHONE_APPS`, and an app that can show them:
 * `clientShowsPhoneApps`): DMs too. A separate list, so the usual turn schema
 * is exactly what it was for everyone else.
 */
export const PHONE_APP_SURFACE_KINDS = [...SURFACE_KINDS, DM_TYPE] as const;
export type SurfaceKind = (typeof PHONE_APP_SURFACE_KINDS)[number];

/** The flattened surface fields of the turn output. */
export type SurfaceModelFields = ImessageModelFields & { surfaceKind: SurfaceKind };

/**
 * What the model asked to show, validated, ready to store.
 *
 * The model picks at most one surface per turn for now; the table and the API
 * already carry a list, so a turn with two (an email with a boarding pass
 * attached) is a prompt change, not a schema one.
 */
export function surfacesFromModel(
  fields: SurfaceModelFields,
  cast: SurfaceCastMember[]
): NewTurnSurface[] {
  switch (fields.surfaceKind) {
    case 'none':
      return [];
    case IMESSAGE_TYPE: {
      const surface = imessageFromModel(fields, cast);
      return surface ? [surface] : [];
    }
    case DM_TYPE: {
      const surface = dmFromModel(fields, cast);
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
    case DM_TYPE:
      return dmHistoryLine(surface);
  }
}

/**
 * What an app that can't show phone apps is sent instead: a DM as the same
 * person's texts, so the beat still reads, and never a type it doesn't know.
 * Only a reader whose app was gated (`clientShowsPhoneApps`) is written a DM,
 * so this is for that reader opening the same story on an older app.
 */
export function withoutPhoneApps(surfaces: ResolvedSurface[]): ResolvedSurface[] {
  return surfaces.map((surface) =>
    surface.type === DM_TYPE
      ? {
          type: IMESSAGE_TYPE,
          clockTime: surface.clockTime,
          dateLabel: surface.dateLabel,
          notifications: surface.messages.map((m) => ({ sender: surface.sender, text: m.text })),
        }
      : surface
  );
}
