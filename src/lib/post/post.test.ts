import { describe, expect, it } from 'vitest';
import { MAX_POST_EMAILS, POST_PREVIEW_CHARS, postInbox, preview, type PostBeat } from './post';

const MAYA = { id: 'p-maya', name: 'Maya Lin', isSelf: false };

let n = 0;
function beat(
  over: Partial<Omit<PostBeat, 'surface'>> & {
    subject?: string;
    body?: string;
    from?: string;
    fromPerson?: PostBeat['surface']['fromPerson'];
  } = {}
): PostBeat {
  n += 1;
  const { subject = 'about the key', body = 'i kept it.', from, fromPerson: given, ...rest } = over;
  const fromPerson = given === undefined ? MAYA : given;
  return {
    turnId: `t${n}`,
    sessionId: 's1',
    storylineId: 'story-1',
    arrivedAt: new Date(Date.UTC(2026, 11, 1, 0, n)),
    answeredAt: null,
    reply: null,
    ...rest,
    surface: {
      type: 'email' as const,
      from: from ?? fromPerson?.name ?? 'housing office',
      fromPerson,
      timeLabel: '1:31 am',
      subject,
      body,
    },
  };
}

describe('postInbox', () => {
  it('lists every email newest first, with who sent it and a preview', () => {
    const older = beat();
    const newer = beat({ fromPerson: null, from: 'housing office', subject: 'your room' });
    const inbox = postInbox([older, newer], new Map());
    expect(inbox).toEqual([
      {
        from: 'housing office',
        fromPerson: null,
        subject: 'your room',
        preview: 'i kept it.',
        timeLabel: '1:31 am',
        storylineId: 'story-1',
        turnId: newer.turnId,
        at: newer.arrivedAt,
        replied: false,
      },
      expect.objectContaining({ from: 'Maya Lin', fromPerson: MAYA, turnId: older.turnId }),
    ]);
  });

  it('is replied only when an answered beat’s chosen choice sent words', () => {
    const at = new Date(Date.UTC(2026, 11, 2));
    const [a, b, c, d] = postInbox(
      [
        beat({ answeredAt: at, reply: 'keep it' }),
        beat({ answeredAt: at, reply: null }),
        beat({ answeredAt: at, reply: '   ' }),
        beat({ answeredAt: null, reply: null }),
      ],
      new Map()
    ).reverse();
    expect([a.replied, b.replied, c.replied, d.replied]).toEqual([true, false, false, false]);
  });

  it('leaves out an email naming someone not met yet in its story, anywhere in it', () => {
    const unmet = new Map([['s1', ['Michael']]]);
    const kept = beat({ subject: 'hey', body: 'nothing to see' });
    const inbox = postInbox(
      [
        beat({ subject: 'michael asked about you' }),
        beat({ body: 'did MICHAEL call?' }),
        beat({ fromPerson: null, from: "michael's office" }),
        kept,
        // Another story, where Michael has been met.
        beat({ sessionId: 's2', subject: 'michael says hi' }),
      ],
      unmet
    );
    expect(inbox.map((e) => e.turnId).sort()).toEqual([kept.turnId, `t${n}`].sort());
  });

  it('never leaves one out for naming its own sender', () => {
    const unmet = new Map([['s1', ['Maya']]]);
    const inbox = postInbox([beat({ body: 'it is maya. i kept it.' })], unmet);
    expect(inbox).toHaveLength(1);
    // A place's email naming her is still left out.
    expect(
      postInbox([beat({ fromPerson: null, from: 'school', body: 'maya is late' })], unmet)
    ).toEqual([]);
  });

  it('never shows an email from the player', () => {
    const self = { id: 'p-self', name: 'Blossom', isSelf: true };
    expect(postInbox([beat({ fromPerson: self })], new Map())).toEqual([]);
  });

  it(`keeps the newest ${MAX_POST_EMAILS}`, () => {
    const beats = Array.from({ length: MAX_POST_EMAILS + 5 }, () => beat());
    const inbox = postInbox(beats, new Map());
    expect(inbox).toHaveLength(MAX_POST_EMAILS);
    expect(inbox[0].turnId).toBe(beats.at(-1)!.turnId);
    expect(inbox.at(-1)!.turnId).toBe(beats[5].turnId);
  });
});

describe('preview', () => {
  it('puts the body on one line', () => {
    expect(preview('hi,\n\nwe need your answer   by friday.')).toBe(
      'hi, we need your answer by friday.'
    );
  });

  it('cuts a long body at a word, with "…"', () => {
    const body = 'word '.repeat(60);
    const cut = preview(body);
    expect(cut.length).toBeLessThanOrEqual(POST_PREVIEW_CHARS);
    expect(cut.endsWith('word…')).toBe(true);
  });

  it('never cuts an emoji in half', () => {
    const cut = preview('😭'.repeat(300));
    expect(cut).toBe(`${'😭'.repeat(POST_PREVIEW_CHARS - 1)}…`);
  });

  it('cuts a body with no spaces where it must', () => {
    const cut = preview('a'.repeat(300));
    expect(cut).toBe(`${'a'.repeat(POST_PREVIEW_CHARS - 1)}…`);
  });
});
