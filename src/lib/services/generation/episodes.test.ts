import { describe, expect, it } from 'vitest';
import { episodesCover, startsEpisodic } from './episodes';

describe('EPISODES', () => {
  it('covers admins by default, everyone when on, and no one when off', () => {
    expect(episodesCover(true, 'admins')).toBe(true);
    expect(episodesCover(false, 'admins')).toBe(false);
    expect(episodesCover(false, 'on')).toBe(true);
    expect(episodesCover(true, 'off')).toBe(false);
  });

  it('tells pool and ChatGPT stories in episodes, never a story for two', () => {
    for (const origin of ['seed', 'reborn', 'reddit', 'chatgpt'] as const) {
      expect(startsEpisodic(origin, false, { clientShowsEpisodes: true }, 'on')).toBe(true);
    }
    expect(startsEpisodic('duet', true, { clientShowsEpisodes: true }, 'on')).toBe(false);
    expect(startsEpisodic('chatgpt', false, { clientShowsEpisodes: true }, 'admins')).toBe(false);
  });

  // An app before the episode card (or the Mac, or no app at all: a sweep or
  // a worker) would play straight through a break, so it never starts one.
  it('never starts episodes for an app that cannot show the break', () => {
    for (const origin of ['seed', 'reborn', 'reddit', 'chatgpt'] as const) {
      expect(startsEpisodic(origin, true, { clientShowsEpisodes: false }, 'on')).toBe(false);
    }
  });
});
