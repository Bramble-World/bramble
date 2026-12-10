import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  events,
  personFacts,
  personStandingChanges,
  personStandings,
  persons as personsTable,
  storylineSessions,
  storyTurns,
  storyTemplates,
  storylines as storylinesTable,
  users,
} from '@/db/schema/tables';
import { createFakeGenerator, FakeGenerator, type Generator } from '@/lib/ai';
import { registerFixtures } from '@/lib/ai/fixtures';
import { shortId } from '@/lib/ai/prompts/short-ids';
import {
  standingsBackfillPrompt,
  type StandingsBackfillOutput,
} from '@/lib/ai/prompts/standings-backfill.prompt';
import { backfillStepLimit, baselineFor, MAX_BACKFILL_STEP, MAX_STEP } from '@/lib/life/standing';
import { GenerationFailedError } from '@/lib/utils/errors';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { commitChoice, generateTurn } from '../generation/turns.service';
import { createGuest } from '../guests/guests.service';
import {
  backfillCurrentStandings,
  backfillStandings,
  standingsBackfillOwed,
} from './standings.backfill';

/**
 * The standings backfill against a real database and the fake generator: who
 * it reads, what it records and what it never touches (a standing already
 * recorded, another player's people, the story itself), that it runs once, and
 * that a failure leaves nothing behind.
 */
const ADMIN = 'user_backfill_admin';
const PLAYER = 'user_backfill_player';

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
 * A ready story with the reader and `met` in its opening beat, `unmet` cast but
 * in no beat yet, and a playthrough with `answered` choices made. Each person
 * is linked to the reader as `relationships` says.
 */
async function story(
  userId: string,
  met: string[],
  {
    answered = 2,
    unmet = [],
    relationships = {},
    origin = 'chatgpt',
    reuse = {},
  }: {
    answered?: number;
    unmet?: string[];
    relationships?: Record<string, string>;
    /** Where the story came from: a ChatGPT story by default, null for none (the first story, an import). */
    origin?: 'chatgpt' | 'seed' | 'reddit' | 'duet' | null;
    /** People from an earlier story, by name, cast again with the same person. */
    reuse?: Record<string, string>;
  } = {}
): Promise<Story> {
  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  if (origin) {
    const [template] = await db
      .insert(storyTemplates)
      .values({ origin, userId, status: 'ready' })
      .returning({ id: storyTemplates.id });
    await db
      .update(storylinesTable)
      .set({ templateId: template.id })
      .where(eq(storylinesTable.id, storyline.id));
  }
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const me = await storylines.castCharacter(userId, storyline.id, self.id, {
    role: 'protagonist',
  });
  const people: Story['people'] = { self: { personId: self.id, characterId: me.id } };
  for (const name of [...met, ...unmet]) {
    const person = reuse[name] ? { id: reuse[name] } : await persons.createPerson(userId, { name });
    if (relationships[name] && !reuse[name])
      await persons.linkPersons(userId, self.id, person.id, relationships[name]);
    const character = await storylines.castCharacter(userId, storyline.id, person.id);
    await storylines.relateCharacters(userId, storyline.id, me.id, character.id, {});
    people[name] = { personId: person.id, characterId: character.id };
  }
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'Everyone was at the party.',
    participantCharacterIds: [me.id, ...met.map((name) => people[name].characterId)],
  });
  const session = await sessions.startSession(userId, storyline.id);
  for (let i = 0; i < answered; i += 1) {
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);
  }
  // Their consequences settled before life state covered the player.
  await db
    .update(storyTurns)
    .set({ consequencesGeneratedAt: sql`now() - interval '3 hours'` })
    .where(
      and(eq(storyTurns.sessionId, session.id), sql`${storyTurns.selectedChoiceId} IS NOT NULL`)
    );
  return { storylineId: storyline.id, sessionId: session.id, people };
}

/** The cutoff a test runs with: just ahead, so every choice settled in it is before. */
function cut() {
  return new Date(Date.now() + 60_000);
}

type Answer = Partial<StandingsBackfillOutput['people'][number]> & { characterId: string };

/** The model answers with these people, by character id. */
function answers(people: Answer[]) {
  fake.register(standingsBackfillPrompt, () => ({
    people: people.map((p) => ({
      closeness: null,
      trust: null,
      tension: null,
      line: null,
      memory: null,
      facts: [],
      ...p,
      characterId: shortId(p.characterId),
    })),
  }));
}

function backfillCalls() {
  return fake.foregroundCalls.filter((c) => c.promptName === standingsBackfillPrompt.name);
}

async function standingOf(personId: string) {
  const [row] = await db
    .select()
    .from(personStandings)
    .where(eq(personStandings.personId, personId));
  return row;
}

async function changesOf(personId: string) {
  return db
    .select()
    .from(personStandingChanges)
    .where(eq(personStandingChanges.personId, personId));
}

async function factsOf(personId: string) {
  return db.select().from(personFacts).where(eq(personFacts.personId, personId));
}

async function sessionRow(sessionId: string) {
  const [row] = await db
    .select()
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  return row;
}

async function lifeRows(userId: string) {
  const [standings, changes, facts] = await Promise.all([
    db.select().from(personStandings).where(eq(personStandings.userId, userId)),
    db.select().from(personStandingChanges).where(eq(personStandingChanges.userId, userId)),
    db.select().from(personFacts).where(eq(personFacts.userId, userId)),
  ]);
  return { standings, changes, facts };
}

async function makeUser(clerkId: string, role: 'admin' | 'player') {
  await db.delete(users).where(eq(users.clerkId, clerkId));
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@backfill.local`, role })
    .returning({ id: users.id });
  return user.id;
}

/** Owed stories of this file's players only: the database is shared with other suites. */
async function owedHere(rollout: 'admins' | 'on' | 'off', userIds = [adminId, playerId]) {
  return (await standingsBackfillOwed(cut(), rollout)).filter((s) => userIds.includes(s.userId));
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
    await db.delete(personStandings).where(eq(personStandings.userId, userId));
    await db.delete(personStandingChanges).where(eq(personStandingChanges.userId, userId));
    await db.delete(personFacts).where(eq(personFacts.userId, userId));
    await db
      .delete(personsTable)
      .where(sql`${personsTable.userId} = ${userId} AND NOT ${personsTable.isSelf}`);
  }
});

describe('backfilling a story', () => {
  it('starts the people it reached from their baseline, as a backfill, and marks the story', async () => {
    const s = await story(adminId, ['Maya', 'Jordan'], { relationships: { Maya: 'ex' } });
    answers([
      {
        characterId: s.people.Maya.characterId,
        closeness: 6,
        trust: -4,
        tension: 8,
        line: 'still a bit hurt about the party',
        memory: 'you left without saying goodbye',
        facts: ['Knows you still have her key.', 'you lied about the party'],
      },
    ]);

    const result = await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(result).toEqual({ people: 2, recorded: 1 });
    const ex = baselineFor('ex');
    expect(await standingOf(s.people.Maya.personId)).toMatchObject({
      userId: adminId,
      closeness: ex.closeness + 6,
      trust: ex.trust - 4,
      tension: ex.tension + 8,
      line: 'still a bit hurt about the party',
      memory: 'you left without saying goodbye',
    });
    const [change] = await changesOf(s.people.Maya.personId);
    expect(change).toMatchObject({
      source: 'backfill',
      turnId: null,
      storylineId: s.storylineId,
      closenessDelta: 6,
      trustDelta: -4,
      tensionDelta: 8,
      closenessAfter: ex.closeness + 6,
    });
    const facts = await factsOf(s.people.Maya.personId);
    expect(facts.map((f) => [f.content, f.source, f.turnId]).sort()).toEqual([
      ['you lied about the party', 'backfill', null],
      ['you still have her key', 'backfill', null],
    ]);
    // Someone the story didn't reach gets no row at all, so the writer doesn't
    // read them as affected.
    expect(await standingOf(s.people.Jordan.personId)).toBeUndefined();
    expect((await sessionRow(s.sessionId)).standingsBackfilledAt).not.toBeNull();
  });

  it('shows the model the met cast, the playthrough and only the people it may record', async () => {
    const s = await story(adminId, ['Maya', 'Jordan'], { unmet: ['Sam'] });
    await db.insert(personStandingChanges).values({
      userId: adminId,
      personId: s.people.Jordan.personId,
      source: 'consequence',
      closenessDelta: 3,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 43,
      trustAfter: 50,
      tensionAfter: 25,
    });
    await db.insert(personStandings).values({
      userId: adminId,
      personId: s.people.Jordan.personId,
      closeness: 43,
      trust: 50,
      tension: 25,
    });

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    const [call] = backfillCalls();
    const cast = call.prompt.slice(call.prompt.indexOf('## Cast'), call.prompt.indexOf('## The'));
    const record = call.prompt.slice(call.prompt.indexOf('## Record'));
    expect(cast).toContain('Maya');
    expect(cast).toContain('Jordan');
    expect(call.prompt).not.toContain('Sam');
    expect(call.prompt).not.toContain('(the reader)');
    expect(record).toContain('Maya');
    expect(record).not.toContain('Jordan');
    expect(call.prompt).toContain('### Beat 2');
    expect(call.prompt).toContain('You chose:');
  });

  it('clamps an outsized step to what the choices could have moved, and drops ids it was not shown', async () => {
    const s = await story(adminId, ['Maya'], { answered: 1 });
    const other = await story(adminId, ['Jordan'], { answered: 0 });
    answers([
      { characterId: s.people.self.characterId, closeness: 10, line: 'loves you' },
      { characterId: other.people.Jordan.characterId, closeness: 10, line: 'loves you' },
      { characterId: 'zzzzzz', closeness: 10 },
      { characterId: s.people.Maya.characterId, closeness: 45, trust: -80 },
      { characterId: s.people.Maya.characterId, closeness: -10, line: 'a second answer' },
    ]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    const start = baselineFor(null);
    expect(await standingOf(s.people.Maya.personId)).toMatchObject({
      closeness: start.closeness + backfillStepLimit(1),
      trust: start.trust - MAX_STEP,
      line: null,
    });
    expect(await standingOf(s.people.self.personId)).toBeUndefined();
    expect(await standingOf(other.people.Jordan.personId)).toBeUndefined();
  });

  it(`moves a long story's people at most ${MAX_BACKFILL_STEP} on any scale`, async () => {
    const s = await story(adminId, ['Maya'], { answered: 5 });
    answers([{ characterId: s.people.Maya.characterId, closeness: 80, tension: -80 }]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    const [change] = await changesOf(s.people.Maya.personId);
    expect(change.closenessDelta).toBe(MAX_BACKFILL_STEP);
    expect(change.tensionDelta).toBe(-baselineFor(null).tension);
  });

  it('drops words naming someone the reader has not met, and keeps the rest', async () => {
    const s = await story(adminId, ['Maya'], { unmet: ['Sam'] });
    answers([
      {
        characterId: s.people.Maya.characterId,
        closeness: 4,
        line: 'worried about you and sam',
        memory: 'you kept her secret',
        facts: ['you told Sam everything', 'you kept her secret'],
      },
    ]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(await standingOf(s.people.Maya.personId)).toMatchObject({
      closeness: baselineFor(null).closeness + 4,
      line: null,
      memory: 'you kept her secret',
    });
    expect((await factsOf(s.people.Maya.personId)).map((f) => f.content)).toEqual([
      'you kept her secret',
    ]);
  });

  it('reads nothing, and asks nothing, before the first choice', async () => {
    const s = await story(adminId, ['Maya'], { answered: 0 });

    expect(await owedHere('admins')).toEqual([]);
    expect(
      await backfillStandings(adminId, s.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).toBeNull();
    expect(backfillCalls()).toHaveLength(0);
    expect((await lifeRows(adminId)).standings).toEqual([]);
    expect((await sessionRow(s.sessionId)).standingsBackfilledAt).toBeNull();
  });

  it('never changes the story: its beats, turns and playhead stay as they were', async () => {
    const s = await story(adminId, ['Maya']);
    const before = {
      events: await db.select().from(events).where(eq(events.storylineId, s.storylineId)),
      turns: await db.select().from(storyTurns).where(eq(storyTurns.sessionId, s.sessionId)),
      session: await sessionRow(s.sessionId),
    };
    answers([{ characterId: s.people.Maya.characterId, closeness: 5 }]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(await db.select().from(events).where(eq(events.storylineId, s.storylineId))).toEqual(
      before.events
    );
    expect(await db.select().from(storyTurns).where(eq(storyTurns.sessionId, s.sessionId))).toEqual(
      before.turns
    );
    const after = await sessionRow(s.sessionId);
    expect(after.playheadOrder).toBe(before.session.playheadOrder);
    expect(after.lastActiveAt).toEqual(before.session.lastActiveAt);
  });
});

describe('a standing already recorded', () => {
  it('is never overwritten: someone the consequence step moved is not even asked about', async () => {
    const s = await story(adminId, ['Maya']);
    await db.insert(personStandings).values({
      userId: adminId,
      personId: s.people.Maya.personId,
      closeness: 70,
      trust: 20,
      tension: 60,
      line: 'done with you',
    });
    answers([{ characterId: s.people.Maya.characterId, closeness: 10, line: 'loves you' }]);

    const result = await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(result).toEqual({ people: 0, recorded: 0 });
    expect(backfillCalls()).toHaveLength(0);
    expect(await standingOf(s.people.Maya.personId)).toMatchObject({
      closeness: 70,
      line: 'done with you',
    });
    expect(await changesOf(s.people.Maya.personId)).toEqual([]);
  });

  it('is never overwritten when it has only a change or a fact', async () => {
    const s = await story(adminId, ['Maya', 'Jordan']);
    for (const name of ['Maya', 'Jordan']) {
      await db.insert(personStandings).values({
        userId: adminId,
        personId: s.people[name].personId,
        closeness: 40,
        trust: 50,
        tension: 25,
      });
    }
    await db.insert(personStandingChanges).values({
      userId: adminId,
      personId: s.people.Maya.personId,
      source: 'consequence',
      closenessDelta: 0,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 40,
      trustAfter: 50,
      tensionAfter: 25,
    });
    await db.insert(personFacts).values({
      userId: adminId,
      personId: s.people.Jordan.personId,
      source: 'consequence',
      content: 'you read the texts',
    });

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(backfillCalls()).toHaveLength(0);
    for (const name of ['Maya', 'Jordan']) {
      expect(await standingOf(s.people[name].personId)).toMatchObject({ closeness: 40 });
    }
  });

  it('at its baseline, with nothing else recorded, is filled in from where it stands', async () => {
    const s = await story(adminId, ['Maya']);
    await db.insert(personStandings).values({
      userId: adminId,
      personId: s.people.Maya.personId,
      closeness: 33,
      trust: 44,
      tension: 22,
    });
    answers([{ characterId: s.people.Maya.characterId, closeness: 5, line: 'warming to you' }]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(await standingOf(s.people.Maya.personId)).toMatchObject({
      closeness: 38,
      trust: 44,
      tension: 22,
      line: 'warming to you',
    });
    expect(await changesOf(s.people.Maya.personId)).toHaveLength(1);
  });

  it('recorded by a decision while the model was answering is left alone', async () => {
    const s = await story(adminId, ['Maya']);
    answers([{ characterId: s.people.Maya.characterId, closeness: 10, line: 'furious' }]);
    // The decision settles between the backfill's read and its write.
    const settlesMeanwhile: Generator = {
      ...fake,
      run: async (spec, vars, options) => {
        const answer = await fake.run(spec, vars, options);
        // As `recordStandings` writes it: the row and its change.
        await db.insert(personStandings).values({
          userId: adminId,
          personId: s.people.Maya.personId,
          closeness: 50,
          trust: 50,
          tension: 50,
          line: 'warming to you',
        });
        await db.insert(personStandingChanges).values({
          userId: adminId,
          personId: s.people.Maya.personId,
          storylineId: s.storylineId,
          source: 'consequence',
          closenessDelta: 10,
          trustDelta: 0,
          tensionDelta: 25,
          closenessAfter: 50,
          trustAfter: 50,
          tensionAfter: 50,
          line: 'warming to you',
        });
        return answer;
      },
    };

    const result = await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: settlesMeanwhile,
      rollout: 'admins',
    });

    expect(result).toEqual({ people: 1, recorded: 0 });
    expect(await standingOf(s.people.Maya.personId)).toMatchObject({
      closeness: 50,
      line: 'warming to you',
    });
    expect((await changesOf(s.people.Maya.personId)).map((c) => c.source)).toEqual(['consequence']);
  });
});

describe('running it again', () => {
  it('does nothing: a story is read once, and the model is asked nothing', async () => {
    const s = await story(adminId, ['Maya']);
    answers([{ characterId: s.people.Maya.characterId, closeness: 5, facts: ['you kept it'] }]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });
    const first = await lifeRows(adminId);
    expect(
      await backfillStandings(adminId, s.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).toBeNull();
    expect(await owedHere('admins')).toEqual([]);
    const run = await backfillCurrentStandings({
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(backfillCalls()).toHaveLength(1 + run.backfilled + run.failed);
    expect(await lifeRows(adminId)).toEqual(first);
  });

  it('asks once when two runs reach the same story at the same moment', async () => {
    const s = await story(adminId, ['Maya']);
    answers([{ characterId: s.people.Maya.characterId, closeness: 5 }]);

    const both = await Promise.all([
      backfillStandings(adminId, s.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      }),
      backfillStandings(adminId, s.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      }),
    ]);

    expect(both.filter((r) => r !== null)).toHaveLength(1);
    expect(backfillCalls()).toHaveLength(1);
    expect(await changesOf(s.people.Maya.personId)).toHaveLength(1);
  });
});

describe('the choices it reads', () => {
  it("takes a player's cutoff from when their first live decision settled, not when its change was written", async () => {
    const s = await story(adminId, ['Maya', 'Jordan'], { answered: 2 });
    const turns = await db
      .select()
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, s.sessionId))
      .orderBy(storyTurns.turnOrder);
    // The second choice was settled live; its change landed a moment later.
    await db
      .update(storyTurns)
      .set({ consequencesGeneratedAt: sql`now() - interval '2 hours'` })
      .where(eq(storyTurns.id, turns[1].id));
    await db.insert(personStandingChanges).values({
      userId: adminId,
      personId: s.people.Maya.personId,
      storylineId: s.storylineId,
      turnId: turns[1].id,
      source: 'consequence',
      closenessDelta: 3,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 43,
      trustAfter: 50,
      tensionAfter: 25,
      createdAt: sql`now() - interval '2 hours' + interval '3 seconds'` as never,
    });
    answers([{ characterId: s.people.Jordan.characterId, closeness: 5 }]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    // The live decision isn't read, and Maya is the live step's now.
    const [call] = backfillCalls();
    expect(call.prompt).toContain('### Beat 1');
    expect(call.prompt).not.toContain('### Beat 2');
    expect(call.prompt.slice(call.prompt.indexOf('## Record'))).not.toContain('Maya');
    expect((await changesOf(s.people.Jordan.personId))[0].closenessDelta).toBe(5);
  });

  it('only counts as met who the reader had met by the last choice read', async () => {
    const s = await story(adminId, ['Maya'], { answered: 2, unmet: ['Sam'] });
    // Sam turns up later in the story, after a choice that wasn't settled
    // before the cutoff; the reader has since reached him.
    await timeline.appendEvent(adminId, s.storylineId, {
      origin: 'extracted',
      title: 'Sam arrives',
      description: 'Sam turns up.',
      participantCharacterIds: [s.people.Sam.characterId],
    });
    await db
      .update(storylineSessions)
      .set({ playheadOrder: 1_000_000 })
      .where(eq(storylineSessions.id, s.sessionId));
    const turns = await db
      .select()
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, s.sessionId))
      .orderBy(storyTurns.turnOrder);
    await db
      .update(storyTurns)
      .set({ consequencesGeneratedAt: null })
      .where(eq(storyTurns.id, turns[1].id));
    answers([
      { characterId: s.people.Maya.characterId, closeness: 5, line: 'worried about you and sam' },
      { characterId: s.people.Sam.characterId, closeness: 5 },
    ]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    const [call] = backfillCalls();
    expect(call.prompt).not.toContain('Sam');
    expect(await standingOf(s.people.Sam.personId)).toBeUndefined();
    expect(await standingOf(s.people.Maya.personId)).toMatchObject({ line: null });
  });

  it('stops at the first choice not settled before the cutoff, so the live step never counts it twice', async () => {
    const s = await story(adminId, ['Maya'], { answered: 3 });
    const turns = await db
      .select()
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, s.sessionId))
      .orderBy(storyTurns.turnOrder);
    // The second choice is still waiting for its consequences (the player
    // answered and left): it, and everything after, is the live step's.
    await db
      .update(storyTurns)
      .set({ consequencesGeneratedAt: null })
      .where(eq(storyTurns.id, turns[1].id));
    answers([{ characterId: s.people.Maya.characterId, closeness: 25 }]);

    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    const [call] = backfillCalls();
    expect(call.prompt).toContain('### Beat 1');
    expect(call.prompt).not.toContain('### Beat 2');
    const [change] = await changesOf(s.people.Maya.personId);
    expect(change.closenessDelta).toBe(backfillStepLimit(1));
  });

  it('leaves choices settled after the cutoff to the live step', async () => {
    const s = await story(adminId, ['Maya'], { answered: 2 });
    await db
      .update(storyTurns)
      .set({ consequencesGeneratedAt: sql`now()` })
      .where(eq(storyTurns.sessionId, s.sessionId));
    const before = new Date(Date.now() - 60 * 60_000);

    expect(await standingsBackfillOwed(before, 'admins', adminId)).toEqual([]);
    expect(
      await backfillStandings(adminId, s.sessionId, {
        before,
        generator: fake,
        rollout: 'admins',
      })
    ).toBeNull();
    expect(backfillCalls()).toHaveLength(0);
  });
});

describe("a player's several ChatGPT stories", () => {
  it('goes by when each story began, not the order they were written', async () => {
    const newer = await story(adminId, ['Jordan']);
    const older = await story(adminId, ['Maya']);
    await db
      .update(storylineSessions)
      .set({ createdAt: sql`now() - interval '2 days'` })
      .where(eq(storylineSessions.id, older.sessionId));

    expect(await owedHere('admins')).toEqual([
      { sessionId: older.sessionId, userId: adminId },
      { sessionId: newer.sessionId, userId: adminId },
    ]);
  });

  it('reads each, oldest first, each building on what the earlier recorded', async () => {
    const first = await story(adminId, ['Maya'], { relationships: { Maya: 'ex' } });
    const second = await story(adminId, ['Maya', 'Jordan'], {
      reuse: { Maya: first.people.Maya.personId },
    });
    await db
      .update(storylineSessions)
      .set({ createdAt: sql`now() - interval '2 days'` })
      .where(eq(storylineSessions.id, first.sessionId));
    expect(await owedHere('admins')).toEqual([
      { sessionId: first.sessionId, userId: adminId },
      { sessionId: second.sessionId, userId: adminId },
    ]);

    // The later one waits for the earlier.
    expect(
      await backfillStandings(adminId, second.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).toBeNull();

    fake.register(standingsBackfillPrompt, ({ vars }) => ({
      people: vars.people
        .filter((p) => p.name === 'Maya')
        .map((p) => ({
          characterId: shortId(p.characterId),
          closeness: 5,
          trust: null,
          tension: null,
          line: vars.people.length === 1 ? 'warming to you' : 'closer than ever',
          memory: null,
          facts: ['you kept her secret'],
        })),
    }));
    const run = await backfillCurrentStandings({
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });
    expect(run.failed).toBe(0);

    const calls = backfillCalls();
    expect(calls).toHaveLength(2);
    // The second story is shown where the first left her.
    expect(calls[0].prompt).not.toContain('now: warming to you');
    expect(calls[1].prompt).toContain('now: warming to you');
    expect(calls[1].prompt).toContain('knows: you kept her secret');

    const ex = baselineFor('ex');
    expect(await standingOf(first.people.Maya.personId)).toMatchObject({
      closeness: ex.closeness + 10,
      line: 'closer than ever',
    });
    const changes = await changesOf(first.people.Maya.personId);
    expect(changes.map((c) => [c.storylineId, c.closenessDelta, c.source]).sort()).toEqual(
      [
        [first.storylineId, 5, 'backfill'],
        [second.storylineId, 5, 'backfill'],
      ].sort()
    );
    // The repeat fact isn't recorded twice.
    expect(await factsOf(first.people.Maya.personId)).toHaveLength(1);
    for (const s of [first, second]) {
      expect((await sessionRow(s.sessionId)).standingsBackfilledAt).not.toBeNull();
    }
    expect(await owedHere('admins')).toEqual([]);
  });

  it('never touches someone the live step changed between them', async () => {
    const first = await story(adminId, ['Maya']);
    const second = await story(adminId, ['Maya'], {
      reuse: { Maya: first.people.Maya.personId },
    });
    await db
      .update(storylineSessions)
      .set({ createdAt: sql`now() - interval '2 days'` })
      .where(eq(storylineSessions.id, first.sessionId));
    answers([{ characterId: first.people.Maya.characterId, closeness: 5 }]);
    await backfillStandings(adminId, first.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });
    await db.insert(personStandingChanges).values({
      userId: adminId,
      personId: first.people.Maya.personId,
      source: 'consequence',
      closenessDelta: -3,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 42,
      trustAfter: 50,
      tensionAfter: 25,
    });
    await db
      .update(personStandings)
      .set({ closeness: 42 })
      .where(eq(personStandings.personId, first.people.Maya.personId));
    answers([{ characterId: second.people.Maya.characterId, closeness: 10 }]);

    expect(
      await backfillStandings(adminId, second.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).toEqual({ people: 0, recorded: 0 });
    expect(backfillCalls()).toHaveLength(1);
    expect(await standingOf(first.people.Maya.personId)).toMatchObject({ closeness: 42 });
  });

  it("stops a player's run at a failure, and picks up from it next time", async () => {
    const first = await story(adminId, ['Maya']);
    const second = await story(adminId, ['Jordan']);
    await db
      .update(storylineSessions)
      .set({ createdAt: sql`now() - interval '2 days'` })
      .where(eq(storylineSessions.id, first.sessionId));
    fake.register(standingsBackfillPrompt, () => {
      throw new GenerationFailedError('nope');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let run: Record<string, number>;
    try {
      run = await backfillCurrentStandings({ before: cut(), generator: fake, rollout: 'admins' });
    } finally {
      warn.mockRestore();
    }
    // The second story isn't even tried: the runner stops the player there.
    expect(run.failed).toBe(1);
    expect(run.skipped).toBe(1);
    // Only the first story was asked about (a transient failure is asked once more).
    expect(backfillCalls().length).toBeGreaterThan(0);
    expect(backfillCalls().every((c) => c.prompt.includes('Maya'))).toBe(true);
    expect(backfillCalls().some((c) => c.prompt.includes('Jordan'))).toBe(false);
    expect(await owedHere('admins')).toEqual([
      { sessionId: first.sessionId, userId: adminId },
      { sessionId: second.sessionId, userId: adminId },
    ]);
  });
});

describe('which stories it reads', () => {
  it('follows LIFE_STATE: nobody when off, admins only by default, everyone when on', async () => {
    const a = await story(adminId, ['Maya']);
    const p = await story(playerId, ['Maya']);

    expect(await owedHere('off')).toEqual([]);
    expect(await owedHere('admins')).toEqual([{ sessionId: a.sessionId, userId: adminId }]);
    expect(await owedHere('on')).toEqual(
      expect.arrayContaining([
        { sessionId: a.sessionId, userId: adminId },
        { sessionId: p.sessionId, userId: playerId },
      ])
    );
    expect(
      await backfillStandings(playerId, p.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).toBeNull();
    expect(
      await backfillStandings(adminId, a.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'off',
      })
    ).toBeNull();
    expect(backfillCalls()).toHaveLength(0);
    expect((await sessionRow(p.sessionId)).standingsBackfillAttemptedAt).toBeNull();
  });

  it('never reads a story that is not from ChatGPT: the first story, pool stories, stories for two', async () => {
    const others = [
      await story(adminId, ['Maya'], { origin: null }),
      await story(adminId, ['Maya'], { origin: 'seed' }),
      await story(adminId, ['Maya'], { origin: 'reddit' }),
      await story(adminId, ['Maya'], { origin: 'duet' }),
    ];
    answers([]);

    expect(await owedHere('admins')).toEqual([]);
    for (const s of others) {
      expect(
        await backfillStandings(adminId, s.sessionId, {
          before: cut(),
          generator: fake,
          rollout: 'admins',
        })
      ).toBeNull();
    }
    await backfillCurrentStandings({ before: cut(), generator: fake, rollout: 'admins' });
    expect(backfillCalls()).toHaveLength(0);
    expect(await lifeRows(adminId)).toEqual({ standings: [], changes: [], facts: [] });
  });

  it('skips players with no ChatGPT story, and reads only the ChatGPT ones of those who have one', async () => {
    await story(playerId, ['Maya'], { origin: 'seed' });
    const pool = await story(adminId, ['Jordan'], { origin: 'seed' });
    const mine = await story(adminId, ['Maya']);

    expect(await owedHere('on')).toEqual([{ sessionId: mine.sessionId, userId: adminId }]);
    await backfillCurrentStandings({ before: cut(), generator: fake, rollout: 'on' });
    expect(await standingOf(pool.people.Jordan.personId)).toBeUndefined();
    expect((await sessionRow(pool.sessionId)).standingsBackfilledAt).toBeNull();
  });

  it('leaves out a story whose first choice settled after the cutoff', async () => {
    const s = await story(adminId, ['Maya']);
    await db
      .update(storyTurns)
      .set({ consequencesGeneratedAt: sql`now()` })
      .where(eq(storyTurns.sessionId, s.sessionId));
    expect(
      await standingsBackfillOwed(new Date(Date.now() - 60 * 60_000), 'admins', adminId)
    ).toEqual([]);
    expect(await owedHere('admins')).toEqual([{ sessionId: s.sessionId, userId: adminId }]);
  });

  it("moves the cutoff back to a player's first decision recorded live", async () => {
    const earlier = await story(adminId, ['Maya']);
    await db.insert(personStandingChanges).values({
      userId: adminId,
      personId: earlier.people.Maya.personId,
      source: 'consequence',
      closenessDelta: 3,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 43,
      trustAfter: 50,
      tensionAfter: 25,
      createdAt: sql`now() - interval '1 hour'` as never,
    });
    // In progress when life state started recording: still owed.
    await db
      .update(storylineSessions)
      .set({ createdAt: sql`now() - interval '4 hours'` })
      .where(eq(storylineSessions.id, earlier.sessionId));
    expect(await owedHere('admins')).toEqual([{ sessionId: earlier.sessionId, userId: adminId }]);

    // Played after: recorded live from its first choice.
    const later = await story(adminId, ['Jordan']);
    await db
      .update(storyTurns)
      .set({ consequencesGeneratedAt: sql`now()` })
      .where(eq(storyTurns.sessionId, later.sessionId));
    expect(await owedHere('admins')).toEqual([{ sessionId: earlier.sessionId, userId: adminId }]);
  });

  it('skips guests, whatever LIFE_STATE says', async () => {
    const guest = await createGuest(null);
    const guestId = guest.user.id;
    try {
      const s = await story(guestId, ['Maya']);
      expect(await owedHere('on', [guestId])).toEqual([]);
      expect(
        await backfillStandings(guestId, s.sessionId, {
          before: cut(),
          generator: fake,
          rollout: 'on',
        })
      ).toBeNull();
      expect(backfillCalls()).toHaveLength(0);
      expect((await lifeRows(guestId)).standings).toEqual([]);
    } finally {
      await db.delete(users).where(eq(users.id, guestId));
    }
  });

  it('skips a deleted account', async () => {
    const s = await story(playerId, ['Maya']);
    await db
      .update(users)
      .set({ deletedAt: sql`now()` })
      .where(eq(users.id, playerId));
    try {
      expect(await owedHere('on')).toEqual([]);
      expect(
        await backfillStandings(playerId, s.sessionId, {
          before: cut(),
          generator: fake,
          rollout: 'on',
        })
      ).toBeNull();
      expect(backfillCalls()).toHaveLength(0);
    } finally {
      await db.update(users).set({ deletedAt: null }).where(eq(users.id, playerId));
    }
  });

  it('only counts on a dry run, and asks the model nothing', async () => {
    await story(adminId, ['Maya']);

    const result = await backfillCurrentStandings({
      before: cut(),
      generator: fake,
      rollout: 'admins',
      dryRun: true,
    });

    expect(result.owed).toBeGreaterThanOrEqual(1);
    expect(result).toMatchObject({ backfilled: 0, people: 0, failed: 0 });
    expect(backfillCalls()).toHaveLength(0);
    expect(await owedHere('admins')).toHaveLength(1);
  });

  it('backfills what it picks, up to the limit', async () => {
    const s = await story(adminId, ['Maya']);
    answers([{ characterId: s.people.Maya.characterId, closeness: 5 }]);

    const result = await backfillCurrentStandings({
      before: cut(),
      generator: fake,
      rollout: 'admins',
      limit: 1,
    });

    expect(result.queued).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.backfilled + result.skipped).toBe(1);
  });
});

describe("each player's own people", () => {
  it("gives each player only their own people's rows", async () => {
    const a = await story(adminId, ['Riley']);
    const b = await story(playerId, ['Riley']);
    fake.register(standingsBackfillPrompt, ({ vars }) => ({
      people: vars.people.map((p) => ({
        characterId: shortId(p.characterId),
        closeness: 5,
        trust: null,
        tension: null,
        line: null,
        memory: null,
        facts: [],
      })),
    }));

    await backfillStandings(adminId, a.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'on',
    });
    await backfillStandings(playerId, b.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'on',
    });

    expect((await lifeRows(adminId)).standings.map((r) => r.personId)).toEqual([
      a.people.Riley.personId,
    ]);
    expect((await lifeRows(playerId)).standings.map((r) => r.personId)).toEqual([
      b.people.Riley.personId,
    ]);
  });

  it("never writes a standing for a person who isn't the player's own", async () => {
    const a = await story(adminId, ['Riley']);
    const stranger = await persons.createPerson(playerId, { name: 'Quinn' });
    // A character in the admin's story pointing at the other player's person:
    // nothing creates one, but the write must not take that on trust.
    const [quinn] = await db
      .insert(characters)
      .values({ storylineId: a.storylineId, personId: stranger.id })
      .returning({ id: characters.id });
    await timeline.appendEvent(adminId, a.storylineId, {
      origin: 'extracted',
      title: 'Quinn arrives',
      description: 'Quinn turns up.',
      participantCharacterIds: [quinn.id],
    });
    await db
      .update(storylineSessions)
      .set({ playheadOrder: 1_000_000 })
      .where(eq(storylineSessions.id, a.sessionId));
    fake.register(standingsBackfillPrompt, ({ vars }) => ({
      people: [...vars.people, { characterId: quinn.id }].map((p) => ({
        characterId: shortId(p.characterId),
        closeness: 5,
        trust: null,
        tension: null,
        line: null,
        memory: null,
        facts: [],
      })),
    }));

    await backfillStandings(adminId, a.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });

    expect(backfillCalls()[0].prompt).not.toContain('Quinn');
    expect(await standingOf(stranger.id)).toBeUndefined();
    expect((await lifeRows(playerId)).standings).toEqual([]);
  });
});

describe('when the model fails', () => {
  it('writes nothing, leaves the story owed, and logs no story text', async () => {
    const s = await story(adminId, ['Maya']);
    fake.register(standingsBackfillPrompt, () => {
      throw new GenerationFailedError('Maya said something private');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      await expect(
        backfillStandings(adminId, s.sessionId, {
          before: cut(),
          generator: fake,
          rollout: 'admins',
        })
      ).rejects.toBeInstanceOf(GenerationFailedError);

      expect(await lifeRows(adminId)).toEqual({ standings: [], changes: [], facts: [] });
      const row = await sessionRow(s.sessionId);
      expect(row.standingsBackfilledAt).toBeNull();
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('standings_backfill_failed');
      expect(logged).toContain(s.sessionId);
      expect(logged).not.toContain('Maya');
      expect(logged).not.toContain('private');
    } finally {
      warn.mockRestore();
    }

    // Nothing was written, so the claim is let go: the next run tries at once.
    expect((await sessionRow(s.sessionId)).standingsBackfillAttemptedAt).toBeNull();
    expect(await owedHere('admins')).toEqual([{ sessionId: s.sessionId, userId: adminId }]);
    answers([{ characterId: s.people.Maya.characterId, closeness: 5 }]);
    expect(
      await backfillStandings(adminId, s.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).toEqual({ people: 1, recorded: 1 });
  });

  it('is held by the lease while another run has it', async () => {
    const s = await story(adminId, ['Maya']);
    await db
      .update(storylineSessions)
      .set({ standingsBackfillAttemptedAt: sql`now()` })
      .where(eq(storylineSessions.id, s.sessionId));
    expect(
      await backfillStandings(adminId, s.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).toBeNull();
    await db
      .update(storylineSessions)
      .set({ standingsBackfillAttemptedAt: sql`now() - interval '1 hour'` })
      .where(eq(storylineSessions.id, s.sessionId));
    expect(
      await backfillStandings(adminId, s.sessionId, {
        before: cut(),
        generator: fake,
        rollout: 'admins',
      })
    ).not.toBeNull();
  });

  it("counts a failure in a run and carries on with other players' stories", async () => {
    const failing = await story(adminId, ['Maya']);
    const fine = await story(playerId, ['Jordan']);
    fake.register(standingsBackfillPrompt, ({ vars }) => {
      if (vars.people.some((p) => p.name === 'Maya')) throw new GenerationFailedError('nope');
      return {
        people: vars.people.map((p) => ({
          characterId: shortId(p.characterId),
          closeness: 5,
          trust: null,
          tension: null,
          line: null,
          memory: null,
          facts: [],
        })),
      };
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await backfillCurrentStandings({
        before: cut(),
        generator: fake,
        rollout: 'on',
      });
      expect(result.failed).toBeGreaterThanOrEqual(1);
    } finally {
      warn.mockRestore();
    }
    expect(await changesOf(failing.people.Maya.personId)).toEqual([]);
    expect((await sessionRow(failing.sessionId)).standingsBackfilledAt).toBeNull();
    expect(await changesOf(fine.people.Jordan.personId)).toHaveLength(1);
    expect((await sessionRow(fine.sessionId)).standingsBackfilledAt).not.toBeNull();
  });

  it('rolls back every person when one write fails', async () => {
    const s = await story(adminId, ['Maya', 'Jordan']);
    answers([
      { characterId: s.people.Maya.characterId, closeness: 5 },
      { characterId: s.people.Jordan.characterId, closeness: 5 },
    ]);
    // Whichever person is written second fails: a CHECK the write breaks.
    await db.execute(
      sql.raw(
        `ALTER TABLE person_standing_changes ADD CONSTRAINT test_one_backfill CHECK (source <> 'backfill' OR person_id <> '${
          [s.people.Maya.personId, s.people.Jordan.personId].sort()[1]
        }'::uuid)`
      )
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(
        backfillStandings(adminId, s.sessionId, {
          before: cut(),
          generator: fake,
          rollout: 'admins',
        })
      ).rejects.toThrow();
    } finally {
      warn.mockRestore();
      await db.execute(
        sql`ALTER TABLE person_standing_changes DROP CONSTRAINT IF EXISTS test_one_backfill`
      );
    }
    expect(await lifeRows(adminId)).toEqual({ standings: [], changes: [], facts: [] });
    expect((await sessionRow(s.sessionId)).standingsBackfilledAt).toBeNull();
  });
});

describe('the rows it writes', () => {
  it("go with the player's person and account", async () => {
    const s = await story(adminId, ['Maya']);
    answers([{ characterId: s.people.Maya.characterId, closeness: 5, facts: ['you kept it'] }]);
    await backfillStandings(adminId, s.sessionId, {
      before: cut(),
      generator: fake,
      rollout: 'admins',
    });
    expect((await lifeRows(adminId)).changes).toHaveLength(1);

    await db.delete(personsTable).where(eq(personsTable.id, s.people.Maya.personId));

    expect(await lifeRows(adminId)).toEqual({ standings: [], changes: [], facts: [] });
    expect(
      await db
        .select()
        .from(personFacts)
        .where(and(eq(personFacts.userId, adminId), eq(personFacts.source, 'backfill')))
    ).toEqual([]);
  });
});
