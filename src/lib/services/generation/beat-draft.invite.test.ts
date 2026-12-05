import { describe, expect, it } from 'vitest';
import { beatDraft, type DraftCastMember } from './beat-draft';

/** A calendar invite streams whole or not at all, dated as the saved one. */
const cast: DraftCastMember[] = [
  { id: 'c-you', personId: 'p-you', isSelf: true, name: 'Blossom' },
  { id: 'c-maya', personId: 'p-maya', isSelf: false, name: 'Maya' },
];
const clock = { now: new Date('2026-12-05T20:00:00Z'), timeZone: 'America/New_York' };

const invite = {
  isEnding: false,
  headline: 'Maya just invited you to something.',
  surfaceKind: 'calendar_invite' as const,
  clockTime: '1:47',
  dateLabel: null,
  notifications: [],
  inviteFromCharacterId: 'c-maya',
  inviteTitle: "party at maya's",
  inviteDay: 'weekday' as const,
  inviteWeekday: 'saturday' as const,
  inviteInDays: null,
  inviteMonth: null,
  inviteDayOfMonth: null,
  inviteTime: '21:00',
  invitePlace: "maya's place",
  inviteNote: null,
};

describe('a calendar invite beat draft', () => {
  it('shows nothing of the invite until its last field is written', () => {
    const partial = beatDraft({ ...invite, inviteGoingCharacterIds: [] }, cast, undefined, clock);
    expect(partial.kind).toBe('calendar_invite');
    expect(partial.headline).toBe('Maya just invited you to something.');
    expect(partial.surfaces).toEqual([]);
    const titleOnly = beatDraft(
      {
        isEnding: false,
        headline: invite.headline,
        surfaceKind: invite.surfaceKind,
        clockTime: '1:47',
        dateLabel: null,
        notifications: [],
        inviteFromCharacterId: 'c-maya',
        inviteTitle: 'par',
      },
      cast,
      undefined,
      clock
    );
    expect(titleOnly.surfaces).toEqual([]);
  });

  it('shows it whole once the narrative starts, on its real date', () => {
    const done = beatDraft(
      { ...invite, inviteGoingCharacterIds: [], narrative: 'You' },
      cast,
      undefined,
      clock
    );
    expect(done.surfaces).toEqual([
      expect.objectContaining({
        type: 'calendar_invite',
        title: "party at maya's",
        date: '2026-12-12',
        timeLabel: '9:00 pm',
        clockTime: '1:47',
      }),
    ]);
    // Without a clock it can't be dated, so it isn't shown.
    expect(
      beatDraft({ ...invite, inviteGoingCharacterIds: [], narrative: 'You' }, cast).surfaces
    ).toEqual([]);
  });
});
