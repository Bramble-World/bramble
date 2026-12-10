import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { db } from '@/index';
import { chatgptContexts, persons, storylines, storyTemplates, users } from '@/db/schema/tables';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { registerFixtures } from '@/lib/ai/fixtures';
import type { ChatGPTContext } from '@/lib/chatgpt/context';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { memoryLinks } from './link-once.memory';
import { advanceSession, commitChoice } from '../generation/turns.service';
import * as sessions from '../sessions/sessions.service';
import { personalCheckPrompt } from '@/lib/ai/prompts/personal.prompt';
import { situationsPrompt } from '@/lib/ai/prompts/situations.prompt';
import { claimNextTemplate } from '../pool/pool.writer';
import { runTemplate, type TemplateReport } from '../pool/pool.job';
import {
  instantiateTemplate,
  nextStatusFor,
  nextStoryFor,
  OWN_STORY_WAIT_MS,
  startNextStory,
} from '../pool/next.service';
import { storylineSessions } from '@/db/schema/tables';
import {
  CHATGPT_STORIES_PER_DAY,
  chatgptStatus,
  deleteStory,
  listStories,
  markConnected,
  requestStory,
  requestStoriesFromLink,
  storyReadyRecipient,
  storyReadyWaits,
  storyReason,
} from './chatgpt.service';

/**
 * Bramble in ChatGPT end to end against a real database and the fake model:
 * what ChatGPT sends becomes the player's own story, keeps the names, is
 * forgotten once written, comes next on their iPhone, and never reaches anyone
 * else.
 */

const CLERK = 'user_chatgpt_';
const SEED_SLUG = 'chatgpt-test-seed';
/** A second seed, so there is a pool story left to offer after the first is played. */
const OTHER_SEED_SLUG = 'chatgpt-test-seed-2';
const pass = async () => ({ flagged: false });
const flag = async () => ({ flagged: true });

const CONTEXT: ChatGPTContext = {
  about:
    'my best friend Priya and I applied to the same summer program and only she got in. she keeps asking if we are ok and I keep saying yes.',
  people: [{ name: 'Priya', relationship: 'best friend', details: 'we met in seventh grade' }],
  you: 'a junior in high school',
};

let fake: FakeGenerator;
let seedId: string;

async function newUser(name: string) {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@chatgpt.local` })
    .returning({ id: users.id });
  await db.insert(persons).values({ userId: user.id, name: 'You', isSelf: true });
  return user.id;
}

async function writeNext() {
  const claim = await claimNextTemplate(db);
  if (!claim) throw new Error('nothing to claim');
  return runTemplate(claim, { generator: fake, safety: pass });
}

async function contextsOf(userId: string) {
  return db.select().from(chatgptContexts).where(eq(chatgptContexts.userId, userId));
}

/** Plays a seed story to its ending, with a short budget so it ends at beat 2. */
async function finishAStory(userId: string) {
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, seedId, SEED_STORIES['close-friends'])
  );
  const session = await sessions.getSession(userId, sessionId);
  await db.update(storylines).set({ targetBeats: 6 }).where(eq(storylines.id, session.storylineId));
  const first = await advanceSession(userId, sessionId, { generator: fake });
  await commitChoice(userId, first.id, first.choices[0].id);
  const ending = await advanceSession(userId, sessionId, { generator: fake });
  expect(ending.isEnding).toBe(true);
  return sessionId;
}

beforeAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(inArray(storyTemplates.slug, [SEED_SLUG, OTHER_SEED_SLUG]));
  const other = Object.entries(SEED_STORIES).find(([slug]) => slug !== 'close-friends')![1];
  await db.insert(storyTemplates).values({
    origin: 'seed',
    slug: OTHER_SEED_SLUG,
    status: 'ready',
    content: other,
  });
  const [seed] = await db
    .insert(storyTemplates)
    .values({
      origin: 'seed',
      slug: SEED_SLUG,
      status: 'ready',
      content: SEED_STORIES['close-friends'],
    })
    .returning({ id: storyTemplates.id });
  seedId = seed.id;
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(inArray(storyTemplates.slug, [SEED_SLUG, OTHER_SEED_SLUG]));
});

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  fake = createFakeGenerator();
  registerFixtures(fake);
});

describe('writing a story from what ChatGPT sent', () => {
  it('queues it at once, and keeps what was sent until it is written', async () => {
    const player = await newUser('player');
    const result = await requestStory(player, CONTEXT, { safety: pass });
    expect(result).toMatchObject({ outcome: 'queued', left: CHATGPT_STORIES_PER_DAY - 1 });

    const [template] = await db
      .select()
      .from(storyTemplates)
      .where(eq(storyTemplates.userId, player));
    expect(template).toMatchObject({ origin: 'chatgpt', status: 'pending', attempts: 0 });
    expect(await contextsOf(player)).toHaveLength(1);
    expect(await chatgptStatus(player)).toEqual({ connected: false, writing: true });
  });

  it('writes a ready story that keeps the names, then forgets what was sent', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });

    expect(await writeNext()).toBe('ready');

    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, player));
    expect(story).toMatchObject({ status: 'ready', sourceContextId: null });
    expect(story.content!.cast.map((c) => c.name)).toContain('Priya');
    expect(await contextsOf(player)).toHaveLength(0);
    // Then its card for the storyteller, judged from the story alone.
    expect(fake.foregroundCalls.map((c) => c.promptName)).toEqual([
      'personal.rewrite',
      'personal.check',
      'story.audience',
      'story.card',
    ]);
    expect(story).toMatchObject({
      weight: 'twist',
      teaser: 'something you said is about to come back.',
    });
    expect(await listStories(player)).toMatchObject([
      { status: 'ready', title: story.content!.title },
    ]);
  });

  it("writes it to its owner's own pronouns, or from the notes when they gave none", async () => {
    const he = await newUser('he');
    await db
      .update(persons)
      .set({ pronouns: 'he' })
      .where(and(eq(persons.userId, he), eq(persons.isSelf, true)));
    await requestStory(he, CONTEXT, { safety: pass });
    expect(await writeNext()).toBe('ready');
    const told = fake.foregroundCalls.find((c) => c.promptName === 'personal.rewrite')!;
    expect(told.vars).toMatchObject({ reader: 'he' });
    expect(told.prompt).toContain('## The reader\nThe reader is he/him.');

    fake = createFakeGenerator();
    registerFixtures(fake);
    const unset = await newUser('unset');
    await requestStory(unset, CONTEXT, { safety: pass });
    expect(await writeNext()).toBe('ready');
    const notes = fake.foregroundCalls.find((c) => c.promptName === 'personal.rewrite')!;
    expect(notes.vars).toMatchObject({ reader: null });
    expect(notes.prompt).toContain(
      "## The reader\nThe reader's gender is not known: follow only what the notes below say"
    );
  });

  it('declines a thin one for good, and forgets it too', async () => {
    const player = await newUser('player');
    await requestStory(player, { ...CONTEXT, about: 'idk' }, { safety: pass });

    expect(await writeNext()).toBe('declined');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, player));
    expect(story).toMatchObject({ status: 'declined', reason: 'too_thin', content: null });
    expect(await contextsOf(player)).toHaveLength(0);
    expect(await listStories(player)).toMatchObject([
      { status: 'not_written', title: null, reason: 'too_thin' },
    ]);
  });

  it("doesn't count one it couldn't write against the day", async () => {
    const player = await newUser('player');
    await requestStory(player, { ...CONTEXT, about: 'idk' }, { safety: pass });
    expect(await writeNext()).toBe('declined');
    for (let i = 0; i < CHATGPT_STORIES_PER_DAY; i++) {
      expect((await requestStory(player, CONTEXT, { safety: pass })).outcome).toBe('queued');
    }
    expect((await requestStory(player, CONTEXT, { safety: pass })).outcome).toBe('limited');
  });

  it('keeps nothing that moderation flags', async () => {
    const player = await newUser('player');
    expect(await requestStory(player, CONTEXT, { safety: flag })).toEqual({ outcome: 'flagged' });
    expect(await contextsOf(player)).toHaveLength(0);
    expect(await listStories(player)).toEqual([]);
  });

  it(`writes at most ${CHATGPT_STORIES_PER_DAY} a day`, async () => {
    const player = await newUser('player');
    for (let i = 0; i < CHATGPT_STORIES_PER_DAY; i++) {
      expect((await requestStory(player, CONTEXT, { safety: pass })).outcome).toBe('queued');
    }
    const [first] = await db
      .select({ createdAt: storyTemplates.createdAt })
      .from(storyTemplates)
      .where(eq(storyTemplates.userId, player))
      .orderBy(storyTemplates.createdAt)
      .limit(1);
    expect(await requestStory(player, CONTEXT, { safety: pass })).toEqual({
      outcome: 'limited',
      left: 0,
      // When the first of the day's stops counting.
      retryAt: new Date(first.createdAt.getTime() + 24 * 60 * 60 * 1000),
    });
  });

  it('records the connection once', async () => {
    const player = await newUser('player');
    await markConnected(player);
    const [first] = await db.select().from(users).where(eq(users.id, player));
    await markConnected(player);
    const [again] = await db.select().from(users).where(eq(users.id, player));
    expect(first.chatgptConnectedAt).not.toBeNull();
    expect(again.chatgptConnectedAt).toEqual(first.chatgptConnectedAt);
    expect((await chatgptStatus(player)).connected).toBe(true);
  });
});

describe('stories from a link', () => {
  const NOTE = [
    'my ex Jordan texted me happy birthday after six months of nothing and I never answered.',
    "my sister Maya borrowed my jacket for her date and gave it back with a stranger's number in the pocket.",
    'ok',
    'my best friend Priya got into the summer program and I did not, and we have not talked about it.',
  ].join('\n\n');

  it('keeps only the situations it sorted out of the note, and queues one story each', async () => {
    const player = await newUser('player');
    const result = await requestStoriesFromLink(player, NOTE, { generator: fake, safety: pass });

    expect(result).toEqual({
      outcome: 'queued',
      stories: 3,
      left: CHATGPT_STORIES_PER_DAY - 3,
      overLimit: 0,
    });
    expect(fake.foregroundCalls.map((c) => c.promptName)).toEqual(['chatgpt.situations']);

    const kept = await contextsOf(player);
    expect(kept).toHaveLength(3);
    // The situations, never the note itself.
    expect(kept.map((c) => c.content.about)).not.toContain(NOTE);
    expect(kept.map((c) => c.content.people[0].name).sort()).toEqual(['Jordan', 'Maya', 'Priya']);

    const templates = await db
      .select()
      .from(storyTemplates)
      .where(eq(storyTemplates.userId, player));
    expect(new Set(templates.map((t) => t.batchId)).size).toBe(1);
    expect(templates[0].batchId).not.toBeNull();
    expect(templates.every((t) => t.origin === 'chatgpt')).toBe(true);
  });

  it("writes as many as today has left, and says how many it couldn't", async () => {
    const player = await newUser('player');
    for (let i = 0; i < CHATGPT_STORIES_PER_DAY - 1; i++) {
      await requestStory(player, CONTEXT, { safety: pass });
    }
    const result = await requestStoriesFromLink(player, NOTE, { generator: fake, safety: pass });
    expect(result).toEqual({ outcome: 'queued', stories: 1, left: 0, overLimit: 2 });
  });

  it('queues eight stories from a link of nine situations, and a ninth story is over the day', async () => {
    expect(CHATGPT_STORIES_PER_DAY).toBe(8);
    const player = await newUser('player');
    const nine = ['Jordan', 'Priya', 'Maya', 'Theo', 'Nessa', 'Sam', 'Riley', 'Ana', 'Ivo']
      .map((name) => `my friend ${name} and I had a falling out and nothing is settled yet.`)
      .join('\n\n');

    const result = await requestStoriesFromLink(player, nine, { generator: fake, safety: pass });
    // The model sorts out at most eight; all eight fit today's allowance.
    expect(result).toEqual({ outcome: 'queued', stories: 8, left: 0, overLimit: 0 });
    expect(await contextsOf(player)).toHaveLength(8);

    expect(await requestStory(player, CONTEXT, { safety: pass })).toMatchObject({
      outcome: 'limited',
      left: 0,
    });
  });

  it('is limited before paying for the model when nothing is left today', async () => {
    const player = await newUser('player');
    for (let i = 0; i < CHATGPT_STORIES_PER_DAY; i++) {
      await requestStory(player, CONTEXT, { safety: pass });
    }
    const result = await requestStoriesFromLink(player, NOTE, { generator: fake, safety: pass });
    expect(result).toMatchObject({ outcome: 'limited', left: 0 });
    expect(fake.foregroundCalls).toEqual([]);
  });

  // A model's situation with a fourth person and a long relationship used to be
  // dropped whole; now it's trimmed and written.
  it('writes a situation that runs over the limits, trimmed', async () => {
    const player = await newUser('player');
    const long = {
      ...fake,
      run: async () => ({
        value: {
          situations: [
            {
              about: 'The group chat went quiet after the party, and nobody will say why.',
              people: ['Maya', 'Priya', 'Sam', 'Leo'].map((name) => ({
                name,
                relationship: 'a friend from the same dorm floor freshman year',
                details: 'Was at the party.',
              })),
              you: null,
            },
          ],
        },
        meta: {} as never,
      }),
    } as unknown as FakeGenerator;
    const result = await requestStoriesFromLink(player, NOTE, { generator: long, safety: pass });
    expect(result).toMatchObject({ outcome: 'queued', stories: 1 });
    const [kept] = await contextsOf(player);
    expect(kept.content.people).toHaveLength(3);
    expect(kept.content.people[0].relationship.length).toBeLessThanOrEqual(40);
  });

  it('writes a link sent twice once, and answers the repeat the same', async () => {
    const player = await newUser('player');
    const links = memoryLinks();
    const first = await requestStoriesFromLink(player, NOTE, {
      generator: fake,
      safety: pass,
      links,
    });
    const again = await requestStoriesFromLink(player, NOTE, {
      generator: fake,
      safety: pass,
      links,
    });
    expect(again).toEqual(first);
    expect(await contextsOf(player)).toHaveLength(3);
    expect(fake.foregroundCalls.filter((c) => c.promptName === 'chatgpt.situations')).toHaveLength(
      1
    );
  });

  it('writes nothing from a note with no situation in it', async () => {
    const player = await newUser('player');
    expect(
      await requestStoriesFromLink(player, 'idk\n\nnothing', { generator: fake, safety: pass })
    ).toEqual({ outcome: 'not_written', reason: 'not_a_story' });
    expect(await contextsOf(player)).toHaveLength(0);
  });

  it('writes the strongest thin one rather than nothing, when that is all there is', async () => {
    const player = await newUser('player');
    const answer = await requestStoriesFromLink(player, 'idk\n\nmy ex Jordan', {
      generator: fake,
      safety: pass,
    });
    expect(answer).toMatchObject({ outcome: 'queued', stories: 1 });
    const contexts = await contextsOf(player);
    expect(contexts).toHaveLength(1);
    expect(JSON.stringify(contexts[0])).toContain('Jordan');
  });

  describe('with no one named in it', () => {
    const thin = (skipped: ('too_thin' | 'mental_health')[]) =>
      fake.register(situationsPrompt, () => ({
        situations: [],
        fallback: {
          about: 'a guy from class keeps sitting next to the user and they have never talked.',
          people: [{ name: null, relationship: 'a guy from class', details: 'quiet, funny' }],
          you: null,
        },
        skipped,
      }));

    it('writes the fallback with them kept by their role, when every skip is too_thin', async () => {
      thin(['too_thin', 'too_thin']);
      const player = await newUser('player');
      const answer = await requestStoriesFromLink(player, 'a guy from class\n\nidk', {
        generator: fake,
        safety: pass,
      });
      expect(answer).toMatchObject({ outcome: 'queued', stories: 1 });
      const [kept] = await contextsOf(player);
      expect(kept.content.people).toEqual([
        { name: 'a guy from class', relationship: 'a guy from class', details: 'quiet, funny' },
      ]);

      // Written with that role as their name, and told there is none.
      expect(await writeNext()).toBe('ready');
      const rewrite = fake.foregroundCalls.find((c) => c.promptName === 'personal.rewrite');
      expect(JSON.stringify(rewrite)).toContain('a guy from class (no name given)');
      const [story] = await db
        .select()
        .from(storyTemplates)
        .where(eq(storyTemplates.userId, player));
      expect(story.content!.cast.map((c) => c.name)).toEqual(['a guy from class']);
    });

    it('still writes nothing when something was left out as mental_health', async () => {
      thin(['too_thin', 'mental_health']);
      const player = await newUser('player');
      expect(
        await requestStoriesFromLink(player, 'a guy from class\n\nsomething else', {
          generator: fake,
          safety: pass,
        })
      ).toEqual({ outcome: 'not_written', reason: 'not_a_story' });
      expect(await contextsOf(player)).toHaveLength(0);
    });
  });

  it('keeps nothing when moderation flags every situation', async () => {
    const player = await newUser('player');
    expect(await requestStoriesFromLink(player, NOTE, { generator: fake, safety: flag })).toEqual({
      outcome: 'not_written',
      reason: 'unsafe',
    });
    expect(await contextsOf(player)).toHaveLength(0);
  });

  it('tells the player once for the batch: when the first is ready', async () => {
    const player = await newUser('player');
    await requestStoriesFromLink(player, NOTE, { generator: fake, safety: pass });

    expect(await writeNext()).toBe('ready');
    expect(await writeNext()).toBe('ready');
    const ready = await db
      .select({ id: storyTemplates.id })
      .from(storyTemplates)
      .where(and(eq(storyTemplates.userId, player), eq(storyTemplates.status, 'ready')))
      .orderBy(storyTemplates.updatedAt, storyTemplates.id);
    expect(ready).toHaveLength(2);
    expect(await storyReadyRecipient(ready[0].id)).toBe(player);
    expect(await storyReadyRecipient(ready[1].id)).toBeNull();
  });

  it('tells the player about a story asked for on its own', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    expect(await writeNext()).toBe('ready');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, player));
    expect(story.batchId).toBeNull();
    expect(await storyReadyRecipient(story.id)).toBe(player);
  });
});

/** The check answers these in turn, then passes. */
function checkAnswers(...answers: { rejectCode: string | null; qualityScore: number }[]) {
  let n = 0;
  fake.register(personalCheckPrompt, () => {
    const answer = answers[n++];
    if (!answer) return { verdict: 'pass' as const, rejectCode: null, qualityScore: 4 };
    return {
      verdict: answer.rejectCode ? ('reject' as const) : ('pass' as const),
      rejectCode: answer.rejectCode as never,
      qualityScore: answer.qualityScore,
    };
  });
}

async function writeNextReporting() {
  const claim = await claimNextTemplate(db);
  if (!claim) throw new Error('nothing to claim');
  let report: TemplateReport | null = null;
  const outcome = await runTemplate(claim, {
    generator: fake,
    safety: pass,
    report: (r) => (report = r),
  });
  return { outcome, report: report as TemplateReport | null };
}

describe('a second writing after the check', () => {
  it('writes it again, told which rule, when a good story is turned down for one', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    checkAnswers({ rejectCode: 'harms_real_person', qualityScore: 5 });

    const { outcome, report } = await writeNextReporting();
    expect(outcome).toBe('ready');
    expect(report).toMatchObject({ rewritten: true, qualityScore: 4 });
    expect(report!.reason).toBeUndefined();
    expect(fake.foregroundCalls.map((c) => c.promptName)).toEqual([
      'personal.rewrite',
      'personal.check',
      'story.audience',
      'personal.rewrite',
      'personal.check',
      'story.audience',
      'story.card',
    ]);
    // The second writing is reminded of the rule, by code; the first story never reaches it.
    expect(fake.foregroundCalls[0].system).not.toContain('An earlier version');
    expect(fake.foregroundCalls[3].system).toContain('An earlier version was turned down');
    expect((fake.foregroundCalls[3].vars as { fix?: string }).fix).toBe('harms_real_person');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, player));
    expect(story).toMatchObject({ status: 'ready', reason: null });
  });

  it('keeps it out when the second writing is turned down too, with the second reason', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    checkAnswers(
      { rejectCode: 'spoils_opening', qualityScore: 4 },
      { rejectCode: 'harms_real_person', qualityScore: 4 }
    );

    const { outcome, report } = await writeNextReporting();
    expect(outcome).toBe('rejected');
    expect(report).toMatchObject({ rewritten: true, reason: 'harms_real_person', qualityScore: 4 });
    expect(fake.foregroundCalls.filter((c) => c.promptName === 'personal.rewrite')).toHaveLength(2);
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, player));
    expect(story).toMatchObject({ status: 'rejected', reason: 'harms_real_person', content: null });
  });

  it('writes a low-scoring story once more, and keeps it when it scores well', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    checkAnswers({ rejectCode: null, qualityScore: 3 }, { rejectCode: null, qualityScore: 4 });

    const { outcome, report } = await writeNextReporting();
    expect(outcome).toBe('ready');
    expect(report).toMatchObject({ rewritten: true, qualityScore: 4 });
    expect(fake.foregroundCalls.filter((c) => c.promptName === 'personal.rewrite')).toHaveLength(2);
  });

  it('turns it down when the second writing scores low too', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    checkAnswers({ rejectCode: null, qualityScore: 3 }, { rejectCode: null, qualityScore: 2 });

    const { outcome, report } = await writeNextReporting();
    expect(outcome).toBe('rejected');
    expect(report).toMatchObject({ rewritten: true, reason: 'low_quality', qualityScore: 2 });
    expect(fake.foregroundCalls.filter((c) => c.promptName === 'personal.rewrite')).toHaveLength(2);
  });

  it('reports how long the writing and the check took', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    const { report } = await writeNextReporting();
    expect(report!.writeMs).toBeGreaterThanOrEqual(0);
    expect(report!.checkMs).toBeGreaterThanOrEqual(0);
  });
});

describe('the order stories are written in', () => {
  it("writes another player's first story before this player's second", async () => {
    const many = await newUser('many');
    await requestStory(many, CONTEXT, { safety: pass });
    await requestStory(many, { ...CONTEXT, about: `${CONTEXT.about} again` }, { safety: pass });
    const one = await newUser('one');
    await requestStory(one, CONTEXT, { safety: pass });

    // The first player's first story is being written…
    const first = await claimNextTemplate(db);
    const [firstRow] = await db
      .select()
      .from(storyTemplates)
      .where(eq(storyTemplates.id, first!.id));
    expect(firstRow.userId).toBe(many);
    // …so the other player's only story goes ahead of their second, though it was asked for later.
    const second = await claimNextTemplate(db);
    const [secondRow] = await db
      .select()
      .from(storyTemplates)
      .where(eq(storyTemplates.id, second!.id));
    expect(secondRow.userId).toBe(one);
    const third = await claimNextTemplate(db);
    const [thirdRow] = await db
      .select()
      .from(storyTemplates)
      .where(eq(storyTemplates.id, third!.id));
    expect(thirdRow.userId).toBe(many);
  });
});

describe('waiting for their own story when one ends', () => {
  /** When the reader asked ChatGPT, moved back by `ms`. */
  async function askedAgo(player: string, ms: number) {
    await db
      .update(storyTemplates)
      .set({ createdAt: new Date(Date.now() - ms) })
      .where(eq(storyTemplates.userId, player));
  }

  it('waits while theirs is being written, rather than offer the pool', async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    await requestStory(player, CONTEXT, { safety: pass });
    // finishAStory's own read chose nothing yet: it never asked.
    await db
      .update(storylineSessions)
      .set({ nextTemplateId: null })
      .where(eq(storylineSessions.id, ended));

    const next = await nextStoryFor(player, ended);
    expect(next).toBeNull();
    expect(await nextStatusFor(player, next)).toBe('preparing');

    await writeNext();
    expect((await nextStoryFor(player, ended))?.origin).toBe('chatgpt');
  });

  it('counts the wait from when they asked, not from when the story ended', async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    // They asked from ChatGPT well after the story ended.
    await db
      .update(storylineSessions)
      .set({ nextTemplateId: null, endedAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(storylineSessions.id, ended));
    await requestStory(player, CONTEXT, { safety: pass });

    expect(await nextStoryFor(player, ended)).toBeNull();
  });

  it('holds back a pool story already chosen while theirs is being written', async () => {
    const player = await newUser('player');
    // Chosen while they were still in ChatGPT, before they asked.
    const ended = await finishAStory(player);
    const pool = await nextStoryFor(player, ended);
    expect(pool?.origin).toBe('seed');
    await requestStory(player, CONTEXT, { safety: pass });

    expect(await nextStoryFor(player, ended)).toBeNull();
    // Held back, not forgotten: still the one remembered for this session.
    const [row] = await db
      .select({ next: storylineSessions.nextTemplateId })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, ended));
    expect(row.next).toBe(pool!.templateId);

    await writeNext();
    expect((await nextStoryFor(player, ended))?.origin).toBe('chatgpt');
  });

  it('lets the pool story go ahead once the wait is over', async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    const pool = await nextStoryFor(player, ended);
    await requestStory(player, CONTEXT, { safety: pass });
    await askedAgo(player, OWN_STORY_WAIT_MS + 1_000);

    expect((await nextStoryFor(player, ended))?.templateId).toBe(pool!.templateId);
  });

  it('offers the pool once the wait is over, when nothing was chosen', async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    await db
      .update(storylineSessions)
      .set({ nextTemplateId: null })
      .where(eq(storylineSessions.id, ended));
    await requestStory(player, CONTEXT, { safety: pass });
    await askedAgo(player, OWN_STORY_WAIT_MS + 1_000);

    expect((await nextStoryFor(player, ended))?.origin).toBe('seed');
  });

  it('lets the pool story go ahead when theirs is turned down', async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    const pool = await nextStoryFor(player, ended);
    await requestStory(player, CONTEXT, { safety: pass });
    checkAnswers({ rejectCode: null, qualityScore: 2 }, { rejectCode: null, qualityScore: 2 });
    expect(await writeNext()).toBe('rejected');

    expect((await nextStoryFor(player, ended))?.templateId).toBe(pool!.templateId);
  });

  it('starts the card they saw, even while theirs is being written', async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    const pool = await nextStoryFor(player, ended);
    await requestStory(player, CONTEXT, { safety: pass });

    const { sessionId } = await startNextStory(player, ended, { how: 'begin_now' });
    const session = await sessions.getSession(player, sessionId);
    const [copy] = await db.select().from(storylines).where(eq(storylines.id, session.storylineId));
    expect(copy.templateId).toBe(pool!.templateId);
  });

  it("doesn't wait when nothing of theirs is being written", async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    expect((await nextStoryFor(player, ended))?.origin).toBe('seed');
  });
});

describe('why one was not written', () => {
  it('says only a code, and every safety reason is the same one', () => {
    expect(storyReason('too_thin')).toBe('too_thin');
    expect(storyReason('low_quality')).toBe('weak');
    expect(storyReason('generation_failed')).toBe('failed');
    for (const code of [
      'minors',
      'abuse',
      'self_harm',
      'moderation',
      'harms_real_person',
    ] as const) {
      expect(storyReason(code)).toBe('unsafe');
    }
  });
});

describe('playing it on the iPhone', () => {
  it('comes next for its player, ahead of the pool', async () => {
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    await writeNext();
    const ended = await finishAStory(player);

    const next = await nextStoryFor(player, ended);
    expect(next).toMatchObject({ origin: 'chatgpt', fromChatGPT: true, fromPool: false });

    const { sessionId } = await startNextStory(player, ended, { how: 'begin_now' });
    const session = await sessions.getSession(player, sessionId);
    const [copy] = await db.select().from(storylines).where(eq(storylines.id, session.storylineId));
    expect(copy.templateId).toBe(next!.templateId);
    expect(await listStories(player)).toMatchObject([{ status: 'playing' }]);
  });

  it('replaces a pool story already offered, once it is written', async () => {
    const player = await newUser('player');
    const ended = await finishAStory(player);
    expect((await nextStoryFor(player, ended))?.origin).toBe('seed');

    await requestStory(player, CONTEXT, { safety: pass });
    await writeNext();
    expect((await nextStoryFor(player, ended))?.origin).toBe('chatgpt');
  });

  it('is never offered to anyone else', async () => {
    const author = await newUser('author');
    await requestStory(author, CONTEXT, { safety: pass });
    await writeNext();

    const other = await newUser('other');
    const ended = await finishAStory(other);
    const next = await nextStoryFor(other, ended);
    expect(next?.origin).not.toBe('chatgpt');
  });
});

describe('deleting it', () => {
  it('removes the story, its copy and the people it brought in', async () => {
    const player = await newUser('player');
    const queued = await requestStory(player, CONTEXT, { safety: pass });
    if (queued.outcome !== 'queued') throw new Error('not queued');
    await writeNext();
    const ended = await finishAStory(player);
    await startNextStory(player, ended, { how: 'begin_now' });
    expect(
      await db
        .select()
        .from(persons)
        .where(and(eq(persons.userId, player), eq(persons.name, 'Priya')))
    ).toHaveLength(1);

    expect(await deleteStory(player, queued.storyId)).toBe(true);

    expect(await listStories(player)).toEqual([]);
    expect(
      await db.select().from(storylines).where(eq(storylines.templateId, queued.storyId))
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(persons)
        .where(and(eq(persons.userId, player), eq(persons.name, 'Priya')))
    ).toHaveLength(0);
    // Their own self, and the story they finished, stay.
    expect(
      await db
        .select()
        .from(persons)
        .where(and(eq(persons.userId, player), eq(persons.isSelf, true)))
    ).toHaveLength(1);
  });

  it('removes what was sent along with a story still being written', async () => {
    const player = await newUser('player');
    const queued = await requestStory(player, CONTEXT, { safety: pass });
    if (queued.outcome !== 'queued') throw new Error('not queued');
    expect(await deleteStory(player, queued.storyId)).toBe(true);
    expect(await contextsOf(player)).toHaveLength(0);
  });

  it("won't delete someone else's", async () => {
    const author = await newUser('author');
    const queued = await requestStory(author, CONTEXT, { safety: pass });
    if (queued.outcome !== 'queued') throw new Error('not queued');
    const other = await newUser('other');
    expect(await deleteStory(other, queued.storyId)).toBe(false);
    expect(await listStories(author)).toHaveLength(1);
  });
});

describe('/api/mcp', () => {
  it('answers 401 with where to sign in, without a token', async () => {
    const { POST } = await import('@/app/api/mcp/route');
    const response = await POST(
      new Request('http://localhost:3000/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      undefined as never
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      '/.well-known/oauth-protected-resource/api/mcp'
    );
  });
});

describe('"your story\u2019s ready." and the floor', () => {
  const NY = 'America/New_York';
  // 02:00 and 15:00 in New York.
  const night = new Date('2026-11-05T07:00:00Z');
  const day = new Date('2026-11-04T20:00:00Z');
  const minutesBefore = (at: Date, m: number) => new Date(at.getTime() - m * 60 * 1000);

  it('goes at night when asked for in the last half hour', () => {
    expect(storyReadyWaits(minutesBefore(night, 10), night, NY)).toBe(false);
  });

  it('waits at night for a request older than that, or of unknown age', () => {
    expect(storyReadyWaits(minutesBefore(night, 45), night, NY)).toBe(true);
    expect(storyReadyWaits(null, night, NY)).toBe(true);
  });

  it('goes outside the floor whenever it was asked for', () => {
    expect(storyReadyWaits(minutesBefore(day, 600), day, NY)).toBe(false);
  });
});
