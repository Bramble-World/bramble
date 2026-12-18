import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  imports,
  pushDevices,
  rebornAnswers,
  storyReports,
  storylines as storylineTable,
  storyTemplates,
  users,
  chatgptContexts,
  personStandings,
  personStandingChanges,
  personFacts,
  storyRecasts,
  playerLife,
  playerLifeChanges,
  lifeStoryLines,
  storylineSessions,
  plans,
  planPeople,
  playerCanon,
  playerCanonHousehold,
  lifeDeals,
  storyTurns,
  turnChoices,
} from '@/db/schema/tables';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { drawLife } from '@/lib/life/deal/draw';
import { fakeLifeWriting } from '@/lib/life/deal/fake';
import { sheetFrom } from '@/lib/life/deal/sheet';
import { instantiateTemplate } from '@/lib/services/pool/next.service';
import { createFakeGenerator } from '@/lib/ai';
import { registerFixtures } from '@/lib/ai/fixtures';
import * as persons from '../persons/persons.service';
import { setOwnPronouns } from '../persons/self';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import * as motifs from '../motifs/motifs.service';
import { generateTurn } from '../generation/turns.service';
import { purgeUsersByEmail } from './users.writer';
import { answerTyped } from '../sessions/__fixtures__/typed-answer';

/** A reply typed on each account's first beat, found by its words. */
const typedSentinel = (email: string) => `typed sentinel for ${email}, never kept`;
const typedRows = (email: string) =>
  db
    .select({ id: turnChoices.id })
    .from(turnChoices)
    .where(eq(turnChoices.reply, typedSentinel(email)));

/**
 * "Email us and we delete your account" (privacy policy) rests on one claim:
 * deleting the `users` row leaves nothing of that person behind. That's only
 * true while every table cascades from it, and a new table with a missing
 * `onDelete` would break it silently. So this builds an account that touches
 * every kind of row, purges it, and then asks the schema itself, not a list
 * written here, which tables could still hold it.
 */
const OWNER = { clerkId: 'user_purge_owner', email: 'Owner@Purge.local' };
const BYSTANDER = { clerkId: 'user_purge_bystander', email: 'bystander@purge.local' };

let ownerId: string;
let bystanderId: string;
let ownerStorylineIds: string[] = [];

async function makeAccount(clerkId: string, email: string) {
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: email.toLowerCase() })
    .returning({ id: users.id });
  const userId = user.id;

  const storyline = await storylines.createStoryline(userId, {
    title: 'The Unsent Apology',
    sourceSurface: 'imessage',
    tone: 'wistful',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');

  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  // The player's own pronouns live on this row, so they go with it.
  await setOwnPronouns(userId, 'she');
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
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'The message',
    description: 'One of them finally typed something.',
  });
  await motifs.createMotif(userId, { label: 'the lasagna incident' }, [self.id, maya.id]);
  await db
    .insert(imports)
    .values({ userId, conversationKey: 'conv-purge', storylineId: storyline.id });
  await db.insert(pushDevices).values({
    userId,
    token: clerkId,
    environment: 'production',
    timeZone: 'UTC',
  });
  const [answer] = await db
    .insert(rebornAnswers)
    .values({ userId, question: 1, role: null, text: 'i stayed' })
    .returning({ id: rebornAnswers.id });
  // A pool story written from that answer, which another player will copy.
  const [template] = await db
    .insert(storyTemplates)
    .values({
      origin: 'reborn',
      userId,
      sourceAnswerId: answer.id,
      status: 'ready',
      content: SEED_STORIES['summer-shift'],
    })
    .returning({ id: storyTemplates.id });

  // A story asked for in ChatGPT, still being written from what it sent.
  const [context] = await db
    .insert(chatgptContexts)
    .values({
      userId,
      content: {
        about: 'my best friend and I stopped talking',
        people: [{ name: 'Maya', relationship: 'best friend', details: '' }],
        you: null,
      },
    })
    .returning({ id: chatgptContexts.id });
  await db.insert(storyTemplates).values({
    origin: 'chatgpt',
    userId,
    sourceContextId: context.id,
    status: 'pending',
  });

  const fake = createFakeGenerator();
  registerFixtures(fake);
  const session = await sessions.startSession(userId, storyline.id);
  const turn = await generateTurn(userId, session.id, { generator: fake });
  // Answered in their own words: a typed reply is a `turn_choices` row, which
  // has no user_id for the scan below, so it is looked for by its words.
  await answerTyped(userId, turn.id, typedSentinel(email));
  // Set aside for a reply (pauses.ts): the row stays, and goes with the account.
  await db.update(storyTurns).set({ setAsideAt: new Date() }).where(eq(storyTurns.id, turn.id));
  // Life state: how Maya sees them, a change and something she knows.
  await db.insert(personStandings).values({
    userId,
    personId: maya.id,
    closeness: 40,
    trust: 50,
    tension: 25,
    line: 'still a bit hurt',
  });
  await db.insert(personStandingChanges).values({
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
  await db.insert(personFacts).values({
    userId,
    personId: maya.id,
    storylineId: storyline.id,
    turnId: turn.id,
    source: 'consequence',
    content: 'knows you read the texts',
  });
  // The standings backfill: the same, with no beat, and the story marked read.
  await db.insert(personStandingChanges).values({
    userId,
    personId: maya.id,
    storylineId: storyline.id,
    turnId: null,
    source: 'backfill',
    closenessDelta: 4,
    trustDelta: 0,
    tensionDelta: 0,
    closenessAfter: 44,
    trustAfter: 50,
    tensionAfter: 25,
    line: 'warming to you',
  });
  await db.insert(personFacts).values({
    userId,
    personId: maya.id,
    storylineId: storyline.id,
    turnId: null,
    source: 'backfill',
    content: 'you kept her secret',
  });
  await db
    .update(storylineSessions)
    .set({ standingsBackfilledAt: new Date(), standingsBackfillAttemptedAt: new Date() })
    .where(eq(storylineSessions.id, session.id));
  // Their next story, recast with Maya.
  await db.insert(storyRecasts).values({
    userId,
    sessionId: session.id,
    templateId: template.id,
    status: 'ready',
    assignments: [maya.id],
  });
  // "Your life": their own scales, a change to them and a timeline line.
  await db.insert(playerLife).values({ userId, mood: 40, social: 60, source: 'consequence' });
  await db.insert(playerLifeChanges).values({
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
    .insert(lifeStoryLines)
    .values({ userId, sessionId: session.id, line: 'you danced', source: 'ending' });
  // A plan on soon, the phone's calendar, with Maya on it.
  const [plan] = await db
    .insert(plans)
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
    .returning({ id: plans.id });
  await db.insert(planPeople).values({ planId: plan.id, personId: maya.id });
  // Their canon: together with Maya, living with her, both cascade.
  await db.insert(playerCanon).values({
    userId,
    relationship: 'together',
    partnerPersonId: maya.id,
    home: 'lives with maya',
    schoolOrWork: 'senior at westfield high',
  });
  await db.insert(playerCanonHousehold).values({ userId, personId: maya.id, role: 'girlfriend' });
  // The life game: a dealt life they started (its sheet on the storyline, its
  // clock on the session, its four bars), and another deal still on offer.
  const draw = drawLife(20261218);
  const sheet = sheetFrom(draw, fakeLifeWriting(draw));
  await db
    .update(storylineTable)
    .set({ lifeSheet: sheet })
    .where(eq(storylineTable.id, storyline.id));
  await db
    .update(storylineSessions)
    .set({ age: 16, stage: 1, lifeDate: '2026-12-18' })
    .where(eq(storylineSessions.id, session.id));
  await db.update(playerLife).set(sheet.bars).where(eq(playerLife.userId, userId));
  await db.insert(lifeDeals).values([
    { userId, sheet, seed: draw.seed, startedAt: new Date(), storylineId: storyline.id },
    { userId, sheet, seed: draw.seed, seen: [draw.name], rerollsUsed: 1 },
  ]);
  // A story they reported.
  await db.insert(storyReports).values({ userId, storylineId: storyline.id, reason: 'harmful' });

  return { userId, storylineId: storyline.id, templateId: template.id };
}

/** Every public table with a column of this name, read from the live schema. */
async function tablesWithColumn(column: string): Promise<string[]> {
  const result = await db.execute<{ table_name: string }>(sql`
    select table_name from information_schema.columns
    where table_schema = 'public' and column_name = ${column}
  `);
  return result.rows.map((r) => r.table_name);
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

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, OWNER.clerkId));
  await db.delete(users).where(eq(users.clerkId, BYSTANDER.clerkId));
  const owner = await makeAccount(OWNER.clerkId, OWNER.email);
  const bystander = await makeAccount(BYSTANDER.clerkId, BYSTANDER.email);
  ownerId = owner.userId;
  bystanderId = bystander.userId;
  ownerStorylineIds = [owner.storylineId];
  // The bystander is playing a copy of the owner's pool story.
  await db.transaction((tx) =>
    instantiateTemplate(tx, bystanderId, owner.templateId, SEED_STORIES['summer-shift'])
  );
});

afterAll(async () => {
  await db.delete(users).where(eq(users.clerkId, OWNER.clerkId));
  await db.delete(users).where(eq(users.clerkId, BYSTANDER.clerkId));
});

describe('purgeUsersByEmail', () => {
  it('deletes the account and every row it owned, in every table', async () => {
    const userTables = await tablesWithColumn('user_id');
    const storylineTables = await tablesWithColumn('storyline_id');
    // The scan is only meaningful if the account really did touch these tables.
    let before = 0;
    for (const table of userTables) before += await rowsWhere(table, 'user_id', [ownerId]);
    expect(before).toBeGreaterThan(5);
    expect(await typedRows(OWNER.email)).toHaveLength(1);

    // Matched case-insensitively, as every writer stores email lowercased.
    const purged = await purgeUsersByEmail('  OWNER@purge.LOCAL ');
    expect(purged).toEqual([{ id: ownerId, clerkId: OWNER.clerkId }]);

    expect(await rowsWhere('users', 'id', [ownerId])).toBe(0);
    for (const table of userTables) {
      expect({ table, rows: await rowsWhere(table, 'user_id', [ownerId]) }).toEqual({
        table,
        rows: 0,
      });
    }
    for (const table of storylineTables) {
      expect({ table, rows: await rowsWhere(table, 'storyline_id', ownerStorylineIds) }).toEqual({
        table,
        rows: 0,
      });
    }
    expect(await typedRows(OWNER.email)).toEqual([]);
  });

  it("leaves everyone else's data alone", async () => {
    expect(await rowsWhere('users', 'id', [bystanderId])).toBe(1);
    expect(await rowsWhere('storylines', 'user_id', [bystanderId])).toBe(2);
    expect(await typedRows(BYSTANDER.email)).toHaveLength(1);
  });

  /**
   * The author's pool stories go with them (the user_id scan above covers
   * story_templates), and a player already playing one keeps their copy: it is
   * their own rows, and only its link back to the pool is cleared.
   */
  it("takes the author's stories out of the pool and leaves players' copies", async () => {
    const copies = await db
      .select({ templateId: storylineTable.templateId, title: storylineTable.title })
      .from(storylineTable)
      .where(eq(storylineTable.userId, bystanderId));
    expect(copies).toContainEqual({ templateId: null, title: SEED_STORIES['summer-shift'].title });
  });

  it('is a no-op for an email with no account', async () => {
    expect(await purgeUsersByEmail('nobody@purge.local')).toEqual([]);
  });
});
