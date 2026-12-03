/**
 * Who a player's life is about: the cast, in a TV show's tiers.
 *
 * - main: the people the player comes back for (a best friend, an ex, a parent
 *   who shapes them). At most `MAIN_CAST_MAX` at once.
 * - supporting: recurring, but secondary.
 * - extra: there for a scene, and never needed again.
 *
 * Pure: no database, no clock. A model judges each story's cast when it ends;
 * this decides what that judgment does to the tiers already held, so a later
 * story can't quietly demote someone. The main cast's cap is the one way down.
 */

export const CAST_TIERS = ['extra', 'supporting', 'main'] as const;
export type CastTier = (typeof CAST_TIERS)[number];

/** The main cast's size, as a show's regulars. A sixth steps the least involved down. */
export const MAIN_CAST_MAX = 5;

/**
 * Total movement in someone's standing, summed over every change (each scale's
 * step, unsigned), at which they matter enough to be at least supporting.
 */
export const SUPPORTING_MOVEMENT = 10;

const rank = (tier: CastTier) => CAST_TIERS.indexOf(tier);

/** The higher of the tiers given; null when none is. */
export function highestTier(...tiers: (CastTier | null | undefined)[]): CastTier | null {
  let best: CastTier | null = null;
  for (const tier of tiers) {
    if (tier && (best === null || rank(tier) > rank(best))) best = tier;
  }
  return best;
}

/** What the record alone says about someone, whatever the model thought. */
export type CastSignals = {
  /** They remember something about the player (`person_standings.memory`). */
  hasMemory: boolean;
  /** Unsigned steps summed over all their standing changes. */
  movement: number;
  /** The character the other player of a story for two plays. */
  isDuetPartner: boolean;
};

/** The least someone's record allows: a duet partner is main, anyone who moved or remembers is supporting. */
export function floorTier(signals: CastSignals): CastTier | null {
  if (signals.isDuetPartner) return 'main';
  if (signals.hasMemory || signals.movement >= SUPPORTING_MOVEMENT) return 'supporting';
  return null;
}

/**
 * Someone's tier after a story is judged: the highest of what they held, what
 * the model judged and what their record allows. A story where a main
 * character barely appears doesn't make them an extra.
 */
export function combineTier(
  existing: CastTier | null,
  judged: CastTier | null,
  signals: CastSignals
): CastTier | null {
  return highestTier(existing, judged, floorTier(signals));
}

/** One main cast member, with what decides who stays when there are too many. */
export type MainCastMember = {
  personId: string;
  isDuetPartner: boolean;
  /** When they were last cast in a story (their newest character); null if never. */
  lastAppearedAt: Date | null;
  movement: number;
};

/**
 * Who steps down to supporting when the main cast is over `MAIN_CAST_MAX`: the
 * least involved. Involvement is, in order: having appeared most recently, then
 * being the other player of a story for two, then how much their standing has
 * moved, then the id, so the same cast always gives the same answer. Recency
 * comes first so the main cast follows the stories being played: ranked first,
 * a few stories for two would hold the main cast for good.
 */
export function capMainCast(members: readonly MainCastMember[], max = MAIN_CAST_MAX): string[] {
  if (members.length <= max) return [];
  const ordered = [...members].sort(
    (a, b) =>
      (b.lastAppearedAt?.getTime() ?? -Infinity) - (a.lastAppearedAt?.getTime() ?? -Infinity) ||
      Number(b.isDuetPartner) - Number(a.isDuetPartner) ||
      b.movement - a.movement ||
      (a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0)
  );
  return ordered.slice(max).map((member) => member.personId);
}
