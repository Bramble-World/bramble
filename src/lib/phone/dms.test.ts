import { describe, expect, it } from 'vitest';
import { dmThreads, type DmBeat } from './dms';

/** Assembling the DM app's threads from the beats played. */
const MAYA = { id: 'p1', name: 'Maya', isSelf: false };
const THEO = { id: 'p2', name: 'Theo', isSelf: false };

let order = 0;
const beat = (over: Partial<DmBeat> & { messages?: string[]; from?: typeof MAYA }): DmBeat => {
  order += 1;
  const { messages = ['hi'], from = MAYA, ...rest } = over;
  return {
    turnId: `t${order}`,
    sessionId: 's1',
    storylineId: 'story1',
    arrivedAt: new Date(Date.UTC(2026, 11, 1, 0, order)),
    answeredAt: new Date(Date.UTC(2026, 11, 1, 0, order, 30)),
    isEnding: false,
    reply: null,
    surface: {
      type: 'dm_messages',
      clockTime: '1:47',
      dateLabel: null,
      sender: from,
      messages: messages.map((text) => ({ text })),
    },
    ...rest,
  };
};

describe('DM threads', () => {
  it('reads each beat oldest first, with the reply the player sent after it', () => {
    const [thread] = dmThreads(
      [beat({ messages: ['second', 'first'], reply: 'lol same' })],
      new Map()
    );
    expect(thread.messages.map((m) => [m.from, m.text])).toEqual([
      ['them', 'first'],
      ['them', 'second'],
      ['you', 'lol same'],
    ]);
    expect(thread.unread).toBe(false);
  });

  it('runs one person’s thread across stories, and keeps people apart', () => {
    const threads = dmThreads(
      [
        beat({ storylineId: 'story1', sessionId: 's1', messages: ['from story one'] }),
        beat({ from: THEO, messages: ['theo here'] }),
        beat({ storylineId: 'story2', sessionId: 's2', messages: ['from story two'] }),
      ],
      new Map()
    );
    // Newest last message first: Maya's story-two DM is the newest.
    expect(threads.map((t) => t.person.name)).toEqual(['Maya', 'Theo']);
    expect(threads[0].messages.map((m) => [m.storylineId, m.text])).toEqual([
      ['story1', 'from story one'],
      ['story2', 'from story two'],
    ]);
  });

  it('is unread while their newest beat is waiting for an answer, and never on an ending', () => {
    const open = dmThreads([beat({}), beat({ answeredAt: null })], new Map());
    expect(open[0].unread).toBe(true);
    const ended = dmThreads([beat({ answeredAt: null, isEnding: true })], new Map());
    expect(ended[0].unread).toBe(false);
    // An action (no reply) still answers it.
    const acted = dmThreads([beat({ reply: null })], new Map());
    expect(acted[0].unread).toBe(false);
  });

  it('leaves out a message naming someone the player has not met in that story', () => {
    const [thread] = dmThreads(
      [
        beat({ sessionId: 's1', messages: ['michael is here', 'hey'], reply: 'who is michael?' }),
        beat({ sessionId: 's2', messages: ['michael says hi'] }),
      ],
      new Map([['s1', ['Michael']]])
    );
    // Met by the second story's playhead: shown there, not in the first.
    expect(thread.messages.map((m) => m.text)).toEqual(['hey', 'michael says hi']);
  });

  it('drops a thread left with nothing in it, and anything from the player themselves', () => {
    expect(dmThreads([beat({ messages: ['michael?'] })], new Map([['s1', ['Michael']]]))).toEqual(
      []
    );
    expect(dmThreads([beat({ from: { ...MAYA, isSelf: true } })], new Map())).toEqual([]);
  });

  it('never shows a reply to a beat not answered yet', () => {
    const [thread] = dmThreads([beat({ answeredAt: null, reply: 'typed' })], new Map());
    expect(thread.messages.map((m) => m.from)).toEqual(['them']);
  });

  it('keeps a thread in time order when two stories with the same person interleave', () => {
    const a = beat({ sessionId: 's1', messages: ['story one'] });
    const b = beat({ sessionId: 's2', storylineId: 'story2', messages: ['story two'] });
    // The reply to story one's beat comes after story two's beat arrived.
    a.reply = 'late reply';
    a.answeredAt = new Date(b.arrivedAt.getTime() + 60_000);
    b.answeredAt = null;
    const [thread] = dmThreads([a, b], new Map());
    expect(thread.messages.map((m) => m.text)).toEqual(['story one', 'story two', 'late reply']);
  });

  it('never hides a message for naming its own sender', () => {
    const [thread] = dmThreads([beat({ messages: ['its maya lol'] })], new Map([['s1', ['Maya']]]));
    expect(thread.messages.map((m) => m.text)).toEqual(['its maya lol']);
  });
});
