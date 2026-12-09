import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Merging duplicate people against a real database: the same person minted
 * once per story (a pool story copied before recasting existed) merged into
 * one, with every row that pointed at a duplicate pointing at the survivor,
 * nothing lost to a cascade, the story still playable, nobody else touched,
 * and new stories reusing the player's people instead of minting them again.
 */
const flags = vi.hoisted(() => ({
  MERGE_PEOPLE: 'admins' as 'admins' | 'on' | 'off',
  LIFE_STATE: 'admins' as 'admins' | 'on' | 'off',
  RECAST: 'off' as 'admins' | 'on' | 'off',
  STORYTELLER: 'off' as 'admins' | 'on' | 'off',
}));
vi.mock('@/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/env')>();
  return {
    env: new Proxy(actual.env, {
      get: (target, key) =>
        typeof key === 'string' && key in flags
          ? flags[key as keyof typeof flags]
          : Reflect.get(target, key),
    }),
  };
});

const { and, eq, inArray, like, sql } = await import('drizzle-orm');
const { db } = await import('@/index');
const {
  characters,
  duets,
  motifParticipants,
  motifs,
  personFacts,
  personRelationships,
  personStandingChanges,
  personStandings,
  persons,
  playerCanon,
  playerCanonHousehold,
  storyRecasts,
  storylineSessions,
  storylines,
  storyTemplates,
  storyTurns,
  turnSurfaces,
  users,
} = await import('@/db/schema/tables');
const { SEED_STORIES } = await import('@/lib/pool/seeds');
const { createFakeGenerator } = await import('@/lib/ai');
const { registerFixtures } = await import('@/lib/ai/fixtures');
const { MAIN_CAST_MAX } = await import('@/lib/life/cast');
const { MAX_FACTS_PER_PERSON } = await import('@/lib/life/standing');
const { instantiateTemplate, startNextStory } = await import('../pool/next.service');
const sessions = await import('../sessions/sessions.service');
const { generateTurn } = await import('../generation/turns.service');
const { deleteStory } = await import('../chatgpt/chatgpt.service');
const { purgeUsersByEmail } = await import('../users/users.writer');
const { createGuest } = await import('../guests/guests.service');
const { claimGuest } = await import('../guests/guests.claim');
const { PERSON_REFERENCES, mergeDuplicatePeople, mergePlayerPeople, referencesTo } =
  await import('./merge-people.service');

type StoryTemplate = (typeof SEED_STORIES)[string];

const CLERK = 'user_mergepeople_';
const SLUG = 'mergepeople-';
// Jayden (he, your ex) and Priya (she, your best friend).
const SOFT_LAUNCH = SEED_STORIES['soft-launch'] as StoryTemplate;

const day = (n: number) => new Date(Date.UTC(2026, 11, n, 12));

async function makePlayer(name: string, role: 'admin' | 'player' = 'admin'): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@mergepeople.local`, role })
    .returning({ id: users.id });
  await db.insert(persons).values({ userId: user.id, name: 'Blossom', isSelf: true });
  return user.id;
}

async function template(
  content: StoryTemplate,
  values: Partial<typeof storyTemplates.$inferInsert> = {}
): Promise<string> {
  const [row] = await db
    .insert(storyTemplates)
    .values({
      origin: 'seed',
      slug: `${SLUG}${crypto.randomUUID()}`,
      status: 'ready',
      content,
      ...values,
    })
    .returning({ id: storyTemplates.id });
  return row.id;
}

/** A pool story copied into the player's rows as it was before recasting: new people every time. */
async function copied(userId: string, templateId: string, content: StoryTemplate, at: Date) {
  const sessionId = await db.transaction((tx) =>
    instantiateTemplate(tx, userId, templateId, content)
  );
  const [session] = await db
    .select({ storylineId: storylineSessions.storylineId })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  const cast = await db
    .select({ personId: characters.personId, characterId: characters.id, name: persons.name })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(and(eq(characters.storylineId, session.storylineId), eq(persons.isSelf, false)));
  // When it was copied: the people were made then.
  await db
    .update(persons)
    .set({ createdAt: at })
    .where(
      inArray(
        persons.id,
        cast.map((c) => c.personId)
      )
    );
  await db.update(storylines).set({ createdAt: at }).where(eq(storylines.id, session.storylineId));
  const of = (name: string) => cast.find((c) => c.name === name)!;
  return { sessionId, storylineId: session.storylineId, of };
}

async function standing(
  userId: string,
  personId: string,
  storylineId: string,
  values: { closeness: number; line?: string | null; memory?: string | null; at: Date }
) {
  await db.insert(personStandings).values({
    userId,
    personId,
    closeness: values.closeness,
    trust: 50,
    tension: 25,
    line: values.line ?? null,
    memory: values.memory ?? null,
    updatedAt: values.at,
  });
  await db.insert(personStandingChanges).values({
    userId,
    personId,
    storylineId,
    source: 'consequence',
    closenessDelta: 5,
    trustDelta: 0,
    tensionDelta: 0,
    closenessAfter: values.closeness,
    trustAfter: 50,
    tensionAfter: 25,
    line: values.line ?? null,
    memory: values.memory ?? null,
    createdAt: values.at,
  });
}

async function fact(userId: string, personId: string, content: string, at: Date) {
  await db
    .insert(personFacts)
    .values({ userId, personId, source: 'consequence', content, createdAt: at });
}

async function peopleOf(userId: string) {
  return db
    .select({
      id: persons.id,
      name: persons.name,
      castTier: persons.castTier,
      createdAt: persons.createdAt,
    })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, false)))
    .orderBy(persons.name, persons.id);
}

async function selfOf(userId: string): Promise<string> {
  const [self] = await db
    .select({ id: persons.id })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)));
  return self.id;
}

async function relationshipToSelf(userId: string, personId: string) {
  const self = await selfOf(userId);
  const [a, b] = [self, personId].sort();
  const rows = await db
    .select({ type: personRelationships.relationshipType })
    .from(personRelationships)
    .where(and(eq(personRelationships.personAId, a), eq(personRelationships.personBId, b)));
  return rows;
}

/**
 * The production case: two Jaydens and two Priyas, one pair from a Dec 3
 * story, the other from a Dec 4 story, each with its own life state.
 */
async function twoOfEach(name: string) {
  const userId = await makePlayer(name);
  const templateId = await template(SOFT_LAUNCH);
  const first = await copied(userId, templateId, SOFT_LAUNCH, day(3));
  const second = await copied(userId, templateId, SOFT_LAUNCH, day(4));
  const jayden1 = first.of('Jayden').personId;
  const jayden2 = second.of('Jayden').personId;
  const priya1 = first.of('Priya').personId;
  const priya2 = second.of('Priya').personId;

  // Jayden: the Dec 3 one has the more recent change, so he survives.
  await standing(userId, jayden1, first.storylineId, {
    closeness: 22,
    line: 'still sore about the hoodie',
    at: day(5),
  });
  await standing(userId, jayden2, second.storylineId, {
    closeness: 48,
    line: 'warming up again',
    memory: 'you answered at 2 am',
    at: day(4),
  });
  await fact(userId, jayden1, 'Knows you kept the hoodie.', day(3));
  await fact(userId, jayden2, 'you kept the hoodie', day(4));
  await fact(userId, jayden2, 'Knows that you saw the post.', day(4));

  // Priya: neither has a change, so the newer (Dec 4) survives.
  await fact(userId, priya1, 'you cried at the bus stop', day(3));
  await db
    .update(persons)
    .set({ castTier: 'main', castTierAt: day(3) })
    .where(eq(persons.id, priya1));
  await db
    .update(persons)
    .set({ castTier: 'supporting', castTierAt: day(4) })
    .where(eq(persons.id, priya2));
  await db
    .update(persons)
    .set({ castTier: 'supporting', castTierAt: day(3) })
    .where(eq(persons.id, jayden1));
  await db
    .update(persons)
    .set({ castTier: 'main', castTierAt: day(4) })
    .where(eq(persons.id, jayden2));

  return { userId, templateId, first, second, jayden1, jayden2, priya1, priya2 };
}

let fake: ReturnType<typeof createFakeGenerator>;
let logs: string[];

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(like(storyTemplates.slug, `${SLUG}%`));
  flags.MERGE_PEOPLE = 'admins';
  flags.LIFE_STATE = 'admins';
  flags.RECAST = 'off';
  flags.STORYTELLER = 'off';
  fake = createFakeGenerator();
  registerFixtures(fake);
  logs = [];
  const capture = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
  await db.delete(storyTemplates).where(like(storyTemplates.slug, `${SLUG}%`));
});

describe('every reference to a person', () => {
  it('is one the merge repoints: the live schema has no foreign key to persons it misses', async () => {
    const result = await db.execute<{ ref: string }>(sql`
      select kcu.table_name || '.' || kcu.column_name as ref
      from information_schema.referential_constraints rc
      join information_schema.key_column_usage kcu on kcu.constraint_name = rc.constraint_name
      join information_schema.constraint_column_usage ccu on ccu.constraint_name = rc.constraint_name
      where ccu.table_name = 'persons' and kcu.table_schema = 'public'
    `);
    expect(result.rows.map((r) => r.ref).sort()).toEqual([...PERSON_REFERENCES].sort());
  });
});

describe('merging a player’s duplicate people', () => {
  it('merges two Jaydens and two Priyas: standing, changes, facts, tier and characters', async () => {
    const p = await twoOfEach('main');

    const result = await mergePlayerPeople(p.userId);
    expect(result).toMatchObject({ groups: 2, duplicates: 2, merged: 2, failed: 0, conflicts: [] });

    const people = await peopleOf(p.userId);
    expect(people.map((x) => x.id).sort()).toEqual([p.jayden1, p.priya2].sort());

    // Every character in both stories is the survivor.
    const cast = await db
      .select({ storylineId: characters.storylineId, personId: characters.personId })
      .from(characters)
      .where(inArray(characters.storylineId, [p.first.storylineId, p.second.storylineId]));
    const castIds = new Set(cast.map((c) => c.personId));
    expect(castIds.has(p.jayden2)).toBe(false);
    expect(castIds.has(p.priya1)).toBe(false);
    expect(cast.filter((c) => c.personId === p.jayden1)).toHaveLength(2);
    expect(cast.filter((c) => c.personId === p.priya2)).toHaveLength(2);

    // Jayden keeps his own standing (the most recent change), both histories,
    // the newest line and the newest memory anyone in the group was given.
    const [jayden] = await db
      .select()
      .from(personStandings)
      .where(eq(personStandings.personId, p.jayden1));
    expect(jayden).toMatchObject({
      closeness: 22,
      line: 'still sore about the hoodie',
      memory: 'you answered at 2 am',
    });
    expect(
      await db.select().from(personStandings).where(eq(personStandings.userId, p.userId))
    ).toHaveLength(1);
    const changes = await db
      .select({ personId: personStandingChanges.personId })
      .from(personStandingChanges)
      .where(eq(personStandingChanges.userId, p.userId));
    expect(changes).toHaveLength(2);
    expect(changes.every((c) => c.personId === p.jayden1)).toBe(true);

    // Facts: unioned, tidied, one of each.
    const facts = await db
      .select({ content: personFacts.content })
      .from(personFacts)
      .where(eq(personFacts.personId, p.jayden1));
    expect(facts.map((f) => f.content).sort()).toEqual(['you kept the hoodie', 'you saw the post']);
    const priyaFacts = await db
      .select({ content: personFacts.content })
      .from(personFacts)
      .where(eq(personFacts.personId, p.priya2));
    expect(priyaFacts.map((f) => f.content)).toEqual(['you cried at the bus stop']);

    // Tier: the higher of the two.
    expect(people.find((x) => x.id === p.jayden1)?.castTier).toBe('main');
    expect(people.find((x) => x.id === p.priya2)?.castTier).toBe('main');

    // What they are to the player, once.
    expect(await relationshipToSelf(p.userId, p.jayden1)).toEqual([{ type: 'your ex' }]);
    const self = await selfOf(p.userId);
    const relations = await db
      .select()
      .from(personRelationships)
      .where(eq(personRelationships.userId, p.userId));
    expect(relations).toHaveLength(2);
    expect(relations.every((r) => [r.personAId, r.personBId].includes(self))).toBe(true);

    // Nothing points at a duplicate any more.
    expect(await referencesTo(db, p.userId, [p.jayden2, p.priya1])).toBe(0);

    // Logged with ids and counts, never a name.
    const merged = logs.filter((l) => l.includes('"people_merged"'));
    expect(merged).toHaveLength(2);
    for (const line of merged) {
      expect(line).not.toMatch(/Jayden|Priya|hoodie|bus stop/);
      expect(JSON.parse(line)).toMatchObject({ event: 'people_merged', userId: p.userId });
    }
  });

  it("repoints the reader's canon: their partner and who they live with", async () => {
    const p = await twoOfEach('main');
    // Jayden's duplicate is the partner, both Priyas live with them.
    await db.insert(playerCanon).values({
      userId: p.userId,
      relationship: 'together',
      partnerPersonId: p.jayden2,
      home: 'lives with priya',
    });
    await db.insert(playerCanonHousehold).values([
      { userId: p.userId, personId: p.priya1, role: 'roommate' },
      { userId: p.userId, personId: p.priya2, role: 'roommate' },
    ]);

    await mergePlayerPeople(p.userId);

    const [canon] = await db.select().from(playerCanon).where(eq(playerCanon.userId, p.userId));
    expect(canon).toMatchObject({ relationship: 'together', partnerPersonId: p.jayden1 });
    const household = await db
      .select({ personId: playerCanonHousehold.personId, role: playerCanonHousehold.role })
      .from(playerCanonHousehold)
      .where(eq(playerCanonHousehold.userId, p.userId));
    expect(household).toEqual([{ personId: p.priya2, role: 'roommate' }]);
    expect(await referencesTo(db, p.userId, [p.jayden2, p.priya1])).toBe(0);
  });

  it("waits for a canon write in progress: it takes the player's canon lock first", async () => {
    const p = await twoOfEach('main');
    await db.insert(playerCanon).values({
      userId: p.userId,
      relationship: 'together',
      partnerPersonId: p.jayden2,
    });
    // A canon write holding the lock (as `recordCanon` does) on another connection.
    const writer = await db.$client.connect();
    let merged = false;
    let merging: Promise<unknown>;
    try {
      await writer.query('begin');
      await writer.query('select pg_advisory_xact_lock(hashtext($1))', [
        `player_canon:${p.userId}`,
      ]);
      merging = mergePlayerPeople(p.userId).then((r) => {
        merged = true;
        return r;
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(merged).toBe(false);
    } finally {
      await writer.query('commit');
      writer.release();
    }
    expect(await merging!).toMatchObject({ merged: 2, failed: 0 });
    const [canon] = await db.select().from(playerCanon).where(eq(playerCanon.userId, p.userId));
    expect(canon.partnerPersonId).toBe(p.jayden1);
  });

  it('keeps the survivor as new as the newest of them, so its ChatGPT story still counts them', async () => {
    const p = await twoOfEach('created');
    await mergePlayerPeople(p.userId);
    const people = await peopleOf(p.userId);
    // Jayden survived from Dec 3, by his standing; he is now as new as Dec 4's.
    expect(people.find((x) => x.id === p.jayden1)?.createdAt.toISOString()).toBe(
      day(4).toISOString()
    );
  });

  it('repoints a text from a duplicate, so old beats and the phone still show who sent it', async () => {
    const p = await twoOfEach('surfaces');
    const turn = await generateTurn(p.userId, p.second.sessionId, { generator: fake });
    await db.insert(turnSurfaces).values({
      turnId: turn.id,
      position: 90,
      type: 'imessage_notifications',
      version: 1,
      payload: {
        clockTime: '1:47',
        dateLabel: null,
        notifications: [
          { characterId: p.second.of('Jayden').characterId, personId: p.jayden2, text: 'u up' },
        ],
      },
    });
    await db
      .update(storylineSessions)
      .set({ nextFocusPersonId: p.jayden2, nextAvoidPersonIds: [p.priya1, p.priya2] })
      .where(eq(storylineSessions.id, p.first.sessionId));
    const [recast] = await db
      .insert(storyRecasts)
      .values({
        userId: p.userId,
        sessionId: p.first.sessionId,
        templateId: p.templateId,
        status: 'ready',
        assignments: [p.jayden2, null],
      })
      .returning({ id: storyRecasts.id });
    const [motif] = await db
      .insert(motifs)
      .values({ userId: p.userId, label: 'the hoodie' })
      .returning({ id: motifs.id });
    await db.insert(motifParticipants).values([
      { motifId: motif.id, personId: p.jayden1 },
      { motifId: motif.id, personId: p.jayden2 },
    ]);

    await mergePlayerPeople(p.userId);

    const open = await sessions.getOpenTurn(p.userId, p.second.sessionId);
    const texts = open!.surfaces.find(
      (s) => s.type === 'imessage_notifications' && s.notifications.some((n) => n.text === 'u up')
    );
    expect(texts).toBeDefined();
    if (texts?.type === 'imessage_notifications') {
      expect(texts.notifications[0].sender).toMatchObject({ id: p.jayden1, name: 'Jayden' });
    }
    const [session] = await db
      .select()
      .from(storylineSessions)
      .where(eq(storylineSessions.id, p.first.sessionId));
    expect(session.nextFocusPersonId).toBe(p.jayden1);
    expect(session.nextAvoidPersonIds).toEqual([p.priya2]);
    const [row] = await db.select().from(storyRecasts).where(eq(storyRecasts.id, recast.id));
    expect(row.assignments).toEqual([p.jayden1, null]);
    expect(
      await db.select().from(motifParticipants).where(eq(motifParticipants.motifId, motif.id))
    ).toEqual([{ motifId: motif.id, personId: p.jayden1 }]);
  });

  it('leaves both stories playable', async () => {
    const p = await twoOfEach('playable');
    const before = await generateTurn(p.userId, p.first.sessionId, { generator: fake });
    await mergePlayerPeople(p.userId);

    // The open beat reads, is answered, and the next is written.
    const open = await sessions.getOpenTurn(p.userId, p.first.sessionId);
    expect(open?.id).toBe(before.id);
    await sessions.answerTurn(p.userId, before.id, before.choices[0].id);
    const next = await generateTurn(p.userId, p.first.sessionId, { generator: fake });
    expect(next.id).not.toBe(before.id);
    // And the other story starts as it would have.
    const other = await generateTurn(p.userId, p.second.sessionId, { generator: fake });
    expect(other.choices.length).toBeGreaterThan(0);
  });

  it('never merges a sister Maya and a coworker Maya, and logs it', async () => {
    const userId = await makePlayer('conflict');
    const self = await selfOf(userId);
    const made = await db
      .insert(persons)
      .values([
        { userId, name: 'Maya', pronouns: 'she' },
        { userId, name: 'maya', pronouns: 'she' },
      ])
      .returning({ id: persons.id });
    for (const [person, type] of [
      [made[0].id, 'your sister'],
      [made[1].id, 'your coworker'],
    ] as const) {
      const [a, b] = [self, person].sort();
      await db
        .insert(personRelationships)
        .values({ userId, personAId: a, personBId: b, relationshipType: type });
    }

    const result = await mergePlayerPeople(userId);
    expect(result).toMatchObject({ groups: 0, merged: 0 });
    expect(result.conflicts).toEqual([
      { personIds: made.map((m) => m.id).sort(), reason: 'relationship' },
    ]);
    expect(await peopleOf(userId)).toHaveLength(2);
    const skipped = logs.find((l) => l.includes('"people_merge_skipped"'));
    expect(skipped).toBeDefined();
    expect(skipped).not.toMatch(/Maya|sister|coworker/);
  });

  it('merges Ivo, your partner in one story and your ex in the next: he is your ex now, with both histories', async () => {
    const userId = await makePlayer('partner-ex');
    const asPartner: StoryTemplate = {
      ...SOFT_LAUNCH,
      cast: [
        { ...SOFT_LAUNCH.cast[0], name: 'Ivo', relationshipType: 'your partner' },
        SOFT_LAUNCH.cast[1],
      ],
    };
    const asEx: StoryTemplate = {
      ...SOFT_LAUNCH,
      cast: [
        { ...SOFT_LAUNCH.cast[0], name: 'Ivo', relationshipType: 'your ex' },
        SOFT_LAUNCH.cast[1],
      ],
    };
    const first = await copied(userId, await template(asPartner), asPartner, day(3));
    const second = await copied(userId, await template(asEx), asEx, day(4));
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: day(3) })
      .where(eq(storylineSessions.id, first.sessionId));
    await db
      .update(storylineSessions)
      .set({ lastActiveAt: day(6) })
      .where(eq(storylineSessions.id, second.sessionId));
    const partner = first.of('Ivo').personId;
    const ex = second.of('Ivo').personId;
    // The partner has the more recent standing change, so he survives, and
    // still takes the ex's relationship: it's from the more recently played story.
    await standing(userId, partner, first.storylineId, {
      closeness: 70,
      memory: 'you said it first',
      at: day(7),
    });
    await standing(userId, ex, second.storylineId, { closeness: 25, at: day(5) });
    await fact(userId, partner, 'you said it first', day(3));
    await fact(userId, ex, 'you kept his hoodie', day(5));

    const result = await mergePlayerPeople(userId);
    expect(result.conflicts).toEqual([]);
    expect(result.merges).toEqual(
      expect.arrayContaining([{ survivorId: partner, duplicateIds: [ex] }])
    );

    const people = await peopleOf(userId);
    expect(people.filter((x) => x.name === 'Ivo').map((x) => x.id)).toEqual([partner]);
    expect(await relationshipToSelf(userId, partner)).toEqual([{ type: 'your ex' }]);
    // Both histories, on him.
    const changes = await db
      .select({ storylineId: personStandingChanges.storylineId })
      .from(personStandingChanges)
      .where(eq(personStandingChanges.personId, partner));
    expect(changes.map((c) => c.storylineId).sort()).toEqual(
      [first.storylineId, second.storylineId].sort()
    );
    const facts = await db
      .select({ content: personFacts.content })
      .from(personFacts)
      .where(eq(personFacts.personId, partner));
    expect(facts.map((f) => f.content).sort()).toEqual([
      'you kept his hoodie',
      'you said it first',
    ]);
    // He is the character in both stories.
    const cast = await db
      .select({ personId: characters.personId })
      .from(characters)
      .where(
        and(
          inArray(characters.storylineId, [first.storylineId, second.storylineId]),
          inArray(characters.personId, [partner, ex])
        )
      );
    expect(cast.map((c) => c.personId)).toEqual([partner, partner]);
    expect(await referencesTo(db, userId, [ex])).toBe(0);
  });

  it('never touches another player', async () => {
    const p = await twoOfEach('mine');
    const other = await twoOfEach('theirs');
    const theirsBefore = await peopleOf(other.userId);

    const run = await mergeDuplicatePeople({ userId: p.userId });
    expect(run).toMatchObject({ players: 1, merged: 2 });
    expect(await peopleOf(other.userId)).toEqual(theirsBefore);
    expect(run.merges.every((m) => m.userId === p.userId)).toBe(true);
  });

  it('merges nobody the switches leave out', async () => {
    const admin = await twoOfEach('covered');
    const player = await makePlayer('uncovered', 'player');
    const templateId = await template(SOFT_LAUNCH);
    await copied(player, templateId, SOFT_LAUNCH, day(3));
    await copied(player, templateId, SOFT_LAUNCH, day(4));

    const run = await mergeDuplicatePeople({});
    expect(run.merges.map((m) => m.userId)).not.toContain(player);
    expect(await peopleOf(player)).toHaveLength(4);
    expect(run.merges.filter((m) => m.userId === admin.userId)).toHaveLength(2);

    flags.MERGE_PEOPLE = 'off';
    const other = await twoOfEach('switchedoff');
    expect(await mergeDuplicatePeople({ userId: other.userId })).toMatchObject({ players: 0 });
    expect(await peopleOf(other.userId)).toHaveLength(4);
  });

  it('is idempotent: a second run finds nothing', async () => {
    const p = await twoOfEach('twice');
    const first = await mergeDuplicatePeople({ userId: p.userId });
    expect(first).toMatchObject({ players: 1, groups: 2, merged: 2 });
    const people = await peopleOf(p.userId);
    const second = await mergeDuplicatePeople({ userId: p.userId });
    expect(second).toMatchObject({ players: 0, groups: 0, merged: 0 });
    expect(await peopleOf(p.userId)).toEqual(people);
  });

  it('writes nothing on a dry run, and prints only ids and counts', async () => {
    const p = await twoOfEach('dry');
    const snapshot = async () => ({
      people: await peopleOf(p.userId),
      characters: await db
        .select({ id: characters.id, personId: characters.personId })
        .from(characters)
        .orderBy(characters.id),
      changes: await db
        .select({ id: personStandingChanges.id, personId: personStandingChanges.personId })
        .from(personStandingChanges)
        .where(eq(personStandingChanges.userId, p.userId))
        .orderBy(personStandingChanges.id),
      facts: await db
        .select({
          id: personFacts.id,
          content: personFacts.content,
          personId: personFacts.personId,
        })
        .from(personFacts)
        .where(eq(personFacts.userId, p.userId))
        .orderBy(personFacts.id),
    });
    const before = await snapshot();

    const run = await mergeDuplicatePeople({ userId: p.userId, dryRun: true });
    expect(run).toMatchObject({ players: 1, groups: 2, duplicates: 2, merged: 0 });
    expect(run.merges.map((m) => m.survivorId).sort()).toEqual([p.jayden1, p.priya2].sort());
    expect(await snapshot()).toEqual(before);
    expect(JSON.stringify(run)).not.toMatch(/Jayden|Priya|hoodie/);
    expect(logs.some((l) => l.includes('"people_merged"'))).toBe(false);
  });

  it('takes the limit in players', async () => {
    await twoOfEach('limit-a');
    await twoOfEach('limit-b');
    const run = await mergeDuplicatePeople({ limit: 1, dryRun: true });
    expect(run.players).toBe(1);
  });

  it('carries on past players whose duplicates are kept apart, with after', async () => {
    const stuck = await makePlayer('after-stuck');
    const self = await selfOf(stuck);
    const made = await db
      .insert(persons)
      .values([
        { userId: stuck, name: 'Maya', pronouns: 'she' },
        { userId: stuck, name: 'Maya', pronouns: 'he' },
      ])
      .returning({ id: persons.id });
    expect(made).toHaveLength(2);
    expect(self).toBeTruthy();
    const p = await twoOfEach('after-next');
    const [first, second] = [stuck, p.userId].sort();

    const one = await mergeDuplicatePeople({ limit: 1, dryRun: true });
    expect(one.lastUserId).not.toBeNull();
    const rest = await mergeDuplicatePeople({ after: one.lastUserId!, dryRun: true });
    expect(rest.merges.every((m) => m.userId > one.lastUserId!)).toBe(true);
    // Between them, both players were looked at.
    const seen = new Set([
      one.lastUserId,
      ...rest.merges.map((m) => m.userId),
      ...rest.keptApart.map((k) => k.userId),
    ]);
    expect(seen.has(first) || seen.has(second)).toBe(true);
    expect(seen.has(p.userId)).toBe(true);
  });

  it('only counts a payload naming the person as a whole value', async () => {
    const p = await twoOfEach('substring');
    const turn = await generateTurn(p.userId, p.second.sessionId, { generator: fake });
    await db.insert(turnSurfaces).values({
      turnId: turn.id,
      position: 91,
      type: 'unknown_kind',
      version: 1,
      payload: { note: `ref-${p.jayden2}-x` },
    });
    const result = await mergePlayerPeople(p.userId);
    expect(result).toMatchObject({ merged: 2, failed: 0 });
  });

  it('cuts the main cast back to its cap after merging', async () => {
    const p = await twoOfEach('cap');
    // Five other main cast members, plus the two already main.
    const extra = await db
      .insert(persons)
      .values(
        Array.from({ length: MAIN_CAST_MAX }, (_, i) => ({
          userId: p.userId,
          name: `Friend${i}`,
          castTier: 'main' as const,
          castTierAt: day(2),
        }))
      )
      .returning({ id: persons.id });
    expect(extra).toHaveLength(MAIN_CAST_MAX);

    const result = await mergePlayerPeople(p.userId);
    expect(result.merged).toBe(2);
    const main = (await peopleOf(p.userId)).filter((x) => x.castTier === 'main');
    expect(main).toHaveLength(MAIN_CAST_MAX);
  });

  it('keeps the newest facts up to the cap', async () => {
    const p = await twoOfEach('facts');
    for (let i = 0; i < MAX_FACTS_PER_PERSON; i++) {
      await fact(p.userId, p.priya1, `you did thing ${i}`, new Date(day(1).getTime() + i * 1000));
    }
    await mergePlayerPeople(p.userId);
    const facts = await db
      .select({ content: personFacts.content })
      .from(personFacts)
      .where(eq(personFacts.personId, p.priya2));
    expect(facts).toHaveLength(MAX_FACTS_PER_PERSON);
    // The oldest went; the bus stop (Dec 3) is newer than all of these.
    expect(facts.map((f) => f.content)).toContain('you cried at the bus stop');
    expect(facts.map((f) => f.content)).not.toContain('you did thing 0');
  });
});

describe('ChatGPT stories’ real people', () => {
  it('never merges one with a pool story’s person of the same name, and lists the pair as kept apart', async () => {
    const userId = await makePlayer('real-vs-pool');
    const poolId = await template(SOFT_LAUNCH);
    const pool = await copied(userId, poolId, SOFT_LAUNCH, day(3));
    const chatgptId = await template(SOFT_LAUNCH, { origin: 'chatgpt', userId, slug: null });
    const real = await copied(userId, chatgptId, SOFT_LAUNCH, day(4));

    const run = await mergeDuplicatePeople({ userId });
    expect(run).toMatchObject({ players: 1, groups: 0, merged: 0, conflicts: 2 });
    expect(run.keptApart).toEqual(
      expect.arrayContaining([
        {
          userId,
          personIds: [pool.of('Jayden').personId, real.of('Jayden').personId].sort(),
          reason: 'chatgpt',
        },
      ])
    );
    expect(await peopleOf(userId)).toHaveLength(4);
  });
});

describe('stories for two', () => {
  it('never merges anyone in a story for two, nor either player’s people with the other’s', async () => {
    const a = await makePlayer('duet-a');
    const b = await makePlayer('duet-b');
    const duetContent: StoryTemplate = {
      ...SOFT_LAUNCH,
      cast: [
        ...SOFT_LAUNCH.cast,
        { ...SOFT_LAUNCH.cast[1], name: 'Sam', relationshipType: 'your friend' },
      ],
    };
    const poolId = await template(SOFT_LAUNCH);
    // A has Jayden and Priya from a pool story, and the same names in their side of a story for two.
    await copied(a, poolId, SOFT_LAUNCH, day(2));
    const aSide = await template(duetContent, { origin: 'duet', userId: a, slug: null });
    const aDuet = await copied(a, aSide, duetContent, day(3));
    // B, the other player, has their own side with the same premise.
    const bSide = await template(duetContent, { origin: 'duet', userId: b, slug: null });
    const bDuet = await copied(b, bSide, duetContent, day(3));
    const [duet] = await db
      .insert(duets)
      .values({
        premise: 'x',
        sideAUserId: a,
        sideBUserId: b,
        sideATemplateId: aSide,
        sideBTemplateId: bSide,
        sideAStorylineId: aDuet.storylineId,
        sideBStorylineId: bDuet.storylineId,
        sideAPartnerCharacterId: aDuet.of('Sam').characterId,
        sideBPartnerCharacterId: bDuet.of('Sam').characterId,
        sideAPartnerIndex: 2,
        sideBPartnerIndex: 2,
        sideAName: 'Sam',
        sideBName: 'Sam',
      })
      .returning({ id: duets.id });
    await db
      .update(storylines)
      .set({ duetId: duet.id })
      .where(inArray(storylines.id, [aDuet.storylineId, bDuet.storylineId]));
    const aBefore = await peopleOf(a);
    const bBefore = await peopleOf(b);

    const run = await mergeDuplicatePeople({});
    expect(run.merges.filter((m) => [a, b].includes(m.userId))).toEqual([]);
    expect(await peopleOf(a)).toEqual(aBefore);
    expect(await peopleOf(b)).toEqual(bBefore);
    await db.delete(duets).where(eq(duets.id, duet.id));
  });
});

describe('the purge cascade after a merge', () => {
  it('still deletes everything of the player’s, and only theirs', async () => {
    const p = await twoOfEach('purge');
    const other = await twoOfEach('purge-other');
    await mergePlayerPeople(p.userId);
    await mergePlayerPeople(other.userId);

    await purgeUsersByEmail('purge@mergepeople.local');
    for (const table of [
      persons,
      personStandings,
      personStandingChanges,
      personFacts,
      storylines,
    ]) {
      const left = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(table)
        .where(eq(table.userId, p.userId));
      expect(left[0].n).toBe(0);
    }
    expect(await peopleOf(other.userId)).toHaveLength(2);
  });
});

describe('deleting a ChatGPT story after a merge', () => {
  /**
   * A pool story with its own Jayden and Priya; a ChatGPT story about the
   * player's real Jayden and Priya; then another ChatGPT story about the same
   * Jayden and Priya, and Rafe.
   */
  async function withChatGPTStory(name: string) {
    const userId = await makePlayer(name);
    const inventedId = await template(SOFT_LAUNCH);
    const invented = await copied(userId, inventedId, SOFT_LAUNCH, day(2));
    const poolId = await template(SOFT_LAUNCH, { origin: 'chatgpt', userId, slug: null });
    const pool = await copied(userId, poolId, SOFT_LAUNCH, day(3));
    const content: StoryTemplate = {
      ...SOFT_LAUNCH,
      title: 'from chatgpt',
      cast: [
        ...SOFT_LAUNCH.cast,
        { ...SOFT_LAUNCH.cast[1], name: 'Rafe', pronouns: 'he', relationshipType: 'your cousin' },
      ],
    };
    const chatgptId = await template(content, { origin: 'chatgpt', userId, slug: null });
    const own = await copied(userId, chatgptId, content, day(4));
    return { userId, invented, pool, own, chatgptId, poolId };
  }

  it('keeps someone also in another story, with how they feel and what they know, and deletes the rest', async () => {
    const s = await withChatGPTStory('chatgpt');
    // The earlier ChatGPT story's Jayden has the newest change, so the older person survives.
    await standing(s.userId, s.own.of('Jayden').personId, s.own.storylineId, {
      closeness: 40,
      memory: 'you met his mom',
      at: day(4),
    });
    await standing(s.userId, s.pool.of('Jayden').personId, s.pool.storylineId, {
      closeness: 30,
      at: day(5),
    });
    await fact(s.userId, s.own.of('Jayden').personId, 'you know his middle name', day(4));
    const result = await mergePlayerPeople(s.userId);
    // Real people merge with each other; the pool story's own Jayden and Priya are kept apart.
    expect(result.merged).toBe(2);
    expect(result.conflicts.map((c) => c.reason)).toEqual(['chatgpt', 'chatgpt']);
    const jayden = s.pool.of('Jayden').personId;
    const priya = s.own.of('Priya').personId;
    const rafe = s.own.of('Rafe').personId;

    // A next story recast with Jayden, waiting.
    const [recast] = await db
      .insert(storyRecasts)
      .values({
        userId: s.userId,
        sessionId: s.pool.sessionId,
        templateId: s.poolId,
        status: 'ready',
        assignments: [jayden, null],
      })
      .returning({ id: storyRecasts.id });

    expect(await deleteStory(s.userId, s.chatgptId)).toBe(true);

    // Jayden and Priya stay: they're in the other ChatGPT story. Rafe was only in the deleted one.
    const left = (await peopleOf(s.userId)).map((x) => x.id);
    expect(left.sort()).toEqual(
      [jayden, priya, s.invented.of('Jayden').personId, s.invented.of('Priya').personId].sort()
    );
    expect(left).not.toContain(rafe);
    // They stay with how they feel and what they know.
    const [kept] = await db
      .select()
      .from(personStandings)
      .where(eq(personStandings.personId, jayden));
    expect(kept).toMatchObject({ closeness: 30, memory: 'you met his mom' });
    expect(
      (await db.select().from(personFacts).where(eq(personFacts.personId, jayden))).map(
        (f) => f.content
      )
    ).toContain('you know his middle name');
    // The rewritten story waiting with them in it is deleted.
    expect(await db.select().from(storyRecasts).where(eq(storyRecasts.id, recast.id))).toEqual([]);
    // The other ChatGPT story is untouched and its people are still its cast.
    const poolCast = await db
      .select({ personId: characters.personId })
      .from(characters)
      .where(eq(characters.storylineId, s.pool.storylineId));
    expect(poolCast.map((c) => c.personId)).toEqual(expect.arrayContaining([jayden, priya]));
  });
});

describe('new stories', () => {
  /** A player with Jayden and Priya from one story, and that story ended with the next chosen. */
  async function readyForNext(
    name: string,
    next: StoryTemplate,
    values: Partial<typeof storyTemplates.$inferInsert> = {}
  ) {
    const userId = await makePlayer(name);
    const firstId = await template(SOFT_LAUNCH);
    const first = await copied(userId, firstId, SOFT_LAUNCH, day(3));
    const nextId = await template(next, values);
    await db
      .update(storylineSessions)
      .set({ endedAt: new Date(), nextTemplateId: nextId })
      .where(eq(storylineSessions.id, first.sessionId));
    return { userId, first, nextId };
  }

  async function castOf(userId: string, sessionId: string) {
    const session = await sessions.getSession(userId, sessionId);
    return db
      .select({ personId: characters.personId, name: persons.name })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(and(eq(characters.storylineId, session.storylineId), eq(persons.isSelf, false)));
  }

  it('gives a pool story’s roles the player’s own people, not new ones', async () => {
    const twoTickets = SEED_STORIES['soft-launch'];
    const s = await readyForNext('pool', twoTickets);
    const { sessionId } = await startNextStory(s.userId, s.first.sessionId, { how: 'begin_now' });

    const cast = await castOf(s.userId, sessionId);
    expect(cast.map((c) => c.personId).sort()).toEqual(
      [s.first.of('Jayden').personId, s.first.of('Priya').personId].sort()
    );
    expect(await peopleOf(s.userId)).toHaveLength(2);
    // Nothing left to merge.
    expect((await mergePlayerPeople(s.userId, { dryRun: true })).groups).toBe(0);
  });

  it('gives someone new a role whose relationship can’t be the same person', async () => {
    const other: StoryTemplate = {
      ...SOFT_LAUNCH,
      cast: [{ ...SOFT_LAUNCH.cast[0], relationshipType: 'your brother' }, SOFT_LAUNCH.cast[1]],
    };
    const s = await readyForNext('differs', other);
    const { sessionId } = await startNextStory(s.userId, s.first.sessionId, { how: 'begin_now' });
    const cast = await castOf(s.userId, sessionId);
    const jayden = cast.find((c) => c.name === 'Jayden')!;
    expect(jayden.personId).not.toBe(s.first.of('Jayden').personId);
    expect(cast.find((c) => c.name === 'Priya')!.personId).toBe(s.first.of('Priya').personId);
  });

  it('leaves a ChatGPT story to its own match: the people who matter, by name and relationship', async () => {
    flags.RECAST = 'admins';
    const s = await readyForNext(
      'chatgpt-next',
      { ...SOFT_LAUNCH, title: 'mine' },
      { origin: 'chatgpt', slug: null }
    );
    await db
      .update(storyTemplates)
      .set({ userId: s.userId })
      .where(eq(storyTemplates.id, s.nextId));
    // Jayden matters (main cast); Priya was only ever an invented extra.
    await db
      .update(persons)
      .set({ castTier: 'main', castTierAt: day(3) })
      .where(eq(persons.id, s.first.of('Jayden').personId));
    await db
      .update(persons)
      .set({ castTier: 'extra', castTierAt: day(3) })
      .where(eq(persons.id, s.first.of('Priya').personId));
    const { sessionId } = await startNextStory(s.userId, s.first.sessionId, { how: 'begin_now' });
    const cast = await castOf(s.userId, sessionId);
    expect(cast.find((c) => c.name === 'Jayden')!.personId).toBe(s.first.of('Jayden').personId);
    expect(cast.find((c) => c.name === 'Priya')!.personId).not.toBe(s.first.of('Priya').personId);
  });

  it('keeps a recast’s own assignments, and fills the rest by name', async () => {
    flags.RECAST = 'admins';
    const s = await readyForNext('recast', SOFT_LAUNCH);
    // A ready recast that cast Priya's role with her, and left Jayden's role as written.
    await db.insert(storyRecasts).values({
      userId: s.userId,
      sessionId: s.first.sessionId,
      templateId: s.nextId,
      status: 'ready',
      content: SOFT_LAUNCH,
      assignments: [null, s.first.of('Priya').personId],
    });
    const { sessionId } = await startNextStory(s.userId, s.first.sessionId, { how: 'begin_now' });
    const cast = await castOf(s.userId, sessionId);
    expect(cast.find((c) => c.name === 'Priya')!.personId).toBe(s.first.of('Priya').personId);
    expect(cast.find((c) => c.name === 'Jayden')!.personId).toBe(s.first.of('Jayden').personId);
    expect(await peopleOf(s.userId)).toHaveLength(2);
  });

  it('never gives a pool story’s role a ChatGPT story’s real person', async () => {
    const userId = await makePlayer('pool-not-real');
    const chatgptId = await template(SOFT_LAUNCH, { origin: 'chatgpt', userId, slug: null });
    const real = await copied(userId, chatgptId, SOFT_LAUNCH, day(3));
    const nextId = await template(SOFT_LAUNCH);
    await db
      .update(storylineSessions)
      .set({ endedAt: new Date(), nextTemplateId: nextId })
      .where(eq(storylineSessions.id, real.sessionId));
    const { sessionId } = await startNextStory(userId, real.sessionId, { how: 'begin_now' });
    const cast = await castOf(userId, sessionId);
    expect(cast.find((c) => c.name === 'Jayden')!.personId).not.toBe(real.of('Jayden').personId);
    expect(await peopleOf(userId)).toHaveLength(4);
  });

  it('copies as before with the switch off', async () => {
    flags.MERGE_PEOPLE = 'off';
    const s = await readyForNext('off', SOFT_LAUNCH);
    await startNextStory(s.userId, s.first.sessionId, { how: 'begin_now' });
    expect(await peopleOf(s.userId)).toHaveLength(4);
  });

  it('copies as before for a player the switch doesn’t cover', async () => {
    const userId = await makePlayer('notcovered', 'player');
    const firstId = await template(SOFT_LAUNCH);
    const first = await copied(userId, firstId, SOFT_LAUNCH, day(3));
    const nextId = await template(SOFT_LAUNCH);
    await db
      .update(storylineSessions)
      .set({ endedAt: new Date(), nextTemplateId: nextId })
      .where(eq(storylineSessions.id, first.sessionId));
    await startNextStory(userId, first.sessionId, { how: 'begin_now' });
    expect(await peopleOf(userId)).toHaveLength(4);
  });

  it('gives last story’s ex the role of this story’s partner, and he is your partner now', async () => {
    const back: StoryTemplate = {
      ...SOFT_LAUNCH,
      cast: [{ ...SOFT_LAUNCH.cast[0], relationshipType: 'your boyfriend' }, SOFT_LAUNCH.cast[1]],
    };
    const s = await readyForNext('ex-to-partner', back);
    const jayden = s.first.of('Jayden').personId;
    const { sessionId } = await startNextStory(s.userId, s.first.sessionId, { how: 'begin_now' });
    expect((await castOf(s.userId, sessionId)).find((c) => c.name === 'Jayden')!.personId).toBe(
      jayden
    );
    expect(await relationshipToSelf(s.userId, jayden)).toEqual([{ type: 'your boyfriend' }]);
    expect(await peopleOf(s.userId)).toHaveLength(2);
  });

  it('gives an unknown relationship the role’s, when reused', async () => {
    const s = await readyForNext('relationship', SOFT_LAUNCH);
    const jayden = s.first.of('Jayden').personId;
    const self = await selfOf(s.userId);
    const [a, b] = [self, jayden].sort();
    await db
      .update(personRelationships)
      .set({ relationshipType: null })
      .where(and(eq(personRelationships.personAId, a), eq(personRelationships.personBId, b)));
    const { sessionId } = await startNextStory(s.userId, s.first.sessionId, { how: 'begin_now' });
    expect((await castOf(s.userId, sessionId)).find((c) => c.name === 'Jayden')!.personId).toBe(
      jayden
    );
    expect(await relationshipToSelf(s.userId, jayden)).toEqual([{ type: 'your ex' }]);
  });
});

describe('a guest’s story moving into an account', () => {
  it('makes the guest’s Jayden the account’s Jayden', async () => {
    const accountId = await makePlayer('claim-account');
    const templateId = await template(SOFT_LAUNCH);
    const mine = await copied(accountId, templateId, SOFT_LAUNCH, day(3));
    const guest = await createGuest(null);
    const guestId = guest.user.id;
    try {
      await copied(guestId, templateId, SOFT_LAUNCH, day(4));
      const claimed = await claimGuest({
        guestId,
        clerkId: `${CLERK}claim-account`,
        fetchIdentity: async () => ({ email: 'claim-account@mergepeople.local' }) as never,
      });
      expect(claimed).toEqual({ merged: true, userId: accountId });
      const people = await peopleOf(accountId);
      expect(people.map((x) => x.name).sort()).toEqual(['Jayden', 'Priya']);
      // Two stories, one Jayden in both.
      const jayden = people.find((x) => x.name === 'Jayden')!.id;
      const cast = await db
        .select({ storylineId: characters.storylineId })
        .from(characters)
        .where(eq(characters.personId, jayden));
      expect(cast).toHaveLength(2);
      expect(cast.map((c) => c.storylineId)).toContain(mine.storylineId);
    } finally {
      await db.delete(users).where(eq(users.id, guestId));
    }
  });
});

describe('the session turn table is untouched by a merge', () => {
  it('moves no turns between sessions', async () => {
    const p = await twoOfEach('turns');
    await generateTurn(p.userId, p.first.sessionId, { generator: fake });
    const before = await db
      .select({ id: storyTurns.id, sessionId: storyTurns.sessionId })
      .from(storyTurns)
      .orderBy(storyTurns.id);
    await mergePlayerPeople(p.userId);
    const after = await db
      .select({ id: storyTurns.id, sessionId: storyTurns.sessionId })
      .from(storyTurns)
      .orderBy(storyTurns.id);
    expect(after).toEqual(before);
  });
});
