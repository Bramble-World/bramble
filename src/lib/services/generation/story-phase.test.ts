import { describe, expect, it } from 'vitest';
import {
  EARLY_ENDING_EARLIEST,
  EARLY_ENDING_FALLOUT_BEATS,
  mayEndEarly,
  beatEndsEpisode,
  beatsToEnding,
  cleanEpisodeHook,
  endingBounds,
  EPISODE_HOOK_MAX,
  episodePlan,
  episodicStoryPhase,
  FIRST_STORY_BEATS,
  storyPhase,
} from './story-phase';

const pooled = endingBounds({ targetBeats: 20, openingId: null });
const first = endingBounds({ targetBeats: 10, openingId: 'are_you_up' });

describe('storyPhase', () => {
  it('keeps a story open until the closing window', () => {
    expect(storyPhase(1, pooled)).toBe('open');
    expect(storyPhase(15, pooled)).toBe('open');
  });

  it('lets the story close from four beats before the target', () => {
    expect(storyPhase(16, pooled)).toBe('closing');
    expect(storyPhase(23, pooled)).toBe('closing');
  });

  it('requires an ending four beats past the target', () => {
    expect(storyPhase(24, pooled)).toBe('must_end');
    expect(storyPhase(40, pooled)).toBe('must_end');
  });
});

describe('the first story', () => {
  it('ends exactly on its target, 10 or 5', () => {
    expect(first).toEqual({ earliest: 10, latest: 10 });
    expect(endingBounds({ targetBeats: 5, openingId: 'are_you_up' })).toEqual({
      earliest: 5,
      latest: 5,
    });
  });

  it('is 5 beats for everyone', () => {
    expect(FIRST_STORY_BEATS).toBe(5);
  });

  it('at 5, ends on the first beat after the call, counting down from beat 1', () => {
    const short = endingBounds({ targetBeats: 5, openingId: 'are_you_up' });
    for (const beat of [2, 3, 4]) expect(storyPhase(beat, short)).toBe('open');
    expect(storyPhase(5, short)).toBe('must_end');
    expect(beatsToEnding(4, short)).toBe(1);
    expect(beatsToEnding(2, short)).toBe(3);
  });

  it('may not end before beat 10, and must on it', () => {
    for (const beat of [2, 5, 9]) expect(storyPhase(beat, first)).toBe('open');
    expect(storyPhase(10, first)).toBe('must_end');
  });

  it('ends on the next beat when it is already past 10', () => {
    expect(storyPhase(13, first)).toBe('must_end');
  });

  it('counts down to the ending over beats 5 to 9', () => {
    expect(beatsToEnding(4, first)).toBeNull();
    expect(beatsToEnding(5, first)).toBe(5);
    expect(beatsToEnding(9, first)).toBe(1);
    expect(beatsToEnding(10, first)).toBeNull();
  });

  it('leaves every other story to find its own moment', () => {
    expect(beatsToEnding(19, pooled)).toBeNull();
  });
});

/** Beats already written: `true` where one ended its episode. */
const beats = (...ends: boolean[]) =>
  ends.map((endsEpisode, i) => ({
    endsEpisode,
    episodeHook: endsEpisode ? `hook ${i + 1}` : null,
  }));
const plain = (n: number) => beats(...Array<boolean>(n).fill(false));

describe('episodes', () => {
  it('starts on beat 1 of episode 1 of 4', () => {
    expect(episodePlan([])).toEqual({
      number: 1,
      of: 4,
      beat: 1,
      phase: 'open',
      last: false,
      previousHook: null,
    });
  });

  it('may end an episode on its beats 4 and 5, and must on beat 6', () => {
    expect(episodePlan(plain(2)).phase).toBe('open');
    expect(episodePlan(plain(3)).phase).toBe('closing');
    expect(episodePlan(plain(4)).phase).toBe('closing');
    expect(episodePlan(plain(5)).phase).toBe('must_end');
  });

  it('counts the next episode from the beat after the one that ended the last', () => {
    const plan = episodePlan(beats(false, false, false, true));
    expect(plan).toMatchObject({ number: 2, beat: 1, phase: 'open', previousHook: 'hook 4' });
    expect(episodePlan(beats(false, false, false, true, false)).previousHook).toBeNull();
    expect(episodePlan([...beats(false, false, false, true), ...plain(3)])).toMatchObject({
      number: 2,
      beat: 4,
      phase: 'closing',
    });
  });

  it('makes the fourth episode the last, whose window is the story ending', () => {
    const three = [
      ...beats(false, false, false, false, true),
      ...beats(false, false, false, true),
      ...beats(false, false, false, false, false, true),
    ];
    expect(three).toHaveLength(15);
    const plan = episodePlan(three);
    expect(plan).toMatchObject({ number: 4, beat: 1, last: true, previousHook: 'hook 6' });
    expect(episodicStoryPhase(plan)).toBe('open');
    expect(episodicStoryPhase(episodePlan([...three, ...plain(3)]))).toBe('closing');
    expect(episodicStoryPhase(episodePlan([...three, ...plain(5)]))).toBe('must_end');
  });

  it('keeps a story 16 to 24 beats long, as before', () => {
    const shortest = Array.from({ length: 3 }, () => beats(false, false, false, true)).flat();
    expect(episodicStoryPhase(episodePlan([...shortest, ...plain(3)]))).toBe('closing');
    expect(shortest.length + 4).toBe(16);
    const longest = Array.from({ length: 3 }, () =>
      beats(false, false, false, false, false, true)
    ).flat();
    expect(episodicStoryPhase(episodePlan([...longest, ...plain(5)]))).toBe('must_end');
    expect(longest.length + 6).toBe(24);
  });

  it('keeps the story open in episodes 1 to 3, whatever the beat', () => {
    for (let n = 0; n < 6; n += 1) expect(episodicStoryPhase(episodePlan(plain(n)))).toBe('open');
  });

  it('never goes past the fourth episode', () => {
    const many = Array.from({ length: 5 }, () => beats(false, false, false, true)).flat();
    expect(episodePlan(many).number).toBe(4);
  });

  it('ends an episode only inside its window, and always on its last beat', () => {
    expect(beatEndsEpisode(episodePlan(plain(1)), true)).toBe(false);
    expect(beatEndsEpisode(episodePlan(plain(3)), true)).toBe(true);
    expect(beatEndsEpisode(episodePlan(plain(3)), false)).toBe(false);
    expect(beatEndsEpisode(episodePlan(plain(5)), false)).toBe(true);
  });

  it('never ends the last episode as an episode: its end is the ending', () => {
    const three = Array.from({ length: 3 }, () => beats(false, false, false, true)).flat();
    expect(beatEndsEpisode(episodePlan([...three, ...plain(5)]), true)).toBe(false);
  });
});

describe('cleanEpisodeHook', () => {
  it('keeps one lowercase line', () => {
    expect(cleanEpisodeHook("  Jordan still hasn't said\nwho was in the car. ")).toBe(
      "jordan still hasn't said who was in the car."
    );
  });

  it('is null when there is nothing', () => {
    expect(cleanEpisodeHook(null)).toBeNull();
    expect(cleanEpisodeHook('   ')).toBeNull();
  });

  it('cuts a long line at a word', () => {
    const hook = cleanEpisodeHook('word '.repeat(40));
    expect(hook!.length).toBeLessThanOrEqual(EPISODE_HOOK_MAX);
    expect(hook).toMatch(/word…$/);
  });
});

describe('an early ending', () => {
  const story = { firstStory: false, duet: false };

  it('is never allowed without a block', () => {
    for (const beat of [1, 6, 12, 15]) {
      expect(mayEndEarly({ ...story, beat, blockedAt: [] })).toBe(false);
    }
  });

  it('waits for the fallout to have its beats', () => {
    expect(EARLY_ENDING_FALLOUT_BEATS).toBe(2);
    // Blocked on beat 8: beats 9 and 10 are the fallout, and 11 may be the ending.
    expect(mayEndEarly({ ...story, beat: 9, blockedAt: [8] })).toBe(false);
    expect(mayEndEarly({ ...story, beat: 10, blockedAt: [8] })).toBe(false);
    expect(mayEndEarly({ ...story, beat: 11, blockedAt: [8] })).toBe(true);
    expect(mayEndEarly({ ...story, beat: 15, blockedAt: [8] })).toBe(true);
  });

  it('never ends a story in its first beats, however early the block', () => {
    expect(EARLY_ENDING_EARLIEST).toBe(6);
    expect(mayEndEarly({ ...story, beat: 4, blockedAt: [1] })).toBe(false);
    expect(mayEndEarly({ ...story, beat: 5, blockedAt: [1] })).toBe(false);
    expect(mayEndEarly({ ...story, beat: 6, blockedAt: [1] })).toBe(true);
  });

  it('counts from the first block when there are several', () => {
    expect(mayEndEarly({ ...story, beat: 10, blockedAt: [7, 9] })).toBe(true);
    expect(mayEndEarly({ ...story, beat: 10, blockedAt: [9, 7] })).toBe(true);
    expect(mayEndEarly({ ...story, beat: 10, blockedAt: [9] })).toBe(false);
  });

  it('is never the first story or a story for two', () => {
    const blocked = { beat: 12, blockedAt: [3] };
    expect(mayEndEarly({ ...blocked, firstStory: true, duet: false })).toBe(false);
    expect(mayEndEarly({ ...blocked, firstStory: false, duet: true })).toBe(false);
    expect(mayEndEarly({ ...blocked, firstStory: false, duet: false })).toBe(true);
  });

  it("never ends an episode with it: the story's ending is not a break", () => {
    const written = Array.from({ length: 5 }, () => ({ endsEpisode: false }));
    // The sixth beat of an episode must end it, unless it ends the story.
    expect(beatEndsEpisode(episodePlan(written), false)).toBe(true);
    expect(beatEndsEpisode(episodePlan(written), false, true)).toBe(false);
    expect(beatEndsEpisode(episodePlan(written), true, true)).toBe(false);
  });
});
