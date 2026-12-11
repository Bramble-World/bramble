/**
 * Where a story is in its length, which decides what the turn prompt allows.
 *
 * The model decides when a story ends; this only bounds it. Before the closing
 * window an ending is refused, inside it the model may end the story when it
 * lands, and at the last beat it must. A soft budget rather than an outline, so
 * a story can run a few beats long when the ending is not there yet.
 *
 * The first story is the exception: it ends on its target beat exactly
 * (`FIRST_STORY_BEATS`), and the beats before it are told how far off it is,
 * so it builds to an ending rather than stopping (`beatsToEnding`).
 */
export type StoryPhase = 'open' | 'closing' | 'must_end';

/** Beats either side of the target: the window opens this many before it and closes this many after. */
export const CLOSING_WINDOW = 4;

/**
 * The first story's last beat, kept as its `targetBeats`: the first beat on the
 * desk, right after signing up, is the ending. 5 for everyone since 2026-11-27
 * (the user's call), ending the 5-against-10 test of 2026-11-25: 5 got more
 * players to a second story, and the goal is getting them to the story made from
 * their own life as soon as possible. First stories written at 10 before then
 * keep their length. Each first story's beats still carry `first_story_beats` in
 * analytics (docs/metrics.md).
 */
export const FIRST_STORY_BEATS = 5;

/** How many beats before a fixed ending the turn prompt starts counting down to it. */
export const BUILD_UP_BEATS = 5;

/**
 * The earliest beat that may be the ending, and the beat that must be. 1-based
 * positions in the playthrough, counting a scripted first beat.
 */
export type EndingBounds = { earliest: number; latest: number };

/**
 * A story's ending bounds. The first story (the one written from a scripted
 * opening, `storylines.opening_id`) ends exactly on its `targetBeats`; every
 * other one between four beats either side of it.
 */
export function endingBounds(story: {
  targetBeats: number;
  openingId: string | null;
}): EndingBounds {
  if (story.openingId !== null) {
    return { earliest: story.targetBeats, latest: story.targetBeats };
  }
  return {
    earliest: story.targetBeats - CLOSING_WINDOW,
    latest: story.targetBeats + CLOSING_WINDOW,
  };
}

/** `beat` is the 1-based position of the beat about to be written. */
export function storyPhase(beat: number, bounds: EndingBounds): StoryPhase {
  if (beat >= bounds.latest) return 'must_end';
  if (beat >= bounds.earliest) return 'closing';
  return 'open';
}

/**
 * Early endings (2026-12-11, the product owner's call: a story whose central
 * relationship the reader has burned shouldn't pad out its length). The one
 * signal the server has is a block (`story_turns.blocked_by_character_id`,
 * blocks.ts): once someone has blocked the reader, the story may end before
 * its closing window opens. The model decides whether that relationship was
 * what the story is about, as it decides the moment inside the window; this
 * only bounds it.
 *
 * Never the first story (it ends on its fixed beat, in onboarding), never a
 * story for two (the other player's side goes on), and never before the
 * fallout has had `EARLY_ENDING_FALLOUT_BEATS` beats or the story
 * `EARLY_ENDING_EARLIEST`.
 */
export const EARLY_ENDING_FALLOUT_BEATS = 2;
export const EARLY_ENDING_EARLIEST = 6;

/**
 * Whether the beat about to be written (`beat`, 1-based) may be the ending
 * although the story's phase is still open. `blockedAt` holds the 1-based
 * positions of the beats on which someone blocked the reader.
 */
export function mayEndEarly({
  beat,
  blockedAt,
  firstStory,
  duet,
}: {
  beat: number;
  blockedAt: readonly number[];
  firstStory: boolean;
  duet: boolean;
}): boolean {
  if (firstStory || duet || blockedAt.length === 0) return false;
  if (beat < EARLY_ENDING_EARLIEST) return false;
  return beat - Math.min(...blockedAt) > EARLY_ENDING_FALLOUT_BEATS;
}

/**
 * For a story whose ending is a fixed beat, how many beats after this one it
 * comes, in the last `BUILD_UP_BEATS` before it: on a 10-beat first story, 5 on
 * beat 5 and 1 on beat 9. Null otherwise — a story with a window decides its own
 * moment, and one far from its end has no reason to hear about it.
 */
export function beatsToEnding(beat: number, bounds: EndingBounds): number | null {
  if (bounds.earliest !== bounds.latest) return null;
  const left = bounds.latest - beat;
  return left >= 1 && left <= BUILD_UP_BEATS ? left : null;
}

/**
 * Episodes (2026-12-04, the user's call): a pool or ChatGPT story started while
 * `EPISODES` covers the player is a season of four episodes of about five
 * beats. Each episode ends when its moment lands, somewhere in its beats 4–6,
 * on a hook, and the app shows a break ("end of episode 2") before the next
 * one; the fourth ends the story with its real ending, so a story is still
 * 16–24 beats. Whether a playthrough is episodic is fixed when it starts
 * (`storyline_sessions.episodic`), so flipping the switch never changes a
 * story mid-way. Stories for two never have episodes.
 *
 * The first story as a season (2026-12-07, the user's call): on an app that
 * can show its break (`clientPlaysFirstSeason`), the first story is episode 1
 * of the player's life. Its episode 1 is pinned to exactly
 * `FIRST_EPISODE_BEATS` (the 5 beats the first story was), counting the
 * scripted beat, and ends on a hook. Its beats before the fifth are written
 * exactly as the short first story's (`turn.generate`, `beatsToEnding`; the
 * turn service tells the writer no episode until the fifth); episodes 2–4 are any season's (4–6 beats),
 * and the fourth ends the story. Below that build the first story is not
 * episodic, and ends on beat 5 as before.
 *
 * The same shape as the ending window: the model decides when an episode
 * ends; this only bounds it.
 */
export const EPISODES_PER_STORY = 4;

/** The earliest beat of an episode that may end it, and the beat that must. */
export const EPISODE_EARLIEST = 4;
export const EPISODE_LATEST = 6;

/** Where the beat about to be written is in an episodic story. */
export type EpisodePlan = {
  /** 1-based. */
  number: number;
  of: number;
  /** 1-based position of this beat within its episode. */
  beat: number;
  /**
   * Whether this beat may or must end its episode. In the last episode, the
   * story itself: its end is the story's ending (`isEnding`).
   */
  phase: StoryPhase;
  /** The last episode, which ends with the story. */
  last: boolean;
  /** On an episode's first beat, the hook the one before ended on, if it had one. */
  previousHook: string | null;
};

/**
 * The first season's episode 1: exactly this many beats, the scripted one
 * included, as the short first story was (`FIRST_STORY_BEATS`).
 */
export const FIRST_EPISODE_BEATS = FIRST_STORY_BEATS;

/**
 * The plan for the next beat, from the beats already written, oldest first.
 * Pure. An episode is counted from the beat after the last one that ended an
 * episode; past the fourth (which can't happen: the fourth ends the story) it
 * stays the fourth.
 */
export function episodePlan(
  written: ReadonlyArray<{ endsEpisode?: boolean; episodeHook?: string | null }>,
  { firstSeason = false }: { firstSeason?: boolean } = {}
): EpisodePlan {
  let ended = 0;
  let lastEnd = 0;
  let hook: string | null = null;
  written.forEach((turn, i) => {
    if (!turn.endsEpisode) return;
    ended += 1;
    lastEnd = i + 1;
    hook = turn.episodeHook ?? null;
  });
  const number = Math.min(ended + 1, EPISODES_PER_STORY);
  const beat = written.length + 1 - lastEnd;
  // The first season's episode 1 ends on its fifth beat exactly, as the short
  // first story did; every other episode in its 4–6 window.
  const pinned = firstSeason && number === 1;
  const bounds = pinned
    ? { earliest: FIRST_EPISODE_BEATS, latest: FIRST_EPISODE_BEATS }
    : { earliest: EPISODE_EARLIEST, latest: EPISODE_LATEST };
  return {
    number,
    of: EPISODES_PER_STORY,
    beat,
    phase: storyPhase(beat, bounds),
    last: number === EPISODES_PER_STORY,
    previousHook: beat === 1 ? hook : null,
  };
}

/**
 * Whether the first story's gates hold for a beat: no pauses, no email or
 * boarding pass, no phone apps, no plans. The first story is played on the
 * phone in onboarding, as texts. As a season (2026-12-07), only its episode 1
 * is: from episode 2 it's any season, and the other rules (a pause's first
 * day and first beats, an account for phone apps) still apply as they would.
 * `episode` is the beat's episode in an episodic playthrough, null otherwise.
 */
export function firstStoryGatesHold(
  story: { openingId: string | null },
  episode: number | null
): boolean {
  return story.openingId !== null && (episode === null || episode <= 1);
}

/**
 * The story's own phase in an episodic story: open until the last episode,
 * whose window is the story's ending window.
 */
export function episodicStoryPhase(plan: EpisodePlan): StoryPhase {
  return plan.last ? plan.phase : 'open';
}

/**
 * Whether the beat just written ends its episode: never before the episode's
 * window or in the last episode (whose end is the story's ending), as the model
 * says inside the window, and always on the window's last beat, whatever it
 * said, so an episode can't run on. Never on the story's ending
 * (`chk_story_turns_ends_episode`).
 */
export function beatEndsEpisode(plan: EpisodePlan, modelSays: boolean, isEnding = false): boolean {
  // An early ending (`mayEndEarly`) ends the story, whatever episode it is in.
  if (isEnding || plan.last || plan.phase === 'open') return false;
  return plan.phase === 'must_end' || modelSays;
}

/** An episode's hook line as the app shows it: one lowercase line, at most this long. */
export const EPISODE_HOOK_MAX = 80;

export function cleanEpisodeHook(hook: string | null | undefined): string | null {
  const line = (hook ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!line) return null;
  if (line.length <= EPISODE_HOOK_MAX) return line;
  // Cut at a word, so it never ends mid-word.
  const cut = line.slice(0, EPISODE_HOOK_MAX - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).trimEnd()}…`;
}
