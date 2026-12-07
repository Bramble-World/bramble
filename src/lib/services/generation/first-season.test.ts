import { describe, expect, it } from 'vitest';
import {
  EPISODE_LATEST,
  FIRST_EPISODE_BEATS,
  beatEndsEpisode,
  endingBounds,
  episodePlan,
  firstStoryGatesHold,
  storyPhase,
} from './story-phase';
import { pausesAllowed, type PauseFacts } from './pauses';
import { receivableSurfaceKinds } from '@/lib/surfaces/receivable';

/** The first story as a season (2026-12-07): episode 1 pinned to five beats, gates lifting after it. */

const written = (n: number, endsAt: number[] = [], hook = 'the door is still open') =>
  Array.from({ length: n }, (_, i) => ({
    endsEpisode: endsAt.includes(i + 1),
    episodeHook: endsAt.includes(i + 1) ? hook : null,
  }));

describe("a first season's episode 1", () => {
  it('is pinned to exactly five beats', () => {
    expect(FIRST_EPISODE_BEATS).toBe(5);
    for (const beat of [1, 2, 3, 4]) {
      const plan = episodePlan(written(beat - 1), { firstSeason: true });
      expect(plan).toMatchObject({ number: 1, beat, phase: 'open', last: false });
      // Never ends early, whatever the model says.
      expect(beatEndsEpisode(plan, true)).toBe(false);
    }
    const fifth = episodePlan(written(4), { firstSeason: true });
    expect(fifth).toMatchObject({ number: 1, beat: 5, phase: 'must_end', last: false });
    // Beat 5 ends the episode, not the story.
    expect(beatEndsEpisode(fifth, false)).toBe(true);
  });

  it('counts down to the end of the episode, not the story', () => {
    expect(episodePlan(written(0), { firstSeason: true }).beatsToEnd).toBe(4);
    expect(episodePlan(written(3), { firstSeason: true }).beatsToEnd).toBe(1);
    expect(episodePlan(written(4), { firstSeason: true }).beatsToEnd).toBeUndefined();
  });

  it('is followed by episodes in the usual 4–6 window, with the hook carried', () => {
    const two = episodePlan(written(5, [5]), { firstSeason: true });
    expect(two).toMatchObject({ number: 2, beat: 1, phase: 'open', last: false });
    expect(two.previousHook).toBe('the door is still open');
    expect(two.beatsToEnd).toBeUndefined();
    expect(episodePlan(written(8, [5]), { firstSeason: true }).phase).toBe('closing');
    expect(episodePlan(written(5 + EPISODE_LATEST - 1, [5]), { firstSeason: true }).phase).toBe(
      'must_end'
    );
    const four = episodePlan(written(15, [5, 10, 15]), { firstSeason: true });
    expect(four).toMatchObject({ number: 4, last: true });
  });

  it("leaves every other season's episode 1 as it was", () => {
    expect(episodePlan(written(3))).toMatchObject({ beat: 4, phase: 'closing' });
    expect(episodePlan(written(3)).beatsToEnd).toBeUndefined();
    expect(episodePlan(written(0))).not.toHaveProperty('beatsToEnd');
  });
});

describe('below the build gate', () => {
  it('the first story stays five beats with an ending', () => {
    const bounds = endingBounds({ targetBeats: 5, openingId: 'ARE_YOU_UP' });
    expect(bounds).toEqual({ earliest: 5, latest: 5 });
    expect(storyPhase(4, bounds)).toBe('open');
    expect(storyPhase(5, bounds)).toBe('must_end');
  });
});

describe("the first story's gates", () => {
  const first = { openingId: 'ARE_YOU_UP' };
  it('hold through a short first story and a first season’s episode 1', () => {
    expect(firstStoryGatesHold(first, null)).toBe(true);
    expect(firstStoryGatesHold(first, 1)).toBe(true);
  });
  it('lift from episode 2 of a first season', () => {
    for (const episode of [2, 3, 4]) expect(firstStoryGatesHold(first, episode)).toBe(false);
  });
  it('never hold on another story', () => {
    expect(firstStoryGatesHold({ openingId: null }, null)).toBe(false);
    expect(firstStoryGatesHold({ openingId: null }, 1)).toBe(false);
  });

  const facts = (over: Partial<PauseFacts>): PauseFacts => ({
    inFeature: true,
    firstStory: false,
    beatsInDay: 10,
    pausedInDay: false,
    phase: 'open',
    sinceFirstBeatMs: 2 * 24 * 60 * 60 * 1000,
    beatInStory: 8,
    ...over,
  });

  it('close pauses in episode 1 and open them from episode 2, the other rules still applying', () => {
    expect(pausesAllowed(facts({ firstStory: firstStoryGatesHold(first, 1) }))).toBe(false);
    expect(pausesAllowed(facts({ firstStory: firstStoryGatesHold(first, 2) }))).toBe(true);
    // The first day and the first beats still keep a pause away.
    expect(
      pausesAllowed(facts({ firstStory: firstStoryGatesHold(first, 2), sinceFirstBeatMs: 1000 }))
    ).toBe(false);
    expect(
      pausesAllowed(facts({ firstStory: firstStoryGatesHold(first, 2), beatInStory: 1 }))
    ).toBe(false);
  });

  it('close richer surfaces and phone apps in episode 1 and open them from episode 2', () => {
    const kinds = (episode: number) =>
      receivableSurfaceKinds(
        {
          isAdmin: true,
          moreSurfaces: true,
          phoneApps: true,
          firstStory: firstStoryGatesHold(first, episode),
        },
        'on'
      );
    expect(kinds(1)).not.toContain('email');
    expect(kinds(1)).not.toContain('dm_messages');
    expect(kinds(2)).toContain('email');
    expect(kinds(2)).toContain('dm_messages');
  });
});
