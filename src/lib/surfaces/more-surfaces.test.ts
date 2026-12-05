import { describe, expect, it } from 'vitest';
import { resolveSurfaces, surfaceHistoryLine, surfacePersonIds, surfacesFromModel } from '.';
import type { SurfaceCastMember, SurfaceModelFields, SurfacePerson } from '.';
import { moreSurfacesCovers, offersMoreSurfaces, receivableSurfaceKinds } from './receivable';

const reader: SurfaceCastMember = { id: 'c0', personId: 'p0', isSelf: true };
const maya: SurfaceCastMember = { id: 'c1', personId: 'p1', isSelf: false };
const cast = [reader, maya];
const people = new Map<string, SurfacePerson>([['p1', { id: 'p1', name: 'Maya', isSelf: false }]]);

const base = { clockTime: null, dateLabel: null, notifications: [] };

const email = (over: Partial<SurfaceModelFields> = {}): SurfaceModelFields => ({
  ...base,
  surfaceKind: 'email',
  emailFromCharacterId: null,
  emailFrom: 'study abroad office',
  emailTimeLabel: '1:31 am',
  emailSubject: 'your housing in lisbon',
  emailBody: 'we still need your answer by friday.',
  ...over,
});

const trip = (over: Partial<SurfaceModelFields> = {}): SurfaceModelFields => ({
  ...base,
  surfaceKind: 'boarding_pass',
  tripFromCode: 'jfk',
  tripFromCity: 'new york',
  tripToCode: 'LIS',
  tripToCity: 'lisbon',
  tripDateLabel: 'FRI 10/03',
  tripBoardsLabel: '9:40 PM',
  tripGate: 'B12',
  tripSeat: '14A',
  tripFlight: 'BR 214',
  tripWhenLabel: 'six days from now',
  ...over,
});

describe('an email', () => {
  it('from a place is stored with its name, and shown as the inbox would', () => {
    const stored = surfacesFromModel(email(), cast);
    expect(stored).toStrictEqual([
      {
        type: 'email',
        version: 1,
        payload: {
          fromCharacterId: null,
          fromPersonId: null,
          fromName: 'study abroad office',
          timeLabel: '1:31 am',
          subject: 'your housing in lisbon',
          body: 'we still need your answer by friday.',
        },
      },
    ]);
    expect(resolveSurfaces(stored, people)).toStrictEqual([
      {
        type: 'email',
        from: 'study abroad office',
        fromPerson: null,
        timeLabel: '1:31 am',
        subject: 'your housing in lisbon',
        body: 'we still need your answer by friday.',
      },
    ]);
    expect(surfacePersonIds(stored)).toStrictEqual([]);
  });

  // A person is stored by id, as a text's sender is, so a rename flows
  // through and the inbox never shows a name the model made up for them.
  it('from someone the reader has met is stored by id and shown by their name', () => {
    const stored = surfacesFromModel(
      email({ emailFromCharacterId: 'c1', emailFrom: 'Maya Chen' }),
      cast
    );
    expect(stored[0].payload).toMatchObject({
      fromCharacterId: 'c1',
      fromPersonId: 'p1',
      fromName: null,
    });
    expect(surfacePersonIds(stored)).toStrictEqual(['p1']);
    expect(resolveSurfaces(stored, people)[0]).toMatchObject({
      from: 'Maya',
      fromPerson: { id: 'p1', name: 'Maya', isSelf: false },
    });
  });

  it.each([
    ['someone the reader has not met', { emailFromCharacterId: 'c9' }],
    ['the reader', { emailFromCharacterId: 'c0' }],
    ['no one at all', { emailFrom: null }],
    ['a sender too long for an inbox', { emailFrom: 'x'.repeat(61) }],
    ['no subject', { emailSubject: '  ' }],
    ['no body', { emailBody: null }],
    ['a body too long for the screen', { emailBody: 'x'.repeat(1201) }],
  ])('is not shown when it is from %s', (_label, over) => {
    expect(surfacesFromModel(email(over), cast)).toStrictEqual([]);
  });

  it('is not shown once its sender no longer exists', () => {
    const stored = surfacesFromModel(email({ emailFromCharacterId: 'c1' }), cast);
    expect(resolveSurfaces(stored, new Map())).toStrictEqual([]);
  });

  it('drops a time that is not one, and keeps the email', () => {
    const [stored] = surfacesFromModel(
      email({ emailTimeLabel: 'the morning after the party' }),
      cast
    );
    expect(stored.payload).toMatchObject({ timeLabel: null });
  });

  // A stored row that names both, or neither, was never written by this code.
  it.each([
    ['both a person and a place', { fromCharacterId: 'c1', fromPersonId: 'p1', fromName: 'x' }],
    ['neither', { fromCharacterId: null, fromPersonId: null, fromName: null }],
  ])('skips a stored email from %s', (_label, from) => {
    const row = {
      type: 'email',
      version: 1,
      payload: { ...from, timeLabel: null, subject: 's', body: 'b' },
    };
    expect(resolveSurfaces([row], people)).toStrictEqual([]);
  });

  it('is remembered by later beats', () => {
    const [surface] = resolveSurfaces(surfacesFromModel(email(), cast), people);
    expect(surfaceHistoryLine(surface)).toBe(
      'In your inbox — from study abroad office: "your housing in lisbon" — we still need your answer by friday.'
    );
  });
});

describe('a boarding pass', () => {
  it('is stored as printed, airport codes in capitals, and names no one', () => {
    const stored = surfacesFromModel(trip(), cast);
    expect(stored).toStrictEqual([
      {
        type: 'boarding_pass',
        version: 1,
        payload: {
          fromCode: 'JFK',
          fromCity: 'new york',
          toCode: 'LIS',
          toCity: 'lisbon',
          dateLabel: 'FRI 10/03',
          boardsLabel: '9:40 PM',
          gate: 'B12',
          seat: '14A',
          flight: 'BR 214',
          whenLabel: 'six days from now',
        },
      },
    ]);
    expect(surfacePersonIds(stored)).toStrictEqual([]);
    expect(resolveSurfaces(stored, new Map())).toStrictEqual([
      { type: 'boarding_pass', ...(stored[0].payload as object) },
    ]);
  });

  it.each([
    ['no gate', { tripGate: null }],
    ['an airport that is not a code', { tripToCode: 'Lisbon' }],
    ['no city', { tripFromCity: ' ' }],
    ['a seat too long to print', { tripSeat: 'window seat' }],
  ])('is not shown with %s', (_label, over) => {
    expect(surfacesFromModel(trip(over), cast)).toStrictEqual([]);
  });

  it('leaves out how far off it is when that is all that is wrong', () => {
    const [stored] = surfacesFromModel(trip({ tripWhenLabel: 'x'.repeat(41) }), cast);
    expect(stored.payload).toMatchObject({ whenLabel: null, gate: 'B12' });
    const [none] = surfacesFromModel(trip({ tripWhenLabel: null }), cast);
    expect(none.payload).toMatchObject({ whenLabel: null });
  });

  it('is remembered by later beats', () => {
    const [surface] = resolveSurfaces(surfacesFromModel(trip(), cast), people);
    expect(surfaceHistoryLine(surface)).toBe(
      'Your boarding pass — new york (JFK) to lisbon (LIS), FRI 10/03, boards 9:40 PM, six days from now'
    );
  });
});

describe('which kinds a reader may be written', () => {
  const app = { isAdmin: true, moreSurfaces: true, firstStory: false };

  it('follows the switch: admins by default, everyone, or no one', () => {
    expect(moreSurfacesCovers(true, 'admins')).toBe(true);
    expect(moreSurfacesCovers(false, 'admins')).toBe(false);
    expect(moreSurfacesCovers(false, 'on')).toBe(true);
    expect(moreSurfacesCovers(true, 'off')).toBe(false);
  });

  it('offers an email and a boarding pass to a covered reader on an app that shows them', () => {
    expect(receivableSurfaceKinds(app, 'admins')).toStrictEqual([
      'none',
      'imessage_notifications',
      'email',
      'boarding_pass',
    ]);
  });

  // The writer only sees what this app can show.
  it.each([
    ['the switch is off', app, 'off'],
    ['the reader is not covered', { ...app, isAdmin: false }, 'admins'],
    ['the app cannot show them', { ...app, moreSurfaces: false }, 'on'],
    ['the app did not say', { isAdmin: true, firstStory: false }, 'on'],
    ['it is the first story, on the phone alone', { ...app, firstStory: true }, 'on'],
    [
      "it is the next story's first beat, held for the phone",
      { ...app, nextStoryOpening: true },
      'on',
    ],
  ] as const)('offers only texts when %s', (_label, audience, rollout) => {
    expect(offersMoreSurfaces(audience, rollout)).toBe(false);
    expect(receivableSurfaceKinds(audience, rollout)).toStrictEqual([
      'none',
      'imessage_notifications',
    ]);
  });
});
