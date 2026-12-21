import { isLifeSession } from '../life/deal.service';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import { MORNING_KIND } from '../generation/morning-text';
import { db } from '@/index';
import {
  characterRelationships,
  characters,
  contextEntries,
  eventParticipants,
  events,
  personRelationships,
  persons,
  storylines,
  storylineSessions,
  storyTemplates,
  storyTurns,
} from '@/db/schema/tables';
import { track } from '@/lib/analytics/analytics';
import { storyTemplateSchema, type StoryTemplate } from '@/lib/pool/template';
import { ConflictError, NextStoryReadyError, NotFoundError } from '@/lib/utils/errors';
import { ensureSelfPerson } from '../persons/self';
import { fillTexting } from '../persons/texting';
import * as sessions from '../sessions/sessions.service';
import * as sessionWriter from '../sessions/sessions.writer';
import { Executor } from '../executor';
import { linkDuetSide, partnerNameFor } from '../duets/duets.service';
import * as userReader from '../users/users.reader';
import { startsEpisodic } from '../generation/episodes';
import { fitScore, matchByName, RECAST_WAIT_MS } from '@/lib/life/recast';
import { isWithSomeone, partnerRoleIn, partnerRolesLast } from '@/lib/life/canon';
import { forgetCanonFrom, readerCanon } from '../life/canon.service';
import { findReusable, relationshipKey } from '@/lib/life/duplicates';
import {
  chooseTeaser,
  daysShelvedBucket,
  nextInOrder,
  reasonCode,
  resumable,
  resumeTeaser,
  shelfOverflow,
  type PickReason,
  type ShelvedSeason,
  type StoryPick,
} from '@/lib/life/storyteller';
import { episodeBreakView } from '@/lib/api/views';
import { storytellerFor, storytellerPick } from '../life/storyteller.service';
import { ownPronouns } from '../persons/self';
import { mergesPeopleFor, reusablePeople } from '../life/merge-people.service';
import {
  anotherReadyRecast,
  castPeople,
  enqueueRecast,
  expireRecast,
  markRecastUsed,
  matchablePeople,
  pickStands,
  readyRecast,
  recastFor,
  type RecastRow,
  type RecastSteer,
  recastsFor,
  storedSteer,
  worthWaitingFor,
} from '../life/recast.service';

/**
 * The next story, Netflix-style: chosen when one ends, started when the reader
 * goes on.
 *
 * Pool stories are templates, and starting one copies it into the reader's own
 * rows — persons, characters, events, a session — because every storyline
 * belongs to one player (invariants.md §3). The copy keeps only
 * `storylines.template_id` back to the pool, and that is `set null`, so an
 * author leaving takes their story out of the pool and out of nobody's hands.
 */

export type NextStory = {
  /** The pool story to copy; null for a shelved season taken up again (`resumeSessionId`). */
  templateId: string | null;
  origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet';
  title: string;
  hook: string;
  openingLines: string[];
  /** Written from another player's past: not by the team, and not their own from ChatGPT. */
  fromPool: boolean;
  /** Written for this reader from what they shared in ChatGPT. */
  fromChatGPT: boolean;
  /**
   * One side of a story for two (`duets`): the other player's first name, as
   * they gave it. Null for every other story.
   */
  withPartner: string | null;
  /**
   * The storyteller's one line of what's coming, for the card that replaces
   * the next-story card, title page and transition ("ivo hasn't forgotten the
   * wedding."): lowercase, naming only people the player has met. Always set
   * for players `STORYTELLER` covers, and null for everyone else, so the app
   * knows which hand-off to show.
   */
  teaser: string | null;
  /** A season shelved for the player's own story, taken up again (the season swap). */
  resumes: boolean;
  /** That season's playthrough: `POST .../next` goes back to it. Null otherwise. */
  resumeSessionId: string | null;
};

/**
 * Where an ended session's next story stands, so the app can tell "nothing to
 * offer" from "not ready yet".
 *
 * - `ready`: `next` is the story.
 * - `preparing`: nothing yet, but a story this reader asked ChatGPT for is
 *   being written, and becomes `next` when it's done: read the session again.
 * - `none`: nothing can be offered: the reader has played everything the pool
 *   has for them, and nothing is being written.
 */
export type NextStatus = 'ready' | 'preparing' | 'none';

/** How the reader went on to the next story. */
export const NEXT_STORY_HOW = ['countdown', 'begin_now', 'later'] as const;
export type NextStoryHow = (typeof NEXT_STORY_HOW)[number];

/**
 * The oldest story written for this reader that they haven't started yet:
 * from ChatGPT, or their side of a story for two. It goes before anything from
 * the pool: they asked for it, or a friend is waiting on it.
 */
async function ownFromChatGPT(
  tx: Executor,
  userId: string
): Promise<{ id: string; origin: 'chatgpt' | 'duet' } | null> {
  const [row] = await tx
    .select({ id: storyTemplates.id, origin: storyTemplates.origin })
    .from(storyTemplates)
    .where(
      sql`"story_templates"."status" = 'ready'
        and "story_templates"."origin" in ('chatgpt', 'duet')
        and "story_templates"."user_id" = ${userId}
        and not exists (
          select 1 from "storylines" "played"
          where "played"."user_id" = ${userId} and "played"."template_id" = "story_templates"."id"
        )`
    )
    .orderBy(storyTemplates.createdAt)
    .limit(1);
  return row ? { id: row.id, origin: row.origin === 'duet' ? 'duet' : 'chatgpt' } : null;
}

/** The oldest story written for this reader from ChatGPT, ready and not yet started. Never a story for two. */
async function ownChatGPTReady(tx: Executor, userId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: storyTemplates.id })
    .from(storyTemplates)
    .where(
      sql`"story_templates"."status" = 'ready'
        and "story_templates"."origin" = 'chatgpt'
        and "story_templates"."user_id" = ${userId}
        and not exists (
          select 1 from "storylines" "played"
          where "played"."user_id" = ${userId} and "played"."template_id" = "story_templates"."id"
        )`
    )
    .orderBy(storyTemplates.createdAt)
    .limit(1);
  return row?.id ?? null;
}

/** This player's seasons on the shelf (the season swap). */
async function shelfOf(tx: Executor, userId: string): Promise<ShelvedSeason[]> {
  const rows = await tx
    .select({ sessionId: storylineSessions.id, shelvedAt: storylineSessions.shelvedAt })
    .from(storylineSessions)
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNotNull(storylineSessions.shelvedAt),
        isNull(storylineSessions.droppedAt),
        isNull(storylineSessions.endedAt)
      )
    );
  return rows.flatMap((r) =>
    r.shelvedAt ? [{ sessionId: r.sessionId, shelvedAt: r.shelvedAt }] : []
  );
}

/** The steer the storyteller stored on a session with its pick, as it stands now. */
async function steerOf(userId: string, sessionId: string): Promise<RecastSteer> {
  const [row] = await db
    .select({
      pick: storylineSessions.nextPickReason,
      focus: storylineSessions.nextFocusPersonId,
      avoid: storylineSessions.nextAvoidPersonIds,
    })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  return storedSteer(userId, row ?? { pick: null, focus: null, avoid: null });
}

/**
 * What `choose` chose: the story, and the storyteller's pick when it picked it;
 * or a shelved season to take up again.
 */
type Chosen =
  | {
      templateId: string;
      pick: StoryPick | null;
      /** Picked from the whole deck: nothing written for this player was left. */
      fallback?: boolean;
    }
  | { resumeSessionId: string };

/**
 * Picks the next story for this reader. Their own stories from ChatGPT first.
 * Otherwise one from the pool: ready, never their own, never one they have
 * played, and not by the author of the story they just finished. Players'
 * stories first, seeds when there are none left for them.
 *
 * A `chatgpt` story is never in the pool: it is only ever offered to the
 * player it was written for (invariants.md §3).
 *
 * Literal identifiers throughout, for the subquery reason given on
 * `playthroughsForEvents`.
 */
async function choose(
  tx: Executor,
  userId: string,
  ended: { sessionId: string; storylineId: string },
  { storyteller }: { storyteller: boolean }
): Promise<Chosen | null> {
  const own = await ownFromChatGPT(tx, userId);
  if (own) {
    const reason: PickReason = own.origin === 'duet' ? 'duet' : 'chatgpt';
    return {
      templateId: own.id,
      pick: storyteller
        ? { templateId: own.id, reason, focusPersonId: null, avoidPersonIds: [] }
        : null,
    };
  }
  // Then a season they shelved for their own story (the season swap): the
  // newest, shelved within `SHELF_DAYS`, whether or not the storyteller covers
  // them, and before its repair arcs.
  const order = nextInOrder({ own: false, shelf: await shelfOf(tx, userId) }, new Date());
  if (order.kind === 'resume') return { resumeSessionId: order.sessionId };
  const lastAuthor = await authorOf(tx, ended.storylineId);

  // With a main cast to bring back, the stories whose roles fit them come
  // first (`fitScore`): a handful of candidates in the usual order, the best
  // fit of those of the leading origin, ties kept in that order. Without one,
  // the usual pick.
  const mainCast = (await recastsFor(userId))
    ? (await castPeople(tx, userId)).filter((p) => p.tier === 'main')
    : [];
  // A reader with a partner (their canon): stories with a partner role of
  // their own go after the rest, never out of the deck. Enough candidates to
  // reorder, as for fit.
  const aboutReader = await readerCanon(userId);
  const hasPartner =
    aboutReader !== null && isWithSomeone(aboutReader.relationship) && aboutReader.partner !== null;
  const deck = (fitsYou: boolean) =>
    tx
      .select({
        id: storyTemplates.id,
        origin: storyTemplates.origin,
        content: storyTemplates.content,
        weight: storyTemplates.weight,
      })
      .from(storyTemplates)
      .where(
        sql`"story_templates"."status" = 'ready'
        and "story_templates"."origin" not in ('chatgpt', 'duet')
        and ("story_templates"."user_id" is null or "story_templates"."user_id" <> ${userId})
        and (${lastAuthor}::uuid is null or "story_templates"."user_id" is null
             or "story_templates"."user_id" <> ${lastAuthor}::uuid)
        and not exists (
          select 1 from "storylines" "played"
          where "played"."user_id" = ${userId} and "played"."template_id" = "story_templates"."id"
        )
        and (${!fitsYou}::boolean or "story_templates"."you_pronouns" is null
             or "story_templates"."you_pronouns" = ${gendered}::text)`
      )
      .orderBy(sql`("story_templates"."origin" = 'reborn') desc, random()`)
      .limit(
        storyteller ? STORYTELLER_CANDIDATES : mainCast.length || hasPartner ? FIT_CANDIDATES : 1
      );

  // Only stories that write "you" the way this player is, or never gender
  // them (`you_pronouns`). Should that leave nothing, the whole deck rather
  // than no next story, counted in the log (ids only).
  const gendered = youGenderFor(await ownPronouns(userId));
  let rows = await deck(true);
  const fallback = !rows.length;
  if (fallback) {
    rows = await deck(false);
    if (rows.length) {
      console.log(
        JSON.stringify({
          event: 'next_story_you_fallback',
          sessionId: ended.sessionId,
          candidates: rows.length,
        })
      );
    }
  }

  if (hasPartner) rows = partnerRolesLast(rows);

  // The storyteller weighs the same deck in the same order: see
  // `src/lib/life/storyteller.ts`.
  if (storyteller) {
    const weigh = (deck: typeof rows) =>
      storytellerPick(tx, userId, ended, deck, { recasts: mainCast.length > 0, mainCast });
    // With a partner, the storyteller weighs the stories without a partner
    // role first, and the whole deck only when those give it nothing.
    const preferred = hasPartner ? rows.filter((row) => !partnerRoleIn(row)) : rows;
    let pick = preferred.length ? await weigh(preferred) : null;
    if (!pick && preferred.length < rows.length) pick = await weigh(rows);
    return pick ? { templateId: pick.templateId, pick, fallback } : null;
  }

  const plain = (id: string | null | undefined) =>
    id ? { templateId: id, pick: null, fallback } : null;
  if (!mainCast.length) return plain(rows[0]?.id);

  // Fit only reorders within the group the usual order puts first: players'
  // stories from answers (`reborn`) before everything else (seeds, reddit),
  // so a fitting seed never jumps a player's story, and seeds and reddit
  // stories are weighed together, as the usual order treats them.
  const leadIsReborn = rows[0]?.origin === 'reborn';
  // With a partner, a story without a partner role beats any with one.
  let best: { id: string; score: number; partner: boolean } | null = null;
  for (const row of rows.filter((r) => (r.origin === 'reborn') === leadIsReborn)) {
    const parsed = storyTemplateSchema.safeParse(row.content);
    const score = parsed.success ? fitScore(parsed.data, mainCast) : -1;
    const partner = hasPartner && partnerRoleIn(row);
    if (!best || (best.partner && !partner) || (best.partner === partner && score > best.score)) {
      best = { id: row.id, score, partner };
    }
  }
  return plain(best?.id);
}

/**
 * Which gendered stories a player may be offered besides the ones written
 * for anyone: `he` or `she` for a player who said so, none (null) for
 * "they" or nobody's said, so they get only stories that never gender "you".
 */
export function youGenderFor(pronouns: string | null): 'he' | 'she' | null {
  return pronouns === 'he' || pronouns === 'she' ? pronouns : null;
}

/**
 * Whether a pool story writes "you" the way this player is (`you_pronouns`
 * null, or theirs). A player's own stories (ChatGPT, a story for two) always do.
 */
export function writtenForYou(
  template: { origin: string; youPronouns: string | null },
  gendered: 'he' | 'she' | null
): boolean {
  if (template.origin === 'chatgpt' || template.origin === 'duet') return true;
  return template.youPronouns === null || template.youPronouns === gendered;
}

/** Pool stories weighed for fit with a main cast, per pick. */
const FIT_CANDIDATES = 30;
/**
 * Pool stories the storyteller weighs, per pick: more than for fit alone, so
 * a repair arc finds a role of the right kind and a light story is there after
 * a heavy one.
 */
const STORYTELLER_CANDIDATES = 60;

/**
 * How long after a reader asks ChatGPT for a story the next story waits for it
 * while it is being written, before a pool story goes ahead instead. Counted
 * from the request, not the end of the story: the reader asks from ChatGPT,
 * usually about a minute after their first story ends, and a story takes about
 * 30 s to write, up to about 75 s with a second writing. The card says "finding
 * your next story…" meanwhile (`nextStatus: preparing`).
 */
export const OWN_STORY_WAIT_MS = 90_000;

/** Whether a story this reader asked ChatGPT for is still being written. */
async function ownFromChatGPTInProgress(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: storyTemplates.id })
    .from(storyTemplates)
    .where(
      and(
        eq(storyTemplates.userId, userId),
        eq(storyTemplates.origin, 'chatgpt'),
        inArray(storyTemplates.status, ['pending', 'generating'])
      )
    )
    .limit(1);
  return row !== undefined;
}

/** Whether a story this reader asked ChatGPT for is being written and was asked for within `OWN_STORY_WAIT_MS`. */
async function ownFromChatGPTWorthWaitingFor(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: storyTemplates.id })
    .from(storyTemplates)
    .where(
      and(
        eq(storyTemplates.userId, userId),
        eq(storyTemplates.origin, 'chatgpt'),
        inArray(storyTemplates.status, ['pending', 'generating']),
        gt(storyTemplates.createdAt, new Date(Date.now() - OWN_STORY_WAIT_MS))
      )
    )
    .limit(1);
  return row !== undefined;
}

/** The status beside `nextStoryFor`'s answer for an ended session. */
export async function nextStatusFor(userId: string, next: NextStory | null): Promise<NextStatus> {
  if (next) return 'ready';
  return (await ownFromChatGPTInProgress(userId)) ? 'preparing' : 'none';
}

async function templateIfReady(tx: Executor, templateId: string) {
  const [row] = await tx
    .select({
      id: storyTemplates.id,
      origin: storyTemplates.origin,
      content: storyTemplates.content,
      teaser: storyTemplates.teaser,
      youPronouns: storyTemplates.youPronouns,
    })
    .from(storyTemplates)
    .where(and(eq(storyTemplates.id, templateId), eq(storyTemplates.status, 'ready')))
    .limit(1);
  if (!row?.content) return null;
  return {
    id: row.id,
    origin: row.origin,
    content: storyTemplateSchema.parse(row.content),
    teaser: row.teaser,
    youPronouns: row.youPronouns,
  };
}

/** Who wrote the template a storyline was copied from, if anyone. */
async function authorOf(tx: Executor, storylineId: string): Promise<string | null> {
  const [row] = await tx
    .select({ author: storyTemplates.userId })
    .from(storylines)
    .innerJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
    .where(eq(storylines.id, storylineId))
    .limit(1);
  return row?.author ?? null;
}

/**
 * The story offered after this session, or null while it is going, while the
 * reader's own story is being written (see below), or when the pool has nothing
 * for this reader.
 *
 * Chosen once and remembered on the session, so the card the reader saw and the
 * story they get are the same one. If it has left the pool since, another is
 * chosen.
 */
export async function nextStoryFor(userId: string, sessionId: string): Promise<NextStory | null> {
  return offeredAfter(userId, sessionId, { waitForOwn: true });
}

/**
 * `waitForOwn`: while a story the reader asked ChatGPT for is being written,
 * asked for within `OWN_STORY_WAIT_MS`, offer nothing (`preparing`) rather than
 * a stranger's story, which would put theirs off for a whole story. That holds
 * even when a pool story was already chosen (the app first asks while the
 * reader is still in ChatGPT, before anything is being written): it is held
 * back, not forgotten, and goes ahead if theirs isn't ready in time. Off when
 * starting, so a card the reader already saw and tapped always starts.
 */
async function offeredAfter(
  userId: string,
  sessionId: string,
  { waitForOwn }: { waitForOwn: boolean }
): Promise<NextStory | null> {
  return (await offer(userId, sessionId, { waitForOwn })).next;
}

/**
 * The next story and its status from one decision, so the two never disagree
 * (at the edge of a wait, `next` null and `nextStatus` `ready`, say).
 * `holding`: nothing is offered because something is being written that's
 * worth waiting for (their ChatGPT story, or this story recast with their
 * people), which is `preparing`.
 */
async function offer(
  userId: string,
  sessionId: string,
  { waitForOwn }: { waitForOwn: boolean }
): Promise<{ next: NextStory | null; holding: boolean }> {
  const nothing = { next: null, holding: false };
  const holding = { next: null, holding: true };
  const session = await sessions.getSession(userId, sessionId);
  if (!session.endedAt) return nothing;
  // Never after a life (the life game): its next life is dealt, never chosen.
  if (await isLifeSession(sessionId)) return nothing;

  const [row] = await db
    .select({
      next: storylineSessions.nextTemplateId,
      reason: storylineSessions.nextPickReason,
      started: storylineSessions.nextSessionId,
    })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));

  // Already gone on: what started, as it started. Never chosen again or
  // recast, so a re-read or a second tap can't name (or pay for) another story.
  if (row?.started) {
    return { next: await startedView(userId, row.started, row.reason), holding: false };
  }

  // A shelved season chosen to be taken up again (the season swap): offered
  // while it's still on the shelf, unless a story they asked ChatGPT for has
  // been written since, which goes first.
  if (row && !row.next && row.reason === 'resume') {
    const ownReady = await ownFromChatGPT(db, userId);
    if (waitForOwn && !ownReady && (await ownFromChatGPTWorthWaitingFor(userId))) return holding;
    const resume = ownReady ? null : resumable(await shelfOf(db, userId), new Date());
    if (resume) return { next: await resumeView(userId, resume.sessionId), holding: false };
    await db
      .update(storylineSessions)
      .set({ nextPickReason: null })
      .where(
        and(
          eq(storylineSessions.id, sessionId),
          isNull(storylineSessions.nextTemplateId),
          eq(storylineSessions.nextPickReason, 'resume')
        )
      );
    row.reason = null;
  }

  let template = row?.next ? await templateIfReady(db, row.next) : null;
  const theirsChosen = template?.origin === 'chatgpt' || template?.origin === 'duet';
  if (!theirsChosen) {
    const ownReady = await ownFromChatGPT(db, userId);
    // A story they asked ChatGPT for, written since the card was chosen, takes
    // its place: it's the one they're waiting for.
    if (template && ownReady) template = null;
    if (waitForOwn && !ownReady && (await ownFromChatGPTWorthWaitingFor(userId))) return holding;
  }
  const storyteller = await storytellerFor(userId);
  // A pool story chosen before it was known not to write "you" the way this
  // player is (judged since, or their pronouns changed) is chosen again,
  // unless nothing written for them is left, when it stays (the same story
  // the whole-deck fallback would give, and the card doesn't change).
  let chosenAgain: Chosen | null = null;
  if (template && !writtenForYou(template, youGenderFor(await ownPronouns(userId)))) {
    chosenAgain = await choose(
      db,
      userId,
      { sessionId, storylineId: session.storylineId },
      { storyteller }
    );
    if (chosenAgain && !('templateId' in chosenAgain && chosenAgain.fallback)) template = null;
  }
  if (!template) {
    const chosen =
      chosenAgain ??
      (await choose(db, userId, { sessionId, storylineId: session.storylineId }, { storyteller }));
    if (!chosen) return nothing;
    if ('resumeSessionId' in chosen) {
      // Remembered as the reason alone: the shelf says which season.
      await db
        .update(storylineSessions)
        .set({ nextPickReason: 'resume' })
        .where(
          and(
            eq(storylineSessions.id, sessionId),
            isNull(storylineSessions.nextTemplateId),
            isNull(storylineSessions.nextPickReason)
          )
        );
      return { next: await resumeView(userId, chosen.resumeSessionId), holding: false };
    }
    // Only over what this read saw: two reads choosing at once keep the first
    // one's pick, and ask for one recast, not two. Why it was picked goes with
    // it, in the same write.
    const [set] = await db
      .update(storylineSessions)
      .set({
        nextTemplateId: chosen.templateId,
        nextPickReason: chosen.pick?.reason ?? null,
        nextFocusPersonId: chosen.pick?.focusPersonId ?? null,
        nextAvoidPersonIds: chosen.pick?.avoidPersonIds.length ? chosen.pick.avoidPersonIds : null,
      })
      .where(
        and(
          eq(storylineSessions.id, sessionId),
          sql`${storylineSessions.nextTemplateId} is not distinct from ${row?.next ?? null}`
        )
      )
      .returning({ next: storylineSessions.nextTemplateId });
    // Ids and reason codes only (`reasonCode`): never a name or a word of the story.
    if (set && chosen.pick) {
      console.log(
        JSON.stringify({
          event: 'storyteller_picked',
          sessionId,
          templateId: chosen.templateId,
          reason: reasonCode(chosen.pick),
          avoided: chosen.pick.avoidPersonIds.length,
        })
      );
    }
    const settled =
      set?.next ??
      (
        await db
          .select({ next: storylineSessions.nextTemplateId })
          .from(storylineSessions)
          .where(eq(storylineSessions.id, sessionId))
      )[0]?.next;
    template = settled ? await templateIfReady(db, settled) : null;
    if (!template) return nothing;
  }

  // Recast with the reader's own people: asked for once, waited for on reads
  // (`preparing`) up to `RECAST_WAIT_MS`, then given up for the plain story,
  // or another story already recast for them. Never on a start: the card the
  // reader saw is the one they get. A ChatGPT story is never recast: its
  // people are matched by name when it's copied.
  let content = template.content;
  let card: RecastRow | null = null;
  if (template.origin !== 'chatgpt') {
    // A recast of this story for them that's ready, from any ending (another
    // story's swap brought it here): what the card shows, and what starts.
    // The storyteller's steer for this session, read after any pick above.
    const steer = storyteller ? await steerOf(userId, sessionId) : null;
    let shown = await readyRecast(db, userId, sessionId, template.id, steer);
    if (!shown) {
      let recast = waitForOwn
        ? await enqueueRecast(userId, sessionId, template.id)
        : await recastFor(sessionId, template.id);
      // Ready between the two reads above: it's the card.
      if (recast?.status === 'ready') shown = recast;
      else if (recast && worthWaitingFor(recast) && waitForOwn) return holding;

      // Whether this read is the first to show a card for it: the wait just ran
      // out, or the recast gave up while it was still being waited for. Only
      // then may another recast story take its place; after that the card the
      // reader has seen stays put.
      let firstCard = false;
      if (shown) {
        // Nothing to give up: the recast is the card.
      } else if (recast && (recast.status === 'pending' || recast.status === 'running')) {
        if (await expireRecast(recast.id)) {
          firstCard = true;
        } else {
          // It changed under us: ready just now (show it: no card showed the
          // plain story yet), or given up (the plain story).
          recast = await recastFor(sessionId, template.id);
          if (recast?.status === 'ready') shown = recast;
          else firstCard = true;
        }
      } else if (recast && recast.createdAt.getTime() > Date.now() - RECAST_WAIT_MS) {
        firstCard = recast.status === 'failed' || recast.status === 'skipped';
      }

      // Not for the storyteller's players: their story was picked for where
      // their life is, and another one recast for an earlier ending wasn't.
      if (!shown && firstCard && waitForOwn && template.origin !== 'duet' && !storyteller) {
        const other = await anotherReadyRecast(userId, template.id);
        const swapped = other ? await templateIfReady(db, other.templateId) : null;
        if (other && swapped) {
          const [moved] = await db
            .update(storylineSessions)
            .set({ nextTemplateId: swapped.id })
            .where(
              and(
                eq(storylineSessions.id, sessionId),
                eq(storylineSessions.nextTemplateId, template.id)
              )
            )
            .returning({ id: storylineSessions.id });
          if (moved) {
            template = swapped;
            shown = other;
          } else {
            // Another read moved the card first: offer what it chose, not the
            // story this read started from.
            const [current] = await db
              .select({ next: storylineSessions.nextTemplateId })
              .from(storylineSessions)
              .where(eq(storylineSessions.id, sessionId));
            const theirs = current?.next ? await templateIfReady(db, current.next) : null;
            if (theirs) {
              template = theirs;
              shown = await readyRecast(db, userId, sessionId, theirs.id, steer);
            }
          }
        }
      }
    }
    if (shown?.content) {
      content = shown.content;
      card = shown;
    }
  }

  const withPartner = template.origin === 'duet' ? await partnerNameFor(template.id) : null;
  return {
    holding: false,
    next: {
      templateId: template.id,
      origin: template.origin,
      title: content.title,
      hook: content.hook,
      openingLines: content.openingLines,
      fromPool: template.origin === 'reborn' || template.origin === 'reddit',
      fromChatGPT: template.origin === 'chatgpt',
      withPartner,
      teaser: storyteller
        ? chooseTeaser({
            recastTeaser: card?.teaser ?? null,
            templateTeaser: template.teaser,
            content,
            // Met: whoever it was recast with, and the other player of a story for two.
            metNames: [
              ...content.cast.filter((_, i) => card?.assignments?.[i]).map((m) => m.name),
              ...(withPartner ? [withPartner] : []),
            ],
          })
        : null,
      resumes: false,
      resumeSessionId: null,
    },
  };
}

/**
 * The next story of a session that has already gone on to it: the shelved
 * season it took up again (`resume`), or the story copied for it, from its own
 * rows (its template may have left the pool since). Null if that's gone.
 */
async function startedView(
  userId: string,
  startedSessionId: string,
  reason: PickReason | null
): Promise<NextStory | null> {
  if (reason === 'resume') return resumeView(userId, startedSessionId);
  const [row] = await db
    .select({
      title: storylines.title,
      templateId: storyTemplates.id,
      origin: storyTemplates.origin,
      content: storyTemplates.content,
      teaser: storyTemplates.teaser,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .innerJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
    .where(and(eq(storylineSessions.id, startedSessionId), eq(storylineSessions.userId, userId)));
  const parsed = row ? storyTemplateSchema.safeParse(row.content) : null;
  if (!row || !parsed?.success) return null;
  const content = parsed.data;
  const withPartner = row.origin === 'duet' ? await partnerNameFor(row.templateId) : null;
  return {
    templateId: row.templateId,
    origin: row.origin,
    title: row.title,
    hook: content.hook,
    openingLines: content.openingLines,
    fromPool: row.origin === 'reborn' || row.origin === 'reddit',
    fromChatGPT: row.origin === 'chatgpt',
    withPartner,
    teaser: (await storytellerFor(userId))
      ? chooseTeaser({
          recastTeaser: null,
          templateTeaser: row.teaser,
          content,
          metNames: withPartner ? [withPartner] : [],
        })
      : null,
    resumes: false,
    resumeSessionId: null,
  };
}

/**
 * The card for a shelved season taken up again: its title, and "previously:"
 * with the hook its last episode ended on before it was shelved (the break it
 * was shelved at, even once it has been played on). Nothing new is copied.
 */
async function resumeView(userId: string, resumeSessionId: string): Promise<NextStory> {
  const [row] = await db
    .select({
      title: storylines.title,
      origin: storyTemplates.origin,
      resumedAt: storylineSessions.resumedAt,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .leftJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
    .where(and(eq(storylineSessions.id, resumeSessionId), eq(storylineSessions.userId, userId)));
  const [hookRow] = await db
    .select({ hook: storyTurns.episodeHook })
    .from(storyTurns)
    .where(
      and(
        eq(storyTurns.sessionId, resumeSessionId),
        isNull(storyTurns.setAsideAt),
        eq(storyTurns.endsEpisode, true),
        ...(row?.resumedAt ? [lte(storyTurns.createdAt, row.resumedAt)] : [])
      )
    )
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  const origin = row?.origin ?? 'seed';
  const hook = hookRow?.hook ?? null;
  return {
    templateId: null,
    origin,
    title: row?.title ?? '',
    hook: hook ?? '',
    openingLines: [],
    fromPool: origin === 'reborn' || origin === 'reddit',
    fromChatGPT: false,
    withPartner: null,
    teaser: resumeTeaser(hook),
    resumes: true,
    resumeSessionId,
  };
}

/**
 * The next story after an ended session and its status, from one decision:
 * what every session response carries. Null and null while it's going.
 */
export async function nextStoryAndStatus(
  userId: string,
  sessionId: string
): Promise<{ next: NextStory | null; nextStatus: NextStatus }> {
  const { next, holding } = await offer(userId, sessionId, { waitForOwn: true });
  if (next) return { next, nextStatus: 'ready' };
  if (holding) return { next: null, nextStatus: 'preparing' };
  return { next: null, nextStatus: await nextStatusFor(userId, null) };
}

/**
 * Starts the next story after an ended one, and returns its session.
 *
 * Idempotent per ended session: the new session is remembered, and asking
 * again returns it, so a retried request or a second tap starts one story.
 * Free — the first beat is an ordinary `/turn`.
 *
 * `clientShowsEpisodes`: whether the app asking can show an episode break
 * (`clientShowsEpisodes(request)`, iOS build 49 and later). Every start today
 * comes from `POST /sessions/{id}/next` (the card's "begin now", the
 * countdown's autoplay, "later" from the next story's page, and a recast that
 * is ready by then), which passes it. A caller with no request (a sweep or a
 * worker) leaves it out, and the story isn't told in episodes.
 */
export async function startNextStory(
  userId: string,
  sessionId: string,
  {
    how,
    clientShowsEpisodes = false,
    clientShowsSeasonSwap = false,
  }: { how: NextStoryHow; clientShowsEpisodes?: boolean; clientShowsSeasonSwap?: boolean }
): Promise<{ sessionId: string }> {
  const session = await sessions.getSession(userId, sessionId);
  // A life (the life game) has no next story, going or ended: the next life
  // is dealt (`POST /api/v1/life/deal`).
  if (await isLifeSession(sessionId)) throw new ConflictError('A life has no next story');
  if (!session.endedAt) {
    // The season swap: allowed at an episode break that offers their own story,
    // from an app that shows it (`MIN_IOS_BUILD_FOR_SEASON_SWAP`).
    if (!clientShowsSeasonSwap) throw new ConflictError('This story has not ended');
    return startAtBreak(userId, sessionId, { how, clientShowsEpisodes });
  }

  const [offered, isAdmin] = await Promise.all([
    offeredAfter(userId, sessionId, { waitForOwn: false }),
    userReader.isAdmin(userId),
  ]);
  if (offered?.resumeSessionId) {
    return resumeShelved(userId, sessionId, offered.resumeSessionId, how);
  }
  // Off since the pick: no steer, and nothing said about it.
  const storyteller = await storytellerFor(userId);
  // A role whose name the reader already has, as the same person, is them.
  // Pool stories only: never their side of a story for two, whose roles are
  // the premise's own people on both sides (and the other player), and a
  // ChatGPT story keeps its own, stricter match.
  const sameNameIsSame = await mergesPeopleFor(userId);

  const started = await db.transaction(async (tx) => {
    // Locks the ended session, so two requests cannot both find no next session.
    const [locked] = await tx
      .select({
        nextSessionId: storylineSessions.nextSessionId,
        pick: storylineSessions.nextPickReason,
        focus: storylineSessions.nextFocusPersonId,
        avoid: storylineSessions.nextAvoidPersonIds,
      })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, sessionId))
      .for('update');
    if (locked?.nextSessionId) {
      return {
        sessionId: locked.nextSessionId,
        origin: null,
        recast: false,
        pick: null,
        episodic: false,
      };
    }

    if (!offered?.templateId) throw new NotFoundError('Next story', sessionId);
    const template = await templateIfReady(tx, offered.templateId);
    if (!template) throw new NotFoundError('Next story', sessionId);

    // The recast the card showed, if it's ready; otherwise the plain story
    // (any recast still being written was given up when the card went plain).
    // A ChatGPT story's people are matched to the reader's own by name.
    const steered =
      storyteller && locked?.pick
        ? await storedSteer(userId, { pick: locked.pick, focus: locked.focus, avoid: locked.avoid })
        : null;
    const recast =
      template.origin === 'chatgpt'
        ? null
        : await readyRecast(tx, userId, sessionId, template.id, steered);
    const reuse =
      recast?.assignments ??
      (template.origin === 'chatgpt' && (await recastsFor(userId))
        ? matchByName(template.content.cast, await matchablePeople(tx, userId))
        : undefined);
    // Told in episodes if `EPISODES` covers the reader now and their app can
    // show the break; kept on the playthrough, so neither the switch nor a
    // different app later changes it mid-way (story-phase.ts).
    const episodic = startsEpisodic(template.origin, isAdmin, { clientShowsEpisodes });
    const copied = await copyTemplate(
      tx,
      userId,
      template.id,
      recast?.content ?? template.content,
      {
        reuse,
        episodic,
        // A ChatGPT story's people are real people, matched only on a sure
        // match among those who matter (`matchByName`, above): an invented
        // extra from a pool story who shares a name is never who it means.
        reuseByName: sameNameIsSame && template.origin !== 'duet' && template.origin !== 'chatgpt',
      }
    );
    if (recast) await markRecastUsed(tx, recast.id);
    // Their side of a story for two: say which storyline and character is whose.
    if (template.origin === 'duet') {
      await linkDuetSide(tx, userId, template.id, copied.storylineId, copied.castCharacterIds);
    }
    const next = copied.sessionId;
    await tx
      .update(storylineSessions)
      .set({ nextSessionId: next })
      .where(eq(storylineSessions.id, sessionId));
    // Why the storyteller picked it, when it did and the card is still its
    // pick (a ChatGPT story written since takes its place, picked as such).
    // Unless `LIFE_SCREEN` has since stopped covering a reconnect (`pickStands`).
    const pick =
      storyteller && locked?.pick && (await pickStands(userId, locked.pick)) ? locked.pick : null;
    return { sessionId: next, origin: template.origin, recast: recast !== null, pick, episodic };
  });

  // Only when this call started it: a retry returning the same story is not a second start.
  if (started.origin) {
    await track(userId, {
      name: 'next_story_started',
      properties: {
        origin: started.origin,
        how,
        recast: started.recast,
        ...(started.pick ? { storyteller: started.pick } : {}),
        episodic: started.episodic,
        from: 'ending',
        resumed: false,
      },
    });
  }
  return { sessionId: started.sessionId };
}

// ---------------------------------------------------------------------------
// The season swap (the user's calls, 2026-12-07): the player's own story from
// ChatGPT starts at the next episode break of a pool season or their first
// story, if they take it. A pool season is shelved, never dropped, and taken up
// again after a later story ends (`resume`); a first story is replaced for good.

/** The kinds of season the swap cuts into. Never a ChatGPT season or a story for two. */
type SwapSeason = { kind: 'pool'; origin: 'seed' | 'reborn' | 'reddit' } | { kind: 'first' };

/** What the break offers: their own story, still being written (a first story only), or nothing. */
export type BreakOffer = {
  next: NextStory | null;
  nextStatus: 'ready' | 'preparing' | null;
  /**
   * Not an offer: their story takes over at this break, with no "not now",
   * and `/turn` refuses (`assertMayGoOnAtBreak`). Only in a story begun from a
   * scripted opening (`openingId`), never said as such to the app (the user's
   * call, 2026-12-07: almost every player prefers their own story).
   */
  replaces: boolean;
};

const NO_OFFER: BreakOffer = { next: null, nextStatus: null, replaces: false };

/**
 * Where a playthrough stands for the swap: the season it is (or null when the
 * swap never cuts into it), and the episode that just ended when it's at a
 * break (or null mid-episode). Never for one ended, shelved, dropped or
 * already gone on from.
 */
async function swapPosition(
  tx: Executor,
  userId: string,
  sessionId: string
): Promise<{ season: SwapSeason; breakEpisode: number | null; replyPending: boolean } | null> {
  const [row] = await tx
    .select({
      episodic: storylineSessions.episodic,
      endedAt: storylineSessions.endedAt,
      shelvedAt: storylineSessions.shelvedAt,
      droppedAt: storylineSessions.droppedAt,
      resumedAt: storylineSessions.resumedAt,
      nextSessionId: storylineSessions.nextSessionId,
      replyDueAt: storylineSessions.replyDueAt,
      replyDueKind: storylineSessions.replyDueKind,
      openingId: storylines.openingId,
      origin: storyTemplates.origin,
    })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .leftJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
    .where(and(eq(storylineSessions.id, sessionId), eq(storylineSessions.userId, userId)));
  if (!row || !row.episodic) return null;
  if (row.endedAt || row.shelvedAt || row.droppedAt || row.nextSessionId) return null;
  const season: SwapSeason | null =
    row.openingId !== null
      ? { kind: 'first' }
      : row.origin === 'seed' || row.origin === 'reborn' || row.origin === 'reddit'
        ? { kind: 'pool', origin: row.origin }
        : null;
  if (!season) return null;
  const [latest] = await tx
    .select({
      episode: storyTurns.episode,
      endsEpisode: storyTurns.endsEpisode,
      episodeHook: storyTurns.episodeHook,
      isEnding: storyTurns.isEnding,
      selectedChoiceId: storyTurns.selectedChoiceId,
      respondedAt: storyTurns.respondedAt,
    })
    .from(storyTurns)
    .where(and(eq(storyTurns.sessionId, sessionId), isNull(storyTurns.setAsideAt)))
    .orderBy(desc(storyTurns.turnOrder))
    .limit(1);
  // The break as the app reads it, but whatever is owed: a reply pending is
  // kept on the shelf for when the season is taken up again.
  const atBreak = episodeBreakView(latest, null, row.resumedAt);
  // A morning text isn't a reply owed: it's dropped when they go on (morning-text.ts).
  return {
    season,
    breakEpisode: atBreak?.number ?? null,
    replyPending: row.replyDueAt !== null && row.replyDueKind !== MORNING_KIND,
  };
}

/**
 * The player's own story offered at this playthrough's episode break, or
 * nothing. Only a story written from ChatGPT and ready, never a story for two
 * (which starts at a season's end); while one from the onboarding ask is still
 * being written (within `OWN_STORY_WAIT_MS`), a first story's break says
 * `preparing`. The pick is remembered on the session as `chatgpt`.
 */
export async function breakOfferFor(userId: string, sessionId: string): Promise<BreakOffer> {
  const position = await swapPosition(db, userId, sessionId);
  if (!position || position.breakEpisode === null) return NO_OFFER;
  const replaces = position.season.kind === 'first';
  const ownId = await ownChatGPTReady(db, userId);
  if (!ownId) {
    return replaces && (await ownFromChatGPTWorthWaitingFor(userId))
      ? { next: null, nextStatus: 'preparing', replaces }
      : NO_OFFER;
  }
  const template = await templateIfReady(db, ownId);
  if (!template) return NO_OFFER;
  await db
    .update(storylineSessions)
    .set({
      nextTemplateId: template.id,
      nextPickReason: 'chatgpt',
      nextFocusPersonId: null,
      nextAvoidPersonIds: null,
    })
    .where(
      and(
        eq(storylineSessions.id, sessionId),
        sql`${storylineSessions.nextTemplateId} is distinct from ${template.id}`
      )
    );
  const storyteller = await storytellerFor(userId);
  return {
    nextStatus: 'ready',
    replaces,
    next: {
      templateId: template.id,
      origin: 'chatgpt',
      title: template.content.title,
      hook: template.content.hook,
      openingLines: template.content.openingLines,
      fromPool: false,
      fromChatGPT: true,
      withPartner: null,
      teaser: storyteller
        ? chooseTeaser({
            recastTeaser: null,
            templateTeaser: template.teaser,
            content: template.content,
            metNames: [],
          })
        : null,
      resumes: false,
      resumeSessionId: null,
    },
  };
}

/**
 * Whether the player's own story is waiting at this playthrough's episode
 * break (ready, or for a first story still being written): a morning text
 * (morning-text.ts) is never set or written there, so it never takes the
 * break from them. Reads only, unlike `breakOfferFor`.
 */
export async function ownStoryWaitsAtBreak(userId: string, sessionId: string): Promise<boolean> {
  const position = await swapPosition(db, userId, sessionId);
  if (!position || position.breakEpisode === null) return false;
  if (await ownChatGPTReady(db, userId)) return true;
  return position.season.kind === 'first' && (await ownFromChatGPTWorthWaitingFor(userId));
}

/**
 * `POST .../turn` at a break where their story takes over (`replaces`):
 * 409 `NEXT_STORY_READY`, with `Retry-After: 2` while it's still being written
 * (within `OWN_STORY_WAIT_MS` of asking; after that, or with nothing coming,
 * the story goes on as usual). Only for an app that shows the swap.
 */
export async function assertMayGoOnAtBreak(userId: string, sessionId: string): Promise<void> {
  // A reply owed comes first: `/turn` answers it (or 409 REPLY_PENDING) as before.
  // Not a morning text: it never takes the break from their own story.
  const [owed] = await db
    .select({ due: storylineSessions.replyDueAt, kind: storylineSessions.replyDueKind })
    .from(storylineSessions)
    .where(eq(storylineSessions.id, sessionId));
  if (owed?.due && owed.kind !== MORNING_KIND) return;
  const offer = await breakOfferFor(userId, sessionId);
  if (!offer.replaces) return;
  if (offer.next) throw new NextStoryReadyError();
  if (offer.nextStatus === 'preparing') throw new NextStoryReadyError(2);
}

/**
 * Whether the player is mid-episode in a season their own story would cut
 * into at the next break: what the `story_ready` notification says.
 */
export async function midSeasonForSwap(userId: string, sessionId: string): Promise<boolean> {
  const position = await swapPosition(db, userId, sessionId);
  return position !== null && position.breakEpisode === null;
}

/**
 * Takes the player's own story at an episode break: a pool season is shelved,
 * a first story replaced for good, and the story is copied as any next story
 * is (its first beat free). One locked transaction; idempotent, so a retry or
 * a second tap returns the same story. 409 anywhere else.
 */
async function startAtBreak(
  userId: string,
  sessionId: string,
  { how, clientShowsEpisodes }: { how: NextStoryHow; clientShowsEpisodes: boolean }
): Promise<{ sessionId: string }> {
  // Gone on already: the same story again.
  const [already] = await db
    .select({ next: storylineSessions.nextSessionId })
    .from(storylineSessions)
    .where(and(eq(storylineSessions.id, sessionId), eq(storylineSessions.userId, userId)));
  if (already?.next) return { sessionId: already.next };

  const offer = await breakOfferFor(userId, sessionId);
  if (!offer.next?.templateId) {
    throw new ConflictError('This story has not ended, and nothing is offered at this point');
  }
  const templateId = offer.next.templateId;
  const isAdmin = await userReader.isAdmin(userId);

  const started = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        nextSessionId: storylineSessions.nextSessionId,
        storylineId: storylineSessions.storylineId,
      })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, sessionId))
      .for('update');
    if (locked?.nextSessionId) return { sessionId: locked.nextSessionId, swap: null };
    // Read again under the lock: still at that break, and still a season the swap cuts into.
    const position = await swapPosition(tx, userId, sessionId);
    if (!position || position.breakEpisode === null) {
      throw new ConflictError('This story has not ended, and nothing is offered at this point');
    }
    const template = await templateIfReady(tx, templateId);
    if (!template) throw new NotFoundError('Next story', sessionId);
    const reuse = (await recastsFor(userId))
      ? matchByName(template.content.cast, await matchablePeople(tx, userId))
      : undefined;
    const episodic = startsEpisodic('chatgpt', isAdmin, { clientShowsEpisodes });
    const copied = await copyTemplate(tx, userId, template.id, template.content, {
      reuse,
      episodic,
    });
    const now = new Date();
    await tx
      .update(storylineSessions)
      .set(
        position.season.kind === 'pool'
          ? {
              nextSessionId: copied.sessionId,
              shelvedAt: now,
              shelvedEpisode: position.breakEpisode,
            }
          : { nextSessionId: copied.sessionId, droppedAt: now }
      )
      .where(eq(storylineSessions.id, sessionId));
    // A morning text set on it is dropped: they came back, and went on to
    // their own story (morning-text.ts). A real pause's reply stays on the shelf.
    await sessionWriter.dropMorningText(tx, sessionId);
    // A first story replaced for good takes what it said about the reader
    // with it; and, when it's the only story they've played, the facts no
    // story was recorded for (from before facts said which story set them).
    // Never for an account a guest's first story merged into: its own facts
    // from before may be from real life.
    if (position.season.kind === 'first' && locked) {
      const [other] = await tx
        .select({ id: storylineSessions.id })
        .from(storylineSessions)
        .where(
          and(
            eq(storylineSessions.userId, userId),
            ne(storylineSessions.id, sessionId),
            ne(storylineSessions.id, copied.sessionId)
          )
        )
        .limit(1);
      await forgetCanonFrom(tx, userId, locked.storylineId, { orUnknown: !other });
    }
    // At most `MAX_SHELVED` on the shelf: shelving another drops the oldest.
    if (position.season.kind === 'pool') {
      const drop = shelfOverflow(await shelfOf(tx, userId));
      if (drop.length) {
        await tx
          .update(storylineSessions)
          .set({ shelvedAt: null, droppedAt: now })
          .where(and(eq(storylineSessions.userId, userId), inArray(storylineSessions.id, drop)));
      }
    }
    return { sessionId: copied.sessionId, swap: { ...position, episodic } };
  });

  if (started.swap) {
    const { season, breakEpisode, replyPending, episodic } = started.swap;
    const episode = breakEpisode ?? 0;
    await track(
      userId,
      season.kind === 'pool'
        ? {
            name: 'season_shelved',
            properties: { episode, origin: season.origin, reply_pending: replyPending },
          }
        : { name: 'season_replaced', properties: { episode } }
    );
    await track(userId, {
      name: 'next_story_started',
      properties: {
        origin: 'chatgpt',
        how,
        recast: false,
        episodic,
        from: 'episode_break',
        resumed: false,
      },
    });
  }
  return { sessionId: started.sessionId };
}

/**
 * Takes a shelved season up again after a story ended: the ended session goes
 * on to it, it leaves the shelf, and it's the player's current story again.
 * Nothing is copied. Its next beat is the next episode's first, free
 * (turns.service.ts); a reply still owed is that beat (pauses.ts).
 */
async function resumeShelved(
  userId: string,
  sessionId: string,
  resumeSessionId: string,
  how: NextStoryHow
): Promise<{ sessionId: string }> {
  const started = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ nextSessionId: storylineSessions.nextSessionId })
      .from(storylineSessions)
      .where(eq(storylineSessions.id, sessionId))
      .for('update');
    if (locked?.nextSessionId) return { sessionId: locked.nextSessionId, resumed: null };
    const [shelved] = await tx
      .select({
        shelvedAt: storylineSessions.shelvedAt,
        episode: storylineSessions.shelvedEpisode,
        origin: storyTemplates.origin,
      })
      .from(storylineSessions)
      .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
      .leftJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
      .where(
        and(
          eq(storylineSessions.id, resumeSessionId),
          eq(storylineSessions.userId, userId),
          isNotNull(storylineSessions.shelvedAt),
          isNull(storylineSessions.droppedAt)
        )
      )
      .for('update', { of: storylineSessions });
    if (!shelved?.shelvedAt) throw new NotFoundError('Next story', sessionId);
    const now = new Date();
    // Off the shelf, and what it chose at its break forgotten: it has been played.
    await tx
      .update(storylineSessions)
      .set({
        shelvedAt: null,
        resumedAt: now,
        lastActiveAt: now,
        nextTemplateId: null,
        nextPickReason: null,
        nextFocusPersonId: null,
        nextAvoidPersonIds: null,
        nextSessionId: null,
      })
      .where(eq(storylineSessions.id, resumeSessionId));
    await tx
      .update(storylineSessions)
      .set({ nextSessionId: resumeSessionId })
      .where(eq(storylineSessions.id, sessionId));
    return {
      sessionId: resumeSessionId,
      resumed: {
        shelvedAt: shelved.shelvedAt,
        episode: shelved.episode ?? 0,
        origin: shelved.origin ?? 'seed',
        now,
      },
    };
  });
  if (started.resumed) {
    const { shelvedAt, episode, origin, now } = started.resumed;
    await track(userId, {
      name: 'season_resumed',
      properties: { episodes_done: episode, days_shelved: daysShelvedBucket(shelvedAt, now) },
    });
    await track(userId, {
      name: 'next_story_started',
      properties: { origin, how, recast: false, episodic: true, from: 'ending', resumed: true },
    });
  }
  return { sessionId: started.sessionId };
}

/**
 * Copies a template into the reader's own rows and opens a playthrough on it.
 *
 * The same write the scripted onboarding story makes (`writeStory`), from the
 * template instead of a script: new persons for the cast, the reader's self as
 * protagonist, the opening as `extracted` beats everyone takes part in (so the
 * whole cast is someone the reader has met), and a session on the last of them.
 * No first turn: that is the reader's first `/turn`.
 */
export async function instantiateTemplate(
  tx: Executor,
  userId: string,
  templateId: string,
  template: StoryTemplate,
  options: CopyOptions = {}
): Promise<string> {
  return (await copyTemplate(tx, userId, templateId, template, options)).sessionId;
}

/**
 * How a copy treats people the reader already has: `reuse`, by role, the
 * persons who take each one (a recast, a ChatGPT story's match); `reuseByName`,
 * anyone surely the same person by name. `episodic`: told in episodes.
 */
type CopyOptions = { reuse?: (string | null)[]; episodic?: boolean; reuseByName?: boolean };

/** `instantiateTemplate`, also saying what it made: the storyline, and the cast's characters in order. */
async function copyTemplate(
  tx: Executor,
  userId: string,
  templateId: string,
  template: StoryTemplate,
  { reuse, episodic = false, reuseByName = false }: CopyOptions = {}
): Promise<{ sessionId: string; storylineId: string; castCharacterIds: string[] }> {
  const self = await ensureSelfPerson(tx, userId);

  const [storyline] = await tx
    .insert(storylines)
    .values({
      userId,
      title: template.title,
      sourceSurface: 'imessage',
      setting: template.setting,
      tone: template.tone,
      status: 'ready',
      templateId,
    })
    .returning({ id: storylines.id });

  const [protagonist] = await tx
    .insert(characters)
    .values({ storylineId: storyline.id, personId: self.id, role: 'protagonist', ...template.self })
    .returning({ id: characters.id });

  const castIds: string[] = [];
  // Someone the reader already knows (a recast role, a ChatGPT story's Maya
  // who is their Maya) is the same person, so how they feel, what they know
  // and their place in the cast carry over. Only the reader's own persons, and
  // never the reader: tenancy (invariants.md §3) holds whatever `reuse` says.
  const reusable = new Set(
    (reuse ?? []).length
      ? (
          await tx
            .select({ id: persons.id })
            .from(persons)
            .where(
              and(
                eq(persons.userId, userId),
                eq(persons.isSelf, false),
                inArray(
                  persons.id,
                  (reuse ?? []).filter((id): id is string => !!id)
                )
              )
            )
        ).map((p) => p.id)
      : []
  );
  const used = new Set<string>();
  // Anyone else of the same name who is surely the same person (a pool
  // story's Nessa, their best friend, when they already have Nessa, their
  // best friend) is them too, rather than a second Nessa
  // (`merge-people.service.ts`). Never someone a recast or a match already
  // gave a role in this story.
  const reserved = new Set([...reusable].filter((id) => reuse?.includes(id)));
  // Never a ChatGPT story's real person for a role a pool story made up.
  const byName = reuseByName
    ? (await reusablePeople(tx, userId)).filter((p) => !p.fromChatGPT)
    : [];

  for (const [i, member] of template.cast.entries()) {
    const known = reuse?.[i];
    const sameName =
      known && reusable.has(known) && !used.has(known)
        ? null
        : findReusable(
            member,
            byName.filter((p) => !used.has(p.personId) && !reserved.has(p.personId))
          );
    const person =
      known && reusable.has(known) && !used.has(known)
        ? { id: known }
        : sameName
          ? { id: sameName }
          : (
              await tx
                .insert(persons)
                .values({
                  userId,
                  name: member.name,
                  pronouns: member.pronouns,
                  ...(member.texting ? { voiceProfile: { texting: member.texting } } : {}),
                })
                .returning({ id: persons.id })
            )[0];
    used.add(person.id);
    // Someone the reader already knows texts the way they always have: the
    // story's profile only fills one they don't have yet (`fillTexting`).
    if (member.texting && (known || sameName)) await fillTexting(tx, person.id, member.texting);

    // A known person keeps what they already are to the reader; one found by
    // name is now what this story makes them, the newest (last story's
    // partner is this one's ex), when the role says a different kind; the
    // same kind keeps its fuller wording ("your older sister who moved away").
    const [pa, pb] = [self.id, person.id].sort();
    await tx
      .insert(personRelationships)
      .values({
        userId,
        personAId: pa,
        personBId: pb,
        relationshipType: member.relationshipType,
      })
      .onConflictDoNothing();
    if (sameName && relationshipKey(member.relationshipType) !== null) {
      const [held] = await tx
        .select({ id: personRelationships.id, type: personRelationships.relationshipType })
        .from(personRelationships)
        .where(and(eq(personRelationships.personAId, pa), eq(personRelationships.personBId, pb)));
      if (held && relationshipKey(held.type) !== relationshipKey(member.relationshipType)) {
        await tx
          .update(personRelationships)
          .set({ relationshipType: member.relationshipType, updatedAt: sql`now()` })
          .where(eq(personRelationships.id, held.id));
      }
    }

    const [character] = await tx
      .insert(characters)
      .values({
        storylineId: storyline.id,
        personId: person.id,
        role: member.role,
        description: member.description,
        want: member.want,
        avoids: member.avoids,
        voiceProfileOverride: member.voiceTone ? { tone: member.voiceTone } : undefined,
      })
      .returning({ id: characters.id });
    castIds.push(character.id);

    const [ca, cb] = [protagonist.id, character.id].sort();
    await tx.insert(characterRelationships).values({
      storylineId: storyline.id,
      characterAId: ca,
      characterBId: cb,
      baselineDynamic: {
        ...(member.closeness ? { closeness: member.closeness } : {}),
        ...(member.tension ? { tension: member.tension } : {}),
      },
    });
  }

  let last: { id: string; narrativeOrder: number } | undefined;
  for (const [i, beat] of template.opening.entries()) {
    const [event] = await tx
      .insert(events)
      .values({
        storylineId: storyline.id,
        narrativeOrder: (i + 1) * 1000,
        origin: 'extracted',
        title: beat.title,
        description: beat.description,
        engagementScore: beat.engagementScore,
      })
      .returning({ id: events.id, narrativeOrder: events.narrativeOrder });
    await tx
      .insert(eventParticipants)
      .values(
        [protagonist.id, ...castIds].map((characterId) => ({ eventId: event.id, characterId }))
      );
    last = event;
  }
  // The schema requires two opening beats, so this is unreachable.
  if (!last) throw new ConflictError('A pool story has no opening');

  if (template.background.length) {
    await tx.insert(contextEntries).values(
      template.background.map((content) => ({
        storylineId: storyline.id,
        content,
        source: 'inferred' as const,
      }))
    );
  }

  const session = await sessionWriter.insertSession(tx, userId, storyline.id, last.id, {
    episodic,
  });
  await sessionWriter.raisePlayheadTo(tx, session.id, last.narrativeOrder);
  return { sessionId: session.id, storylineId: storyline.id, castCharacterIds: castIds };
}
