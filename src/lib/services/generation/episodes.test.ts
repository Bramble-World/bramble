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
      expect(startsEpisodic(origin, false, 'on')).toBe(true);
    }
    expect(startsEpisodic('duet', true, 'on')).toBe(false);
    expect(startsEpisodic('chatgpt', false, 'admins')).toBe(false);
  });
});
