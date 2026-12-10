import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  duets,
  personStandingChanges,
  personStandings,
  persons as personsTable,
  storylineSessions,
  users,
} from '@/db/schema/tables';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { registerFixtures } from '@/lib/ai/fixtures';
import { castPrompt } from '@/lib/ai/prompts/cast.prompt';
import { shortId } from '@/lib/ai/prompts/short-ids';
import { MAIN_CAST_MAX, type CastTier } from '@/lib/life/cast';
import { GenerationFailedError } from '@/lib/utils/errors';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { CAST_MAX_ATTEMPTS, judgeCast } from './cast.service';
import { castsOwed, sweepCastTiers } from './cast.sweep';
import { currentCastsOwed } from './cast.backfill';

/**
 * Cast tiers against a real database and the fake generator: what a judgment
 * records, what it never does (demote, touch the reader, touch the story), the
 * main cast's cap, and which stories the sweep and the backfill pick.
 */
const ADMIN = 'user_cast_admin';
const PLAYER = 'user_cast_player';

let adminId: string;
let playerId: string;
let fake: FakeGenerator;

type Story = {
  storylineId: string;
  sessionId: string;
  /** Person and character ids by name, the reader under 'self'. */
  people: Record<string, { personId: string; characterId: string }>;
};

/**
 * A ready story with the reader and `names` all in its opening beat, and a
 * playthrough of it. Names already met in an earlier story reuse their person,
 * as unit 2's recasting will.
 */
async function story(
  userId: string,
  names: string[],
  reuse: Record<string, string> = {}
): Promise<Story> {
  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const me = await storylines.castCharacter(userId, storyline.id, self.id, {
    role: 'protagonist',
  });
  const people: Story['people'] = { self: { personId: self.id, characterId: me.id } };
  for (const name of names) {
    const personId = reuse[name] ?? (await persons.createPerson(userId, { name })).id;
    const character = await storylines.castCharacter(userId, storyline.id, personId);
    await storylines.relateCharacters(userId, storyline.id, me.id, character.id, {});
    people[name] = { personId, characterId: character.id };
  }
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'Everyone was at the party.',
    participantCharacterIds: Object.values(people).map((p) => p.characterId),
  });
  const session = await sessions.startSession(userId, storyline.id);
  return { storylineId: storyline.id, sessionId: session.id, people };
}

/** Ends a playthrough with its ending written, `daysAgo` days back. */
async function end(sessionId: string, daysAgo = 0) {
  await db
    .update(storylineSessions)
    .set({
      endedAt: sql`now() - make_interval(days => ${daysAgo})`,
      ending: { title: 'the end', summary: 'it ended.', keyChoices: [], peopleMet: [] } as never,
    })
    .where(eq(storylineSessions.id, sessionId));
}

/** The model judges these tiers, by character id. */
function judges(tiers: Record<string, CastTier>) {
  fake.register(castPrompt, () => ({
    cast: Object.entries(tiers).map(([characterId, tier]) => ({
      characterId: shortId(characterId),
      tier,
    })),
  }));
}

async function tierOf(personId: string) {
  const [row] = await db
    .select({ castTier: personsTable.castTier })
    .from(personsTable)
    .where(eq(personsTable.id, personId));
  return row?.castTier ?? null;
}

async function sessionRow(sessionId: string) {
  const [row] = await db
    .select()
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  return row;
}

async function makeUser(clerkId: string, role: 'admin' | 'player') {
  await db.delete(users).where(eq(users.clerkId, clerkId));
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@cast.local`, role })
    .returning({ id: users.id });
  return user.id;
}

beforeAll(async () => {
  adminId = await makeUser(ADMIN, 'admin');
  playerId = await makeUser(PLAYER, 'player');
});

afterAll(async () => {
  await db.delete(users).where(inArray(users.clerkId, [ADMIN, PLAYER]));
});

beforeEach(async () => {
  fake = createFakeGenerator();
  registerFixtures(fake);
  for (const userId of [adminId, playerId]) {
    await db.delete(storylineSessions).where(eq(storylineSessions.userId, userId));
    await db
      .delete(personsTable)
      .where(sql`${personsTable.userId} = ${userId} AND NOT ${personsTable.isSelf}`);
  }
});

describe('judging a story', () => {
  it("records each person's tier from the model, and marks the story judged", async () => {
    const s = await story(adminId, ['Maya', 'Jordan', 'Sam']);
    await end(s.sessionId);
    judges({
      [s.people.Maya.characterId]: 'main',
      [s.people.Jordan.characterId]: 'supporting',
      [s.people.Sam.characterId]: 'extra',
    });

    const judged = await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });

    expect(judged).toEqual({ people: 3, main: 1, steppedDown: 0 });
    expect(await tierOf(s.people.Maya.personId)).toBe('main');
    expect(await tierOf(s.people.Jordan.personId)).toBe('supporting');
    expect(await tierOf(s.people.Sam.personId)).toBe('extra');
    expect((await sessionRow(s.sessionId)).castJudgedAt).not.toBeNull();
  });

  it('never tiers the reader, and ignores ids it was not shown', async () => {
    const s = await story(adminId, ['Maya']);
    const other = await story(adminId, ['Jordan']);
    judges({
      [s.people.self.characterId]: 'main',
      [other.people.Jordan.characterId]: 'main',
      zzzzzz: 'main',
      [s.people.Maya.characterId]: 'supporting',
    });

    await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });

    expect(await tierOf(s.people.self.personId)).toBeNull();
    expect(await tierOf(other.people.Jordan.personId)).toBeNull();
    expect(await tierOf(s.people.Maya.personId)).toBe('supporting');
  });

  it('lifts a judged extra who remembers the reader to supporting', async () => {
    const s = await story(adminId, ['Maya']);
    await db.insert(personStandings).values({
      userId: adminId,
      personId: s.people.Maya.personId,
      closeness: 40,
      trust: 50,
      tension: 25,
      memory: 'you covered for her',
    });
    judges({ [s.people.Maya.characterId]: 'extra' });

    await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });
    expect(await tierOf(s.people.Maya.personId)).toBe('supporting');
  });

  it('lifts someone whose standing moved a lot to supporting', async () => {
    const s = await story(adminId, ['Maya']);
    await db.insert(personStandingChanges).values({
      userId: adminId,
      personId: s.people.Maya.personId,
      source: 'consequence',
      closenessDelta: 6,
      trustDelta: -4,
      tensionDelta: 0,
      closenessAfter: 46,
      trustAfter: 46,
      tensionAfter: 25,
    });
    judges({ [s.people.Maya.characterId]: 'extra' });

    await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });
    expect(await tierOf(s.people.Maya.personId)).toBe('supporting');
  });

  it('never counts drift as involvement', async () => {
    const s = await story(adminId, ['Maya']);
    await db.insert(personStandingChanges).values({
      userId: adminId,
      personId: s.people.Maya.personId,
      source: 'drift',
      closenessDelta: -15,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 31,
      trustAfter: 50,
      tensionAfter: 25,
    });
    judges({ [s.people.Maya.characterId]: 'extra' });

    await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });
    expect(await tierOf(s.people.Maya.personId)).toBe('extra');
  });

  it("makes the other player's character in a story for two main", async () => {
    const s = await story(adminId, ['Riley']);
    await db.insert(duets).values({
      premise: 'cast-test',
      sideAUserId: adminId,
      sideAStorylineId: s.storylineId,
      sideAPartnerCharacterId: s.people.Riley.characterId,
      sideAPartnerIndex: 0,
      sideBPartnerIndex: 0,
      sideAName: 'Blossom',
      sideBName: 'Riley',
    });
    try {
      judges({ [s.people.Riley.characterId]: 'extra' });
      await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });
      expect(await tierOf(s.people.Riley.personId)).toBe('main');
    } finally {
      await db.delete(duets).where(eq(duets.premise, 'cast-test'));
    }
  });

  it('never demotes: main in one story stays main after a story where they were an extra', async () => {
    const first = await story(adminId, ['Maya']);
    judges({ [first.people.Maya.characterId]: 'main' });
    await judgeCast(adminId, first.sessionId, { generator: fake, rollout: 'admins' });

    const second = await story(adminId, ['Maya'], { Maya: first.people.Maya.personId });
    judges({ [second.people.Maya.characterId]: 'extra' });
    await judgeCast(adminId, second.sessionId, { generator: fake, rollout: 'admins' });

    expect(await tierOf(first.people.Maya.personId)).toBe('main');
  });

  it(`keeps the main cast at ${MAIN_CAST_MAX}: the least recently seen steps down`, async () => {
    const names = ['A', 'B', 'C', 'D', 'E'];
    const first = await story(adminId, names);
    judges(Object.fromEntries(names.map((n) => [first.people[n].characterId, 'main' as const])));
    await judgeCast(adminId, first.sessionId, { generator: fake, rollout: 'admins' });

    // A and C come back in a newer story; B, D and E don't. F joins as main.
    const reuse = { A: first.people.A.personId, C: first.people.C.personId };
    const second = await story(adminId, ['A', 'C', 'F'], reuse);
    // B was seen least recently of those not in the newer story.
    await db.execute(
      sql`UPDATE characters SET created_at = now() - interval '3 days' WHERE id = ${first.people.B.characterId}`
    );
    judges({
      [second.people.A.characterId]: 'main',
      [second.people.C.characterId]: 'main',
      [second.people.F.characterId]: 'main',
    });

    const judged = await judgeCast(adminId, second.sessionId, {
      generator: fake,
      rollout: 'admins',
    });

    expect(judged).toMatchObject({ main: MAIN_CAST_MAX, steppedDown: 1 });
    expect(await tierOf(first.people.B.personId)).toBe('supporting');
    for (const id of [
      first.people.A.personId,
      first.people.C.personId,
      first.people.D.personId,
      first.people.E.personId,
      second.people.F.personId,
    ]) {
      expect(await tierOf(id)).toBe('main');
    }
  });

  it('judges a story once: a second call asks the model nothing', async () => {
    const s = await story(adminId, ['Maya']);
    await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });
    const calls = fake.foregroundCalls.length;

    expect(
      await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' })
    ).toBeNull();
    expect(fake.foregroundCalls.length).toBe(calls);
  });

  it('judges nobody LIFE_STATE does not cover', async () => {
    const s = await story(playerId, ['Maya']);
    expect(
      await judgeCast(playerId, s.sessionId, { generator: fake, rollout: 'admins' })
    ).toBeNull();
    expect(fake.foregroundCalls.length).toBe(0);
    expect((await sessionRow(s.sessionId)).castAttempts).toBe(0);
  });
});

describe('when judging fails', () => {
  it('counts the attempt, leaves the story and its ending alone, and logs no story text', async () => {
    const s = await story(adminId, ['Maya']);
    await end(s.sessionId);
    const before = await sessionRow(s.sessionId);
    fake.register(castPrompt, () => {
      throw new GenerationFailedError('the cast call failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(
      judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' })
    ).rejects.toThrow();

    const after = await sessionRow(s.sessionId);
    expect(after.castAttempts).toBe(1);
    expect(after.castJudgedAt).toBeNull();
    expect(after.ending).toEqual(before.ending);
    expect(after.endedAt).toEqual(before.endedAt);
    expect(await tierOf(s.people.Maya.personId)).toBeNull();

    const logged = warn.mock.calls.map((args) => String(args[0])).join('\n');
    expect(logged).toContain('"event":"cast_judge_failed"');
    expect(logged).not.toContain('Maya');
    warn.mockRestore();
  });

  it(`is tried again once the lease is over, up to ${CAST_MAX_ATTEMPTS} attempts`, async () => {
    const s = await story(adminId, ['Maya']);
    fake.register(castPrompt, () => {
      throw new GenerationFailedError('the cast call failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const expire = () =>
      db
        .update(storylineSessions)
        .set({ castAttemptedAt: sql`now() - interval '1 hour'` })
        .where(eq(storylineSessions.id, s.sessionId));

    // Within the lease, a second caller starts nothing.
    await expect(
      judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' })
    ).rejects.toThrow();
    expect(
      await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' })
    ).toBeNull();

    for (let i = 1; i < CAST_MAX_ATTEMPTS; i += 1) {
      await expire();
      await expect(
        judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' })
      ).rejects.toThrow();
    }
    await expire();
    expect(
      await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' })
    ).toBeNull();
    expect((await sessionRow(s.sessionId)).castAttempts).toBe(CAST_MAX_ATTEMPTS);
    warn.mockRestore();
  });
});

describe('the sweep', () => {
  const ours = (owed: { sessionId: string }[], ids: string[]) =>
    owed.map((o) => o.sessionId).filter((id) => ids.includes(id));

  it('picks ended stories with an ending, within the window, for covered players', async () => {
    const recent = await story(adminId, ['Maya']);
    await end(recent.sessionId, 1);
    const old = await story(adminId, ['Jordan']);
    await end(old.sessionId, 8);
    const going = await story(adminId, ['Sam']);
    const players = await story(playerId, ['Riley']);
    await end(players.sessionId, 1);
    const all = [recent, old, going, players].map((s) => s.sessionId);

    expect(ours(await castsOwed(1000, 'admins'), all)).toEqual([recent.sessionId]);
    expect(ours(await castsOwed(1000, 'on'), all).sort()).toEqual(
      [recent.sessionId, players.sessionId].sort()
    );
    expect(await castsOwed(1000, 'off')).toEqual([]);
  });

  it('judges what it picks', async () => {
    const s = await story(adminId, ['Maya']);
    await end(s.sessionId, 1);
    const result = await sweepCastTiers({ generator: fake, limit: 1000, rollout: 'admins' });
    expect(result.castsJudged).toBeGreaterThanOrEqual(1);
    expect((await sessionRow(s.sessionId)).castJudgedAt).not.toBeNull();
    expect(await tierOf(s.people.Maya.personId)).toBe('main');
  });
});

describe('the backfill', () => {
  it("picks each covered player's latest story, ended or not, unless it is judged", async () => {
    const older = await story(adminId, ['Maya']);
    const latest = await story(adminId, ['Jordan']);
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: sql`now() - interval '2 days'` })
      .where(eq(storylineSessions.id, older.sessionId));
    const players = await story(playerId, ['Riley']);
    const ids = [older.sessionId, latest.sessionId, players.sessionId];
    const ours = async (rollout: 'admins' | 'on') =>
      (await currentCastsOwed(rollout)).map((o) => o.sessionId).filter((id) => ids.includes(id));

    expect(await ours('admins')).toEqual([latest.sessionId]);
    expect((await ours('on')).sort()).toEqual([latest.sessionId, players.sessionId].sort());

    await judgeCast(adminId, latest.sessionId, { generator: fake, rollout: 'admins' });
    // Judged: nothing owed, and the older story is not judged in its place.
    expect(await ours('admins')).toEqual([]);
  });
});

describe('people the model leaves out', () => {
  it('still get the floor their record allows', async () => {
    const s = await story(adminId, ['Maya', 'Jordan']);
    await db.insert(personStandings).values({
      userId: adminId,
      personId: s.people.Jordan.personId,
      closeness: 40,
      trust: 50,
      tension: 25,
      memory: 'you lied to him about the party',
    });
    judges({ [s.people.Maya.characterId]: 'main' });

    await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });

    expect(await tierOf(s.people.Maya.personId)).toBe('main');
    expect(await tierOf(s.people.Jordan.personId)).toBe('supporting');
  });

  it('and stay unjudged when their record allows nothing', async () => {
    const s = await story(adminId, ['Maya', 'Sam']);
    judges({ [s.people.Maya.characterId]: 'main' });
    await judgeCast(adminId, s.sessionId, { generator: fake, rollout: 'admins' });
    expect(await tierOf(s.people.Sam.personId)).toBeNull();
  });
});

describe('the main cast with several stories for two', () => {
  it('follows the newest stories: a newer solo main stays main over older duet partners', async () => {
    const names = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'];
    const first = await story(adminId, names);
    // Each a story for two's other player, P0 cast longest ago.
    for (const [i, name] of names.entries()) {
      await db.insert(duets).values({
        premise: `cast-test-${i}`,
        sideAUserId: adminId,
        sideAStorylineId: first.storylineId,
        sideAPartnerCharacterId: first.people[name].characterId,
        sideAPartnerIndex: 0,
        sideBPartnerIndex: 0,
        sideAName: 'Blossom',
        sideBName: name,
      });
      await db.execute(
        sql`UPDATE characters SET created_at = now() - make_interval(days => ${10 - i}) WHERE id = ${first.people[name].characterId}`
      );
    }
    try {
      await judgeCast(adminId, first.sessionId, { generator: fake, rollout: 'admins' });
      const second = await story(adminId, ['Solo']);
      judges({ [second.people.Solo.characterId]: 'main' });
      await judgeCast(adminId, second.sessionId, { generator: fake, rollout: 'admins' });

      expect(await tierOf(second.people.Solo.personId)).toBe('main');
      expect(await tierOf(first.people.P0.personId)).toBe('supporting');
      expect(await tierOf(first.people.P1.personId)).toBe('supporting');
      for (const name of ['P2', 'P3', 'P4', 'P5']) {
        expect(await tierOf(first.people[name].personId)).toBe('main');
      }
    } finally {
      await db.delete(duets).where(sql`${duets.premise} LIKE 'cast-test-%'`);
    }
  });
});

describe('a story backfilled while it was going', () => {
  const expireLease = (sessionId: string) =>
    db
      .update(storylineSessions)
      .set({ castAttemptedAt: sql`now() - interval '1 hour'` })
      .where(eq(storylineSessions.id, sessionId));

  it('is judged again by the sweep once it ends, seeing the whole story', async () => {
    const s = await story(adminId, ['Maya', 'Jordan']);
    judges({ [s.people.Maya.characterId]: 'supporting' });
    await judgeCast(adminId, s.sessionId, {
      generator: fake,
      trigger: 'backfill',
      rollout: 'admins',
    });
    const backfilled = await sessionRow(s.sessionId);
    expect(backfilled.castJudgedAt).not.toBeNull();
    expect(backfilled.castAttempts).toBe(0);

    await end(s.sessionId);
    await expireLease(s.sessionId);
    expect((await castsOwed(1000, 'admins')).map((o) => o.sessionId)).toContain(s.sessionId);

    judges({
      [s.people.Maya.characterId]: 'main',
      [s.people.Jordan.characterId]: 'supporting',
    });
    await sweepCastTiers({ generator: fake, limit: 1000, rollout: 'admins' });

    const ended = await sessionRow(s.sessionId);
    expect(ended.castJudgedAt!.getTime()).toBeGreaterThanOrEqual(ended.endedAt!.getTime());
    expect(ended.castAttempts).toBe(1);
    expect(await tierOf(s.people.Maya.personId)).toBe('main');
    expect(await tierOf(s.people.Jordan.personId)).toBe('supporting');
    expect((await castsOwed(1000, 'admins')).map((o) => o.sessionId)).not.toContain(s.sessionId);
  });

  it("doesn't use up the end-of-story attempts when it fails", async () => {
    const s = await story(adminId, ['Maya']);
    fake.register(castPrompt, () => {
      throw new GenerationFailedError('the cast call failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < CAST_MAX_ATTEMPTS + 1; i += 1) {
      await expect(
        judgeCast(adminId, s.sessionId, { generator: fake, trigger: 'backfill', rollout: 'admins' })
      ).rejects.toThrow();
      await expireLease(s.sessionId);
    }
    warn.mockRestore();
    expect((await sessionRow(s.sessionId)).castAttempts).toBe(0);

    await end(s.sessionId);
    judges({ [s.people.Maya.characterId]: 'main' });
    await sweepCastTiers({ generator: fake, limit: 1000, rollout: 'admins' });
    expect(await tierOf(s.people.Maya.personId)).toBe('main');
  });
});
