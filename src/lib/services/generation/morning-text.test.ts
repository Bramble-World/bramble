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
  morningDueAt,
  carriesMorningText,
  messagesFrom,
  withUnanswered,
  MORNING_KIND,
  MORNING_TEXT_AWAY_MS,
} = await import('./morning-text');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NY = 'America/New_York';
/** 15:00 in New York. */
const NOW = new Date('2026-11-25T20:00:00Z');
/** 10:12 the next morning in New York: a `tomorrow` reply's time. */
const TOMORROW = new Date('2026-11-26T15:12:00Z');

const facts = (change: Partial<MorningFacts> = {}): MorningFacts => ({
  isGuest: false,
  storyOpen: true,
  replyOwed: false,
  latestBeat: 'answered',
  answeredBeats: 1,
  openBeatFromSweep: false,
  lastActivityAt: new Date(NOW.getTime() - MORNING_TEXT_AWAY_MS),
  sinceFirstBeatMs: 2 * HOUR,
  lastMorningDueAt: null,
  dueAt: TOMORROW,
  awayDay: 1,
  timeZone: NY,
  now: NOW,
  ...change,
});

describe('who gets a morning text', () => {
  it('a new player away from a story between beats', () => {
    expect(morningTextAllowed(facts())).toBe(true);
  });

  it('a new player who left a beat open, unanswered (the app writes the next beat at once)', () => {
    expect(morningTextAllowed(facts({ latestBeat: 'open' }))).toBe(true);
  });

  it('on their first day, their sixth, and long after their first week (a reach-out)', () => {
    expect(morningTextAllowed(facts({ sinceFirstBeatMs: 0 }))).toBe(true);
    expect(morningTextAllowed(facts({ sinceFirstBeatMs: 7 * DAY - 1 }))).toBe(true);
    expect(morningTextAllowed(facts({ sinceFirstBeatMs: 90 * DAY }))).toBe(true);
  });

  it('on days 1, 3 and 7 away', () => {
    expect(morningTextAllowed(facts({ awayDay: 3 }))).toBe(true);
    expect(morningTextAllowed(facts({ awayDay: 7 }))).toBe(true);
  });

  it.each([
    ['a guest', { isGuest: true }],
    ['with the story ended, shelved or dropped', { storyOpen: false }],
    ['with a reply already owed (a real pause keeps priority)', { replyOwed: true }],
    ['before any beat in the story', { latestBeat: null }],
    [
      'with the story’s first beat open (never set aside)',
      { latestBeat: 'open' as const, answeredBeats: 0 },
    ],
    [
      'with the open beat one the reply sweep wrote',
      { latestBeat: 'open' as const, openBeatFromSweep: true },
    ],
    [
      'away from an open beat for less than 45 minutes',
      { latestBeat: 'open' as const, lastActivityAt: new Date(NOW.getTime() - 44 * MINUTE) },
    ],
    ['away for less than 45 minutes', { lastActivityAt: new Date(NOW.getTime() - 44 * MINUTE) }],
    ['on a day away no reach-out is due', { awayDay: null }],
    ['before any beat', { sinceFirstBeatMs: null }],
    [
      'twice landing on one local day',
      { lastMorningDueAt: new Date(TOMORROW.getTime() + 4 * HOUR) },
    ],
  ])('never %s', (_why, change) => {
    expect(morningTextAllowed(facts(change))).toBe(false);
  });

  it('once a local day, keyed on the day it lands, by the player’s clock', () => {
    // Set yesterday, landed today: tomorrow's is still theirs.
    const landedToday = new Date('2026-11-25T15:05:00Z');
    expect(morningTextAllowed(facts({ lastMorningDueAt: landedToday }))).toBe(true);
    // Set after midnight for later the same day: the next one lands the day after.
    expect(
      morningTextAllowed(
        facts({
          lastMorningDueAt: landedToday,
          now: new Date('2026-11-25T05:30:00Z'),
          lastActivityAt: new Date('2026-11-25T04:00:00Z'),
        })
      )
    ).toBe(true);
    // 23:30 in New York lands the day before tomorrow's; in London it's the same day.
    const late = new Date('2026-11-26T04:30:00Z');
    expect(morningTextAllowed(facts({ lastMorningDueAt: late }))).toBe(true);
    expect(morningTextAllowed(facts({ lastMorningDueAt: late, timeZone: 'Europe/London' }))).toBe(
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
    expect(
      morningSourceOf({ open: false, surface: texts('maya'), chosenReply: 'on my way' })
    ).toEqual({
      source: 'reply',
      conversation: { channel: 'texts', characterId: 'maya' },
    });
    expect(
      morningSourceOf({
        open: false,
        surface: { type: 'dm_messages', payload: { characterId: 'jo' } },
        chosenReply: 'ok',
      })
    ).toEqual({ source: 'reply', conversation: { channel: 'dms', characterId: 'jo' } });
  });

  it.each([
    ['an action on a beat of texts', { open: false, surface: texts('maya'), chosenReply: null }],
    ['a blank reply', { open: false, surface: texts('maya'), chosenReply: '  ' }],
    ['a plain beat', { open: false, surface: undefined, chosenReply: 'hey' }],
    [
      'an email',
      {
        open: false,
        surface: { type: 'email_message', payload: { fromCharacterId: 'boss' } },
        chosenReply: 'ok',
      },
    ],
    ['a plain beat left open', { open: true, surface: undefined, chosenReply: null }],
    [
      'an email left open',
      {
        open: true,
        surface: { type: 'email_message', payload: { fromCharacterId: 'boss' } },
        chosenReply: null,
      },
    ],
  ])('someone texts first after %s', (_why, beat) => {
    expect(morningSourceOf(beat).source).toBe('first_text');
  });

  it('texts left unanswered: the one who sent the newest texts again, in the same app', () => {
    expect(morningSourceOf({ open: true, surface: texts('maya'), chosenReply: null })).toEqual({
      source: 'follow_up',
      conversation: { channel: 'texts', characterId: 'maya' },
    });
    expect(
      morningSourceOf({
        open: true,
        surface: { type: 'dm_messages', payload: { characterId: 'jo' } },
        chosenReply: null,
      })
    ).toEqual({ source: 'follow_up', conversation: { channel: 'dms', characterId: 'jo' } });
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
    // Texting again after being left unanswered is a new text, not a reply;
    // in DMs, a new message.
    expect(morningTextMessage('follow_up')).toEqual(morningTextMessage('first_text'));
    expect(morningTextMessage('follow_up', 'dms')).toEqual({
      title: 'you’ve got a new message in your story.',
      body: 'they’re waiting on your answer.',
    });
    expect(morningTextMessage('reply', 'dms').title).toBe('you’ve got a reply in your story.');
  });
});

describe('when it lands', () => {
  const resetsAt = new Date(TOMORROW.getTime() + 3 * HOUR);

  it('at their usual hour while they have battery', () => {
    expect(morningDueAt(TOMORROW, { remaining: 3, resetsAt })).toBe(TOMORROW);
  });

  it('out of battery, no sooner than their next point back', () => {
    expect(morningDueAt(TOMORROW, { remaining: 0, resetsAt })).toBe(resetsAt);
    const early = new Date(TOMORROW.getTime() - HOUR);
    expect(morningDueAt(TOMORROW, { remaining: 0, resetsAt: early })).toBe(TOMORROW);
  });
});

describe('what went unanswered', () => {
  it('only the follow-up sender’s messages, newest first, texts or DMs', () => {
    const texts = {
      type: 'imessage_notifications',
      payload: {
        notifications: [
          { characterId: 'maya', text: 'where are you' },
          { characterId: 'jo', text: 'lol' },
          { characterId: 'maya', text: 'hello??' },
        ],
      },
    };
    expect(messagesFrom(texts, 'maya')).toEqual(['where are you', 'hello??']);
    const dms = {
      type: 'dm_messages',
      payload: { characterId: 'jo', messages: [{ text: 'b' }, { text: 'a' }] },
    };
    expect(messagesFrom(dms, 'jo')).toEqual(['b', 'a']);
    expect(messagesFrom(dms, 'maya')).toEqual([]);
    expect(messagesFrom(undefined, 'maya')).toEqual([]);
  });
});

describe('a follow-up as stored', () => {
  const from = { handle: 'maya-id', isSender: (h: string) => h === 'maya' || h === 'maya-id' };
  const n = (senderCharacterId: string, text: string) => ({ senderCharacterId, text });

  it('the new messages, then what went unanswered, verbatim, from the same sender', () => {
    expect(withUnanswered([n('maya', 'you there?')], from, ['where are you', 'hello??'])).toEqual([
      n('maya', 'you there?'),
      n('maya-id', 'where are you'),
      n('maya-id', 'hello??'),
    ]);
  });

  it('drops an exact echo, and cuts the new ones to keep at most three', () => {
    expect(
      withUnanswered(
        [n('maya', 'you there?'), n('maya', ' where are you '), n('maya', 'hello??')],
        from,
        ['where are you']
      )
    ).toEqual([n('maya', 'you there?'), n('maya', 'hello??'), n('maya-id', 'where are you')]);
    // A paraphrase is new as far as the server knows: kept, and the total held to three.
    expect(
      withUnanswered([n('maya', 'you there?'), n('maya', 'where r u'), n('maya', 'hello')], from, [
        'where are you',
        'hello??',
      ])
    ).toEqual([n('maya', 'you there?'), n('maya-id', 'where are you'), n('maya-id', 'hello??')]);
  });

  it('drops an echo of a text saved with a dash, now written without one', () => {
    expect(
      withUnanswered([n('maya', 'you there?'), n('maya', 'wait, where are you')], from, [
        'wait — where are you',
      ])
    ).toEqual([n('maya', 'you there?'), n('maya-id', 'wait — where are you')]);
  });

  it('as written when the beat doesn’t open with them, or only echoes', () => {
    const other = [n('jo', 'hey')];
    expect(withUnanswered(other, from, ['where are you'])).toEqual(other);
    const echo = [n('maya', 'where are you')];
    expect(withUnanswered(echo, from, ['where are you'])).toEqual(echo);
    expect(withUnanswered([], from, ['where are you'])).toEqual([]);
  });
});

describe('whether the beat written is the morning text', () => {
  it('only when its newest message is from the intended sender', () => {
    const from = (id: string) => ({
      type: 'imessage_notifications',
      payload: { notifications: [{ characterId: id }] },
    });
    expect(carriesMorningText(from('maya'), 'maya')).toBe(true);
    expect(carriesMorningText(from('jo'), 'maya')).toBe(false);
    expect(carriesMorningText(undefined, 'maya')).toBe(false);
    expect(
      carriesMorningText({ type: 'dm_messages', payload: { characterId: 'maya' } }, 'maya')
    ).toBe(true);
  });
});
