import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { db } from '@/index';
import { env } from '@/env';
import {
  duets,
  personFacts,
  personRelationships,
  persons,
  personStandings,
  storylineSessions,
  storyRecasts,
  storyTemplates,
} from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import {
  recastPrompt,
  type RecastOutput,
  type RecastPersonVars,
  type RecastVars,
} from '@/lib/ai/prompts/recast.prompt';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import { getSafetyCheck, type SafetyCheck } from '@/lib/onboarding/safety';
import { storyTemplateSchema, templateText, type StoryTemplate } from '@/lib/pool/template';
import type { CastTier } from '@/lib/life/cast';
import {
  BREAKER_OPEN_MS,
  BREAKER_WINDOW_MS,
  breakerTripped,
  problemsWith,
  RECAST_MAX_ATTEMPTS,
  RECAST_WAIT_MS,
  recastRetryDelayMs,
  withExactNames,
  type CastPerson,
} from '@/lib/life/recast';
import { describeStanding, driftedStanding } from '@/lib/life/standing';
import { cleanTeaser } from '@/lib/life/storyteller';
import { storytellerFor } from './storyteller.service';
import { hasYourLife } from './your-life.service';
import { redis } from '@/lib/redis/client';
import { GenerationTimeoutError } from '@/lib/utils/errors';
import type { Executor } from '../executor';
import * as userReader from '../users/users.reader';
import { failureKind, onceMoreIfTransient } from '../endings/ending.service';
import { recordsLifeState, type LifeStateRollout } from './life.service';
import { judgeCast } from './cast.service';
import { ownPronouns } from '../persons/self';
import { readerCanon } from './canon.service';
import { readTexting } from '@/lib/voices/texting';
import {
  canonPersonIds,
  canonProblems,
  isWithSomeone,
  recastCandidates,
  storedFromReader,
  type StoredCanon,
} from '@/lib/life/canon';

/**
 * Recasting the next story with the player's own people (unit 2 of the life
 * build): when a story ends and its next one is chosen, the player's main cast
 * takes the roles that fit, and the story is rewritten around their history.
 *
 * A job, never a request: `nextStoryFor` asks for one (`enqueueRecast`) and
 * says "finding your next story…" while it's written, and the worker's recast
 * lane does it (`runRecast`). The row is the job, so a deploy or a crash mid-
 * recast loses nothing: a lapsed lease is claimed again.
 *
 * Nothing here may cost a player their next story. Every way it can fail ends
 * in the plain story, as it was before recasting: after `RECAST_WAIT_MS`, on
 * every attempt failing, with the switch off, or while the breaker is open.
 */

/**
 * How long one run may take, at worst: the first attempt's cast judgment (20 s)
 * and two model calls, each tried twice when transient (4 × 75 s). The lane
 * stops a run past it, and records it as a `timeout`.
 */
export const RECAST_RUN_MS = 330_000;
/** A claim older than this belongs to a worker that died: past any run, with room for bookkeeping. */
export const RECAST_LEASE_MS = 6 * 60_000;
/** Each model call's deadline. */
const RECAST_DEADLINE_MS = 75_000;
/** People the model is shown, at most: the main cast and the supporting cast worth a role. */
const MAX_PEOPLE = 8;
/** Facts shown per person. */
const MAX_FACTS = 5;

/** Whether this player's next stories are recast: `RECAST` covers them, and so does `LIFE_STATE`. */
export async function recastsFor(
  userId: string,
  rollout: LifeStateRollout = env.RECAST,
  lifeState: LifeStateRollout = env.LIFE_STATE
): Promise<boolean> {
  if (rollout === 'off') return false;
  if (!(await recordsLifeState(userId, lifeState))) return false;
  return rollout === 'on' || userReader.isAdmin(userId);
}

// ---------------------------------------------------------------------------
// The breaker

const OK_KEY = 'recast:ok:';
const FAIL_KEY = 'recast:fail:';
const OPEN_KEY = 'recast:breaker';
const minute = (at = Date.now()) => Math.floor(at / 60_000);

/**
 * Whether the breaker is open: recasts failed broadly in the last quarter of an
 * hour, so for a while every next story is plain rather than every player
 * waiting out the budget. Fails closed onto recasting: without Redis there is
 * no breaker, and the budget still keeps anyone from waiting long.
 */
export async function breakerOpen(): Promise<boolean> {
  try {
    return (await redis('the recast breaker needs it').exists(OPEN_KEY)) === 1;
  } catch {
    return false;
  }
}

/** Counts one attempt's outcome, and opens the breaker when the window says so. */
async function recordOutcome(ok: boolean): Promise<void> {
  try {
    const client = redis('the recast breaker needs it');
    const key = `${ok ? OK_KEY : FAIL_KEY}${minute()}`;
    await client
      .multi()
      .incr(key)
      .pexpire(key, BREAKER_WINDOW_MS + 60_000)
      .exec();
    if (ok) return;

    const buckets = Array.from({ length: BREAKER_WINDOW_MS / 60_000 }, (_, i) => minute() - i);
    const [oks, fails] = await Promise.all([
      client.mget(...buckets.map((b) => `${OK_KEY}${b}`)),
      client.mget(...buckets.map((b) => `${FAIL_KEY}${b}`)),
    ]);
    const sum = (values: (string | null)[]) => values.reduce((n, v) => n + Number(v ?? 0), 0);
    const succeeded = sum(oks);
    const failed = sum(fails);
    if (breakerTripped(succeeded, failed)) {
      const opened = await client.set(OPEN_KEY, '1', 'PX', BREAKER_OPEN_MS, 'NX');
      if (opened) {
        console.warn(JSON.stringify({ event: 'recast_breaker_opened', succeeded, failed }));
      }
    }
  } catch {
    // No Redis, no breaker: see `breakerOpen`.
  }
}

// ---------------------------------------------------------------------------
// Asking for a recast, and reading it

export type RecastRow = typeof storyRecasts.$inferSelect;

/**
 * Asks for this session's next story to be recast, once: a second ask (the app
 * reads the session every 2 s) finds the row. Returns the row, or null when
 * there is nothing to ask for: the switch doesn't cover the player, or the
 * breaker is open (logged), and the story is offered plain.
 */
export async function enqueueRecast(
  userId: string,
  sessionId: string,
  templateId: string
): Promise<RecastRow | null> {
  const existing = await recastFor(sessionId, templateId);
  if (existing) return existing;
  if (!(await recastsFor(userId))) return null;
  if (await breakerOpen()) {
    console.log(
      JSON.stringify({ event: 'recast_skipped', sessionId, templateId, reason: 'breaker' })
    );
    return null;
  }
  await db.insert(storyRecasts).values({ userId, sessionId, templateId }).onConflictDoNothing();
  return recastFor(sessionId, templateId);
}

export async function recastFor(sessionId: string, templateId: string): Promise<RecastRow | null> {
  const [row] = await db
    .select()
    .from(storyRecasts)
    .where(and(eq(storyRecasts.sessionId, sessionId), eq(storyRecasts.templateId, templateId)));
  return row ?? null;
}

/** Whether a recast is still being written and worth waiting for. */
export function worthWaitingFor(row: RecastRow, now = Date.now()): boolean {
  return (
    (row.status === 'pending' || row.status === 'running') &&
    row.createdAt.getTime() > now - RECAST_WAIT_MS
  );
}

/**
 * Gives up waiting for a recast: the plain story goes ahead and this one is
 * never used, even if a worker finishes it later (it only writes `ready` over
 * `running`). True when it expired it; false when it was no longer pending or
 * running (it may have just become ready: read it again).
 */
export async function expireRecast(id: string): Promise<boolean> {
  const [row] = await db
    .update(storyRecasts)
    .set({ status: 'expired' })
    .where(and(eq(storyRecasts.id, id), inArray(storyRecasts.status, ['pending', 'running'])))
    .returning({ sessionId: storyRecasts.sessionId, attempts: storyRecasts.attempts });
  if (!row) return false;
  // Attempts 0: no worker ever claimed it (a worker down, or the lanes behind).
  console.log(JSON.stringify({ event: 'recast_expired', recastId: id, attempts: row.attempts }));
  return true;
}

/**
 * Another story whose recast for this player is ready and unplayed, from an
 * earlier ending, for when this session's isn't: better than a plain story.
 * Never the template given as `except`, never one they've started.
 */
export async function anotherReadyRecast(
  userId: string,
  except: string
): Promise<RecastRow | null> {
  const [row] = await db
    .select()
    .from(storyRecasts)
    .innerJoin(storyTemplates, eq(storyTemplates.id, storyRecasts.templateId))
    .where(
      and(
        eq(storyRecasts.userId, userId),
        eq(storyRecasts.status, 'ready'),
        eq(storyTemplates.status, 'ready'),
        ne(storyRecasts.templateId, except),
        sql`not exists (
          select 1 from "storylines" "played"
          where "played"."user_id" = ${userId} and "played"."template_id" = "story_recasts"."template_id"
        )`
      )
    )
    .orderBy(desc(storyRecasts.updatedAt))
    .limit(1);
  return row?.story_recasts ?? null;
}

/**
 * What the storyteller asked of a session's recast: who it's for (and why: a
 * repair arc, or someone reaching out), and who to leave out.
 */
export type RecastSteer = { focus: string | null; avoid: string[]; reconnect?: boolean };

/**
 * The ready recast of a template for this player, if any: this session's first.
 * With a `steer` (the storyteller's pick for this session), one from another
 * ending counts only if it casts the person the story is for and nobody it
 * must leave out: it wasn't written for this pick.
 */
export async function readyRecast(
  tx: Executor,
  userId: string,
  sessionId: string,
  templateId: string,
  steer: RecastSteer | null = null
): Promise<RecastRow | null> {
  const rows = await tx
    .select()
    .from(storyRecasts)
    .where(
      and(
        eq(storyRecasts.userId, userId),
        eq(storyRecasts.templateId, templateId),
        eq(storyRecasts.status, 'ready')
      )
    )
    .orderBy(desc(sql`${storyRecasts.sessionId} = ${sessionId}`), desc(storyRecasts.updatedAt))
    .limit(steer ? 20 : 1);
  if (!steer) return rows[0] ?? null;
  return (
    rows.find((row) => {
      if (row.sessionId === sessionId) return true;
      const cast = row.assignments ?? [];
      if (steer.focus && !cast.includes(steer.focus)) return false;
      return !steer.avoid.some((id) => cast.includes(id));
    }) ?? null
  );
}

/** Marks a recast started, so it is never offered again. */
export async function markRecastUsed(tx: Executor, id: string): Promise<void> {
  await tx.update(storyRecasts).set({ status: 'used' }).where(eq(storyRecasts.id, id));
}

// ---------------------------------------------------------------------------
// The player's people

/**
 * Everyone recasting may give a role to: the player's main cast, then their
 * supporting cast, most recently judged first. Never the player.
 */
export async function castPeople(tx: Executor, userId: string): Promise<CastPerson[]> {
  const rows = await tx
    .select({
      personId: persons.id,
      name: persons.name,
      pronouns: persons.pronouns,
      tier: persons.castTier,
    })
    .from(persons)
    .where(
      and(
        eq(persons.userId, userId),
        eq(persons.isSelf, false),
        inArray(persons.castTier, ['main', 'supporting'])
      )
    )
    .orderBy(sql`${persons.castTier} = 'main' desc`, desc(persons.castTierAt), asc(persons.id));
  if (!rows.length) return [];
  return withRelationships(tx, userId, rows);
}

/**
 * The people recasting may cast, with the ones the reader's canon names (their
 * partner, who they live with) after the main cast if they aren't in it
 * already: they are the reader's whatever tier a story left them in, and a
 * role that is theirs goes to them (`canonProblems`). Never the player.
 */
export async function withCanonPeople(
  tx: Executor,
  userId: string,
  people: CastPerson[],
  canon: StoredCanon | null
): Promise<CastPerson[]> {
  const missing = canonPersonIds(canon).filter((id) => !people.some((p) => p.personId === id));
  if (!missing.length) return people;
  const rows = await tx
    .select({
      personId: persons.id,
      name: persons.name,
      pronouns: persons.pronouns,
      tier: persons.castTier,
    })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, false), inArray(persons.id, missing)))
    .orderBy(asc(persons.id));
  if (!rows.length) return people;
  const added = await withRelationships(tx, userId, rows);
  const main = people.filter((p) => p.tier === 'main');
  return [...main, ...added, ...people.filter((p) => p.tier !== 'main')];
}

/**
 * Who a ChatGPT story's people may turn out to be (`matchByName`): the player's
 * main and supporting cast, and the people their own ChatGPT stories brought
 * in (real people, by real names). Never someone invented for a pool story who
 * never mattered: a stranger sharing a first name is a stranger. Never the player.
 */
export async function matchablePeople(tx: Executor, userId: string): Promise<CastPerson[]> {
  const rows = await tx
    .select({
      personId: persons.id,
      name: persons.name,
      pronouns: persons.pronouns,
      tier: persons.castTier,
    })
    .from(persons)
    .where(
      and(
        eq(persons.userId, userId),
        eq(persons.isSelf, false),
        or(
          inArray(persons.castTier, ['main', 'supporting']),
          sql`exists (
            select 1 from "characters" "c"
            join "storylines" "s" on "s"."id" = "c"."storyline_id"
            join "story_templates" "t" on "t"."id" = "s"."template_id"
            where "c"."person_id" = ${persons.id} and "t"."origin" = 'chatgpt'
          )`
        )
      )
    )
    .orderBy(desc(persons.createdAt), asc(persons.id));
  if (!rows.length) return [];
  return withRelationships(tx, userId, rows);
}

/** What each person is to the player (their relationship with the self person). */
async function withRelationships(
  tx: Executor,
  userId: string,
  rows: {
    personId: string;
    name: string;
    pronouns: CastPerson['pronouns'];
    tier: CastTier | null;
  }[]
): Promise<CastPerson[]> {
  const [self] = await tx
    .select({ id: persons.id })
    .from(persons)
    .where(and(eq(persons.userId, userId), eq(persons.isSelf, true)));
  const ids = rows.map((r) => r.personId);
  const relations = self
    ? await tx
        .select({
          a: personRelationships.personAId,
          b: personRelationships.personBId,
          type: personRelationships.relationshipType,
        })
        .from(personRelationships)
        .where(
          or(
            and(
              eq(personRelationships.personAId, self.id),
              inArray(personRelationships.personBId, ids)
            ),
            and(
              eq(personRelationships.personBId, self.id),
              inArray(personRelationships.personAId, ids)
            )
          )
        )
    : [];
  return rows.map((row) => ({
    ...row,
    relationshipType:
      relations.find((r) => r.a === row.personId || r.b === row.personId)?.type ?? null,
  }));
}

/** The people as the model is shown them, with how each stands with the player in words. */
async function asPromptPeople(userId: string, people: CastPerson[]): Promise<RecastPersonVars[]> {
  const ids = people.map((p) => p.personId);
  const [standings, facts, voices] = await Promise.all([
    db
      .select()
      .from(personStandings)
      .where(and(eq(personStandings.userId, userId), inArray(personStandings.personId, ids))),
    db
      .select({ personId: personFacts.personId, content: personFacts.content })
      .from(personFacts)
      .where(and(eq(personFacts.userId, userId), inArray(personFacts.personId, ids)))
      .orderBy(desc(personFacts.createdAt)),
    db
      .select({ personId: persons.id, voiceProfile: persons.voiceProfile })
      .from(persons)
      .where(and(eq(persons.userId, userId), inArray(persons.id, ids))),
  ]);
  const now = new Date();
  return people.map((person) => {
    const standing = standings.find((s) => s.personId === person.personId);
    // As of now: drifted since they were last seen (`driftedStanding`).
    const drifted = standing
      ? driftedStanding(
          standing,
          { tier: person.tier, relationshipType: person.relationshipType },
          now
        ).standing
      : null;
    return {
      personId: person.personId,
      name: person.name,
      pronouns: person.pronouns,
      toYou: person.relationshipType,
      tier: person.tier === 'main' ? 'main' : 'supporting',
      standing: drifted ? describeStanding(drifted) : null,
      line: standing?.line ?? null,
      memory: standing?.memory ?? null,
      facts: facts
        .filter((f) => f.personId === person.personId)
        .slice(0, MAX_FACTS)
        .map((f) => f.content),
      texting: readTexting(
        voices.find((v) => v.personId === person.personId)?.voiceProfile?.texting
      ),
    };
  });
}

/**
 * The cast members of a template nobody may recast. In a story for two: the
 * other player's character, which is them, and every role the other side has
 * too (by name), because what happens to a shared person crosses between the
 * sides, and a recast one would carry this player's real people into the
 * other player's story. Only roles unique to this side may be recast.
 */
export async function fixedRoles(
  templateId: string,
  userId: string,
  story: StoryTemplate
): Promise<number[]> {
  const [row] = await db
    .select({
      duetId: duets.id,
      sideA: duets.sideAUserId,
      sideAIndex: duets.sideAPartnerIndex,
      sideBIndex: duets.sideBPartnerIndex,
    })
    .from(storyTemplates)
    .innerJoin(duets, eq(duets.id, storyTemplates.duetId))
    .where(eq(storyTemplates.id, templateId));
  if (!row) return [];
  const partner = row.sideA === userId ? row.sideAIndex : row.sideBIndex;

  const [otherSide] = await db
    .select({ content: storyTemplates.content })
    .from(storyTemplates)
    .where(and(eq(storyTemplates.duetId, row.duetId), ne(storyTemplates.id, templateId)));
  const shared = new Set(
    ((otherSide?.content as StoryTemplate | null)?.cast ?? []).map((m) =>
      m.name.trim().toLowerCase()
    )
  );
  return story.cast
    .map((member, i) => (i === partner || shared.has(member.name.trim().toLowerCase()) ? i : -1))
    .filter((i) => i >= 0);
}

// ---------------------------------------------------------------------------
// The job

/** A claimed recast. */
export type ClaimedRecast = Pick<
  RecastRow,
  'id' | 'userId' | 'sessionId' | 'templateId' | 'attempts'
>;

/**
 * Takes the next recast to write, or null: one statement, `skip locked`, as
 * `claimNextTemplate` does. A pending row whose wait is over, or a running one
 * whose lease lapsed (its worker died); oldest first, so nobody waits behind a
 * newer player.
 */
export async function claimNextRecast(tx: Executor = db): Promise<ClaimedRecast | null> {
  const leaseStart = sql`now() - make_interval(secs => ${RECAST_LEASE_MS / 1000})`;
  const [row] = await tx
    .update(storyRecasts)
    .set({
      status: 'running',
      attempts: sql`${storyRecasts.attempts} + 1`,
      attemptedAt: sql`now()`,
      nextAttemptAt: null,
    })
    .where(
      sql`${storyRecasts.id} = (
        select "id" from "story_recasts"
        where ("status" = 'pending' and ("next_attempt_at" is null or "next_attempt_at" <= now()))
           or ("status" = 'running' and "attempted_at" < ${leaseStart})
        order by "created_at"
        limit 1
        for update skip locked
      )`
    )
    .returning({
      id: storyRecasts.id,
      userId: storyRecasts.userId,
      sessionId: storyRecasts.sessionId,
      templateId: storyRecasts.templateId,
      attempts: storyRecasts.attempts,
    });
  return row ?? null;
}

export type RecastOutcome = 'ready' | 'skipped' | 'retrying' | 'failed' | 'gone';
type Reason = NonNullable<RecastRow['reason']>;

export type RecastDeps = {
  generator?: Generator;
  safety?: SafetyCheck;
  signal?: AbortSignal;
};

class RecastProblem extends Error {
  constructor(readonly reason: Reason) {
    super(reason);
  }
}

/**
 * Writes the result over this claim only: still `running`, and still on this
 * attempt (a worker whose lease lapsed and was taken over writes nothing). An
 * expired row (the player went on with the plain story) stays expired.
 */
async function finish(
  claim: Pick<ClaimedRecast, 'id' | 'attempts'>,
  set: Partial<typeof storyRecasts.$inferInsert>
): Promise<boolean> {
  const updated = await db
    .update(storyRecasts)
    .set(set)
    .where(
      and(
        eq(storyRecasts.id, claim.id),
        eq(storyRecasts.status, 'running'),
        eq(storyRecasts.attempts, claim.attempts)
      )
    )
    .returning({ id: storyRecasts.id });
  return updated.length > 0;
}

/** How long a first attempt waits on judging the ended story's cast before going on with the tiers held. */
const JUDGE_WAIT_MS = 20_000;

/**
 * One attempt at a claimed recast. The cast of the story that just ended is
 * judged first (it's the cast most likely to come back, and the cast sweep may
 * not have reached it), then the model casts and rewrites, code checks it, a
 * version with problems is asked for once more with them listed, and the result
 * is moderated. Any failure counts the attempt and backs off (15 s, 1 min,
 * 5 min) up to `RECAST_MAX_ATTEMPTS`; nothing here throws.
 *
 * Logs ids, codes and counts only: never a name or a word of the story.
 */
export async function runRecast(
  claim: ClaimedRecast,
  deps: RecastDeps = {}
): Promise<RecastOutcome> {
  const log = (event: string, fields: Record<string, string | number | boolean> = {}) =>
    console.log(
      JSON.stringify({
        event,
        recastId: claim.id,
        sessionId: claim.sessionId,
        attempt: claim.attempts,
        ...fields,
      })
    );
  const skip = async (reason: Reason): Promise<RecastOutcome> => {
    await finish(claim, { status: 'skipped', reason });
    log('recast_skipped', { reason });
    return 'skipped';
  };

  try {
    if (!(await recastsFor(claim.userId))) return skip('off');
    if (await breakerOpen()) return skip('breaker');

    const [template] = await db
      .select({ content: storyTemplates.content, status: storyTemplates.status })
      .from(storyTemplates)
      .where(eq(storyTemplates.id, claim.templateId));
    if (!template?.content || template.status !== 'ready') return skip('no_fit');
    const story = storyTemplateSchema.parse(template.content);

    // Fresh tiers for the story that just ended, on the first attempt only, and
    // waited for at most `JUDGE_WAIT_MS`: past that (or on its failure, logged
    // by `judgeCast`) the recast goes on with the tiers already held, and the
    // judgment lands for the next story. The player's wait pays for it once.
    if (claim.attempts === 1) {
      const judged = judgeCast(claim.userId, claim.sessionId, { generator: deps.generator }).catch(
        () => null
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        judged,
        new Promise((resolve) => (timer = setTimeout(resolve, JUDGE_WAIT_MS))),
      ]);
      clearTimeout(timer);
    }

    // The storyteller's steer, when this is the story it picked: who it's for
    // (cast them first, so they're never cut), and who to leave out.
    const steer = await steerFor(claim);
    // What earlier stories established about the reader: their partner and
    // household are offered a role (the mom role goes to their mom), and the
    // recast is checked against it (`canonProblems`).
    const aboutReader = await readerCanon(claim.userId);
    const canon = storedFromReader(aboutReader);
    const partner = canon && isWithSomeone(canon.relationship) ? canon.partnerPersonId : null;
    const people = recastCandidates(
      await withCanonPeople(db, claim.userId, await castPeople(db, claim.userId), canon),
      steer,
      partner,
      MAX_PEOPLE
    );
    if (!people.length) return skip('no_cast');
    const focus = people.find((p) => p.personId === steer.focus) ?? null;

    const fixed = await fixedRoles(claim.templateId, claim.userId, story);
    if (fixed.length >= story.cast.length) return skip('no_fit');
    const vars: RecastVars = {
      story,
      reader: await ownPronouns(claim.userId),
      aboutReader,
      people: await asPromptPeople(claim.userId, people),
      fixed,
      focus: focus?.personId ?? null,
      ...(focus && steer.reconnect ? { focusWhy: 'reconnect' as const } : {}),
    };
    const generator = deps.generator ?? getGenerator();

    const attempt = async (repair?: { problems: string[]; previous: unknown }) => {
      const value = await onceMoreIfTransient(async () => {
        const { value } = await withDeadline(
          (signal) =>
            generator.run(
              recastPrompt,
              repair
                ? { ...vars, problems: repair.problems, previous: JSON.stringify(repair.previous) }
                : vars,
              { signal: deps.signal ? AbortSignal.any([signal, deps.signal]) : signal }
            ),
          RECAST_DEADLINE_MS
        );
        return value;
      });
      const assignments = resolve(value, story.cast.length, people);
      // The person it's for left out: worth a second try, never a failure.
      const missed =
        focus && !assignments.includes(focus.personId)
          ? [`${focus.name} is who this story is for: cast them in the role that fits.`]
          : [];
      const recast = storyTemplateSchema.safeParse(value.story);
      if (!recast.success) {
        // Where and what, so the second try knows what to fix.
        const problems = recast.error.issues
          .slice(0, 8)
          .map((issue) => `${issue.path.join('.') || 'story'}: ${issue.message}`);
        return { value, assignments, recast: null, problems, missed };
      }
      return {
        value,
        assignments,
        recast: recast.data,
        problems: [
          ...problemsWith(story, recast.data, assignments, people, fixed),
          ...canonProblems(story, assignments, people, canon, fixed),
        ],
        missed,
      };
    };

    let result = await attempt();
    let repaired = false;
    if (result.problems.length || result.missed.length) {
      const first = result;
      const problems = [...first.problems, ...first.missed];
      log('recast_repairing', { problems: problems.length });
      const playable = !first.problems.length && first.recast !== null;
      try {
        result = await attempt({ problems, previous: first.value });
        repaired = true;
      } catch (error) {
        // Asked again only to cast the person it's for: a failed second try
        // never costs the playable first one.
        if (!playable) throw error;
      }
      // Asked again only to cast the person it's for, and the second try broke
      // something: the first was playable, so it stands.
      if (result.problems.length && playable) {
        result = first;
        repaired = false;
      }
    }
    if (result.problems.length || !result.recast) throw new RecastProblem('invalid');

    // The provider answered: that's what the breaker watches.
    await recordOutcome(true);
    if (result.assignments.every((personId) => personId === null)) return skip('no_fit');

    const content = withExactNames(result.recast, result.assignments, people);
    // The card's line names only people cast in it: not a role that stays
    // (someone the player hasn't met), nor anyone of theirs left out.
    const assigned = result.assignments;
    const teaser = cleanTeaser(result.value.teaser, [
      ...content.cast.filter((_, i) => !assigned[i]).map((m) => m.name),
      ...people.filter((p) => !assigned.includes(p.personId)).map((p) => p.name),
    ]);
    const { flagged } = await (deps.safety ?? getSafetyCheck())(
      [templateText(content), ...(teaser ? [teaser] : [])].join('\n')
    );
    if (flagged) throw new RecastProblem('moderation');

    const written = await finish(claim, {
      status: 'ready',
      reason: null,
      content,
      assignments: result.assignments,
      teaser,
    });
    log(written ? 'recast_ready' : 'recast_too_late', {
      recast: result.assignments.filter(Boolean).length,
      repaired,
      ...(steer.focus ? { focused: focus !== null && assigned.includes(focus.personId) } : {}),
      teaser: teaser !== null,
    });
    return written ? 'ready' : 'gone';
  } catch (error) {
    // Our own lane stopping a run past `RECAST_RUN_MS` is a timeout, as the
    // provider taking too long is.
    const reason: Reason =
      error instanceof RecastProblem
        ? error.reason
        : error instanceof GenerationTimeoutError || deps.signal?.aborted
          ? 'timeout'
          : 'provider';
    // Only the provider failing counts against the breaker, once per attempt:
    // a version that didn't pass the checks or moderation is the story's
    // problem, not a reason to stop recasting for everyone.
    if (reason === 'provider' || reason === 'timeout') await recordOutcome(false);
    const final = claim.attempts >= RECAST_MAX_ATTEMPTS;
    await finish(
      claim,
      final
        ? { status: 'failed', reason }
        : {
            status: 'pending',
            reason,
            nextAttemptAt: new Date(Date.now() + recastRetryDelayMs(claim.attempts)),
          }
    ).catch(() => {
      // Bookkeeping failed: the lease lapses and the row is claimed again.
    });
    log('recast_failed', { reason, final, ...failureKind(error) });
    return final ? 'failed' : 'retrying';
  }
}

/**
 * What the storyteller asked of this recast (`storyline_sessions.next_*`): who
 * the story is for, and who to leave out. Only when the session's next story
 * is still this template, so a recast for a story since replaced isn't steered
 * by a pick that wasn't about it. Nothing for a player it doesn't pick for.
 */
async function steerFor(
  claim: Pick<ClaimedRecast, 'userId' | 'sessionId' | 'templateId'>
): Promise<RecastSteer> {
  // The switch off stops steering too, picks already made included.
  if (!(await storytellerFor(claim.userId))) return { focus: null, avoid: [] };
  const [row] = await db
    .select({
      next: storylineSessions.nextTemplateId,
      pick: storylineSessions.nextPickReason,
      focus: storylineSessions.nextFocusPersonId,
      avoid: storylineSessions.nextAvoidPersonIds,
    })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, claim.sessionId));
  if (!row || row.next !== claim.templateId) return { focus: null, avoid: [] };
  return storedSteer(claim.userId, row);
}

/**
 * Whether a stored pick still stands for this player. A `reconnect` was made
 * from "your life" (unit 7): with `LIFE_SCREEN` since turned off for them it
 * steers nothing and isn't reported, as a pick does with `STORYTELLER` off.
 * The caller has already checked `STORYTELLER`.
 */
export async function pickStands(userId: string, pick: string | null): Promise<boolean> {
  return pick !== 'reconnect' || (await hasYourLife(userId));
}

/** A session's stored steer (`storyline_sessions.next_*`), as it stands for this player now. */
export async function storedSteer(
  userId: string,
  row: { pick: string | null; focus: string | null; avoid: string[] | null }
): Promise<RecastSteer> {
  const avoid = row.avoid ?? [];
  if (!(await pickStands(userId, row.pick))) return { focus: null, avoid };
  // A drift pick is someone the player hasn't seen in a while: they reach out,
  // as in a reconnect.
  const reachesOut = row.pick === 'reconnect' || row.pick === 'drift';
  return { focus: row.focus, avoid, ...(reachesOut ? { reconnect: true } : {}) };
}

/** Who the model gave each role, in the template's order: a person of the player's, or null. */
function resolve(value: RecastOutput, roles: number, people: CastPerson[]): (string | null)[] {
  const person = idResolver(people.map((p) => p.personId));
  const assignments: (string | null)[] = Array.from({ length: roles }, () => null);
  for (const entry of value.assignments) {
    const index = entry.role - 1;
    if (index < 0 || index >= roles || assignments[index]) continue;
    assignments[index] = person(entry.person) ?? null;
  }
  return assignments;
}
