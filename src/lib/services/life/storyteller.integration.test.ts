import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, isNull, like, ne, notInArray, or } from 'drizzle-orm';

// The switches, per test: the storyteller and life state follow these.
const flags = vi.hoisted(() => ({
  STORYTELLER: 'admins' as 'admins' | 'on' | 'off',
  LIFE_STATE: 'admins' as 'admins' | 'on' | 'off',
  // "Your life" (unit 7): off here unless a test turns it on.
  LIFE_SCREEN: 'off' as 'admins' | 'on' | 'off',
}));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: new Proxy(actual.env, {
      get: (target, key) =>
        key === 'STORYTELLER' || key === 'LIFE_STATE' || key === 'LIFE_SCREEN'
          ? flags[key]
          : Reflect.get(target, key),
    }),
  };
});

import { db } from '@/index';
import {
  characters,
  personRelationships,
  persons,
  playerLife,
  personStandingChanges,
  personStandings,
  storylines,
  storylineSessions,
  storyRecasts,
  storyTemplates,
  users,
} from '@/db/schema/tables';
import { createFakeGenerator, type FakeGenerator } from '@/lib/ai';
import { fakeRecast, registerFixtures } from '@/lib/ai/fixtures';
import { recastPrompt, type RecastVars } from '@/lib/ai/prompts/recast.prompt';
import { SEED_CARDS, SEED_STORIES } from '@/lib/pool/seeds';
import { GENERIC_TEASER } from '@/lib/life/storyteller';
import { redis } from '@/lib/redis/client';
import * as sessions from '../sessions/sessions.service';
import { createDuet } from '../duets/duets.service';
import { createGuest } from '../guests/guests.service';
import { nextStoryAndStatus, nextStoryFor, startNextStory } from '../pool/next.service';
import { claimNextRecast, runRecast } from './recast.service';
import { storytellerFor } from './storyteller.service';

/**
 * The storyteller end to end against a real database, Redis and the fake model:
 * what it picks when a story ends, why, what recasting does with that, and the
 * teaser on `next`. The deck is the team's seeds (written with their cards by
 * the seed script), narrowed per test by marking the rest played.
 */

const CLERK = 'user_storyteller_';
const pass = async () => ({ flagged: false });

let fake: FakeGenerator;
let seeds: Record<string, string>;

type Player = {
  userId: string;
  self: string;
  nessa: string;
  ivo: string;
  sessionId: string;
  storylineId: string;
};

/**
 * A player with Nessa (best friend) and Ivo (ex) in their main cast, and a
 * story just ended: from the seed `lastSlug` if given (its weight is the last
 * story's), with `inLast` of them in it. Ivo is hurt when `hurtIvo`: further
 * apart over that story, and tense.
 */
async function player(
  name: string,
  {
    role = 'admin',
    lastSlug = null,
    inLast = [],
    hurtIvo = false,
  }: {
    role?: 'admin' | 'player';
    lastSlug?: string | null;
    inLast?: ('nessa' | 'ivo')[];
    hurtIvo?: boolean;
  } = {}
): Promise<Player> {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@storyteller.local`, role })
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

  const sessionId = await endedStory(userId, lastSlug ? seeds[lastSlug] : null);
  const [{ storylineId }] = await db
    .select({ storylineId: storylineSessions.storylineId })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  const ids = { nessa: nessa.id, ivo: ivo.id };
  for (const who of inLast) {
    await db.insert(characters).values({ storylineId, personId: ids[who], role: 'supporting' });
  }

  if (hurtIvo) {
    await db.insert(personStandings).values({
      userId,
      personId: ivo.id,
      closeness: 14,
      trust: 25,
      tension: 70,
      line: 'still stung about the wedding',
    });
    await db.insert(personStandingChanges).values([
      {
        userId,
        personId: ivo.id,
        storylineId,
        source: 'consequence' as const,
        closenessDelta: -4,
        trustDelta: -2,
        tensionDelta: 7,
        closenessAfter: 20,
        trustAfter: 27,
        tensionAfter: 62,
        createdAt: new Date(Date.now() - 60_000),
      },
      {
        userId,
        personId: ivo.id,
        storylineId,
        source: 'consequence' as const,
        closenessDelta: -6,
        trustDelta: -2,
        tensionDelta: 8,
        closenessAfter: 14,
        trustAfter: 25,
        tensionAfter: 70,
      },
    ]);
  }
  return { userId, self: self.id, nessa: nessa.id, ivo: ivo.id, sessionId, storylineId };
}

/** A story of the player's, just ended, copied from `templateId` if given. */
async function endedStory(userId: string, templateId: string | null): Promise<string> {
  const [storyline] = await db
    .insert(storylines)
    .values({ userId, title: 'the lease', sourceSurface: 'imessage', status: 'ready', templateId })
    .returning({ id: storylines.id });
  const session = await sessions.startSession(userId, storyline.id);
  await db
    .update(storylineSessions)
    .set({ endedAt: new Date() })
    .where(eq(storylineSessions.id, session.id));
  return session.id;
}

/** Narrows the deck to these seeds: every other ready story is marked played. */
async function deckOf(userId: string, slugs: string[]) {
  const keep = slugs.map((slug) => seeds[slug]);
  const rest = await db
    .select({ id: storyTemplates.id })
    .from(storyTemplates)
    .where(
      and(
        eq(storyTemplates.status, 'ready'),
        keep.length ? notInArray(storyTemplates.id, keep) : undefined,
        or(isNull(storyTemplates.userId), ne(storyTemplates.userId, userId))
      )
    );
  if (rest.length) {
    await db.insert(storylines).values(
      rest.map((t) => ({
        userId,
        title: 'played',
        sourceSurface: 'imessage',
        status: 'ready' as const,
        templateId: t.id,
      }))
    );
  }
}

async function pickOf(sessionId: string) {
  const [row] = await db
    .select({
      next: storylineSessions.nextTemplateId,
      reason: storylineSessions.nextPickReason,
      focus: storylineSessions.nextFocusPersonId,
      avoid: storylineSessions.nextAvoidPersonIds,
    })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  return row;
}

/** Runs the recast lane once, and returns what the model was shown. */
async function recastOnce(): Promise<{ outcome: string; vars: RecastVars | null }> {
  let seen: RecastVars | null = null;
  fake.register(recastPrompt, ({ vars }) => {
    seen = vars;
    return fakeRecast(vars);
  });
  const claim = await claimNextRecast();
  if (!claim) throw new Error('nothing to claim');
  const outcome = await runRecast(claim, { generator: fake, safety: pass });
  return { outcome, vars: seen };
}

async function clearRecasts() {
  const keys = await redis('tests').keys('recast:*');
  if (keys.length) await redis('tests').del(...keys);
}

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await clearRecasts();
  flags.STORYTELLER = 'admins';
  flags.LIFE_STATE = 'admins';
  flags.LIFE_SCREEN = 'off';
  fake = createFakeGenerator();
  registerFixtures(fake);
  const rows = await db
    .select({ id: storyTemplates.id, slug: storyTemplates.slug })
    .from(storyTemplates)
    .where(inArray(storyTemplates.slug, Object.keys(SEED_STORIES)));
  seeds = Object.fromEntries(rows.map((r) => [r.slug!, r.id]));
  expect(Object.keys(seeds)).toHaveLength(Object.keys(SEED_STORIES).length);
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await clearRecasts();
});

describe('the switch', () => {
  it('covers admins by default, everyone when on, nobody when off or without life state', async () => {
    const admin = await player('switch-admin');
    const regular = await player('switch-player', { role: 'player' });
    expect(await storytellerFor(admin.userId, 'admins', 'admins')).toBe(true);
    expect(await storytellerFor(regular.userId, 'admins', 'admins')).toBe(false);
    expect(await storytellerFor(regular.userId, 'on', 'on')).toBe(true);
    expect(await storytellerFor(regular.userId, 'on', 'admins')).toBe(false);
    expect(await storytellerFor(admin.userId, 'off', 'on')).toBe(false);
    expect(await storytellerFor(admin.userId, 'on', 'off')).toBe(false);
  });

  it("off: today's selection exactly, no reason, no steer, no teaser", async () => {
    flags.STORYTELLER = 'off';
    const me = await player('off', { hurtIvo: true, inLast: ['ivo'] });
    await deckOf(me.userId, ['soft-launch']);

    expect(await nextStoryFor(me.userId, me.sessionId)).toBeNull(); // recast being written
    expect(await pickOf(me.sessionId)).toEqual({
      next: seeds['soft-launch'],
      reason: null,
      focus: null,
      avoid: null,
    });
    const { outcome, vars } = await recastOnce();
    expect(outcome).toBe('ready');
    expect(vars!.focus).toBeNull();
    const next = await nextStoryFor(me.userId, me.sessionId);
    expect(next).toMatchObject({ templateId: seeds['soft-launch'], teaser: null });
  });
});

describe("the player's life (unit 7)", () => {
  /** Out of it socially (below `RECONNECT_BELOW`), mood in the middle. */
  async function lonely(userId: string) {
    await db.insert(playerLife).values({ userId, mood: 50, social: 20, source: 'consequence' });
  }

  it('at low social standing, someone of theirs reaches out, and recasting casts them', async () => {
    flags.LIFE_SCREEN = 'admins';
    const me = await player('reconnect');
    await lonely(me.userId);
    // Nobody is hurt. Ivo (an ex) starts further off than Nessa (a best
    // friend), and soft-launch has an ex in it.
    await deckOf(me.userId, ['two-tickets', 'soft-launch']);
    const logged = vi.spyOn(console, 'log');

    expect(await nextStoryFor(me.userId, me.sessionId)).toBeNull(); // recast being written
    expect(await pickOf(me.sessionId)).toEqual({
      next: seeds['soft-launch'],
      reason: 'reconnect',
      focus: me.ivo,
      avoid: null,
    });
    const line = logged.mock.calls
      .map((c) => String(c[0]))
      .find((l) => l.includes('storyteller_picked'))!;
    expect(JSON.parse(line)).toMatchObject({ reason: `reconnect:${me.ivo}` });
    expect(line).not.toMatch(/Ivo|Nessa/i);
    logged.mockRestore();

    const { outcome, vars } = await recastOnce();
    expect(outcome).toBe('ready');
    expect(vars!.focus).toBe(me.ivo);
    expect(vars!.focusWhy).toBe('reconnect');
  });

  it('lets a reconnect go once "your life" stops covering them', async () => {
    flags.LIFE_SCREEN = 'admins';
    const me = await player('reconnect-then-off');
    await lonely(me.userId);
    await deckOf(me.userId, ['two-tickets', 'soft-launch']);
    await nextStoryFor(me.userId, me.sessionId);
    expect((await pickOf(me.sessionId)).reason).toBe('reconnect');

    flags.LIFE_SCREEN = 'off';
    const { vars } = await recastOnce();
    expect(vars!.focus).toBeNull();
    expect(vars!.focusWhy).toBeUndefined();
  });

  it('reads nothing of their life where "your life" does not cover them', async () => {
    const me = await player('reconnect-off');
    await lonely(me.userId);
    await deckOf(me.userId, ['two-tickets', 'soft-launch']);

    await nextStoryFor(me.userId, me.sessionId);
    const pick = await pickOf(me.sessionId);
    expect(pick.reason).not.toBe('reconnect');
    expect(pick.focus).toBeNull();
  });
});

describe('what it picks', () => {
  it('gives someone hurt a story where they matter, and recasting casts them', async () => {
    const me = await player('repair', { hurtIvo: true, inLast: ['ivo', 'nessa'] });
    // two-tickets fits Nessa (two best friends) and would come first by fit;
    // soft-launch has an ex.
    await deckOf(me.userId, ['two-tickets', 'soft-launch']);
    const logged = vi.spyOn(console, 'log');

    const { next, nextStatus } = await nextStoryAndStatus(me.userId, me.sessionId);
    expect(next).toBeNull();
    expect(nextStatus).toBe('preparing');
    expect(await pickOf(me.sessionId)).toEqual({
      next: seeds['soft-launch'],
      reason: 'repair',
      focus: me.ivo,
      avoid: null,
    });
    // Ids and the reason code only, never a name.
    const line = logged.mock.calls
      .map((c) => String(c[0]))
      .find((l) => l.includes('storyteller_picked'))!;
    expect(JSON.parse(line)).toMatchObject({
      sessionId: me.sessionId,
      templateId: seeds['soft-launch'],
      reason: `repair:${me.ivo}`,
    });
    expect(line).not.toMatch(/Ivo|Nessa|Jayden/i);
    logged.mockRestore();

    const { outcome, vars } = await recastOnce();
    expect(outcome).toBe('ready');
    expect(vars!.focus).toBe(me.ivo);
    const [recast] = await db
      .select()
      .from(storyRecasts)
      .where(eq(storyRecasts.sessionId, me.sessionId));
    expect(recast.assignments).toContain(me.ivo);

    const offered = await nextStoryFor(me.userId, me.sessionId);
    expect(offered).toMatchObject({
      templateId: seeds['soft-launch'],
      teaser: "ivo hasn't forgotten.",
    });

    const { sessionId } = await startNextStory(me.userId, me.sessionId, { how: 'countdown' });
    const started = await sessions.getSession(me.userId, sessionId);
    const cast = await db
      .select({ personId: characters.personId })
      .from(characters)
      .where(eq(characters.storylineId, started.storylineId));
    expect(cast.map((c) => c.personId)).toContain(me.ivo);
  });

  it('never repairs the person the last story was picked to repair', async () => {
    const me = await player('repaired', { hurtIvo: true, inLast: ['ivo'] });
    await deckOf(me.userId, ['two-tickets', 'soft-launch']);
    // The story that just ended was the storyteller's repair arc for Ivo.
    const before = await endedStory(me.userId, null);
    await db
      .update(storylineSessions)
      .set({ nextSessionId: me.sessionId, nextPickReason: 'repair', nextFocusPersonId: me.ivo })
      .where(eq(storylineSessions.id, before));

    await nextStoryFor(me.userId, me.sessionId);
    const pick = await pickOf(me.sessionId);
    expect(pick.reason).not.toBe('repair');
    expect(pick.focus).toBeNull();
  });

  it('lets someone drifting reach out, at most once in three stories', async () => {
    /** Ivo unseen for 12 days: nothing wrong but drift (9 points). */
    const drifting = async (name: string) => {
      const me = await player(name, { inLast: ['nessa'] });
      await db.insert(personStandings).values({
        userId: me.userId,
        personId: me.ivo,
        closeness: 30,
        trust: 30,
        tension: 40,
        lastSeenAt: new Date(Date.now() - 12 * 86_400_000),
      });
      await deckOf(me.userId, ['two-tickets', 'soft-launch']);
      return me;
    };

    const me = await drifting('drift');
    await nextStoryFor(me.userId, me.sessionId);
    expect(await pickOf(me.sessionId)).toMatchObject({
      next: seeds['soft-launch'],
      reason: 'drift',
      focus: me.ivo,
    });
    // Recasting is told they reach out after a while apart.
    const { vars } = await recastOnce();
    expect(vars).toMatchObject({ focus: me.ivo, focusWhy: 'reconnect' });

    // One of the last two picks was already for drift: not again yet.
    const capped = await drifting('drift-capped');
    const before = await endedStory(capped.userId, null);
    await db
      .update(storylineSessions)
      .set({ nextPickReason: 'drift', nextFocusPersonId: capped.nessa })
      .where(eq(storylineSessions.id, before));
    await nextStoryFor(capped.userId, capped.sessionId);
    const pick = await pickOf(capped.sessionId);
    expect(pick.reason).not.toBe('drift');
    expect(pick.focus).toBeNull();
  });

  it('counts the latest picks by when their stories ended, so a resumed season counts as recent', async () => {
    const me = await player('drift-resumed', { inLast: ['nessa'] });
    await db.insert(personStandings).values({
      userId: me.userId,
      personId: me.ivo,
      closeness: 30,
      trust: 30,
      tension: 40,
      lastSeenAt: new Date(Date.now() - 12 * 86_400_000),
    });
    await deckOf(me.userId, ['two-tickets', 'soft-launch']);
    // Made first, but its story (a season taken up again) ended last: a drift
    // pick. Two made later ended earlier.
    const picks = [
      { reason: 'drift' as const, endedDaysAgo: 0.001 },
      { reason: 'deck' as const, endedDaysAgo: 3 },
      { reason: 'fit' as const, endedDaysAgo: 2 },
    ];
    for (const pick of picks) {
      const id = await endedStory(me.userId, null);
      await db
        .update(storylineSessions)
        .set({
          nextPickReason: pick.reason,
          endedAt: new Date(Date.now() - pick.endedDaysAgo * 86_400_000),
        })
        .where(eq(storylineSessions.id, id));
    }
    await nextStoryFor(me.userId, me.sessionId);
    expect((await pickOf(me.sessionId)).reason).not.toBe('drift');
  });

  it('follows a heavy story with a lighter one', async () => {
    const me = await player('relief', { lastSlug: 'close-friends', inLast: ['nessa'] });
    await deckOf(me.userId, ['decision-day', 'the-account', 'summer-shift']);
    await nextStoryFor(me.userId, me.sessionId);
    expect(await pickOf(me.sessionId)).toEqual({
      next: seeds['summer-shift'],
      reason: 'relief',
      focus: null,
      avoid: null,
    });
    expect(SEED_CARDS['summer-shift'].weight).toBe('light');
  });

  it("never shows a recast from another ending that breaks the pick's steer", async () => {
    const me = await player('stale', { lastSlug: 'close-friends', inLast: ['nessa'] });
    await deckOf(me.userId, ['decision-day']);
    // decision-day, recast for an earlier ending with Nessa as the best friend.
    const earlier = await endedStory(me.userId, null);
    const story = SEED_STORIES['decision-day'];
    await db.insert(storyRecasts).values({
      userId: me.userId,
      sessionId: earlier,
      templateId: seeds['decision-day'],
      status: 'ready',
      content: { ...story, title: 'with nessa' },
      assignments: [me.nessa, null],
    });

    // Nessa is kept out of this pick, so that recast is never the card.
    expect(await nextStoryFor(me.userId, me.sessionId)).toBeNull();
    expect((await recastOnce()).outcome).toBe('skipped');
    const offered = await nextStoryFor(me.userId, me.sessionId);
    expect(offered).toMatchObject({ templateId: seeds['decision-day'], title: story.title });
    const { sessionId } = await startNextStory(me.userId, me.sessionId, { how: 'begin_now' });
    const started = await sessions.getSession(me.userId, sessionId);
    const cast = await db
      .select({ personId: characters.personId })
      .from(characters)
      .where(eq(characters.storylineId, started.storylineId));
    expect(cast.map((c) => c.personId)).not.toContain(me.nessa);
  });

  it('stops steering a pick already made once the switch is off', async () => {
    const me = await player('off-later', { hurtIvo: true, inLast: ['ivo'] });
    await deckOf(me.userId, ['soft-launch']);
    await nextStoryFor(me.userId, me.sessionId);
    expect(await pickOf(me.sessionId)).toMatchObject({ reason: 'repair', focus: me.ivo });

    flags.STORYTELLER = 'off';
    const { vars } = await recastOnce();
    expect(vars!.focus).toBeNull();
    expect(await nextStoryFor(me.userId, me.sessionId)).toMatchObject({ teaser: null });
  });

  it('keeps a playable recast when asking again for the person it is for fails', async () => {
    const me = await player('retry', { hurtIvo: true, inLast: ['ivo'] });
    await deckOf(me.userId, ['soft-launch']);
    await nextStoryFor(me.userId, me.sessionId);
    let calls = 0;
    fake.register(recastPrompt, ({ vars }) => {
      calls += 1;
      if (calls > 1) throw new Error('provider down');
      // Leaves Ivo out: playable, but not who it's for.
      return fakeRecast({ ...vars, people: vars.people.filter((p) => p.personId !== vars.focus) });
    });
    const claim = (await claimNextRecast())!;
    expect(await runRecast(claim, { generator: fake, safety: pass })).toBe('ready');
    expect(calls).toBe(2);
    const [recast] = await db
      .select()
      .from(storyRecasts)
      .where(eq(storyRecasts.sessionId, me.sessionId));
    expect(recast.assignments).not.toContain(me.ivo);
  });

  it('never puts the same person through two crises in a row', async () => {
    // A heavy story with Nessa in it, and only heavy stories left.
    const me = await player('crises', { lastSlug: 'close-friends', inLast: ['nessa'] });
    await deckOf(me.userId, ['decision-day']);
    await nextStoryFor(me.userId, me.sessionId);
    expect(await pickOf(me.sessionId)).toMatchObject({
      next: seeds['decision-day'],
      focus: null,
      avoid: [me.nessa],
    });

    // decision-day has a best friend's role, but Nessa is never offered for it.
    const { outcome, vars } = await recastOnce();
    expect(vars!.people.map((p) => p.name)).not.toContain('Nessa');
    expect(outcome).toBe('skipped');
    const offered = await nextStoryFor(me.userId, me.sessionId);
    expect(offered).toMatchObject({
      templateId: seeds['decision-day'],
      teaser: SEED_CARDS['decision-day'].teaser,
    });
  });

  it('says nothing is left when the deck is empty', async () => {
    const me = await player('thin');
    await deckOf(me.userId, []);
    expect(await nextStoryAndStatus(me.userId, me.sessionId)).toEqual({
      next: null,
      nextStatus: 'none',
    });
    expect(await pickOf(me.sessionId)).toMatchObject({ next: null, reason: null });
  });
});

describe("the player's own stories", () => {
  it('puts a ChatGPT story first, as before, with its own teaser', async () => {
    const me = await player('chatgpt', { hurtIvo: true, inLast: ['ivo'] });
    await deckOf(me.userId, ['soft-launch']);
    const story = { ...SEED_STORIES['two-tickets'], title: 'my own' };
    const [own] = await db
      .insert(storyTemplates)
      .values({
        origin: 'chatgpt',
        userId: me.userId,
        status: 'ready',
        content: story,
        weight: 'light',
        teaser: 'your best friends, one ticket short.',
      })
      .returning({ id: storyTemplates.id });

    const next = await nextStoryFor(me.userId, me.sessionId);
    expect(next).toMatchObject({
      templateId: own.id,
      fromChatGPT: true,
      teaser: 'your best friends, one ticket short.',
    });
    expect(await pickOf(me.sessionId)).toMatchObject({ next: own.id, reason: 'chatgpt' });
  });

  it("keeps the 90 s hold for one that's being written", async () => {
    const me = await player('hold');
    await deckOf(me.userId, ['soft-launch']);
    await db
      .insert(storyTemplates)
      .values({ origin: 'chatgpt', userId: me.userId, status: 'generating' });

    expect(await nextStoryAndStatus(me.userId, me.sessionId)).toEqual({
      next: null,
      nextStatus: 'preparing',
    });
    // Nothing picked while it waits.
    expect(await pickOf(me.sessionId)).toMatchObject({ next: null, reason: null });
  });

  it('keeps a story for two first, with the other player met in its teaser', async () => {
    const me = await player('duet');
    const friend = await player('duet-friend');
    await deckOf(me.userId, ['soft-launch']);
    await db.transaction((tx) =>
      createDuet(
        tx,
        'the-surprise',
        { userId: me.userId, name: 'Sam' },
        { userId: friend.userId, name: 'Jo' }
      )
    );

    // Its every role is shared, so the recast is skipped and the story plays as written.
    expect(await nextStoryFor(me.userId, me.sessionId)).toBeNull();
    expect(await pickOf(me.sessionId)).toMatchObject({ reason: 'duet', focus: null });
    expect((await recastOnce()).outcome).toBe('skipped');

    const next = (await nextStoryFor(me.userId, me.sessionId))!;
    expect(next).toMatchObject({ origin: 'duet', withPartner: 'Jo' });
    expect(typeof next.teaser).toBe('string');
    // Jada is in it, and the player hasn't met her: never named.
    expect(next.teaser).not.toMatch(/jada/i);
  });
});

describe('guests', () => {
  it("aren't covered by default, and are picked for when the switches are on", async () => {
    const guest = await createGuest(null);
    const guestId = guest.user.id;
    const ended = await endedStory(guestId, null);
    await nextStoryFor(guestId, ended);
    expect(await pickOf(ended)).toMatchObject({ reason: null });
    const plain = await nextStoryFor(guestId, ended);
    expect(plain?.teaser).toBeNull();

    flags.STORYTELLER = 'on';
    flags.LIFE_STATE = 'on';
    const again = await endedStory(guestId, null);
    await deckOf(guestId, ['summer-shift']);
    // Not an admin: nobody of theirs is recast, so it's ready at once.
    const next = await nextStoryFor(guestId, again);
    expect(next).toMatchObject({
      templateId: seeds['summer-shift'],
      teaser: SEED_CARDS['summer-shift'].teaser,
    });
    expect(await pickOf(again)).toMatchObject({ reason: 'deck' });
    await db.delete(users).where(eq(users.id, guestId));
  });
});

describe('the teaser', () => {
  it('never says nothing: a story without a card gets its hook, or a line naming nobody', async () => {
    flags.STORYTELLER = 'on';
    flags.LIFE_STATE = 'on';
    const me = await player('no-card', { role: 'player' });
    await deckOf(me.userId, []);
    const [bare] = await db
      .insert(storyTemplates)
      .values({
        origin: 'reborn',
        status: 'ready',
        content: { ...SEED_STORIES['soft-launch'], hook: 'jayden soft-launched someone new.' },
      })
      .returning({ id: storyTemplates.id });
    try {
      const next = await nextStoryFor(me.userId, me.sessionId);
      expect(next).toMatchObject({ templateId: bare.id, teaser: GENERIC_TEASER });
    } finally {
      await db.delete(storyTemplates).where(eq(storyTemplates.id, bare.id));
    }
  });
});
