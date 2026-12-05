import { describe, expect, it } from 'vitest';
import { beatDraft, isEmptyDraft, type DraftCastMember } from './beat-draft';

const cast: DraftCastMember[] = [
  { id: 'c-you', personId: 'p-you', isSelf: true, name: 'Blossom' },
  { id: 'c-maya', personId: 'p-maya', isSelf: false, name: 'Maya' },
];

const texts = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ senderCharacterId: 'c-maya', text: `text ${i + 1}` }));

const phone = {
  isEnding: false,
  headline: 'Maya texts you at 1:47.',
  surfaceKind: 'imessage_notifications' as const,
  clockTime: '1:47',
  dateLabel: 'Saturday, June 14',
};

const sentTexts = (draft: ReturnType<typeof beatDraft>) =>
  draft.surfaces.flatMap((s) => s.notifications.map((n) => `${n.sender.name}: ${n.text}`));

describe('a beat draft', () => {
  it('holds the headline back until the model has moved past it', () => {
    expect(isEmptyDraft(beatDraft({ isEnding: false, headline: 'Maya tex' }, cast))).toBe(true);
    expect(
      beatDraft({ isEnding: false, headline: phone.headline, surfaceKind: 'none' }, cast).headline
    ).toBe(phone.headline);
  });

  it('sends each text once the next one has started, never half of one', () => {
    expect(sentTexts(beatDraft({ ...phone, notifications: texts(1) }, cast))).toStrictEqual([]);
    expect(sentTexts(beatDraft({ ...phone, notifications: texts(2) }, cast))).toStrictEqual([
      'Maya: text 1',
    ]);
  });

  it('sends the last text once the narrative has started', () => {
    const draft = beatDraft({ ...phone, notifications: texts(2), narrative: 'You' }, cast);
    expect(sentTexts(draft)).toStrictEqual(['Maya: text 1', 'Maya: text 2']);
    expect(draft.narrative).toBeNull();
  });

  it('sends the narrative once the choices have started', () => {
    const draft = beatDraft(
      { ...phone, notifications: texts(1), narrative: 'You put the phone down.', choices: [] },
      cast
    );
    expect(draft.narrative).toBe('You put the phone down.');
  });

  it('drops a text from someone the reader cannot get one from, as the saved beat does', () => {
    const draft = beatDraft(
      {
        ...phone,
        notifications: [
          { senderCharacterId: 'c-you', text: 'from yourself' },
          { senderCharacterId: 'c-stranger', text: 'from nobody' },
          { senderCharacterId: 'c-maya', text: 'are you up' },
        ],
        narrative: 'You',
      },
      cast
    );
    expect(sentTexts(draft)).toStrictEqual(['Maya: are you up']);
  });

  it('shows no phone for a beat that is not texts', () => {
    const draft = beatDraft(
      {
        isEnding: false,
        headline: 'Rosa hands you the marker.',
        surfaceKind: 'none',
        clockTime: null,
        dateLabel: null,
        notifications: [],
        narrative: 'You',
        choices: [],
      },
      cast
    );
    expect(draft.surfaces).toStrictEqual([]);
    expect(draft.headline).toBe('Rosa hands you the marker.');
  });

  it('says what the beat is once the model has moved past it, so a plain beat can show from its headline', () => {
    expect(
      beatDraft({ isEnding: false, headline: 'h', surfaceKind: 'none' }, cast).kind
    ).toBeNull();
    expect(
      beatDraft({ isEnding: false, headline: 'h', surfaceKind: 'none', clockTime: null }, cast).kind
    ).toBe('none');
    expect(beatDraft({ ...phone, notifications: [] }, cast).kind).toBe('imessage_notifications');
  });
});

/**
 * An email or a boarding pass is shown whole or not at all: drafted only once
 * its last field is finished, and through the same checks as the saved beat.
 */
describe('a beat draft with an email or a boarding pass', () => {
  const nulls = {
    clockTime: null,
    dateLabel: null,
    notifications: [],
  };
  const emailBeat = {
    isEnding: false,
    headline: 'The housing office wrote back.',
    surfaceKind: 'email' as const,
    ...nulls,
    emailFromCharacterId: null,
    emailFrom: 'housing office',
    emailTimeLabel: '9:12 am',
    emailSubject: 'your room',
    emailBody: 'we need your answer by friday.',
  };
  const tripBeat = {
    isEnding: false,
    headline: 'Your flight is booked.',
    surfaceKind: 'boarding_pass' as const,
    ...nulls,
    tripFromCode: 'JFK',
    tripFromCity: 'new york',
    tripToCode: 'LIS',
    tripToCity: 'lisbon',
    tripDateLabel: 'FRI 10/03',
    tripBoardsLabel: '9:40 PM',
    tripGate: 'B12',
    tripSeat: '14A',
    tripFlight: 'BR 214',
    tripWhenLabel: 'six days from now',
  };

  it('says what the beat is as soon as the model has, before the surface', () => {
    const draft = beatDraft({ ...emailBeat, emailSubject: undefined, emailBody: undefined }, cast);
    expect(draft.kind).toBe('email');
    expect(draft.surfaces).toStrictEqual([]);
  });

  it('holds an email back while its body is still being written', () => {
    expect(beatDraft(emailBeat, cast).surfaces).toStrictEqual([]);
  });

  it('sends the email whole once the model has moved past it', () => {
    const draft = beatDraft({ ...emailBeat, tripFromCode: null }, cast);
    expect(draft.surfaces).toStrictEqual([
      {
        type: 'email',
        from: 'housing office',
        fromPerson: null,
        timeLabel: '9:12 am',
        subject: 'your room',
        body: 'we need your answer by friday.',
      },
    ]);
  });

  it('shows an email from someone in the cast by their name, and none from a stranger', () => {
    const fromMaya = beatDraft(
      { ...emailBeat, emailFromCharacterId: 'c-maya', emailFrom: null, narrative: 'You' },
      cast
    );
    expect(fromMaya.surfaces[0]).toMatchObject({
      from: 'Maya',
      fromPerson: { name: 'Maya', isSelf: false },
    });
    const fromStranger = beatDraft(
      { ...emailBeat, emailFromCharacterId: 'c-stranger', narrative: 'You' },
      cast
    );
    expect(fromStranger.surfaces).toStrictEqual([]);
  });

  it('holds a boarding pass back until its last field is done, then sends it whole', () => {
    expect(beatDraft(tripBeat, cast).surfaces).toStrictEqual([]);
    const draft = beatDraft({ ...tripBeat, narrative: 'You' }, cast);
    expect(draft.surfaces).toHaveLength(1);
    expect(draft.surfaces[0]).toMatchObject({ type: 'boarding_pass', gate: 'B12', toCode: 'LIS' });
  });

  it('never sends a boarding pass that would not be saved', () => {
    expect(
      beatDraft({ ...tripBeat, tripGate: null, narrative: 'You' }, cast).surfaces
    ).toStrictEqual([]);
  });
});
