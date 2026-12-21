import { describe, expect, it } from 'vitest';
import type { PublicPerson } from '@/lib/services/persons/persons.types';
import type { PublicStoryline } from '@/lib/services/storylines/storylines.types';
import type { TurnWithChoices } from '@/lib/services/sessions/sessions.types';
import type { PersonLifeFacts } from '@/lib/services/life/cast-facts.service';
import type { LifeNow } from '@/lib/services/life/deal.service';
import type { TabEntry } from '@/lib/phone/tab/ledger';
import type { GroupThread } from '@/lib/phone/group-texts';
import { drawLife } from '@/lib/life/deal/draw';
import { fakeLifeWriting } from '@/lib/life/deal/fake';
import { sheetFrom } from '@/lib/life/deal/sheet';
import { lifeResult, outcomePersonIds, readOutcome } from '@/lib/life/play';
import {
  lifeCharacterView,
  lifeResultView,
  lifeSheetView,
  lifeView,
  personDetailView,
  personLifeFactsView,
  phoneGroupThreadSummaryView,
  phoneGroupThreadView,
  phoneTabView,
  storylineDetailView,
  turnView,
} from './index';

/**
 * The fields the second design handoff needs (the life game, unit B2c), as
 * the views send them: only for a life, only when the caller says the app
 * plays lives, and never with the numbers behind them.
 */

const rosa: PublicPerson = { id: 'p-mom', name: 'Rosa', isSelf: false, voiceProfile: null };
const june: PublicPerson = { id: 'p-kid', name: 'June', isSelf: false, voiceProfile: null };
const dev: PublicPerson = { id: 'p-ex', name: 'Dev', isSelf: false, voiceProfile: null };
const storyline = {
  id: 's1',
  title: 'the pastor’s kid',
  setting: null,
  tone: null,
  status: 'ready',
} as unknown as PublicStoryline;

/** Facts as the service reads them, each loaded with something that must not be sent. */
const facts = (over: Partial<PersonLifeFacts> & object = {}): PersonLifeFacts =>
  ({
    kind: 'family',
    sinceYear: null,
    relationshipType: 'mom',
    bornAtAge: -28,
    joinedAtAge: null,
    lifeFaded: 9,
    bornYear: 1982,
    ...over,
  }) as PersonLifeFacts;

const lifeFacts = new Map<string, PersonLifeFacts>([
  ['p-mom', facts({ age: 58, quiet: true })],
  [
    'p-kid',
    facts({ kind: 'child', sinceYear: 2038, age: 2, texts: false, relationshipType: 'daughter' }),
  ],
  [
    'p-ex',
    facts({
      kind: 'ex',
      sinceYear: 2032,
      age: 31,
      relationshipType: 'ex-boyfriend',
      together: { fromYear: 2033, toYear: 2035 },
    }),
  ],
]);

describe('a life’s people', () => {
  it('carry their kind, the year they joined, their age, and what they are to the character', () => {
    const { cast } = storylineDetailView(storyline, [rosa, june, dev], new Map(), lifeFacts);
    expect(cast).toEqual([
      {
        id: 'p-mom',
        name: 'Rosa',
        isSelf: false,
        relationshipType: 'mom',
        kind: 'family',
        sinceYear: null,
        age: 58,
        quiet: true,
      },
      {
        id: 'p-kid',
        name: 'June',
        isSelf: false,
        relationshipType: 'daughter',
        kind: 'child',
        sinceYear: 2038,
        age: 2,
        texts: false,
      },
      {
        id: 'p-ex',
        name: 'Dev',
        isSelf: false,
        relationshipType: 'ex-boyfriend',
        kind: 'ex',
        sinceYear: 2032,
        age: 31,
        together: { fromYear: 2033, toYear: 2035 },
      },
    ]);
    const person = personDetailView({
      person: dev,
      relationshipType: 'ex-boyfriend',
      arcs: [],
      lifeFacts: lifeFacts.get('p-ex'),
    });
    expect(person).toEqual({
      id: 'p-ex',
      name: 'Dev',
      isSelf: false,
      relationshipType: 'ex-boyfriend',
      arcs: [],
      kind: 'ex',
      sinceYear: 2032,
      age: 31,
      together: { fromYear: 2033, toYear: 2035 },
    });
  });

  it('are sent exactly as before when there are no facts: a story’s cast, an older app', () => {
    for (const none of [undefined, null]) {
      const view = storylineDetailView(storyline, [rosa], new Map(), none as never);
      expect(view.cast).toEqual([{ id: 'p-mom', name: 'Rosa', isSelf: false }]);
    }
    for (const none of [undefined, null]) {
      expect(
        Object.keys(
          personDetailView({ person: rosa, relationshipType: 'mom', arcs: [], lifeFacts: none })
        )
      ).toEqual(['id', 'name', 'isSelf', 'relationshipType', 'arcs']);
    }
    // Someone in the cast the facts don't know (they joined a moment ago) is plain.
    expect(storylineDetailView(storyline, [rosa], new Map(), new Map()).cast[0]).toEqual({
      id: 'p-mom',
      name: 'Rosa',
      isSelf: false,
    });
  });

  it('never carry a birth date, the fade, or anything else behind the facts', () => {
    const sent = JSON.stringify([
      storylineDetailView(storyline, [rosa, june, dev], new Map(), lifeFacts),
      personDetailView({
        person: june,
        relationshipType: 'daughter',
        arcs: [],
        lifeFacts: lifeFacts.get('p-kid'),
      }),
      personLifeFactsView(lifeFacts.get('p-mom')!),
    ]);
    for (const key of ['bornAtAge', 'joinedAtAge', 'lifeFaded', 'bornYear', 'born', 'birth']) {
      expect(sent).not.toContain(key);
    }
    expect(Object.keys(personLifeFactsView(facts())).sort()).toEqual(['kind', 'sinceYear']);
  });

  it('are on the people of the life being lived, in "who’s in your life"', () => {
    const one = (personId: string, name: string) => ({
      personId,
      name,
      relationshipType: 'mom',
      lastSeenIn: { title: 'the pastor’s kid' },
      standing: { cells: 5, line: null, remembers: null, moved: null },
    });
    const life = {
      yourPeople: [one('p-mom', 'Rosa')],
      aroundYou: [one('p-other', 'Ines')],
    } as never;
    const view = lifeView(life, lifeFacts);
    expect(view.yourPeople[0]).toMatchObject({ kind: 'family', sinceYear: null, age: 58 });
    // Someone from a story, not this life: as before.
    expect(Object.keys(view.aroundYou[0])).toEqual([
      'person',
      'relationshipType',
      'lastSeenIn',
      'standing',
    ]);
    expect(Object.keys(lifeView(life).yourPeople[0])).toEqual([
      'person',
      'relationshipType',
      'lastSeenIn',
      'standing',
    ]);
  });
});

const people = new Map([
  ['p-mom', { id: 'p-mom', name: 'Rosa', isSelf: false }],
  ['p-ex', { id: 'p-ex', name: 'Dev', isSelf: false }],
  ['p-new', { id: 'p-new', name: 'Kai', isSelf: false }],
]);
const stored = (over: object) =>
  readOutcome({ tier: 'fine', line: 'it went fine.', bars: [], people: [], empties: [], ...over })!;

describe('what a choice came to', () => {
  it('says once who drifted: further, marked as time’s doing, after anyone the choice moved', () => {
    const result = lifeResult(
      stored({ people: [{ personId: 'p-mom', moved: 'closer' }], drifted: ['p-ex', 'p-gone'] }),
      people
    );
    expect(lifeResultView(result).people).toEqual([
      { person: { id: 'p-mom', name: 'Rosa', isSelf: false }, moved: 'closer' },
      { person: { id: 'p-ex', name: 'Dev', isSelf: false }, moved: 'further', drifted: true },
    ]);
    // Never beside a move the choice itself made on the same person.
    const both = lifeResult(
      stored({ people: [{ personId: 'p-ex', moved: 'closer' }], drifted: ['p-ex'] }),
      people
    );
    expect(lifeResultView(both).people).toEqual([
      { person: { id: 'p-ex', name: 'Dev', isSelf: false }, moved: 'closer' },
    ]);
  });

  it('says who became a partner or an ex, and what they are now; no key when nobody did', () => {
    const result = lifeResult(
      stored({
        changed: [
          { personId: 'p-new', kind: 'partner', relationship: 'boyfriend' },
          { personId: 'p-ex', kind: 'ex', relationship: 'ex-wife' },
          { personId: 'p-gone', kind: 'ex', relationship: 'ex' },
        ],
      }),
      people
    );
    expect(lifeResultView(result).changed).toEqual([
      {
        person: { id: 'p-new', name: 'Kai', isSelf: false },
        kind: 'partner',
        relationship: 'boyfriend',
      },
      { person: { id: 'p-ex', name: 'Dev', isSelf: false }, kind: 'ex', relationship: 'ex-wife' },
    ]);
    const plain = lifeResultView(lifeResult(stored({}), people));
    expect(plain).not.toHaveProperty('changed');
    expect(Object.keys(plain)).toEqual(['tier', 'line', 'bars', 'people', 'empties']);
    // An outcome stored before any of this reads as none of it.
    expect(stored({})).toMatchObject({ drifted: [], changed: [], moneyCategory: null });
  });

  it('never sends the kind of money on the result: that is the bank’s', () => {
    const view = lifeResultView(
      lifeResult(stored({ moneyCents: -4000, moneyCategory: 'home' }), people)
    );
    expect(JSON.stringify(view)).not.toMatch(/moneyCategory|category|home/);
  });

  it('looks up everyone it names, the dead included, once each', () => {
    const outcome = stored({
      people: [{ personId: 'p-mom', moved: 'closer' }],
      joined: [{ personId: 'p-new', relationship: 'coworker' }],
      drifted: ['p-ex'],
      changed: [{ personId: 'p-new', kind: 'partner', relationship: 'boyfriend' }],
      died: [{ personId: 'p-grandpa', relationship: 'grandpa', bornYear: 1950, diedYear: 2031 }],
    });
    expect(outcomePersonIds(outcome).sort()).toEqual(['p-ex', 'p-grandpa', 'p-mom', 'p-new']);
    // Looked up with the rest, the dead are on the result by name.
    const named = new Map(people).set('p-grandpa', {
      id: 'p-grandpa',
      name: 'Walt',
      isSelf: false,
    });
    expect(lifeResult(outcome, named).died).toEqual([
      {
        person: { id: 'p-grandpa', name: 'Walt', isSelf: false },
        relationship: 'grandpa',
        bornYear: 1950,
        diedYear: 2031,
      },
    ]);
  });
});

const groupTurn = (over: Partial<TurnWithChoices> = {}): TurnWithChoices =>
  ({
    id: 't1',
    sessionId: 'sess1',
    turnOrder: 4,
    narrativeContent: 'The chat lights up.',
    headline: 'Someone left the door open.',
    isEnding: false,
    selectedChoiceId: null,
    respondedAt: null,
    setAsideAt: null,
    age: 31,
    lifeDate: '2041-03-04',
    lifeKind: 'temptation',
    jumpMonths: 2,
    surfaces: [
      {
        type: 'group_messages',
        clockTime: '9:41',
        dateLabel: 'Monday, March 4',
        group: { id: 'g1', name: 'the house' },
        members: [people.get('p-mom')!, people.get('p-new')!, people.get('p-ex')!],
        messages: [{ sender: people.get('p-mom')!, text: 'who left the door open' }],
      },
    ],
    choices: [
      {
        id: 'c1',
        turnId: 't1',
        label: 'own up',
        description: null,
        reply: 'it was me',
        orderIndex: 0,
      },
      {
        id: 'c2',
        turnId: 't1',
        label: 'say nothing',
        description: null,
        reply: null,
        orderIndex: 1,
      },
    ],
    ...over,
  }) as TurnWithChoices;

describe('a group chat', () => {
  const lives = { phoneApps: true, typing: true, lives: true };

  it('lists everyone in it on the beat, whether or not they sent anything', () => {
    const [surface] = turnView(groupTurn(), undefined, lives).surfaces;
    expect(surface).toMatchObject({
      type: 'group_messages',
      group: { id: 'g1', name: 'the house' },
      members: [
        { id: 'p-mom', name: 'Rosa', isSelf: false },
        { id: 'p-new', name: 'Kai', isSelf: false },
        { id: 'p-ex', name: 'Dev', isSelf: false },
      ],
    });
    // A beat stored before membership was kept: whoever sent.
    const old = groupTurn();
    delete (old.surfaces[0] as { members?: unknown }).members;
    expect(turnView(old, undefined, lives).surfaces[0]).toMatchObject({
      members: [{ id: 'p-mom', name: 'Rosa', isSelf: false }],
    });
  });

  it('can be answered in the reader’s own words, by an app that plays lives', () => {
    expect(turnView(groupTurn(), undefined, lives).typable).toEqual({ maxLength: 280 });
    // A guest (no typing), a fork, and any app that does not play lives: not typable.
    expect(turnView(groupTurn(), undefined, { ...lives, typing: false }).typable).toBeNull();
    expect(turnView(groupTurn({ lifeKind: 'fork' }), undefined, lives).typable).toBeNull();
  });

  it('is texts with no members, and not typable as a group, for an app that does not play lives', () => {
    for (const client of [
      undefined,
      { phoneApps: true, typing: true },
      { phoneApps: true, typing: true, lives: false },
    ]) {
      const view = turnView(groupTurn(), undefined, client);
      expect(view.surfaces.map((s) => s.type)).toEqual(['imessage_notifications']);
      expect(JSON.stringify(view)).not.toMatch(/"members"|"group"|revealsTwist/);
      expect(view.typable).toBeNull();
    }
  });

  it('lists its members in the texts app', () => {
    const message = {
      from: 'them' as const,
      sender: people.get('p-mom')!,
      text: 'hi',
      at: new Date('2026-12-20T10:00:00Z'),
      clockTime: '9:41',
      dateLabel: 'Monday, March 4',
      storylineId: 's1',
      turnId: 't1',
    };
    const thread: GroupThread = {
      group: { id: 'g1', name: 'the house' },
      senders: [people.get('p-mom')!],
      members: [people.get('p-mom')!, people.get('p-new')!],
      messages: [message],
      lastMessage: message,
      unread: true,
    };
    const view = phoneGroupThreadSummaryView(thread, 'the pastor’s kid');
    expect(view.people.map((p) => p.name)).toEqual(['Rosa']);
    expect(view.members).toEqual([
      { id: 'p-mom', name: 'Rosa', isSelf: false },
      { id: 'p-new', name: 'Kai', isSelf: false },
    ]);
    // Someone who has died leaves the members; what they sent stays theirs.
    const deaths = new Map([['p-mom', { died: { year: 2070, month: 3 }, bornYear: 1982 }]]);
    const after = phoneGroupThreadSummaryView(thread, 'the pastor’s kid', deaths);
    expect(after.people.map((p) => p.name)).toEqual(['Rosa']);
    expect(after.members).toEqual([{ id: 'p-new', name: 'Kai', isSelf: false }]);
    expect(phoneGroupThreadView(thread, 'the pastor’s kid', false, deaths).members).toEqual([
      { id: 'p-new', name: 'Kai', isSelf: false },
    ]);
  });
});

describe('the twist’s reveal', () => {
  const sheet = sheetFrom(drawLife(20261221), fakeLifeWriting(drawLife(20261221)));
  const now = (over: Partial<LifeNow>): LifeNow =>
    ({
      sessionId: 'sess1',
      storylineId: 's1',
      sheet,
      age: 22,
      stage: 2,
      date: '2032-05-01',
      bars: sheet.bars,
      moved: { happiness: null, health: null, money: null, reputation: null },
      twistRevealed: false,
      ...over,
    }) as LifeNow;

  it('is marked on the beat it came out on, for an app that plays lives, and on no other', () => {
    const lives = { phoneApps: true, lives: true };
    expect(turnView(groupTurn({ revealsTwist: true }), undefined, lives).revealsTwist).toBe(true);
    expect(turnView(groupTurn(), undefined, lives)).not.toHaveProperty('revealsTwist');
    expect(
      turnView(groupTurn({ revealsTwist: true }), undefined, { phoneApps: true })
    ).not.toHaveProperty('revealsTwist');
    // Never on a story's beat, whatever it is handed.
    const story = groupTurn({ revealsTwist: true, age: null, lifeDate: null } as never);
    expect(turnView(story, undefined, lives)).not.toHaveProperty('revealsTwist');
  });

  it('adds when it came out and what that beat came to, once revealed, and never the twist', () => {
    expect(lifeCharacterView(now({})).twist).toEqual({ tease: sheet.twist.tease, revealed: false });
    // A reveal on record is not sent while the life says it is sealed.
    expect(lifeCharacterView(now({ twistReveal: { revealedAtAge: 19, line: 'x' } })).twist).toEqual(
      { tease: sheet.twist.tease, revealed: false }
    );
    const out = lifeCharacterView(
      now({ twistRevealed: true, twistReveal: { revealedAtAge: 19, line: 'you read the letter.' } })
    );
    expect(out.twist).toEqual({
      tease: sheet.twist.tease,
      revealed: true,
      revealedAtAge: 19,
      line: 'you read the letter.',
    });
    // Revealed, its beat not answered yet: the line is null, and still sent.
    expect(
      lifeCharacterView(
        now({ twistRevealed: true, twistReveal: { revealedAtAge: 19, line: null } })
      ).twist
    ).toEqual({ tease: sheet.twist.tease, revealed: true, revealedAtAge: 19, line: null });
    const sent = JSON.stringify(out);
    expect(sent).not.toContain(sheet.twist.text);
    expect(sent).not.toContain(sheet.twist.label);
  });

  it('shows the notebook the dealt facts and the premise as the deal did, and so far as given', () => {
    const dealt = lifeSheetView(sheet);
    const plain = lifeCharacterView(now({}));
    expect(plain.family).toEqual(dealt.family);
    expect(plain.money).toEqual(dealt.money);
    expect(plain.gift).toEqual(dealt.gift);
    expect(plain.ambition).toEqual(dealt.ambition);
    expect(plain.premise).toBe(dealt.premise);
    // Nothing kept yet, or a life read without its facts: an empty list.
    expect(plain.soFar).toEqual([]);
    const view = lifeCharacterView(
      now({ soFar: ['dropped out of tulsa cc', 'moved in with jordan'] })
    );
    expect(view.soFar).toEqual(['dropped out of tulsa cc', 'moved in with jordan']);
    // Still nothing of how the life was drawn, or the twist.
    const sent = JSON.stringify(view);
    for (const hidden of [sheet.twist.text, sheet.twist.label, '"id"', '"facts"', '"seed"']) {
      expect(sent).not.toContain(hidden);
    }
  });
});

describe('a life’s bank entries', () => {
  const entry: TabEntry = {
    id: 'outcome:t9',
    kind: 'purchase',
    status: 'paid',
    person: null,
    merchant: null,
    note: 'rent',
    what: null,
    eventLabel: null,
    planId: null,
    amountCents: 90_000,
    changeCents: -90_000,
    at: new Date('2026-12-20T10:00:00Z'),
    settledAt: new Date('2026-12-20T10:00:00Z'),
    clockTime: null,
    dateLabel: 'Monday, March 4',
    storylineId: 's1',
    sessionId: 'sess1',
    turnId: 't9',
  };

  it('carry a category in a life, and no such key for the story game’s account', () => {
    const inLife = phoneTabView({
      balanceCents: 1000,
      activity: [{ ...entry, plan: null, lifeDate: '2041-03-04', category: 'home' }],
      truncated: false,
      overdrawn: false,
    });
    expect(inLife.activity[0]).toMatchObject({ category: 'home', lifeDate: '2041-03-04' });
    const story = phoneTabView({
      balanceCents: 1000,
      activity: [{ ...entry, plan: null }],
      truncated: false,
    });
    expect(story.activity[0]).not.toHaveProperty('category');
    expect(Object.keys(story.activity[0])).toEqual([
      'id',
      'kind',
      'status',
      'person',
      'merchant',
      'note',
      'what',
      'eventLabel',
      'amount',
      'change',
      'at',
      'settledAt',
      'clockTime',
      'dateLabel',
      'plan',
      'storylineId',
      'turnId',
    ]);
  });
});
