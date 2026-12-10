import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '@/index';
import {
  playerCanon,
  playerCanonHousehold,
  storylineSessions,
  storylines as storylinesTable,
  storyTemplates,
  users,
} from '@/db/schema/tables';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { NOTHING_ABOUT_THE_READER, registerFixtures } from '@/lib/ai/fixtures';
import { consequencePrompt, lifeConsequencePrompt } from '@/lib/ai/prompts/consequence.prompt';
import { canonBackfillPrompt } from '@/lib/ai/prompts/canon-backfill.prompt';
import { shortId } from '@/lib/ai/prompts/short-ids';
import type { StoredEnding } from '@/lib/endings/ending';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { commitChoice, generateConsequences, generateTurn } from '../generation/turns.service';
import { assembleStorylineContext } from '../generation/context.reader';
import { createGuest } from '../guests/guests.service';
import { claimGuest } from '../guests/guests.claim';
import { readerCanon, recordCanon, storedCanon } from './canon.service';
import { backfillCanon, backfillPlayerCanon, canonBackfilled } from './canon.backfill';

/**
 * The reader's canon through the real consequence step, the backfill and a
 * guest's claim, against the fake generator and a real database: what a story
 * establishes about "you", that a set-up only fills what's unknown, and that
 * every later prompt is told it.
 */
const ADMIN = 'user_canon_admin';
const PLAYER = 'user_canon_player';

type Account = {
  userId: string;
  storylineId: string;
  selfPersonId: string;
  selfCharacterId: string;
  mayaPersonId: string;
  mayaCharacterId: string;
  danaPersonId: string;
  danaCharacterId: string;
};
let admin: Account;
let player: Account;
let fake: FakeGenerator;

async function makeAccount(clerkId: string, role: 'admin' | 'player'): Promise<Account> {
  await db.delete(users).where(eq(users.clerkId, clerkId));
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@canon.local`, role })
    .returning({ id: users.id });
  const userId = user.id;

  const storyline = await storylines.createStoryline(userId, {
    title: 'The spare key',
    sourceSurface: 'imessage',
    tone: 'wry',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, { name: 'Maya' });
  const dana = await persons.createPerson(userId, { name: 'Dana' });
  await persons.linkPersons(userId, self.id, maya.id, 'your girlfriend');
  await persons.linkPersons(userId, self.id, dana.id, 'your mom');
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  const c = await storylines.castCharacter(userId, storyline.id, dana.id);
  await storylines.relateCharacters(userId, storyline.id, a.id, b.id, { closeness: 'close' });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'Maya was coming over for dinner with your mom.',
    participantCharacterIds: [a.id, b.id, c.id],
  });
  return {
    userId,
    storylineId: storyline.id,
    selfPersonId: self.id,
    selfCharacterId: a.id,
    mayaPersonId: maya.id,
    mayaCharacterId: b.id,
    danaPersonId: dana.id,
    danaCharacterId: c.id,
  };
}

async function answeredTurn(account: Account) {
  const session = await sessions.startSession(account.userId, account.storylineId);
  const turn = await generateTurn(account.userId, session.id, { generator: fake });
  await commitChoice(account.userId, turn.id, turn.choices[0].id);
  return turn;
}

/** The life prompt answers with this about the reader, and one beat. */
function aboutReaderAnswers(aboutReader: Record<string, unknown>) {
  fake.register(lifeConsequencePrompt, () => ({
    events: [
      {
        title: 'Dinner',
        description: 'Maya came over.',
        stakes: null,
        participantCharacterIds: [],
        actorCharacterId: null,
      },
    ],
    contextEntries: [],
    relationshipStates: [],
    standing: [],
    aboutReader: {
      source: 'story',
      relationship: null,
      partnerCharacterId: null,
      home: null,
      schoolOrWork: null,
      household: [],
      ...aboutReader,
    } as never,
  }));
}

const NOTHING = {
  source: 'story' as const,
  relationship: null,
  partnerPersonId: null,
  home: null,
  schoolOrWork: null,
  household: [],
};

async function canonRow(userId: string) {
  const [row] = await db.select().from(playerCanon).where(eq(playerCanon.userId, userId));
  return row;
}

beforeAll(async () => {
  admin = await makeAccount(ADMIN, 'admin');
  player = await makeAccount(PLAYER, 'player');
});

afterAll(async () => {
  await db.delete(users).where(eq(users.clerkId, ADMIN));
  await db.delete(users).where(eq(users.clerkId, PLAYER));
});

beforeEach(async () => {
  fake = createFakeGenerator();
  registerFixtures(fake);
  for (const account of [admin, player]) {
    await db.delete(storylineSessions).where(eq(storylineSessions.userId, account.userId));
    await db.delete(playerCanonHousehold).where(eq(playerCanonHousehold.userId, account.userId));
    await db.delete(playerCanon).where(eq(playerCanon.userId, account.userId));
  }
});

describe('the consequence step writes the canon', () => {
  it('from what the story established: a partner, home, household and school', async () => {
    aboutReaderAnswers({
      source: 'story',
      relationship: 'together',
      partnerCharacterId: shortId(admin.mayaCharacterId),
      home: 'lives with mom',
      schoolOrWork: 'senior at westfield high',
      household: [{ characterId: shortId(admin.danaCharacterId), role: 'mom' }],
    });
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    expect(fake.foregroundCalls.at(-1)!.promptName).toBe('consequence.life');
    expect(await canonRow(admin.userId)).toMatchObject({
      relationship: 'together',
      partnerPersonId: admin.mayaPersonId,
      home: 'lives with mom',
      schoolOrWork: 'senior at westfield high',
      backfilledAt: null,
    });
    expect((await storedCanon(admin.userId)).canon.household).toEqual([
      { personId: admin.danaPersonId, role: 'mom' },
    ]);

    // Every later prompt is told it: here, the next beat's.
    const next = await answeredTurn(admin);
    const writer = fake.foregroundCalls.find(
      (c) => c.promptName.startsWith('turn.') && c.prompt.includes('together with Maya')
    );
    expect(writer).toBeDefined();
    expect(writer!.prompt).toContain('- Lives with: Dana (mom).');
    expect(writer!.system).not.toContain('together with Maya');
    expect(next).toBeDefined();
  });

  it("a set-up only fills what's unknown; a decision's change overwrites", async () => {
    await recordCanon({
      userId: admin.userId,
      proposed: {
        source: 'choice',
        relationship: 'together',
        partnerPersonId: admin.mayaPersonId,
        home: 'lives with mom',
        schoolOrWork: null,
        household: [],
      },
    });

    // A new story's set-up says otherwise: it bends, the canon doesn't.
    aboutReaderAnswers({ source: 'story', relationship: 'single', home: 'lives alone' });
    await generateConsequences(admin.userId, (await answeredTurn(admin)).id, { generator: fake });
    expect(await canonRow(admin.userId)).toMatchObject({
      relationship: 'together',
      partnerPersonId: admin.mayaPersonId,
      home: 'lives with mom',
    });

    // But it fills a fact nobody knew yet.
    aboutReaderAnswers({ source: 'story', schoolOrWork: 'shifts at the boba place' });
    await generateConsequences(admin.userId, (await answeredTurn(admin)).id, { generator: fake });
    expect((await canonRow(admin.userId)).schoolOrWork).toBe('shifts at the boba place');

    // A decision that ends it does change it.
    aboutReaderAnswers({ source: 'choice', relationship: 'single' });
    await generateConsequences(admin.userId, (await answeredTurn(admin)).id, { generator: fake });
    expect(await canonRow(admin.userId)).toMatchObject({
      relationship: 'single',
      partnerPersonId: null,
      home: 'lives with mom',
    });
  });

  it('records nothing, and makes no row, when the story established nothing', async () => {
    aboutReaderAnswers({});
    await generateConsequences(admin.userId, (await answeredTurn(admin)).id, { generator: fake });
    expect(await canonRow(admin.userId)).toBeUndefined();
  });

  it('for every player, life state or not: the usual prompt asks for it too', async () => {
    fake.register(consequencePrompt, () => ({
      events: [],
      contextEntries: [],
      relationshipStates: [],
      aboutReader: {
        ...NOTHING_ABOUT_THE_READER,
        home: 'lives with mom',
        household: [{ characterId: shortId(player.danaCharacterId), role: 'mom' }],
      },
    }));
    const turn = await answeredTurn(player);
    await generateConsequences(player.userId, turn.id, { generator: fake });
    const call = fake.foregroundCalls.at(-1)!;
    expect(call.promptName).toBe('consequence.commit');
    expect(call.system).toContain('record what this story establishes about them (aboutReader)');
    expect(call.prompt).toContain(
      "Nothing about the reader's love life, home, or school or work is known yet."
    );
    expect(await canonRow(player.userId)).toMatchObject({ home: 'lives with mom' });
    // And read back for them, without the rest of the life layer.
    expect(
      (await assembleStorylineContext(player.userId, player.storylineId)).aboutReader
    ).toMatchObject({
      home: 'lives with mom',
      household: [{ personId: player.danaPersonId, name: 'Dana', role: 'mom' }],
    });
  });

  it('is never read for a deleted account', async () => {
    await recordCanon({
      userId: player.userId,
      proposed: { ...NOTHING, source: 'choice', relationship: 'single' },
    });
    expect(await readerCanon(player.userId)).toMatchObject({ relationship: 'single' });
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, player.userId));
    try {
      expect(await readerCanon(player.userId)).toBeNull();
    } finally {
      await db.update(users).set({ deletedAt: null }).where(eq(users.id, player.userId));
    }
  });

  it('believes a new partner only when the old one was in this story', async () => {
    const riley = await persons.createPerson(admin.userId, { name: 'Riley' });
    await recordCanon({
      userId: admin.userId,
      proposed: {
        ...NOTHING,
        source: 'choice',
        relationship: 'together',
        partnerPersonId: riley.id,
      },
    });
    // Riley was never in this story: "together with Maya" isn't believed.
    aboutReaderAnswers({
      source: 'choice',
      relationship: 'together',
      partnerCharacterId: shortId(admin.mayaCharacterId),
      home: 'lives with mom',
    });
    await generateConsequences(admin.userId, (await answeredTurn(admin)).id, { generator: fake });
    expect(await canonRow(admin.userId)).toMatchObject({
      relationship: 'together',
      partnerPersonId: riley.id,
      home: 'lives with mom',
    });
  });

  it("lets a story from the player's real life set the love life, once", async () => {
    const riley = await persons.createPerson(admin.userId, { name: 'Riley' });
    await recordCanon({
      userId: admin.userId,
      proposed: {
        ...NOTHING,
        source: 'choice',
        relationship: 'together',
        partnerPersonId: riley.id,
      },
    });
    // Made from what ChatGPT sent.
    const [template] = await db
      .insert(storyTemplates)
      .values({
        origin: 'chatgpt',
        userId: admin.userId,
        status: 'ready',
        content: SEED_STORIES['soft-launch'],
      })
      .returning({ id: storyTemplates.id });
    await db
      .update(storylinesTable)
      .set({ templateId: template.id })
      .where(eq(storylinesTable.id, admin.storylineId));
    try {
      aboutReaderAnswers({
        source: 'story',
        relationship: 'together',
        partnerCharacterId: shortId(admin.mayaCharacterId),
      });
      await generateConsequences(admin.userId, (await answeredTurn(admin)).id, { generator: fake });
      expect(await canonRow(admin.userId)).toMatchObject({
        relationship: 'together',
        partnerPersonId: admin.mayaPersonId,
        loveLifeStorylineId: admin.storylineId,
      });

      // Once: later set-up from the same story only fills.
      aboutReaderAnswers({ source: 'story', relationship: 'single' });
      await generateConsequences(admin.userId, (await answeredTurn(admin)).id, { generator: fake });
      expect(await canonRow(admin.userId)).toMatchObject({
        relationship: 'together',
        partnerPersonId: admin.mayaPersonId,
      });
    } finally {
      await db
        .update(storylinesTable)
        .set({ templateId: null })
        .where(eq(storylinesTable.id, admin.storylineId));
      await db.delete(storyTemplates).where(eq(storyTemplates.id, template.id));
    }
  });

  it("keeps only the player's own people: never the reader, never another player's", async () => {
    const changed = await recordCanon({
      userId: admin.userId,
      proposed: {
        source: 'choice',
        relationship: 'together',
        partnerPersonId: player.mayaPersonId,
        home: 'lives with mom',
        schoolOrWork: null,
        household: [
          { personId: admin.selfPersonId, role: 'me' },
          { personId: player.danaPersonId, role: 'mom' },
          { personId: admin.danaPersonId, role: 'mom' },
        ],
      },
    });
    expect(changed).toBe(true);
    const { canon } = await storedCanon(admin.userId);
    expect(canon).toEqual({
      relationship: 'together',
      partnerPersonId: null,
      home: 'lives with mom',
      schoolOrWork: null,
      household: [{ personId: admin.danaPersonId, role: 'mom' }],
    });
  });
});

describe('the backfill', () => {
  const ENDING: StoredEnding = {
    title: 'you stayed',
    summary: 'You and Maya made it official over dinner at your mom’s.',
    keyChoices: [],
    storyNights: 1,
    peopleMet: ['Maya', 'Dana'],
  };

  async function endedStory(account: Account) {
    const session = await sessions.startSession(account.userId, account.storylineId);
    await db
      .update(storylineSessions)
      .set({ endedAt: new Date(), ending: ENDING })
      .where(eq(storylineSessions.id, session.id));
  }

  const calls = () => fake.foregroundCalls.filter((c) => c.promptName === 'canon.backfill');
  // Only this file's players: other files' players share the database.
  const only = () => [admin.userId, player.userId];

  beforeEach(() => {
    fake.register(canonBackfillPrompt, ({ vars }) => {
      const key = (name: string) => vars.stories[0].people.find((p) => p.name === name)!.key;
      return {
        relationship: 'together',
        partner: key('Maya'),
        home: 'lives with mom',
        schoolOrWork: null,
        household: [{ person: key('Dana'), role: 'mom' }],
      };
    });
  });

  it('says who is owed on a dry run, and makes no call', async () => {
    await endedStory(admin);
    await endedStory(player);
    const result = await backfillCanon({ generator: fake, dryRun: true, userIds: only() });
    // Every player now, life state or not.
    expect(result).toMatchObject({ queued: 2, written: 0 });
    expect(calls()).toHaveLength(0);
  });

  it('reads the ending pages and who was met, and writes the canon once', async () => {
    await endedStory(admin);
    const first = await backfillCanon({ generator: fake, userIds: only() });
    expect(first).toMatchObject({ written: 1, failed: 0 });
    expect(calls()).toHaveLength(1);
    expect(calls()[0].prompt).toContain('You and Maya made it official');
    expect(await canonRow(admin.userId)).toMatchObject({
      relationship: 'together',
      partnerPersonId: admin.mayaPersonId,
      home: 'lives with mom',
    });
    expect(await canonBackfilled(admin.userId)).toBe(true);

    // Idempotent: a second run is owed nothing and makes no call.
    const second = await backfillCanon({ generator: fake, userIds: only() });
    expect(second).toMatchObject({ queued: 0, written: 0 });
    expect(await backfillPlayerCanon(admin.userId, { generator: fake })).toBe('skipped');
    expect(calls()).toHaveLength(1);
    expect((await storedCanon(admin.userId)).canon.household).toHaveLength(1);
  });

  it('never overwrites what the consequence step has set', async () => {
    await endedStory(admin);
    await recordCanon({
      userId: admin.userId,
      proposed: {
        source: 'choice',
        relationship: 'single',
        partnerPersonId: null,
        home: null,
        schoolOrWork: null,
        household: [],
      },
    });
    expect(await backfillPlayerCanon(admin.userId, { generator: fake })).toBe('written');
    expect(await canonRow(admin.userId)).toMatchObject({
      relationship: 'single',
      partnerPersonId: null,
      home: 'lives with mom',
    });
  });

  it('skips a player another run is backfilling (a lease per player)', async () => {
    await endedStory(admin);
    const held = await db.$client.connect();
    try {
      await held.query('select pg_advisory_lock(hashtext($1))', [
        `player_canon_backfill:${admin.userId}`,
      ]);
      expect(await backfillPlayerCanon(admin.userId, { generator: fake })).toBe('skipped');
      expect(calls()).toHaveLength(0);
    } finally {
      await held.query('select pg_advisory_unlock_all()');
      held.release();
    }
    expect(await backfillPlayerCanon(admin.userId, { generator: fake })).toBe('written');
  });

  it('leaves nothing behind when the call fails, and tries again next run', async () => {
    await endedStory(admin);
    fake.register(canonBackfillPrompt, () => {
      throw new Error('provider down');
    });
    expect(await backfillCanon({ generator: fake, userIds: only() })).toMatchObject({
      failed: 1,
      written: 0,
    });
    expect(await canonRow(admin.userId)).toBeUndefined();
    expect(await backfillCanon({ generator: fake, dryRun: true, userIds: only() })).toMatchObject({
      queued: 1,
    });
  });
});

describe("a guest's canon", () => {
  async function guestWithCanon() {
    const guest = await createGuest(null);
    const guestId = guest.user.id;
    const ex = await persons.createPerson(guestId, { name: 'Jordan' });
    await recordCanon({
      userId: guestId,
      proposed: {
        source: 'choice',
        relationship: 'seeing_someone',
        partnerPersonId: ex.id,
        home: null,
        schoolOrWork: null,
        household: [{ personId: ex.id, role: 'roommate' }],
      },
    });
    return { guestId, jordanId: ex.id };
  }

  async function account(clerkId: string) {
    await db.delete(users).where(eq(users.clerkId, clerkId));
    const [row] = await db
      .insert(users)
      .values({ clerkId, email: `${clerkId}@canon.local` })
      .returning({ id: users.id });
    return row.id;
  }

  it('moves into an account without one', async () => {
    const { guestId, jordanId } = await guestWithCanon();
    const clerkId = 'user_canon_guest_account';
    const accountId = await account(clerkId);
    try {
      await claimGuest({
        guestId,
        clerkId,
        fetchIdentity: async () => ({ email: `${clerkId}@canon.local` }) as never,
      });
      expect((await storedCanon(accountId)).canon).toEqual({
        relationship: 'seeing_someone',
        partnerPersonId: jordanId,
        home: null,
        schoolOrWork: null,
        household: [{ personId: jordanId, role: 'roommate' }],
      });
    } finally {
      await db.delete(users).where(eq(users.clerkId, clerkId));
      await db.delete(users).where(eq(users.id, guestId));
    }
  });

  it('gives way to the account’s own, the longer life', async () => {
    const { guestId } = await guestWithCanon();
    const clerkId = 'user_canon_guest_account_b';
    const accountId = await account(clerkId);
    await recordCanon({
      userId: accountId,
      proposed: {
        source: 'choice',
        relationship: 'single',
        partnerPersonId: null,
        home: 'lives with dad',
        schoolOrWork: null,
        household: [],
      },
    });
    try {
      await claimGuest({
        guestId,
        clerkId,
        fetchIdentity: async () => ({ email: `${clerkId}@canon.local` }) as never,
      });
      expect((await storedCanon(accountId)).canon).toEqual({
        relationship: 'single',
        partnerPersonId: null,
        home: 'lives with dad',
        schoolOrWork: null,
        household: [],
      });
      expect(await canonRow(guestId)).toBeUndefined();
    } finally {
      await db.delete(users).where(eq(users.clerkId, clerkId));
      await db.delete(users).where(eq(users.id, guestId));
    }
  });
});
