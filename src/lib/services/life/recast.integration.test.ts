import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The storyteller (on for admins by default) picks for itself and never swaps
// in an earlier recast; the test of that swap turns it off.
const flags = vi.hoisted(() => ({ STORYTELLER: 'admins' as 'admins' | 'on' | 'off' }));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: new Proxy(actual.env, {
      get: (target, key) => (key === 'STORYTELLER' ? flags.STORYTELLER : Reflect.get(target, key)),
    }),
  };
});
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  duetCrossings,
  storylines as storylinesTable,
  events,
  personRelationships,
  persons,
  personStandings,
  storylineSessions,
  storyRecasts,
  storyTemplates,
  users,
} from '@/db/schema/tables';
import { createFakeGenerator, type FakeGenerator } from '@/lib/ai';
import { fakeRecast, registerFixtures } from '@/lib/ai/fixtures';
import { recastPrompt } from '@/lib/ai/prompts/recast.prompt';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { templateText, type StoryTemplate } from '@/lib/pool/template';
import { RECAST_MAX_ATTEMPTS } from '@/lib/life/recast';
import { redis } from '@/lib/redis/client';
import { GenerationTimeoutError } from '@/lib/utils/errors';
import * as storylinesService from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { createDuet } from '../duets/duets.service';
import { deleteStory } from '../chatgpt/chatgpt.service';
import { duetSideOf, queueCrossings } from '../duets/crossings.service';
import { createGuest } from '../guests/guests.service';
import { claimGuest } from '../guests/guests.claim';
import { nextStoryAndStatus, nextStoryFor, startNextStory } from '../pool/next.service';
import { recordCanon } from './canon.service';
import {
  breakerOpen,
  claimNextRecast,
  enqueueRecast,
  recastFor,
  recastsFor,
  runRecast,
} from './recast.service';

/**
 * Recasting end to end against a real database, Redis and the fake model: the
 * player's main cast takes the roles that fit their next story, the copy is
 * the same people (so how they feel carries over), and every way a recast can
 * fail still ends in a next story.
 */

const CLERK = 'user_recast_';
const SLUG = 'recast-test-soft-launch';
const pass = async () => ({ flagged: false });
const STORY = SEED_STORIES['soft-launch'] as StoryTemplate; // Jayden (ex), Priya (best friend)

let fake: FakeGenerator;
let templateId: string;

type Player = { userId: string; self: string; nessa: string; ivo: string; sessionId: string };

/** An admin with Nessa (best friend) and Ivo (ex) in their main cast, and a story just ended. */
async function player(name: string, role: 'admin' | 'player' = 'admin'): Promise<Player> {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@recast.local`, role })
    .returning({ id: users.id });
  const userId = user.id;
  const [self] = await db
    .insert(persons)
    .values({ userId, name: 'Blossom', isSelf: true })
    .returning({ id: persons.id });
  const [nessa, ivo] = await db
    .insert(persons)
    .values([
      { userId, name: 'Nessa', pronouns: 'she', castTier: 'main', castTierAt: new Date() },
      { userId, name: 'Ivo', pronouns: 'he', castTier: 'main', castTierAt: new Date() },
    ])
    .returning({ id: persons.id });
  for (const [personId, type] of [
    [nessa.id, 'your best friend'],
    [ivo.id, 'your ex'],
  ] as const) {
    const [a, b] = [self.id, personId].sort();
    await db
      .insert(personRelationships)
      .values({ userId, personAId: a, personBId: b, relationshipType: type });
  }
  await db.insert(personStandings).values({
    userId,
    personId: nessa.id,
    closeness: 72,
    trust: 75,
    tension: 17,
    line: 'more secure in being chosen',
    memory: 'you signed the lease to stay',
  });

  const sessionId = await endedSession(userId);
  return { userId, self: self.id, nessa: nessa.id, ivo: ivo.id, sessionId };
}

/** A story of the player's, just ended, with `next` (by default the test's story) chosen. */
async function endedSession(userId: string, next: string | null = templateId): Promise<string> {
  const storyline = await storylinesService.createStoryline(userId, {
    title: 'the lease',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylinesService.markStatus(userId, storyline.id, 'ready');
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'The lease was signed.',
  });
  const session = await sessions.startSession(userId, storyline.id);
  await db
    .update(storylineSessions)
    .set({ endedAt: new Date(), nextTemplateId: next })
    .where(eq(storylineSessions.id, session.id));
  return session.id;
}

/** Someone else in the player's life, in their main cast unless said otherwise. */
async function addPerson(
  me: Player,
  values: { name: string; pronouns: 'he' | 'she' | 'they'; relationshipType: string },
  tier: 'main' | 'supporting' | 'extra' | null = 'main'
): Promise<string> {
  const [person] = await db
    .insert(persons)
    .values({
      userId: me.userId,
      name: values.name,
      pronouns: values.pronouns,
      castTier: tier,
      castTierAt: tier ? new Date() : null,
    })
    .returning({ id: persons.id });
  const [a, b] = [me.self, person.id].sort();
  await db.insert(personRelationships).values({
    userId: me.userId,
    personAId: a,
    personBId: b,
    relationshipType: values.relationshipType,
  });
  return person.id;
}

/** The test's story with Priya recast as Nessa, everywhere. */
function recastAsNessaStory(): StoryTemplate {
  return JSON.parse(
    JSON.stringify(STORY).replaceAll('Priya', 'Nessa').replaceAll('priya', 'nessa')
  );
}

async function runNext(): Promise<string> {
  const claim = await claimNextRecast();
  if (!claim) throw new Error('nothing to claim');
  return runRecast(claim, { generator: fake, safety: pass });
}

async function storyCopiedFor(userId: string, sessionId: string) {
  const { sessionId: next } = await startNextStory(userId, sessionId, { how: 'begin_now' });
  const session = await sessions.getSession(userId, next);
  const cast = await db
    .select({ personId: characters.personId, name: persons.name })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(and(eq(characters.storylineId, session.storylineId), eq(persons.isSelf, false)));
  const beats = await db.select().from(events).where(eq(events.storylineId, session.storylineId));
  return { session, cast, text: beats.map((b) => `${b.title} ${b.description}`).join('\n') };
}

async function clearBreaker() {
  const keys = await redis('tests').keys('recast:*');
  if (keys.length) await redis('tests').del(...keys);
}

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(like(storyTemplates.slug, `${SLUG}%`));
  const [template] = await db
    .insert(storyTemplates)
    .values({ origin: 'seed', slug: SLUG, status: 'ready', content: STORY })
    .returning({ id: storyTemplates.id });
  templateId = template.id;
  fake = createFakeGenerator();
  registerFixtures(fake);
  await clearBreaker();
  flags.STORYTELLER = 'admins';
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(like(storyTemplates.slug, `${SLUG}%`));
  await clearBreaker();
});

describe('recasting the next story', () => {
  it("casts the player's best friend and ex, and the copy is the same people", async () => {
    const me = await player('cast');

    // Asked for on the first read, and waited for meanwhile.
    expect(await nextStoryAndStatus(me.userId, me.sessionId)).toEqual({
      next: null,
      nextStatus: 'preparing',
    });

    expect(await runNext()).toBe('ready');
    const next = await nextStoryFor(me.userId, me.sessionId);
    expect(next).toMatchObject({ templateId, fromPool: false });
    expect(`${next!.hook} ${next!.openingLines.join(' ')}`).not.toMatch(/priya|jayden/i);

    const before = await db.select().from(persons).where(eq(persons.userId, me.userId));
    const { cast, text } = await storyCopiedFor(me.userId, me.sessionId);
    expect(cast.map((c) => c.personId).sort()).toEqual([me.nessa, me.ivo].sort());
    expect(text).not.toMatch(/\b(Priya|Jayden)\b/i);
    // Nobody new: the same people, so how Nessa feels came with her.
    const after = await db.select().from(persons).where(eq(persons.userId, me.userId));
    expect(after).toHaveLength(before.length);
    const [standing] = await db
      .select()
      .from(personStandings)
      .where(eq(personStandings.personId, me.nessa));
    expect(standing).toMatchObject({ closeness: 72, line: 'more secure in being chosen' });

    const [row] = await db.select().from(storyRecasts).where(eq(storyRecasts.userId, me.userId));
    expect(row.status).toBe('used');
  });

  it("writes the story to the reader's own pronouns, from their self person", async () => {
    const me = await player('pronouns');
    await db.update(persons).set({ pronouns: 'she' }).where(eq(persons.id, me.self));
    await nextStoryFor(me.userId, me.sessionId);

    expect(await runNext()).toBe('ready');
    const call = fake.foregroundCalls.find((c) => c.promptName === 'story.recast')!;
    expect(call.vars).toMatchObject({ reader: 'she' });
    expect(call.prompt).toContain('## The reader\nThe reader is she/her.');
  });

  it("casts within the reader's canon: never their partner as an ex, and asks again with why", async () => {
    const me = await player('canon');
    // The reader is with Ivo now (the story that just ended got them back together).
    await recordCanon({
      userId: me.userId,
      proposed: {
        source: 'choice',
        relationship: 'together',
        partnerPersonId: me.ivo,
        home: null,
        schoolOrWork: null,
        household: [],
      },
    });
    await nextStoryFor(me.userId, me.sessionId);

    // The fake casts by relationship kind, so Ivo (stored as "your ex") takes
    // the story's ex, Jayden: the canon rules that out.
    expect(await runNext()).toBe('retrying');
    expect((await recastFor(me.sessionId, templateId))!.reason).toBe('invalid');
    const calls = fake.foregroundCalls.filter((c) => c.promptName === 'story.recast');
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain('## About the reader');
    expect(calls[0].prompt).toContain('- Love life: together with Ivo.');
    expect(calls[1].vars).toMatchObject({
      problems: expect.arrayContaining([
        "Ivo is the reader's partner now, not their ex: don't cast them in role 1.",
      ]),
    });
  });

  it("offers the reader's household a role, whatever their tier", async () => {
    const me = await player('household');
    const dad = await addPerson(
      me,
      { name: 'Marcus', pronouns: 'he', relationshipType: 'your dad' },
      null
    );
    await recordCanon({
      userId: me.userId,
      proposed: {
        source: 'choice',
        relationship: null,
        partnerPersonId: null,
        home: 'lives with dad',
        schoolOrWork: null,
        household: [{ personId: dad, role: 'dad' }],
      },
    });
    await nextStoryFor(me.userId, me.sessionId);
    expect(await runNext()).toBe('ready');
    const call = fake.foregroundCalls.find((c) => c.promptName === 'story.recast')!;
    expect(call.prompt).toContain('- Lives with: Marcus (dad).');
    expect(
      (call.vars as { people: { personId: string }[] }).people.map((p) => p.personId)
    ).toContain(dad);
  });

  it('asks once more, with the problems listed, when the first version has any', async () => {
    const me = await player('repair');
    await nextStoryFor(me.userId, me.sessionId);

    let calls = 0;
    fake.register(recastPrompt, ({ vars }) => {
      calls += 1;
      const good = fakeRecast(vars);
      if (vars.problems?.length) {
        expect(vars.problems.join(' ')).toMatch(/Priya/);
        // The last version itself, so there is something to fix.
        expect(vars.previous).toContain('Priya still has a key.');
        return good;
      }
      // First try: Nessa cast, but Priya left in the background.
      return { ...good, story: { ...good.story, background: ['Priya still has a key.'] } };
    });

    expect(await runNext()).toBe('ready');
    expect(calls).toBe(2);
  });

  it('tries a transient failure again at once', async () => {
    const me = await player('transient');
    await nextStoryFor(me.userId, me.sessionId);
    let calls = 0;
    fake.register(recastPrompt, ({ vars }) => {
      calls += 1;
      if (calls === 1) throw new GenerationTimeoutError();
      return fakeRecast(vars);
    });
    expect(await runNext()).toBe('ready');
    expect(calls).toBe(2);
  });

  it('backs off after a failure, takes back a lapsed lease, and gives up after the last attempt', async () => {
    const me = await player('durable');
    await nextStoryFor(me.userId, me.sessionId);
    fake.register(recastPrompt, () => {
      throw new Error('provider down');
    });

    expect(await runNext()).toBe('retrying');
    let row = (await recastFor(me.sessionId, templateId))!;
    expect(row).toMatchObject({ status: 'pending', reason: 'provider', attempts: 1 });
    expect(row.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(10_000);
    // Not before its backoff.
    expect(await claimNextRecast()).toBeNull();

    // A worker that died mid-run: its lease lapses and the row is taken back.
    await db
      .update(storyRecasts)
      .set({ status: 'running', attemptedAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(storyRecasts.id, row.id));
    const reclaimed = await claimNextRecast();
    expect(reclaimed).toMatchObject({ id: row.id, attempts: 2 });
    await runRecast(reclaimed!, { generator: fake, safety: pass });

    for (let attempt = 3; attempt <= RECAST_MAX_ATTEMPTS; attempt++) {
      await db.update(storyRecasts).set({ nextAttemptAt: null }).where(eq(storyRecasts.id, row.id));
      await runNext();
    }
    row = (await recastFor(me.sessionId, templateId))!;
    expect(row).toMatchObject({ status: 'failed', attempts: RECAST_MAX_ATTEMPTS });

    // The player gets the plain story.
    const next = await nextStoryFor(me.userId, me.sessionId);
    expect(next?.title).toBe(STORY.title);
  });

  it('records a run the lane stopped as a timeout', async () => {
    const me = await player('stopped');
    await nextStoryFor(me.userId, me.sessionId);
    const claim = (await claimNextRecast())!;
    expect(
      await runRecast(claim, { generator: fake, safety: pass, signal: AbortSignal.abort() })
    ).toBe('retrying');
    expect((await recastFor(me.sessionId, templateId))!.reason).toBe('timeout');
  });

  it('offers the plain story once the wait is over, and never the late recast', async () => {
    const me = await player('budget');
    await nextStoryFor(me.userId, me.sessionId);
    await db
      .update(storyRecasts)
      .set({ createdAt: new Date(Date.now() - 2 * 60_000) })
      .where(eq(storyRecasts.sessionId, me.sessionId));

    const { next, nextStatus } = await nextStoryAndStatus(me.userId, me.sessionId);
    expect(next).toMatchObject({ templateId, title: STORY.title, hook: STORY.hook });
    expect(nextStatus).toBe('ready');
    expect((await recastFor(me.sessionId, templateId))!.status).toBe('expired');
    expect(await claimNextRecast()).toBeNull();

    const { cast } = await storyCopiedFor(me.userId, me.sessionId);
    expect(cast.map((c) => c.name).sort()).toEqual(['Jayden', 'Priya']);
  });

  it('offers another story already recast for them when the wait runs out, and keeps it', async () => {
    flags.STORYTELLER = 'off';
    const me = await player('another');
    const recastStory = { ...STORY, title: 'the other lease' };
    const [other] = await db
      .insert(storyTemplates)
      .values({ origin: 'seed', slug: `${SLUG}-other`, status: 'ready', content: STORY })
      .returning({ id: storyTemplates.id });
    // Ready from an earlier ending, never started.
    const earlier = await endedSession(me.userId, other.id);
    await db.insert(storyRecasts).values({
      userId: me.userId,
      sessionId: earlier,
      templateId: other.id,
      status: 'ready',
      content: recastStory,
      assignments: [null, null],
    });
    await nextStoryFor(me.userId, me.sessionId);
    await db
      .update(storyRecasts)
      .set({ createdAt: new Date(Date.now() - 2 * 60_000) })
      .where(eq(storyRecasts.templateId, templateId));

    const next = await nextStoryFor(me.userId, me.sessionId);
    expect(next).toMatchObject({ templateId: other.id, title: 'the other lease' });
    // Later reads keep the same card: nothing new asked for, nothing waited on.
    for (let read = 0; read < 3; read++) {
      expect(await nextStoryAndStatus(me.userId, me.sessionId)).toMatchObject({
        next: { templateId: other.id, title: 'the other lease' },
        nextStatus: 'ready',
      });
    }
    expect(await recastFor(me.sessionId, other.id)).toBeNull();
    expect(await claimNextRecast()).toBeNull();

    // Starting copies exactly that version.
    const { session } = await storyCopiedFor(me.userId, me.sessionId);
    const [copied] = await db
      .select({ title: storylinesTable.title })
      .from(storylinesTable)
      .where(eq(storylinesTable.id, session.storylineId));
    expect(copied.title).toBe('the other lease');
    const [row] = await db.select().from(storyRecasts).where(eq(storyRecasts.templateId, other.id));
    expect(row.status).toBe('used');
  });

  it('shows a recast that became ready at the very end of the wait, never the plain story', async () => {
    const me = await player('edge');
    await nextStoryFor(me.userId, me.sessionId);
    expect(await runNext()).toBe('ready');
    await db
      .update(storyRecasts)
      .set({ createdAt: new Date(Date.now() - 2 * 60_000) })
      .where(eq(storyRecasts.sessionId, me.sessionId));
    const { next, nextStatus } = await nextStoryAndStatus(me.userId, me.sessionId);
    expect(nextStatus).toBe('ready');
    expect(next!.hook).not.toMatch(/priya/i);
  });

  it('starts the plain story when started before the recast is ready', async () => {
    const me = await player('early');
    await nextStoryFor(me.userId, me.sessionId);
    const { cast } = await storyCopiedFor(me.userId, me.sessionId);
    expect(cast.map((c) => c.name).sort()).toEqual(['Jayden', 'Priya']);
    expect((await recastFor(me.sessionId, templateId))!.status).toBe('expired');
  });

  it('skips recasting while the breaker is open, and opens it when most recasts fail', async () => {
    const me = await player('breaker');
    const client = redis('tests');
    const minute = Math.floor(Date.now() / 60_000);
    await client.set(`recast:fail:${minute}`, '9');
    await nextStoryFor(me.userId, me.sessionId);
    fake.register(recastPrompt, () => {
      throw new Error('provider down');
    });
    await runNext();
    expect(await breakerOpen()).toBe(true);

    const other = await player('breaker2');
    // Open: no recast asked for, the plain story at once.
    expect(await nextStoryFor(other.userId, other.sessionId)).toMatchObject({ title: STORY.title });
    expect(await recastFor(other.sessionId, templateId)).toBeNull();
  });

  it('follows the switch: admins by default, everyone when on, nobody when off', async () => {
    const admin = await player('switch-admin');
    const regular = await player('switch-user', 'player');
    expect(await recastsFor(admin.userId, 'admins', 'admins')).toBe(true);
    expect(await recastsFor(regular.userId, 'admins', 'admins')).toBe(false);
    expect(await recastsFor(regular.userId, 'on', 'on')).toBe(true);
    expect(await recastsFor(admin.userId, 'off', 'on')).toBe(false);
    // No life state, no cast to recast.
    expect(await recastsFor(admin.userId, 'on', 'off')).toBe(false);

    // Under the default (admins), a player's next story is plain and nothing is asked for.
    expect(await nextStoryFor(regular.userId, regular.sessionId)).toMatchObject({
      title: STORY.title,
    });
    expect(await enqueueRecast(regular.userId, regular.sessionId, templateId)).toBeNull();
  });

  it('skips a player with no cast, and the plain story goes ahead', async () => {
    const me = await player('nobody');
    await db
      .update(persons)
      .set({ castTier: null })
      .where(and(eq(persons.userId, me.userId), eq(persons.isSelf, false)));
    await nextStoryFor(me.userId, me.sessionId);
    expect(await runNext()).toBe('skipped');
    expect((await recastFor(me.sessionId, templateId))!.reason).toBe('no_cast');
    expect(await nextStoryFor(me.userId, me.sessionId)).toMatchObject({ title: STORY.title });
  });

  it('in a story for two, recasts only roles the other side has no part in', async () => {
    const me = await player('duet-a');
    const friend = await player('duet-b');
    const linda = await addPerson(me, {
      name: 'Linda',
      pronouns: 'she',
      relationshipType: 'your mom',
    });
    // spring-break: side A has {partner} and Mom; side B has {partner} and Theo.
    const duetId = await db.transaction((tx) =>
      createDuet(
        tx,
        'spring-break',
        { userId: me.userId, name: 'Sam' },
        { userId: friend.userId, name: 'Jo' }
      )
    );
    const [mine] = await db
      .select()
      .from(storyTemplates)
      .where(and(eq(storyTemplates.duetId, duetId), eq(storyTemplates.userId, me.userId)));
    await db
      .update(storylineSessions)
      .set({ nextTemplateId: mine.id })
      .where(eq(storylineSessions.id, me.sessionId));

    await nextStoryFor(me.userId, me.sessionId);
    expect(await runNext()).toBe('ready');
    const row = (await recastFor(me.sessionId, mine.id))!;
    const content = mine.content as StoryTemplate;
    const partner = content.cast.findIndex((m) => m.name === 'Jo');
    const mom = content.cast.findIndex((m) => m.name === 'Mom');
    expect(row.assignments![partner]).toBeNull();
    expect(row.assignments![mom]).toBe(linda);
    expect(row.content!.cast[partner].name).toBe('Jo');

    // A beat naming Linda never crosses to Jo's side; one without her does.
    const { session } = await storyCopiedFor(me.userId, me.sessionId);
    const side = (await duetSideOf(db, session.storylineId))!;
    await queueCrossings(db, side, [
      { title: 'A call home', description: 'You told Linda everything about the trip.' },
      { title: 'The plan', description: 'You booked the cabin without asking.' },
    ]);
    const crossed = await db
      .select({ title: duetCrossings.title, description: duetCrossings.description })
      .from(duetCrossings)
      .where(eq(duetCrossings.duetId, duetId));
    expect(crossed.map((c) => c.title)).toEqual(['The plan']);
    expect(crossed.map((c) => `${c.title} ${c.description}`).join(' ')).not.toMatch(/Linda/);
  });

  it('never recasts a story for two whose every role is shared', async () => {
    const me = await player('duet-shared');
    const friend = await player('duet-shared-b');
    let calls = 0;
    fake.register(recastPrompt, ({ vars }) => {
      calls += 1;
      return fakeRecast(vars);
    });
    // the-surprise: both sides have {partner} and Jada.
    const duetId = await db.transaction((tx) =>
      createDuet(
        tx,
        'the-surprise',
        { userId: me.userId, name: 'Sam' },
        { userId: friend.userId, name: 'Jo' }
      )
    );
    const [mine] = await db
      .select()
      .from(storyTemplates)
      .where(and(eq(storyTemplates.duetId, duetId), eq(storyTemplates.userId, me.userId)));
    await db
      .update(storylineSessions)
      .set({ nextTemplateId: mine.id })
      .where(eq(storylineSessions.id, me.sessionId));
    await nextStoryFor(me.userId, me.sessionId);
    expect(await runNext()).toBe('skipped');
    expect((await recastFor(me.sessionId, mine.id))!.reason).toBe('no_fit');
    expect(calls).toBe(0);
  });

  it("matches a ChatGPT story's people to the player's own by name", async () => {
    const me = await player('chatgpt');
    const story: StoryTemplate = {
      ...STORY,
      cast: [
        { ...STORY.cast[1], name: 'Nessa', relationshipType: 'your best friend' },
        { ...STORY.cast[0], name: 'Rafe', relationshipType: 'your coworker' },
        { ...STORY.cast[0], name: 'Kai', relationshipType: 'your boyfriend', pronouns: 'he' },
      ],
    };
    const kai = await addPerson(
      me,
      { name: 'Kai', pronouns: 'he', relationshipType: 'your boyfriend' },
      'extra'
    );
    const [own] = await db
      .insert(storyTemplates)
      .values({ origin: 'chatgpt', userId: me.userId, status: 'ready', content: story })
      .returning({ id: storyTemplates.id });
    await db
      .update(storylineSessions)
      .set({ nextTemplateId: own.id })
      .where(eq(storylineSessions.id, me.sessionId));

    expect(await nextStoryFor(me.userId, me.sessionId)).toMatchObject({ fromChatGPT: true });
    expect(await recastFor(me.sessionId, own.id)).toBeNull();
    const { cast } = await storyCopiedFor(me.userId, me.sessionId);
    expect(cast.find((c) => c.name === 'Nessa')?.personId).toBe(me.nessa);
    expect(cast.find((c) => c.name === 'Rafe')?.personId).not.toBe(me.ivo);
    // An invented extra from a pool story is never who a ChatGPT story means.
    expect(cast.find((c) => c.name === 'Kai')?.personId).not.toBe(kai);
  });

  it('prefers a pool story whose roles fit the main cast', async () => {
    const me = await player('fit');
    // Forget the chosen story: the pick is made again.
    await db
      .update(storylineSessions)
      .set({ nextTemplateId: null })
      .where(eq(storylineSessions.id, me.sessionId));
    const next = await nextStoryFor(me.userId, me.sessionId);
    // Whatever the pool holds, the pick has a role for Nessa's or Ivo's kind.
    const [row] = await db
      .select({ next: storylineSessions.nextTemplateId })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, me.sessionId));
    const [picked] = await db
      .select({ content: storyTemplates.content })
      .from(storyTemplates)
      .where(eq(storyTemplates.id, row.next!));
    const kinds = (picked.content as StoryTemplate).cast.map((m) => m.relationshipType).join(' ');
    expect(kinds).toMatch(/best friend|\bex\b/i);
    expect(next === null || next.templateId === row.next).toBe(true);
  });
});

describe('what a recast keeps', () => {
  it('logs ids and codes only, never a name or story text', async () => {
    const me = await player('logs');
    const lines: string[] = [];
    const log = console.log;
    const warn = console.warn;
    console.log = (...args: unknown[]) => lines.push(args.map(String).join(' '));
    console.warn = console.log;
    try {
      await nextStoryFor(me.userId, me.sessionId);
      await runNext();
    } finally {
      console.log = log;
      console.warn = warn;
    }
    const recastLines = lines.filter((l) => l.includes('"event":"recast_'));
    expect(recastLines.length).toBeGreaterThan(0);
    expect(recastLines.join('\n')).not.toMatch(/Nessa|Ivo|Priya|Jayden|lease/);
  });

  it("moves with a guest's story into the account they sign up into", async () => {
    const guest = await createGuest(null);
    const guestId = guest.user.id;
    const storyline = await storylinesService.createStoryline(guestId, {
      title: 'the lease',
      sourceSurface: 'imessage',
      tone: 'wry',
    });
    await storylinesService.markStatus(guestId, storyline.id, 'ready');
    await timeline.appendEvent(guestId, storyline.id, {
      origin: 'extracted',
      title: 'Where things stood',
      description: 'The lease was signed.',
    });
    const session = await sessions.startSession(guestId, storyline.id);
    await db.insert(storyRecasts).values({ userId: guestId, sessionId: session.id, templateId });

    const clerkId = `${CLERK}guest-account`;
    const [account] = await db
      .insert(users)
      .values({ clerkId, email: 'guest-account@recast.local' })
      .returning({ id: users.id });
    try {
      const claimed = await claimGuest({
        guestId,
        clerkId,
        fetchIdentity: async () => ({ email: 'guest-account@recast.local' }) as never,
      });
      expect(claimed).toEqual({ merged: true, userId: account.id });
      const [row] = await db
        .select()
        .from(storyRecasts)
        .where(eq(storyRecasts.sessionId, session.id));
      expect(row.userId).toBe(account.id);
    } finally {
      await db.delete(users).where(eq(users.id, guestId));
    }
  });

  it("goes when the ChatGPT story that brought its people in is deleted; the people's other stories stay", async () => {
    const me = await player('delete');
    // A ChatGPT story brings in Rafe, a real person, and is played.
    const chatgptStory: StoryTemplate = {
      ...STORY,
      cast: [
        { ...STORY.cast[1], name: 'Rafe', pronouns: 'he', relationshipType: 'your roommate' },
        { ...STORY.cast[0], name: 'Dev', relationshipType: 'your coworker' },
      ],
    };
    const [own] = await db
      .insert(storyTemplates)
      .values({ origin: 'chatgpt', userId: me.userId, status: 'ready', content: chatgptStory })
      .returning({ id: storyTemplates.id });
    const first = await endedSession(me.userId, own.id);
    const { session: played } = await storyCopiedFor(me.userId, first);
    const [rafe] = await db
      .select({ id: persons.id })
      .from(persons)
      .innerJoin(characters, eq(characters.personId, persons.id))
      .where(and(eq(characters.storylineId, played.storylineId), eq(persons.name, 'Rafe')));

    // Rafe is then recast into a pool story that's started, and into another that's ready.
    const roommate = SEED_STORIES['new-roommate'] as StoryTemplate; // Brooke (roommate), Mom
    const withRafe: StoryTemplate = JSON.parse(
      JSON.stringify(roommate).replaceAll('Brooke', 'Rafe').replaceAll('brooke', 'rafe')
    );
    withRafe.cast[0] = { ...withRafe.cast[0], pronouns: 'he' };
    const [pool, later] = await db
      .insert(storyTemplates)
      .values([
        { origin: 'seed', slug: `${SLUG}-roommate`, status: 'ready', content: roommate },
        { origin: 'seed', slug: `${SLUG}-later`, status: 'ready', content: roommate },
      ])
      .returning({ id: storyTemplates.id });
    const second = await endedSession(me.userId, pool.id);
    await db.insert(storyRecasts).values({
      userId: me.userId,
      sessionId: second,
      templateId: pool.id,
      status: 'ready',
      content: withRafe,
      assignments: [rafe.id, null],
    });
    const { session: recastStory } = await storyCopiedFor(me.userId, second);
    const third = await endedSession(me.userId, later.id);
    await db.insert(storyRecasts).values({
      userId: me.userId,
      sessionId: third,
      templateId: later.id,
      status: 'ready',
      content: withRafe,
      assignments: [rafe.id, null],
    });
    // And an unrelated one stays.
    await db.insert(storyRecasts).values({
      userId: me.userId,
      sessionId: third,
      templateId,
      status: 'ready',
      content: recastAsNessaStory(),
      assignments: [null, me.nessa],
    });

    expect(await deleteStory(me.userId, own.id)).toBe(true);

    // Every recast with Rafe in it is gone, started or not; the unrelated one stays.
    const left = await db.select().from(storyRecasts).where(eq(storyRecasts.userId, me.userId));
    expect(left.map((r) => r.templateId)).toEqual([templateId]);

    // What happens today to Rafe himself: the ChatGPT story's own copy is gone,
    // but he is still in the pool story he was recast into, so he is kept (only
    // people no other story has are deleted), and that story is untouched,
    // his character and his name in its beats included.
    const [stillThere] = await db.select().from(persons).where(eq(persons.id, rafe.id));
    expect(stillThere?.name).toBe('Rafe');
    const kept = await db
      .select({ personId: characters.personId })
      .from(characters)
      .where(eq(characters.storylineId, recastStory.storylineId));
    expect(kept.map((c) => c.personId)).toContain(rafe.id);
    const beats = await db
      .select()
      .from(events)
      .where(eq(events.storylineId, recastStory.storylineId));
    expect(beats.map((b) => b.description).join(' ')).toMatch(/Rafe/);
    expect(
      await db.select().from(characters).where(eq(characters.storylineId, played.storylineId))
    ).toHaveLength(0);
  });

  it('is deleted with the session it was for', async () => {
    const me = await player('cascade');
    await nextStoryFor(me.userId, me.sessionId);
    await db.delete(storylineSessions).where(eq(storylineSessions.id, me.sessionId));
    expect(
      await db
        .select()
        .from(storyRecasts)
        .where(inArray(storyRecasts.userId, [me.userId]))
    ).toHaveLength(0);
    expect(templateText(STORY)).toMatch(/Priya/);
  });
});
