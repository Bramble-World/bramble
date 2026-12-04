/**
 * "who's in your life?": the people a player has met across all their
 * stories, in two sections. Pure.
 *
 * Unit 5 of the life build. The sections come from cast tiers
 * (`persons.cast_tier`, `cast.ts`), but the tiers' names never reach the
 * client: `yourPeople` is the main cast, `aroundYou` the supporting cast, and
 * extras (and anyone not yet judged) aren't shown at all. Earned only through
 * play: nothing here, and no endpoint, lets the player change it.
 */

import { MAIN_CAST_MAX, type CastTier } from './cast';
import type { StandingOnScreen } from './on-screen';

/** At most this many in "your people": the main cast's cap. */
export const YOUR_PEOPLE_MAX = MAIN_CAST_MAX;

/** At most this many "around you", the most recently seen. */
export const AROUND_YOU_MAX = 30;

/** Someone the player has met in at least one of their stories. */
export type LifePerson = {
  personId: string;
  name: string;
  tier: CastTier | null;
  /** What they are to the player ("ex", "oldest friend"), or null when unrecorded. */
  relationshipType: string | null;
  /** The latest story the player met them in, by when that playthrough was last played. */
  lastSeenIn: { storylineId: string; title: string; at: Date };
  standing: StandingOnScreen;
};

export type PeopleInYourLife = {
  yourPeople: LifePerson[];
  aroundYou: LifePerson[];
};

/** Most recently seen first; then by name, so the order is stable. */
function byLastSeen(a: LifePerson, b: LifePerson): number {
  return (
    b.lastSeenIn.at.getTime() - a.lastSeenIn.at.getTime() ||
    a.name.localeCompare(b.name) ||
    a.personId.localeCompare(b.personId)
  );
}

/**
 * The two sections from everyone met. The main cast is capped at five when
 * it's tiered, so the cap here only holds if that ever slipped: anyone over it
 * (the least recently seen) is shown around you rather than dropped.
 */
export function peopleInYourLife(met: readonly LifePerson[]): PeopleInYourLife {
  const main = met.filter((p) => p.tier === 'main').sort(byLastSeen);
  const yourPeople = main.slice(0, YOUR_PEOPLE_MAX);
  const aroundYou = [...main.slice(YOUR_PEOPLE_MAX), ...met.filter((p) => p.tier === 'supporting')]
    .sort(byLastSeen)
    .slice(0, AROUND_YOU_MAX);
  return { yourPeople, aroundYou };
}
