import { describe, expect, it, vi } from 'vitest';
import type { PauseFacts } from './pauses';

vi.mock('@/index', () => ({ db: {} }));
vi.mock('@/env', () => ({ env: { PAUSES_ROLLOUT: 'admins' } }));

const {
  beatsSincePause,
  phaseWhileReplyPending,
  replyBlocks,
  replyIsDue,
  sweepAction,
  inPauses,
  localHour,
  pausedConversationOf,
  pausesAllowed,
  pausesArm,
  pausesArmProperty,
  replyDueAt,
  usualHourOf,
  PAUSE_FIRST_DAY_MS,
  PAUSE_FROM_BEAT,
  PAUSE_MIN_BEATS,
} = await import('./pauses');

const facts = (change: Partial<PauseFacts> = {}): PauseFacts => ({
  inFeature: true,
  firstStory: false,
  beatsInDay: PAUSE_MIN_BEATS,
  pausedInDay: false,
  phase: 'open',
  sinceFirstBeatMs: 3 * PAUSE_FIRST_DAY_MS,
  beatInStory: 10,
  ...change,
});

const NY = 'America/New_York';
const MINUTE = 60 * 1000;

describe('when a beat may pause', () => {
  it('after a good session, in a story that is not the first, while it is open', () => {
    expect(pausesAllowed(facts())).toBe(true);
  });

  it.each([
    ['not in the feature', { inFeature: false }],
    ['in the first story', { firstStory: true }],
    ['before six beats today', { beatsInDay: PAUSE_MIN_BEATS - 1 }],
    ['after a pause today', { pausedInDay: true }],
    ['as the story closes', { phase: 'closing' as const }],
    ['on the last beat', { phase: 'must_end' as const }],
    ['on the first day', { sinceFirstBeatMs: 15 * MINUTE }],
    ['a moment before 24 hours', { sinceFirstBeatMs: PAUSE_FIRST_DAY_MS - 1 }],
    ['before any beat', { sinceFirstBeatMs: null }],
    ["on a story's first beat", { beatInStory: 1 }],
    ["on a story's second beat", { beatInStory: 2 }],
    ["on a story's third beat", { beatInStory: 3 }],
  ])('never %s', (_why, change) => {
    expect(pausesAllowed(facts(change))).toBe(false);
  });

  it('from 24 hours after the first beat', () => {
    expect(PAUSE_FIRST_DAY_MS).toBe(24 * 60 * MINUTE);
    expect(pausesAllowed(facts({ sinceFirstBeatMs: PAUSE_FIRST_DAY_MS }))).toBe(true);
  });

  it("from a story's fourth beat", () => {
    expect(PAUSE_FROM_BEAT).toBe(4);
    expect(pausesAllowed(facts({ beatInStory: 4 }))).toBe(true);
  });

  it('keeps the other rules from the fourth beat', () => {
    const fourth = { beatInStory: 4 };
    expect(pausesAllowed(facts({ ...fourth, beatsInDay: PAUSE_MIN_BEATS - 1 }))).toBe(false);
    expect(pausesAllowed(facts({ ...fourth, sinceFirstBeatMs: 15 * MINUTE }))).toBe(false);
    expect(pausesAllowed(facts({ ...fourth, phase: 'closing' }))).toBe(false);
  });

  it('keeps the other rules on a later day', () => {
    const later = { sinceFirstBeatMs: 2 * PAUSE_FIRST_DAY_MS };
    expect(pausesAllowed(facts({ ...later, beatsInDay: PAUSE_MIN_BEATS - 1 }))).toBe(false);
    expect(pausesAllowed(facts({ ...later, firstStory: true }))).toBe(false);
    expect(pausesAllowed(facts({ ...later, pausedInDay: true }))).toBe(false);
  });
});

describe('who gets pauses', () => {
  it('admins only, by default', () => {
    expect(inPauses('a', true, 'admins')).toBe(true);
    expect(inPauses('a', false, 'admins')).toBe(false);
  });

  it('everyone when on, outside any test arm', async () => {
    const players = Array.from({ length: 200 }, (_, i) => `user-${i}`);
    expect(players.every((id) => inPauses(id, false, 'on'))).toBe(true);
    expect(await pausesArmProperty('user-1', 'on')).toEqual({});
  });

  it('nobody when off, not even admins', () => {
    expect(inPauses('a', true, 'off')).toBe(false);
  });

  it('in the test, admins and half of players, each fixed', () => {
    expect(inPauses('a', true, 'test')).toBe(true);
    const players = Array.from({ length: 1000 }, (_, i) => `user-${i}`);
    const inside = players.filter((id) => inPauses(id, false, 'test')).length;
    expect(inside).toBeGreaterThan(430);
    expect(inside).toBeLessThan(570);
    expect(pausesArm('user-7')).toBe(pausesArm('user-7'));
  });
});

describe('when a reply is due', () => {
  // 15:00 in New York.
  const afternoon = new Date('2026-11-25T20:00:00Z');
  const usualAt = (usualHour: number) => ({ window: null, usualHour });
  const windowAt = (start: number) => ({ window: { start }, usualHour: 10 });

  it('soon: 30 to 90 minutes', () => {
    expect(
      replyDueAt('soon', afternoon, NY, usualAt(12), () => 0).getTime() - afternoon.getTime()
    ).toBe(30 * MINUTE);
    expect(replyDueAt('soon', afternoon, NY, usualAt(12), () => 0.999).getTime()).toBeLessThan(
      afternoon.getTime() + 90 * MINUTE
    );
  });

  it('tonight: 2 to 4 hours', () => {
    const due = replyDueAt('tonight', afternoon, NY, usualAt(12), () => 0.5);
    expect(due.getTime() - afternoon.getTime()).toBe(3 * 60 * MINUTE);
  });

  it('tomorrow: the next local day, at the usual hour without a play window', () => {
    const due = replyDueAt('tomorrow', afternoon, NY, usualAt(18), () => 0);
    expect(due.toISOString()).toBe('2026-11-26T23:00:00.000Z');
    expect(localHour(due, NY)).toBe(18);
  });

  it('tomorrow: where the play window opens, when it is known', () => {
    const due = replyDueAt('tomorrow', afternoon, NY, windowAt(21), () => 0);
    expect(due.toISOString()).toBe('2026-11-27T02:00:00.000Z');
    expect(localHour(due, NY)).toBe(21);
    // Within half an hour of it.
    const late = replyDueAt('tomorrow', afternoon, NY, windowAt(21), () => 0.999);
    expect(late.getTime() - due.getTime()).toBe(29 * MINUTE);
  });

  it('tomorrow: a window in the night lands at its nearest edge, never 00:00–08:00', () => {
    // Starting 02:00: 23:00 the evening before, within half an hour.
    const night = replyDueAt('tomorrow', afternoon, NY, windowAt(2), () => 0.999);
    expect(night.toISOString()).toBe('2026-11-27T04:29:00.000Z');
    // Never past 23:50, a sweep before the floor.
    const latest = replyDueAt('tomorrow', afternoon, NY, windowAt(23), () => 0.999);
    expect(latest.toISOString()).toBe('2026-11-27T04:29:00.000Z');
    // Starting 06:00: 08:00.
    const early = replyDueAt('tomorrow', afternoon, NY, windowAt(6), () => 0);
    expect(localHour(early, NY)).toBe(8);
  });

  it('tomorrow for a night owl answering after midnight is that evening, not the next', () => {
    // 00:30 in New York on the 26th: still the 25th's play.
    const justAfterMidnight = new Date('2026-11-26T05:30:00Z');
    const due = replyDueAt('tomorrow', justAfterMidnight, NY, windowAt(1), () => 0);
    // 23:00 on the 26th, 22.5 hours on (not the 27th, 46.5 hours on).
    expect(due.toISOString()).toBe('2026-11-27T04:00:00.000Z');
    const late = replyDueAt('tomorrow', justAfterMidnight, NY, windowAt(22), () => 0);
    expect(late.toISOString()).toBe('2026-11-27T03:00:00.000Z');
    // From 04:00 on, tomorrow is the next day again.
    const early = replyDueAt(
      'tomorrow',
      new Date('2026-11-26T09:30:00Z'),
      NY,
      windowAt(1),
      () => 0
    );
    expect(early.toISOString()).toBe('2026-11-28T04:00:00.000Z');
  });

  it('tomorrow is the next day where the reader is, not in UTC', () => {
    // 23:30 in New York is already the 27th in UTC.
    const lateEvening = new Date('2026-11-27T04:30:00Z');
    const due = replyDueAt('tomorrow', lateEvening, NY, usualAt(10), () => 0);
    expect(due.toISOString()).toBe('2026-11-27T15:00:00.000Z');
  });

  it('keeps the story’s own time at night: only the notification waits', () => {
    // 21:50 in New York: an hour on is 22:50, and it's due then.
    const late = new Date('2026-11-26T02:50:00Z');
    const due = replyDueAt('soon', late, NY, usualAt(12), () => 0.5);
    expect(due.toISOString()).toBe('2026-11-26T03:50:00.000Z');
  });

  it('works across a daylight-saving change', () => {
    // The evening of 7 March 2026 in New York, before clocks go forward.
    const before = new Date('2026-03-07T20:00:00Z');
    const due = replyDueAt('tomorrow', before, NY, usualAt(10), () => 0);
    expect(localHour(due, NY)).toBe(10);
    expect(due.toISOString()).toBe('2026-03-08T14:00:00.000Z');
    const windowed = replyDueAt('tomorrow', before, NY, windowAt(19), () => 0);
    expect(windowed.toISOString()).toBe('2026-03-08T23:00:00.000Z');
  });
});

describe('the usual hour', () => {
  it('is the median of recent beats, kept to 10:00 to 20:00', () => {
    expect(usualHourOf([13, 14, 15])).toBe(14);
    expect(usualHourOf([1, 2, 3])).toBe(10);
    expect(usualHourOf([23, 23])).toBe(20);
  });

  it('is 10:00 with nothing to go on', () => {
    expect(usualHourOf([])).toBe(10);
  });
});

describe('the paused conversation', () => {
  it('is texts from the newest text’s sender', () => {
    expect(
      pausedConversationOf({
        type: 'imessage_notifications',
        payload: {
          notifications: [
            { characterId: 'maya', personId: 'p1', text: 'night' },
            { characterId: 'jo', personId: 'p2', text: 'hey' },
          ],
        },
      })
    ).toEqual({ channel: 'texts', characterId: 'maya' });
  });

  it('is DMs from their one sender', () => {
    expect(
      pausedConversationOf({
        type: 'dm_messages',
        payload: { characterId: 'maya', personId: 'p1', messages: [{ text: 'brb' }] },
      })
    ).toEqual({ channel: 'dms', characterId: 'maya' });
  });

  it('is nothing for a beat without messages', () => {
    expect(pausedConversationOf(undefined)).toBeNull();
    expect(pausedConversationOf({ type: 'email', payload: {} })).toBeNull();
    expect(pausedConversationOf({ type: 'dm_messages', payload: {} })).toBeNull();
  });
});

describe('the story goes on around the wait', () => {
  const now = new Date('2026-12-07T15:00:00Z');
  const later = new Date('2026-12-07T17:00:00Z');
  const earlier = new Date('2026-12-07T14:00:00Z');

  it('blocks only with the switch off', () => {
    expect(replyBlocks('on')).toBe(false);
    expect(replyBlocks('off')).toBe(true);
  });

  it('writes the reply once it is due, and not before', () => {
    expect(replyIsDue({ dueAt: later, now, phase: 'open', goesOn: 'on' })).toBe(false);
    expect(replyIsDue({ dueAt: earlier, now, phase: 'open', goesOn: 'on' })).toBe(true);
    expect(replyIsDue({ dueAt: now, now, phase: 'open', goesOn: 'on' })).toBe(true);
  });

  it('brings the reply forward at the beat the story must end on', () => {
    expect(replyIsDue({ dueAt: later, now, phase: 'must_end', goesOn: 'on' })).toBe(true);
    expect(replyIsDue({ dueAt: later, now, phase: 'closing', goesOn: 'on' })).toBe(false);
  });

  it('off the switch, any beat written while one is owed is the reply', () => {
    expect(replyIsDue({ dueAt: later, now, phase: 'open', goesOn: 'off' })).toBe(true);
  });

  it('holds the ending while a reply is pending', () => {
    expect(phaseWhileReplyPending('closing', true, 'on')).toBe('open');
    expect(phaseWhileReplyPending('must_end', true, 'on')).toBe('open');
    expect(phaseWhileReplyPending('must_end', false, 'on')).toBe('must_end');
    expect(phaseWhileReplyPending('closing', true, 'off')).toBe('closing');
  });

  it('never pauses again while a reply is pending', () => {
    const facts = {
      inFeature: true,
      firstStory: false,
      beatsInDay: 10,
      pausedInDay: false,
      phase: 'open' as const,
      sinceFirstBeatMs: PAUSE_FIRST_DAY_MS,
      beatInStory: 7,
    };
    expect(pausesAllowed(facts)).toBe(true);
    expect(pausesAllowed({ ...facts, replyPending: true })).toBe(false);
  });

  describe('the sweep', () => {
    const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60 * 1000);
    const sweep = (
      open: Date | null,
      active: Date,
      goesOn: 'on' | 'off' = 'on',
      seen: Date | null = null
    ) => sweepAction({ openTurnAt: open, lastActiveAt: active, lastSeenAt: seen, now, goesOn });

    it('writes the reply between beats', () => {
      expect(sweep(null, at(1))).toBe('write');
      expect(sweep(null, at(1), 'off')).toBe('write');
    });

    it('off the switch, keeps the reply owed for the next answer, never dropping it', () => {
      expect(sweep(at(60), at(60), 'off')).toBe('wait');
    });

    it('sets the open beat aside once the reader has been away 10 minutes', () => {
      expect(sweep(at(10), at(30))).toBe('set_aside');
      expect(sweep(at(45), at(50))).toBe('set_aside');
      expect(sweep(at(45), at(50), 'on', at(10))).toBe('set_aside');
    });

    it('waits for the next answer while the reader is active', () => {
      expect(sweep(at(9), at(30))).toBe('wait');
      // Answered more recently than the beat was written (clock skew): the later counts.
      expect(sweep(at(30), at(5))).toBe('wait');
    });

    it('never sets aside a beat the reader read in the last 10 minutes', () => {
      expect(sweep(at(600), at(600), 'on', at(2))).toBe('wait');
      expect(sweep(at(600), at(600), 'on', at(9))).toBe('wait');
    });
  });

  it('counts the beats written during the wait', () => {
    const turns = [{ turnOrder: 1 }, { turnOrder: 2 }, { turnOrder: 3 }, { turnOrder: 4 }];
    expect(beatsSincePause(turns, 2)).toBe(2);
    expect(beatsSincePause(turns, 4)).toBe(0);
    expect(beatsSincePause(turns, null)).toBe(0);
  });
});
