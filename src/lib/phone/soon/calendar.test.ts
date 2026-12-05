import { describe, expect, it } from 'vitest';
import { MAX_LISTED, soonCalendar, type StoredPlan } from './calendar';
import { plansFromConsequence, type ModelPlan } from './plans';

const maya = { id: 'p1', name: 'Maya', isSelf: false };
const nessa = { id: 'p2', name: 'Nessa Hart', isSelf: false };

let n = 0;
const plan = (over: Partial<StoredPlan> = {}): StoredPlan => ({
  id: `plan${++n}`,
  sessionId: 'sess1',
  storylineId: 's1',
  storyTitle: 'the wedding',
  storyEnded: false,
  source: 'consequence',
  status: 'planned',
  title: 'study session',
  place: null,
  note: null,
  date: '2026-12-12',
  time: null,
  timeZone: 'America/New_York',
  approximate: false,
  from: null,
  people: [],
  createdAt: new Date('2026-12-01T00:00:00Z'),
  ...over,
});

// Saturday 2026-12-05, 3 pm in New York.
const now = new Date('2026-12-05T20:00:00Z');
const context = { month: '2026-12', today: '2026-12-05', now, unmetIn: new Map() };

describe('soon’s calendar', () => {
  it('shows the month, what’s coming up soonest first, and what’s past newest first', () => {
    const party = plan({ title: "party at maya's", date: '2026-12-12', time: '21:00' });
    const brunch = plan({ title: 'brunch', date: '2026-12-12', time: '11:00' });
    const gig = plan({ title: 'the paper moons', date: '2027-01-02' });
    const study = plan({ title: 'study group', date: '2026-12-02' });
    const dinner = plan({ title: 'dinner', date: '2026-11-26', status: 'past' });
    const today = plan({ title: 'tonight', date: '2026-12-05', time: '20:00' });
    const calendar = soonCalendar([party, brunch, gig, study, dinner, today], context);
    expect(calendar.plans.map((p) => p.title)).toEqual([
      'study group',
      'tonight',
      'brunch',
      "party at maya's",
    ]);
    expect(calendar.comingUp.map((p) => p.title)).toEqual([
      'tonight',
      'brunch',
      "party at maya's",
      'the paper moons',
    ]);
    expect(calendar.earlier.map((p) => p.title)).toEqual(['study group', 'dinner']);
    // A plan whose day has gone by is past, even before it's stored so.
    expect(calendar.earlier[0].status).toBe('past');
  });

  it('decides past in each plan’s own zone', () => {
    // 2026-12-05 in Tokyo has ended by now (05:00 on the 6th there); not in New York.
    const tokyo = plan({ date: '2026-12-05', timeZone: 'Asia/Tokyo' });
    const ny = plan({ date: '2026-12-05', timeZone: 'America/New_York' });
    const calendar = soonCalendar([tokyo, ny], context);
    expect(calendar.earlier.map((p) => p.id)).toEqual([tokyo.id]);
    expect(calendar.comingUp.map((p) => p.id)).toEqual([ny.id]);
  });

  it('never shows a plan the player said no to', () => {
    const calendar = soonCalendar([plan({ status: 'declined', source: 'invite' })], context);
    expect(calendar).toEqual({ plans: [], comingUp: [], earlier: [] });
  });

  it('fades a past event from an ended story, and names the story', () => {
    const ended = plan({ date: '2026-11-20', storyEnded: true, storyTitle: 'the spare key' });
    const going = plan({ date: '2026-11-21', storyEnded: false });
    const upcomingInEnded = plan({ date: '2026-12-20', storyEnded: true });
    const calendar = soonCalendar([ended, going, upcomingInEnded], context);
    expect(calendar.earlier.map((p) => [p.id, p.faded, p.storyTitle])).toEqual([
      [going.id, false, 'the wedding'],
      [ended.id, true, 'the spare key'],
    ]);
    expect(calendar.comingUp[0]).toMatchObject({ id: upcomingInEnded.id, faded: false });
  });

  it('keeps plans across stories, each with its own', () => {
    const a = plan({ sessionId: 'sess1', storylineId: 's1', date: '2026-12-10' });
    const b = plan({
      sessionId: 'sess2',
      storylineId: 's2',
      storyTitle: 'the move',
      date: '2026-12-11',
    });
    const calendar = soonCalendar([a, b], context);
    expect(calendar.plans.map((p) => p.storylineId)).toEqual(['s1', 's2']);
  });

  it('leaves out a plan that names someone the player has not met in its story', () => {
    const named = plan({ title: "jordan's birthday", sessionId: 'sess1' });
    const placed = plan({ title: 'dinner', place: 'at Jordan’s', sessionId: 'sess1' });
    const fine = plan({ title: 'dinner', sessionId: 'sess1' });
    const otherStory = plan({ title: "jordan's birthday", sessionId: 'sess2' });
    const calendar = soonCalendar([named, placed, fine, otherStory], {
      ...context,
      unmetIn: new Map([
        ['sess1', ['Jordan']],
        ['sess2', []],
      ]),
    });
    expect(calendar.plans.map((p) => p.id).sort()).toEqual([fine.id, otherStory.id].sort());
  });

  it('counts the people on a plan as met, as a DM’s sender is', () => {
    const invite = plan({ title: "party at nessa's", from: nessa, people: [nessa, maya] });
    const calendar = soonCalendar([invite], {
      ...context,
      unmetIn: new Map([['sess1', ['Nessa']]]),
    });
    expect(calendar.plans).toHaveLength(1);
  });

  it(`lists at most ${MAX_LISTED} coming up and earlier`, () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      plan({ date: `2027-01-${String(i + 1).padStart(2, '0')}` })
    );
    expect(soonCalendar(many, context).comingUp).toHaveLength(MAX_LISTED);
  });
});

describe('plans from the consequence step', () => {
  const cast = [
    { id: 'c0', personId: 'p0', isSelf: true },
    { id: 'c1', personId: 'p1', isSelf: false },
    { id: 'c2', personId: 'p2', isSelf: false },
  ];
  const written = (over: Partial<ModelPlan> = {}): ModelPlan => ({
    title: 'study session',
    day: 'tomorrow',
    weekday: null,
    inDays: null,
    month: null,
    dayOfMonth: null,
    time: '16:00',
    place: 'the library',
    peopleCharacterIds: ['c1'],
    ...over,
  });
  const at = { cast, met: new Set(['c0', 'c1']), answeredAt: now, timeZone: 'America/New_York' };

  it('dates each plan in code, against when the player answered, in their zone', () => {
    expect(plansFromConsequence([written()], at)).toEqual([
      {
        title: 'study session',
        place: 'the library',
        date: '2026-12-06',
        time: '16:00',
        timeZone: 'America/New_York',
        approximate: false,
        personIds: ['p1'],
      },
    ]);
    expect(
      plansFromConsequence([written({ day: 'weekday', weekday: 'saturday' })], at)[0].date
    ).toBe('2026-12-12');
    expect(plansFromConsequence([written()], { ...at, timeZone: null })[0]).toMatchObject({
      timeZone: 'UTC',
      approximate: true,
    });
  });

  it('keeps only people the player had met, never the player', () => {
    const [stored] = plansFromConsequence(
      [written({ peopleCharacterIds: ['c0', 'c1', 'c2', 'c1', 'nobody'] })],
      at
    );
    expect(stored.personIds).toEqual(['p1']);
  });

  it('drops what makes no plan, and keeps at most two, once each', () => {
    expect(
      plansFromConsequence(
        [
          written({ title: '' }),
          written({ day: 'someday' }),
          written({ day: 'weekday', weekday: 'funday' }),
          written({ day: 'in_days', inDays: 0 }),
        ],
        at
      )
    ).toEqual([]);
    const three = plansFromConsequence(
      [
        written(),
        written({ title: 'Study Session' }),
        written({ title: 'gig' }),
        written({ title: 'brunch' }),
      ],
      at
    );
    expect(three.map((p) => p.title)).toEqual(['study session', 'gig']);
  });
});
