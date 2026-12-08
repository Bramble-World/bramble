/**
 * What the player is shown of how people see them. Pure.
 *
 * Unit 3 of the life build ("standing on screen"): People shows a thin bar and
 * the person's `line`, the Person sheet adds what they remember, and a beat can
 * say "{name} will remember that". Only closeness reaches the screen, and only
 * as a 10-cell bar: trust, tension, the 0–100 numbers and facts never leave the
 * server (`src/docs/invariants.md` §5).
 */

import { baselineFor, clampScale } from './standing';
import { withoutUnmet } from './shown';

/** Cells in the bar. Closeness 0–100 becomes 0–10 cells, to the nearest. */
export const STANDING_CELLS = 10;

/**
 * How far closeness must move in one decision for the beat after it to say
 * they'll remember it, either way. A new memory always counts.
 */
export const REMEMBER_CLOSENESS = 5;

/** A person's standing as the screen shows it: the bar, and words or null. */
export type StandingOnScreen = {
  cells: number;
  /** Where they stand, in a few words. Null before any is recorded: show the relationship. */
  line: string | null;
  /** The one thing they'd bring up. Null until there is one. */
  remembers: string | null;
  /**
   * Which way closeness last moved, from the latest change in this story. Null
   * before any, or when it didn't. `drifting` (grey, never red) while they've
   * drifted for not being seen (`DRIFTING_MARK` or more) and no choice has
   * moved them since.
   */
  moved: StandingMoved;
};

/** Which way a change moved closeness: never by how much. */
export type Moved = 'closer' | 'further' | null;

/** How a standing on screen last moved: a choice's way, or drifting for not being seen. */
export type StandingMoved = Moved | 'drifting';

/**
 * Closeness points of drift at which the bar says `drifting`: about three days
 * past the grace period. Smaller than a cell, so the mark can come before the
 * bar visibly moves: it says why it will.
 */
export const DRIFTING_MARK = 3;

/** The latest recorded change, as the mark reads it. */
export type LatestChange = { closenessDelta: number; source: 'consequence' | 'backfill' | 'drift' };

/**
 * How the bar last moved: `drifting` while drift not yet written down is at
 * least `DRIFTING_MARK` (`pendingDrift`, from `driftedStanding`), or while the
 * latest change is drift written down when they were seen again and nothing
 * has moved them since (a smaller drift shows nothing, never `further`);
 * otherwise the latest change's direction (`movedBy`).
 */
export function movedFor(pendingDrift: number, latest: LatestChange | null): StandingMoved {
  if (pendingDrift >= DRIFTING_MARK) return 'drifting';
  if (latest?.source === 'drift') {
    return -latest.closenessDelta >= DRIFTING_MARK ? 'drifting' : null;
  }
  return movedBy(latest?.closenessDelta ?? null);
}

/** A closeness delta's direction; null for none (or no change at all). */
export function movedBy(closenessDelta: number | null): Moved {
  if (closenessDelta === null || !Number.isFinite(closenessDelta) || closenessDelta === 0) {
    return null;
  }
  return closenessDelta > 0 ? 'closer' : 'further';
}

/** Closeness as cells: whole, 0 to `STANDING_CELLS`. */
export function cellsFor(closeness: number): number {
  if (!Number.isFinite(closeness)) return 0;
  return Math.round((clampScale(closeness) / 100) * STANDING_CELLS);
}

/**
 * One person's standing on screen. With nothing recorded, the bar starts where
 * the consequence step would start them (`baselineFor` the relationship), so it
 * doesn't jump at the first change, and there are no words. Words naming
 * someone in the story the reader hasn't met are dropped (`withoutUnmet`).
 */
export function standingOnScreen(input: {
  /** As of now: closeness already drifted (`driftedStanding`). */
  recorded: { closeness: number; line: string | null; memory: string | null } | null;
  /** The latest recorded change in this story, or null when there is none. */
  latest: LatestChange | null;
  /** Closeness drift not yet written down (`driftedStanding`'s `drift`); 0 when none. */
  pendingDrift?: number;
  relationshipType: string | null;
  unmet: readonly string[];
}): StandingOnScreen {
  const moved = movedFor(input.pendingDrift ?? 0, input.latest);
  if (!input.recorded) {
    return {
      cells: cellsFor(baselineFor(input.relationshipType).closeness),
      line: null,
      remembers: null,
      moved,
    };
  }
  const words = withoutUnmet(
    { line: input.recorded.line, memory: input.recorded.memory, facts: [] },
    input.unmet
  );
  return {
    cells: cellsFor(input.recorded.closeness),
    line: words.line,
    remembers: words.memory,
    moved,
  };
}

/** A recorded change to a standing, as "will remember that" reads it. */
export type SettledChange = {
  id: string;
  personId: string;
  /** The answered turn whose choice made it. */
  turnId: string;
  closenessDelta: number;
  /** The memory this change set, or null when it left it alone. */
  memory: string | null;
  createdAt: Date;
};

/** A decision worth "will remember that": a new memory, or closeness moved by 5+. */
export function worthRemembering(change: SettledChange): boolean {
  return change.memory !== null || Math.abs(change.closenessDelta) >= REMEMBER_CLOSENESS;
}

/**
 * At most one per beat: of the changes worth remembering for people the reader
 * has met, a new memory first, then the biggest move, then the newest.
 */
export function pickRemembered(
  changes: readonly SettledChange[],
  metPersonIds: ReadonlySet<string>
): SettledChange | null {
  const worth = changes.filter((c) => metPersonIds.has(c.personId) && worthRemembering(c));
  if (worth.length === 0) return null;
  return [...worth].sort(
    (a, b) =>
      Number(b.memory !== null) - Number(a.memory !== null) ||
      Math.abs(b.closenessDelta) - Math.abs(a.closenessDelta) ||
      b.createdAt.getTime() - a.createdAt.getTime()
  )[0];
}

/** Someone who will remember a decision, as a beat carries it. */
export type Remembered = {
  person: { id: string; name: string; isSelf: boolean };
  /** What they'll remember, when that decision gave them a new memory the reader may read. */
  memory: string | null;
  /** The answered turn whose choice it was. */
  turnId: string;
  /** Which way that choice moved closeness, or null when it didn't. */
  moved: Moved;
};
