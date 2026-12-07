import { and, desc, eq, inArray } from 'drizzle-orm';
import { env } from '@/env';
import {
  characters,
  personStandingChanges,
  personStandings,
  persons,
  storylines,
  storylineSessions,
  storyTemplates,
} from '@/db/schema/tables';
import { storyTemplateSchema } from '@/lib/pool/template';
import { baselineFor, relationshipKind } from '@/lib/life/standing';
import {
  pickNext,
  storytellerCovers,
  type CastMember,
  type DeckStory,
  type StoryPick,
  type StoryWeight,
} from '@/lib/life/storyteller';
import type { CastPerson } from '@/lib/life/recast';
import { moodIsLow } from '@/lib/life/your-life';
import type { Executor } from '../executor';
import * as userReader from '../users/users.reader';
import { lifeStateCovers, type LifeStateRollout } from './life.service';
import { lifeStatsFor } from './your-life.service';

/**
 * The storyteller's reads (unit 6 of the life build): everything the pure
 * picker (`src/lib/life/storyteller.ts`) weighs, read for one player when a
 * story ends and its next one is chosen (`choose` in `next.service.ts`).
 * Covered by `STORYTELLER` (`admins` by default, `on`, `off`) and only where
 * `LIFE_STATE` covers the player too, because it reads their standings. Off,
 * the next story is chosen exactly as before. Where `LIFE_SCREEN` covers them
 * as well, it also reads their mood and social standing (`lifeStatsFor`, unit
 * 7): low social standing favours a reconnect, low mood something light.
 * Without it, or when those can't be read, it picks as it did before.
 */

/** Whether the storyteller picks this player's next stories. */
export async function storytellerFor(
  userId: string,
  rollout: LifeStateRollout = env.STORYTELLER,
  lifeState: LifeStateRollout = env.LIFE_STATE
): Promise<boolean> {
  if (rollout === 'off' || lifeState === 'off') return false;
  // Only ask who they are when a switch is at `admins`.
  const isAdmin = rollout === 'on' && lifeState === 'on' ? false : await userReader.isAdmin(userId);
  return storytellerCovers({ rollout, lifeState: lifeStateCovers(isAdmin, lifeState), isAdmin });
}

/** A pool story as `choose` read it. */
export type DeckRow = { id: string; origin: string; content: unknown; weight: StoryWeight | null };

/**
 * The story that just ended, as the picker reads it: its weight, the player's
 * people in it, and who it was picked to repair (the pick that led to it,
 * remembered on the session before).
 */
async function lastStory(
  tx: Executor,
  userId: string,
  ended: { sessionId: string; storylineId: string }
) {
  const [[story], cast, [before]] = await Promise.all([
    tx
      .select({ weight: storyTemplates.weight })
      .from(storylines)
      .innerJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
      .where(and(eq(storylines.id, ended.storylineId), eq(storylines.userId, userId))),
    tx
      .select({ personId: characters.personId })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(
        and(
          eq(characters.storylineId, ended.storylineId),
          eq(persons.userId, userId),
          eq(persons.isSelf, false)
        )
      ),
    tx
      .select({
        reason: storylineSessions.nextPickReason,
        focus: storylineSessions.nextFocusPersonId,
      })
      .from(storylineSessions)
      .where(
        and(
          eq(storylineSessions.userId, userId),
          eq(storylineSessions.nextSessionId, ended.sessionId)
        )
      )
      // A resumed season (the season swap) is the next of two: the newest is
      // the pick that led to it.
      .orderBy(desc(storylineSessions.createdAt))
      .limit(1),
  ]);
  return {
    storylineId: ended.storylineId,
    weight: story?.weight ?? null,
    personIds: [...new Set(cast.map((c) => c.personId))],
    repairedPersonId: before?.reason === 'repair' ? before.focus : null,
  };
}

/** The main cast with their standings and every change to them, newest first. */
async function mainCastOf(tx: Executor, userId: string, main: CastPerson[]): Promise<CastMember[]> {
  if (!main.length) return [];
  const ids = main.map((p) => p.personId);
  const [standings, changes] = await Promise.all([
    tx
      .select()
      .from(personStandings)
      .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, ids))),
    tx
      .select({
        personId: personStandingChanges.personId,
        storylineId: personStandingChanges.storylineId,
        closenessDelta: personStandingChanges.closenessDelta,
        trustDelta: personStandingChanges.trustDelta,
        tensionDelta: personStandingChanges.tensionDelta,
        closenessAfter: personStandingChanges.closenessAfter,
      })
      .from(personStandingChanges)
      .where(
        and(eq(personStandingChanges.userId, userId), inArray(personStandingChanges.personId, ids))
      )
      .orderBy(desc(personStandingChanges.createdAt), desc(personStandingChanges.id)),
  ]);
  return main.map((person) => {
    const row = standings.find((s) => s.personId === person.personId);
    return {
      personId: person.personId,
      kind: relationshipKind(person.relationshipType),
      standing: row ? { closeness: row.closeness, trust: row.trust, tension: row.tension } : null,
      baseline: baselineFor(person.relationshipType),
      changes: changes
        .filter((c) => c.personId === person.personId)
        .map((c) => ({
          storylineId: c.storylineId,
          closenessDelta: c.closenessDelta,
          trustDelta: c.trustDelta,
          tensionDelta: c.tensionDelta,
          closenessAfter: c.closenessAfter,
        })),
    };
  });
}

/**
 * The storyteller's pick from the deck `choose` read, or null when there's
 * nothing. `mainCast` is the player's main cast (`castPeople`), empty when
 * they aren't recast. Rows that don't parse are left out.
 */
export async function storytellerPick(
  tx: Executor,
  userId: string,
  ended: { sessionId: string; storylineId: string },
  rows: DeckRow[],
  { recasts, mainCast }: { recasts: boolean; mainCast: CastPerson[] }
): Promise<StoryPick | null> {
  const deck: DeckStory[] = [];
  for (const row of rows) {
    const parsed = storyTemplateSchema.safeParse(row.content);
    if (!parsed.success) continue;
    if (row.origin !== 'seed' && row.origin !== 'reborn' && row.origin !== 'reddit') continue;
    deck.push({
      templateId: row.id,
      origin: row.origin,
      weight: row.weight,
      kinds: parsed.data.cast.map((m) => relationshipKind(m.relationshipType)),
    });
  }
  const [last, cast, stats] = await Promise.all([
    lastStory(tx, userId, ended),
    mainCastOf(tx, userId, recasts ? mainCast : []),
    // Null unless "your life" covers them too; never throws.
    lifeStatsFor(userId),
  ]);
  const life = stats ? { reconnect: stats.favoursReconnect, lowMood: moodIsLow(stats) } : null;
  return pickNext({ own: null, last, mainCast: cast, recasts, deck, life });
}
