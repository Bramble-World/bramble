import { describe, expect, it } from 'vitest';
import { groupThreads, type GroupBeat } from './group-texts';

const rosa = { id: 'p-mom', name: 'Rosa', isSelf: false };
const nico = { id: 'p-bro', name: 'Nico', isSelf: false };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute));
let n = 0;
const beat = (
  groupId: string,
  messages: Array<{ sender: typeof rosa; text: string }>,
  over: Partial<GroupBeat> = {}
): GroupBeat => {
  n += 1;
  return {
    turnId: `t${n}`,
    sessionId: 'sess',
    storylineId: 'life',
    arrivedAt: at(n),
    answeredAt: null,
    reply: null,
    surface: {
      type: 'group_messages',
      clockTime: '9:41',
      dateLabel: 'Thursday, March 4',
      group: { id: groupId, name: groupId === 'fam' ? 'the reyes house' : 'lunch table' },
      // Newest first, as stored.
      messages,
    },
    ...over,
  };
};

describe('group threads in the texts app', () => {
  it('is one thread per group, its messages oldest first with who sent each, and your replies', () => {
    const threads = groupThreads([
      beat(
        'fam',
        [
          { sender: nico, text: 'not it' },
          { sender: rosa, text: 'who left the door open' },
        ],
        {
          answeredAt: at(30),
          reply: 'it was me',
        }
      ),
      beat('lunch', [{ sender: nico, text: 'save me a seat' }]),
      beat('fam', [{ sender: rosa, text: 'dinner at 6' }]),
    ]);
    expect(threads.map((t) => t.group.id)).toEqual(['fam', 'lunch']);
    const fam = threads[0];
    expect(fam.messages.map((m) => [m.from, m.sender?.name ?? null, m.text])).toEqual([
      ['them', 'Rosa', 'who left the door open'],
      ['them', 'Nico', 'not it'],
      ['you', null, 'it was me'],
      ['them', 'Rosa', 'dinner at 6'],
    ]);
    expect(fam.messages[2].at).toEqual(at(30));
    expect(fam.lastMessage.text).toBe('dinner at 6');
    // Their newest message is on a beat not answered yet.
    expect(fam.unread).toBe(true);
    expect(fam.senders.map((p) => p.name).sort()).toEqual(['Nico', 'Rosa']);
  });

  it('is read once its newest beat is answered, with or without a reply', () => {
    const [thread] = groupThreads([
      beat('fam', [{ sender: rosa, text: 'dinner at 6' }], { answeredAt: at(40), reply: null }),
    ]);
    expect(thread.unread).toBe(false);
    expect(thread.messages).toHaveLength(1);
  });

  it('carries the group’s newest name', () => {
    const renamed = beat('fam', [{ sender: rosa, text: 'hi' }]);
    renamed.surface.group.name = 'reyes fam';
    expect(groupThreads([beat('fam', [{ sender: rosa, text: 'yo' }]), renamed])[0].group.name).toBe(
      'reyes fam'
    );
  });
});

describe('who is in a group thread', () => {
  const luis = { id: 'p-dad', name: 'Luis', isSelf: false };
  it('is the newest beat’s members, and anyone who ever sent to it', () => {
    const first = beat('fam', [{ sender: nico, text: 'not it' }]);
    first.surface.members = [rosa, nico];
    // Later the group has Luis too, who has said nothing, and no longer lists Nico.
    const later = beat('fam', [{ sender: rosa, text: 'dinner at 6' }]);
    later.surface.members = [rosa, luis];
    const [thread] = groupThreads([first, later]);
    expect(thread.members.map((p) => p.name)).toEqual(['Rosa', 'Luis', 'Nico']);
    // `senders` is who has sent, as before.
    expect(thread.senders.map((p) => p.name).sort()).toEqual(['Nico', 'Rosa']);
  });

  it('is the senders for beats stored before membership was kept', () => {
    const [thread] = groupThreads([
      beat('lunch', [{ sender: nico, text: 'save me a seat' }]),
      beat('lunch', [{ sender: rosa, text: 'here' }]),
    ]);
    expect(thread.members.map((p) => p.name).sort()).toEqual(['Nico', 'Rosa']);
  });
});
