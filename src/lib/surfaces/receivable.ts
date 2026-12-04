import { env } from '@/env';
import { BOARDING_PASS_TYPE, EMAIL_TYPE, SURFACE_KINDS, type SurfaceKind } from '.';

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

/** The kinds this reader may be written, `SURFACE_KINDS` first, in a fixed order. */
export function receivableSurfaceKinds(
  audience: SurfaceAudience,
  rollout: MoreSurfacesRollout = env.MORE_SURFACES
): readonly SurfaceKind[] {
  return offersMoreSurfaces(audience, rollout)
    ? [...SURFACE_KINDS, EMAIL_TYPE, BOARDING_PASS_TYPE]
    : SURFACE_KINDS;
}
