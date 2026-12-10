import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, isNull, like, notInArray } from 'drizzle-orm';

// The storyteller's switches, per test: off unless a test turns them on.
const flags = vi.hoisted(() => ({
  STORYTELLER: 'off' as 'admins' | 'on' | 'off',
  LIFE_STATE: 'off' as 'admins' | 'on' | 'off',
}));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: new Proxy(actual.env, {
      get: (target, key) =>
        key === 'STORYTELLER' || key === 'LIFE_STATE' ? flags[key] : Reflect.get(target, key),
    }),
  };
});

import { db } from '@/index';
import { persons, storylines, storylineSessions, storyTemplates, users } from '@/db/schema/tables';
import { createFakeGenerator, FakeGenerator, type Generator } from '@/lib/ai';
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
import {
  instantiateTemplate,
  nextStoryFor,
  startNextStory,
  writtenForYou,
  youGenderFor,
} from './next.service';
import {
  judgeAudience,
  judgePoolAudience,
  parseAudienceArgs,
  URGENT_DEADLINE_MS,
} from './audience.service';
import { requestStory } from '../chatgpt/chatgpt.service';
import type { ChatGPTContext } from '@/lib/chatgpt/context';

/**
 * The audience check (`story.audience`) against a real database and the fake
 * model: the audit retires adult life and records who "you" is, new stories
 * are judged in the pool job, and the next story respects it.
 */

const CLERK = 'user_audience_';
const pass = async () => ({ flagged: false });
const ANSWER = 'my piano teacher Mrs Adeyemi told me to apply to the conservatory in Leeds';
const CONTEXT: ChatGPTContext = {
  about:
    'my best friend Priya and I applied to the same summer program and only she got in. she keeps asking if we are ok and I keep saying yes.',
  people: [{ name: 'Priya', relationship: 'best friend', details: 'we met in seventh grade' }],
  you: 'a junior in high school',
};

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

/**
 * Marks every ready pool story but these as played by this player: rows of
 * their own, so the deck is narrowed without changing anything shared.
 */
async function playEverythingBut(player: string, keep: string[]) {
  const others = await db
    .select({ id: storyTemplates.id })
    .from(storyTemplates)
    .where(
      and(
        eq(storyTemplates.status, 'ready'),
        notInArray(storyTemplates.id, keep),
        notInArray(storyTemplates.origin, ['chatgpt', 'duet'])
      )
    );
  const played = await db
    .select({ templateId: storylines.templateId })
    .from(storylines)
    .where(eq(storylines.userId, player));
  const already = new Set(played.map((p) => p.templateId));
  const owed = others.filter((o) => !already.has(o.id));
  if (owed.length) {
    await db.insert(storylines).values(
      owed.map((o) => ({
        userId: player,
        title: 'played',
        sourceSurface: 'pool',
        templateId: o.id,
      }))
    );
  }
}

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

beforeEach(async () => {
  flags.STORYTELLER = 'off';
  flags.LIFE_STATE = 'off';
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

    const calls = fake.foregroundCalls.length;
    expect(await judgePoolAudience({ generator: fake })).toMatchObject({ owed: 0, queued: 0 });
    expect(fake.foregroundCalls.length).toBe(calls);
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

  it("never retires a player's own ChatGPT story, and only records who they are", async () => {
    const player = await newUser('player');
    const adult = await readyTemplate('chatgpt', player, 'adult business she');
    const he = await readyTemplate('chatgpt', player, 'my summer he');
    await onlyThese([adult, he]);

    expect(await judgePoolAudience({ generator: fake })).toMatchObject({
      adult_life: 0,
      adult_life_kept: 1,
      you_he: 1,
      you_she: 1,
    });
    expect(await templateRow(adult)).toMatchObject({
      status: 'ready',
      reason: null,
      youPronouns: 'she',
    });
    expect((await templateRow(adult)).audienceCheckedAt).not.toBeNull();
    expect(await templateRow(he)).toMatchObject({ status: 'ready', youPronouns: 'he' });
  });

  it('counts a story it cannot read as unreadable, and never sends it to the model', async () => {
    const author = await newUser('author');
    const [row] = await db
      .insert(storyTemplates)
      .values({
        origin: 'reborn',
        userId: author,
        status: 'ready',
        content: { title: 'half a story' } as unknown as StoryTemplate,
      })
      .returning({ id: storyTemplates.id });
    await onlyThese([row.id]);

    expect(await judgePoolAudience({ generator: fake })).toMatchObject({ unreadable: 1 });
    expect(fake.foregroundCalls).toHaveLength(0);
  });

  it("waits and tries again on the provider's 429s", async () => {
    const author = await newUser('author');
    const id = await readyTemplate('reborn', author, 'the party she');
    await onlyThese([id]);
    let refusals = 2;
    const busy = {
      ...fake,
      run: (spec, vars, opts) => {
        if (refusals-- > 0) throw Object.assign(new Error('busy'), { statusCode: 429 });
        return fake.run(spec, vars, opts);
      },
    } as Generator;
    const waits: number[] = [];

    expect(
      await judgePoolAudience({ generator: busy, sleep: async (ms) => void waits.push(ms) })
    ).toMatchObject({ fits: 1, failed: 0 });
    expect(waits).toEqual([30_000, 60_000]);
    expect(await templateRow(id)).toMatchObject({ youPronouns: 'she' });
  });

  it('samples at random on a dry run with a limit, and writes nothing', async () => {
    const author = await newUser('author');
    const ids = [
      await readyTemplate('reborn', author, 'one'),
      await readyTemplate('reborn', author, 'two'),
      await readyTemplate('reborn', author, 'three'),
    ];
    await onlyThese(ids);
    const firsts = new Set<string>();
    for (let i = 0; i < 12; i++) {
      fake.calls.length = 0;
      await judgePoolAudience({ generator: fake, dryRun: true, limit: 1 });
      firsts.add((fake.foregroundCalls[0].vars as { story: StoryTemplate }).story.title);
    }
    expect(firsts.size).toBeGreaterThan(1);
    const rows = await db.select().from(storyTemplates).where(inArray(storyTemplates.id, ids));
    expect(rows.every((r) => r.audienceCheckedAt === null)).toBe(true);
  });

  it('reads --limit N and --limit=N, and refuses anything else', () => {
    expect(parseAudienceArgs([])).toEqual({ dryRun: false });
    expect(parseAudienceArgs(['--dry-run', '--limit', '50'])).toEqual({ dryRun: true, limit: 50 });
    expect(parseAudienceArgs(['--limit=50'])).toEqual({ dryRun: false, limit: 50 });
    for (const bad of [
      ['--limit'],
      ['--limit=0'],
      ['--limit=ten'],
      ['--limit', '-3'],
      ['--dryrun'],
      ['--limit=5', '--limit=6'],
    ]) {
      expect(parseAudienceArgs(bad), bad.join(' ')).toBeNull();
    }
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
    expect(fake.foregroundCalls.map((c) => c.promptName)).toContain('story.audience');
  });

  it('keeps adult life out of the pool, and nothing written with it', async () => {
    fake.register(audiencePrompt, () => ({ verdict: 'adult_life' as const, youPronouns: null }));
    const author = await authorsStory();

    expect(await writeNext()).toBe('rejected');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, author));
    expect(story).toMatchObject({ status: 'rejected', reason: 'adult_life', content: null });
  });

  it("judges a player's ChatGPT story at the normal tier, and never keeps it out for adult life", async () => {
    fake.register(audiencePrompt, () => ({
      verdict: 'adult_life' as const,
      youPronouns: 'she' as const,
    }));
    const player = await newUser('player');
    await requestStory(player, CONTEXT, { safety: pass });
    const stages: string[] = [];
    const watching = {
      ...fake,
      run: (spec, vars, opts) => {
        if (spec.name === 'story.audience') stages.push(spec.stage);
        return fake.run(spec, vars, opts);
      },
    } as Generator;

    await db
      .update(storyTemplates)
      .set({ nextAttemptAt: null })
      .where(eq(storyTemplates.status, 'pending'));
    const claim = (await claimNextTemplate(db))!;
    expect(await runTemplate(claim, { generator: watching, safety: pass })).toBe('ready');
    const [story] = await db.select().from(storyTemplates).where(eq(storyTemplates.userId, player));
    expect(story).toMatchObject({ status: 'ready', reason: null, youPronouns: 'she' });
    expect(story.audienceCheckedAt).not.toBeNull();
    expect(stages).toEqual(['audience']);
  });

  it('judges a pool story at flex', async () => {
    await authorsStory();
    const stages: string[] = [];
    const watching = {
      ...fake,
      run: (spec, vars, opts) => {
        if (spec.name === 'story.audience') stages.push(spec.stage);
        return fake.run(spec, vars, opts);
      },
    } as Generator;
    await db
      .update(storyTemplates)
      .set({ nextAttemptAt: null })
      .where(eq(storyTemplates.status, 'pending'));
    const claim = (await claimNextTemplate(db))!;
    expect(await runTemplate(claim, { generator: watching, safety: pass })).toBe('ready');
    expect(stages).toEqual(['audienceFlex']);
  });

  it('gives up on the judge for a waiting player after 15 s, and goes on unjudged', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const hanging = {
        ...fake,
        run: (_spec, _vars, opts) =>
          new Promise((_, reject) =>
            opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          ),
      } as Generator;
      let settled = false;
      const judged = judgeAudience(storyTitled('the party'), {
        generator: hanging,
        urgent: true,
      }).finally(() => (settled = true));
      await vi.advanceTimersByTimeAsync(URGENT_DEADLINE_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await judged).toBeNull();
    } finally {
      vi.useRealTimers();
    }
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
    expect(writtenForYou({ origin: 'reborn', youPronouns: 'she' }, 'he')).toBe(false);
    expect(writtenForYou({ origin: 'reborn', youPronouns: null }, 'he')).toBe(true);
    expect(writtenForYou({ origin: 'chatgpt', youPronouns: 'she' }, null)).toBe(true);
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
    // Every other ready pool story counts as played by this player (theirs
    // alone: nothing shared is changed), so only the girl's story is left.
    await playEverythingBut(player, [she]);
    const log = vi.spyOn(console, 'log');
    try {
      const next = await nextStoryFor(player, ended);
      expect(next?.templateId).toBe(she);
      const fallbacks = log.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes('"next_story_you_fallback"'));
      expect(fallbacks).toHaveLength(1);
      expect(JSON.parse(fallbacks[0])).toEqual({
        event: 'next_story_you_fallback',
        sessionId: ended,
        candidates: 1,
      });
      // Read again, the card stays: nothing written for him has appeared.
      expect((await nextStoryFor(player, ended))?.templateId).toBe(she);
    } finally {
      log.mockRestore();
    }
  });

  it('chooses again when the story already offered turns out not to be written for them', async () => {
    const author = await newUser('author');
    const unjudged = await readyTemplate('reborn', author, 'the party she');
    const player = await newUser('player', 'he');
    const ended = await finishAStory(player);
    expect((await nextStoryFor(player, ended))?.templateId).toBe(unjudged);

    // Judged since: it writes "you" as a girl.
    await onlyThese([unjudged]);
    await judgePoolAudience({ generator: fake });
    expect(await templateRow(unjudged)).toMatchObject({ status: 'ready', youPronouns: 'she' });

    const next = await nextStoryFor(player, ended);
    expect(next).not.toBeNull();
    expect(next?.templateId).not.toBe(unjudged);
    const started = await startNextStory(player, ended, { how: 'countdown' });
    const session = await sessions.getSession(player, started.sessionId);
    const [copy] = await db
      .select({ templateId: storylines.templateId })
      .from(storylines)
      .where(eq(storylines.id, session.storylineId));
    expect(copy.templateId).toBe(next?.templateId);
  });

  it("the storyteller's deck is the same filtered deck", async () => {
    flags.STORYTELLER = 'on';
    flags.LIFE_STATE = 'on';
    const author = await newUser('author');
    const she = await readyTemplate('reborn', author, 'the party she', { youPronouns: 'she' });
    const anyone = await readyTemplate('reborn', author, 'the party', { youPronouns: null });
    // Three players, each with only these two stories left: the storyteller
    // weighs both, so without the filter it would hand him hers about half
    // the time.
    for (const name of ['he_1', 'he_2', 'he_3']) {
      const player = await newUser(name, 'he');
      const ended = await finishAStory(player);
      await playEverythingBut(player, [she, anyone]);
      expect((await nextStoryFor(player, ended))?.templateId, name).toBe(anyone);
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
