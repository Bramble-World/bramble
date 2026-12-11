import { describe, expect, it } from 'vitest';
import { idResolver, shortId } from '@/lib/ai/prompts/short-ids';
import { blockOf, blocksIn, writtenFromBlocked } from './blocks';

/**
 * Blocked (blocks.ts): who has blocked the reader in a playthrough, a beat
 * that has them send something anyway, and who a written beat may say blocks
 * them.
 */

const SELF = { id: '11111111-aaaa-4aaa-8aaa-000000000001', isSelf: true };
const HARPER = { id: '22222222-bbbb-4bbb-8bbb-000000000002', isSelf: false };
const JO = { id: '33333333-cccc-4ccc-8ccc-000000000003', isSelf: false };
const cast = [SELF, HARPER, JO];
const resolve = idResolver(cast.map((c) => c.id));

describe('blocksIn', () => {
  it('is nobody in a playthrough without a block', () => {
    expect(blocksIn([{}, { blockedByCharacterId: null }, {}], cast)).toEqual({
      characterIds: [],
      beats: [],
    });
  });

  it('names who blocked the reader, oldest first, with the beats it happened on', () => {
    expect(
      blocksIn(
        [
          {},
          { blockedByCharacterId: JO.id },
          {},
          { blockedByCharacterId: HARPER.id },
          { blockedByCharacterId: JO.id },
        ],
        cast
      )
    ).toEqual({ characterIds: [JO.id, HARPER.id], beats: [2, 4, 5] });
  });

  it('ignores someone no longer in the cast the beat is shown', () => {
    expect(blocksIn([{ blockedByCharacterId: 'gone' }], cast)).toEqual({
      characterIds: [],
      beats: [],
    });
  });
});

describe('writtenFromBlocked', () => {
  const blocked = [HARPER.id];
  const none = { notifications: [] };

  it('is never true with nobody blocked', () => {
    expect(
      writtenFromBlocked({ notifications: [{ senderCharacterId: HARPER.id }] }, [], resolve)
    ).toBe(false);
  });

  it('catches a text or a DM from them, by the handle the model was shown', () => {
    expect(
      writtenFromBlocked(
        {
          notifications: [
            { senderCharacterId: shortId(JO.id) },
            { senderCharacterId: shortId(HARPER.id) },
          ],
        },
        blocked,
        resolve
      )
    ).toBe(true);
    expect(
      writtenFromBlocked({ notifications: [{ senderCharacterId: HARPER.id }] }, blocked, resolve)
    ).toBe(true);
  });

  it('catches an email, money in tab and an invite from them', () => {
    for (const field of [
      'emailFromCharacterId',
      'bankCharacterId',
      'inviteFromCharacterId',
    ] as const) {
      expect(writtenFromBlocked({ ...none, [field]: shortId(HARPER.id) }, blocked, resolve)).toBe(
        true
      );
      expect(writtenFromBlocked({ ...none, [field]: shortId(JO.id) }, blocked, resolve)).toBe(
        false
      );
    }
  });

  it('lets everyone else write, and a plain beat through', () => {
    expect(
      writtenFromBlocked(
        { notifications: [{ senderCharacterId: shortId(JO.id) }], emailFromCharacterId: null },
        blocked,
        resolve
      )
    ).toBe(false);
    expect(writtenFromBlocked({}, blocked, resolve)).toBe(false);
    expect(writtenFromBlocked({ notifications: null }, blocked, resolve)).toBe(false);
    // A half-written text, as a stream has it.
    expect(writtenFromBlocked({ notifications: [undefined, {}] }, blocked, resolve)).toBe(false);
  });
});

describe('blockOf', () => {
  it('is null for nearly every beat', () => {
    expect(blockOf({ blockedByCharacterId: null }, cast, resolve, null)).toBeNull();
    expect(blockOf({}, cast, resolve, null)).toBeNull();
  });

  it('is someone the reader has met, by handle or id', () => {
    expect(blockOf({ blockedByCharacterId: shortId(HARPER.id) }, cast, resolve, null)).toBe(
      HARPER.id
    );
    expect(blockOf({ blockedByCharacterId: `[${shortId(JO.id)}]` }, cast, resolve, null)).toBe(
      JO.id
    );
    expect(blockOf({ blockedByCharacterId: HARPER.id }, cast, resolve, null)).toBe(HARPER.id);
  });

  it('is never the reader, a stranger, or the character another player plays', () => {
    expect(blockOf({ blockedByCharacterId: shortId(SELF.id) }, cast, resolve, null)).toBeNull();
    expect(blockOf({ blockedByCharacterId: 'zzzz' }, cast, resolve, null)).toBeNull();
    expect(
      blockOf({ blockedByCharacterId: shortId(HARPER.id) }, cast, resolve, HARPER.id)
    ).toBeNull();
    // Someone the model knows of but the reader has not met yet.
    expect(blockOf({ blockedByCharacterId: shortId(JO.id) }, [SELF, HARPER], resolve, null)).toBe(
      null
    );
  });
});
