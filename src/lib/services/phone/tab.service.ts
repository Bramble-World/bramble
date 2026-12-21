import type { Reading } from '../life/reading';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  eventParticipants,
  events,
  persons,
  plans,
  storylineSessions,
  storylines,
  storyTurns,
  turnChoices,
  turnSurfaces,
} from '@/db/schema/tables';
import { firstName, names, unmetNames } from '@/lib/life/shown';
import { phoneAppsCovers } from '@/lib/phone/rollout';
import { readLifeSheet } from '@/lib/life/deal/sheet';
import { tabLedger, type TabBeat, type TabEntry, type TabOutcome } from '@/lib/phone/tab/ledger';
import { dateLabelOf } from '@/lib/life/clock';
import { readOutcome } from '@/lib/life/play';
import { entryCategory, type TabCategory } from '@/lib/phone/tab/category';
import { BANK_TYPE } from '@/lib/surfaces/bank.surface';
import {
  resolveSurfaces,
  surfacePersonIds,
  type ResolvedBankTransaction,
  type SurfacePerson,
} from '@/lib/surfaces';
import type { PublicUser } from '../users/users.types';

/**
 * tab, the phone's bank (`GET /api/v1/me/phone/tab`): the player's balance and
 * every transaction, across every story; or, while they are living a dealt
 * life, that life's own account (`tabAccount`). Read-only, and worked out from the
 * story itself (`src/lib/phone/tab/ledger.ts`): the `bank_transaction`
 * surfaces on the player's beats, and the act of the choice they picked on
 * each. Nothing about money is stored twice.
 *
 * - Only the player's own sessions, so a story for two is only ever their
 *   own side, and a deleted story (or the whole account) takes its money with
 *   it, through the cascades every beat already has.
 * - Only people the player has met: everyone tab names was met when the beat
 *   was written, and a transaction whose words name someone they haven't met
 *   yet in that story is left out of the activity (its money still counts).
 * - A guest, or a player `PHONE_APPS` doesn't cover, has no tab.
 */

/**
 * The bank beats a read takes: the oldest, as the balance is folded from the
 * start. Far above anyone's real count.
 */
const MAX_BEATS = 5000;
/** The newest transactions the activity returns. */
export const MAX_TAB_ACTIVITY = 200;

/** The plan in soon a ticket is for, as tab shows it. */
export type TabPlan = { id: string; title: string; date: string };

export type TabHistory = {
  /** Null when the player has no phone. */
  balanceCents: number | null;
  /** Newest first, each ticket with its plan, or null. */
  activity: Array<
    Omit<TabEntry, 'category'> & { plan: TabPlan | null; lifeDate?: string; category?: TabCategory }
  >;
  truncated: boolean;
  /**
   * A life's account only (the life game): whether it is below $0. Absent for
   * the story game's account, which never is.
   */
  overdrawn?: boolean;
};

function hasPhone(user: PublicUser): boolean {
  return !user.isGuest && phoneAppsCovers(user.role === 'admin');
}

/** The balance and the newest activity. Empty for a guest or a player not covered. */
export async function tabHistory(user: PublicUser, reading: Reading = {}): Promise<TabHistory> {
  if (!hasPhone(user)) return { balanceCents: null, activity: [], truncated: false };
  // A client that doesn't play lives is shown the stories' money, never the
  // life's account (its opening balance and what was spent in it).
  const account: TabAccount =
    reading.lives === false ? { lifeStorylineId: null } : await tabAccount(user.id);
  const beats = await tabBeats(user.id, account);
  const outcomes = await tabOutcomes(user.id, account);
  const { balanceCents, entries } = tabLedger(beats, {
    ...account,
    outcomes,
    overdraft: account.lifeStorylineId !== null,
  });
  // In a life, every entry is on the life's own date (its beat's), never the
  // real day it was played.
  const lifeDates = account.lifeStorylineId ? await lifeDatesOf(entries) : null;
  const unmet = await unmetBySession(user.id, beats);
  const shown = entries.filter((entry) => namesNoOneUnmet(entry, unmet)).reverse();
  const activity = shown.slice(0, MAX_TAB_ACTIVITY);
  const linked = await plansById(user.id, activity);
  return {
    balanceCents,
    activity: activity.map((entry) => ({
      ...entry,
      plan: entry.planId ? (linked.get(entry.planId) ?? null) : null,
      ...(lifeDates?.has(entry.turnId) ? { lifeDate: lifeDates.get(entry.turnId)! } : {}),
      // A life's account only: what kind of money it was (`tab/category.ts`).
      category: account.lifeStorylineId ? entryCategory(entry) : undefined,
    })),
    truncated: shown.length > MAX_TAB_ACTIVITY,
    ...(account.lifeStorylineId ? { overdrawn: balanceCents < 0 } : {}),
  };
}

/** The life's date of each entry's beat. */
async function lifeDatesOf(entries: readonly TabEntry[]): Promise<Map<string, string>> {
  const ids = [...new Set(entries.map((entry) => entry.turnId))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: storyTurns.id, date: storyTurns.lifeDate })
    .from(storyTurns)
    .where(inArray(storyTurns.id, ids));
  return new Map(rows.flatMap((row) => (row.date ? [[row.id, row.date] as const] : [])));
}

/**
 * What a life's outcomes did to its bank (`story_turns.outcome.moneyCents`,
 * written once with the outcome by `moneyMove`). None for the story game's
 * account.
 */
async function tabOutcomes(userId: string, account: TabAccount): Promise<TabOutcome[]> {
  if (!account.lifeStorylineId) return [];
  const rows = await db
    .select({
      turnId: storyTurns.id,
      sessionId: storylineSessions.id,
      storylineId: storylineSessions.storylineId,
      turnOrder: storyTurns.turnOrder,
      answeredAt: storyTurns.respondedAt,
      writtenAt: storyTurns.createdAt,
      lifeDate: storyTurns.lifeDate,
      outcome: storyTurns.outcome,
    })
    .from(storyTurns)
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        eq(storylineSessions.storylineId, account.lifeStorylineId),
        isNotNull(storyTurns.outcome),
        isNull(storyTurns.setAsideAt)
      )
    )
    .orderBy(asc(storyTurns.turnOrder))
    .limit(MAX_BEATS);
  return rows.flatMap((row) => {
    const outcome = readOutcome(row.outcome);
    if (!outcome || !outcome.moneyCents) return [];
    return [
      {
        turnId: row.turnId,
        sessionId: row.sessionId,
        storylineId: row.storylineId,
        turnOrder: row.turnOrder,
        at: new Date(row.answeredAt ?? row.writtenAt),
        cents: outcome.moneyCents,
        category: outcome.moneyCategory,
        reason: outcome.bars.find((bar) => bar.bar === 'money')?.reason ?? null,
        cleared: outcome.debtCleared,
        dateLabel: row.lifeDate ? dateLabelOf(row.lifeDate) : null,
      },
    ];
  });
}

/**
 * The plans tickets are linked to (`planId`, src/lib/phone/tab/tickets.ts):
 * the player's own, and only ones the calendar lists. One deleted (with its
 * story), or an invite said no to, isn't here, so its ticket shows none.
 */
async function plansById(
  userId: string,
  entries: readonly TabEntry[]
): Promise<Map<string, TabPlan>> {
  const ids = [...new Set(entries.flatMap((e) => (e.planId ? [e.planId] : [])))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: plans.id, title: plans.title, date: plans.localDate })
    .from(plans)
    .where(and(eq(plans.userId, userId), inArray(plans.id, ids), ne(plans.status, 'declined')));
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * The balance the next beat is written against (`generateTurn`, for a writer
 * that offers tab). Whoever is asking already has the phone.
 */
export async function tabBalanceCents(userId: string): Promise<number> {
  const account = await tabAccount(userId);
  return tabLedger(await tabBeats(userId, account), {
    ...account,
    outcomes: await tabOutcomes(userId, account),
    overdraft: account.lifeStorylineId !== null,
  }).balanceCents;
}

/**
 * Which account tab is showing. While the player is living a dealt life (the
 * life game) it is that life's own: only its beats, opening at what its sheet
 * dealt. Otherwise the story game's: every beat that isn't a life's, opening
 * at the ledger's usual balance. So a new life starts its bank again, a life
 * never spends the story game's money, and nothing is stored or reset: the
 * ledger is still only the beats, read one way.
 */
type TabAccount = { lifeStorylineId: string | null; openingCents?: number };

async function tabAccount(userId: string): Promise<TabAccount> {
  const [life] = await db
    .select({ storylineId: storylines.id, sheet: storylines.lifeSheet })
    .from(storylineSessions)
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        isNotNull(storylines.lifeSheet),
        isNull(storylineSessions.endedAt),
        isNull(storylineSessions.droppedAt)
      )
    )
    .orderBy(desc(storylineSessions.createdAt))
    .limit(1);
  const sheet = life ? readLifeSheet(life.sheet) : null;
  if (!life || !sheet) return { lifeStorylineId: null };
  return { lifeStorylineId: life.storylineId, openingCents: sheet.startingBalanceCents };
}

/** Whether none of an entry's words name someone unmet in its story (its own person is met). */
function namesNoOneUnmet(entry: TabEntry, unmetIn: ReadonlyMap<string, readonly string[]>) {
  const own = entry.person ? firstName(entry.person.name).toLowerCase() : null;
  const unmet = (unmetIn.get(entry.sessionId) ?? []).filter((n) => n.toLowerCase() !== own);
  const words = [entry.note, entry.merchant, entry.what, entry.eventLabel].filter(
    (w): w is string => w !== null
  );
  return !words.some((text) => unmet.some((name) => names(text, name)));
}

/** The player's bank surfaces, oldest first, with what was picked on each beat. */
async function tabBeats(userId: string, account: TabAccount): Promise<TabBeat[]> {
  const rows = await db
    .select({
      surfaceId: turnSurfaces.id,
      position: turnSurfaces.position,
      turnId: storyTurns.id,
      sessionId: storylineSessions.id,
      storylineId: storylineSessions.storylineId,
      turnOrder: storyTurns.turnOrder,
      writtenAt: storyTurns.createdAt,
      answeredAt: storyTurns.respondedAt,
      pickedAct: turnChoices.act,
      type: turnSurfaces.type,
      version: turnSurfaces.version,
      payload: turnSurfaces.payload,
    })
    .from(turnSurfaces)
    .innerJoin(storyTurns, eq(storyTurns.id, turnSurfaces.turnId))
    .innerJoin(storylineSessions, eq(storylineSessions.id, storyTurns.sessionId))
    .innerJoin(storylines, eq(storylines.id, storylineSessions.storylineId))
    .leftJoin(turnChoices, eq(turnChoices.id, storyTurns.selectedChoiceId))
    .where(
      and(
        eq(storylineSessions.userId, userId),
        eq(turnSurfaces.type, BANK_TYPE),
        isNull(storyTurns.setAsideAt),
        account.lifeStorylineId
          ? eq(storylines.id, account.lifeStorylineId)
          : isNull(storylines.lifeSheet)
      )
    )
    .orderBy(asc(storyTurns.createdAt), asc(storyTurns.turnOrder), asc(turnSurfaces.position))
    .limit(MAX_BEATS);

  // People are looked up among the player's own only.
  const ids = surfacePersonIds(rows);
  const people = new Map<string, SurfacePerson>();
  if (ids.length) {
    const found = await db
      .select({ id: persons.id, name: persons.name, isSelf: persons.isSelf })
      .from(persons)
      .where(and(eq(persons.userId, userId), inArray(persons.id, ids)));
    for (const person of found) people.set(person.id, person);
  }

  return rows.flatMap((row) => {
    // A row this build can't read, or whose person is gone, is skipped, money
    // and all. A person is deleted only with every story they're in
    // (`chatgpt.service.ts`), so in practice this is the story going.
    const [surface] = resolveSurfaces([row], people);
    if (surface?.type !== BANK_TYPE) return [];
    return [
      {
        surfaceId: row.surfaceId,
        position: row.position,
        turnId: row.turnId,
        sessionId: row.sessionId,
        storylineId: row.storylineId,
        turnOrder: row.turnOrder,
        writtenAt: new Date(row.writtenAt),
        answeredAt: row.answeredAt ? new Date(row.answeredAt) : null,
        pickedAct: row.pickedAct,
        surface: surface as ResolvedBankTransaction,
      },
    ];
  });
}

/**
 * Per session, the first names of people in its story the player hasn't met
 * by where they are in it (`unmetNames`), from the timeline alone, as the DM
 * app reads them (`dms.service.ts`).
 */
async function unmetBySession(
  userId: string,
  beats: readonly TabBeat[]
): Promise<Map<string, string[]>> {
  const sessionIds = [...new Set(beats.map((b) => b.sessionId))];
  if (sessionIds.length === 0) return new Map();
  const storylineIds = [...new Set(beats.map((b) => b.storylineId))];

  const [cast, metRows] = await Promise.all([
    db
      .select({
        storylineId: characters.storylineId,
        characterId: characters.id,
        name: persons.name,
        isSelf: persons.isSelf,
      })
      .from(characters)
      .innerJoin(persons, eq(persons.id, characters.personId))
      .where(and(inArray(characters.storylineId, storylineIds), eq(persons.userId, userId))),
    db
      .selectDistinct({
        sessionId: storylineSessions.id,
        characterId: eventParticipants.characterId,
      })
      .from(storylineSessions)
      .innerJoin(
        events,
        and(
          eq(events.storylineId, storylineSessions.storylineId),
          lte(events.narrativeOrder, storylineSessions.playheadOrder)
        )
      )
      .innerJoin(eventParticipants, eq(eventParticipants.eventId, events.id))
      .where(and(inArray(storylineSessions.id, sessionIds), eq(storylineSessions.userId, userId)))
      .orderBy(asc(storylineSessions.id)),
  ]);

  const unmet = new Map<string, string[]>();
  for (const sessionId of sessionIds) {
    const storylineId = beats.find((b) => b.sessionId === sessionId)!.storylineId;
    const everyone = cast.filter((c) => c.storylineId === storylineId);
    const metIds = new Set(
      metRows.filter((r) => r.sessionId === sessionId).map((r) => r.characterId)
    );
    const met = everyone.filter((c) => c.isSelf || metIds.has(c.characterId));
    unmet.set(sessionId, unmetNames(everyone, met));
  }
  return unmet;
}
