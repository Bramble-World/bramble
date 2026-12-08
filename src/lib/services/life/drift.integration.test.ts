import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { eq, like, sql } from 'drizzle-orm';
import { db } from '@/index';
import {
  personStandingChanges,
  personStandings,
  persons as personsTable,
  storylineSessions,
  storyTurns,
  users,
} from '@/db/schema/tables';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { driftedRows } from './drift.service';

/**
 * Drift (stage 2, unit 1) against a real database: the reads every standing
 * reader goes through, and the migration's backfill of `last_seen_at`.
 */
const CLERK = 'user_drift_';
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

async function makeUser(name: string): Promise<{ userId: string; selfId: string }> {
  const [user] = await db
    .insert(users)
    .values({ clerkId: `${CLERK}${name}`, email: `${name}@drift.local`, role: 'admin' })
    .returning({ id: users.id });
  const self = await persons.getOrCreateSelfPerson(user.id, 'Blossom');
  return { userId: user.id, selfId: self.id };
}

/** A story with `met` people in its first beat, and a playthrough of it. */
async function story(userId: string, selfId: string, met: string[], later: string[] = []) {
  const storyline = await storylines.createStoryline(userId, {
    title: 'the spare key',
    sourceSurface: 'imessage',
  });
  await storylines.markStatus(userId, storyline.id, 'ready');
  const me = await storylines.castCharacter(userId, storyline.id, selfId, { role: 'protagonist' });
  const people: Record<string, string> = {};
  const cast = async (name: string) => {
    const person = await persons.createPerson(userId, { name });
    people[name] = person.id;
    return (await storylines.castCharacter(userId, storyline.id, person.id)).id;
  };
  const metIds = await Promise.all(met.map(cast));
  const laterIds = await Promise.all(later.map(cast));
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'Everyone was at the party.',
    participantCharacterIds: [me.id, ...metIds],
  });
  await timeline.appendEvent(userId, storyline.id, {
    origin: 'extracted',
    title: 'Much later',
    description: 'Someone new turns up.',
    participantCharacterIds: [me.id, ...laterIds],
  });
  const session = await sessions.startSession(userId, storyline.id);
  return { storylineId: storyline.id, sessionId: session.id, people };
}

beforeEach(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

afterAll(async () => {
  await db.delete(users).where(like(users.clerkId, `${CLERK}%`));
});

describe('driftedRows', () => {
  it('drifts the main cast only, from the relationship to the player', async () => {
    const { userId, selfId } = await makeUser('rows');
    const s = await story(userId, selfId, ['Maya', 'Jordan']);
    await persons.linkPersons(userId, selfId, s.people.Maya, 'your best friend');
    await db
      .update(personsTable)
      .set({ castTier: 'main' })
      .where(eq(personsTable.id, s.people.Maya));
    await db
      .update(personsTable)
      .set({ castTier: 'supporting' })
      .where(eq(personsTable.id, s.people.Jordan));

    const drifted = await driftedRows(userId, [
      { personId: s.people.Maya, closeness: 70, lastSeenAt: daysAgo(30) },
      { personId: s.people.Jordan, closeness: 70, lastSeenAt: daysAgo(30) },
    ]);
    // A best friend's floor is 65.
    expect(drifted.get(s.people.Maya)).toMatchObject({ closeness: 65, drift: 5 });
    expect(drifted.get(s.people.Jordan)).toMatchObject({ closeness: 70, drift: 0 });
  });

  it("never drifts someone who isn't the player's", async () => {
    const mine = await makeUser('mine');
    const theirs = await makeUser('theirs');
    const s = await story(theirs.userId, theirs.selfId, ['Maya']);
    await db
      .update(personsTable)
      .set({ castTier: 'main' })
      .where(eq(personsTable.id, s.people.Maya));
    const drifted = await driftedRows(mine.userId, [
      { personId: s.people.Maya, closeness: 70, lastSeenAt: daysAgo(30) },
    ]);
    expect(drifted.get(s.people.Maya)).toMatchObject({ closeness: 70, drift: 0 });
  });
});

describe("the migration's backfill of last_seen_at", () => {
  /** The backfill statement, as the migration runs it. */
  function backfill(): string {
    const dir = join(process.cwd(), 'src/db/drizzle');
    const name = readdirSync(dir).find((d) => d.endsWith('_standing_drift'))!;
    const statements = readFileSync(join(dir, name, 'migration.sql'), 'utf8').split(
      '--> statement-breakpoint'
    );
    return statements.find((st) => st.includes('UPDATE "person_standings"'))!;
  }

  it('starts each standing from the latest beat played with them met, or their latest change', async () => {
    const { userId, selfId } = await makeUser('backfill');
    const s = await story(userId, selfId, ['Maya', 'Jordan', 'Sam'], ['Ivo']);
    // One answered beat, 5 days ago, with the playhead on the first event.
    await db.insert(storyTurns).values({
      sessionId: s.sessionId,
      turnOrder: 1,
      narrativeContent: 'a beat',
      respondedAt: daysAgo(5),
    });
    const [session] = await db
      .select({ playhead: storylineSessions.playheadOrder })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, s.sessionId));
    expect(session.playhead).toBeGreaterThan(0);
    for (const personId of Object.values(s.people)) {
      await db
        .insert(personStandings)
        .values({ userId, personId, closeness: 50, trust: 50, tension: 25 });
    }
    // Jordan's latest change is later than the beat (a backfill, say): it wins.
    await db.insert(personStandingChanges).values({
      userId,
      personId: s.people.Jordan,
      source: 'backfill',
      closenessDelta: 1,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 50,
      trustAfter: 50,
      tensionAfter: 25,
      createdAt: daysAgo(2),
    });
    // Sam's is older than the beat: the beat wins.
    await db.insert(personStandingChanges).values({
      userId,
      personId: s.people.Sam,
      source: 'consequence',
      closenessDelta: 1,
      trustDelta: 0,
      tensionDelta: 0,
      closenessAfter: 50,
      trustAfter: 50,
      tensionAfter: 25,
      createdAt: daysAgo(9),
    });

    await db.execute(sql.raw(backfill()));

    const seen = async (personId: string) =>
      (
        await db
          .select({ at: personStandings.lastSeenAt })
          .from(personStandings)
          .where(eq(personStandings.personId, personId))
      )[0].at.getTime();
    const near = (at: number, expected: Date) =>
      expect(Math.abs(at - expected.getTime())).toBeLessThan(60_000);
    near(await seen(s.people.Maya), daysAgo(5));
    near(await seen(s.people.Jordan), daysAgo(2));
    near(await seen(s.people.Sam), daysAgo(5));
    // Ivo isn't met by the playhead and has no change: left at now.
    near(await seen(s.people.Ivo), new Date());
  });
});
