import { describe, expect, it } from 'vitest';
import { beatDraft, type DraftCastMember } from './beat-draft';

/** A DM beat streams like texts: each whole message as the next one starts. */
const cast: DraftCastMember[] = [
  { id: 'c-you', personId: 'p-you', isSelf: true, name: 'Blossom' },
  { id: 'c-maya', personId: 'p-maya', isSelf: false, name: 'Maya' },
  { id: 'c-theo', personId: 'p-theo', isSelf: false, name: 'Theo' },
];

const dm = {
  isEnding: false,
  headline: 'Maya slid into your DMs.',
  surfaceKind: 'dm_messages' as const,
  clockTime: '1:47',
  dateLabel: null,
};

const messages = (draft: ReturnType<typeof beatDraft>) =>
  draft.surfaces.flatMap((s) =>
    s.type === 'dm_messages' ? s.messages.map((m) => `${s.sender.name}: ${m.text}`) : []
  );

describe('a DM beat draft', () => {
  it('says it is DMs once the model has, and holds each message until the next starts', () => {
    expect(
      beatDraft({ isEnding: false, headline: dm.headline, surfaceKind: dm.surfaceKind }, cast).kind
    ).toBeNull();
    const two = [
      { senderCharacterId: 'c-maya', text: 'saw your story' },
      { senderCharacterId: 'c-maya', text: 'hiii' },
    ];
    const first = beatDraft({ ...dm, notifications: two }, cast);
    expect(first.kind).toBe('dm_messages');
    expect(messages(first)).toEqual(['Maya: saw your story']);
    expect(messages(beatDraft({ ...dm, notifications: two, narrative: 'You' }, cast))).toEqual([
      'Maya: saw your story',
      'Maya: hiii',
    ]);
  });

  it('keeps to the first sender, as the saved beat does', () => {
    const draft = beatDraft(
      {
        ...dm,
        notifications: [
          { senderCharacterId: 'c-maya', text: 'hey' },
          { senderCharacterId: 'c-theo', text: 'not in this thread' },
        ],
        narrative: 'You',
      },
      cast
    );
    expect(messages(draft)).toEqual(['Maya: hey']);
  });
});
