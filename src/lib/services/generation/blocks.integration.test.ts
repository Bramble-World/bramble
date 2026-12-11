import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '@/index';
import {
  storylines as storylinesTable,
  storylineSessions,
  storyTurns,
  users,
} from '@/db/schema/tables';
import { GenerationUnusableError } from '@/lib/utils/errors';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { FIXTURE_TEXTING, registerFixtures } from '@/lib/ai/fixtures';
import { turnPrompt, type TurnOutput, type TurnVars } from '@/lib/ai/prompts/turn.prompt';
import { shortId } from '@/lib/ai/prompts/short-ids';
import * as sessionReader from '../sessions/sessions.reader';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { advanceSession, commitChoice } from './turns.service';

/**
 * Blocked (blocks.ts), against a real database and the fake model: a beat
 * that says someone blocks the reader records it on the beat; every later
 * beat is told who, and one that has them send anything is asked for again
 * and then refused; and the story may then end before its closing window
 * (story-phase.ts), which it never may without a block.
 */
const CLERK = 'user_blocks_owner';
let userId: string;
let storylineId: string;
let self: string;
let maya: string;
let jo: string;
let fake: FakeGenerator;

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
  const [user] = await db
    .insert(users)
    .values({ clerkId: CLERK, email: 'owner@blocks.local' })
    .returning({ id: users.id });
  userId = user.id;

  const storyline = await storylines.createStoryline(userId, {
    title: 'The group project',
    sourceSurface: 'imessage',
    tone: 'messy',
  });
  storylineId = storyline.id;
  await storylines.markStatus(userId, storylineId, 'ready');
  // A story with a window (16 to 24), so only a block can end it early.
  await db
    .update(storylinesTable)
    .set({ targetBeats: 20 })
    .where(eq(storylinesTable.id, storylineId));

  const you = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  // Each with a way of texting, so no beat owes anyone a profile.
  const mayaPerson = await persons.createPerson(userId, {
    name: 'Maya',
    voiceProfile: { texting: FIXTURE_TEXTING[2] },
  });
  const joPerson = await persons.createPerson(userId, {
    name: 'Jo',
    voiceProfile: { texting: FIXTURE_TEXTING[1] },
  });
  self = (await storylines.castCharacter(userId, storylineId, you.id, { role: 'protagonist' })).id;
  maya = (await storylines.castCharacter(userId, storylineId, mayaPerson.id)).id;
  jo = (await storylines.castCharacter(userId, storylineId, joPerson.id)).id;

  await storylines.relateCharacters(userId, storylineId, self, maya, { closeness: 'close' });

  await timeline.appendEvent(userId, storylineId, {
    origin: 'extracted',
    title: 'The group chat',
    description: 'The three of them were put on one project.',
    participantCharacterIds: [self, maya, jo],
  });
});

afterAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
});

beforeEach(async () => {
  fake = createFakeGenerator();
  registerFixtures(fake);
  await db.delete(storylineSessions).where(eq(storylineSessions.userId, userId));
});

/** A beat of texts from `from`, in which `blocks` (a handle, or null) blocks the reader. */
const textsFrom = (from: string, blocks: string | null): TurnOutput => ({
  isEnding: false,
  headline: 'Your phone lights up.',
  surfaceKind: 'imessage_notifications',
  clockTime: '1:47',
  dateLabel: null,
  notifications: [{ senderCharacterId: shortId(from), text: 'ok. wow' }],
  narrative: 'You watch the screen.',
  replyLater: 'none',
  blockedByCharacterId: blocks,
  choices: [
    { label: 'Tell Jo first', description: null, reply: null },
    { label: 'Post about it', description: 'Everyone will see.', reply: null },
  ],
});

/** A generator whose beats are `write`'s, with everything else the usual fixtures. */
function writing(write: (vars: TurnVars) => TurnOutput): FakeGenerator {
  const generator = createFakeGenerator();
  registerFixtures(generator);
  generator.register(turnPrompt, ({ vars }) => write(vars));
  return generator;
}

/** Writes one beat with `generator` and answers it. */
async function play(sessionId: string, generator: FakeGenerator = fake) {
  const turn = await advanceSession(userId, sessionId, { generator });
  if (!turn.isEnding) await commitChoice(userId, turn.id, turn.choices[0].id);
  return turn;
}

async function blockedOn(sessionId: string) {
  const rows = await db
    .select({ by: storyTurns.blockedByCharacterId, isEnding: storyTurns.isEnding })
    .from(storyTurns)
    .where(eq(storyTurns.sessionId, sessionId))
    .orderBy(storyTurns.turnOrder);
  return rows;
}

const turnCalls = (generator: FakeGenerator) =>
  generator.foregroundCalls.filter((call) => call.promptName === 'turn.generate');

describe('someone blocking the reader', () => {
  it('is recorded on the beat, and told to every beat after it', async () => {
    const session = await sessions.startSession(userId, storylineId);
    await play(
      session.id,
      writing(() => textsFrom(maya, shortId(maya)))
    );
    expect(await blockedOn(session.id)).toEqual([{ by: maya, isEnding: false }]);

    // The next beat's writer is told, in the user section, and Maya sends nothing.
    const next = await play(session.id);
    const call = turnCalls(fake).at(-1)!;
    expect((call.vars as TurnVars).blockedBy).toEqual([maya]);
    expect(call.prompt).toContain('## Blocked you');
    expect(call.prompt).toContain(`Maya [${shortId(maya)}] blocked the reader`);
    for (const surface of next.surfaces) {
      expect(JSON.stringify(surface)).not.toContain('Maya');
    }
    // Only the beat it happened on carries it.
    expect((await blockedOn(session.id)).map((row) => row.by)).toEqual([maya, null]);
  });

  it('is never told to a playthrough without one', async () => {
    const session = await sessions.startSession(userId, storylineId);
    await play(session.id);
    await play(session.id);
    for (const call of turnCalls(fake)) {
      expect((call.vars as TurnVars).blockedBy).toBeUndefined();
      expect((call.vars as TurnVars).mayEndEarly).toBeUndefined();
      expect(call.prompt).not.toContain('## Blocked you');
    }
  });

  it('refuses a later beat that has them text anyway, after asking once more', async () => {
    const session = await sessions.startSession(userId, storylineId);
    await play(
      session.id,
      writing(() => textsFrom(maya, shortId(maya)))
    );

    const stubborn = writing(() => textsFrom(maya, null));
    await expect(
      advanceSession(userId, session.id, { generator: stubborn })
    ).rejects.toBeInstanceOf(GenerationUnusableError);
    expect(turnCalls(stubborn)).toHaveLength(2);
    expect(await sessionReader.getOpenTurn(db, session.id)).toBeNull();

    // Asked again, a beat from someone else is kept.
    let calls = 0;
    const second = writing(() => {
      calls += 1;
      return textsFrom(calls === 1 ? maya : jo, null);
    });
    const turn = await advanceSession(userId, session.id, { generator: second });
    expect(turnCalls(second)).toHaveLength(2);
    expect(JSON.stringify(turn.surfaces)).toContain('Jo');
    expect(JSON.stringify(turn.surfaces)).not.toContain('Maya');
  });

  it('is only ever someone else the reader has met', async () => {
    const session = await sessions.startSession(userId, storylineId);
    await play(
      session.id,
      writing(() => textsFrom(maya, shortId(self)))
    );
    await play(
      session.id,
      writing(() => textsFrom(maya, 'nobody'))
    );
    expect((await blockedOn(session.id)).map((row) => row.by)).toEqual([null, null]);
  });
});

describe('a story whose central relationship is burned', () => {
  it('may end before its closing window, once the fallout has had its beats', async () => {
    const session = await sessions.startSession(userId, storylineId);
    // Blocked on the first beat. The fake ends a story as soon as it may.
    await play(
      session.id,
      writing(() => textsFrom(maya, shortId(maya)))
    );
    for (let beat = 2; beat <= 5; beat += 1) {
      const turn = await play(session.id);
      expect(turn.isEnding).toBe(false);
      expect((turnCalls(fake).at(-1)!.vars as TurnVars).mayEndEarly).toBeUndefined();
    }
    const ending = await play(session.id);
    expect(ending.isEnding).toBe(true);
    expect(ending.choices).toEqual([]);
    const call = turnCalls(fake).at(-1)!;
    expect((call.vars as TurnVars).phase).toBe('open');
    expect((call.vars as TurnVars).mayEndEarly).toBe(true);
    expect(call.prompt).toContain('the story may end early');
    expect((await sessions.getSession(userId, session.id)).endedAt).not.toBeNull();
    expect((await blockedOn(session.id)).at(-1)).toEqual({ by: null, isEnding: true });
  });

  it('never ends that early without a block', async () => {
    const session = await sessions.startSession(userId, storylineId);
    for (let beat = 1; beat <= 7; beat += 1) {
      expect((await play(session.id)).isEnding).toBe(false);
    }
    // And an ending written anyway is refused, as it always was.
    const eager = writing(() => ({ ...textsFrom(jo, null), isEnding: true, choices: [] }));
    await expect(advanceSession(userId, session.id, { generator: eager })).rejects.toBeInstanceOf(
      GenerationUnusableError
    );
  });
});
