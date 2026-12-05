import { describe, expect, it } from 'vitest';
import {
  ALL_SURFACE_KINDS,
  SURFACE_GROUPS,
  resolveSurfaces,
  surfaceHistoryLine,
  surfacePersonIds,
  surfacesFromModel,
  withoutPhoneApps,
  type SurfaceCastMember,
  type SurfaceModelFields,
  type SurfacePerson,
} from '.';
import { calendarInvitePayloadSchema } from './calendar-invite.surface';
import { receivableSurfaceKinds } from './receivable';

/**
 * soon's calendar invite (phone apps, phase 3): from someone met, on a real
 * date worked out by the server, with only met people going.
 */
const reader: SurfaceCastMember = { id: 'c0', personId: 'p0', isSelf: true };
const maya: SurfaceCastMember = { id: 'c1', personId: 'p1', isSelf: false };
const nessa: SurfaceCastMember = { id: 'c2', personId: 'p2', isSelf: false };
const cast = [reader, maya, nessa];
const people = new Map<string, SurfacePerson>([
  ['p0', { id: 'p0', name: 'Blossom', isSelf: true }],
  ['p1', { id: 'p1', name: 'Maya', isSelf: false }],
  ['p2', { id: 'p2', name: 'Nessa', isSelf: false }],
]);
// Saturday 2026-12-05, 3 pm in New York.
const clock = { now: new Date('2026-12-05T20:00:00Z'), timeZone: 'America/New_York' };

const invite = (over: Partial<SurfaceModelFields> = {}): SurfaceModelFields => ({
  surfaceKind: 'calendar_invite',
  clockTime: '1:47',
  dateLabel: null,
  notifications: [],
  inviteFromCharacterId: 'c1',
  inviteTitle: "party at maya's",
  inviteDay: 'weekday',
  inviteWeekday: 'saturday',
  inviteInDays: null,
  inviteMonth: null,
  inviteDayOfMonth: null,
  inviteTime: '21:00',
  invitePlace: "maya's place",
  inviteNote: 'bring snacks or bring vibes',
  inviteGoingCharacterIds: ['c2'],
  ...over,
});

describe('the calendar invite surface', () => {
  it('is a phone app, offered with DMs and only through their gate', () => {
    expect(SURFACE_GROUPS.find((g) => g.name === 'phone_apps')?.kinds).toContain('calendar_invite');
    expect(ALL_SURFACE_KINDS).toContain('calendar_invite');
    const audience = { isAdmin: true, firstStory: false, phoneApps: true, isGuest: false };
    expect(receivableSurfaceKinds(audience, 'off')).toContain('calendar_invite');
    // Never an older app, a guest, the first story, or the next story's held beat.
    for (const no of [
      { ...audience, phoneApps: false },
      { ...audience, phoneApps: undefined },
      { ...audience, isGuest: true },
      { ...audience, firstStory: true },
      { ...audience, nextStoryOpening: true },
    ]) {
      expect(receivableSurfaceKinds(no, 'off')).not.toContain('calendar_invite');
    }
  });

  it('stores the real date, worked out in the reader’s zone, and who is going', () => {
    const [stored] = surfacesFromModel(invite(), cast, clock);
    expect(stored).toEqual({
      type: 'calendar_invite',
      version: 1,
      payload: {
        characterId: 'c1',
        personId: 'p1',
        title: "party at maya's",
        // "saturday", asked on a saturday: the next one.
        date: '2026-12-12',
        time: '21:00',
        timeZone: 'America/New_York',
        approximate: false,
        place: "maya's place",
        note: 'bring snacks or bring vibes',
        going: [{ characterId: 'c2', personId: 'p2' }],
        clockTime: '1:47',
      },
    });
    expect(calendarInvitePayloadSchema.safeParse(stored.payload).success).toBe(true);
  });

  it('dates it in UTC, marked approximate, without the reader’s zone', () => {
    const [stored] = surfacesFromModel(invite({ inviteDay: 'tomorrow' }), cast, {
      ...clock,
      timeZone: null,
    });
    expect(stored.payload).toMatchObject({
      date: '2026-12-06',
      timeZone: 'UTC',
      approximate: true,
    });
  });

  it('is from someone met and never the reader; anyone else going too', () => {
    expect(surfacesFromModel(invite({ inviteFromCharacterId: 'c0' }), cast, clock)).toEqual([]);
    expect(surfacesFromModel(invite({ inviteFromCharacterId: 'c9' }), cast, clock)).toEqual([]);
    // Someone not in the cast it's cut to (not met), the reader and the sender
    // themself are never among who is going; nor anyone twice.
    const [stored] = surfacesFromModel(
      invite({ inviteGoingCharacterIds: ['c9', 'c0', 'c1', 'c2', 'c2'] }),
      cast,
      clock
    );
    expect((stored.payload as { going: unknown[] }).going).toEqual([
      { characterId: 'c2', personId: 'p2' },
    ]);
  });

  it('drops the invite, and the beat plays as text, when it cannot be one', () => {
    for (const bad of [
      invite({ inviteTitle: '' }),
      invite({ inviteTitle: 'x'.repeat(61) }),
      invite({ inviteDay: null }),
      invite({ inviteDay: 'weekday', inviteWeekday: null }),
      invite({ inviteDay: 'in_days', inviteInDays: 400 }),
      invite({ inviteDay: 'date', inviteMonth: 2, inviteDayOfMonth: 30 }),
    ]) {
      expect(surfacesFromModel(bad, cast, clock)).toEqual([]);
    }
    // Without a clock it can't be dated, so there is none.
    expect(surfacesFromModel(invite(), cast)).toEqual([]);
  });

  it('keeps the invite without what is optional and wrong', () => {
    const [stored] = surfacesFromModel(
      invite({ inviteTime: 'nine', invitePlace: 'x'.repeat(61), inviteNote: '  ' }),
      cast,
      clock
    );
    expect(stored.payload).toMatchObject({ time: null, place: null, note: null });
  });

  it('resolves people by id, so a rename flows through, and a gone sender takes it with them', () => {
    const stored = surfacesFromModel(invite(), cast, clock);
    expect(surfacePersonIds(stored)).toEqual(['p1', 'p2']);
    const [resolved] = resolveSurfaces(stored, people);
    expect(resolved).toEqual({
      type: 'calendar_invite',
      from: { id: 'p1', name: 'Maya', isSelf: false },
      title: "party at maya's",
      date: '2026-12-12',
      time: '21:00',
      timeLabel: '9:00 pm',
      timeZone: 'America/New_York',
      approximate: false,
      place: "maya's place",
      note: 'bring snacks or bring vibes',
      going: [{ id: 'p2', name: 'Nessa', isSelf: false }],
      clockTime: '1:47',
    });
    expect(surfaceHistoryLine(resolved)).toBe(
      'A calendar invite from Maya — "party at maya\'s", 2026-12-12, 9:00 pm, at maya\'s place, with Nessa'
    );
    expect(resolveSurfaces(stored, new Map([['p2', people.get('p2')!]]))).toEqual([]);
    const [withoutNessa] = resolveSurfaces(stored, new Map([['p1', people.get('p1')!]]));
    expect(withoutNessa).toMatchObject({ going: [] });
  });

  it('is never sent to an app that cannot show phone apps: the beat goes without it', () => {
    const [resolved] = resolveSurfaces(surfacesFromModel(invite(), cast, clock), people);
    expect(withoutPhoneApps([resolved])).toEqual([]);
  });

  it('refuses a stored payload that is not one', () => {
    const [stored] = surfacesFromModel(invite(), cast, clock);
    const payload = stored.payload as Record<string, unknown>;
    for (const bad of [
      { ...payload, date: '12/12/2026' },
      { ...payload, time: '9 pm' },
      { ...payload, going: Array(7).fill({ characterId: 'c2', personId: 'p2' }) },
    ]) {
      expect(resolveSurfaces([{ ...stored, payload: bad }], people)).toEqual([]);
    }
  });
});
