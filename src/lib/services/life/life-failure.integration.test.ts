import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '@/index';
import { events, users } from '@/db/schema/tables';
import { createFakeGenerator } from '@/lib/ai';
import { registerFixtures, NOTHING_ABOUT_THE_READER } from '@/lib/ai/fixtures';
import { lifeConsequencePrompt } from '@/lib/ai/prompts/consequence.prompt';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { commitChoice, generateConsequences, generateTurn } from '../generation/turns.service';

/**
 * The promise life state makes to every story today: whatever goes wrong
 * recording how people see the player, the story's own consequences land, and
 * the decision is settled once. Here the writer fails every time.
 */
vi.mock('./life.service', async (original) => ({
  ...(await original<typeof import('./life.service')>()),
  recordStandings: vi.fn(async () => {
    throw Object.assign(new Error('boom'), { code: 'TEST_FAILURE' });
  }),
}));

const CLERK = 'user_life_failure';
let userId: string;
let storylineId: string;

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
  const [user] = await db
    .insert(users)
    .values({ clerkId: CLERK, email: 'failure@life.local', role: 'admin' })
    .returning({ id: users.id });
  userId = user.id;
  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  storylineId = storyline.id;
  await storylines.markStatus(userId, storylineId, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const a = await storylines.castCharacter(userId, storylineId, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storylineId, maya.id);
  await storylines.relateCharacters(userId, storylineId, a.id, b.id, {});
  await timeline.appendEvent(userId, storylineId, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
  });
});

afterAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
});

describe('when recording life state fails', () => {
  it("still settles the story's consequences, once, and says so in the log", async () => {
    const fake = createFakeGenerator();
    registerFixtures(fake);
    fake.register(lifeConsequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'She heard it',
          description: 'Maya read it and did not answer.',
          stakes: null,
          participantCharacterIds: [],
          actorCharacterId: null,
        },
      ],
      contextEntries: [],
      relationshipStates: [],
      standing: [],
    }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const session = await sessions.startSession(userId, storylineId);
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    const settled = await generateConsequences(userId, turn.id, { generator: fake });
    expect(settled.events).toBe(1);
    const beats = await db.select().from(events).where(eq(events.triggeredByTurnId, turn.id));
    expect(beats).toHaveLength(1);

    const logged = warn.mock.calls.map((args) => String(args[0]));
    expect(logged.some((line) => line.includes('"event":"life_state_failed"'))).toBe(true);
    // Ids and codes only: no story text in the log.
    expect(logged.join('\n')).not.toContain('Maya');

    // Not asked again: the decision is settled.
    const calls = fake.foregroundCalls.length;
    await generateConsequences(userId, turn.id, { generator: fake });
    expect(fake.foregroundCalls.length).toBe(calls);
    warn.mockRestore();
  });
});
