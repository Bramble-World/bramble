import { describe, expect, it } from 'vitest';
import { seenInBeat } from './seen';

const characters = [
  { id: 'c-me', personId: 'p-me', isSelf: true },
  { id: 'c-maya', personId: 'p-maya', isSelf: false },
  { id: 'c-jordan', personId: 'p-jordan', isSelf: false },
  { id: 'c-sam', personId: 'p-sam', isSelf: false },
  { id: 'c-ivo', personId: 'p-ivo', isSelf: false },
];
const timeline = [
  { narrativeOrder: 1000, participantCharacterIds: ['c-me', 'c-jordan'] },
  { narrativeOrder: 2000, participantCharacterIds: ['c-me', 'c-maya'] },
  { narrativeOrder: 3000, participantCharacterIds: ['c-me', 'c-maya'] },
  { narrativeOrder: 4000, participantCharacterIds: ['c-me', 'c-ivo'] },
];
const base = { characters, timeline, writtenParticipantIds: [], surfaces: [] };

describe('seenInBeat', () => {
  it('is who was in the event the beat was written on and the one the answer reached', () => {
    expect(seenInBeat({ ...base, playheadOrder: 3000 }).sort()).toEqual(['p-maya']);
    expect(seenInBeat({ ...base, playheadOrder: 2000 }).sort()).toEqual(['p-jordan', 'p-maya']);
  });

  it('never counts someone met long ago, nor anyone not reached yet', () => {
    const seen = seenInBeat({ ...base, playheadOrder: 3000 });
    expect(seen).not.toContain('p-jordan');
    expect(seen).not.toContain('p-ivo');
  });

  it("adds the people in the decision's own events and the beat's texts and DMs", () => {
    const seen = seenInBeat({
      ...base,
      playheadOrder: 3000,
      writtenParticipantIds: ['c-sam'],
      surfaces: [
        { type: 'imessage_notifications', notifications: [{ sender: { id: 'p-jordan' } }] },
        { type: 'dm_messages', sender: { id: 'p-ivo' } },
        { type: 'email' },
      ],
    });
    expect(seen.sort()).toEqual(['p-ivo', 'p-jordan', 'p-maya', 'p-sam']);
  });

  it('never the player', () => {
    expect(
      seenInBeat({
        ...base,
        playheadOrder: 1000,
        surfaces: [{ type: 'dm_messages', sender: { id: 'p-me' } }],
      })
    ).toEqual(['p-jordan']);
  });
});
