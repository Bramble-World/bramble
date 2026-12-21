import { describe, expect, it } from 'vitest';
import { localParts } from '@/lib/utils/local-time';
import {
  decidePush,
  hourCounts,
  hoursFromWindow,
  inFloor,
  inGoodMoment,
  nextGoodMoment,
  playWindowOf,
  promptMomentOk,
  windowOpensAt,
  windowProperties,
  storyReadyMessage,
  MESSAGES,
  newTextsMessage,
  storyWaitingMessage,
  EPISODE_WAITING,
  type PushFacts,
} from './push.policy';

const HOUR = 60 * 60 * 1000;
/** 15:00 in New York. */
const NOW = new Date('2026-11-04T20:00:00Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

function facts(change: Partial<PushFacts> = {}): PushFacts {
  return {
    lastTurnAt: ago(30),
    ranOut: false,
    backAt: null,
    lastSeenAt: ago(30),
    timeZone: 'America/New_York',
    sends: [],
    lastSentAt: null,
    unlimitedEnergy: false,
    ...change,
  };
}

const ranOut = { ranOut: true, backAt: ago(29) };

describe('battery_back', () => {
  it('goes once the first point is back', () => {
    expect(decidePush(facts(ranOut), NOW)).toEqual({ kind: 'battery_back', ordinal: 0 });
  });

  it('never goes to an admin, whose battery never ran out', () => {
    expect(decidePush(facts({ ...ranOut, unlimitedEnergy: true }), NOW)).toEqual({
      kind: 'story_waiting',
      ordinal: 0,
    });
  });

  it('never goes when the last turn left a point or more', () => {
    expect(decidePush(facts({ ranOut: false, backAt: null }), NOW)).toEqual({
      kind: 'story_waiting',
      ordinal: 0,
    });
  });

  it('waits while the phone is still charging, and sends nothing else', () => {
    const charging = facts({
      ranOut: true,
      backAt: new Date(NOW.getTime() + HOUR / 2),
      lastTurnAt: ago(2),
      lastSeenAt: ago(2),
    });
    expect(decidePush(charging, NOW)).toBeNull();
  });

  it('goes once', () => {
    const sent = facts({
      ...ranOut,
      lastTurnAt: ago(25),
      lastSeenAt: ago(25),
      sends: [{ kind: 'battery_back', sentAt: ago(21) }],
      lastSentAt: ago(21),
    });
    expect(decidePush(sent, NOW)?.kind).not.toBe('battery_back');
  });
});

describe('story_waiting', () => {
  it('not before a day away', () => {
    expect(decidePush(facts({ lastTurnAt: ago(23), lastSeenAt: ago(23) }), NOW)).toBeNull();
  });

  it('goes after a day away', () => {
    expect(decidePush(facts(), NOW)).toEqual({ kind: 'story_waiting', ordinal: 0 });
  });

  it('counts opening the app as being here', () => {
    expect(decidePush(facts({ lastSeenAt: ago(2) }), NOW)).toBeNull();
  });

  it('goes again at three days, then stops', () => {
    const one = [{ kind: 'story_waiting' as const, sentAt: ago(50) }];
    expect(
      decidePush(
        facts({ lastTurnAt: ago(70), lastSeenAt: ago(70), sends: one, lastSentAt: ago(50) }),
        NOW
      )
    ).toBeNull();
    expect(
      decidePush(
        facts({ lastTurnAt: ago(73), lastSeenAt: ago(73), sends: one, lastSentAt: ago(49) }),
        NOW
      )
    ).toEqual({ kind: 'story_waiting', ordinal: 1 });

    const two = [...one, { kind: 'story_waiting' as const, sentAt: ago(25) }];
    expect(
      decidePush(
        facts({ lastTurnAt: ago(100), lastSeenAt: ago(100), sends: two, lastSentAt: ago(25) }),
        NOW
      )
    ).toBeNull();
  });
});

describe('every notification', () => {
  it('stays out of the night, where the player is', () => {
    expect(decidePush(facts({ timeZone: 'Asia/Tokyo' }), NOW)).toBeNull();
  });

  it('waits 20 hours since the last one, whatever it was about', () => {
    expect(decidePush(facts({ lastSentAt: ago(19) }), NOW)).toBeNull();
  });

  it('gives up after a week away', () => {
    expect(decidePush(facts({ lastTurnAt: ago(169), lastSeenAt: ago(169) }), NOW)).toBeNull();
  });

  it('never carries a name: the text is fixed', () => {
    expect(Object.values(MESSAGES).flatMap((m) => [m.title, m.body])).toEqual([
      'your phone has charged.',
      'your story’s waiting.',
      'your story’s waiting.',
      'pick up where you left off.',
      'your story’s ready.',
      'made from your life. it’s on your desk.',
      'your story’s waiting on your choice.',
      'pick up where you left off.',
      'your story for two just moved.',
      'something happened. see what’s waiting.',
      'your friend said yes.',
      'your story for two is next.',
      'your life is waiting.',
      'pick up where you left off.',
    ]);
  });
});

describe('the story waiting wording', () => {
  it('is today’s words for everyone, the wording test over', () => {
    expect(storyWaitingMessage()).toEqual({ message: MESSAGES.story_waiting, copy: 'today' });
  });

  it('a reply counts its texts, and never says who', () => {
    expect(newTextsMessage(2)).toEqual({
      title: '2 new texts in your story.',
      body: 'they’re waiting on your answer.',
    });
    expect(newTextsMessage(1).title).toBe('1 new text in your story.');
    expect(newTextsMessage(0)).toEqual({
      title: 'your story’s waiting on your choice.',
      body: 'pick up where you left off.',
    });
  });
});

describe('at an episode break', () => {
  it('says the next episode is waiting, never who', () => {
    expect(storyWaitingMessage({ atEpisodeBreak: true })).toEqual({
      message: { title: 'your next episode’s waiting.', body: 'pick up where you left off.' },
      copy: 'episode',
    });
    expect(EPISODE_WAITING).toBe(storyWaitingMessage({ atEpisodeBreak: true }).message);
  });

  it('is "story waiting", decided the same way', () => {
    // The break changes the words only: same kind, same timing.
    expect(storyWaitingMessage({ atEpisodeBreak: false }).copy).toBe('today');
  });
});

describe('a reply owed', () => {
  it('holds back "story waiting": the reply sends its own', () => {
    expect(decidePush(facts({ replyOwed: true }), NOW)).toBeNull();
  });
});

describe('story_ready and the season swap', () => {
  it('says it starts after this episode when the player is mid-season', () => {
    expect(storyReadyMessage({ midSeason: true })).toEqual({
      title: 'your story’s ready.',
      body: 'it starts after this episode.',
    });
    expect(storyReadyMessage({ midSeason: false })).toEqual(MESSAGES.story_ready);
  });
});

const NY = 'America/New_York';
const MINUTE = 60 * 1000;
/** An instant from a New York wall-clock time in November (EST, UTC-5). */
const ny = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 10, day, hour + 5, minute));
/** `n` answers at each of these local hours. */
const beats = (n: number, ...hours: number[]) => hourCounts(hours.flatMap((h) => Array(n).fill(h)));

describe('the play window', () => {
  it('is the three hours in a row with the most answers', () => {
    expect(playWindowOf(beats(1, 9, 13, 19, 20, 20, 21, 21, 21, 22, 22, 14))).toEqual({
      start: 20,
    });
  });

  it('wraps past midnight', () => {
    // 23:00, 00:00 and 01:00 hold most of them.
    expect(playWindowOf(beats(3, 23, 0, 1).map((n, h) => (h === 15 ? 2 : n)))).toEqual({
      start: 23,
    });
    expect(playWindowOf(beats(4, 0, 1, 2))).toEqual({ start: 0 });
  });

  it('is unknown with fewer than 10 answers', () => {
    expect(playWindowOf(beats(1, 18, 18, 18, 19, 19, 19, 20, 20, 20))).toBeNull();
    expect(playWindowOf(beats(1, 18, 18, 18, 19, 19, 19, 20, 20, 20, 20))).toEqual({ start: 18 });
    expect(playWindowOf(hourCounts([]))).toBeNull();
  });

  it('settles a tie on the earliest start from 08:00, so one outside the floor wins', () => {
    // 5 at 03:00 and 5 at 15:00: windows starting 01–03 and 13–15 tie.
    expect(playWindowOf(beats(5, 3, 15))).toEqual({ start: 13 });
    expect(playWindowOf(beats(5, 10, 16))).toEqual({ start: 8 });
  });

  it('opens at the floor’s nearest edge when it starts inside it', () => {
    expect(windowOpensAt({ start: 0 })).toBe(23 * 60);
    expect(windowOpensAt({ start: 3 })).toBe(23 * 60);
    expect(windowOpensAt({ start: 4 })).toBe(8 * 60);
    expect(windowOpensAt({ start: 7 })).toBe(8 * 60);
    expect(windowOpensAt({ start: 8 })).toBe(8 * 60);
    expect(windowOpensAt({ start: 19 })).toBe(19 * 60);
  });
});

describe('the next good moment', () => {
  const evening = { start: 19 };

  it('is now, inside the window', () => {
    const now = ny(4, 20, 15);
    expect(inGoodMoment(now, NY, evening)).toBe(true);
    expect(nextGoodMoment(now, NY, evening)).toBe(now);
  });

  it('before the window, is where it opens today, 20 to 30 minutes in', () => {
    const now = ny(4, 15);
    expect(nextGoodMoment(now, NY, evening, () => 0)).toEqual(ny(4, 19, 20));
    expect(nextGoodMoment(now, NY, evening, () => 0.999)).toEqual(ny(4, 19, 29));
  });

  it('after the window, is where it opens tomorrow', () => {
    expect(nextGoodMoment(ny(4, 22, 30), NY, evening, () => 0)).toEqual(ny(5, 19, 20));
  });

  it('a reply at 04:00 for an evening player waits for their evening, not 09:00', () => {
    expect(nextGoodMoment(ny(5, 4), NY, evening, () => 0)).toEqual(ny(5, 19, 20));
  });

  it('never in the floor, even inside a window that runs into it', () => {
    const late = { start: 22 };
    expect(inGoodMoment(ny(4, 23, 30), NY, late)).toBe(true);
    expect(inGoodMoment(ny(5, 0, 30), NY, late)).toBe(false);
    expect(nextGoodMoment(ny(5, 0, 30), NY, late, () => 0)).toEqual(ny(5, 22, 20));
  });

  it('a window inside the floor: 23:00 the evening before, or 08:00', () => {
    const night = { start: 1 };
    expect(inGoodMoment(ny(4, 23, 5), NY, night)).toBe(true);
    expect(inGoodMoment(ny(4, 22, 55), NY, night)).toBe(false);
    expect(inGoodMoment(ny(5, 1), NY, night)).toBe(false);
    expect(nextGoodMoment(ny(5, 1), NY, night, () => 0)).toEqual(ny(5, 23, 20));
    expect(nextGoodMoment(ny(5, 1), NY, night, () => 0.999)).toEqual(ny(5, 23, 29));

    const early = { start: 5 };
    expect(inGoodMoment(ny(5, 6), NY, early)).toBe(false);
    expect(inGoodMoment(ny(5, 9), NY, early)).toBe(true);
    expect(nextGoodMoment(ny(5, 6), NY, early, () => 0)).toEqual(ny(5, 8, 20));
  });

  it('without a window, is today’s hours: 09:00–22:00, else 09:00–09:30', () => {
    expect(inGoodMoment(ny(4, 21, 59), NY, null)).toBe(true);
    expect(inGoodMoment(ny(4, 22), NY, null)).toBe(false);
    expect(nextGoodMoment(ny(4, 23), NY, null, () => 0)).toEqual(ny(5, 9));
    expect(nextGoodMoment(ny(5, 4), NY, null, () => 0.5)).toEqual(ny(5, 9, 15));
  });

  it('works across a daylight-saving change', () => {
    // 23:00 on 7 March 2026 in New York (EST); the clocks go forward overnight.
    const before = new Date('2026-03-08T04:00:00Z');
    // 10:20 EDT on the 8th is 14:20 UTC.
    expect(nextGoodMoment(before, NY, { start: 10 }, () => 0).toISOString()).toBe(
      '2026-03-08T14:20:00.000Z'
    );
  });

  it('the floor is 00:00–08:00 where the player is', () => {
    expect(inFloor(ny(5, 7, 59), NY)).toBe(true);
    expect(inFloor(ny(5, 8), NY)).toBe(false);
    expect(inFloor(ny(4, 23, 59), NY)).toBe(false);
  });
});

describe('every moment is caught by a sweep before the floor', () => {
  // Every window, every jitter, from every 7 minutes of a day: the first run of
  // a 5-minute sweep (the reply sweep) and of a 10-minute one (the push sweep)
  // at or after the moment still finds it a good moment.
  const tick = (at: Date, every: number) =>
    new Date(Math.ceil(at.getTime() / (every * MINUTE)) * every * MINUTE);

  it.each(Array.from({ length: 24 }, (_, start) => start))('window starting %i:00', (start) => {
    for (let step = 0; step < (24 * 60) / 7; step += 1) {
      const now = new Date(ny(4, 0).getTime() + step * 7 * MINUTE);
      for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
        const moment = nextGoodMoment(now, NY, { start }, () => r);
        if (moment === now) continue;
        expect(localParts(moment, NY).hour).toBeGreaterThanOrEqual(8);
        for (const every of [5, 10]) {
          expect(inGoodMoment(tick(moment, every), NY, { start })).toBe(true);
        }
      }
    }
  });
});

describe('per kind', () => {
  // NOW is 15:00 in New York.
  const morning = { start: 9 };
  const afternoon = { start: 14 };

  it('story_waiting goes at the window, not before', () => {
    expect(decidePush(facts({ window: morning }), NOW)).toBeNull();
    expect(decidePush(facts({ window: afternoon }), NOW)).toEqual({
      kind: 'story_waiting',
      ordinal: 0,
    });
  });

  it('battery_back goes at the window, and holds everything else back until then', () => {
    expect(decidePush(facts({ ...ranOut, window: morning }), NOW)).toBeNull();
    expect(decidePush(facts({ ...ranOut, window: afternoon }), NOW)).toEqual({
      kind: 'battery_back',
      ordinal: 0,
    });
  });

  it('duet_moved answers a friend: any time outside the floor, window or not', () => {
    const moved = { crossingWaiting: true, lastTurnAt: ago(2), lastSeenAt: ago(2) };
    expect(decidePush(facts({ ...moved, window: morning }), NOW)).toEqual({
      kind: 'duet_moved',
      ordinal: 0,
    });
    // 03:00 in New York.
    const night = new Date('2026-11-05T08:00:00Z');
    expect(promptMomentOk(night, NY, morning)).toBe(false);
    expect(
      decidePush(
        facts({
          ...moved,
          lastTurnAt: new Date(night.getTime() - 2 * HOUR),
          lastSeenAt: new Date(night.getTime() - 2 * HOUR),
          window: morning,
        }),
        night
      )
    ).toBeNull();
  });

  it('without a window, every kind keeps today’s 09:00–22:00', () => {
    // 22:30 in New York.
    const late = new Date('2026-11-05T03:30:00Z');
    expect(promptMomentOk(late, NY, null)).toBe(false);
    expect(promptMomentOk(late, NY, { start: 9 })).toBe(true);
    expect(decidePush(facts({ lastTurnAt: ago(28), lastSeenAt: ago(28) }), late)).toBeNull();
  });

  it('a battery_back waiting for the window never holds back a due duet_moved', () => {
    const moved = {
      ...ranOut,
      crossingWaiting: true,
      lastTurnAt: ago(25),
      lastSeenAt: ago(25),
    };
    expect(decidePush(facts({ ...moved, window: morning }), NOW)).toEqual({
      kind: 'duet_moved',
      ordinal: 0,
    });
    // In the window, the battery goes first, as before.
    expect(decidePush(facts({ ...moved, window: afternoon }), NOW)?.kind).toBe('battery_back');
  });

  it('a held reply notification holds back "story waiting"', () => {
    expect(decidePush(facts({ replyOwed: true, window: afternoon }), NOW)).toBeNull();
  });
});

describe('push_sent’s timing', () => {
  it('says how far off the window it went, the short way round', () => {
    expect(hoursFromWindow(ny(4, 20), NY, { start: 19 })).toBe(1);
    expect(hoursFromWindow(ny(4, 9), NY, { start: 19 })).toBe(10);
    // Measured from where it opens: a window starting 01:00 opens at 23:00.
    expect(hoursFromWindow(ny(4, 23), NY, { start: 1 })).toBe(0);
    expect(hoursFromWindow(ny(4, 11), NY, { start: 1 })).toBe(12);
    // And one starting 05:00 at 08:00.
    expect(hoursFromWindow(ny(4, 9), NY, { start: 5 })).toBe(1);
  });

  it('is null without a window', () => {
    expect(windowProperties(ny(4, 20), NY, null)).toEqual({
      window_known: false,
      hours_from_window: null,
    });
    expect(windowProperties(ny(4, 20), NY, { start: 19 })).toEqual({
      window_known: true,
      hours_from_window: 1,
    });
  });
});

describe("a life's notifications", () => {
  it('are the battery and "your life is waiting", and nothing else a story sends', async () => {
    const { lifePush, LIFE_BATTERY_BACK, MESSAGES } = await import('./push.policy');
    expect(lifePush('battery_back')).toEqual({ kind: 'battery_back', message: LIFE_BATTERY_BACK });
    expect(lifePush('story_waiting')).toEqual({
      kind: 'life_waiting',
      message: MESSAGES.life_waiting,
    });
    for (const kind of Object.keys(MESSAGES) as Array<keyof typeof MESSAGES>) {
      if (kind === 'battery_back' || kind === 'story_waiting') continue;
      expect(lifePush(kind)).toBeNull();
    }
    expect(MESSAGES.life_waiting).toEqual({
      title: 'your life is waiting.',
      body: 'pick up where you left off.',
    });
    expect(LIFE_BATTERY_BACK.body).not.toMatch(/story/);
  });
});
