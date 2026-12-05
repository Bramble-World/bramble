import { env } from '@/env';
import { writesPhoneApps } from '@/lib/phone/rollout';
import { SURFACE_GROUPS, SURFACE_KINDS, type SurfaceGroupName, type SurfaceKind } from '.';

/**
 * Which surface kinds the beat writer may use for this reader, on this app.
 *
 * One place for every gated kind, so the writer only ever sees what the
 * reader's app can show: each kind beyond `SURFACE_KINDS` comes with its own
 * switch and its own client gate, and both must hold. Whoever adds a gated
 * kind adds a field to `SurfaceAudience` and a line below.
 */
export type SurfaceAudience = {
  /** Whether the player is an admin (`assertMayPlay` read it). */
  isAdmin: boolean;
  /**
   * The app asking can show an email and a boarding pass
   * (`clientShowsMoreSurfaces`). Absent, it can't: the reply sweep and every
   * caller but the turn route leave it unset.
   */
  moreSurfaces?: boolean;
  /**
   * The story is the first one (`storylines.openingId`): onboarding plays it on
   * the phone alone, with no laptop or passport, so it never gets either.
   */
  firstStory: boolean;
  /**
   * The next story's free first beat: the app holds it back and lands it on
   * the phone in its transition into the new story, so it is never either.
   */
  nextStoryOpening?: boolean;
  /**
   * The app asking can show phone apps (`clientShowsPhoneApps`, iOS build
   * `MIN_IOS_BUILD_FOR_PHONE_APPS` and later). Absent, it can't: the reply
   * sweep and every caller but the turn route leave it unset.
   */
  phoneApps?: boolean;
  /** A guest (`assertMayPlay`): never written DMs or money, as they have no phone history. */
  isGuest?: boolean;
};

export type MoreSurfacesRollout = 'admins' | 'on' | 'off';

/** Whether `MORE_SURFACES` covers this player. */
export function moreSurfacesCovers(
  isAdmin: boolean,
  rollout: MoreSurfacesRollout = env.MORE_SURFACES
): boolean {
  if (rollout === 'off') return false;
  if (rollout === 'on') return true;
  return isAdmin;
}

/** Whether this reader is offered an email and a boarding pass, with the rules that go with them. */
export function offersMoreSurfaces(
  audience: SurfaceAudience,
  rollout: MoreSurfacesRollout = env.MORE_SURFACES
): boolean {
  return (
    audience.moreSurfaces === true &&
    !audience.firstStory &&
    audience.nextStoryOpening !== true &&
    moreSurfacesCovers(audience.isAdmin, rollout)
  );
}

/**
 * Each group's gate: whether this reader, on this app, may be written its
 * kinds. A new group adds its line (and its field on `SurfaceAudience`).
 */
const GATES: Record<
  SurfaceGroupName,
  (audience: SurfaceAudience, rollout: MoreSurfacesRollout) => boolean
> = {
  more_surfaces: offersMoreSurfaces,
  // DMs and tab: `PHONE_APPS` covers the player, the app can show them, an account
  // (`writesPhoneApps`, the same decision as `/api/me`'s `phoneApps`), and
  // not the first story, which onboarding plays on the phone as texts, nor
  // the next story's held first beat, which the app's transition lands as texts.
  phone_apps: (audience) =>
    !audience.firstStory &&
    audience.nextStoryOpening !== true &&
    writesPhoneApps(
      { isAdmin: audience.isAdmin, isGuest: audience.isGuest === true },
      audience.phoneApps
    ),
};

/** The kinds this reader may be written: `SURFACE_KINDS`, then each group whose gate holds, in a fixed order. */
export function receivableSurfaceKinds(
  audience: SurfaceAudience,
  rollout: MoreSurfacesRollout = env.MORE_SURFACES
): readonly SurfaceKind[] {
  const groups = SURFACE_GROUPS.filter((group) => GATES[group.name](audience, rollout));
  return groups.length
    ? [...SURFACE_KINDS, ...groups.flatMap((group) => group.kinds)]
    : SURFACE_KINDS;
}
