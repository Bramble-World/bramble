import { describe, expect, it, vi } from 'vitest';
import type { ReachOutCandidate } from './reach-out';

vi.mock('@/index', () => ({ db: {} }));
vi.mock('@/env', () => ({ env: { PAUSES_ROLLOUT: 'admins' } }));

const {
  COOL_OFF_DAYS,
  localDaysBetween,
  mayReplace,
  pickReachOut,
  REACH_OUT_DAYS,
  REACH_OUT_REASONS,
  reachOutDay,
  UNFINISHED_TENSION,
  writtenReason,
} = await import('./reach-out');
const { lockScreenClock } = await import('@/lib/utils/local-time');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NY = 'America/New_York';
/** Monday 15:00 in New York: when the player left. */
const LEFT = new Date('2026-11-23T20:00:00Z');
/** 10:12 in New York, `days` local days after they left. */
const morning = (days: number) => new Date(Date.UTC(2026, 10, 23 + days, 15, 12));

describe('local days between two instants', () => {
  it('counts dates where the player is, not 24-hour spans', () => {
    // 23:50 Monday to 00:10 Tuesday in New York: twenty minutes, one day.
    expect(
      localDaysBetween(new Date('2026-11-24T04:50:00Z'), new Date('2026-11-24T05:10:00Z'), NY)
    ).toBe(1);
    // The same instants in London are both Tuesday morning.
    expect(
      localDaysBetween(
        new Date('2026-11-24T04:50:00Z'),
        new Date('2026-11-24T05:10:00Z'),
        'Europe/London'
      )
    ).toBe(0);
    expect(localDaysBetween(LEFT, morning(7), NY)).toBe(7);
  });

  it('across a daylight-saving change', () => {
    // New York leaves daylight time on 2026-11-01.
    expect(
      localDaysBetween(new Date('2026-10-31T16:00:00Z'), new Date('2026-11-02T16:00:00Z'), NY)
    ).toBe(2);
  });
});

describe('when a reach-out is due', () => {
  const day = (days: number, lastGivenAt: Date | null = null, awaySince = LEFT) =>
    reachOutDay({ awaySince, dueAt: morning(days), lastGivenAt, timeZone: NY });

  it('on days 1, 3 and 7 away', () => {
    expect(REACH_OUT_DAYS).toEqual([1, 3, 7]);
    expect(day(1)).toBe(1);
    expect(day(3)).toBe(3);
    expect(day(7)).toBe(7);
  });

  it('then stops', () => {
    expect(day(8)).toBeNull();
    expect(day(30)).toBeNull();
  });

  it('never a second for the same day: one given uses up its day and the earlier ones', () => {
    const givenDay1 = morning(1);
    expect(day(2, givenDay1)).toBeNull();
    expect(day(3, givenDay1)).toBe(3);
    const givenDay3 = morning(3);
    expect(day(4, givenDay3)).toBeNull();
    expect(day(6, givenDay3)).toBeNull();
    expect(day(7, givenDay3)).toBe(7);
    expect(day(7, morning(7))).toBeNull();
  });

  it('one that missed its day lands late rather than never, up to day 7', () => {
    // Nothing given on day 1 (nobody to send it, a sweep that didn't run).
    expect(day(2)).toBe(1);
    expect(day(5)).toBe(3);
    // Day 1's landed late, on day 2: day 3's is still theirs.
    expect(day(3, morning(2))).toBe(3);
  });

  it('one given before they were last here doesn’t count: being back starts it again', () => {
    const before = new Date(LEFT.getTime() - 2 * DAY);
    expect(day(1, before)).toBe(1);
  });

  it('the next time they usually play is day 1, even later the same local day', () => {
    // A night owl who left at 00:30 hears that evening (pauses.ts, PLAY_DAY_ENDS).
    const left = new Date('2026-11-24T05:30:00Z');
    const thatEvening = new Date('2026-11-25T04:00:00Z');
    expect(
      reachOutDay({ awaySince: left, dueAt: thatEvening, lastGivenAt: null, timeZone: NY })
    ).toBe(1);
  });

  it('by the player’s own clock', () => {
    // Left 23:30 Monday in New York; the text lands 10:12 Thursday there.
    const left = new Date('2026-11-24T04:30:00Z');
    const due = new Date('2026-11-26T15:12:00Z');
    expect(reachOutDay({ awaySince: left, dueAt: due, lastGivenAt: null, timeZone: NY })).toBe(3);
    // In London they left on Tuesday: Thursday is day 2, so day 1's, late.
    expect(
      reachOutDay({ awaySince: left, dueAt: due, lastGivenAt: null, timeZone: 'Europe/London' })
    ).toBe(1);
  });
});

describe('who reaches out', () => {
  const person = (
    characterId: string,
    change: Partial<ReachOutCandidate> = {}
  ): ReachOutCandidate => ({
    characterId,
    tier: 'main',
    involvement: 1,
    role: 'supporting',
    drift: 0,
    daysUnseen: 0,
    tension: 20,
    ...change,
  });

  it('the main-cast person who has drifted most', () => {
    expect(
      pickReachOut([
        person('maya', { drift: 2, daysUnseen: 5 }),
        person('theo', { drift: 6, daysUnseen: 9 }),
        person('ivo', { involvement: 9 }),
      ])
    ).toEqual({ characterId: 'theo', reason: 'drift' });
  });

  it('with the same drift, whoever has gone unseen longest', () => {
    expect(
      pickReachOut([
        person('maya', { drift: 3, daysUnseen: 6 }),
        person('theo', { drift: 3, daysUnseen: 12 }),
      ])
    ).toEqual({ characterId: 'theo', reason: 'drift' });
  });

  it('then unfinished business, only once it has cooled', () => {
    const hot = person('maya', { tension: UNFINISHED_TENSION, daysUnseen: COOL_OFF_DAYS - 1 });
    const cooled = person('theo', { tension: UNFINISHED_TENSION + 5, daysUnseen: COOL_OFF_DAYS });
    expect(pickReachOut([hot, cooled, person('ivo', { involvement: 9 })])).toEqual({
      characterId: 'theo',
      reason: 'unfinished',
    });
  });

  it('someone things are still hot with never texts first, whatever else is true', () => {
    const hot = person('maya', { tension: 90, daysUnseen: 0, involvement: 9 });
    expect(pickReachOut([hot])).toBeNull();
    expect(pickReachOut([hot, person('theo')])).toEqual({
      characterId: 'theo',
      reason: 'reconnect',
    });
  });

  it('then a reconnect: the main-cast person most involved in the story', () => {
    expect(
      pickReachOut([
        person('maya', { involvement: 2 }),
        person('theo', { involvement: 5 }),
        person('ivo', { involvement: 5, role: 'antagonist' }),
      ])
    ).toEqual({ characterId: 'ivo', reason: 'reconnect' });
  });

  it('only the main cast: nobody else drifts or reaches out', () => {
    expect(
      pickReachOut([
        person('maya', { tier: 'supporting', drift: 9, daysUnseen: 20 }),
        person('theo', { tier: 'extra', tension: 80, daysUnseen: 20 }),
        person('ivo', { tier: null, involvement: 9 }),
      ])
    ).toBeNull();
    expect(pickReachOut([])).toBeNull();
  });

  it('someone with no standing yet can still reconnect', () => {
    expect(pickReachOut([person('maya', { tension: null })])).toEqual({
      characterId: 'maya',
      reason: 'reconnect',
    });
  });

  it('is the same pick every time, whatever order they come in', () => {
    const people = [person('b'), person('a'), person('c')];
    expect(pickReachOut(people)).toEqual(pickReachOut([...people].reverse()));
  });
});

describe('the reason', () => {
  it('is a fixed vocabulary', () => {
    expect(REACH_OUT_REASONS).toEqual([
      'owed_reply',
      'drift',
      'unfinished',
      'reconnect',
      'first_text',
    ]);
  });

  it('changes what is written only for someone of the main cast reaching out', () => {
    expect(writtenReason('drift')).toBe('drift');
    expect(writtenReason('unfinished')).toBe('unfinished');
    expect(writtenReason('reconnect')).toBe('reconnect');
    expect(writtenReason('owed_reply')).toBeUndefined();
    expect(writtenReason('first_text')).toBeUndefined();
    expect(writtenReason(undefined)).toBeUndefined();
  });
});

describe('the real time on a server-written beat', () => {
  it('is the clock and date where the player is', () => {
    const at = new Date('2026-12-12T18:47:00Z');
    expect(lockScreenClock(at, NY)).toEqual({
      clockTime: '1:47',
      dateLabel: 'Saturday, December 12',
    });
    expect(lockScreenClock(at, 'Asia/Tokyo')).toEqual({
      clockTime: '3:47',
      dateLabel: 'Sunday, December 13',
    });
  });

  it('reads noon and midnight as 12', () => {
    expect(lockScreenClock(new Date('2026-12-12T17:05:00Z'), NY).clockTime).toBe('12:05');
    expect(lockScreenClock(new Date('2026-12-12T05:00:00Z'), NY).clockTime).toBe('12:00');
  });
});

describe('whether a later reach-out may take an earlier one’s place', () => {
  const written = new Date('2026-11-24T15:10:00Z');
  const before = new Date('2026-11-23T20:00:00Z');
  const after = new Date('2026-11-24T18:00:00Z');
  const beat = (over: object = {}) => ({
    reachOut: true,
    answered: false,
    isEnding: false,
    createdAt: written,
    ...over,
  });
  const facts = (over: object = {}) => ({
    lastActiveAt: before,
    lastSeenAt: before,
    deviceSeenAt: before,
    storyForTwo: false,
    ...over,
  });

  it('a reach-out the server wrote, unanswered, that the player hasn’t been back to', () => {
    expect(mayReplace(beat(), facts())).toBe(true);
    expect(mayReplace(beat(), facts({ lastSeenAt: null, deviceSeenAt: null }))).toBe(true);
  });

  it.each([
    ['a pause’s reply, or any beat that isn’t a reach-out', beat({ reachOut: false }), facts()],
    ['one they answered', beat({ answered: true }), facts()],
    ['an ending', beat({ isEnding: true }), facts()],
    ['one they answered or asked for a beat after', beat(), facts({ lastActiveAt: after })],
    ['one they read the story after', beat(), facts({ lastSeenAt: after })],
    ['one they opened the app after', beat(), facts({ deviceSeenAt: after })],
    ['anything in a story for two', beat(), facts({ storyForTwo: true })],
  ])('never %s', (_name, b, f) => {
    expect(mayReplace(b, f)).toBe(false);
  });

  it('counts a read stamped up to a minute before it as after it (reads are stamped once a minute)', () => {
    const justBefore = new Date(written.getTime() - 30 * 1000);
    expect(mayReplace(beat(), facts({ lastSeenAt: justBefore }))).toBe(false);
    expect(mayReplace(beat(), facts({ lastSeenAt: new Date(written.getTime() - 61 * 1000) }))).toBe(
      true
    );
  });
});

describe('the days, with an earlier reach-out still unopened', () => {
  it('day 3 and day 7 are still due, each once, and nothing after', () => {
    const awaySince = new Date('2026-11-23T20:00:00Z');
    const zone = 'America/New_York';
    const due = (d: number) => new Date(Date.UTC(2026, 10, 23 + d, 15, 10));
    // Day 1's is waiting unopened.
    expect(
      reachOutDay({ awaySince, dueAt: due(2), lastGivenAt: due(1), timeZone: zone })
    ).toBeNull();
    expect(reachOutDay({ awaySince, dueAt: due(3), lastGivenAt: due(1), timeZone: zone })).toBe(3);
    expect(
      reachOutDay({ awaySince, dueAt: due(5), lastGivenAt: due(3), timeZone: zone })
    ).toBeNull();
    expect(reachOutDay({ awaySince, dueAt: due(7), lastGivenAt: due(3), timeZone: zone })).toBe(7);
    expect(
      reachOutDay({ awaySince, dueAt: due(8), lastGivenAt: due(7), timeZone: zone })
    ).toBeNull();
  });
});
