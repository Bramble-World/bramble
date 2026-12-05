import { describe, expect, it } from 'vitest';
import { MODEL_ACTS, actsFor, readAct } from './acts';
import type { ResolvedSurface } from '@/lib/surfaces';

/**
 * One mechanism for every phone app's acts: tab's (`bank_*`, on a request)
 * and soon's (`calendar_*`, on an invite), written and read the same way.
 */
const invitePayload = {
  characterId: 'c1',
  personId: 'p1',
  title: "party at maya's",
  date: '2026-12-12',
  time: '21:00',
  timeZone: 'America/New_York',
  approximate: false,
  place: null,
  note: null,
  going: [],
  clockTime: '1:47',
};
const invite = { type: 'calendar_invite', version: 1, payload: invitePayload };
const brokenInvite = { type: 'calendar_invite', version: 1, payload: { title: 'x' } };
const texts = { type: 'imessage_notifications', version: 1, payload: {} };
const request = {
  type: 'bank_transaction',
  version: 1,
  payload: {
    kind: 'request',
    characterId: 'c1',
    personId: 'p1',
    merchant: null,
    amountCents: 1800,
    note: '🍕 pizza night',
    what: null,
    eventLabel: null,
    planId: null,
    clockTime: null,
    dateLabel: null,
  },
};

const shownInvite = { type: 'calendar_invite' } as ResolvedSurface;
const shownRequest = { type: 'bank_transaction', kind: 'request' } as ResolvedSurface;

describe('choice acts, for every phone app', () => {
  it('offers the model every app’s acts together', () => {
    expect(MODEL_ACTS).toEqual([
      'none',
      'bank_pay',
      'bank_decline',
      'calendar_accept',
      'calendar_decline',
    ]);
  });

  it('keeps a soon act only on a beat whose invite was stored, each type once', () => {
    expect(
      actsFor(['calendar_accept', 'none', 'calendar_decline', 'calendar_accept'], [texts, invite])
    ).toEqual([
      { type: 'calendar_accept', surface: 1 },
      null,
      { type: 'calendar_decline', surface: 1 },
      null,
    ]);
    expect(actsFor(['calendar_accept'], [texts])).toEqual([null]);
    // An invite that failed its checks is nothing to act on.
    expect(actsFor(['calendar_accept'], [brokenInvite])).toEqual([null]);
    // A tab act on an invite's beat, or a soon act on a request's, is no act.
    expect(actsFor(['bank_pay', 'calendar_accept'], [invite])).toEqual([
      null,
      { type: 'calendar_accept', surface: 0 },
    ]);
  });

  it('keeps tab acts as tab did', () => {
    const tab = actsFor(['bank_pay', 'bank_decline', 'calendar_accept'], [request]);
    expect(tab[0]?.type).toBe('bank_pay');
    expect(tab[1]?.type).toBe('bank_decline');
    expect(tab[2]).toBeNull();
  });

  it('reads a stored act back only when it still points at its kind of surface', () => {
    expect(readAct({ type: 'calendar_accept', surface: 0 }, [0], [shownInvite])).toEqual({
      type: 'calendar_accept',
      surface: 0,
    });
    // Re-pointed when an earlier surface was skipped.
    expect(readAct({ type: 'calendar_decline', surface: 1 }, [null, 0], [shownInvite])).toEqual({
      type: 'calendar_decline',
      surface: 0,
    });
    expect(readAct({ type: 'bank_pay', surface: 0 }, [0], [shownRequest])).toEqual({
      type: 'bank_pay',
      surface: 0,
    });
    for (const [stored, surfaces] of [
      [{ type: 'calendar_accept', surface: 0 }, [shownRequest]],
      [{ type: 'bank_pay', surface: 0 }, [shownInvite]],
      [{ type: 'calendar_accept', surface: 1 }, [shownInvite]],
      [{ type: 'unknown_act', surface: 0 }, [shownInvite]],
      [{ type: 'calendar_accept' }, [shownInvite]],
      [null, [shownInvite]],
    ] as const) {
      expect(readAct(stored, [0], surfaces as unknown as ResolvedSurface[])).toBeNull();
    }
  });
});
