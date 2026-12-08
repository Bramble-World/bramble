import { describe, expect, it, vi } from 'vitest';
import type { CastCandidate, MorningFacts } from './morning-text';

vi.mock('@/index', () => ({ db: {} }));
vi.mock('@/env', () => ({ env: { PAUSES_ROLLOUT: 'admins' } }));

const {
  dayOfPlay,
  firstTexterOf,
  morningOnRequest,
  morningSourceOf,
  morningTextAllowed,
  morningTextMessage,
  MORNING_KIND,
  MORNING_TEXT_AWAY_MS,
} = await import('./morning-text');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NY = 'America/New_York';
/** 15:00 in New York. */
const NOW = new Date('2026-11-25T20:00:00Z');

const facts = (change: Partial<MorningFacts> = {}): MorningFacts => ({
  isGuest: false,
  storyOpen: true,
  replyOwed: false,
  latestAnswered: true,
  lastActivityAt: new Date(NOW.getTime() - MORNING_TEXT_AWAY_MS),
  sinceFirstBeatMs: 2 * HOUR,
  lastMorningAt: null,
  timeZone: NY,
  now: NOW,
  ...change,
});

describe('who gets a morning text', () => {
  it('a new player away from a story between beats', () => {
    expect(morningTextAllowed(facts())).toBe(true);
  });

  it('on their sixth day too, and the first day', () => {
    expect(morningTextAllowed(facts({ sinceFirstBeatMs: 7 * DAY - 1 }))).toBe(true);
    expect(morningTextAllowed(facts({ sinceFirstBeatMs: 0 }))).toBe(true);
  });

  it.each([
    ['a guest', { isGuest: true }],
    ['with the story ended, shelved or dropped', { storyOpen: false }],
    ['with a reply already owed (a real pause keeps priority)', { replyOwed: true }],
    ['with a beat left unanswered', { latestAnswered: false }],
    ['away for less than 45 minutes', { lastActivityAt: new Date(NOW.getTime() - 44 * MINUTE) }],
    ['from day 7 on', { sinceFirstBeatMs: 7 * DAY }],
    ['before any beat', { sinceFirstBeatMs: null }],
    ['twice in one local day', { lastMorningAt: new Date(NOW.getTime() - 5 * HOUR) }],
  ])('never %s', (_why, change) => {
    expect(morningTextAllowed(facts(change))).toBe(false);
  });

  it('once a local day: yesterday’s doesn’t count, today’s does, by the player’s clock', () => {
    // 23:30 the evening before, in New York (04:30 UTC today).
    const lastNight = new Date('2026-11-25T04:30:00Z');
    expect(morningTextAllowed(facts({ lastMorningAt: lastNight }))).toBe(true);
    // The same instant is already today in London.
    expect(morningTextAllowed(facts({ lastMorningAt: lastNight, timeZone: 'Europe/London' }))).toBe(
      false
    );
  });

  it('counts whole days since the first beat, from 0', () => {
    expect(dayOfPlay(2 * HOUR)).toBe(0);
    expect(dayOfPlay(DAY)).toBe(1);
    expect(dayOfPlay(6 * DAY + 23 * HOUR)).toBe(6);
  });
});

describe('a turn requested with a morning text set', () => {
  const due = new Date(NOW.getTime() + HOUR);

  it('before it’s due: dropped, the player came back on their own', () => {
    expect(morningOnRequest({ kind: MORNING_KIND, dueAt: due, now: NOW, dueReply: false })).toBe(
      'drop'
    );
  });

  it('once it’s due, or from the reply sweep: written', () => {
    expect(
      morningOnRequest({
        kind: MORNING_KIND,
        dueAt: due,
        now: new Date(due.getTime()),
        dueReply: false,
      })
    ).toBe('write');
    expect(morningOnRequest({ kind: MORNING_KIND, dueAt: due, now: NOW, dueReply: true })).toBe(
      'write'
    );
  });

  it('a real pause is none of its business', () => {
    for (const kind of ['soon', 'tonight', 'tomorrow', null]) {
      expect(morningOnRequest({ kind, dueAt: due, now: NOW, dueReply: false })).toBe('none');
    }
  });
});

describe('who texts', () => {
  const texts = (sender: string) => ({
    type: 'imessage_notifications',
    payload: { notifications: [{ characterId: sender }, { characterId: 'older' }] },
  });

  it('the person the player texted back, in the same app', () => {
    expect(morningSourceOf({ surface: texts('maya'), chosenReply: 'on my way' })).toEqual({
      source: 'reply',
      conversation: { channel: 'texts', characterId: 'maya' },
    });
    expect(
      morningSourceOf({
        surface: { type: 'dm_messages', payload: { characterId: 'jo' } },
        chosenReply: 'ok',
      })
    ).toEqual({ source: 'reply', conversation: { channel: 'dms', characterId: 'jo' } });
  });

  it.each([
    ['an action on a beat of texts', { surface: texts('maya'), chosenReply: null }],
    ['a blank reply', { surface: texts('maya'), chosenReply: '  ' }],
    ['a plain beat', { surface: undefined, chosenReply: 'hey' }],
    [
      'an email',
      {
        surface: { type: 'email_message', payload: { fromCharacterId: 'boss' } },
        chosenReply: 'ok',
      },
    ],
  ])('someone texts first after %s', (_why, beat) => {
    expect(morningSourceOf(beat).source).toBe('first_text');
  });

  it('someone texts first at an episode break with nothing read (no beat)', () => {
    expect(morningSourceOf(null).source).toBe('first_text');
  });

  const candidate = (change: Partial<CastCandidate> & { characterId: string }): CastCandidate => ({
    tier: null,
    involvement: 0,
    role: 'supporting',
    ...change,
  });

  it('the first texter is the main cast first, then the most involved, then by role', () => {
    expect(
      firstTexterOf([
        candidate({ characterId: 'busy', involvement: 9 }),
        candidate({ characterId: 'main', tier: 'main', involvement: 1 }),
      ])
    ).toBe('main');
    expect(
      firstTexterOf([
        candidate({ characterId: 'a', involvement: 2 }),
        candidate({ characterId: 'b', involvement: 5 }),
      ])
    ).toBe('b');
    expect(
      firstTexterOf([
        candidate({ characterId: 'extra', tier: 'extra', involvement: 9 }),
        candidate({ characterId: 'unjudged', involvement: 1 }),
      ])
    ).toBe('unjudged');
    expect(
      firstTexterOf([
        candidate({ characterId: 'side', involvement: 3 }),
        candidate({ characterId: 'rival', role: 'antagonist', involvement: 3 }),
      ])
    ).toBe('rival');
    expect(firstTexterOf([])).toBeNull();
  });
});

describe('the notification', () => {
  it('never names anyone, and says which it is', () => {
    expect(morningTextMessage('reply')).toEqual({
      title: 'you’ve got a reply in your story.',
      body: 'they’re waiting on your answer.',
    });
    expect(morningTextMessage('first_text')).toEqual({
      title: 'you’ve got a new text in your story.',
      body: 'they’re waiting on your answer.',
    });
  });
});
