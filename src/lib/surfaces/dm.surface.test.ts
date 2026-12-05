import { describe, expect, it } from 'vitest';
import {
  ALL_SURFACE_KINDS,
  SURFACE_GROUPS,
  resolveSurfaces,
  SURFACE_KINDS,
  surfaceHistoryLine,
  surfacePersonIds,
  surfacesFromModel,
  withoutPhoneApps,
} from '.';
import type { ResolvedSurface, SurfaceCastMember, SurfaceModelFields, SurfacePerson } from '.';
import { dmPayloadSchema } from './dm.surface';

/** DMs (phone apps, phase 1): the same rules as texts, one person per beat. */
const reader: SurfaceCastMember = { id: 'c0', personId: 'p0', isSelf: true };
const maya: SurfaceCastMember = { id: 'c1', personId: 'p1', isSelf: false };
const theo: SurfaceCastMember = { id: 'c2', personId: 'p2', isSelf: false };
const cast = [reader, maya, theo];

const people = new Map<string, SurfacePerson>([
  ['p0', { id: 'p0', name: 'Blossom', isSelf: true }],
  ['p1', { id: 'p1', name: 'Maya', isSelf: false }],
  ['p2', { id: 'p2', name: 'Theo', isSelf: false }],
]);

const dms = (
  notifications: SurfaceModelFields['notifications'],
  over: Partial<SurfaceModelFields> = {}
): SurfaceModelFields => ({
  surfaceKind: 'dm_messages',
  clockTime: '1:47',
  dateLabel: 'Saturday, June 14',
  notifications,
  ...over,
});

describe('the kinds the writer may choose', () => {
  it('leaves the usual list exactly as it was, and adds DMs (then tab) only as the phone apps group', () => {
    expect(SURFACE_KINDS).toEqual(['none', 'imessage_notifications']);
    expect(SURFACE_GROUPS.find((g) => g.name === 'phone_apps')?.kinds).toEqual([
      'dm_messages',
      'bank_transaction',
      'calendar_invite',
    ]);
    expect(ALL_SURFACE_KINDS).toContain('dm_messages');
  });
});

describe('DMs from the model', () => {
  it('stores one person and their messages, newest first, with both ids', () => {
    expect(
      surfacesFromModel(
        dms([
          { senderCharacterId: 'c1', text: ' saw your story ' },
          { senderCharacterId: 'c1', text: 'hiii' },
        ]),
        cast
      )
    ).toStrictEqual([
      {
        type: 'dm_messages',
        version: 1,
        payload: {
          characterId: 'c1',
          personId: 'p1',
          clockTime: '1:47',
          dateLabel: 'Saturday, June 14',
          messages: [{ text: 'saw your story' }, { text: 'hiii' }],
        },
      },
    ]);
  });

  it('keeps the thread to the newest sender: anyone else is dropped', () => {
    const [surface] = surfacesFromModel(
      dms([
        { senderCharacterId: 'c1', text: 'ok wait' },
        { senderCharacterId: 'c2', text: 'not me' },
        { senderCharacterId: 'c1', text: 'hey' },
      ]),
      cast
    );
    expect(surface.payload).toMatchObject({
      personId: 'p1',
      messages: [{ text: 'ok wait' }, { text: 'hey' }],
    });
  });

  it('never DMs the reader from themselves or from someone not in the cast it was given', () => {
    expect(surfacesFromModel(dms([{ senderCharacterId: 'c0', text: 'me' }]), cast)).toEqual([]);
    expect(surfacesFromModel(dms([{ senderCharacterId: 'c9', text: 'who' }]), cast)).toEqual([]);
    // An unknown first sender is skipped, and the thread is the next real one.
    const [surface] = surfacesFromModel(
      dms([
        { senderCharacterId: 'c9', text: 'who' },
        { senderCharacterId: 'c2', text: 'yo' },
      ]),
      cast
    );
    expect(surface.payload).toMatchObject({ personId: 'p2', messages: [{ text: 'yo' }] });
  });

  it('splits a packed message into messages, newest first, and keeps three at most', () => {
    const [surface] = surfacesFromModel(
      dms([{ senderCharacterId: 'c1', text: 'one\ntwo\nthree\nfour' }]),
      cast
    );
    expect(surface.payload).toMatchObject({
      messages: [{ text: 'four' }, { text: 'three' }, { text: 'two' }],
    });
  });

  it('drops a clock or date too long to be one, as texts do', () => {
    const [surface] = surfacesFromModel(
      dms([{ senderCharacterId: 'c1', text: 'hi' }], { clockTime: 'x'.repeat(40), dateLabel: '' }),
      cast
    );
    expect(surface.payload).toMatchObject({ clockTime: null, dateLabel: null });
  });
});

describe('the stored DM payload', () => {
  const valid = {
    characterId: 'c1',
    personId: 'p1',
    clockTime: null,
    dateLabel: null,
    messages: [{ text: 'hi' }],
  };

  it('takes one to three messages, each a real one', () => {
    expect(dmPayloadSchema.safeParse(valid).success).toBe(true);
    expect(dmPayloadSchema.safeParse({ ...valid, messages: [] }).success).toBe(false);
    expect(
      dmPayloadSchema.safeParse({ ...valid, messages: Array(4).fill({ text: 'x' }) }).success
    ).toBe(false);
    expect(dmPayloadSchema.safeParse({ ...valid, messages: [{ text: '' }] }).success).toBe(false);
    expect(dmPayloadSchema.safeParse({ ...valid, personId: undefined }).success).toBe(false);
  });

  it('reads back with the sender looked up, and a version it does not know is skipped', () => {
    const stored = { type: 'dm_messages', version: 1, payload: valid };
    expect(surfacePersonIds([stored])).toEqual(['p1']);
    expect(resolveSurfaces([stored], people)).toEqual([
      {
        type: 'dm_messages',
        clockTime: null,
        dateLabel: null,
        sender: { id: 'p1', name: 'Maya', isSelf: false },
        messages: [{ text: 'hi' }],
      },
    ]);
    expect(resolveSurfaces([{ ...stored, version: 2 }], people)).toEqual([]);
  });

  it('is dropped when its sender is gone, or is the reader', () => {
    const stored = { type: 'dm_messages', version: 1, payload: { ...valid, personId: 'p9' } };
    expect(resolveSurfaces([stored], people)).toEqual([]);
    const self = { type: 'dm_messages', version: 1, payload: { ...valid, personId: 'p0' } };
    expect(resolveSurfaces([self], people)).toEqual([]);
  });
});

describe('a DM in the history the writer is shown', () => {
  it('reads oldest first, and says it was a DM', () => {
    const [surface] = resolveSurfaces(
      surfacesFromModel(
        dms([
          { senderCharacterId: 'c1', text: 'second' },
          { senderCharacterId: 'c1', text: 'first' },
        ]),
        cast
      ),
      people
    );
    expect(surfaceHistoryLine(surface)).toBe('In your DMs — Maya: "first"; "second"');
  });
});

describe('an app without phone apps', () => {
  const dm: ResolvedSurface = {
    type: 'dm_messages',
    clockTime: '1:47',
    dateLabel: null,
    sender: { id: 'p1', name: 'Maya', isSelf: false },
    messages: [{ text: 'b' }, { text: 'a' }],
  };
  const texts: ResolvedSurface = {
    type: 'imessage_notifications',
    clockTime: null,
    dateLabel: null,
    notifications: [{ sender: { id: 'p2', name: 'Theo', isSelf: false }, text: 'yo' }],
  };

  it('gets a DM as the same person’s texts, in the same order, and texts unchanged', () => {
    expect(withoutPhoneApps([dm, texts])).toEqual([
      {
        type: 'imessage_notifications',
        clockTime: '1:47',
        dateLabel: null,
        notifications: [
          { sender: dm.sender, text: 'b' },
          { sender: dm.sender, text: 'a' },
        ],
      },
      texts,
    ]);
  });
});
