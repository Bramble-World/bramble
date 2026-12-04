import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  characters,
  personFacts,
  personStandingChanges,
  personStandings,
} from '@/db/schema/tables';
import type { Executor } from '../executor';
import * as userReader from '../users/users.reader';
import type { StorylineContext } from '../generation/generation.types';
import {
  applyDelta,
  baselineFor,
  cleanText,
  isEmptyChange,
  MAX_FACTS_PER_PERSON,
  MAX_STANDING_UPDATES,
  newFacts,
  type Standing,
} from '@/lib/life/standing';
import { failureCode, unmetNames, withoutUnmet } from '@/lib/life/shown';

/**
 * Life state: how each person in a player's life sees them, kept per person.
 *
 * The consequence step is shown each person's standing and returns small
 * changes, which land here after the story's own consequences have committed,
 * in a transaction of their own: a failure here is logged and dropped, and
 * never costs the story anything. The beat writer is shown the standings already
 * recorded for the people on the page (`standingsForBeat`), so people act on
 * them; reading them never costs a beat either.
 */

export type LifeStateRollout = 'admins' | 'on' | 'off';

/** Whether this player's consequences record life state. */
export async function recordsLifeState(
  userId: string,
  rollout: LifeStateRollout = env.LIFE_STATE
): Promise<boolean> {
  if (rollout === 'off') return false;
  if (rollout === 'on') return true;
  return userReader.isAdmin(userId);
}

/** `recordsLifeState` for a caller that already knows whether the player is an admin. */
export function lifeStateCovers(
  isAdmin: boolean,
  rollout: LifeStateRollout = env.LIFE_STATE
): boolean {
  if (rollout === 'off') return false;
  if (rollout === 'on') return true;
  return isAdmin;
}

/** One person, as the consequence step is shown them. */
export type StandingView = {
  characterId: string;
  personId: string;
  name: string;
  standing: Standing;
  line: string | null;
  memory: string | null;
  /** The newest few things they know, newest first. */
  facts: string[];
};

/** Facts shown to the model per person: enough to stay consistent, not the whole list. */
const FACTS_IN_PROMPT = 5;

/**
 * Everyone in the story but the player, with where they stand. Someone with
 * no standing yet starts from what they are to the player (`baselineFor`).
 */
export async function standingsFor(
  userId: string,
  storyline: StorylineContext,
  executor: Executor = db
): Promise<StandingView[]> {
  const others = storyline.characters.filter((c) => !c.isSelf);
  if (others.length === 0) return [];
  const personIds = others.map((c) => c.personId);

  const [rows, facts] = await Promise.all([
    executor
      .select()
      .from(personStandings)
      .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, personIds))),
    executor
      .select({ personId: personFacts.personId, content: personFacts.content })
      .from(personFacts)
      .where(and(eq(personFacts.userId, userId), inArray(personFacts.personId, personIds)))
      .orderBy(desc(personFacts.createdAt)),
  ]);

  return others.map((character) => {
    const row = rows.find((r) => r.personId === character.personId);
    return {
      characterId: character.id,
      personId: character.personId,
      name: character.name,
      standing: row
        ? { closeness: row.closeness, trust: row.trust, tension: row.tension }
        : baselineFor(relationshipToSelf(storyline, character.id)),
      line: row?.line ?? null,
      memory: row?.memory ?? null,
      facts: facts
        .filter((f) => f.personId === character.personId)
        .slice(0, FACTS_IN_PROMPT)
        .map((f) => f.content),
    };
  });
}

/** A recorded standing, by person: what the beat writer is built from. */
export type RecordedStanding = Omit<StandingView, 'characterId' | 'name'>;

/**
 * The standings recorded for anyone cast in a storyline, by person, with
 * their newest few facts. Only the ids it needs, so it can be read alongside
 * the story's context rather than after it.
 */
export async function recordedStandingsIn(
  userId: string,
  storylineId: string,
  executor: Executor = db
): Promise<Map<string, RecordedStanding>> {
  const cast = executor
    .select({ personId: characters.personId })
    .from(characters)
    .where(eq(characters.storylineId, storylineId));
  const [rows, facts] = await Promise.all([
    executor
      .select()
      .from(personStandings)
      .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, cast))),
    executor
      .select({ personId: personFacts.personId, content: personFacts.content })
      .from(personFacts)
      .where(and(eq(personFacts.userId, userId), inArray(personFacts.personId, cast)))
      .orderBy(desc(personFacts.createdAt), desc(personFacts.id)),
  ]);
  return new Map(
    rows.map((row) => [
      row.personId,
      {
        personId: row.personId,
        standing: { closeness: row.closeness, trust: row.trust, tension: row.tension },
        line: row.line,
        memory: row.memory,
        facts: facts
          .filter((f) => f.personId === row.personId)
          .slice(0, FACTS_IN_PROMPT)
          .map((f) => f.content),
      },
    ])
  );
}

/**
 * What the beat writer is shown: everyone on the page (`met`) whom the player
 * has already affected, as they stand. People still at their baseline are left
 * out, since the cast already says what they are to the player. The consequence
 * step sees the whole story, so any line, memory or fact naming someone in it
 * the reader hasn't met is dropped (`withoutUnmet`); the rest is kept.
 */
export function standingsForBeat(
  recorded: Map<string, RecordedStanding>,
  met: StorylineContext['characters'],
  everyone: StorylineContext['characters']
): StandingView[] {
  const unmet = unmetNames(everyone, met);
  return met.flatMap((character) => {
    if (character.isSelf) return [];
    const row = recorded.get(character.personId);
    if (!row) return [];
    return [withoutUnmet({ ...row, characterId: character.id, name: character.name }, unmet)];
  });
}

/** What a character is to the player, from the story's relationships. */
export function relationshipToSelf(
  storyline: StorylineContext,
  characterId: string
): string | null {
  const self = storyline.characters.find((c) => c.isSelf);
  if (!self) return null;
  const pair = storyline.relationships.find(
    (r) =>
      (r.characterAId === self.id && r.characterBId === characterId) ||
      (r.characterBId === self.id && r.characterAId === characterId)
  );
  return pair?.relationshipType ?? null;
}

/** A change the model proposed, its person already resolved from the handle it used. */
export type ProposedStanding = {
  characterId: string;
  closeness: number | null;
  trust: number | null;
  tension: number | null;
  line: string | null;
  memory: string | null;
  facts: (string | null)[];
};

/**
 * Records what one decision changed about how people see the player.
 *
 * Only people shown to the model (`shown`) can move: anyone else it names is
 * dropped, as the consequence step drops unknown ids. Steps are clamped
 * (`applyDelta`), and the change log records what really moved. Safe to call
 * once per decision; the caller only calls it after winning the consequence
 * claim, so a retry never records a decision twice.
 */
export async function recordStandings(
  input: {
    userId: string;
    storylineId: string;
    turnId: string;
    shown: StandingView[];
    proposed: ProposedStanding[];
  },
  executor: typeof db = db
): Promise<number> {
  // Only people the model was shown (never the player), one change each (a
  // second is the model repeating itself), then capped. Locked in person-id
  // order, so two decisions settling at once can't deadlock on each other.
  const updates = input.proposed
    .flatMap((update) => {
      const view = input.shown.find((v) => v.characterId === update.characterId);
      return view ? [{ update, view }] : [];
    })
    .filter((u, i, all) => all.findIndex((o) => o.view.personId === u.view.personId) === i)
    .slice(0, MAX_STANDING_UPDATES)
    .sort((a, b) => (a.view.personId < b.view.personId ? -1 : 1));
  let recorded = 0;

  await executor.transaction(async (tx) => {
    for (const { update, view } of updates) {
      // Created at the baseline the model was shown, then locked, so two
      // decisions settling at once each apply their step to the other's result.
      await tx
        .insert(personStandings)
        .values({ userId: input.userId, personId: view.personId, ...view.standing })
        .onConflictDoNothing({ target: personStandings.personId });
      const [current] = await tx
        .select()
        .from(personStandings)
        .where(
          and(eq(personStandings.personId, view.personId), eq(personStandings.userId, input.userId))
        )
        .for('update');
      if (!current) continue;

      const known = await tx
        .select({ content: personFacts.content })
        .from(personFacts)
        .where(eq(personFacts.personId, view.personId));

      const { after, moved } = applyDelta(current, {
        closeness: update.closeness ?? 0,
        trust: update.trust ?? 0,
        tension: update.tension ?? 0,
      });
      const line = changedText(update.line, current.line);
      const memory = changedText(update.memory, current.memory);
      const facts = newFacts(
        update.facts,
        known.map((k) => k.content)
      );
      if (isEmptyChange(moved, { line, memory, facts })) continue;

      await tx
        .update(personStandings)
        .set({
          ...after,
          ...(line !== null ? { line } : {}),
          ...(memory !== null ? { memory } : {}),
        })
        .where(eq(personStandings.id, current.id));

      await tx.insert(personStandingChanges).values({
        userId: input.userId,
        personId: view.personId,
        storylineId: input.storylineId,
        turnId: input.turnId,
        source: 'consequence',
        closenessDelta: moved.closeness,
        trustDelta: moved.trust,
        tensionDelta: moved.tension,
        closenessAfter: after.closeness,
        trustAfter: after.trust,
        tensionAfter: after.tension,
        line,
        memory,
      });

      if (facts.length > 0) {
        await tx.insert(personFacts).values(
          facts.map((content) => ({
            userId: input.userId,
            personId: view.personId,
            storylineId: input.storylineId,
            turnId: input.turnId,
            source: 'consequence' as const,
            content,
          }))
        );
        await trimFacts(tx, view.personId);
      }
      recorded += 1;
    }
  });

  return recorded;
}

/** New words, or null when they repeat what is already there. */
function changedText(proposed: string | null, current: string | null): string | null {
  const text = cleanText(proposed);
  return text !== null && text !== current ? text : null;
}

/** Keeps a person's newest `MAX_FACTS_PER_PERSON` facts. */
export async function trimFacts(tx: Executor, personId: string): Promise<void> {
  const keep = tx
    .select({ id: personFacts.id })
    .from(personFacts)
    .where(eq(personFacts.personId, personId))
    .orderBy(desc(personFacts.createdAt), desc(personFacts.id))
    .limit(MAX_FACTS_PER_PERSON);
  await tx
    .delete(personFacts)
    .where(and(eq(personFacts.personId, personId), notInArray(personFacts.id, keep)));
}

/** Ids and codes only: the error can echo the prompt, which holds the story. */
export function logLifeStateFailure(turnId: string, error: unknown): void {
  console.warn(
    JSON.stringify({
      event: 'life_state_failed',
      turnId,
      as: failureCode(error),
    })
  );
}

/**
 * Reading life state for a beat failed, and the beat was written without it.
 * The session's id and the error's code only, as above.
 */
export function logLifeStateReadFailure(sessionId: string, error: unknown): void {
  console.warn(
    JSON.stringify({
      event: 'life_state_failed',
      stage: 'turn',
      sessionId,
      as: failureCode(error),
    })
  );
}

/** Read-only, for the inspection script: one player's whole life state. */
export async function lifeStateOf(userId: string) {
  const [standings, facts] = await Promise.all([
    db
      .select()
      .from(personStandings)
      .where(eq(personStandings.userId, userId))
      .orderBy(desc(personStandings.updatedAt)),
    db
      .select()
      .from(personFacts)
      .where(eq(personFacts.userId, userId))
      .orderBy(desc(personFacts.createdAt)),
  ]);
  const changes = await db
    .select({ personId: personStandingChanges.personId, count: sql<number>`count(*)::int` })
    .from(personStandingChanges)
    .where(eq(personStandingChanges.userId, userId))
    .groupBy(personStandingChanges.personId);
  return { standings, facts, changes };
}
