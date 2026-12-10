import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, like, sql } from 'drizzle-orm';

/**
 * `reset-play`: an admin's play goes, their account stays, and nobody else's
 * rows move. Built on an account that touches every kind of row, as the purge
 * test's is, plus a story for two with another real player; then checked
 * against the live schema, not a list written here.
 */
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return { env: { ...actual.env, BRAMBLE_AI_MODE: 'fake' } };
});
vi.mock('@/lib/analytics/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/analytics/analytics')>();
  return { ...actual, track: async () => {} };
});

const { db } = await import('@/index');
const t = await import('@/db/schema/tables');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { redis } = await import('@/lib/redis/client');
const persons = await import('../persons/persons.service');
const { setOwnPronouns } = await import('../persons/self');
const storylines = await import('../storylines/storylines.service');
const sessions = await import('../sessions/sessions.service');
const timeline = await import('../timeline/timeline.service');
const motifs = await import('../motifs/motifs.service');
const { generateTurn, advanceSession, commitChoice } = await import('../generation/turns.service');
const { instantiateTemplate, startNextStory } = await import('../pool/next.service');
const { createInvite, acceptInvite } = await import('../invites/invites.service');
const { getWorld } = await import('../world/world.service');
const { currentPlaythrough } = await import('../sessions/sessions.reader');
const { createGuest } = await import('../guests/guests.service');
const { createGuestStory } = await import('../onboarding/onboarding.service');
const { claimGuest } = await import('../guests/guests.claim');
const { resetPlay, RESET_STEPS, KEPT_TABLES } = await import('./reset-play');
const { answerTyped } = await import('../sessions/__fixtures__/typed-answer');

/** A reply typed on each account's first beat, found by its words. */
const typedSentinel = (name: string) => `typed sentinel for ${name}, never kept`;
const typedRows = (name: string) =>
  db
    .select({ id: t.turnChoices.id })
    .from(t.turnChoices)
    .where(eq(t.turnChoices.reply, typedSentinel(name)));

const CLERK = 'user_reset_play_';
const SEED_SLUG = 'reset-play-test-seed';
const OWNER_EMAIL = 'owner@reset-play.local';
const fake = createFakeGenerator();
registerFixtures(fake);

let seedId: string;
let owner: Awaited<ReturnType<typeof makeAccount>>;
let bystander: Awaited<ReturnType<typeof makeAccount>>;
let partnerId: string;
let duetId: string;
let ownerImportId: string;

/** Every kind of row a player can have, as purge.integration.test.ts builds it. */
async function makeAccount(name: string, role: 'admin' | 'player') {
  const [user] = await db
    .insert(t.users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@reset-play.local`, role })
    .returning({ id: t.users.id });
  const userId = user.id;

  const storyline = await storylines.createStoryline(userId, {
    title: 'The Unsent Apology',
    sourceSurface: 'imessage',
    tone: 'wistful',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  await setOwnPronouns(userId, 'she');
  await db
    .update(t.persons)
    .set({ voiceProfile: { tone: 'dry' } })
    .where(eq(t.persons.id, self.id));
  const maya = await persons.getOrCreatePersonByHandle(userId, 'c_0123456789abcdef', 'Maya');
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  await storylines.relateCharacters(userId, storyline.id, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
  });
  await motifs.createMotif(userId, { label: 'the lasagna incident' }, [self.id, maya.id]);
  const [imported] = await db
    .insert(t.imports)
    .values({ userId, conversationKey: `conv-${name}`, storylineId: storyline.id })
    .returning({ id: t.imports.id });
  await db.insert(t.pushDevices).values({
    userId,
    token: `${CLERK}${name}`,
    environment: 'production',
    timeZone: 'UTC',
  });
  const [answer] = await db
    .insert(t.rebornAnswers)
    .values({ userId, question: 1, role: null, text: 'i stayed' })
    .returning({ id: t.rebornAnswers.id });
  // A pool story written from that answer: other players' to play, so it stays.
  const [poolStory] = await db
    .insert(t.storyTemplates)
    .values({
      origin: 'reborn',
      userId,
      sourceAnswerId: answer.id,
      status: 'ready',
      content: SEED_STORIES['summer-shift'],
    })
    .returning({ id: t.storyTemplates.id });
  // A story asked for in ChatGPT, still being written.
  const [context] = await db
    .insert(t.chatgptContexts)
    .values({
      userId,
      content: {
        about: 'my best friend and I stopped talking',
        people: [{ name: 'Maya', relationship: 'best friend', details: '' }],
        you: null,
      },
    })
    .returning({ id: t.chatgptContexts.id });
  await db.insert(t.storyTemplates).values({
    origin: 'chatgpt',
    userId,
    sourceContextId: context.id,
    status: 'pending',
  });

  const session = await sessions.startSession(userId, storyline.id);
  const turn = await generateTurn(userId, session.id, { generator: fake });
  // Answered, with the next beat open: deleting a beat's choices before the beat
  // would reopen it beside that one. Answered in their own words, so a typed
  // reply (its own `turn_choices` row) is among what goes.
  await answerTyped(userId, turn.id, typedSentinel(name));
  const open = await generateTurn(userId, session.id, { generator: fake });
  expect(open.id).not.toBe(turn.id);
  await db
    .update(t.storyTurns)
    .set({ pushHeldUntil: new Date(Date.now() + 3_600_000) })
    .where(eq(t.storyTurns.id, open.id));
  await db.insert(t.pushSends).values({ userId, kind: 'story_waiting', anchorTurnId: turn.id });
  // A DM on the phone: the phone's apps are read from surfaces like this one.
  await db.insert(t.turnSurfaces).values({
    turnId: turn.id,
    position: 5,
    type: 'dm_messages',
    version: 1,
    payload: { messages: [{ senderId: maya.id, text: 'you up?' }] },
  });
  await db.insert(t.personStandings).values({
    userId,
    personId: maya.id,
    closeness: 40,
    trust: 50,
    tension: 25,
    line: 'still a bit hurt',
  });
  await db.insert(t.personStandingChanges).values({
    userId,
    personId: maya.id,
    storylineId: storyline.id,
    turnId: turn.id,
    source: 'consequence',
    closenessDelta: -2,
    trustDelta: 0,
    tensionDelta: 3,
    closenessAfter: 40,
    trustAfter: 50,
    tensionAfter: 25,
  });
  await db.insert(t.personFacts).values({
    userId,
    personId: maya.id,
    storylineId: storyline.id,
    turnId: turn.id,
    source: 'consequence',
    content: 'knows you read the texts',
  });
  await db.insert(t.storyRecasts).values({
    userId,
    sessionId: session.id,
    templateId: poolStory.id,
    status: 'ready',
    assignments: [maya.id],
  });
  await db.insert(t.playerLife).values({ userId, mood: 40, social: 60, source: 'consequence' });
  await db.insert(t.playerLifeChanges).values({
    userId,
    storylineId: storyline.id,
    sessionId: session.id,
    turnId: turn.id,
    moodDelta: -2,
    socialDelta: 1,
    moodAfter: 40,
    socialAfter: 60,
  });
  await db
    .insert(t.lifeStoryLines)
    .values({ userId, sessionId: session.id, line: 'you danced', source: 'ending' });
  const [plan] = await db
    .insert(t.plans)
    .values({
      userId,
      storylineId: storyline.id,
      sessionId: session.id,
      turnId: turn.id,
      source: 'invite',
      status: 'accepted',
      title: "party at maya's",
      fromPersonId: maya.id,
      localDate: '2026-12-12',
      localTime: '21:00',
      timeZone: 'America/New_York',
    })
    .returning({ id: t.plans.id });
  await db.insert(t.planPeople).values({ planId: plan.id, personId: maya.id });
  await db.insert(t.playerCanon).values({
    userId,
    relationship: 'together',
    partnerPersonId: maya.id,
    home: 'lives with maya',
    schoolOrWork: 'senior at westfield high',
  });
  await db.insert(t.playerCanonHousehold).values({ userId, personId: maya.id, role: 'girlfriend' });
  await db.insert(t.storyReports).values({ userId, storylineId: storyline.id, reason: 'harmful' });

  return { userId, selfId: self.id, poolStoryId: poolStory.id, importId: imported.id };
}

/** Plays a seed story to its ending, so the next story is offered. */
async function finishAStory(userId: string) {
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, seedId, SEED_STORIES['close-friends'])
  );
  const session = await sessions.getSession(userId, sessionId);
  await db
    .update(t.storylines)
    .set({ targetBeats: 6 })
    .where(eq(t.storylines.id, session.storylineId));
  // What a beat leaves to run after it (consequences, the ending) is awaited
  // here, so nothing writes after the story is set up.
  const pending: Promise<void>[] = [];
  const deps = { generator: fake, later: (work: () => Promise<void>) => void pending.push(work()) };
  const first = await advanceSession(userId, sessionId, deps);
  await commitChoice(userId, first.id, first.choices[0].id);
  const ending = await advanceSession(userId, sessionId, deps);
  await Promise.all(pending);
  expect(ending.isEnding).toBe(true);
  return sessionId;
}

async function publicTables(): Promise<string[]> {
  const result = await db.execute<{ table_name: string }>(sql`
    select table_name from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE'
      and table_name not like '%drizzle%'`);
  return result.rows.map((r) => r.table_name).sort();
}

async function tablesWithColumn(column: string): Promise<string[]> {
  const result = await db.execute<{ table_name: string }>(sql`
    select table_name from information_schema.columns
    where table_schema = 'public' and column_name = ${column}`);
  return result.rows.map((r) => r.table_name).sort();
}

async function rowsWhere(table: string, column: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `
    )})`
  );
  return result.rows[0].n;
}

/** Every row of every table, as one digest per table: what "wrote nothing" means. */
async function fingerprint(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of await publicTables()) {
    const result = await db.execute<{ d: string }>(
      sql`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as d from ${sql.identifier(table)} x`
    );
    out[table] = result.rows[0].d;
  }
  return out;
}

/** Everything a user's id or storylines reach, table by table. */
async function footprint(userId: string): Promise<Record<string, number>> {
  const ids = (
    await db
      .select({ id: t.storylines.id })
      .from(t.storylines)
      .where(eq(t.storylines.userId, userId))
  ).map((r) => r.id);
  const out: Record<string, number> = {};
  for (const table of await tablesWithColumn('user_id')) {
    out[`${table}.user_id`] = await rowsWhere(table, 'user_id', [userId]);
  }
  for (const table of await tablesWithColumn('storyline_id')) {
    out[`${table}.storyline_id`] = await rowsWhere(table, 'storyline_id', ids);
  }
  const sessionIds = (
    await db
      .select({ id: t.storylineSessions.id })
      .from(t.storylineSessions)
      .where(eq(t.storylineSessions.userId, userId))
  ).map((r) => r.id);
  out['story_turns.session_id'] = await rowsWhere('story_turns', 'session_id', sessionIds);
  return out;
}

const wipe = async () => {
  await db.delete(t.users).where(like(t.users.clerkId, `${CLERK}%`));
  await db.delete(t.storyTemplates).where(eq(t.storyTemplates.slug, SEED_SLUG));
};

beforeAll(async () => {
  await wipe();
  [{ id: seedId }] = await db
    .insert(t.storyTemplates)
    .values({
      origin: 'seed',
      slug: SEED_SLUG,
      status: 'ready',
      content: SEED_STORIES['close-friends'],
    })
    .returning({ id: t.storyTemplates.id });

  owner = await makeAccount('owner', 'admin');
  bystander = await makeAccount('bystander', 'player');
  ownerImportId = owner.importId;
  await redis('the test needs it').set(`import:${ownerImportId}`, 'ciphertext', 'EX', 600);

  // A story for two: the owner invited a real player, and both sides started.
  [{ id: partnerId }] = await db
    .insert(t.users)
    .values({ clerkId: `${CLERK}partner`, email: 'partner@reset-play.local' })
    .returning({ id: t.users.id });
  await db.insert(t.persons).values({ userId: partnerId, name: 'You', isSelf: true });
  const { code } = await createInvite(owner.userId, 'Olive');
  ({ duetId } = await acceptInvite(partnerId, code, 'Pat'));
  await startNextStory(owner.userId, await finishAStory(owner.userId), { how: 'begin_now' });
  await startNextStory(partnerId, await finishAStory(partnerId), { how: 'begin_now' });
  const [duet] = await db.select().from(t.duets).where(eq(t.duets.id, duetId));
  expect(duet.sideAStorylineId).not.toBeNull();
  expect(duet.sideBStorylineId).not.toBeNull();
  // Something crossed each way.
  await db.insert(t.duetCrossings).values([
    {
      duetId,
      toUserId: partnerId,
      fromSide: 'a',
      toStorylineId: duet.sideBStorylineId,
      title: 'Olive called',
      description: 'Olive called about the party.',
    },
    {
      duetId,
      toUserId: owner.userId,
      fromSide: 'b',
      toStorylineId: duet.sideAStorylineId,
      title: 'Pat texted',
      description: 'Pat texted back.',
    },
  ]);
});

afterAll(async () => {
  await wipe();
  await redis('the test needs it').del(`import:${ownerImportId}`);
});

describe('resetPlay', () => {
  it('knows what to do with every table in the schema', async () => {
    const classified = new Set<string>([...RESET_STEPS.map((s) => s.table), ...KEPT_TABLES]);
    const unclassified = (await publicTables()).filter((table) => !classified.has(table));
    expect(unclassified).toEqual([]);
  });

  it('refuses an account that is not an admin, and one that does not exist', async () => {
    const before = await fingerprint();
    expect(await resetPlay('bystander@reset-play.local', { write: true })).toEqual({
      outcome: 'not_admin',
    });
    expect(await resetPlay('nobody@reset-play.local', { write: true })).toEqual({
      outcome: 'no_account',
    });
    expect(await fingerprint()).toEqual(before);
  });

  it('counts in a dry run and writes nothing', async () => {
    const before = await fingerprint();
    const result = await resetPlay(` ${OWNER_EMAIL.toUpperCase()} `, { write: false });
    expect(result.outcome).toBe('dry_run');
    if (result.outcome !== 'dry_run') return;
    expect(result.userId).toBe(owner.userId);
    expect(result.duetsLeft).toBe(1);
    for (const table of ['storylines', 'story_turns', 'turn_surfaces', 'persons', 'plans']) {
      expect({ table, some: result.deleted[table] > 0 }).toEqual({ table, some: true });
    }
    // Both crossings: the one to the owner, and the one from the owner's side.
    expect(result.deleted.duet_crossings).toBe(2);
    expect(await fingerprint()).toEqual(before);
    expect(await redis('the test needs it').exists(`import:${ownerImportId}`)).toBe(1);
  });

  describe('with --confirm', () => {
    let bystanderBefore: Record<string, number>;
    let partnerBefore: Record<string, number>;
    let ownerBefore: typeof t.users.$inferSelect;
    let dryCounts: Record<string, number>;
    let surfacesBefore: number;

    beforeAll(async () => {
      bystanderBefore = await footprint(bystander.userId);
      partnerBefore = await footprint(partnerId);
      [ownerBefore] = await db.select().from(t.users).where(eq(t.users.id, owner.userId));
      const surfaces = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from turn_surfaces s join story_turns x on x.id = s.turn_id
        join storyline_sessions ss on ss.id = x.session_id where ss.user_id = ${owner.userId}`);
      surfacesBefore = surfaces.rows[0].n;
      const dry = await resetPlay(OWNER_EMAIL, { write: false });
      if (dry.outcome !== 'dry_run') throw new Error('dry run refused');
      dryCounts = dry.deleted;
      const result = await resetPlay(OWNER_EMAIL, { write: true });
      if (result.outcome !== 'reset') throw new Error('reset refused');
      // The dry run said exactly what the real one did.
      expect(result.deleted).toEqual(dryCounts);
      expect(result.deleted.turn_surfaces).toBe(surfacesBefore);
      expect(surfacesBefore).toBeGreaterThan(0);
    });

    it('empties every play table for the account', async () => {
      const kept = new Set<string>(KEPT_TABLES);
      for (const table of await tablesWithColumn('user_id')) {
        const rows = await rowsWhere(table, 'user_id', [owner.userId]);
        if (table === 'persons') expect(rows).toBe(1);
        else if (table === 'story_templates') expect(rows).toBe(1);
        else if (!kept.has(table)) expect({ table, rows }).toEqual({ table, rows: 0 });
      }
      expect(await rowsWhere('duet_crossings', 'to_user_id', [owner.userId])).toBe(0);
      expect(await rowsWhere('motifs', 'user_id', [owner.userId])).toBe(0);
      // turn_choices has no user_id: the reply they typed goes with its beat.
      expect(await typedRows('owner')).toEqual([]);
      expect(await redis('the test needs it').exists(`import:${ownerImportId}`)).toBe(0);
    });

    it('keeps the account, its devices, invites, answers and its own person', async () => {
      const [after] = await db.select().from(t.users).where(eq(t.users.id, owner.userId));
      expect({ ...after, updatedAt: null }).toEqual({ ...ownerBefore, updatedAt: null });
      expect(await rowsWhere('push_devices', 'user_id', [owner.userId])).toBe(1);
      expect(await rowsWhere('invites', 'inviter_user_id', [owner.userId])).toBe(1);
      expect(await rowsWhere('reborn_answers', 'user_id', [owner.userId])).toBe(1);
      const [poolStory] = await db
        .select({ origin: t.storyTemplates.origin })
        .from(t.storyTemplates)
        .where(eq(t.storyTemplates.userId, owner.userId));
      expect(poolStory.origin).toBe('reborn');
      const [self] = await db.select().from(t.persons).where(eq(t.persons.userId, owner.userId));
      expect(self).toMatchObject({
        id: owner.selfId,
        isSelf: true,
        name: 'Blossom',
        pronouns: 'she',
        voiceProfile: null,
        castTier: null,
      });
    });

    it("leaves everyone else's rows alone", async () => {
      expect(await footprint(bystander.userId)).toEqual(bystanderBefore);
      expect(await typedRows('bystander')).toHaveLength(1);
    });

    it("leaves the story for two to the other player, as if the owner's account had gone", async () => {
      expect(await footprint(partnerId)).toEqual(partnerBefore);
      const [duet] = await db.select().from(t.duets).where(eq(t.duets.id, duetId));
      expect(duet.sideAUserId).toBeNull();
      expect(duet.sideAStorylineId).toBeNull();
      expect(duet.sideBUserId).toBe(partnerId);
      expect(duet.sideBStorylineId).not.toBeNull();
      expect(duet.sideAName).not.toBe('Olive');
      const [renamed] = await db
        .select({ name: t.persons.name })
        .from(t.characters)
        .innerJoin(t.persons, eq(t.persons.id, t.characters.personId))
        .where(eq(t.characters.id, duet.sideBPartnerCharacterId!));
      expect(renamed.name).toBe(duet.sideAName);
      // What crossed from the owner's side went with it.
      expect(
        await db
          .select()
          .from(t.duetCrossings)
          .where(and(eq(t.duetCrossings.duetId, duetId), eq(t.duetCrossings.fromSide, 'a')))
      ).toHaveLength(0);
    });

    it('gives the account a fresh world, and a new first story moves into it', async () => {
      expect(await getWorld(owner.userId)).toEqual({ events: [], truncated: false });
      expect(await currentPlaythrough(owner.userId)).toBeNull();

      // As a new player would: the first screen as a guest, then sign in at the save sheet.
      const guest = await createGuest(null);
      const { story } = await createGuestStory(
        guest.user.id,
        'are_you_up',
        { name: 'Jordan', relationship: 'crush', pronouns: 'they' },
        { pronounsGiven: true }
      );
      const claimed = await claimGuest({
        guestId: guest.user.id,
        clerkId: `${CLERK}owner`,
        fetchIdentity: async () => {
          throw new Error('the account exists');
        },
      });
      expect(claimed).toEqual({ merged: true, userId: owner.userId });
      expect((await currentPlaythrough(owner.userId))?.sessionId).toBe(story.sessionId);
      const selves = await db
        .select({ pronouns: t.persons.pronouns })
        .from(t.persons)
        .where(and(eq(t.persons.userId, owner.userId), eq(t.persons.isSelf, true)));
      expect(selves).toEqual([{ pronouns: 'she' }]);
      expect(await rowsWhere('storylines', 'user_id', [owner.userId])).toBe(1);
      expect(
        await db
          .select()
          .from(t.storylines)
          .where(inArray(t.storylines.userId, [guest.user.id]))
      ).toHaveLength(0);
    });
  });
});
