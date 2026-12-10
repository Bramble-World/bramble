import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '@/index';
import {
  events,
  personFacts,
  personStandingChanges,
  personStandings,
  persons as personsTable,
  storylineSessions,
  users,
} from '@/db/schema/tables';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { registerFixtures, NOTHING_ABOUT_THE_READER } from '@/lib/ai/fixtures';
import { lifeConsequencePrompt } from '@/lib/ai/prompts/consequence.prompt';
import { shortId } from '@/lib/ai/prompts/short-ids';
import { baselineFor, MAX_FACTS_PER_PERSON, MAX_STEP } from '@/lib/life/standing';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { commitChoice, generateConsequences, generateTurn } from '../generation/turns.service';
import { recordsLifeState } from './life.service';
import { createGuest } from '../guests/guests.service';
import { claimGuest } from '../guests/guests.claim';
import { GenerationFailedError } from '@/lib/utils/errors';

/**
 * Life state through the real consequence step, against the fake generator and
 * a real database: what a decision records about how people see the player,
 * who it records it for, and that it never costs the story its consequences.
 */
const ADMIN = 'user_life_admin';
const PLAYER = 'user_life_player';

type Account = {
  userId: string;
  storylineId: string;
  selfPersonId: string;
  selfCharacterId: string;
  mayaPersonId: string;
  mayaCharacterId: string;
};
let admin: Account;
let player: Account;
let fake: FakeGenerator;

async function makeAccount(clerkId: string, role: 'admin' | 'player'): Promise<Account> {
  await db.delete(users).where(eq(users.clerkId, clerkId));
  const [user] = await db
    .insert(users)
    .values({ clerkId, email: `${clerkId}@life.local`, role })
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
  await persons.linkPersons(userId, self.id, maya.id, 'ex');
  const a = await storylines.castCharacter(userId, storyline.id, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storyline.id, maya.id);
  await storylines.relateCharacters(userId, storyline.id, a.id, b.id, { closeness: 'was close' });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
  });
  return {
    userId,
    storylineId: storyline.id,
    selfPersonId: self.id,
    selfCharacterId: a.id,
    mayaPersonId: maya.id,
    mayaCharacterId: b.id,
  };
}

/** A beat played and answered, ready for its consequences. */
async function answeredTurn(account: Account) {
  const session = await sessions.startSession(account.userId, account.storylineId);
  const turn = await generateTurn(account.userId, session.id, { generator: fake });
  await commitChoice(account.userId, turn.id, turn.choices[0].id);
  return turn;
}

/** The life prompt answers with this standing change for Maya, and one beat. */
function lifeAnswers(standing: Record<string, unknown>[]) {
  fake.register(lifeConsequencePrompt, () => ({
    aboutReader: NOTHING_ABOUT_THE_READER,
    events: [
      {
        title: 'She heard it',
        description: 'Maya read it and did not answer.',
        stakes: null,
        participantCharacterIds: [],
        actorCharacterId: null,
      },
    ],
    contextEntries: [],
    relationshipStates: [],
    standing: standing as never,
  }));
}

async function standingOf(personId: string) {
  const [row] = await db
    .select()
    .from(personStandings)
    .where(eq(personStandings.personId, personId));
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
    await db.delete(personStandings).where(eq(personStandings.userId, account.userId));
    await db.delete(personStandingChanges).where(eq(personStandingChanges.userId, account.userId));
    await db.delete(personFacts).where(eq(personFacts.userId, account.userId));
    await db
      .update(personsTable)
      .set({ castTier: null })
      .where(eq(personsTable.userId, account.userId));
  }
});

describe('who records life state', () => {
  it('follows LIFE_STATE: off for everyone, admins only, or everyone', async () => {
    expect(await recordsLifeState(admin.userId, 'off')).toBe(false);
    expect(await recordsLifeState(admin.userId, 'admins')).toBe(true);
    expect(await recordsLifeState(player.userId, 'admins')).toBe(false);
    expect(await recordsLifeState(player.userId, 'on')).toBe(true);
  });

  it('gives a player it does not cover exactly the usual prompt, and records nothing', async () => {
    const turn = await answeredTurn(player);
    await generateConsequences(player.userId, turn.id, { generator: fake });

    const call = fake.foregroundCalls.at(-1)!;
    expect(call.promptName).toBe('consequence.commit');
    expect(call.prompt).not.toContain('How they see the reader');
    expect(await standingOf(player.mayaPersonId)).toBeUndefined();
  });
});

describe('recording a decision', () => {
  it('shows the model where people stand, starting from what they are to the player', async () => {
    lifeAnswers([]);
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    const call = fake.foregroundCalls.at(-1)!;
    expect(call.promptName).toBe('consequence.life');
    expect(call.prompt).toContain(`${shortId(admin.mayaCharacterId)} (Maya):`);
    // Nothing moved, so nothing is stored: the baseline is only shown.
    expect(await standingOf(admin.mayaPersonId)).toBeUndefined();
  });

  it('moves the standing from the baseline, and logs the change against the beat', async () => {
    lifeAnswers([
      {
        characterId: shortId(admin.mayaCharacterId),
        closeness: 3,
        trust: -2,
        tension: null,
        line: 'a little wary of you now',
        memory: 'you told her the truth',
        facts: ['knows you read the texts'],
      },
    ]);
    const turn = await answeredTurn(admin);
    const settled = await generateConsequences(admin.userId, turn.id, { generator: fake });
    expect(settled.events).toBe(1);

    const start = baselineFor('ex');
    const row = await standingOf(admin.mayaPersonId);
    expect(row).toMatchObject({
      userId: admin.userId,
      closeness: start.closeness + 3,
      trust: start.trust - 2,
      tension: start.tension,
      line: 'a little wary of you now',
      memory: 'you told her the truth',
    });

    const changes = await db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.personId, admin.mayaPersonId));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      turnId: turn.id,
      storylineId: admin.storylineId,
      source: 'consequence',
      closenessDelta: 3,
      trustDelta: -2,
      tensionDelta: 0,
      closenessAfter: row.closeness,
      trustAfter: row.trust,
      tensionAfter: row.tension,
    });

    const facts = await db
      .select()
      .from(personFacts)
      .where(eq(personFacts.personId, admin.mayaPersonId));
    expect(facts.map((f) => f.content)).toEqual(['you read the texts']);
    expect(facts[0].turnId).toBe(turn.id);
  });

  it('clamps an outsized step, and ignores people the model was not shown', async () => {
    lifeAnswers([
      {
        characterId: shortId(admin.mayaCharacterId),
        closeness: 60,
        trust: null,
        tension: -45,
        line: null,
        memory: null,
        facts: [],
      },
      {
        characterId: 'nobody-here',
        closeness: 5,
        trust: 5,
        tension: 5,
        line: 'x',
        memory: null,
        facts: [],
      },
    ]);
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    const start = baselineFor('ex');
    const row = await standingOf(admin.mayaPersonId);
    expect(row.closeness).toBe(start.closeness + MAX_STEP);
    expect(row.tension).toBe(start.tension - MAX_STEP);
    const all = await db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.userId, admin.userId));
    expect(all).toHaveLength(1);
  });

  it('never records the player themselves', async () => {
    lifeAnswers([
      {
        characterId: shortId(admin.selfCharacterId),
        closeness: 5,
        trust: 5,
        tension: 5,
        line: 'x',
        memory: null,
        facts: [],
      },
    ]);
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    expect(await standingOf(admin.selfPersonId)).toBeUndefined();
  });

  it('records a decision once, however often its consequences are asked for', async () => {
    lifeAnswers([
      {
        characterId: shortId(admin.mayaCharacterId),
        closeness: 2,
        trust: 0,
        tension: 0,
        line: null,
        memory: null,
        facts: [],
      },
    ]);
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    const changes = await db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.turnId, turn.id));
    expect(changes).toHaveLength(1);
    expect((await standingOf(admin.mayaPersonId)).closeness).toBe(baselineFor('ex').closeness + 2);
  });

  it('records a movement even when the choice wrote no beat', async () => {
    fake.register(lifeConsequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [],
      contextEntries: [],
      relationshipStates: [],
      standing: [
        {
          characterId: shortId(admin.mayaCharacterId),
          closeness: -1,
          trust: null,
          tension: null,
          line: null,
          memory: null,
          facts: [],
        },
      ],
    }));
    const turn = await answeredTurn(admin);
    const settled = await generateConsequences(admin.userId, turn.id, { generator: fake });
    expect(settled.events).toBe(0);
    expect((await standingOf(admin.mayaPersonId)).closeness).toBe(baselineFor('ex').closeness - 1);
  });

  it('keeps only the newest facts per person', async () => {
    await db.insert(personFacts).values(
      Array.from({ length: MAX_FACTS_PER_PERSON }, (_, i) => ({
        userId: admin.userId,
        personId: admin.mayaPersonId,
        source: 'consequence' as const,
        content: `old fact ${i}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
      }))
    );
    lifeAnswers([
      {
        characterId: shortId(admin.mayaCharacterId),
        closeness: null,
        trust: null,
        tension: null,
        line: null,
        memory: null,
        facts: ['knows about the party'],
      },
    ]);
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    const facts = await db
      .select({ content: personFacts.content })
      .from(personFacts)
      .where(eq(personFacts.personId, admin.mayaPersonId));
    expect(facts).toHaveLength(MAX_FACTS_PER_PERSON);
    expect(facts.map((f) => f.content)).toContain('about the party');
    expect(facts.map((f) => f.content)).not.toContain('old fact 0');
  });

  it("keeps one player's life state out of another's", async () => {
    lifeAnswers([
      {
        characterId: shortId(admin.mayaCharacterId),
        closeness: 4,
        trust: 0,
        tension: 0,
        line: 'warmer',
        memory: null,
        facts: [],
      },
    ]);
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });

    const others = await db
      .select()
      .from(personStandings)
      .where(and(eq(personStandings.userId, player.userId)));
    expect(others).toHaveLength(0);
    // And the story's own consequences landed as usual.
    const beats = await db.select().from(events).where(eq(events.triggeredByTurnId, turn.id));
    expect(beats).toHaveLength(1);
  });
});

describe('what can go wrong', () => {
  it('falls back to exactly the usual prompt when the life prompt fails, and records nothing', async () => {
    fake.register(lifeConsequencePrompt, () => {
      throw new GenerationFailedError('the life call failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const turn = await answeredTurn(admin);
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    warn.mockRestore();

    const names = fake.foregroundCalls.map((c) => c.promptName);
    expect(names.slice(-2)).toEqual(['consequence.life', 'consequence.commit']);
    expect(fake.foregroundCalls.at(-1)!.prompt).not.toContain('How they see the reader');
    expect(await standingOf(admin.mayaPersonId)).toBeUndefined();
  });

  it('still marks who was seen, writing any drift down, when the life prompt fails', async () => {
    await db
      .update(personsTable)
      .set({ castTier: 'main' })
      .where(eq(personsTable.id, admin.mayaPersonId));
    await db.insert(personStandings).values({
      userId: admin.userId,
      personId: admin.mayaPersonId,
      closeness: 40,
      trust: 50,
      tension: 25,
      lastSeenAt: new Date(Date.now() - 10 * 86_400_000),
    });
    fake.register(lifeConsequencePrompt, () => {
      throw new GenerationFailedError('the life call failed');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const turn = await answeredTurn(admin);
    const before = Date.now();
    await generateConsequences(admin.userId, turn.id, { generator: fake });
    warn.mockRestore();

    const row = await standingOf(admin.mayaPersonId);
    // Ten days unseen: seven past the grace period.
    expect(row.closeness).toBe(33);
    expect(row.lastSeenAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    const changes = await db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.personId, admin.mayaPersonId));
    expect(changes).toEqual([
      expect.objectContaining({ source: 'drift', closenessDelta: -7, closenessAfter: 33 }),
    ]);
  });

  it('records a decision once when its consequences are settled twice at the same moment', async () => {
    lifeAnswers([
      {
        characterId: shortId(admin.mayaCharacterId),
        closeness: 2,
        trust: 0,
        tension: 0,
        line: null,
        memory: null,
        facts: [],
      },
    ]);
    const turn = await answeredTurn(admin);
    await Promise.allSettled([
      generateConsequences(admin.userId, turn.id, { generator: fake }),
      generateConsequences(admin.userId, turn.id, { generator: fake }),
    ]);

    const changes = await db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.turnId, turn.id));
    expect(changes).toHaveLength(1);
    expect((await standingOf(admin.mayaPersonId)).closeness).toBe(baselineFor('ex').closeness + 2);
  });

  it('applies both of two decisions about one person that settle at once', async () => {
    lifeAnswers([
      {
        characterId: shortId(admin.mayaCharacterId),
        closeness: 3,
        trust: 0,
        tension: 0,
        line: null,
        memory: null,
        facts: [],
      },
    ]);
    const first = await answeredTurn(admin);
    const second = await answeredTurn(admin);
    await Promise.all([
      generateConsequences(admin.userId, first.id, { generator: fake }),
      generateConsequences(admin.userId, second.id, { generator: fake }),
    ]);

    expect((await standingOf(admin.mayaPersonId)).closeness).toBe(baselineFor('ex').closeness + 6);
    const changes = await db
      .select()
      .from(personStandingChanges)
      .where(eq(personStandingChanges.personId, admin.mayaPersonId));
    expect(changes).toHaveLength(2);
    expect(changes.reduce((sum, c) => sum + c.closenessDelta, 0)).toBe(6);
  });
});

describe("a guest's life state", () => {
  it('moves into the account the guest signs up into', async () => {
    const guest = await createGuest(null);
    const guestId = guest.user.id;
    const maya = await persons.createPerson(guestId, { name: 'Maya' });
    await db.insert(personStandings).values({
      userId: guestId,
      personId: maya.id,
      closeness: 44,
      trust: 50,
      tension: 25,
    });
    await db.insert(personFacts).values({
      userId: guestId,
      personId: maya.id,
      source: 'consequence',
      content: 'knows you read the texts',
    });

    const clerkId = 'user_life_guest_account';
    await db.delete(users).where(eq(users.clerkId, clerkId));
    const [account] = await db
      .insert(users)
      .values({ clerkId, email: 'guest-account@life.local' })
      .returning({ id: users.id });
    try {
      const claimed = await claimGuest({
        guestId,
        clerkId,
        fetchIdentity: async () => ({ email: 'guest-account@life.local' }) as never,
      });
      expect(claimed).toEqual({ merged: true, userId: account.id });

      expect(await standingOf(maya.id)).toMatchObject({ userId: account.id, closeness: 44 });
      const facts = await db.select().from(personFacts).where(eq(personFacts.personId, maya.id));
      expect(facts.map((f) => f.userId)).toEqual([account.id]);
    } finally {
      await db.delete(users).where(eq(users.clerkId, clerkId));
      await db.delete(users).where(eq(users.id, guestId));
    }
  });
});
