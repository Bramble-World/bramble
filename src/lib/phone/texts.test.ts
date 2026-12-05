import { describe, expect, it } from 'vitest';
import { textThreads, type TextBeat } from './texts';

/** Assembling the texts app's threads from the beats played. */
const MAYA = { id: 'p1', name: 'Maya', isSelf: false };
const THEO = { id: 'p2', name: 'Theo', isSelf: false };

let order = 0;
/** A beat of texts; `texts` newest first, as the lock screen stacks them. */
const beat = (
  over: Partial<TextBeat> & { texts?: Array<[typeof MAYA, string]> } = {}
): TextBeat => {
  order += 1;
  const { texts = [[MAYA, 'hi']], ...rest } = over;
  return {
    turnId: `t${order}`,
    sessionId: 's1',
    storylineId: 'story1',
    arrivedAt: new Date(Date.UTC(2026, 11, 1, 0, order)),
    answeredAt: new Date(Date.UTC(2026, 11, 1, 0, order, 30)),
    isEnding: false,
    reply: null,
    surface: {
      type: 'imessage_notifications',
      clockTime: '1:47',
      dateLabel: 'Saturday, June 14',
      notifications: texts.map(([sender, text]) => ({ sender, text })),
    },
    ...rest,
  };
};

describe('texts threads', () => {
  it('reads each beat oldest first, with the reply the player sent after it', () => {
    const [thread] = textThreads(
      [
        beat({
          texts: [
            [MAYA, 'second'],
            [MAYA, 'first'],
          ],
          reply: 'lol same',
        }),
      ],
      new Map()
    );
    expect(thread.person).toEqual(MAYA);
    expect(thread.messages.map((m) => [m.from, m.text])).toEqual([
      ['them', 'first'],
      ['them', 'second'],
      ['you', 'lol same'],
    ]);
    expect(thread.unread).toBe(false);
  });

  it('gives each sender on a beat their own thread, and the reply to the newest one', () => {
    const threads = textThreads(
      [
        beat({
          texts: [
            [THEO, 'theo, newest'],
            [MAYA, 'maya, older'],
          ],
          reply: 'on my way',
        }),
      ],
      new Map()
    );
    const byName = Object.fromEntries(
      threads.map((t) => [t.person.name, t.messages.map((m) => [m.from, m.text])])
    );
    expect(byName).toEqual({
      Theo: [
        ['them', 'theo, newest'],
        ['you', 'on my way'],
      ],
      Maya: [['them', 'maya, older']],
    });
    // Theo's thread ends with the reply, sent after Maya's text arrived.
    expect(threads.map((t) => t.person.name)).toEqual(['Theo', 'Maya']);
  });

  it('runs one person’s thread across stories, and lists people newest first', () => {
    const threads = textThreads(
      [
        beat({ storylineId: 'story1', sessionId: 's1', texts: [[MAYA, 'from story one']] }),
        beat({ texts: [[THEO, 'theo here']] }),
        beat({ storylineId: 'story2', sessionId: 's2', texts: [[MAYA, 'from story two']] }),
      ],
      new Map()
    );
    expect(threads.map((t) => t.person.name)).toEqual(['Maya', 'Theo']);
    expect(threads[0].messages.map((m) => [m.storylineId, m.text])).toEqual([
      ['story1', 'from story one'],
      ['story2', 'from story two'],
    ]);
  });

  it('is unread while their newest beat waits for an answer, never on an ending', () => {
    const open = textThreads([beat(), beat({ answeredAt: null })], new Map());
    expect(open[0].unread).toBe(true);
    // Someone else texted last on the open beat: still waiting on it.
    const behind = textThreads(
      [
        beat({
          answeredAt: null,
          texts: [
            [THEO, 'newest'],
            [MAYA, 'older'],
          ],
        }),
      ],
      new Map()
    );
    expect(behind.every((t) => t.unread)).toBe(true);
    const ended = textThreads([beat({ answeredAt: null, isEnding: true })], new Map());
    expect(ended[0].unread).toBe(false);
  });

  it('never shows a reply to a beat not answered yet', () => {
    const [thread] = textThreads([beat({ answeredAt: null, reply: 'typed' })], new Map());
    expect(thread.messages.map((m) => m.from)).toEqual(['them']);
  });

  it('leaves out a text naming someone the player has not met in that story', () => {
    const [thread] = textThreads(
      [
        beat({
          sessionId: 's1',
          texts: [
            [MAYA, 'michael is here'],
            [MAYA, 'hey'],
          ],
          reply: 'who is michael?',
        }),
        beat({ sessionId: 's2', texts: [[MAYA, 'michael says hi']] }),
      ],
      new Map([['s1', ['Michael']]])
    );
    expect(thread.messages.map((m) => m.text)).toEqual(['hey', 'michael says hi']);
  });

  it('never has a thread with the player themselves', () => {
    expect(textThreads([beat({ texts: [[{ ...MAYA, isSelf: true }, 'me']] })], new Map())).toEqual(
      []
    );
  });
});
