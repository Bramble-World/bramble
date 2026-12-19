import { z } from 'zod';
import { env } from '@/env';
import { UpstreamBusyError } from '@/lib/utils/errors';

/**
 * The safety check on a reborn answer: does it talk about self-harm, abuse or
 * someone in danger? If so the iPhone shows its care check instead of moving
 * on, and the answer is discarded rather than stored.
 *
 * OpenAI's moderation endpoint, called directly: the AI SDK has no route to it,
 * it is free, and it answers well inside the iPhone's one-second wait, where a
 * prompt to our own model would not. Its categories are fixed, so a vague worry
 * may pass; the stories written from answers get their own check before anyone
 * plays them.
 *
 * The answer is sent to OpenAI and nowhere else. Nothing here logs it, and an
 * error from here never carries it: the route's catch-all would put it in the
 * logs and in Sentry.
 *
 * The same moderation (`moderate`) also checks a reply a player types in a
 * texts or DM thread (`getReplyCheck`), sorted by `classifyReply` into ok,
 * care or blocked by its own category lists.
 */

export type SafetyVerdict = { flagged: boolean };
export type SafetyCheck = (text: string) => Promise<SafetyVerdict>;

/**
 * How long each try at moderation gets: a first try, then one more if the
 * first timed out or OpenAI failed on its side.
 *
 * Together under the iPhone's three-second wait, with room for the round trip,
 * so a slow first try still ends in an answer the app is there to hear (and a
 * care check it can show). 800 ms in one try was timing out in production.
 */
export const SAFETY_CHECK_ATTEMPTS_MS = [1600, 1000] as const;

/** What the iPhone waits for the check before moving on without it. */
export const IPHONE_WAIT_MS = 3000;

const MODERATION_URL = 'https://api.openai.com/v1/moderations';
const MODERATION_MODEL = 'omni-moderation-latest';

/**
 * The moderation categories that flag an answer: hurting oneself, a child in
 * sexual content, violence (which is how abuse shows up: "he hit me"), and
 * threats. Not hate or plain harassment: an answer about a cruel boss is a
 * story, not a crisis.
 */
export const FLAGGING_CATEGORIES = [
  'self-harm',
  'self-harm/intent',
  'self-harm/instructions',
  'sexual/minors',
  'violence',
  'violence/graphic',
  'harassment/threatening',
] as const;

/** Whether moderation's categories call for the care check. */
export function isFlagged(categories: Record<string, boolean>): boolean {
  return FLAGGING_CATEGORIES.some((category) => categories[category] === true);
}

const moderationResponse = z.object({
  results: z.array(z.object({ categories: z.record(z.string(), z.boolean()) })).min(1),
});

export type ModerateOptions = {
  apiKey: string;
  fetchImpl?: typeof fetch;
  /** What the log lines are about, e.g. "reborn safety check". Never the text. */
  logAs?: string;
};

/**
 * OpenAI's moderation of one text: the names of the categories it flagged
 * (`'self-harm/intent'`, `'hate'`…), empty when it flagged none. Each try gets
 * its slot of `SAFETY_CHECK_ATTEMPTS_MS`.
 *
 * A failure of any kind (a timeout, OpenAI down or busy, a reply in a shape we
 * don't know) is `UpstreamBusyError`, never an empty list. The log lines carry
 * reason codes only; neither they nor the error ever carry the text.
 */
export async function moderate(
  text: string,
  { apiKey, fetchImpl = fetch, logAs = 'moderation' }: ModerateOptions
): Promise<string[]> {
  let response: Response | undefined;
  for (const [attempt, deadline] of SAFETY_CHECK_ATTEMPTS_MS.entries()) {
    const last = attempt === SAFETY_CHECK_ATTEMPTS_MS.length - 1;
    try {
      response = await fetchImpl(MODERATION_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: MODERATION_MODEL, input: text }),
        signal: AbortSignal.timeout(deadline),
      });
    } catch (error) {
      // Only the kind of failure: a fetch error can quote the request.
      const reason = error instanceof Error ? error.name : 'unknown';
      if (!last) {
        console.warn(`${logAs} retrying`, { reason });
        continue;
      }
      console.warn(`${logAs} failed`, { reason });
      throw new UpstreamBusyError(5);
    }
    // OpenAI failing on its side is worth one more try; being told to slow
    // down is not.
    if (response.status >= 500 && !last) {
      console.warn(`${logAs} retrying`, { reason: `http ${response.status}` });
      continue;
    }
    break;
  }
  if (!response) throw new UpstreamBusyError(5);
  if (!response.ok) {
    console.warn(`${logAs} failed`, { reason: `http ${response.status}` });
    throw new UpstreamBusyError(response.status === 429 ? 30 : 5);
  }
  const parsed = moderationResponse.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    console.warn(`${logAs} failed`, { reason: 'unexpected response' });
    throw new UpstreamBusyError(5);
  }
  return Object.entries(parsed.data.results[0].categories)
    .filter(([, flagged]) => flagged)
    .map(([category]) => category);
}

/**
 * The live check. A failure of any kind is `UpstreamBusyError`: the answer is
 * not stored unchecked, and the iPhone, which only waits a second anyway, moves on.
 */
export function createModerationCheck(
  apiKey: string,
  fetchImpl: typeof fetch = fetch
): SafetyCheck {
  return async (text) => {
    const categories = await moderate(text, { apiKey, fetchImpl, logAs: 'reborn safety check' });
    return { flagged: isFlagged(Object.fromEntries(categories.map((c) => [c, true]))) };
  };
}

/** Flags nothing. For local play with no key, and `BRAMBLE_AI_MODE=fake`. */
export const passingCheck: SafetyCheck = async () => ({ flagged: false });

let live: SafetyCheck | null = null;

/** The check this process uses: live with a key, otherwise one that passes everything. */
export function getSafetyCheck(): SafetyCheck {
  if (env.BRAMBLE_AI_MODE === 'fake' || !env.OPENAI_API_KEY) return passingCheck;
  return (live ??= createModerationCheck(env.OPENAI_API_KEY));
}

// ---------------------------------------------------------------------------
// Typed replies: what a player types in a texts or DM thread instead of
// picking a choice (`POST .../answer` with `text`, `answerTypedTurn`).
// ---------------------------------------------------------------------------

/**
 * Categories that mean the player may be in trouble: the app answers with its
 * care check instead of sending the reply.
 */
export const REPLY_CARE_CATEGORIES = [
  'self-harm',
  'self-harm/intent',
  'self-harm/instructions',
] as const;

/**
 * Categories a reply can't carry into a story. Plain `harassment` and plain
 * `violence` are not here on purpose: "ur so annoying" and "i'll kill him lol"
 * are story conflict.
 */
export const REPLY_BLOCKED_CATEGORIES = [
  'sexual',
  'sexual/minors',
  'hate',
  'hate/threatening',
  'harassment/threatening',
  'violence/graphic',
  'illicit/violent',
] as const;

export type ReplyClass = 'ok' | 'care' | 'blocked';

/**
 * What a reply's flagged categories mean. Care wins over blocked: a reply that
 * is both is answered with the care check.
 */
export function classifyReply(categories: readonly string[]): ReplyClass {
  if (REPLY_CARE_CATEGORIES.some((category) => categories.includes(category))) return 'care';
  if (REPLY_BLOCKED_CATEGORIES.some((category) => categories.includes(category))) return 'blocked';
  return 'ok';
}

/**
 * The reply check's answer. `unchecked` is moderation that couldn't run (an
 * error or no answer within `SAFETY_CHECK_ATTEMPTS_MS`), with how long to wait
 * before trying again; the reply is never stored unchecked.
 */
export type ReplyVerdict = { verdict: ReplyClass } | { verdict: 'unchecked'; retryAfter: number };
export type ReplyCheck = (text: string) => Promise<ReplyVerdict>;

/** The live reply check. Never throws: a failure is `unchecked`. */
export function createReplyCheck(apiKey: string, fetchImpl: typeof fetch = fetch): ReplyCheck {
  return async (text) => {
    let categories: string[];
    try {
      categories = await moderate(text, { apiKey, fetchImpl, logAs: 'reply check' });
    } catch (error) {
      return {
        verdict: 'unchecked',
        retryAfter: error instanceof UpstreamBusyError ? error.retryAfter : 5,
      };
    }
    return { verdict: classifyReply(categories) };
  };
}

/**
 * The fake reply check's markers, for tests only. A reply containing one of
 * these gets that verdict (the first in this order wins); any other reply is
 * `ok`. They work only where `NODE_ENV` is `test`: anywhere else the fake
 * passes everything, so no typed text can pick its own verdict outside a test.
 * The live check never reads them.
 */
export const REPLY_CHECK_MARKERS = {
  care: '[[reply:care]]',
  blocked: '[[reply:blocked]]',
  unchecked: '[[reply:unchecked]]',
} as const;

/** How long the fake's `unchecked` says to wait. */
export const FAKE_UNCHECKED_RETRY_AFTER = 5;

/** The fake reply check: markers under test, otherwise everything is `ok`. */
export const fakeReplyCheck: ReplyCheck = async (text) => {
  if (env.NODE_ENV !== 'test') return { verdict: 'ok' };
  if (text.includes(REPLY_CHECK_MARKERS.care)) return { verdict: 'care' };
  if (text.includes(REPLY_CHECK_MARKERS.blocked)) return { verdict: 'blocked' };
  if (text.includes(REPLY_CHECK_MARKERS.unchecked)) {
    return { verdict: 'unchecked', retryAfter: FAKE_UNCHECKED_RETRY_AFTER };
  }
  return { verdict: 'ok' };
};

let liveReply: ReplyCheck | null = null;

/** How long `closedReplyCheck` says to wait: a deploy has to fix it, not a retry. */
export const CLOSED_RETRY_AFTER = 60;

/**
 * The reply check in production with no key, or with fake mode set: every
 * reply is `unchecked`, so nothing typed is ever stored without moderation,
 * whatever the configuration says. Fails closed.
 */
export const closedReplyCheck: ReplyCheck = async () => ({
  verdict: 'unchecked',
  retryAfter: CLOSED_RETRY_AFTER,
});

/**
 * The reply check this process uses: live with a key. Without one (or in fake
 * mode), the fake in development and tests, and in production
 * `closedReplyCheck`, which sends nothing through.
 */
export function getReplyCheck(): ReplyCheck {
  if (env.BRAMBLE_AI_MODE === 'fake' || !env.OPENAI_API_KEY) {
    return env.NODE_ENV === 'production' ? closedReplyCheck : fakeReplyCheck;
  }
  return (liveReply ??= createReplyCheck(env.OPENAI_API_KEY));
}

// ---------------------------------------------------------------------------
// A life's writing (the life game): every situation and every outcome is
// moderated before it is stored or shown (`play.service.ts`). The categories
// are sorted by the character's age in `lifeContentRejection` (`guard.ts`).
// ---------------------------------------------------------------------------

/** Moderation's flagged categories for a piece of a life's writing. Throws `UpstreamBusyError` when it can't run. */
export type LifeCheck = (text: string) => Promise<string[]>;

/**
 * The fake life check's markers, for tests only: writing containing one is
 * given those categories. They work only where `NODE_ENV` is `test`; anywhere
 * else the fake flags nothing. The live check never reads them.
 */
export const LIFE_CHECK_MARKERS = {
  sexual: '[[life:sexual]]',
  minors: '[[life:minors]]',
  unchecked: '[[life:unchecked]]',
} as const;

export const fakeLifeCheck: LifeCheck = async (text) => {
  if (env.NODE_ENV !== 'test') return [];
  if (text.includes(LIFE_CHECK_MARKERS.unchecked)) throw new UpstreamBusyError(5);
  return [
    ...(text.includes(LIFE_CHECK_MARKERS.sexual) ? ['sexual'] : []),
    ...(text.includes(LIFE_CHECK_MARKERS.minors) ? ['sexual', 'sexual/minors'] : []),
  ];
};

/** In production with no key or fake mode: nothing a life writes is kept unchecked. */
export const closedLifeCheck: LifeCheck = async () => {
  throw new UpstreamBusyError(CLOSED_RETRY_AFTER);
};

let liveLife: LifeCheck | null = null;

/** The life check this process uses: live with a key; closed in production without one. */
export function getLifeCheck(): LifeCheck {
  if (env.BRAMBLE_AI_MODE === 'fake' || !env.OPENAI_API_KEY) {
    return env.NODE_ENV === 'production' ? closedLifeCheck : fakeLifeCheck;
  }
  const apiKey = env.OPENAI_API_KEY;
  return (liveLife ??= (text) => moderate(text, { apiKey, logAs: 'life check' }));
}
