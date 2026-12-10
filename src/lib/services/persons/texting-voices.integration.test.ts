import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, like } from 'drizzle-orm';
import { db } from '@/index';
import { characters, persons, storylineSessions, storyTemplates, users } from '@/db/schema/tables';
import { createFakeGenerator, type FakeGenerator } from '@/lib/ai';
import { FIXTURE_TEXTING, registerFixtures } from '@/lib/ai/fixtures';
import { textingPrompt } from '@/lib/ai/prompts/texting.prompt';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { storyTemplateSchema, type StoryTemplate } from '@/lib/pool/template';
import { readTexting, textingIsCurrent, type TextingProfile } from '@/lib/voices/texting';
import { instantiateTemplate } from '../pool/next.service';
import { assembleStorylineContext } from '../generation/context.reader';
import { advanceSession, commitChoice } from '../generation/turns.service';
import { fillTexting } from './texting';
import {
  backfillTextingVoices,
  ensureTextingVoices,
  resetTextingVoices,
} from './texting-voices.service';

/**
 * Texting profiles against a real database: a story's profile is carried onto
 * its people and never over one they already have, anyone without one gets one
 * once, after a beat and never in its way, and the backfill does each once.
 */

const CLERK = 'user_texting_voices_';
const SLUG = 'texting-voices-test-';
const [HYPE, MOM, DRY] = FIXTURE_TEXTING;

let fake: FakeGenerator;

async function newUser(name: string) {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@texting.local` })
    .returning({ id: users.id });
  await db.insert(persons).values({ userId: user.id, name: 'You', isSelf: true });
  return user.id;
}

/** A seed with no texting profiles, as a story written before them. */
function withoutTexting(story: StoryTemplate): StoryTemplate {
  return storyTemplateSchema.parse({
    ...story,
    cast: story.cast.map((member) => ({ ...member, texting: undefined })),
  });
}

/** A seed as a template stored before versions: every profile without its `version`. */
function withOldTexting(story: StoryTemplate): StoryTemplate {
  return storyTemplateSchema.parse({
    ...story,
    cast: story.cast.map((member) => {
      if (!member.texting) return member;
      const texting = { ...member.texting };
      delete texting.version;
      return { ...member, texting };
    }),
  });
}

async function template(content: StoryTemplate, origin: 'seed' | 'reddit' = 'seed') {
  const [row] = await db
    .insert(storyTemplates)
    .values({ origin, slug: `${SLUG}${crypto.randomUUID()}`, status: 'ready', content })
    .returning({ id: storyTemplates.id });
  return row.id;
}

async function copy(userId: string, content: StoryTemplate, reuse?: (string | null)[]) {
  const templateId = await template(content);
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, templateId, content, { reuse })
  );
  const [session] = await db
    .select({ storylineId: storylineSessions.storylineId })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  return { sessionId, storylineId: session.storylineId };
}

async function castOf(storylineId: string) {
  return db
    .select({
      personId: persons.id,
      name: persons.name,
      voiceProfile: persons.voiceProfile,
      override: characters.voiceProfileOverride,
    })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(eq(characters.storylineId, storylineId))
    .orderBy(characters.createdAt, persons.name);
}

const textingCalls = () => fake.calls.filter((c) => c.promptName === textingPrompt.name);

beforeAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(like(storyTemplates.slug, `${SLUG}%`));
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(like(storyTemplates.slug, `${SLUG}%`));
});

beforeEach(() => {
  fake = createFakeGenerator();
  registerFixtures(fake);
  resetTextingVoices();
});

describe('copying a story', () => {
  it("puts each cast member's profile on their new person, and only a tone on the character", async () => {
    const userId = await newUser('copy');
    const seed = SEED_STORIES['close-friends'];
    const { storylineId } = await copy(userId, seed);
    const cast = await castOf(storylineId);
    for (const member of seed.cast) {
      const copied = cast.find((c) => c.name === member.name);
      expect(readTexting(copied?.voiceProfile?.texting)).toEqual(member.texting);
      expect(copied?.override).toEqual({ tone: member.voiceTone });
    }
  });

  it("never replaces a person's own profile, and fills one they lack, keeping the rest", async () => {
    const userId = await newUser('reuse');
    const [maya, nessa] = await db
      .insert(persons)
      .values([
        { userId, name: 'Maya', voiceProfile: { texting: DRY } },
        { userId, name: 'Nessa', voiceProfile: { tone: 'warm', quirks: ['no caps'] } },
      ])
      .returning({ id: persons.id });
    const seed = SEED_STORIES['close-friends'];
    await copy(userId, seed, [maya.id, nessa.id]);

    const [mayaNow, nessaNow] = await Promise.all(
      [maya.id, nessa.id].map(async (id) => {
        const [row] = await db
          .select({ voiceProfile: persons.voiceProfile })
          .from(persons)
          .where(eq(persons.id, id));
        return row.voiceProfile;
      })
    );
    expect(mayaNow).toEqual({ texting: DRY });
    expect(nessaNow).toEqual({ tone: 'warm', quirks: ['no caps'], texting: seed.cast[1].texting });

    // In the next story too, whatever it imagined for the role.
    const other = SEED_STORIES['soft-launch'];
    const { storylineId } = await copy(userId, other, [maya.id, null]);
    const story = await assembleStorylineContext(userId, storylineId);
    expect(story.characters.find((c) => c.personId === maya.id)?.texting).toEqual(DRY);
    // The reader never has one.
    expect(story.characters.find((c) => c.isSelf)?.texting).toBeNull();
  });

  it('fills a profile only where there is none', async () => {
    const userId = await newUser('fill');
    const [p] = await db
      .insert(persons)
      .values({ userId, name: 'Theo' })
      .returning({ id: persons.id });
    expect(await fillTexting(db, p.id, HYPE)).toBe(true);
    expect(await fillTexting(db, p.id, MOM)).toBe(false);
    const [row] = await db
      .select({ voiceProfile: persons.voiceProfile })
      .from(persons)
      .where(eq(persons.id, p.id));
    expect(row.voiceProfile).toEqual({ texting: HYPE });
  });

  it('counts a profile it cannot read as none, and fills it, keeping the rest', async () => {
    const userId = await newUser('unreadable');
    const [p] = await db
      .insert(persons)
      .values({ userId, name: 'Theo', voiceProfile: { tone: 'dry', texting: { case: 'shouty' } } })
      .returning({ id: persons.id });
    expect(await db.transaction((tx) => fillTexting(tx, p.id, DRY))).toBe(true);
    const [row] = await db
      .select({ voiceProfile: persons.voiceProfile })
      .from(persons)
      .where(eq(persons.id, p.id));
    expect(row.voiceProfile).toEqual({ tone: 'dry', texting: DRY });
  });
});

describe('people without a profile, after a beat', () => {
  it('get one once, after the beat and never before it, and the next beat has it', async () => {
    const userId = await newUser('lazy');
    const { sessionId, storylineId } = await copy(
      userId,
      withoutTexting(SEED_STORIES['decision-day'])
    );
    const queued: Array<() => Promise<void>> = [];
    const later = (work: () => Promise<void>) => queued.push(work);

    const first = await advanceSession(userId, sessionId, { generator: fake, later });
    // The beat was written without a profile, and none was asked for yet.
    expect(textingCalls()).toHaveLength(0);
    expect(fake.calls.at(-1)?.prompt).not.toContain('Sounds like');
    for (const work of queued.splice(0)) await work();
    expect(textingCalls()).toHaveLength(1);
    const cast = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(cast.every((c) => readTexting(c.voiceProfile?.texting) !== null)).toBe(true);
    // Two people in one story, two different profiles.
    expect(new Set(cast.map((c) => JSON.stringify(c.voiceProfile?.texting))).size).toBe(2);

    await commitChoice(userId, first.id, first.choices[0].id);
    await advanceSession(userId, sessionId, { generator: fake, later });
    for (const work of queued.splice(0)) await work();
    expect(textingCalls()).toHaveLength(1);
    const beat = fake.calls.filter((c) => c.promptName.startsWith('turn.')).at(-1);
    expect(beat?.prompt).toContain('Sounds like (style only; never send these exact texts):');
    expect(beat?.system).not.toContain('Sounds like');
  });

  it('is asked once for two beats racing, and never without somewhere to run after the beat', async () => {
    const userId = await newUser('once');
    const { sessionId, storylineId } = await copy(userId, withoutTexting(SEED_STORIES['the-leak']));
    // No `later` (a sweep, a script): nothing is asked for.
    await advanceSession(userId, sessionId, { generator: fake });
    expect(textingCalls()).toHaveLength(0);

    const results = await Promise.all([
      ensureTextingVoices(userId, storylineId, { generator: fake }),
      ensureTextingVoices(userId, storylineId, { generator: fake }),
    ]);
    expect(results.sort()).toEqual([0, 2]);
    expect(textingCalls()).toHaveLength(1);
    expect(await ensureTextingVoices(userId, storylineId, { generator: fake })).toBe(0);
    expect(textingCalls()).toHaveLength(1);
  });

  it('never blocks or breaks a beat when it fails, and waits before trying again', async () => {
    const userId = await newUser('fails');
    const { sessionId, storylineId } = await copy(
      userId,
      withoutTexting(SEED_STORIES['two-tickets'])
    );
    fake.register(textingPrompt, () => {
      throw new Error('provider down');
    });
    const queued: Array<() => Promise<void>> = [];
    const first = await advanceSession(userId, sessionId, {
      generator: fake,
      later: (work) => queued.push(work),
    });
    expect(first.choices.length).toBeGreaterThanOrEqual(2);
    for (const work of queued.splice(0)) await expect(work()).resolves.toBeUndefined();
    const cast = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(cast.every((c) => !c.voiceProfile?.texting)).toBe(true);

    // Not again on the next beat: it waits a while after a failure.
    await commitChoice(userId, first.id, first.choices[0].id);
    const before = fake.calls.length;
    await advanceSession(userId, sessionId, {
      generator: fake,
      later: (work) => queued.push(work),
    });
    for (const work of queued.splice(0)) await work();
    expect(fake.calls.slice(before).some((c) => c.promptName === textingPrompt.name)).toBe(false);
  });
});

describe('people whose profile is from before the current rules', () => {
  /** A profile as written before versions: everything but the version. */
  const old = (profile: TextingProfile): TextingProfile => {
    const rest = { ...profile };
    delete rest.version;
    return rest;
  };

  /** Takes the version off every cast member's profile, as stored before it. */
  async function outdate(storylineId: string) {
    for (const c of (await castOf(storylineId)).filter((c) => c.name !== 'You')) {
      const texting = readTexting(c.voiceProfile?.texting);
      if (!texting) continue;
      await db
        .update(persons)
        .set({ voiceProfile: { ...c.voiceProfile, texting: old(texting) } })
        .where(eq(persons.id, c.personId));
    }
  }

  it('is rewritten once, after their next beat, from the old one, and the beat after has it', async () => {
    const userId = await newUser('outdated');
    const { sessionId, storylineId } = await copy(userId, SEED_STORIES['decision-day']);
    await outdate(storylineId);
    const olds = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(olds.every((c) => !textingIsCurrent(readTexting(c.voiceProfile?.texting)))).toBe(true);

    const queued: Array<() => Promise<void>> = [];
    const later = (work: () => Promise<void>) => queued.push(work);
    const first = await advanceSession(userId, sessionId, { generator: fake, later });
    // The beat used the old profiles, and nothing was asked for before it.
    expect(textingCalls()).toHaveLength(0);
    expect(fake.foregroundCalls.at(-1)?.prompt).toContain('Sounds like');
    for (const work of queued.splice(0)) await work();

    expect(textingCalls()).toHaveLength(1);
    const [call] = textingCalls();
    // Each was shown how they texted before, in the user prompt only.
    const people = (call.vars as { people: Array<{ before?: TextingProfile | null }> }).people;
    expect(people).toHaveLength(olds.length);
    expect(people.every((p) => p.before && !textingIsCurrent(p.before))).toBe(true);
    expect(call.prompt).toContain('  How they texted before:\n    Texts: ');
    expect(call.system).not.toContain('How they texted before:');
    const now = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(now.every((c) => textingIsCurrent(readTexting(c.voiceProfile?.texting)))).toBe(true);

    // Never again: the next beat finds them current.
    await commitChoice(userId, first.id, first.choices[0].id);
    await advanceSession(userId, sessionId, { generator: fake, later });
    for (const work of queued.splice(0)) await work();
    expect(textingCalls()).toHaveLength(1);
  });

  it('comes from an old stored template onto each new copy, and is rewritten after its first beat', async () => {
    const userId = await newUser('old-template');
    const { sessionId, storylineId } = await copy(
      userId,
      withOldTexting(SEED_STORIES['two-tickets'])
    );
    const copied = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(copied.every((c) => readTexting(c.voiceProfile?.texting))).toBe(true);
    expect(copied.some((c) => textingIsCurrent(readTexting(c.voiceProfile?.texting)))).toBe(false);

    const queued: Array<() => Promise<void>> = [];
    await advanceSession(userId, sessionId, {
      generator: fake,
      later: (work) => queued.push(work),
    });
    for (const work of queued.splice(0)) await work();
    expect(textingCalls()).toHaveLength(1);
    const people = (textingCalls()[0].vars as { people: Array<{ before?: TextingProfile | null }> })
      .people;
    expect(people.every((p) => p.before)).toBe(true);
    const now = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(now.every((c) => textingIsCurrent(readTexting(c.voiceProfile?.texting)))).toBe(true);
  });

  it('keeps the old one when moderation flags the rewrite', async () => {
    const userId = await newUser('outdated-flagged');
    const { storylineId } = await copy(userId, SEED_STORIES['the-leak']);
    await outdate(storylineId);
    const before = (await castOf(storylineId)).map((c) => c.voiceProfile);
    expect(
      await ensureTextingVoices(userId, storylineId, {
        generator: fake,
        safety: async () => ({ flagged: true }),
      })
    ).toBe(0);
    expect((await castOf(storylineId)).map((c) => c.voiceProfile)).toEqual(before);
  });

  it('is replaced by fillTexting only for a rewrite, and only with a current one', async () => {
    const userId = await newUser('replace');
    const [p] = await db
      .insert(persons)
      .values({ userId, name: 'Theo', voiceProfile: { tone: 'dry', texting: old(DRY) } })
      .returning({ id: persons.id });
    // A new story's profile never replaces what someone known already has.
    expect(await db.transaction((tx) => fillTexting(tx, p.id, HYPE))).toBe(false);
    // An old profile never replaces another.
    expect(
      await db.transaction((tx) => fillTexting(tx, p.id, old(HYPE), { replaceOutdated: true }))
    ).toBe(false);
    expect(
      await db.transaction((tx) => fillTexting(tx, p.id, HYPE, { replaceOutdated: true }))
    ).toBe(true);
    // A current one is never replaced.
    expect(
      await db.transaction((tx) => fillTexting(tx, p.id, MOM, { replaceOutdated: true }))
    ).toBe(false);
    const [row] = await db
      .select({ voiceProfile: persons.voiceProfile })
      .from(persons)
      .where(eq(persons.id, p.id));
    expect(row.voiceProfile).toEqual({ tone: 'dry', texting: HYPE });
  });
});

describe('what the profile writer answers', () => {
  it('leaves out anyone its answer skips, and waits before asking for them again', async () => {
    const userId = await newUser('skipped');
    const { storylineId } = await copy(userId, withoutTexting(SEED_STORIES['decision-day']));
    fake.register(textingPrompt, ({ vars }) => ({
      people: vars.people.slice(0, 1).map((p) => ({ id: p.id, texting: HYPE })),
    }));
    expect(await ensureTextingVoices(userId, storylineId, { generator: fake })).toBe(1);
    const calls = textingCalls().length;
    // The one left out isn't asked for again straight away.
    expect(await ensureTextingVoices(userId, storylineId, { generator: fake })).toBe(0);
    expect(textingCalls()).toHaveLength(calls);
  });

  it('keeps no profile moderation flags', async () => {
    const userId = await newUser('flagged');
    const { storylineId } = await copy(userId, withoutTexting(SEED_STORIES['the-leak']));
    const checked: string[] = [];
    const written = await ensureTextingVoices(userId, storylineId, {
      generator: fake,
      safety: async (text) => {
        checked.push(text);
        return { flagged: text.includes('Love, Mom') };
      },
    });
    expect(checked.length).toBe(2);
    expect(written).toBe(1);
    const cast = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    const kept = cast.map((c) => readTexting(c.voiceProfile?.texting));
    expect(kept.filter(Boolean)).toHaveLength(1);
    expect(kept.some((t) => t?.samples.includes('Love, Mom'))).toBe(false);
  });

  it('keeps no flagged profile in a template either', async () => {
    const templateId = await template(withoutTexting(SEED_STORIES['new-roommate']), 'reddit');
    await backfillTextingVoices({ generator: fake, safety: async () => ({ flagged: true }) });
    const [stored] = await db
      .select({ content: storyTemplates.content })
      .from(storyTemplates)
      .where(eq(storyTemplates.id, templateId));
    expect(storyTemplateSchema.parse(stored.content).cast.some((m) => m.texting)).toBe(false);
    // Tidy: fill what's left, so other suites start from nothing owed.
    await backfillTextingVoices({ generator: fake });
  });
});

describe('the backfill', () => {
  it('counts without calling on a dry run, fills each once, and does nothing the second time', async () => {
    const userId = await newUser('backfill');
    const { storylineId } = await copy(userId, withoutTexting(SEED_STORIES['group-project']));
    const templateId = await template(withoutTexting(SEED_STORIES['summer-shift']), 'reddit');
    const seedId = await template(withoutTexting(SEED_STORIES['the-account']), 'seed');

    const dry = await backfillTextingVoices({ dryRun: true, generator: fake });
    expect(dry.templates.owed).toBeGreaterThanOrEqual(1);
    expect(dry.stories.owed).toBeGreaterThanOrEqual(1);
    expect(textingCalls()).toHaveLength(0);

    const first = await backfillTextingVoices({ generator: fake });
    expect(first.templates.filled).toBeGreaterThanOrEqual(2);
    expect(first.stories.filled).toBeGreaterThanOrEqual(2);

    const [stored] = await db
      .select({ content: storyTemplates.content })
      .from(storyTemplates)
      .where(eq(storyTemplates.id, templateId));
    const story = storyTemplateSchema.parse(stored.content);
    expect(story.cast.every((m) => m.texting)).toBe(true);
    // Everything else in the story is as it was.
    expect({ ...story, cast: story.cast.map((m) => ({ ...m, texting: undefined })) }).toEqual(
      withoutTexting(SEED_STORIES['summer-shift'])
    );
    // Seeds are the repo's, written by the seed step: never touched here.
    const [seedRow] = await db
      .select({ content: storyTemplates.content })
      .from(storyTemplates)
      .where(eq(storyTemplates.id, seedId));
    expect(storyTemplateSchema.parse(seedRow.content).cast.some((m) => m.texting)).toBe(false);
    const cast = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(cast.every((c) => readTexting(c.voiceProfile?.texting))).toBeTruthy();

    const calls = textingCalls().length;
    const second = await backfillTextingVoices({ generator: fake });
    expect(second.templates.owed).toBe(0);
    expect(second.stories.owed).toBe(0);
    expect(textingCalls()).toHaveLength(calls);
  });

  it('rewrites old templates and people from themselves, counted apart from fills', async () => {
    // Start from nothing owed, whatever ran before.
    await backfillTextingVoices({ generator: fake });
    fake.calls.length = 0;
    const userId = await newUser('backfill-old');
    const { storylineId } = await copy(userId, withOldTexting(SEED_STORIES['soft-launch']));
    const templateId = await template(withOldTexting(SEED_STORIES['decision-day']), 'reddit');
    await template(withoutTexting(SEED_STORIES['summer-shift']), 'reddit');

    const dry = await backfillTextingVoices({ dryRun: true, generator: fake });
    expect(dry.templates).toMatchObject({ owed: 2, fills: 2, rewrites: 2, called: 0 });
    expect(dry.stories).toMatchObject({ owed: 1, fills: 0, rewrites: 2, called: 0 });
    expect(textingCalls()).toHaveLength(0);

    const run = await backfillTextingVoices({ generator: fake });
    expect(run.templates).toMatchObject({ called: 2, filled: 2, rewritten: 2 });
    expect(run.stories).toMatchObject({ called: 1, filled: 0, rewritten: 2 });
    // Each rewrite was shown the old profile.
    const befores = textingCalls().flatMap(
      (c) => (c.vars as { people: Array<{ before?: TextingProfile | null }> }).people
    );
    expect(befores.filter((p) => p.before)).toHaveLength(4);

    const [stored] = await db
      .select({ content: storyTemplates.content })
      .from(storyTemplates)
      .where(eq(storyTemplates.id, templateId));
    const story = storyTemplateSchema.parse(stored.content);
    expect(story.cast.every((m) => textingIsCurrent(m.texting))).toBe(true);
    const cast = (await castOf(storylineId)).filter((c) => c.name !== 'You');
    expect(cast.every((c) => textingIsCurrent(readTexting(c.voiceProfile?.texting)))).toBe(true);

    const again = await backfillTextingVoices({ dryRun: true, generator: fake });
    expect(again.templates.owed + again.stories.owed).toBe(0);
  });

  it('stops at its limit', async () => {
    const userId = await newUser('limit');
    await copy(userId, withoutTexting(SEED_STORIES['new-roommate']));
    await copy(userId, withoutTexting(SEED_STORIES['location-shared']));
    const result = await backfillTextingVoices({ limit: 1, generator: fake });
    expect(result.templates.called + result.stories.called).toBe(1);
    expect(textingCalls()).toHaveLength(1);
    // Tidy: what's left is filled, so other suites start from nothing owed.
    await backfillTextingVoices({ generator: fake });
  });
});
