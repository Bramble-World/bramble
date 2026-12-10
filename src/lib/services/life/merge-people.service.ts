import { mergedVoiceProfile } from '@/lib/voices/texting';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { lockPlayerCanon } from './canon.service';
import { db } from '@/index';
import { env } from '@/env';
import {
  characters,
  motifParticipants,
  planPeople,
  plans,
  playerCanon,
  playerCanonHousehold,
  personFacts,
  personRelationships,
  personStandingChanges,
  personStandings,
  persons,
  storylineSessions,
  storylines,
  storyRecasts,
  storyTemplates,
  storyTurns,
  turnSurfaces,
  users,
} from '@/db/schema/tables';
import {
  conflictBetween,
  findDuplicates,
  mergedFacts,
  mergedRelationshipType,
  mergedTier,
  newestRelationshipType,
  normalizeName,
  pickSurvivor,
  type ConflictReason,
  type DuplicateGroup,
  type PersonRecord,
} from '@/lib/life/duplicates';
import { failureCode } from '@/lib/life/shown';
import type { Executor } from '../executor';
import * as userReader from '../users/users.reader';
import { capPlayerMainCast } from './cast.service';
import { recordsLifeState, type LifeStateRollout } from './life.service';

/**
 * Merging a player's duplicate people: the same person minted twice, once per
 * story, before recasting reused people across stories ("Ivo, Ivo, Nessa,
 * Nessa", each pair with its own standing, line, memory and facts, and both
 * holding main-cast places). The rules for who is one person are in
 * `src/lib/life/duplicates.ts`; this reads a player's people, merges each
 * group into its survivor in one transaction, and gives new stories the
 * player's own person rather than a new one (`reusablePeople`).
 *
 * Only ever within one player: every read and write is scoped to their
 * `user_id`, so in a story for two neither side's people are ever merged with
 * the other's. People in a story for two are left out altogether: the other
 * player's character is renamed when they leave (`forgetDuetPartner`), and a
 * person from before the story keeps that side's beats from crossing
 * (`queueCrossings`), so folding anyone in or out of one would change what the
 * other side is told.
 *
 * Logged as `people_merged` and `people_merge_skipped`, ids and counts only:
 * never a name or anything from anyone's story.
 */

/** Whether this player's same-name people are one person: `MERGE_PEOPLE` covers them, and so does `LIFE_STATE`. */
export async function mergesPeopleFor(
  userId: string,
  rollout: LifeStateRollout = env.MERGE_PEOPLE,
  lifeState: LifeStateRollout = env.LIFE_STATE
): Promise<boolean> {
  if (rollout === 'off') return false;
  if (!(await recordsLifeState(userId, lifeState))) return false;
  return rollout === 'on' || userReader.isAdmin(userId);
}

/** The players both switches cover, as a condition on `users`; null when they cover nobody. */
function coveredPlayers(
  rollout: LifeStateRollout = env.MERGE_PEOPLE,
  lifeState: LifeStateRollout = env.LIFE_STATE
): SQL | null {
  if (rollout === 'off' || lifeState === 'off') return null;
  const live = isNull(users.deletedAt);
  return rollout === 'on' && lifeState === 'on'
    ? live
    : (and(live, eq(users.role, 'admin')) as SQL);
}

// ---------------------------------------------------------------------------
// Reading a player's people

/** A player's people as the duplicate rules see them, with what the merge carries over. */
type PersonRow = PersonRecord & {
  castTier: (typeof persons.$inferSelect)['castTier'];
  castTierAt: Date | null;
  voiceProfile: (typeof persons.$inferSelect)['voiceProfile'];
};

/**
 * Every non-self person of the player's who may be merged or reused: anyone
 * cast in a story for two is left out (see above). `ids` narrows it.
 */
async function peopleOf(tx: Executor, userId: string, ids?: string[]): Promise<PersonRow[]> {
  const rows = await tx
    .select({
      personId: persons.id,
      name: persons.name,
      pronouns: persons.pronouns,
      sourceContactRef: persons.sourceContactRef,
      createdAt: persons.createdAt,
      castTier: persons.castTier,
      castTierAt: persons.castTierAt,
      voiceProfile: persons.voiceProfile,
    })
    .from(persons)
    .where(
      and(
        eq(persons.userId, userId),
        eq(persons.isSelf, false),
        ids ? inArray(persons.id, ids) : undefined
      )
    )
    .orderBy(asc(persons.id));
  if (!rows.length) return [];
  const personIds = rows.map((r) => r.personId);

  const [self] = await tx
    .select({ id: persons.id })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)));
  const relations = self
    ? await tx
        .select({
          a: personRelationships.personAId,
          b: personRelationships.personBId,
          type: personRelationships.relationshipType,
        })
        .from(personRelationships)
        .where(
          and(
            eq(personRelationships.userId, userId),
            or(
              eq(personRelationships.personAId, self.id),
              eq(personRelationships.personBId, self.id)
            )
          )
        )
    : [];
  const cast = await tx
    .select({
      personId: characters.personId,
      storylineId: characters.storylineId,
      duetId: storylines.duetId,
      origin: storyTemplates.origin,
      storyCreatedAt: storylines.createdAt,
    })
    .from(characters)
    .innerJoin(storylines, eq(storylines.id, characters.storylineId))
    .leftJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
    .where(inArray(characters.personId, personIds));
  const storylineIds = [...new Set(cast.map((c) => c.storylineId))];
  const played = storylineIds.length
    ? await tx
        .select({
          storylineId: storylineSessions.storylineId,
          at: sql<Date>`max(${storylineSessions.lastActiveAt})`.mapWith(
            (v: string | Date) => new Date(v)
          ),
        })
        .from(storylineSessions)
        .where(
          and(
            eq(storylineSessions.userId, userId),
            inArray(storylineSessions.storylineId, storylineIds)
          )
        )
        .groupBy(storylineSessions.storylineId)
    : [];
  const changes = await tx
    .select({
      personId: personStandingChanges.personId,
      at: sql<Date>`max(${personStandingChanges.createdAt})`.mapWith(
        (v: string | Date) => new Date(v)
      ),
    })
    .from(personStandingChanges)
    .where(
      and(
        eq(personStandingChanges.userId, userId),
        inArray(personStandingChanges.personId, personIds)
      )
    )
    .groupBy(personStandingChanges.personId);

  const toSelf = new Map<string, string | null>();
  for (const r of relations) toSelf.set(r.a === self?.id ? r.b : r.a, r.type);
  const inDuet = new Set(cast.filter((c) => c.duetId !== null).map((c) => c.personId));
  const lastChange = new Map(changes.map((c) => [c.personId, c.at]));
  const lastPlayed = new Map(played.map((p) => [p.storylineId, p.at]));
  const storyActiveAt = (personId: string): Date | null => {
    const times = cast
      .filter((c) => c.personId === personId)
      .map((c) => (lastPlayed.get(c.storylineId) ?? c.storyCreatedAt).getTime());
    return times.length ? new Date(Math.max(...times)) : null;
  };

  return rows
    .filter((row) => !inDuet.has(row.personId))
    .map((row) => ({
      ...row,
      relationshipType: toSelf.get(row.personId) ?? null,
      storylineIds: cast.filter((c) => c.personId === row.personId).map((c) => c.storylineId),
      lastChangeAt: lastChange.get(row.personId) ?? null,
      storyActiveAt: storyActiveAt(row.personId),
      fromChatGPT: cast.some((c) => c.personId === row.personId && c.origin === 'chatgpt'),
    }));
}

/**
 * Who a new story's roles may be given (`findReusable`): every non-self person
 * of the player's outside a story for two. For `copyTemplate`.
 */
export async function reusablePeople(tx: Executor, userId: string): Promise<PersonRecord[]> {
  return peopleOf(tx, userId);
}

// ---------------------------------------------------------------------------
// Merging one group

/** What one merge moved, by kind: counts only. */
export type MergeCounts = {
  characters: number;
  changes: number;
  facts: number;
  factsRemoved: number;
  standings: number;
  relationships: number;
  motifs: number;
  plans: number;
  sessions: number;
  recasts: number;
  surfaces: number;
  steppedDown: number;
};

/** Why a group found earlier wasn't merged when its turn came. */
class GroupChanged extends Error {
  readonly code = 'group_changed';
}

/** Every string in `value` that is one of `from`, as `to`; the rest as it was. */
function replaceIds(value: unknown, from: Set<string>, to: string): unknown {
  if (typeof value === 'string') return from.has(value) ? to : value;
  if (Array.isArray(value)) return value.map((item) => replaceIds(item, from, to));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replaceIds(item, from, to)])
    );
  }
  return value;
}

/**
 * Merges one group of the player's people into its survivor, in one
 * transaction: every row that points at a duplicate points at the survivor,
 * then the duplicates are deleted, then the main cast is cut back to its cap.
 *
 * The player's persons are locked first (`FOR UPDATE`, in id order, as the
 * cast judgment locks them), so nothing can be written against a duplicate
 * meanwhile: a write that references one waits for the merge, then finds it
 * gone and fails as any write about a deleted person does. The group is read
 * again under the lock and merged only if it still holds; a duplicate is
 * deleted only once nothing references it, so the cascades never take
 * anything with it.
 */
async function mergeGroup(
  userId: string,
  group: DuplicateGroup
): Promise<{ counts: MergeCounts; merged: DuplicateGroup }> {
  return db.transaction(async (tx) => {
    // The reader's canon lock first, before the people: a canon write takes
    // it and then touches people (its household's keys), so taking them in
    // the same order means the two queue instead of deadlocking, and the
    // canon is never written from a person this merge is folding away.
    await lockPlayerCanon(tx, userId);
    await tx
      .select({ id: persons.id })
      .from(persons)
      .where(eq(persons.userId, userId))
      .orderBy(asc(persons.id))
      .for('update');

    const ids = [group.survivorId, ...group.duplicateIds];
    const members = await peopleOf(tx, userId, ids);
    if (members.length !== ids.length) throw new GroupChanged();
    const name = normalizeName(members[0].name);
    for (let i = 0; i < members.length; i++) {
      if (normalizeName(members[i].name) !== name) throw new GroupChanged();
      for (let j = i + 1; j < members.length; j++) {
        if (conflictBetween(members[i], members[j])) throw new GroupChanged();
      }
    }
    const survivor = pickSurvivor(members);
    const dupes = members.filter((m) => m.personId !== survivor.personId);
    const dupeIds = dupes.map((m) => m.personId);
    const dupeSet = new Set(dupeIds);
    const others = [survivor, ...dupes];

    const counts: MergeCounts = {
      characters: 0,
      changes: 0,
      facts: 0,
      factsRemoved: 0,
      standings: 0,
      relationships: 0,
      motifs: 0,
      plans: 0,
      sessions: 0,
      recasts: 0,
      surfaces: 0,
      steppedDown: 0,
    };

    // Characters: the same person in each of their stories. No two of the
    // group share a story (`conflictBetween`), so the one-per-story index holds.
    counts.characters = (
      await tx
        .update(characters)
        .set({ personId: survivor.personId })
        .where(inArray(characters.personId, dupeIds))
        .returning({ id: characters.id })
    ).length;

    // Both histories, on the survivor.
    counts.changes = (
      await tx
        .update(personStandingChanges)
        .set({ personId: survivor.personId })
        .where(
          and(
            eq(personStandingChanges.userId, userId),
            inArray(personStandingChanges.personId, dupeIds)
          )
        )
        .returning({ id: personStandingChanges.id })
    ).length;

    // Facts: every one, tidied, each kept once, the newest few.
    counts.facts = (
      await tx
        .update(personFacts)
        .set({ personId: survivor.personId })
        .where(and(eq(personFacts.userId, userId), inArray(personFacts.personId, dupeIds)))
        .returning({ id: personFacts.id })
    ).length;
    const facts = await tx
      .select({
        id: personFacts.id,
        content: personFacts.content,
        createdAt: personFacts.createdAt,
      })
      .from(personFacts)
      .where(eq(personFacts.personId, survivor.personId));
    const { rewrite, remove } = mergedFacts(facts);
    for (const fact of rewrite) {
      await tx
        .update(personFacts)
        .set({ content: fact.content, updatedAt: sql`now()` })
        .where(eq(personFacts.id, fact.id));
    }
    if (remove.length) await tx.delete(personFacts).where(inArray(personFacts.id, remove));
    counts.factsRemoved = remove.length;

    // Standing: the survivor's, the most recent. Only if the survivor has none
    // does the group's newest take its place. Its line and memory are then the
    // newest anyone in the group was given.
    const standings = await tx
      .select({
        id: personStandings.id,
        personId: personStandings.personId,
        line: personStandings.line,
        memory: personStandings.memory,
        lastSeenAt: personStandings.lastSeenAt,
        updatedAt: personStandings.updatedAt,
      })
      .from(personStandings)
      .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, ids)))
      .orderBy(desc(personStandings.updatedAt), asc(personStandings.id));
    const keep = standings.find((s) => s.personId === survivor.personId) ?? standings[0];
    if (keep) {
      const dropped = standings.filter((s) => s.id !== keep.id).map((s) => s.id);
      if (dropped.length)
        await tx.delete(personStandings).where(inArray(personStandings.id, dropped));
      counts.standings = dropped.length + (keep.personId === survivor.personId ? 0 : 1);
      const newest = async (column: typeof personStandingChanges.line) =>
        (
          await tx
            .select({ text: column })
            .from(personStandingChanges)
            .where(
              and(
                eq(personStandingChanges.personId, survivor.personId),
                isNotNull(column),
                sql`btrim(${column}) <> ''`
              )
            )
            .orderBy(desc(personStandingChanges.createdAt), desc(personStandingChanges.id))
            .limit(1)
        )[0]?.text ?? null;
      const line =
        (await newest(personStandingChanges.line)) ?? standings.find((s) => s.line)?.line ?? null;
      const memory =
        (await newest(personStandingChanges.memory)) ??
        standings.find((s) => s.memory)?.memory ??
        null;
      await tx
        .update(personStandings)
        .set({
          personId: survivor.personId,
          line: line ?? keep.line,
          memory: memory ?? keep.memory,
          // Seen whenever any of them was: drift reads from the latest.
          lastSeenAt: new Date(Math.max(...standings.map((st) => st.lastSeenAt.getTime()))),
          updatedAt: sql`now()`,
        })
        .where(eq(personStandings.id, keep.id));
    }

    // Motifs: insert-then-delete, so one shared by two of them is kept once.
    const motifRows = await tx
      .select({ motifId: motifParticipants.motifId })
      .from(motifParticipants)
      .where(inArray(motifParticipants.personId, dupeIds));
    if (motifRows.length) {
      await tx
        .insert(motifParticipants)
        .values(motifRows.map((row) => ({ motifId: row.motifId, personId: survivor.personId })))
        .onConflictDoNothing();
      await tx.delete(motifParticipants).where(inArray(motifParticipants.personId, dupeIds));
      counts.motifs = motifRows.length;
    }

    // Relationships: each re-sorted (the CHECK a < b) and kept once per pair.
    // With anyone else, the survivor keeps theirs, unless it says nothing and
    // a duplicate's does (with the player, the newest: below); between the
    // group itself, none.
    const relations = await tx
      .select({
        id: personRelationships.id,
        a: personRelationships.personAId,
        b: personRelationships.personBId,
        type: personRelationships.relationshipType,
      })
      .from(personRelationships)
      .where(
        and(
          eq(personRelationships.userId, userId),
          or(
            inArray(personRelationships.personAId, dupeIds),
            inArray(personRelationships.personBId, dupeIds)
          )
        )
      )
      .orderBy(asc(personRelationships.id));
    for (const relation of relations) {
      counts.relationships += 1;
      const other = dupeSet.has(relation.a) ? relation.b : relation.a;
      if (other === survivor.personId || dupeSet.has(other)) {
        await tx.delete(personRelationships).where(eq(personRelationships.id, relation.id));
        continue;
      }
      const [a, b] = [survivor.personId, other].sort();
      const [existing] = await tx
        .select({ id: personRelationships.id, type: personRelationships.relationshipType })
        .from(personRelationships)
        .where(and(eq(personRelationships.personAId, a), eq(personRelationships.personBId, b)));
      if (existing) {
        const type = mergedRelationshipType([existing.type, relation.type]);
        if (type !== existing.type) {
          await tx
            .update(personRelationships)
            .set({ relationshipType: type, updatedAt: sql`now()` })
            .where(eq(personRelationships.id, existing.id));
        }
        await tx.delete(personRelationships).where(eq(personRelationships.id, relation.id));
      } else {
        await tx
          .update(personRelationships)
          .set({ personAId: a, personBId: b, updatedAt: sql`now()` })
          .where(eq(personRelationships.id, relation.id));
      }
    }

    // With the player: what they are in their most recently active story, so
    // the ex they are now wins over the partner they were.
    const [self] = await tx
      .select({ id: persons.id })
      .from(persons)
      .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)));
    const newestType = newestRelationshipType(others);
    if (self && newestType !== null) {
      const [a, b] = [self.id, survivor.personId].sort();
      const updated = await tx
        .update(personRelationships)
        .set({ relationshipType: newestType, updatedAt: sql`now()` })
        .where(
          and(
            eq(personRelationships.personAId, a),
            eq(personRelationships.personBId, b),
            sql`${personRelationships.relationshipType} is distinct from ${newestType}`
          )
        )
        .returning({ id: personRelationships.id });
      counts.relationships += updated.length;
    }

    // Plans in soon: who invited the player, and who each plan is with
    // (insert-then-delete, so a plan with two of them keeps one).
    counts.plans = (
      await tx
        .update(plans)
        .set({ fromPersonId: survivor.personId, updatedAt: sql`now()` })
        .where(and(eq(plans.userId, userId), inArray(plans.fromPersonId, dupeIds)))
        .returning({ id: plans.id })
    ).length;
    const planRows = await tx
      .select({ planId: planPeople.planId })
      .from(planPeople)
      .where(inArray(planPeople.personId, dupeIds));
    if (planRows.length) {
      await tx
        .insert(planPeople)
        .values(planRows.map((row) => ({ planId: row.planId, personId: survivor.personId })))
        .onConflictDoNothing();
      await tx.delete(planPeople).where(inArray(planPeople.personId, dupeIds));
      counts.plans += planRows.length;
    }

    // The reader's canon: their partner, and who they live with
    // (insert-then-delete, so a household with two of them keeps one).
    await tx
      .update(playerCanon)
      .set({ partnerPersonId: survivor.personId, updatedAt: sql`now()` })
      .where(and(eq(playerCanon.userId, userId), inArray(playerCanon.partnerPersonId, dupeIds)));
    const householdRows = await tx
      .select({ role: playerCanonHousehold.role, storylineId: playerCanonHousehold.storylineId })
      .from(playerCanonHousehold)
      .where(
        and(
          eq(playerCanonHousehold.userId, userId),
          inArray(playerCanonHousehold.personId, dupeIds)
        )
      )
      .orderBy(asc(playerCanonHousehold.createdAt));
    if (householdRows.length) {
      await tx
        .insert(playerCanonHousehold)
        .values({
          userId,
          personId: survivor.personId,
          role: householdRows[0].role,
          // Where they came from goes with them (canon.ts, `CanonOrigins`).
          storylineId: householdRows[0].storylineId,
        })
        .onConflictDoNothing();
      await tx
        .delete(playerCanonHousehold)
        .where(
          and(
            eq(playerCanonHousehold.userId, userId),
            inArray(playerCanonHousehold.personId, dupeIds)
          )
        );
    }

    // The storyteller's picks: who the next story is for, and who it avoids.
    counts.sessions += (
      await tx
        .update(storylineSessions)
        .set({ nextFocusPersonId: survivor.personId })
        .where(
          and(
            eq(storylineSessions.userId, userId),
            inArray(storylineSessions.nextFocusPersonId, dupeIds)
          )
        )
        .returning({ id: storylineSessions.id })
    ).length;
    const avoiding = await tx
      .select({ id: storylineSessions.id, avoid: storylineSessions.nextAvoidPersonIds })
      .from(storylineSessions)
      .where(
        and(
          eq(storylineSessions.userId, userId),
          sql`${storylineSessions.nextAvoidPersonIds} && ${uuidArray(dupeIds)}`
        )
      );
    for (const row of avoiding) {
      const avoid = [
        ...new Set((row.avoid ?? []).map((id) => (dupeSet.has(id) ? survivor.personId : id))),
      ];
      await tx
        .update(storylineSessions)
        .set({ nextAvoidPersonIds: avoid })
        .where(eq(storylineSessions.id, row.id));
      counts.sessions += 1;
    }

    // Recasts: who took each role.
    const recasts = await tx
      .select({ id: storyRecasts.id, assignments: storyRecasts.assignments })
      .from(storyRecasts)
      .where(and(eq(storyRecasts.userId, userId), isNotNull(storyRecasts.assignments)));
    for (const recast of recasts) {
      if (!(recast.assignments ?? []).some((id) => id !== null && dupeSet.has(id))) continue;
      await tx
        .update(storyRecasts)
        .set({
          assignments: (recast.assignments ?? []).map((id) =>
            id !== null && dupeSet.has(id) ? survivor.personId : id
          ),
          updatedAt: sql`now()`,
        })
        .where(eq(storyRecasts.id, recast.id));
      counts.recasts += 1;
    }

    // Surfaces name their people by id (a text's sender, an email's, a DM's,
    // a payment's), so the phone's threads and old beats keep resolving.
    const surfaces = await tx
      .select({ id: turnSurfaces.id, payload: turnSurfaces.payload })
      .from(turnSurfaces)
      .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
      .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
      .where(
        and(eq(storylineSessions.userId, userId), namesAny(sql`${turnSurfaces.payload}`, dupeIds))
      );
    for (const surface of surfaces) {
      await tx
        .update(turnSurfaces)
        .set({ payload: replaceIds(surface.payload, dupeSet, survivor.personId) })
        .where(eq(turnSurfaces.id, surface.id));
      counts.surfaces += 1;
    }

    // The survivor: the higher tier, and whatever it lacks that a duplicate has.
    // `created_at` is the group's latest, so a ChatGPT story that brought any of
    // them in still counts them as its own when it's deleted (`deleteStory`).
    const firstOf = <T>(pick: (p: PersonRow) => T | null): T | null =>
      others.map(pick).find((v) => v !== null && v !== undefined) ?? null;
    const contact = firstOf((p) => p.sourceContactRef);
    if (contact && !survivor.sourceContactRef) {
      await tx.update(persons).set({ sourceContactRef: null }).where(inArray(persons.id, dupeIds));
    }
    const tierTimes = others.map((p) => p.castTierAt?.getTime() ?? null).filter((t) => t !== null);
    await tx
      .update(persons)
      .set({
        castTier: mergedTier(others.map((p) => p.castTier)),
        castTierAt: tierTimes.length ? new Date(Math.max(...tierTimes)) : null,
        pronouns: firstOf((p) => p.pronouns),
        // How they text is kept too: the survivor's voice profile, with the
        // first texting profile any of them has where it has none.
        voiceProfile: mergedVoiceProfile(others.map((p) => p.voiceProfile)),
        sourceContactRef: contact,
        createdAt: new Date(Math.max(...others.map((p) => p.createdAt.getTime()))),
        updatedAt: sql`now()`,
      })
      .where(eq(persons.id, survivor.personId));

    // Nothing may still point at a duplicate, or deleting it would cascade.
    const left = await referencesTo(tx, userId, dupeIds);
    if (left > 0) throw new Error('people_merge_left_references');
    await tx.delete(persons).where(and(eq(persons.userId, userId), inArray(persons.id, dupeIds)));

    counts.steppedDown = (await capPlayerMainCast(tx, userId)).length;
    return { counts, merged: { survivorId: survivor.personId, duplicateIds: dupeIds.sort() } };
  });
}

/**
 * Whether `payload` holds one of `ids` as a whole JSON string value: how a
 * payload names a person (never part of a longer string), so what is found
 * is exactly what `replaceIds` replaces.
 */
function namesAny(payload: SQL, ids: string[]): SQL {
  return sql`(${sql.join(
    ids.map(
      (id) =>
        sql`jsonb_path_exists(${payload}, '$.** ? (@ == $id)', jsonb_build_object('id', ${id}::text))`
    ),
    sql` or `
  )})`;
}

/** `ids` as a Postgres `uuid[]`, each a bound parameter. */
function uuidArray(ids: string[]): SQL {
  return sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `
  )}]::uuid[]`;
}

/**
 * Every foreign key to `persons`, as `table.column`: what a merge repoints and
 * `referencesTo` checks. A test reads the live schema and fails when a new one
 * isn't listed here, because a missed one would be cascaded away or nulled.
 */
export const PERSON_REFERENCES = [
  'characters.person_id',
  'motif_participants.person_id',
  'person_facts.person_id',
  'person_relationships.person_a_id',
  'person_relationships.person_b_id',
  'person_standing_changes.person_id',
  'person_standings.person_id',
  'plan_people.person_id',
  'plans.from_person_id',
  'player_canon.partner_person_id',
  'player_canon_household.person_id',
  'storyline_sessions.next_focus_person_id',
] as const;

/** Rows anywhere that still name one of `ids`: every foreign key to persons, and the ids kept in arrays and payloads. */
export async function referencesTo(tx: Executor, userId: string, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const list = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `
  );
  const like = namesAny(sql`ts.payload`, ids);
  const result = await tx.execute<{ n: number }>(sql`
    select (
      (select count(*) from characters where person_id in (${list}))
      + (select count(*) from motif_participants where person_id in (${list}))
      + (select count(*) from plans where from_person_id in (${list}))
      + (select count(*) from plan_people where person_id in (${list}))
      + (select count(*) from player_canon where partner_person_id in (${list}))
      + (select count(*) from player_canon_household where person_id in (${list}))
      + (select count(*) from person_relationships where person_a_id in (${list}) or person_b_id in (${list}))
      + (select count(*) from person_standings where person_id in (${list}))
      + (select count(*) from person_standing_changes where person_id in (${list}))
      + (select count(*) from person_facts where person_id in (${list}))
      + (select count(*) from storyline_sessions where next_focus_person_id in (${list})
          or next_avoid_person_ids && ${uuidArray(ids)})
      + (select count(*) from story_recasts r where r.user_id = ${userId}
          and exists (select 1 from jsonb_array_elements_text(coalesce(r.assignments, '[]'::jsonb)) a
                      where a in (${sql.join(
                        ids.map((id) => sql`${id}`),
                        sql`, `
                      )})))
      + (select count(*) from turn_surfaces ts
          join story_turns t on t.id = ts.turn_id
          join storyline_sessions s on s.id = t.session_id
          where s.user_id = ${userId} and (${like}))
    )::int as n
  `);
  return Number(result.rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Running it

/** One player's run: what was found, and what was merged. Ids and counts only. */
export type PlayerMerge = {
  groups: number;
  duplicates: number;
  merged: number;
  conflicts: { personIds: string[]; reason: ConflictReason }[];
  merges: DuplicateGroup[];
  failed: number;
};

/**
 * Finds and merges one player's duplicate people. A dry run only finds them.
 * Never throws for a group: one that fails or changed is logged and left as it
 * was, and the rest go on.
 */
export async function mergePlayerPeople(
  userId: string,
  { dryRun = false }: { dryRun?: boolean } = {}
): Promise<PlayerMerge> {
  const { groups, conflicts } = findDuplicates(await peopleOf(db, userId));
  for (const conflict of conflicts) {
    console.warn(
      JSON.stringify({
        event: 'people_merge_skipped',
        userId,
        personIds: conflict.personIds,
        reason: conflict.reason,
        dryRun,
      })
    );
  }
  const result: PlayerMerge = {
    groups: groups.length,
    duplicates: groups.reduce((n, g) => n + g.duplicateIds.length, 0),
    merged: 0,
    conflicts,
    merges: [],
    failed: 0,
  };
  if (dryRun) {
    result.merges = groups;
    return result;
  }
  for (const group of groups) {
    try {
      const { counts, merged } = await mergeGroup(userId, group);
      result.merged += merged.duplicateIds.length;
      result.merges.push(merged);
      console.log(
        JSON.stringify({
          event: 'people_merged',
          userId,
          survivorId: merged.survivorId,
          duplicateIds: merged.duplicateIds,
          ...counts,
        })
      );
    } catch (error) {
      result.failed += 1;
      console.warn(
        JSON.stringify({
          event: 'people_merge_failed',
          userId,
          survivorId: group.survivorId,
          duplicateIds: group.duplicateIds,
          as: error instanceof GroupChanged ? error.code : failureCode(error),
        })
      );
    }
  }
  return result;
}

/**
 * Merges the player's duplicates if `MERGE_PEOPLE` covers them, never
 * throwing: for after a guest's story moves into an account that may already
 * have the same person. A failure is logged and the people stay as they were.
 */
export async function mergePeopleQuietly(userId: string): Promise<void> {
  try {
    if (!(await mergesPeopleFor(userId))) return;
    await mergePlayerPeople(userId);
  } catch (error) {
    console.warn(JSON.stringify({ event: 'people_merge_failed', userId, as: failureCode(error) }));
  }
}

/** The one-off backfill's whole run: counts, and the ids merged or kept apart. */
export type MergeRun = {
  players: number;
  groups: number;
  duplicates: number;
  merged: number;
  conflicts: number;
  failed: number;
  /** The last player looked at: pass it as `after` to carry on from there. */
  lastUserId: string | null;
  merges: (DuplicateGroup & { userId: string })[];
  keptApart: { userId: string; personIds: string[]; reason: ConflictReason }[];
};

/**
 * The one-off backfill (`src/scripts/merge-duplicate-people.ts`): every
 * covered player with two people of the same name, in id order, up to
 * `limit` players after `after` (players whose same-name people are kept
 * apart stay candidates, so a run carries on past them with `after`), or
 * just `userId`. Idempotent: once merged, a player has no
 * duplicates left to find.
 */
export async function mergeDuplicatePeople({
  dryRun = false,
  limit,
  userId,
  after,
}: {
  dryRun?: boolean;
  limit?: number;
  userId?: string;
  after?: string;
}): Promise<MergeRun> {
  const covered = coveredPlayers();
  const run: MergeRun = {
    players: 0,
    groups: 0,
    duplicates: 0,
    merged: 0,
    conflicts: 0,
    failed: 0,
    lastUserId: null,
    merges: [],
    keptApart: [],
  };
  if (!covered) return run;

  // Players with two people whose names may match: a superset, narrowed by
  // the rules in code.
  const sameName = sql`lower(regexp_replace(${persons.name}, '\\s', '', 'g'))`;
  const candidates = await db
    .selectDistinct({ userId: persons.userId })
    .from(persons)
    .innerJoin(users, eq(users.id, persons.userId))
    .where(
      and(
        covered,
        eq(persons.isSelf, false),
        userId ? eq(persons.userId, userId) : undefined,
        after ? gt(persons.userId, after) : undefined
      )
    )
    .groupBy(persons.userId, sameName)
    .having(sql`count(*) > 1`)
    .orderBy(asc(persons.userId))
    .limit(limit ?? 1_000_000);

  for (const candidate of candidates) {
    const player = await mergePlayerPeople(candidate.userId, { dryRun });
    run.players += 1;
    run.lastUserId = candidate.userId;
    run.groups += player.groups;
    run.duplicates += player.duplicates;
    run.merged += player.merged;
    run.failed += player.failed;
    run.conflicts += player.conflicts.length;
    run.merges.push(...player.merges.map((m) => ({ userId: candidate.userId, ...m })));
    run.keptApart.push(...player.conflicts.map((c) => ({ userId: candidate.userId, ...c })));
  }
  return run;
}
