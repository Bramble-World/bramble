/**
 * "Your life" (unit 7 of the life build): the player's own character, as two
 * hidden scales, and the words and cells the screen shows of them. Pure: no
 * database, no clock but the one passed in.
 *
 * - **mood**: low ↔ good.
 * - **social standing** (`social`): out of it ↔ well liked.
 *
 * Kept 0–100 like a person's standing (`standing.ts`) and never shown as a
 * number: the client gets 10 cells, which way it last moved and a word from a
 * small fixed scale. The phone's battery stays the only energy, and there is
 * no fail state: the ends of a scale are just words.
 *
 * Both drift back toward the middle over real time, worked out on read from
 * when they were last set (`drifted`), so nothing runs to move them.
 */

export const STAT_MIN = 0;
export const STAT_MAX = 100;
/** Where a scale rests, and where a player with nothing recorded starts. */
export const STAT_MIDDLE = 50;

/**
 * The most one decision can move either scale, either way. Smaller than a
 * person's step (`MAX_STEP`, 10): a choice is about someone else far more
 * often than about the reader's whole life.
 */
export const MAX_STAT_STEP = 5;

/**
 * How long a scale takes to come halfway back to the middle on its own. A bad
 * night still shows the next day and has mostly faded within a week or two.
 */
export const DRIFT_HALF_LIFE_MS = 4 * 24 * 60 * 60_000;

/** Cells in the bar, as with a person's standing. */
export const STAT_CELLS = 10;

export type LifeStats = { mood: number; social: number };
export type StatName = keyof LifeStats;

/** A model's step, made safe: whole, finite, and no bigger than `MAX_STAT_STEP`. */
export function clampStatStep(step: number | null | undefined): number {
  if (typeof step !== 'number' || !Number.isFinite(step)) return 0;
  return Math.max(-MAX_STAT_STEP, Math.min(MAX_STAT_STEP, Math.round(step)));
}

export function clampStat(value: number): number {
  if (!Number.isFinite(value)) return STAT_MIDDLE;
  return Math.max(STAT_MIN, Math.min(STAT_MAX, Math.round(value)));
}

/**
 * A scale as of `now`, having drifted toward the middle since `since`: halfway
 * back every `DRIFT_HALF_LIFE_MS`. Whole numbers, so the bar and the words
 * never flicker between reads a second apart. A clock running backwards
 * (`now` before `since`) drifts nothing.
 */
export function drifted(value: number, since: Date, now: Date): number {
  const elapsed = Math.max(0, now.getTime() - since.getTime());
  const left = Math.pow(0.5, elapsed / DRIFT_HALF_LIFE_MS);
  return clampStat(STAT_MIDDLE + (value - STAT_MIDDLE) * left);
}

/** Both scales as of `now`. */
export function driftedStats(stats: LifeStats, since: Date, now: Date): LifeStats {
  return { mood: drifted(stats.mood, since, now), social: drifted(stats.social, since, now) };
}

/**
 * The scales after a decision's steps, and what actually moved once the ends
 * are reached (a +5 at 98 moves 2). Applied to the drifted values, so the
 * change log adds up to what the player is shown.
 */
export function applyStatSteps(
  current: LifeStats,
  step: { mood: number | null | undefined; social: number | null | undefined }
): { after: LifeStats; moved: LifeStats } {
  const after = {
    mood: clampStat(current.mood + clampStatStep(step.mood)),
    social: clampStat(current.social + clampStatStep(step.social)),
  };
  return {
    after,
    moved: { mood: after.mood - current.mood, social: after.social - current.social },
  };
}

/** A scale as cells: whole, 0 to `STAT_CELLS`. */
export function statCells(value: number): number {
  return Math.round((clampStat(value) / STAT_MAX) * STAT_CELLS);
}

/**
 * The words, lowest first, one per fifth of the scale. Written for readers
 * from 16, minors among them: light, everyday, never clinical, and nothing a
 * crisis would be described with. The low end of mood is "low", as a friend
 * would say it, and stops there.
 */
export const MOOD_WORDS = ['low', 'kind of meh', 'okay', 'good', 'really good'] as const;
export const SOCIAL_WORDS = [
  'out of it',
  'a bit on the outside',
  'in the mix',
  'liked',
  'well liked',
] as const;

export type MoodWord = (typeof MOOD_WORDS)[number];
export type SocialWord = (typeof SOCIAL_WORDS)[number];

/** Which fifth of the scale a value is in, 0–4. */
export function band(value: number): number {
  return Math.min(4, Math.floor(clampStat(value) / 20));
}

export function moodWord(value: number): MoodWord {
  return MOOD_WORDS[band(value)];
}

export function socialWord(value: number): SocialWord {
  return SOCIAL_WORDS[band(value)];
}

/** Which way a scale last moved: never by how much. */
export type StatMoved = 'up' | 'down' | null;

export function statMoved(delta: number | null | undefined): StatMoved {
  if (typeof delta !== 'number' || !Number.isFinite(delta) || delta === 0) return null;
  return delta > 0 ? 'up' : 'down';
}

/** One scale as the screen shows it. */
export type StatOnScreen = { cells: number; word: string; moved: StatMoved };

export type LifeStatsOnScreen = { mood: StatOnScreen; social: StatOnScreen };

/**
 * Both scales as the screen shows them, from the drifted values and the
 * latest recorded change's deltas (null when there is none to show).
 */
export function statsOnScreen(
  stats: LifeStats,
  lastDeltas: { mood: number; social: number } | null
): LifeStatsOnScreen {
  return {
    mood: {
      cells: statCells(stats.mood),
      word: moodWord(stats.mood),
      moved: statMoved(lastDeltas?.mood),
    },
    social: {
      cells: statCells(stats.social),
      word: socialWord(stats.social),
      moved: statMoved(lastDeltas?.social),
    },
  };
}

/**
 * Below this, social standing favours reconnect stories: "a bit on the
 * outside" and "out of it". The storyteller reads it (`lifeStatsFor`).
 */
export const RECONNECT_BELOW = 40;

export function favoursReconnect(stats: LifeStats): boolean {
  return clampStat(stats.social) < RECONNECT_BELOW;
}

/**
 * How the reader is lately, as a prompt is shown it: words, never numbers.
 * One line, so the beat writer's prompt grows by a sentence.
 */
export function describeLife(stats: LifeStats): string {
  return `mood ${moodWord(stats.mood)}, socially ${socialWord(stats.social)}`;
}

/** Whether mood is low enough for quieter beats and people checking in: the bottom two words. */
export function moodIsLow(stats: LifeStats): boolean {
  return band(stats.mood) <= 1;
}

/**
 * Where a backfill starts a scale, from the word the model picked: inside
 * that word's fifth and short of its outer edge, so one story read one way never
 * starts anyone at an end. An unknown word is the middle.
 */
export function startingValue(word: string | null | undefined, words: readonly string[]): number {
  const at = words.indexOf((word ?? '').trim().toLowerCase());
  if (at < 0) return STAT_MIDDLE;
  return [15, 30, 50, 70, 85][at];
}

/** Longest timeline line kept. The model is asked for far less. */
export const MAX_LINE_CHARS = 80;

/**
 * A timeline line as it's kept: one short line, lowercase at the start (a name
 * keeps its capital), no closing full stop, no quotes around it. Null when
 * nothing is left.
 */
export function cleanLine(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  let line = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/[.!]+$/, '')
    .trim();
  if (!line) return null;
  // Only the plain opening words: a name at the start keeps its capital.
  if (/^(you|your|you're|you've|you'd|the|a|an|it|not|no|nobody|everyone)\b/i.test(line)) {
    line = line[0].toLowerCase() + line.slice(1);
  }
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1).trimEnd()}…` : line;
}

/** Where the reader is in a story told in episodes, as "episode 3 of 4". */
export type CurrentEpisode = { episode: number; episodes: number };

/**
 * The episode the reader is in now: the latest written beat's (so at a break,
 * the episode that just ended, as `episodeBreak.number`), or the first before
 * any beat is written; kept within the season. Null for a story not told in
 * episodes (`storyline_sessions.episodic`), whatever its beats say.
 */
export function currentEpisode(
  story: { episodic: boolean; latestEpisode: number | null | undefined },
  episodes: number
): CurrentEpisode | null {
  if (!story.episodic) return null;
  const latest = story.latestEpisode ?? 1;
  return { episode: Math.max(1, Math.min(episodes, latest)), episodes };
}
