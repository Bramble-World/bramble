import { lifeTail } from '@/lib/services/life/play.service';
import { db } from '@/index';
import { dropMorningTextNotDue, markSeen } from '@/lib/services/sessions/sessions.writer';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { getWorld, weightsFor } from '@/lib/services/world/world.service';
import { MAX_WORLD_EVENTS } from '@/lib/services/world/world.types';
import { currentPlaythroughView, worldEventView } from '@/lib/api/views';
import { currentPlaythrough } from '@/lib/services/sessions/sessions.reader';
import { readerEnergy } from '@/lib/api/energy';
import { clientPlaysLives } from '@/lib/api/client-version';
import { lifeOf } from '@/lib/services/life/deal.service';
import type { WorldEventView } from '@/lib/api/views';

/**
 * The moments the reader can start playing from, best first.
 *
 * Twenty beats across every storyline they own, ranked by how much the model
 * thought each one invites being opened on. Tapping one starts a new session
 * positioned there, which is why `eventId` ships and `narrativeOrder` does not.
 *
 * This is a discovery surface, not a highlights reel: most of these are beats the
 * reader has not reached, and that is deliberate. `contextAsOf` still stops the
 * *model* reading ahead; what changed is that the reader is now shown unplayed
 * beats on purpose, because a scene-select cannot work otherwise. The machinery
 * stays hidden — no `stakes`, no `generationRationale`.
 *
 * Both the normalised `weight` and the raw `score` are returned. The visual
 * mapping is the thing most likely to be wrong on first contact with a real
 * design, and sending both means changing it costs a client release rather than a
 * server one.
 *
 * No ownership check on any id, because no id arrived in a request — every row
 * here was produced under a `storylines.userId` predicate.
 */
export const GET = withUser(async (user, request) => {
  // Clamped rather than trusted: this is a public endpoint, and an unbounded
  // limit is a payload nobody can draw and a query nobody asked for.
  const requested = Number(new URL(request.url).searchParams.get('limit'));
  const limit = Number.isFinite(requested) && requested > 0 ? requested : MAX_WORLD_EVENTS;

  const playsLives = clientPlaysLives(request);
  const [world, current] = await Promise.all([
    getWorld(user.id, limit),
    // An app that plays lives always sees its life; any other never does.
    currentPlaythrough(user.id, { lives: playsLives ? 'first' : 'never' }),
  ]);
  const weights = weightsFor(world.events);
  // The desk shows `current`: a due reply won't set aside a beat they're reading (pauses.ts).
  // Back before their morning text was due, if only to look: they came back on
  // their own, so it's dropped (morning-text.ts). With a beat open, the app
  // only reads; it asks for no beat.
  if (current) {
    await markSeen(db, user.id, current.sessionId);
    await dropMorningTextNotDue(db, user.id, current.sessionId);
  }

  const events: WorldEventView[] = world.events.map((event) =>
    worldEventView(event, weights.get(event.eventId) ?? 0)
  );

  // An object, never a bare array: `truncated` could not have been added later to
  // a top-level array without breaking a shipped decoder.
  // Account state, beside the resource rather than inside it — the same shape
  // `GET /api/v1/imports` uses for its allowance. The home screen is where a
  // reader decides whether to play, so it is where the balance is worth having.
  //
  // `current` is the story the reader is in now, so the iPhone's desk can light
  // the phone for its waiting beat on any phone, after a reinstall too.
  //
  // When that playthrough is a life (the life game) and the app plays lives,
  // `current.life` carries its clock. Never read for an older app.
  // It says too when the life is between two stages or has ended: a finished
  // life stays `current` until the next is started, so the app coming back
  // lands on its ending and then the next deal.
  const life = current && playsLives ? await lifeOf(user.id, current.sessionId) : null;
  const tail = life ? await lifeTail(life.sessionId) : null;
  return json({
    events,
    truncated: world.truncated,
    current: current
      ? currentPlaythroughView(
          life
            ? {
                ...current,
                life: {
                  age: life.age,
                  stage: life.stage,
                  date: life.date,
                  atBreak: tail?.atBreak === true,
                  ended: tail?.ended === true,
                },
              }
            : current
        )
      : null,
    energy: await readerEnergy(user),
  });
});
