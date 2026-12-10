import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '@/index';
import { personFacts, personStandings, storylineSessions, users } from '@/db/schema/tables';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { registerFixtures } from '@/lib/ai/fixtures';
import { shortId } from '@/lib/ai/prompts/short-ids';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { generateTurn } from '../generation/turns.service';
import * as life from './life.service';

/**
 * The beat writer plays people as they stand with the player: for a player
 * life state covers, every person the player has already affected comes with
 * how they feel, what they remember and what they know. Reading it never costs
 * a beat. Against the fake generator and a real database.
 */
vi.mock('./life.service', async (original) => {
  const actual = await original<typeof import('./life.service')>();
  return { ...actual, recordedStandingsIn: vi.fn(actual.recordedStandingsIn) };
});

const ADMIN = 'user_writer_admin';
const PLAYER = 'user_writer_player';

type Account = {
  userId: string;
  storylineId: string;
  mayaPersonId: string;
  mayaCharacterId: string;
  /** Cast in the story, but in no beat the reader has reached: not met yet. */
  jordanPersonId: string;
  jordanCharacterId: string;
};
let admin: Account;
let player: Account;
let fake: FakeGenerator;

async function makeAccount(clerkId: string, role: 'admin' | 'player'): Promise<Account> {
  await db.delete(users).where(eq(users.clerkId, clerkId));
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@life.local`, role })
    .returning({ id: users.id });
  const userId = user.id;

  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  await persons.linkPersons(userId, self.id, maya.id, 'ex');
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  await storylines.relateCharacters(userId, storyline.id, a.id, b.id, { closeness: 'was close' });
  const jordan = await persons.createPerson(userId, { name: 'Jordan' });
  const c = await storylines.castCharacter(userId, storyline.id, jordan.id);
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
  });
  return {
    userId,
    storylineId: storyline.id,
    mayaPersonId: maya.id,
    mayaCharacterId: b.id,
    jordanPersonId: jordan.id,
    jordanCharacterId: c.id,
  };
}

/** Maya, as a player who has already hurt her would have left her. */
async function recordMaya(account: Account, memory = 'you covered for her with her mom') {
  await db.insert(personStandings).values({
    userId: account.userId,
    personId: account.mayaPersonId,
    closeness: 72,
    trust: 31,
    tension: 58,
    line: 'still a bit hurt about the party',
    memory,
  });
  await db.insert(personFacts).values({
    userId: account.userId,
    personId: account.mayaPersonId,
    source: 'consequence',
    content: 'you read her texts',
  });
}

async function firstBeat(account: Account, deps: Parameters<typeof generateTurn>[2] = {}) {
  const session = await sessions.startSession(account.userId, account.storylineId);
  const turn = await generateTurn(account.userId, session.id, { generator: fake, ...deps });
  return { session, turn, call: fake.foregroundCalls.at(-1)! };
}

beforeAll(async () => {
  admin = await makeAccount(ADMIN, 'admin');
  player = await makeAccount(PLAYER, 'player');
});

afterAll(async () => {
  await db.delete(users).where(eq(users.clerkId, ADMIN));
  await db.delete(users).where(eq(users.clerkId, PLAYER));
});

beforeEach(async () => {
  fake = createFakeGenerator();
  registerFixtures(fake);
  for (const account of [admin, player]) {
    await db.delete(storylineSessions).where(eq(storylineSessions.userId, account.userId));
    await db.delete(personStandings).where(eq(personStandings.userId, account.userId));
    await db.delete(personFacts).where(eq(personFacts.userId, account.userId));
  }
});

const SECTION = '## How they see the reader';

describe('the beat writer with life state', () => {
  it('plays someone the player has affected as they stand, in words', async () => {
    await recordMaya(admin);
    const { turn, call } = await firstBeat(admin);

    expect(turn.id).toBeTruthy();
    // The one turn prompt: its name and system prompt never change with life state.
    expect(call.promptName).toBe('turn.generate');
    expect(call.prompt).toContain(SECTION);
    expect(call.prompt).toContain(
      `- ${shortId(admin.mayaCharacterId)} (Maya): closeness high, trust low, tension middling`
    );
    expect(call.prompt).toContain('now: still a bit hurt about the party');
    expect(call.prompt).toContain('remembers: you covered for her with her mom');
    expect(call.prompt).toContain('knows: you read her texts');
    expect(call.prompt).not.toMatch(/\b(72|31|58)\b/);
  });

  it('writes the usual beat while the player has affected nobody yet', async () => {
    const { call } = await firstBeat(admin);
    expect(call.prompt).not.toContain(SECTION);
  });

  it('writes the usual beat for a player life state does not cover, without reading it', async () => {
    await recordMaya(player);
    vi.mocked(life.recordedStandingsIn).mockClear();
    const { call } = await firstBeat(player);
    expect(call.prompt).not.toContain(SECTION);
    expect(life.recordedStandingsIn).not.toHaveBeenCalled();
  });

  it('streams a beat written with standings like any other', async () => {
    await recordMaya(admin);
    const drafts: unknown[] = [];
    const { turn, call } = await firstBeat(admin, { onDraft: (draft) => drafts.push(draft) });
    expect(call.prompt).toContain(SECTION);
    expect(drafts.length).toBeGreaterThan(0);
    expect(turn.choices.length).toBeGreaterThanOrEqual(2);
  });

  it('never shows someone the reader has not met, even with a standing recorded', async () => {
    await db.insert(personStandings).values({
      userId: admin.userId,
      personId: admin.jordanPersonId,
      closeness: 20,
      trust: 20,
      tension: 80,
      line: 'furious with you',
      memory: 'you told everyone',
    });
    const { call } = await firstBeat(admin);
    expect(call.prompt).not.toContain(SECTION);
    expect(call.prompt).not.toContain(shortId(admin.jordanCharacterId));
    expect(call.prompt).not.toContain('furious with you');
  });

  it("drops a met person's words that name someone not met yet, and keeps the rest", async () => {
    await recordMaya(admin, 'you lied to jordan about the party');
    await db.insert(personFacts).values({
      userId: admin.userId,
      personId: admin.mayaPersonId,
      source: 'consequence',
      content: "you know Jordan's secret",
    });
    const { call } = await firstBeat(admin);
    expect(call.prompt).toContain(SECTION);
    expect(call.prompt).toContain('now: still a bit hurt about the party');
    expect(call.prompt).toContain('knows: you read her texts');
    expect(call.prompt).not.toMatch(/jordan/i);
  });

  it('still writes the beat when life state cannot be read, and logs only the code', async () => {
    await recordMaya(admin);
    // Drizzle wraps a Postgres error: its code is on the cause.
    vi.mocked(life.recordedStandingsIn).mockRejectedValueOnce(
      new Error('Failed query: Maya', { cause: { code: '40P01' } })
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { session, turn, call } = await firstBeat(admin);
      expect(turn.id).toBeTruthy();
      expect(call.prompt).not.toContain(SECTION);

      const logged = warn.mock.calls.map((args) => String(args[0]));
      const line = logged.find((l) => l.includes('"event":"life_state_failed"'));
      expect(line).toBeDefined();
      expect(JSON.parse(line!)).toEqual({
        event: 'life_state_failed',
        stage: 'turn',
        sessionId: session.id,
        as: '40P01',
      });
      expect(logged.join('\n')).not.toContain('Maya');
    } finally {
      warn.mockRestore();
    }
  });
});
