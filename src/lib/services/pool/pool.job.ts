import { eq } from 'drizzle-orm';
import { db } from '@/index';
import { chatgptContexts, rebornAnswers } from '@/db/schema/tables';
import { Generator, getGenerator } from '@/lib/ai';
import {
  checkPrompt,
  QUALITY_BAR,
  rewritePrompt,
  type PoolAnswer,
} from '@/lib/ai/prompts/pool.prompt';
import {
  FIXABLE_REJECTIONS,
  personalCheckPrompt,
  personalRewritePrompt,
  type FixableRejection,
} from '@/lib/ai/prompts/personal.prompt';
import { chatgptContextSchema } from '@/lib/chatgpt/context';
import { getSafetyCheck, type SafetyCheck } from '@/lib/onboarding/safety';
import { announceStoryReady } from '@/lib/services/chatgpt/chatgpt.service';
import {
  personalTemplateSchema,
  storyTemplateSchema,
  templateText,
  type StoryTemplate,
} from '@/lib/pool/template';
import {
  ClaimedTemplate,
  forgetContext,
  markFailedAttempt,
  markReady,
  markRefused,
  MAX_TEMPLATE_ATTEMPTS,
} from './pool.writer';
import { judgeCard } from './card.service';
import { judgeAudience } from './audience.service';
import type { AudienceOutput } from '@/lib/ai/prompts/audience.prompt';
import { ownPronouns } from '../persons/self';
import { readerCanon } from '../life/canon.service';

/** The length a pool story is written for. Matches the storylines default. */
export const POOL_TARGET_BEATS = 20;

/**
 * What a run found, for the worker's log line: codes, scores and durations,
 * never anything written. `writeMs` and `checkMs` add up every writing and every
 * check (the check and moderation run side by side, so `checkMs` is the longer).
 */
export type TemplateReport = {
  reason?: Reason;
  qualityScore?: number;
  writeMs: number;
  checkMs: number;
  /** Written a second time after the check turned down the first. */
  rewritten: boolean;
};

export type PoolDeps = {
  generator?: Generator;
  safety?: SafetyCheck;
  signal?: AbortSignal;
  report?: (report: TemplateReport) => void;
};

export type TemplateOutcome = 'ready' | 'declined' | 'rejected' | 'retrying' | 'failed' | 'gone';

type Reason = Parameters<typeof markRefused>[3];

/**
 * One story's way through the models, whatever it is written from: the writer
 * (which may decline), then the check (which may reject, and scores it) beside
 * the same moderation an answer gets, on everything that would be played.
 *
 * `fixable` lists the rejections worth one more writing, and `rewrite` is told
 * which one it is fixing; a pool story from an answer has none.
 */
type Writing = {
  rewrite: (
    signal?: AbortSignal,
    fix?: FixableRejection
  ) => Promise<{
    verdict: 'story' | 'declined';
    declineCode: Reason | null;
    story: unknown;
  }>;
  parse: (story: unknown) => StoryTemplate;
  check: (
    story: StoryTemplate,
    signal?: AbortSignal
  ) => Promise<{ verdict: 'pass' | 'reject'; rejectCode: Reason | null; qualityScore: number }>;
  fixable: readonly Reason[];
  /**
   * Whether the audience check's `adult_life` keeps it out: a pool story's
   * does, a player's own story from ChatGPT's never does (it's about their
   * own life); there only who "you" is is recorded.
   */
  retiresAdultLife: boolean;
};

type Verdict =
  | { kind: 'declined'; reason: Reason }
  | { kind: 'rejected'; reason: Reason; qualityScore: number }
  | {
      kind: 'ready';
      story: StoryTemplate;
      qualityScore: number;
      /** Null when the judgment failed: ready anyway, for the backfill to judge. */
      audience: AudienceOutput | null;
    };

/** Judges a story for the audience (`story.audience`); null on a failure, never throws. */
type AudienceJudge = (story: StoryTemplate, signal?: AbortSignal) => Promise<AudienceOutput | null>;

async function write(
  claim: ClaimedTemplate,
  writing: Writing,
  safety: SafetyCheck,
  audience: AudienceJudge,
  signal?: AbortSignal,
  report?: (report: TemplateReport) => void
): Promise<TemplateOutcome> {
  const timing = { writeMs: 0, checkMs: 0 };
  const timed = async <T>(key: keyof typeof timing, run: () => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    try {
      return await run();
    } finally {
      timing[key] += Date.now() - startedAt;
    }
  };

  const once = async (fix?: FixableRejection): Promise<Verdict> => {
    const written = await timed('writeMs', () => writing.rewrite(signal, fix));
    if (written.verdict === 'declined' || !written.story) {
      return { kind: 'declined', reason: written.declineCode ?? 'not_a_story' };
    }
    // Parsed again on its own: the union around it is loose by necessity.
    const story = writing.parse(written.story);

    // Moderation and the audience beside the check rather than after it:
    // they're quick, and the player is waiting on the slowest, not the sum.
    const [checked, { flagged }, fit] = await timed('checkMs', () =>
      Promise.all([
        writing.check(story, signal),
        safety(templateText(story)),
        audience(story, signal),
      ])
    );
    if (checked.verdict === 'reject') {
      return {
        kind: 'rejected',
        reason: checked.rejectCode ?? 'identifier',
        qualityScore: checked.qualityScore,
      };
    }
    if (checked.qualityScore < QUALITY_BAR) {
      return { kind: 'rejected', reason: 'low_quality', qualityScore: checked.qualityScore };
    }
    if (flagged)
      return { kind: 'rejected', reason: 'moderation', qualityScore: checked.qualityScore };
    if (fit?.verdict === 'adult_life' && writing.retiresAdultLife)
      return { kind: 'rejected', reason: 'adult_life', qualityScore: checked.qualityScore };
    return { kind: 'ready', story, qualityScore: checked.qualityScore, audience: fit };
  };

  try {
    let verdict = await once();
    let rewritten = false;
    // A good story turned down for a rule a second writing can keep is worth
    // that writing: the player asked for it. Once only, and checked again.
    if (verdict.kind === 'rejected' && writing.fixable.includes(verdict.reason)) {
      rewritten = true;
      verdict = await once(verdict.reason as FixableRejection);
    }

    const done = (outcome: TemplateOutcome, reason?: Reason, qualityScore?: number) => {
      report?.({ ...timing, rewritten, reason, qualityScore });
      return outcome;
    };
    switch (verdict.kind) {
      case 'declined':
        await markRefused(db, claim, 'declined', verdict.reason);
        return done('declined', verdict.reason);
      case 'rejected':
        await markRefused(db, claim, 'rejected', verdict.reason, verdict.qualityScore);
        return done('rejected', verdict.reason, verdict.qualityScore);
      case 'ready':
        await markReady(db, claim, verdict.story, verdict.qualityScore, verdict.audience);
        return done('ready', undefined, verdict.qualityScore);
    }
  } catch {
    report?.({ ...timing, rewritten: false });
    await markFailedAttempt(db, claim);
    return claim.attempts >= MAX_TEMPLATE_ATTEMPTS ? 'failed' : 'retrying';
  }
}

/**
 * Writes one story: a pool story from a reborn answer, or a player's own story
 * from what ChatGPT sent. Rewrite, check, moderate, keep or drop.
 *
 * **What it is written from never leaves this function except to the model.**
 * Outcomes are statuses and codes. A thrown error is not logged by the caller
 * either, because its cause chain can carry the prompt.
 *
 * Refusals are final: a declined source, a rejected story and a low score are
 * never queued again. One exception inside the run: a player's own story turned
 * down for a rule a second writing can keep (`FIXABLE_REJECTIONS`) is written
 * once more, told which rule, and checked again. Only a failure — the model or
 * moderation unreachable, output that would not parse — goes back in the queue.
 */
export async function runTemplate(
  claim: ClaimedTemplate,
  deps: PoolDeps = {}
): Promise<TemplateOutcome> {
  const generator = deps.generator ?? getGenerator();
  const safety = deps.safety ?? getSafetyCheck();
  // A player waits on their story from ChatGPT: there the judge runs at the
  // normal tier for at most 15 s, and the story goes on unjudged past it.
  const audience =
    (urgent: boolean): AudienceJudge =>
    (story, signal) =>
      judgeAudience(story, { generator, signal, templateId: claim.id, urgent });

  if (claim.sourceContextId) {
    const contextId = claim.sourceContextId;
    // A worker died on the last attempt; this claim is only here to close it.
    if (claim.attempts > MAX_TEMPLATE_ATTEMPTS) {
      await markFailedAttempt(db, claim);
      await forgetContext(db, contextId);
      return 'failed';
    }
    const [row] = await db
      .select({ content: chatgptContexts.content, userId: chatgptContexts.userId })
      .from(chatgptContexts)
      .where(eq(chatgptContexts.id, contextId))
      .limit(1);
    // Deleted with its story between the claim and now.
    if (!row) return 'gone';
    const context = chatgptContextSchema.parse(row.content);
    // The story is played only by its player, so it is written to their pronouns.
    const [reader, aboutReader] = await Promise.all([
      ownPronouns(row.userId),
      // What their earlier stories established about them (never throws).
      readerCanon(row.userId),
    ]);

    const outcome = await write(
      claim,
      {
        rewrite: async (signal, fix) =>
          (
            await generator.run(
              personalRewritePrompt,
              {
                context,
                reader,
                aboutReader,
                targetBeats: POOL_TARGET_BEATS,
                ...(fix ? { fix } : {}),
              },
              { signal }
            )
          ).value,
        parse: (story) => personalTemplateSchema.parse(story),
        check: async (story, signal) =>
          (await generator.run(personalCheckPrompt, { context, story }, { signal })).value,
        fixable: FIXABLE_REJECTIONS,
        retiresAdultLife: false,
      },
      safety,
      audience(true),
      deps.signal,
      deps.report
    );
    // Finished either way: the story, if there is one, is the only copy now.
    if (outcome !== 'retrying') await forgetContext(db, contextId);
    if (outcome === 'ready') {
      await announceStoryReady(claim.id);
      // After the player's told, so nobody waits on it; never throws.
      await judgeCard(claim.id, { generator, signal: deps.signal });
    }
    return outcome;
  }

  // A worker died on the last attempt; this claim is only here to close it.
  if (claim.attempts > MAX_TEMPLATE_ATTEMPTS) {
    await markFailedAttempt(db, claim);
    return 'failed';
  }
  if (!claim.sourceAnswerId) return 'gone';

  const [row] = await db
    .select({
      question: rebornAnswers.question,
      role: rebornAnswers.role,
      text: rebornAnswers.text,
    })
    .from(rebornAnswers)
    .where(eq(rebornAnswers.id, claim.sourceAnswerId))
    .limit(1);
  // Withdrawn between the claim and now; the template went with it.
  if (!row) return 'gone';
  const answer: PoolAnswer = {
    question: row.question as PoolAnswer['question'],
    role: row.role,
    text: row.text,
  };

  const outcome = await write(
    claim,
    {
      rewrite: async (signal) =>
        (await generator.run(rewritePrompt, { answer, targetBeats: POOL_TARGET_BEATS }, { signal }))
          .value,
      parse: (story) => storyTemplateSchema.parse(story),
      check: async (story, signal) =>
        (await generator.run(checkPrompt, { answer, story }, { signal })).value,
      fixable: [],
      retiresAdultLife: true,
    },
    safety,
    audience(false),
    deps.signal,
    deps.report
  );
  // Never throws, and a story without a card is still in the pool.
  if (outcome === 'ready') await judgeCard(claim.id, { generator, signal: deps.signal });
  return outcome;
}
