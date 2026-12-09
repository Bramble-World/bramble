import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, inArray, isNull, like, ne, notInArray } from 'drizzle-orm';
import { db } from '@/index';
import { persons, storylines, storylineSessions, storyTemplates, users } from '@/db/schema/tables';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { registerFixtures } from '@/lib/ai/fixtures';
import { audiencePrompt } from '@/lib/ai/prompts/audience.prompt';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { seedPool } from '@/lib/pool/seed-pool';
import type { StoryTemplate } from '@/lib/pool/template';
import { saveRebornAnswer } from '../onboarding/reborn-answers.service';
import { advanceSession, commitChoice } from '../generation/turns.service';
import * as sessions from '../sessions/sessions.service';
import { claimNextTemplate } from './pool.writer';
import { runTemplate } from './pool.job';
import { instantiateTemplate, nextStoryFor, youGenderFor } from './next.service';
import { judgePoolAudience } from './audience.service';

/**
 * The audience check (`story.audience`) against a real database and the fake
 * model: the audit retires adult life and records who "you" is, new stories
 * are judged in the pool job, and the next story respects it.
 */

const CLERK = 'user_audience_';
const pass = async () => ({ flagged: false });
const ANSWER = 'my piano teacher Mrs Adeyemi told me to apply to the conservatory in Leeds';

let fake: FakeGenerator;

/** A story whose title says what the fake judge makes of it. */
function storyTitled(title: string): StoryTemplate {
  return { ...(SEED_STORIES['close-friends'] as StoryTemplate), title };
}

/** The fake judge reads the title: "adult …" is adult life, "… she" / "… he" genders you. */
function judgeByTitle() {
  fake.register(audiencePrompt, ({ vars }) => {
    const title = vars.story.title;
    return {
      verdict: title.startsWith('adult') ? ('adult_life' as const) : ('fits' as const),
      youPronouns: title.endsWith(' she')
        ? ('she' as const)
        : title.endsWith(' he')
          ? ('he' as const)
          : null,
    };
  });
}

async function newUser(name: string, pronouns: 'he' | 'she' | 'they' | null = null) {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@audience.local` })
    .returning({ id: users.id });
  await db.insert(persons).values({ userId: user.id, name: 'You', isSelf: true, pronouns });
  return user.id;
}

/** A ready story, by an author, judged or not. */
async function readyTemplate(
  origin: 'reborn' | 'chatgpt',
  userId: string,
  title: string,
  judged: { youPronouns: 'he' | 'she' | 'they' | null } | null = null
) {
  const [row] = await db
    .insert(storyTemplates)
    .values({
      origin,
      userId,
      status: 'ready',
      content: storyTitled(title),
      youPronouns: judged?.youPronouns ?? null,
      audienceCheckedAt: judged ? new Date() : null,
    })
    .returning({ id: storyTemplates.id });
  return row.id;
}

async function templateRow(id: string) {
  const [row] = await db.select().from(storyTemplates).where(eq(storyTemplates.id, id));
  return row;
}

/** Everything ready and unjudged outside this suite counts as judged, so counts are this suite's. */
async function onlyThese(ids: string[]) {
  await db
    .update(storyTemplates)
    .set({ audienceCheckedAt: new Date() })
    .where(
      and(
        notInArray(storyTemplates.id, ids),
        eq(storyTemplates.status, 'ready'),
        isNull(storyTemplates.audienceCheckedAt)
      )
    );
}

/** Plays a seed to its ending at beat 2; the ended session. */
async function finishAStory(userId: string) {
  const [seed] = await db
    .select({ id: storyTemplates.id })
    .from(storyTemplates)
    .where(eq(storyTemplates.slug, 'close-friends'));
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, seed.id, SEED_STORIES['close-friends'])
  );
  const session = await sessions.getSession(userId, sessionId);
  await db.update(storylines).set({ targetBeats: 6 }).where(eq(storylines.id, session.storylineId));
  const first = await advanceSession(userId, sessionId, { generator: fake });
  await commitChoice(userId, first.id, first.choices[0].id);
  const ending = await advanceSession(userId, sessionId, { generator: fake });
  expect(ending.isEnding).toBe(true);
  return sessionId;
}

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  fake = createFakeGenerator();
  registerFixtures(fake);
  judgeByTitle();
});

describe('the audit (judge-pool-audience)', () => {
  it('writes nothing on a dry run, and says what a real run would do', async () => {
    const author = await newUser('author');
    const ids = [
      await readyTemplate('reborn', author, 'adult wedding'),
      await readyTemplate('reborn', author, 'the party she'),
      await readyTemplate('reborn', author, 'the party'),
    ];
    await onlyThese(ids);
    const before = await db.select().from(storyTemplates).where(inArray(storyTemplates.id, ids));

    const result = await judgePoolAudience({ generator: fake, dryRun: true });

    expect(result).toMatchObject({
      owed: 3,
      queued: 3,
      fits: 2,
      adult_life: 1,
      adult_life_reborn: 1,
      you_she: 1,
      you_anyone: 1,
      failed: 0,
    });
    const after = await db.select().from(storyTemplates).where(inArray(storyTemplates.id, ids));
    expect(after).toEqual(before);
  });

  it('retires adult life, records who "you" is, and never judges a story twice', async () => {
    const author = await newUser('author');
    const adult = await readyTemplate('reborn', author, 'adult mortgage');
    const she = await readyTemplate('reborn', author, 'the party she');
    const anyone = await readyTemplate('reborn', author, 'the party');
    await onlyThese([adult, she, anyone]);

    expect(await judgePoolAudience({ generator: fake })).toMatchObject({
      owed: 3,
      fits: 2,
      adult_life: 1,
    });
    expect(await templateRow(adult)).toMatchObject({ status: 'rejected', reason: 'adult_life' });
    expect((await templateRow(adult)).audienceCheckedAt).not.toBeNull();
    expect(await templateRow(she)).toMatchObject({ status: 'ready', youPronouns: 'she' });
    expect(await templateRow(anyone)).toMatchObject({ status: 'ready', youPronouns: null });
    expect((await templateRow(anyone)).audienceCheckedAt).not.toBeNull();

    const calls = fake.calls.length;
    expect(await judgePoolAudience({ generator: fake })).toMatchObject({ owed: 0, queued: 0 });
    expect(fake.calls.length).toBe(calls);
  });

  it('honours --limit', async () => {
    const author = await newUser('author');
    const ids = [
      await readyTemplate('reborn', author, 'one'),
      await readyTemplate('reborn', author, 'two'),
    ];
    await onlyThese(ids);
    expect(await judgePoolAudience({ generator: fake, limit: 1 })).toMatchObject({
      owed: 2,
      queued: 1,
      fits: 1,
    });
  });

  it("retires a player's own ChatGPT story for adult life, and only records who they are", async () => {
    const player = await newUser('player');
    const adult = await readyTemplate('chatgpt', player, 'adult business');
    const he = await readyTemplate('chatgpt', player, 'my summer he');
    await onlyThese([adult, he]);

    expect(await judgePoolAudience({ generator: fake })).toMatchObject({
      adult_life: 1,
      adult_life_chatgpt: 1,
      you_he: 1,
    });
    expect(await templateRow(adult)).toMatchObject({ status: 'rejected', reason: 'adult_life' });
    expect(await templateRow(he)).toMatchObject({ status: 'ready', youPronouns: 'he' });
  });

  it('counts a failed judgment and leaves the story ready and unjudged, for the next run', async () => {
    const author = await newUser('author');
    const id = await readyTemplate('reborn', author, 'the party');
    await onlyThese([id]);
    fake.register(audiencePrompt, () => {
      throw new Error('upstream down');
    });

    expect(await judgePoolAudience({ generator: fake })).toMatchObject({ failed: 1 });
    expect(await templateRow(id)).toMatchObject({ status: 'ready', audienceCheckedAt: null });
  });
});

describe('seeds', () => {
  it("carry the team's own verdict, so the audit never judges one", async () => {
    await seedPool(db);
    const seeds = await db.select().from(storyTemplates).where(eq(storyTemplates.origin, 'seed'));
    for (const seed of seeds.filter((s) => s.slug && s.slug in SEED_STORIES)) {
      expect(seed.audienceCheckedAt, seed.slug!).not.toBeNull();
    }
  });

  it('a seed retired for adult life stays retired when the seeds are written again', async () => {
    await seedPool(db);
    await db
      .update(storyTemplates)
      .set({ status: 'rejected', reason: 'adult_life' })
      .where(eq(storyTemplates.slug, 'two-tickets'));
    try {
      await seedPool(db);
      const [after] = await db
        .select()
        .from(storyTemplates)
        .where(eq(storyTemplates.slug, 'two-tickets'));
      expect(after).toMatchObject({ status: 'rejected', reason: 'adult_life' });
    } finally {
      await db
        .update(storyTemplates)
        .set({ status: 'ready', reason: null })
        .where(eq(storyTemplates.slug, 'two-tickets'));
    }
  });
});

describe('new stories in the pool job', () => {
  async function writeNext() {
    await db
      .update(storyTemplates)
      .set({ nextAttemptAt: null })
      .where(eq(storyTemplates.status, 'pending'));
    const claim = await claimNextTemplate(db);
    if (!claim) throw new Error('nothing to claim');
    return runTemplate(claim, { generator: fake, safety: pass });
  }

  async function authorsStory() {
    const author = await newUser('author');
    await saveRebornAnswer(author, { question: 1, role: null, text: ANSWER }, pass);
    return author;
  }

  it('judges a story beside its check and records who "you" is', async () => {
    fake.register(audiencePrompt, () => ({
      verdict: 'fits' as const,
      youPronouns: 'she' as const,
    }));
    const author = await authorsStory();

    expect(await writeNext()).toBe('ready');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, author));
    expect(story).toMatchObject({ status: 'ready', youPronouns: 'she' });
    expect(story.audienceCheckedAt).not.toBeNull();
    expect(fake.calls.map((c) => c.promptName)).toContain('story.audience');
  });

  it('keeps adult life out of the pool, and nothing written with it', async () => {
    fake.register(audiencePrompt, () => ({ verdict: 'adult_life' as const, youPronouns: null }));
    const author = await authorsStory();

    expect(await writeNext()).toBe('rejected');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, author));
    expect(story).toMatchObject({ status: 'rejected', reason: 'adult_life', content: null });
  });

  it('never holds a story back for a judgment that fails: ready, unjudged', async () => {
    fake.register(audiencePrompt, () => {
      throw new Error('upstream down');
    });
    const author = await authorsStory();

    expect(await writeNext()).toBe('ready');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, author));
    expect(story).toMatchObject({ status: 'ready', audienceCheckedAt: null, youPronouns: null });
  });
});

describe('who the next story is for', () => {
  it("offers a gendered story only to the player it's written for", () => {
    expect(youGenderFor('she')).toBe('she');
    expect(youGenderFor('he')).toBe('he');
    expect(youGenderFor('they')).toBeNull();
    expect(youGenderFor(null)).toBeNull();
  });

  // Another player's stories go before seeds, so a gendered one is offered
  // first to whoever it fits, and passed over for a seed by anyone else.
  for (const [pronouns, offered] of [
    ['she', true],
    ['he', false],
    ['they', false],
    [null, false],
  ] as const) {
    it(`${offered ? 'offers' : 'never offers'} a story written for a girl to a player who is ${pronouns ?? 'unsaid'}`, async () => {
      const author = await newUser('author');
      const she = await readyTemplate('reborn', author, 'the party she', { youPronouns: 'she' });
      const player = await newUser('player', pronouns);
      const ended = await finishAStory(player);

      const next = await nextStoryFor(player, ended);
      if (offered) expect(next?.templateId).toBe(she);
      else {
        expect(next).not.toBeNull();
        expect(next?.templateId).not.toBe(she);
      }
    });
  }

  it('offers a story written for anyone to everyone, whoever they are', async () => {
    const author = await newUser('author');
    const anyone = await readyTemplate('reborn', author, 'the party', { youPronouns: null });
    const player = await newUser('player', 'he');
    const ended = await finishAStory(player);

    expect((await nextStoryFor(player, ended))?.templateId).toBe(anyone);
  });

  it('falls back on the whole pool rather than leave a player with no next story', async () => {
    const author = await newUser('author');
    const she = await readyTemplate('reborn', author, 'the party she', { youPronouns: 'she' });
    const player = await newUser('player', 'he');
    const ended = await finishAStory(player);
    // Every other ready pool story is written for a girl too, for this test only.
    const others = await db
      .select({ id: storyTemplates.id })
      .from(storyTemplates)
      .where(
        and(
          eq(storyTemplates.status, 'ready'),
          ne(storyTemplates.id, she),
          notInArray(storyTemplates.origin, ['chatgpt', 'duet']),
          isNull(storyTemplates.youPronouns)
        )
      );
    const otherIds = others.map((o) => o.id);
    await db
      .update(storyTemplates)
      .set({ youPronouns: 'she' })
      .where(inArray(storyTemplates.id, otherIds));
    try {
      const next = await nextStoryFor(player, ended);
      expect(next).not.toBeNull();
    } finally {
      await db
        .update(storyTemplates)
        .set({ youPronouns: null })
        .where(inArray(storyTemplates.id, otherIds));
    }
  });

  it('chooses again when the story already offered is retired for adult life', async () => {
    const author = await newUser('author');
    const adult = await readyTemplate('reborn', author, 'adult lease');
    const player = await newUser('player');
    const ended = await finishAStory(player);
    expect((await nextStoryFor(player, ended))?.templateId).toBe(adult);

    await onlyThese([adult]);
    await judgePoolAudience({ generator: fake });
    expect(await templateRow(adult)).toMatchObject({ status: 'rejected', reason: 'adult_life' });

    const next = await nextStoryFor(player, ended);
    expect(next).not.toBeNull();
    expect(next?.templateId).not.toBe(adult);
    const [row] = await db
      .select({ next: storylineSessions.nextTemplateId })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, ended));
    expect(row.next).toBe(next?.templateId);
  });
});
