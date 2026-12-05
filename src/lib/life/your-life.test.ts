import { describe, expect, it } from 'vitest';
import {
  applyStatSteps,
  band,
  clampStatStep,
  cleanLine,
  currentEpisode,
  describeLife,
  DRIFT_HALF_LIFE_MS,
  drifted,
  driftedStats,
  favoursReconnect,
  MAX_STAT_STEP,
  MOOD_WORDS,
  moodIsLow,
  moodWord,
  SOCIAL_WORDS,
  socialWord,
  startingValue,
  STAT_MIDDLE,
  statCells,
  statMoved,
  statsOnScreen,
} from './your-life';

const at = (ms: number) => new Date(Date.UTC(2026, 11, 1) + ms);

describe('a decision’s step', () => {
  it('is clamped to the cap, either way, and rounded', () => {
    expect(clampStatStep(3)).toBe(3);
    expect(clampStatStep(12)).toBe(MAX_STAT_STEP);
    expect(clampStatStep(-40)).toBe(-MAX_STAT_STEP);
    expect(clampStatStep(2.6)).toBe(3);
  });

  it('is nothing when it is not a number', () => {
    expect(clampStatStep(null)).toBe(0);
    expect(clampStatStep(undefined)).toBe(0);
    expect(clampStatStep(Number.NaN)).toBe(0);
    expect(clampStatStep(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('stops at the ends of the scale and records what really moved', () => {
    const { after, moved } = applyStatSteps({ mood: 98, social: 3 }, { mood: 5, social: -5 });
    expect(after).toEqual({ mood: 100, social: 0 });
    expect(moved).toEqual({ mood: 2, social: -3 });
  });

  it('moves each scale on its own, and a null step leaves it', () => {
    const { after, moved } = applyStatSteps({ mood: 50, social: 50 }, { mood: -9, social: null });
    expect(after).toEqual({ mood: 45, social: 50 });
    expect(moved).toEqual({ mood: -5, social: 0 });
  });
});

describe('drift', () => {
  it('comes halfway back to the middle every half-life, from either side', () => {
    expect(drifted(90, at(0), at(DRIFT_HALF_LIFE_MS))).toBe(70);
    expect(drifted(10, at(0), at(DRIFT_HALF_LIFE_MS))).toBe(30);
    expect(drifted(90, at(0), at(2 * DRIFT_HALF_LIFE_MS))).toBe(60);
  });

  it('is nothing at once, and nothing for a clock running backwards', () => {
    expect(drifted(80, at(0), at(0))).toBe(80);
    expect(drifted(80, at(DRIFT_HALF_LIFE_MS), at(0))).toBe(80);
  });

  it('rests at the middle and never overshoots it', () => {
    expect(drifted(STAT_MIDDLE, at(0), at(10 * DRIFT_HALF_LIFE_MS))).toBe(STAT_MIDDLE);
    expect(drifted(100, at(0), at(100 * DRIFT_HALF_LIFE_MS))).toBe(STAT_MIDDLE);
    expect(drifted(0, at(0), at(100 * DRIFT_HALF_LIFE_MS))).toBe(STAT_MIDDLE);
  });

  it('is gentle: a day moves a low mood only a little', () => {
    const day = 24 * 60 * 60_000;
    const next = drifted(20, at(0), at(day));
    expect(next).toBeGreaterThan(20);
    expect(next).toBeLessThan(26);
  });

  it('drifts both scales', () => {
    expect(driftedStats({ mood: 90, social: 10 }, at(0), at(DRIFT_HALF_LIFE_MS))).toEqual({
      mood: 70,
      social: 30,
    });
  });
});

describe('the words', () => {
  it('give one word per fifth of the scale, lowest first', () => {
    expect([0, 19, 20, 39, 40, 59, 60, 79, 80, 100].map(moodWord)).toEqual([
      'low',
      'low',
      'kind of meh',
      'kind of meh',
      'okay',
      'okay',
      'good',
      'good',
      'really good',
      'really good',
    ]);
    expect([0, 25, 50, 70, 95].map(socialWord)).toEqual([
      'out of it',
      'a bit on the outside',
      'in the mix',
      'liked',
      'well liked',
    ]);
  });

  it('are a small fixed scale, lowercase and light', () => {
    for (const words of [MOOD_WORDS, SOCIAL_WORDS]) {
      expect(words).toHaveLength(5);
      for (const word of words) {
        expect(word).toBe(word.toLowerCase());
        expect(word.split(' ').length).toBeLessThanOrEqual(5);
        // Nothing a crisis is described with.
        expect(word).not.toMatch(/depress|anxious|alone|lonely|hopeless|worthless|hate|dark/);
      }
    }
  });

  it('hold out of range values at the ends', () => {
    expect(band(-5)).toBe(0);
    expect(band(140)).toBe(4);
  });

  it('read to a prompt as words, never numbers', () => {
    const line = describeLife({ mood: 31, social: 77 });
    expect(line).toBe('mood kind of meh, socially liked');
    expect(line).not.toMatch(/\d/);
  });

  it('call mood low for the bottom two words only', () => {
    expect(moodIsLow({ mood: 39, social: 50 })).toBe(true);
    expect(moodIsLow({ mood: 40, social: 50 })).toBe(false);
  });
});

describe('the cells', () => {
  it('are 0–10, to the nearest', () => {
    expect([0, 4, 5, 50, 54, 55, 96, 100].map(statCells)).toEqual([0, 0, 1, 5, 5, 6, 10, 10]);
    expect(statCells(-20)).toBe(0);
    expect(statCells(250)).toBe(10);
  });

  it('say which way the last change moved, never by how much', () => {
    expect(statMoved(3)).toBe('up');
    expect(statMoved(-1)).toBe('down');
    expect(statMoved(0)).toBeNull();
    expect(statMoved(null)).toBeNull();
  });

  it('come with a word and a direction for each scale', () => {
    expect(statsOnScreen({ mood: 33, social: 71 }, { mood: -4, social: 0 })).toEqual({
      mood: { cells: 3, word: 'kind of meh', moved: 'down' },
      social: { cells: 7, word: 'liked', moved: null },
    });
    expect(statsOnScreen({ mood: 50, social: 50 }, null).mood.moved).toBeNull();
  });
});

describe('the storyteller’s reading', () => {
  it('favours reconnect stories below "in the mix"', () => {
    expect(favoursReconnect({ mood: 50, social: 39 })).toBe(true);
    expect(favoursReconnect({ mood: 50, social: 40 })).toBe(false);
  });
});

describe('a backfill’s starting values', () => {
  it('start inside the picked word, never at an end', () => {
    expect(startingValue('low', MOOD_WORDS)).toBe(15);
    expect(startingValue('okay', MOOD_WORDS)).toBe(50);
    expect(startingValue('well liked', SOCIAL_WORDS)).toBe(85);
    expect(startingValue(' Really Good ', MOOD_WORDS)).toBe(85);
    for (const [i, word] of MOOD_WORDS.entries()) {
      expect(band(startingValue(word, MOOD_WORDS))).toBe(i);
    }
  });

  it('start an unknown word at the middle', () => {
    expect(startingValue('ecstatic', MOOD_WORDS)).toBe(STAT_MIDDLE);
    expect(startingValue(null, MOOD_WORDS)).toBe(STAT_MIDDLE);
  });
});

describe('a timeline line', () => {
  it('is tidied: lowercase start, no full stop or quotes', () => {
    expect(cleanLine('  You danced.  ')).toBe('you danced');
    expect(cleanLine('"you finally said it!"')).toBe('you finally said it');
  });

  it('keeps a name’s capital', () => {
    expect(cleanLine('Maya stayed')).toBe('Maya stayed');
  });

  it('is capped, and empty is null', () => {
    expect(cleanLine('you '.repeat(40))!.length).toBeLessThanOrEqual(80);
    expect(cleanLine('   ')).toBeNull();
    expect(cleanLine(null)).toBeNull();
  });
});

describe('the episode the reader is in', () => {
  it('is nothing in a story not told in episodes', () => {
    expect(currentEpisode({ episodic: false, latestEpisode: null }, 4)).toBeNull();
    // A stray number on a beat never makes a story episodic.
    expect(currentEpisode({ episodic: false, latestEpisode: 2 }, 4)).toBeNull();
  });

  it('is the latest beat’s episode, and how many there are', () => {
    expect(currentEpisode({ episodic: true, latestEpisode: 3 }, 4)).toEqual({
      episode: 3,
      episodes: 4,
    });
  });

  it('is the first before any beat is written', () => {
    expect(currentEpisode({ episodic: true, latestEpisode: null }, 4)).toEqual({
      episode: 1,
      episodes: 4,
    });
  });

  it('stays within the season', () => {
    expect(currentEpisode({ episodic: true, latestEpisode: 7 }, 4)?.episode).toBe(4);
    expect(currentEpisode({ episodic: true, latestEpisode: 0 }, 4)?.episode).toBe(1);
  });
});
