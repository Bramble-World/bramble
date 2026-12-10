import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like } from 'drizzle-orm';

/**
 * The first story as a season (story-phase.ts, 2026-12-07) against a real
 * database and the fake model: written for an app that shows its break, it
 * reaches a break at beat 5 (episode 1, pinned), and the next beat opens
 * episode 2 with the hook and the premise's arc; below the build gate it's
 * the short first story still; and claiming it makes the person named main cast.
 */

const captured: Array<{
  userId: string;
  event: { name: string; properties: Record<string, unknown> };
}> = [];

vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: {
      ...actual.env,
      BRAMBLE_AI_MODE: 'fake',
      // The first season is gated only on the app: EPISODES must not matter.
      EPISODES: 'off',
      LIFE_STATE: 'on',
      PAUSES_ROLLOUT: 'off',
    },
  };
});
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return {
    ...actual,
    track: async (userId: string, event: never) => {
      captured.push({ userId, event });
    },
  };
});

const { db } = await import('@/index');
const { persons, storylines, storylineSessions, storyTurns, users } =
  await import('@/db/schema/tables');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { getUserById } = await import('../users/users.reader');
const { sessionResponse: respond } = await import('@/lib/api/session-response');
const { createGuest } = await import('../guests/guests.service');
const { claimGuest } = await import('../guests/guests.claim');
const { createGuestStory } = await import('../onboarding/onboarding.service');
const { SEASON_ARCS } = await import('@/lib/onboarding/premises');
const { advanceSession, commitChoice } = await import('./turns.service');
const { renderReader } = await import('@/lib/ai/prompts/you');

const CLERK = 'user_first_season_';
const made: string[] = [];
let fake: ReturnType<typeof createFakeGenerator>;

/** A guest's first story, then the guest made an account so the beat limit doesn't apply. */
async function firstStory(
  firstSeason: boolean,
  relationship: 'ex' | 'crush' | 'old_friend' = 'ex'
) {
  const guest = await createGuest(null);
  made.push(guest.user.id);
  const { story } = await createGuestStory(
    guest.user.id,
    'are_you_up',
    { name: 'Jordan', relationship, pronouns: 'they' },
    { pronounsGiven: true, firstSeason }
  );
  return { guestId: guest.user.id, sessionId: story.sessionId, storylineId: story.storylineId };
}

async function asAccount(userId: string) {
  await db
    .update(users)
    .set({
      isGuest: false,
      guestExpiresAt: null,
      clerkId: `${CLERK}${userId}`,
      email: `${userId}@first-season.local`,
    })
    .where(eq(users.id, userId));
}

async function play(userId: string, sessionId: string) {
  const turn = await advanceSession(userId, sessionId, { generator: fake });
  if (!turn.isEnding) await commitChoice(userId, turn.id, turn.choices[0].id);
  return turn;
}

beforeEach(() => {
  captured.length = 0;
  fake = createFakeGenerator();
  registerFixtures(fake);
});

afterAll(async () => {
  if (made.length) await db.delete(users).where(inArray(users.id, made));
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

describe('the first story as a season', () => {
  it('reaches a break at beat 5, then writes episode 2 with the hook and the arc', async () => {
    const { guestId: player, sessionId, storylineId } = await firstStory(true);
    const [session] = await db
      .select({ episodic: storylineSessions.episodic })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, sessionId));
    expect(session.episodic).toBe(true);
    const [line] = await db
      .select({ premiseId: storylines.premiseId })
      .from(storylines)
      .where(eq(storylines.id, storylineId));
    expect(line.premiseId).not.toBeNull();
    await asAccount(player);

    for (let beat = 1; beat <= 4; beat += 1) {
      const turn = await play(player, sessionId);
      expect(turn).toMatchObject({ episode: 1, endsEpisode: false, isEnding: false });
    }
    const fifth = await play(player, sessionId);
    expect(fifth).toMatchObject({ episode: 1, endsEpisode: true, isEnding: false });
    expect(fifth.episodeHook).toBeTruthy();
    // Episode 1's beats never hear the arc.
    for (const call of fake.foregroundCalls.filter((c) => c.promptName.startsWith('turn.'))) {
      expect(call.prompt).not.toContain('goes on as a season');
    }

    const view = await respond((await getUserById(player))!, sessionId);
    expect(view.episodeBreak).toMatchObject({ number: 1, of: 4, hook: fifth.episodeHook });
    expect(captured.find((c) => c.event.name === 'episode_ended')?.event.properties).toMatchObject({
      episode: 1,
      beats: 5,
      first_season: true,
    });

    const next = await advanceSession(player, sessionId, { generator: fake });
    expect(next).toMatchObject({ episode: 2, endsEpisode: false, isEnding: false });
    const told = fake.foregroundCalls.findLast((c) => c.promptName.startsWith('turn.'))!;
    expect(told.prompt).toContain('This beat opens episode 2, after a break.');
    expect(told.prompt).toContain(`It ended on: ${fifth.episodeHook}`);
    expect(told.prompt).toContain('goes on as a season');
    expect(told.prompt).toContain(
      SEASON_ARCS[line.premiseId as keyof typeof SEASON_ARCS].split('\n')[0]
    );
    expect(
      captured.find((c) => c.event.name === 'episode_started')?.event.properties
    ).toMatchObject({ episode: 2, first_season: true });
  });

  it('below the build gate, stays five beats with an ending', async () => {
    const { guestId: player, sessionId } = await firstStory(false);
    await asAccount(player);
    for (let beat = 1; beat <= 4; beat += 1) {
      expect((await play(player, sessionId)).isEnding).toBe(false);
    }
    const fifth = await advanceSession(player, sessionId, { generator: fake });
    expect(fifth.isEnding).toBe(true);
    const rows = await db
      .select({ episode: storyTurns.episode })
      .from(storyTurns)
      .where(eq(storyTurns.sessionId, sessionId));
    expect(rows.every((r) => r.episode === null)).toBe(true);
    expect(
      captured.find((c) => c.event.name === 'story_ended')?.event.properties
    ).not.toHaveProperty('first_season');
  });
});

describe("a first season's guest beats", () => {
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

  /** Beats 2–4 written for one first story, as the writer was asked for them. */
  async function beatsTwoToFour(firstSeason: boolean) {
    // `old_friend` is always the wedding, so both stories have the same premise.
    const { guestId: player, sessionId } = await firstStory(firstSeason, 'old_friend');
    // The fake picks its words from a seed hashed from the vars, ids included,
    // so two stories would read differently: one fixed seed for both.
    fake = createFakeGenerator();
    const register = fake.register.bind(fake);
    fake.register = (spec, fixture) =>
      register(spec, (context) => fixture({ ...context, seed: 0 }));
    registerFixtures(fake);
    await play(player, sessionId); // the scripted beat 1, answered
    await play(player, sessionId); // beat 2, as a guest
    await play(player, sessionId); // beat 3, as a guest
    await asAccount(player); // signed up on the save sheet
    await play(player, sessionId); // beat 4, the call
    return fake.foregroundCalls
      .filter((c) => c.promptName.startsWith('turn.'))
      .map((c) => ({
        name: c.promptName,
        system: c.system,
        // Only what comes from ids differs between two stories: the uuids, the
        // short handles made from them, and which of the pair is named first
        // (the relationship row is stored sorted by person id).
        prompt: c.prompt
          .replace(UUID, '<id>')
          .replace(/\[[0-9a-f]{6}\]/g, '[id]')
          .replace(/^- [0-9a-f]{6} — /gm, '- [id] — ')
          .replace('Jordan and You (', 'You and Jordan ('),
      }));
  }

  it("are written exactly as a build-54 guest's (turn.generate, the same countdown)", async () => {
    const season = await beatsTwoToFour(true);
    const short = await beatsTwoToFour(false);
    expect(season).toHaveLength(3);
    expect(season.map((c) => c.name)).toEqual(['turn.generate', 'turn.generate', 'turn.generate']);
    expect(season).toEqual(short);
    expect(season[0].prompt).toContain('The story ends 3 beats after this one');
  });
});

describe('claiming the first story', () => {
  it('makes the person they named main cast', async () => {
    const { guestId } = await firstStory(true);
    const clerkId = `${CLERK}claim`;
    const claimed = await claimGuest({
      guestId,
      clerkId,
      fetchIdentity: async () => ({ email: 'claim@first-season.local', verified: true }) as never,
    });
    expect(claimed.merged).toBe(false);
    const [named] = await db
      .select({ tier: persons.castTier })
      .from(persons)
      .innerJoin(users, eq(users.id, persons.userId))
      .where(and(eq(users.clerkId, clerkId), eq(persons.name, 'Jordan')));
    expect(named.tier).toBe('main');
  });

  it("leaves a short first story's tiers as they were", async () => {
    const { guestId } = await firstStory(false);
    const clerkId = `${CLERK}claim-short`;
    await claimGuest({
      guestId,
      clerkId,
      fetchIdentity: async () =>
        ({ email: 'claim-short@first-season.local', verified: true }) as never,
    });
    const [named] = await db
      .select({ tier: persons.castTier })
      .from(persons)
      .innerJoin(users, eq(users.id, persons.userId))
      .where(and(eq(users.clerkId, clerkId), eq(persons.name, 'Jordan')));
    expect(named.tier).toBeNull();
  });

  it('makes them main cast only after the claim, through `later`', async () => {
    const { guestId } = await firstStory(true);
    const clerkId = `${CLERK}claim-later`;
    const held: Array<() => Promise<void>> = [];
    await claimGuest({
      guestId,
      clerkId,
      fetchIdentity: async () =>
        ({ email: 'claim-later@first-season.local', verified: true }) as never,
      later: (work) => held.push(work),
    });
    const tier = async () =>
      (
        await db
          .select({ tier: persons.castTier })
          .from(persons)
          .innerJoin(users, eq(users.id, persons.userId))
          .where(and(eq(users.clerkId, clerkId), eq(persons.name, 'Jordan')))
      )[0].tier;
    // Nothing written on the request itself.
    expect(await tier()).toBeNull();
    expect(held).toHaveLength(1);
    await held[0]();
    expect(await tier()).toBe('main');
  });
});

describe("a claimed guest's pronouns", () => {
  it('reach the next beat once merged into an account that had none', async () => {
    const { guestId, sessionId } = await firstStory(false);
    await db
      .update(persons)
      .set({ pronouns: 'he' })
      .where(and(eq(persons.userId, guestId), eq(persons.isSelf, true)));
    const clerkId = `${CLERK}claim-pronouns`;
    const [account] = await db
      .insert(users)
      .values({ clerkId, email: 'claim-pronouns@first-season.local' })
      .returning({ id: users.id });
    await db.insert(persons).values({ userId: account.id, name: 'Blossom', isSelf: true });

    const claimed = await claimGuest({
      guestId,
      clerkId,
      fetchIdentity: async () =>
        ({ email: 'claim-pronouns@first-season.local', verified: true }) as never,
    });
    expect(claimed).toEqual({ merged: true, userId: account.id });

    await play(account.id, sessionId); // the scripted beat 1, written with the story
    await advanceSession(account.id, sessionId, { generator: fake });
    const beat = fake.foregroundCalls.findLast((c) => c.promptName.startsWith('turn.'))!;
    expect(beat.prompt).toContain(`## The reader\n${renderReader('he')[1]}\n`);
  });
});
