import { assertSessionForClient } from '@/lib/api/life-gate';
import { dropMorningTextNotDue, markSeen } from '@/lib/services/sessions/sessions.writer';
import { db } from '@/index';
import { after } from 'next/server';
import { z } from 'zod';
import { withUser } from '@/lib/api/with-user';
import { scheduleEnding, scheduleNextStory } from '@/lib/api/session-response';
import { json } from '@/lib/api/respond';
import { parseOptionalBody, uuidParam } from '@/lib/api/params';
import { beatDraftView, rememberedView, turnView } from '@/lib/api/views';
import { readerEnergy } from '@/lib/api/energy';
import { advanceSession, type AdvanceDeps } from '@/lib/services/generation/turns.service';
import type { TurnWithChoices } from '@/lib/services/sessions/sessions.types';
import { eventStream, wantsEventStream } from '@/lib/api/event-stream';
import { TURN_DEADLINE_MS, withDeadline } from '@/lib/ai/deadline';
import {
  clientPlaysLives,
  clientShowsEndings,
  clientShowsMoreSurfaces,
  clientShowsPauses,
  clientShowsPhoneApps,
  clientShowsSeasonSwap,
  readerTypesReplies,
} from '@/lib/api/client-version';
import { assertMayGoOnAtBreak } from '@/lib/services/pool/next.service';
import { lateRemembered, rememberedFor } from '@/lib/services/life/on-screen.service';

type Params = { params: Promise<{ sessionId: string }> };

const bodySchema = z.object({
  /**
   * How the reader went on from an episode's break, for analytics only
   * (`episode_started`): the break's countdown ran out, or they tapped "next
   * episode". Ignored on any other beat. No body is the same as `{}`.
   */
  how: z.enum(['countdown', 'tap']).optional(),
});

/**
 * Brings a session to a playable state and returns what to show.
 *
 * The only paid endpoint, and deliberately the only one. "Write the next beat,
 * and settle what the last choice changed" is one operation rather than ordered
 * calls, because publishing it as a sequence would make correctness depend on
 * a shipped binary doing things in the right order. A client that skipped one
 * would generate every later turn against stale canon, with no error anywhere
 * and quality quietly decaying.
 *
 * The last choice's consequences are settled after the beat, or alongside it
 * (`SETTLE_ALONGSIDE`), never in the response's wait (`after` keeps them
 * going), so the player waits for the beat alone. The beat is written from the playthrough,
 * which already holds that choice; canon catches up before the beat after.
 *
 * Convergent, so the same URL is the loop, the resume and the retry. Calling it
 * twice is safe: consequences are claimed transactionally and the turn is
 * get-or-create behind the one-open-turn index, so the second call finds the
 * work done and costs a SELECT rather than a model call.
 *
 * The response body is the whole of screens 13 and 14 — narrative and choices
 * arrive together, so the client holds the decision before the reader has
 * finished reading the beat above it.
 *
 * Client policy this is designed for: single-flight per session, jittered
 * backoff, at most three attempts, then a button. Never two concurrent.
 */
export const POST = withUser(async (user, request, { params }: Params) => {
  const sessionId = uuidParam((await params).sessionId, 'sessionId');
  // A life is not there for an app that doesn't play lives (life-gate.ts).
  await assertSessionForClient(request, sessionId);
  const { how } = await parseOptionalBody(request, bodySchema);

  // A server deadline we own, rather than undici's 300s ceiling — which is a
  // failure mode with the worst properties available: no status code and three
  // automatic retries, so one request bills three model calls. This converts
  // that into one paid call and one clean, safely retryable 504.
  //
  // The app leaving does NOT stop it. A beat takes 10-20 s, and a reader who
  // locks the phone or switches apps meanwhile drops the request; stopping
  // then threw the work away, and they came back to "try again" and the whole
  // wait again (seen in production, 2026-11-13: every failure was the app
  // leaving). Finished, the beat is saved, and the app's next call gets it
  // instantly from the open turn, at no extra cost.
  // Read now: a due reply won't set aside a beat they're reading (pauses.ts).
  await markSeen(db, user.id, sessionId);
  // Back before their morning text was due: they came back on their own, so
  // it's dropped (morning-text.ts) before anything reads what's owed.
  await dropMorningTextNotDue(db, user.id, sessionId);
  // The season swap: where the player's own story takes over at this break,
  // the story doesn't go on (409 NEXT_STORY_READY). Only for an app that shows it.
  if (clientShowsSeasonSwap(request)) await assertMayGoOnAtBreak(user.id, sessionId);
  const phoneApps = clientShowsPhoneApps(request);
  // Typing your own reply: an account (never a guest) on an app that can.
  const client = {
    phoneApps,
    typing: readerTypesReplies(user, request),
    lives: clientPlaysLives(request),
  };
  const advance = (stream: Pick<AdvanceDeps, 'onDraft' | 'onRestart'> = {}) =>
    withDeadline(
      // The Mac app can't show an ending, so its stories don't get one.
      (signal) =>
        advanceSession(user.id, sessionId, {
          signal,
          endings: clientShowsEndings(request),
          // Only an app that can show "hasn't replied yet" may be given a pause.
          pauses: clientShowsPauses(request),
          // Only an app that can show an email and a boarding pass may be written one.
          moreSurfaces: clientShowsMoreSurfaces(request),
          episodeStart: how,
          // Only an app that can show DMs may be written one (phone apps).
          phoneApps,
          later: (work) => after(work),
          ...stream,
        }),
      TURN_DEADLINE_MS
    );

  // Read after the turn is written, so the balance in this response already
  // reflects the point this request just spent. A client that rendered a stale
  // balance here would show a reader energy they no longer have.
  //
  // Null for a guest: their limit is beats, not energy, and past it this route
  // answers 403 SIGNUP_REQUIRED instead of 429. See `assertMayPlay`.
  // The ending page is written after the response, so the last beat isn't held
  // up by it. A no-op once written. A failure is tried again by the app's next
  // read of the session, and by the ending sweep.
  const finish = async (turn: TurnWithChoices) => {
    if (turn.isEnding) {
      scheduleEnding(user.id, sessionId, 'turn');
      scheduleNextStory(user.id, sessionId);
    }
    // Who will remember an earlier decision (life state); never fails the beat.
    const [remembered, energy] = await Promise.all([
      rememberedFor(user, sessionId, turn.id),
      readerEnergy(user),
    ]);
    return { turn: turnView(turn, remembered, client), energy };
  };

  if (!wantsEventStream(request)) return json(await finish(await advance()));

  // Streamed: `draft` with each new finished piece (headline, texts, narrative),
  // `restart` if a half-sent beat is being written again, then `done` with the
  // same body as above, or `error`. See docs/api-reference.md.
  return eventStream(
    ({ send }) =>
      advance({
        onDraft: (draft) => send('draft', beatDraftView(draft, client)),
        onRestart: () => send('restart', {}),
      }),
    finish,
    // After `done`: "{name} will remember that" for the choice this beat led
    // on from, as soon as its consequences settle (at most ~15 s; nothing if
    // the beat already carries a note, nothing on an ending). Holds no lock
    // or lease: it only reads, and marks the choice told before sending it.
    async (turn, body, stream) => {
      const shown = (body.turn as { remembered?: unknown[] }).remembered;
      if (!shown || shown.length > 0 || turn.isEnding) return;
      const late = await lateRemembered(user, sessionId, turn.id, stream.isClosed);
      if (late) stream.send('remembered', { remembered: late.map(rememberedView) });
    }
  );
});
