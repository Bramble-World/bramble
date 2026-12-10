import { describe, expect, it } from 'vitest';
import type { PublicPerson } from '@/lib/services/persons/persons.types';
import type { PublicStoryline } from '@/lib/services/storylines/storylines.types';
import type { YourLife } from '@/lib/services/life/your-life.service';
import type { TurnWithChoices } from '@/lib/services/sessions/sessions.types';
import {
  answeredTurnView,
  energyView,
  arcView,
  personDetailView,
  personView,
  sessionView,
  currentPlaythroughView,
  episodeBreakView,
  storylineDetailView,
  turnView,
  endingView,
  lifeView,
  yourLifeView,
  worldEventView,
  beatDraftView,
  phoneDmThreadSummaryView,
  phoneDmThreadView,
  phoneTextThreadSummaryView,
  phoneTextThreadView,
  postEmailView,
  surfaceView,
  phoneTabView,
  moneyView,
  phoneSoonView,
} from './index';
import type { TabEntry } from '@/lib/phone/tab/ledger';
import type { SoonMonth } from '@/lib/services/phone/soon.service';
import type { DmThread } from '@/lib/phone/dms';

/**
 * Every fixture is deliberately loaded with the things that must not ship, so
 * a view that leaks has something to leak.
 */
const person: PublicPerson = {
  id: 'p1',
  name: 'Maya',
  isSelf: false,
  voiceProfile: {
    tone: 'clipped',
    quirks: ['changes the subject'],
    vocabulary: ['honestly'],
    sampleTurns: ['i really did think you knew'],
  },
};

const storyline: PublicStoryline = {
  id: 's1',
  title: 'The Unsent Apology',
  sourceSurface: 'imessage',
  setting: 'Two flats and a group chat, March to June.',
  tone: 'wistful',
  status: 'ready',
  failureReason: null,
  arcSummary: 'It began badly and ends with them reconciled on a rooftop.',
  arcSummaryGeneratedAt: new Date('2026-06-01T10:00:00.000Z'),
  createdAt: new Date('2026-03-01T10:00:00.000Z'),
};

const turn: TurnWithChoices = {
  id: 't1',
  sessionId: 'sess1',
  turnOrder: 3,
  narrativeContent: 'She answers before you have finished typing.',
  headline: null,
  isEnding: false,
  selectedChoiceId: null,
  respondedAt: null,
  surfaces: [],
  choices: [
    {
      id: 'c1',
      turnId: 't1',
      label: 'Tell her the truth',
      description: 'It may not land.',
      reply: "i'm still in love with you",
      orderIndex: 0,
    },
    {
      id: 'c2',
      turnId: 't1',
      label: 'Change the subject',
      description: null,
      reply: null,
      orderIndex: 1,
    },
  ],
};

/** A beat that plays out on the phone. Its texts avoid every FORBIDDEN word. */
const phoneTurn: TurnWithChoices = {
  ...turn,
  id: 't2',
  headline: 'Maya just texted you at 1:47.',
  narrativeContent: 'You read it with the sound off.',
  surfaces: [
    {
      type: 'imessage_notifications',
      clockTime: '1:47',
      dateLabel: 'Saturday, June 14',
      notifications: [
        { sender: { id: 'p1', name: 'Maya', isSelf: false }, text: 'are you awake' },
        { sender: { id: 'p1', name: 'Maya', isSelf: false }, text: 'i saw the photos' },
      ],
    },
  ],
};

/** A beat of DMs (phone apps). Its messages avoid every FORBIDDEN word. */
const dmTurn: TurnWithChoices = {
  ...turn,
  id: 't3',
  headline: 'Maya just slid into your DMs.',
  surfaces: [
    {
      type: 'dm_messages',
      clockTime: '1:47',
      dateLabel: null,
      sender: { id: 'p1', name: 'Maya', isSelf: false },
      messages: [{ text: 'saw your post' }, { text: 'hiii' }],
    },
  ],
};

/** A past email in post (`GET /api/v1/me/post`). */
const postEmail = {
  from: 'Maya',
  fromPerson: { id: 'p1', name: 'Maya', isSelf: false },
  subject: 'about the key',
  preview: 'i kept it.',
  timeLabel: '1:31 am',
  storylineId: 's1',
  turnId: 't1',
  at: new Date('2026-12-01T01:31:00.000Z'),
  replied: true,
};

/** A beat with a request in tab (phone apps), and the two choices that answer it. */
const tabTurn: TurnWithChoices = {
  ...turn,
  id: 't4',
  headline: 'Nessa asked for the pizza money.',
  surfaces: [
    {
      type: 'bank_transaction',
      kind: 'request',
      person: { id: 'p2', name: 'Nessa', isSelf: false },
      merchant: null,
      amountCents: 1800,
      note: '🍕 pizza night',
      what: null,
      eventLabel: null,
      planId: null,
      clockTime: '1:41',
      dateLabel: null,
    },
  ],
  choices: [
    {
      id: 'c1',
      turnId: 't4',
      label: 'Pay Nessa back',
      description: null,
      reply: null,
      act: { type: 'bank_pay', surface: 0 },
      orderIndex: 0,
    },
    {
      id: 'c2',
      turnId: 't4',
      label: 'Not right now',
      description: null,
      reply: null,
      act: { type: 'bank_decline', surface: 0 },
      orderIndex: 1,
    },
  ],
};

const tabEntry: TabEntry = {
  id: 'ts1',
  kind: 'purchase',
  status: 'paid',
  person: null,
  merchant: 'the paper moons',
  note: '🎟️ finally!!',
  what: '2 tickets · ferry hall',
  eventLabel: 'tue, dec 15, 8 pm',
  planId: null,
  amountCents: 4800,
  changeCents: -4800,
  at: new Date('2026-12-01T23:02:00.000Z'),
  settledAt: new Date('2026-12-01T23:02:00.000Z'),
  clockTime: '11:02',
  dateLabel: null,
  storylineId: 's1',
  sessionId: 'sess1',
  turnId: 't4',
};

/** A calendar invite (soon), answered by its choices' acts. */
const inviteTurn: TurnWithChoices = {
  ...turn,
  id: 't5',
  headline: 'Maya just invited you to something.',
  surfaces: [
    {
      type: 'calendar_invite',
      from: { id: 'p1', name: 'Maya', isSelf: false },
      title: "party at maya's",
      date: '2026-12-12',
      time: '21:00',
      timeLabel: '9:00 pm',
      timeZone: 'America/New_York',
      approximate: false,
      place: "maya's place",
      note: null,
      going: [{ id: 'p2', name: 'Nessa', isSelf: false }],
      clockTime: '1:47',
    },
  ],
  choices: [
    {
      id: 'c1',
      turnId: 't5',
      label: "I'm in",
      description: null,
      reply: null,
      act: { type: 'calendar_accept', surface: 0 },
      orderIndex: 0,
    },
    {
      id: 'c2',
      turnId: 't5',
      label: "Can't make it",
      description: null,
      reply: null,
      act: { type: 'calendar_decline', surface: 0 },
      orderIndex: 1,
    },
    {
      id: 'c3',
      turnId: 't5',
      label: "Ask who's going",
      description: null,
      reply: "who's going?",
      act: null,
      orderIndex: 2,
    },
  ],
};

/** soon's month, with a row's internals riding along on a plan. */
const soonMonth = {
  month: '2026-12',
  today: '2026-12-05',
  timeZone: 'America/New_York',
  plans: [],
  comingUp: [
    {
      id: 'plan1',
      sessionId: 'sess1',
      storylineId: 's1',
      storyTitle: 'the wedding',
      storyEnded: false,
      source: 'invite',
      status: 'accepted',
      title: "party at maya's",
      place: "maya's place",
      note: null,
      date: '2026-12-12',
      time: '21:00',
      timeZone: 'America/New_York',
      approximate: false,
      from: { id: 'p1', name: 'Maya', isSelf: false },
      people: [{ id: 'p1', name: 'Maya', isSelf: false }],
      createdAt: new Date(),
      faded: false,
      userId: 'u1',
      turnId: 't5',
      startsAt: new Date(),
    },
  ],
  earlier: [],
} as unknown as SoonMonth;

const dmThread: DmThread = {
  person: { id: 'p1', name: 'Maya', isSelf: false },
  unread: true,
  messages: [
    {
      from: 'you',
      text: 'lol hi',
      at: new Date('2026-12-01T01:00:00.000Z'),
      clockTime: null,
      dateLabel: null,
      storylineId: 's1',
      turnId: 't0',
    },
    {
      from: 'them',
      text: 'saw your post',
      at: new Date('2026-12-02T01:47:00.000Z'),
      clockTime: '1:47',
      dateLabel: null,
      storylineId: 's2',
      turnId: 't3',
    },
  ],
};

const worldEvent = {
  eventId: 'e1',
  storylineId: 's1',
  storylineTitle: 'The Unsent Apology',
  title: 'The apology that landed wrong',
  description: 'An apology was offered and waved away before it finished.',
  occurredAt: new Date('2026-04-02T18:00:00.000Z'),
  people: [
    { id: 'p0', name: 'Blossom', isSelf: true },
    { id: 'p1', name: 'Maya', isSelf: false },
  ],
  score: 9,
  playthrough: null,
};

describe('views', () => {
  it('reduces a person to what a reader may see', () => {
    expect(personView(person)).toStrictEqual({ id: 'p1', name: 'Maya', isSelf: false });
  });

  it('renders a turn as headline, narrative, ending, choices and surfaces, and nothing else', () => {
    expect(turnView(turn)).toStrictEqual({
      id: 't1',
      headline: null,
      narrative: 'She answers before you have finished typing.',
      isEnding: false,
      choices: [
        {
          id: 'c1',
          label: 'Tell her the truth',
          description: 'It may not land.',
          reply: "i'm still in love with you",
          act: null,
          typed: false,
        },
        {
          id: 'c2',
          label: 'Change the subject',
          description: null,
          reply: null,
          act: null,
          typed: false,
        },
      ],
      surfaces: [],
      episode: null,
      typable: null,
    });
  });

  describe('typable', () => {
    const typing = { phoneApps: true, typing: true };

    it('is the limit on an open beat of texts, for a reader who may type', () => {
      expect(turnView(phoneTurn, undefined, typing).typable).toStrictEqual({ maxLength: 280 });
    });

    it('is null for a guest or an app that cannot type', () => {
      expect(turnView(phoneTurn).typable).toBeNull();
      expect(turnView(phoneTurn, undefined, { phoneApps: true }).typable).toBeNull();
      expect(turnView(phoneTurn, undefined, { phoneApps: true, typing: false }).typable).toBeNull();
    });

    it('is on a DM beat only for an app that shows phone apps', () => {
      expect(turnView(dmTurn, undefined, typing).typable).not.toBeNull();
      expect(turnView(dmTurn, undefined, { phoneApps: false, typing: true }).typable).toBeNull();
    });

    it('is null on a beat set aside for a reply', () => {
      expect(
        turnView({ ...phoneTurn, setAsideAt: new Date() }, undefined, typing).typable
      ).toBeNull();
    });

    it('is null without texts, on an ending, or once answered', () => {
      expect(turnView(turn, undefined, typing).typable).toBeNull();
      expect(turnView({ ...phoneTurn, isEnding: true }, undefined, typing).typable).toBeNull();
      expect(
        answeredTurnView({ ...phoneTurn, selectedChoiceId: 'c1' }, typing).turn.typable
      ).toBeNull();
    });

    it('is null when no choice sends words, or one acts in an app', () => {
      const noWords = phoneTurn.choices.map((c) => ({ ...c, reply: null }));
      expect(turnView({ ...phoneTurn, choices: noWords }, undefined, typing).typable).toBeNull();
      const acts = [
        ...phoneTurn.choices,
        {
          id: 'c9',
          turnId: 't2',
          label: 'Pay her back',
          description: null,
          reply: null,
          act: { type: 'bank_pay' as const, surface: 0 },
          orderIndex: 2,
        },
      ];
      expect(turnView({ ...phoneTurn, choices: acts }, undefined, typing).typable).toBeNull();
    });
  });

  it("flags the reader's own reply on an answered turn, in its history", () => {
    const own = {
      id: 'c3',
      turnId: 't1',
      label: 'Your own reply',
      description: null,
      reply: 'ok but why',
      act: null,
      orderIndex: 2,
      typed: true,
    };
    const answered = { ...turn, choices: [...turn.choices, own], selectedChoiceId: 'c3' };
    const view = answeredTurnView(answered);
    expect(view.chosenChoiceId).toBe('c3');
    expect(view.turn.choices.map((c) => c.typed)).toEqual([false, false, true]);
    expect(view.turn.choices[2]).toMatchObject({ reply: 'ok but why', act: null });
  });

  it('renders a surface as its type and fields — no version, no character ids', () => {
    expect(turnView(phoneTurn).surfaces).toStrictEqual([
      {
        type: 'imessage_notifications',
        clockTime: '1:47',
        dateLabel: 'Saturday, June 14',
        notifications: [
          { sender: { id: 'p1', name: 'Maya', isSelf: false }, text: 'are you awake' },
          { sender: { id: 'p1', name: 'Maya', isSelf: false }, text: 'i saw the photos' },
        ],
      },
    ]);
    expect(turnView(phoneTurn).headline).toBe('Maya just texted you at 1:47.');
  });

  it('renders DMs as one sender and their messages to an app with phone apps', () => {
    expect(turnView(dmTurn, undefined, { phoneApps: true }).surfaces).toStrictEqual([
      {
        type: 'dm_messages',
        clockTime: '1:47',
        dateLabel: null,
        sender: { id: 'p1', name: 'Maya', isSelf: false },
        messages: [{ text: 'saw your post' }, { text: 'hiii' }],
      },
    ]);
  });

  // An older app is never sent a type it doesn't know: the same messages, as texts.
  it('sends DMs as texts to any other app, wherever a turn is shown', () => {
    const asTexts = [
      {
        type: 'imessage_notifications',
        clockTime: '1:47',
        dateLabel: null,
        notifications: [
          { sender: { id: 'p1', name: 'Maya', isSelf: false }, text: 'saw your post' },
          { sender: { id: 'p1', name: 'Maya', isSelf: false }, text: 'hiii' },
        ],
      },
    ];
    expect(turnView(dmTurn).surfaces).toStrictEqual(asTexts);
    expect(turnView(dmTurn, undefined, { phoneApps: false }).surfaces).toStrictEqual(asTexts);
    expect(answeredTurnView(dmTurn).turn.surfaces).toStrictEqual(asTexts);
    const session = sessionView({
      id: 'sess1',
      storylineId: 's1',
      state: 'awaiting_answer',
      turnsAnswered: 1,
      turn: dmTurn,
      history: [dmTurn],
    });
    expect(JSON.stringify(session)).not.toContain('dm_messages');
    const shown = sessionView({
      id: 'sess1',
      storylineId: 's1',
      state: 'awaiting_answer',
      turnsAnswered: 1,
      turn: dmTurn,
      history: [dmTurn],
      client: { phoneApps: true },
    });
    expect(shown.turn?.surfaces[0].type).toBe('dm_messages');
    expect(shown.history[0].turn.surfaces[0].type).toBe('dm_messages');

    const draft = {
      kind: 'dm_messages' as const,
      headline: 'Maya just slid into your DMs.',
      surfaces: dmTurn.surfaces,
      narrative: null,
    };
    expect(beatDraftView(draft)).toStrictEqual({
      ...draft,
      kind: 'imessage_notifications',
      surfaces: asTexts,
    });
    expect(beatDraftView(draft, { phoneApps: true }).kind).toBe('dm_messages');
  });

  it('lists a DM thread by its last message, and shows it whole, dates as ISO', () => {
    expect(phoneDmThreadSummaryView(dmThread)).toStrictEqual({
      person: { id: 'p1', name: 'Maya', isSelf: false },
      lastMessage: {
        from: 'them',
        text: 'saw your post',
        at: '2026-12-02T01:47:00.000Z',
        clockTime: '1:47',
        dateLabel: null,
        storylineId: 's2',
        turnId: 't3',
      },
      unread: true,
    });
    const view = phoneDmThreadView(dmThread, true);
    expect(view.messages.map((m) => [m.from, m.text, m.at])).toEqual([
      ['you', 'lol hi', '2026-12-01T01:00:00.000Z'],
      ['them', 'saw your post', '2026-12-02T01:47:00.000Z'],
    ]);
    expect(view.truncated).toBe(true);
  });

  it('lists a texts thread as a DM thread, with the story its last message is in', () => {
    expect(phoneTextThreadSummaryView(dmThread, 'The spare key')).toStrictEqual({
      ...phoneDmThreadSummaryView(dmThread),
      storyTitle: 'The spare key',
    });
    expect(phoneTextThreadView(dmThread, 'The spare key', false)).toStrictEqual({
      ...phoneDmThreadView(dmThread, false),
      storyTitle: 'The spare key',
    });
  });

  it("shows a turn's email with its sender's person, and none for a place", () => {
    const fromMaya = {
      type: 'email' as const,
      from: 'Maya',
      fromPerson: { id: 'p1', name: 'Maya', isSelf: false },
      timeLabel: '1:31 am',
      subject: 'about the key',
      body: 'i kept it.',
    };
    expect(surfaceView(fromMaya)).toStrictEqual(fromMaya);
    const fromPlace = { ...fromMaya, from: 'housing office', fromPerson: null };
    expect(surfaceView(fromPlace)).toStrictEqual(fromPlace);
    // The draft carries it the same way.
    expect(
      beatDraftView({ kind: 'email', headline: 'h', surfaces: [fromMaya], narrative: null })
        .surfaces
    ).toStrictEqual([fromMaya]);
  });

  it("shows a past email in post with its sender's person, or none for a place", () => {
    expect(postEmailView(postEmail)).toStrictEqual({
      from: 'Maya',
      fromPerson: { id: 'p1', name: 'Maya', isSelf: false },
      subject: 'about the key',
      preview: 'i kept it.',
      timeLabel: '1:31 am',
      storylineId: 's1',
      turnId: 't1',
      at: '2026-12-01T01:31:00.000Z',
      replied: true,
    });
    expect(
      postEmailView({ ...postEmail, from: 'housing office', fromPerson: null }).fromPerson
    ).toBeNull();
  });

  // Nullable, not empty-string — the turn schema's own words are "Null if the
  // label says enough". The Swift client models it as an optional.
  /**
   * The list names beats the reader has not reached, on purpose — that is what
   * makes "play from here" possible. What it must not carry is the machinery the
   * story is written with.
   */
  it('offers a moment by its title, its score and nothing else', () => {
    expect(worldEventView(worldEvent, 1)).toStrictEqual({
      eventId: 'e1',
      storylineId: 's1',
      storylineTitle: 'The Unsent Apology',
      title: 'The apology that landed wrong',
      description: 'An apology was offered and waved away before it finished.',
      occurredAt: '2026-04-02T18:00:00.000Z',
      people: [
        { id: 'p0', name: 'Blossom', isSelf: true },
        { id: 'p1', name: 'Maya', isSelf: false },
      ],
      score: 9,
      weight: 1,
      playthrough: null,
    });
  });

  // The card shows names, and the reader reads differently from everyone else.
  it('carries who was there, reader first', () => {
    const view = worldEventView(worldEvent, 1);

    expect(view.people.map((p) => p.name)).toStrictEqual(['Blossom', 'Maya']);
    expect(view.people[0].isSelf).toBe(true);
  });

  it('carries a beat nobody was recorded at as an empty cast, not a missing one', () => {
    expect(worldEventView({ ...worldEvent, people: [] }, 1).people).toStrictEqual([]);
  });

  it('keeps an undated moment null rather than inventing a date', () => {
    expect(worldEventView({ ...worldEvent, occurredAt: null }, 0.5).occurredAt).toBeNull();
  });

  // What turns "play" into "continue" on the card.
  it('carries a playthrough when one was opened at this moment', () => {
    const view = worldEventView(
      {
        ...worldEvent,
        playthrough: {
          sessionId: 'sess1',
          turnsAnswered: 4,
          lastActiveAt: new Date('2026-05-01T09:30:00.000Z'),
        },
      },
      1
    );

    expect(view.playthrough).toStrictEqual({
      sessionId: 'sess1',
      turnsAnswered: 4,
      lastActiveAt: '2026-05-01T09:30:00.000Z',
    });
  });

  /**
   * Always present, never absent. A client branching on a missing key behaves
   * differently from one branching on null, and only one of those is testable.
   */
  it('says null rather than omitting an unplayed moment', () => {
    expect(worldEventView(worldEvent, 1)).toHaveProperty('playthrough', null);
  });

  it('renders an answered turn with the decision that closed it', () => {
    const answered = { ...turn, selectedChoiceId: 'c1' };

    expect(answeredTurnView(answered)).toStrictEqual({
      turn: turnView(answered),
      chosenChoiceId: 'c1',
    });
  });

  /**
   * A reader resuming a moment opened days ago needs to see what they already
   * decided — without it the narrative refers to choices they cannot see.
   */
  it('carries history oldest first, and [] when nothing is answered', () => {
    const first = { ...turn, id: 't1', turnOrder: 1, selectedChoiceId: 'c1' };
    const second = { ...turn, id: 't2', turnOrder: 2, selectedChoiceId: 'c2' };

    const view = sessionView({
      id: 'sess1',
      storylineId: 's1',
      state: 'awaiting_answer',
      turnsAnswered: 2,
      turn,
      history: [first, second],
    });

    expect(view.history.map((h) => h.turn.id)).toStrictEqual(['t1', 't2']);
    expect(view.history.map((h) => h.chosenChoiceId)).toStrictEqual(['c1', 'c2']);
    expect(
      sessionView({
        id: 'sess1',
        storylineId: 's1',
        state: 'awaiting_turn',
        turnsAnswered: 0,
        turn: null,
        history: [],
      }).history
    ).toStrictEqual([]);
  });

  /**
   * A denominator this file otherwise refuses — and the exception is the point.
   * Progress denominators are banned because a story's length is only a budget;
   * twenty is a real number the server enforces.
   */
  it('reports a balance with the ceiling it is measured against', () => {
    expect(
      energyView({
        remaining: 7,
        limit: 20,
        resetsAt: new Date('2026-10-03T09:00:00.000Z'),
        fullAt: new Date('2026-10-03T21:30:00.000Z'),
      })
    ).toStrictEqual({
      remaining: 7,
      limit: 20,
      resetsAt: '2026-10-03T09:00:00.000Z',
      fullAt: '2026-10-03T21:30:00.000Z',
    });
  });

  it('says null rather than inventing a reset when nothing is spent', () => {
    const full = energyView({ remaining: 20, limit: 20, resetsAt: null, fullAt: null });
    expect(full.resetsAt).toBeNull();
    expect(full.fullAt).toBeNull();
  });

  it('keeps a missing choice description as null', () => {
    expect(turnView(turn).choices[1].description).toBeNull();
  });

  it('carries setting as the premise and never the arc summary', () => {
    const view = arcView(storyline, 'protagonist', new Date('2026-06-02T09:00:00.000Z'));

    expect(view.setting).toBe('Two flats and a group chat, March to June.');
    expect(view.lastPlayedAt).toBe('2026-06-02T09:00:00.000Z');
    expect(view.startable).toBe(true);
  });

  it('marks a storyline that is not ready as unstartable', () => {
    expect(arcView({ ...storyline, status: 'generating' }).startable).toBe(false);
    expect(arcView({ ...storyline, status: 'failed' }).startable).toBe(false);
  });

  it('emits dates as ISO strings, never Date objects', () => {
    const view = arcView(storyline, 'protagonist', new Date('2026-06-02T09:00:00.000Z'));
    expect(typeof view.lastPlayedAt).toBe('string');
  });
  /**
   * Screens 10 and 11 from one payload. Everything here is recorded fact —
   * there is no hook line and no bio, because filling those would mean a model
   * writing a sentence about a real person the reader knows.
   */
  it('gives a person their relationship and their arcs, and nothing invented', () => {
    const view = personDetailView({
      person,
      relationshipType: 'oldest friend',
      arcs: [{ storyline, role: 'antagonist', lastPlayedAt: new Date('2026-06-02T09:00:00.000Z') }],
    });

    expect(view).toStrictEqual({
      id: 'p1',
      name: 'Maya',
      isSelf: false,
      relationshipType: 'oldest friend',
      arcs: [
        {
          storylineId: 's1',
          title: 'The Unsent Apology',
          setting: 'Two flats and a group chat, March to June.',
          tone: 'wistful',
          role: 'antagonist',
          lastPlayedAt: '2026-06-02T09:00:00.000Z',
          startable: true,
        },
      ],
    });
  });

  it('leaves a never-played arc null rather than dating it', () => {
    const view = personDetailView({
      person,
      relationshipType: null,
      arcs: [{ storyline, role: 'supporting', lastPlayedAt: null }],
    });

    expect(view.arcs[0].lastPlayedAt).toBeNull();
  });
});

/**
 * The test that keeps the layer honest.
 *
 * The exclusion list is not a paragraph people remember — it is this assertion.
 * It fails the moment someone writes `{...person}` instead of assigning fields,
 * and it keeps failing as new columns appear upstream, which is exactly when a
 * hand-maintained allowlist would silently stop covering them.
 *
 * `clerkId` is the sharpest of these: `PublicUser` carries it, and the only
 * thing stopping it shipping today is that one route hand-picks two fields.
 */
describe('soon: calendar invites and acts', () => {
  it('sends an app that shows phone apps the invite and each choice’s act', () => {
    const view = turnView(inviteTurn, undefined, { phoneApps: true });
    expect(view.surfaces).toEqual([
      {
        type: 'calendar_invite',
        from: { id: 'p1', name: 'Maya', isSelf: false },
        title: "party at maya's",
        date: '2026-12-12',
        time: '21:00',
        timeLabel: '9:00 pm',
        place: "maya's place",
        note: null,
        going: [{ id: 'p2', name: 'Nessa', isSelf: false }],
        clockTime: '1:47',
      },
    ]);
    expect(view.choices.map((c) => c.act)).toEqual([
      { type: 'calendar_accept', surface: 0 },
      { type: 'calendar_decline', surface: 0 },
      null,
    ]);
  });

  it('sends any other app the beat without the invite, and no acts', () => {
    for (const client of [undefined, { phoneApps: false }]) {
      const view = turnView(inviteTurn, undefined, client);
      expect(view.surfaces).toEqual([]);
      expect(view.choices.map((c) => c.act)).toEqual([null, null, null]);
      expect(view.choices.map((c) => c.label)).toEqual([
        "I'm in",
        "Can't make it",
        "Ask who's going",
      ]);
    }
    const draft = {
      kind: 'calendar_invite' as const,
      headline: 'Maya just invited you.',
      surfaces: inviteTurn.surfaces,
      narrative: null,
    };
    expect(beatDraftView(draft)).toMatchObject({ kind: 'none', surfaces: [] });
    expect(beatDraftView(draft, { phoneApps: true })).toMatchObject({
      kind: 'calendar_invite',
      surfaces: [{ type: 'calendar_invite' }],
    });
  });

  it('shows a plan with its story, never the row behind it', () => {
    const [plan] = phoneSoonView(soonMonth).comingUp;
    expect(plan).toEqual({
      id: 'plan1',
      title: "party at maya's",
      date: '2026-12-12',
      time: '21:00',
      timeLabel: '9:00 pm',
      place: "maya's place",
      note: null,
      status: 'accepted',
      source: 'invite',
      from: { id: 'p1', name: 'Maya', isSelf: false },
      people: [{ id: 'p1', name: 'Maya', isSelf: false }],
      approximate: false,
      story: { storylineId: 's1', sessionId: 'sess1', title: 'the wedding', ended: false },
      faded: false,
    });
  });
});

describe('nothing internal escapes any view', () => {
  const FORBIDDEN = [
    'clerkId',
    'userId',
    'sourceContactRef',
    'voiceProfile',
    'sampleTurns',
    'want',
    'avoids',
    'generationRationale',
    'stakes',
    'arcSummary',
    'failureReason',
    'playheadOrder',
    'narrativeOrder',
    'triggeredByTurnId',
    'orderIndex',
    // A surface's people are people, never per-storyline castings.
    'characterId',
    // Life state: only the bar's cells and a few words are ever shown.
    'closeness',
    'trust',
    'tension',
    'facts',
    // Cast tiers are shown only as sections in the reader's words.
    'castTier',
    'tier',
    // A plan's row: the instant is the server's, the owner is the reader.
    'startsAt',
    'createdAt',
  ];

  const everyView = () => [
    personView(person),
    turnView(turn),
    turnView(phoneTurn),
    turnView(dmTurn, undefined, { phoneApps: true }),
    turnView(dmTurn),
    turnView(inviteTurn, undefined, { phoneApps: true }),
    turnView(inviteTurn),
    phoneSoonView(soonMonth),
    phoneDmThreadView(dmThread, false),
    phoneTextThreadView(dmThread, 'The spare key', false),
    postEmailView(postEmail),
    turnView(tabTurn, undefined, { phoneApps: true }),
    turnView(tabTurn),
    phoneTabView({ balanceCents: 19_360, activity: [tabEntry], truncated: false }),
    arcView(storyline, 'supporting', new Date()),
    storylineDetailView(storyline, [person]),
    worldEventView(worldEvent, 1),
    personDetailView({
      person,
      relationshipType: 'oldest friend',
      arcs: [{ storyline, role: 'antagonist', lastPlayedAt: new Date() }],
    }),
    sessionView({
      id: 'sess1',
      storylineId: 's1',
      state: 'awaiting_answer',
      turnsAnswered: 3,
      turn,
      history: [],
    }),
    storylineDetailView(storyline, [person], new Map([['p1', standing]])),
    personDetailView({ person, relationshipType: 'your ex', arcs: [], standing }),
    turnView(turn, [remembered]),
    lifeView({ yourPeople: [lifePerson('main')], aroundYou: [lifePerson('supporting')] }),
    yourLifeView(yourLife),
  ];

  it.each(FORBIDDEN)('never serialises %s', (key) => {
    const serialised = JSON.stringify(everyView());
    expect(serialised).not.toContain(key);
  });

  // The content, not just the key — a leak that renamed the field would still
  // be a leak.
  it.each([
    ['the arc summary', 'reconciled on a rooftop'],
    ['a voice sample', 'i really did think you knew'],
  ])('never serialises %s', (_label, content) => {
    expect(JSON.stringify(everyView())).not.toContain(content);
  });
});

/** "your life", with a hidden number riding along on each scale and the current story. */
const yourLife = {
  stats: {
    mood: {
      cells: 4,
      word: 'kind of meh',
      moved: 'down' as const,
      mood: 37,
      settledAt: new Date(),
    },
    social: { cells: 7, word: 'liked', moved: null, social: 71 },
  },
  current: {
    sessionId: 'sess1',
    storylineId: 's1',
    title: 'the wedding',
    episode: 3,
    episodes: 4,
    userId: 'u1',
  },
  timeline: [
    {
      sessionId: 'sess0',
      storylineId: 's0',
      title: 'the spare key',
      line: 'you danced',
      // A fixed time: a clock reading such as 00:37 would trip the check below.
      endedAt: new Date('2026-12-01T10:00:00.000Z'),
    },
  ],
} as unknown as YourLife;

describe('yourLifeView', () => {
  it('shows each scale as cells, a word and a direction, and never its number', () => {
    const view = yourLifeView(yourLife);
    expect(view.stats).toEqual({
      mood: { cells: 4, word: 'kind of meh', moved: 'down' },
      social: { cells: 7, word: 'liked', moved: null },
    });
    expect(view.current).toEqual({
      sessionId: 'sess1',
      storylineId: 's1',
      title: 'the wedding',
      episode: 3,
      episodes: 4,
    });
    expect(view.timeline[0].endedAt).toEqual(expect.any(String));
    expect(JSON.stringify(view)).not.toMatch(/\b(37|71)\b|settledAt/);
  });

  it('says null for both outside a story told in episodes', () => {
    const view = yourLifeView({
      ...yourLife,
      current: { ...yourLife.current!, episode: null, episodes: null },
    });
    expect(view.current).toMatchObject({ episode: null, episodes: null });
  });
});

const standing = {
  cells: 7,
  line: 'warming to you again',
  remembers: 'you came to the party',
  moved: 'closer' as const,
};
const remembered = {
  person: { id: 'p1', name: 'Maya', isSelf: false },
  memory: 'you told her the truth',
  turnId: 't0',
  moved: 'further' as const,
};

describe('standing on screen', () => {
  it('puts the bar and its words on a cast member, and nothing on the rest', () => {
    const view = storylineDetailView(
      storyline,
      [person, { ...person, id: 'p2', name: 'Jordan' }],
      new Map([['p1', standing]])
    );
    expect(view.cast).toStrictEqual([
      { id: 'p1', name: 'Maya', isSelf: false, standing },
      { id: 'p2', name: 'Jordan', isSelf: false },
    ]);
  });

  it('puts it on a person only when there is one', () => {
    const base = { person, relationshipType: 'your ex', arcs: [] };
    expect(personDetailView({ ...base, standing }).standing).toStrictEqual(standing);
    expect(personDetailView({ ...base, standing: null })).not.toHaveProperty('standing');
    expect(personDetailView(base)).not.toHaveProperty('standing');
  });

  it('carries who will remember on the beat shown, and nothing when not given', () => {
    expect(turnView(turn, [remembered]).remembered).toStrictEqual([remembered]);
    expect(turnView(turn, []).remembered).toStrictEqual([]);
    expect(turnView(turn)).not.toHaveProperty('remembered');
    const session = sessionView({
      id: 'sess1',
      storylineId: 's1',
      state: 'awaiting_answer',
      turnsAnswered: 1,
      turn,
      history: [{ ...turn, id: 't0', selectedChoiceId: 'c1' }],
      remembered: [remembered],
    });
    expect(session.turn?.remembered).toStrictEqual([remembered]);
    expect(session.history[0].turn).not.toHaveProperty('remembered');
  });
});

describe('endingView', () => {
  const answered = (id: string, picked: number): TurnWithChoices => ({
    ...turn,
    id,
    selectedChoiceId: `${id}-c${picked}`,
    choices: [0, 1, 2].map((i) => ({
      id: `${id}-c${i}`,
      turnId: id,
      label: `choice ${i}`,
      description: null,
      reply: null,
      orderIndex: i,
    })),
  });

  it("never colours a reply in the reader's own words: ink, with a position old apps read", () => {
    const typedTurn = answered('t3', 0);
    typedTurn.choices.push({
      id: 't3-own',
      turnId: 't3',
      label: 'Your own reply',
      description: null,
      reply: 'ok but why',
      orderIndex: 3,
      typed: true,
    });
    typedTurn.selectedChoiceId = 't3-own';
    const view = endingView(
      {
        title: 'the train home',
        summary: 'you said it your way.',
        keyChoices: [
          { turnId: 't1', label: 'you texted back' },
          { turnId: 't3', label: 'you told her why' },
        ],
        storyNights: null,
        peopleMet: [],
      },
      [answered('t1', 2), typedTurn]
    );
    expect(view.keyChoices).toStrictEqual([
      { label: 'you texted back', position: 2, typed: false },
      { label: 'you told her why', position: 0, typed: true },
    ]);
  });

  it('colours each key choice by the choice the reader actually picked', () => {
    const view = endingView(
      {
        title: 'the train home',
        summary: 'you never said it. you watched from the train.',
        keyChoices: [
          { turnId: 't1', label: 'you texted back' },
          { turnId: 't2', label: 'you stayed' },
          { turnId: 'gone', label: 'you did something no longer there' },
        ],
        storyNights: 2,
        peopleMet: ['Maya'],
      },
      [answered('t1', 2), answered('t2', 0)]
    );

    expect(view).toStrictEqual({
      title: 'the train home',
      summary: 'you never said it. you watched from the train.',
      keyChoices: [
        { label: 'you texted back', position: 2, typed: false },
        { label: 'you stayed', position: 0, typed: false },
      ],
      facts: { choices: 2, storyNights: 2, peopleMet: ['Maya'] },
    });
  });
});

function lifePerson(tier: 'main' | 'supporting') {
  return {
    personId: tier === 'main' ? 'p-a' : 'p-b',
    name: 'Maya',
    tier,
    relationshipType: 'ex',
    lastSeenIn: { storylineId: 's1', title: 'the spare key', at: new Date() },
    standing,
  };
}

describe('lifeView', () => {
  it('lists people in the two sections, never saying the tier behind them', () => {
    const view = lifeView({
      yourPeople: [lifePerson('main')],
      aroundYou: [lifePerson('supporting')],
    });

    expect(view).toStrictEqual({
      yourPeople: [
        {
          person: { id: 'p-a', name: 'Maya', isSelf: false },
          relationshipType: 'ex',
          lastSeenIn: 'the spare key',
          standing,
        },
      ],
      aroundYou: [
        {
          person: { id: 'p-b', name: 'Maya', isSelf: false },
          relationshipType: 'ex',
          lastSeenIn: 'the spare key',
          standing,
        },
      ],
    });
    expect(JSON.stringify(view)).not.toMatch(/main|supporting|extra|cast/);
  });
});

describe('episodes', () => {
  const answered = (over: Partial<TurnWithChoices>): TurnWithChoices => ({
    ...turn,
    id: 'tx',
    selectedChoiceId: 'c1',
    ...over,
  });

  it("says where a beat is in a story told in episodes, and the hook only on an episode's last", () => {
    expect(
      turnView({ ...turn, episode: 2, endsEpisode: false, episodeHook: null }).episode
    ).toStrictEqual({
      number: 2,
      of: 4,
      endsHere: false,
      hook: null,
    });
    expect(
      turnView({ ...turn, episode: 2, endsEpisode: true, episodeHook: 'the car was hers.' }).episode
    ).toStrictEqual({ number: 2, of: 4, endsHere: true, hook: 'the car was hers.' });
  });

  it('is null on a beat outside episodes', () => {
    expect(turnView({ ...turn, episode: null }).episode).toBeNull();
  });

  it('is at a break once the beat that ended an episode is answered and nothing is open', () => {
    const view = sessionView({
      id: 'sess1',
      storylineId: 's1',
      state: 'awaiting_turn',
      turnsAnswered: 5,
      turn: null,
      history: [answered({ episode: 1, endsEpisode: true, episodeHook: 'who was in the car?' })],
      endedAt: null,
    });
    expect(view.episodeBreak).toStrictEqual({ number: 1, of: 4, hook: 'who was in the car?' });
  });

  it('is not at a break with a beat open, after any other beat, or in a story without episodes', () => {
    const ended = answered({ episode: 1, endsEpisode: true, episodeHook: null });
    const base = { id: 'sess1', storylineId: 's1', turnsAnswered: 5, endedAt: null };
    expect(
      sessionView({ ...base, state: 'awaiting_answer', turn, history: [ended] }).episodeBreak
    ).toBeNull();
    expect(
      sessionView({
        ...base,
        state: 'awaiting_turn',
        turn: null,
        history: [ended, answered({ episode: 2, endsEpisode: false })],
      }).episodeBreak
    ).toBeNull();
    expect(
      sessionView({ ...base, state: 'awaiting_turn', turn: null, history: [answered({})] })
        .episodeBreak
    ).toBeNull();
  });

  it('lets a reply owed come first', () => {
    const waiting = { until: '2026-12-05T10:00:00.000Z', kind: 'soon' as const };
    expect(
      episodeBreakView(
        {
          episode: 1,
          endsEpisode: true,
          episodeHook: null,
          isEnding: false,
          selectedChoiceId: 'c1',
        },
        waiting
      )
    ).toBeNull();
  });

  it("puts the break on the world screen's current story too", () => {
    const view = currentPlaythroughView({
      sessionId: 'sess1',
      storylineId: 's1',
      storylineTitle: 'night bus',
      turnsAnswered: 10,
      lastActiveAt: new Date('2026-12-04T10:00:00.000Z'),
      replyDueAt: null,
      replyDueKind: null,
      latestTurn: {
        episode: 2,
        endsEpisode: true,
        episodeHook: 'she knew.',
        isEnding: false,
        selectedChoiceId: 'c1',
      },
    });
    expect(view.episodeBreak).toStrictEqual({ number: 2, of: 4, hook: 'she knew.' });
    expect(
      currentPlaythroughView({
        sessionId: 'sess1',
        storylineId: 's1',
        storylineTitle: 'night bus',
        turnsAnswered: 10,
        lastActiveAt: new Date('2026-12-04T10:00:00.000Z'),
        replyDueAt: null,
        replyDueKind: null,
      }).episodeBreak
    ).toBeNull();
  });
});

describe('tab', () => {
  it('sends an app that shows phone apps the request and the acts that answer it', () => {
    const view = turnView(tabTurn, undefined, { phoneApps: true });
    expect(view.surfaces).toEqual([
      {
        type: 'bank_transaction',
        kind: 'request',
        person: { id: 'p2', name: 'Nessa', isSelf: false },
        merchant: null,
        amount: { cents: 1800, label: '$18.00' },
        note: '🍕 pizza night',
        what: null,
        eventLabel: null,
        clockTime: '1:41',
        dateLabel: null,
      },
    ]);
    expect(view.choices.map((c) => c.act)).toEqual([
      { type: 'bank_pay', surface: 0 },
      { type: 'bank_decline', surface: 0 },
    ]);
  });

  it('sends any other app the beat without it, and never an act', () => {
    for (const client of [undefined, { phoneApps: false }]) {
      const view = turnView(tabTurn, undefined, client);
      expect(view.surfaces).toEqual([]);
      expect(view.choices.map((c) => [c.label, c.act])).toEqual([
        ['Pay Nessa back', null],
        ['Not right now', null],
      ]);
      expect(JSON.stringify(view)).not.toContain('bank_');
    }
  });

  it("calls a draft of it a plain beat for an app that can't show it", () => {
    const draft = {
      kind: 'bank_transaction' as const,
      headline: 'Nessa asked for the pizza money.',
      surfaces: tabTurn.surfaces,
      narrative: null,
    };
    expect(beatDraftView(draft).kind).toBe('none');
    expect(beatDraftView(draft).surfaces).toEqual([]);
    expect(beatDraftView(draft, { phoneApps: true }).kind).toBe('bank_transaction');
  });

  it('shows money as tab does, with a sign only on a change', () => {
    expect(moneyView(1800)).toEqual({ cents: 1800, label: '$18.00' });
    expect(moneyView(-1200, true)).toEqual({ cents: -1200, label: '\u2212$12.00' });
    expect(moneyView(2000, true)).toEqual({ cents: 2000, label: '+$20.00' });
    expect(moneyView(0, true)).toEqual({ cents: 0, label: '$0.00' });
  });

  it('lists the balance and every transaction with what its detail shows', () => {
    expect(phoneTabView({ balanceCents: 19_360, activity: [tabEntry], truncated: false })).toEqual({
      balance: { cents: 19_360, label: '$193.60' },
      activity: [
        {
          id: 'ts1',
          kind: 'purchase',
          status: 'paid',
          person: null,
          merchant: 'the paper moons',
          note: '🎟️ finally!!',
          what: '2 tickets · ferry hall',
          eventLabel: 'tue, dec 15, 8 pm',
          amount: { cents: 4800, label: '$48.00' },
          change: { cents: -4800, label: '\u2212$48.00' },
          at: '2026-12-01T23:02:00.000Z',
          settledAt: '2026-12-01T23:02:00.000Z',
          clockTime: '11:02',
          dateLabel: null,
          plan: null,
          storylineId: 's1',
          turnId: 't4',
        },
      ],
      truncated: false,
    });
    expect(phoneTabView({ balanceCents: null, activity: [], truncated: false })).toEqual({
      balance: null,
      activity: [],
      truncated: false,
    });
  });
});
