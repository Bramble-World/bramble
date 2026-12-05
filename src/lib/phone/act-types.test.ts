import { describe, expect, it } from 'vitest';
import { actFromModel, actsFor, readAct, surfaceKindOf } from './act-types';

/** Choices that act in a phone app: what may be stored, and what is read back. */
const invite = { type: 'calendar_invite', version: 1, payload: {} };
const texts = { type: 'imessage_notifications', version: 1, payload: {} };

describe('choice acts', () => {
  it('offers the calendar acts only to a writer that offers an invite', () => {
    expect(actsFor(['none', 'imessage_notifications', 'dm_messages', 'calendar_invite'])).toEqual([
      'calendar_accept',
      'calendar_decline',
    ]);
    expect(actsFor(['none', 'imessage_notifications', 'dm_messages'])).toEqual([]);
    expect(surfaceKindOf('calendar_accept')).toBe('calendar_invite');
    expect(surfaceKindOf('bank_pay')).toBeNull();
  });

  it('stores an act only when the beat has the surface it acts on', () => {
    expect(actFromModel('calendar_accept', [invite])).toEqual({
      type: 'calendar_accept',
      surface: 0,
    });
    expect(actFromModel('calendar_decline', [texts, invite])).toEqual({
      type: 'calendar_decline',
      surface: 1,
    });
    for (const none of ['none', null, undefined, '', 'bank_pay']) {
      expect(actFromModel(none, [invite])).toBeNull();
    }
    // An invite that failed its checks: nothing to act on.
    expect(actFromModel('calendar_accept', [])).toBeNull();
    expect(actFromModel('calendar_accept', [texts])).toBeNull();
  });

  it('reads an act back only when it still points at its kind of surface', () => {
    const surfaces = [{ type: 'calendar_invite' as const }];
    expect(readAct({ type: 'calendar_accept', surface: 0 }, surfaces)).toEqual({
      type: 'calendar_accept',
      surface: 0,
    });
    for (const bad of [
      null,
      undefined,
      'calendar_accept',
      { type: 'calendar_accept' },
      { type: 'calendar_accept', surface: 1 },
      { type: 'calendar_accept', surface: -1 },
      { type: 'bank_pay', surface: 0 },
    ]) {
      expect(readAct(bad, surfaces)).toBeNull();
    }
    expect(
      readAct({ type: 'calendar_accept', surface: 0 }, [{ type: 'email' as const }])
    ).toBeNull();
  });
});
