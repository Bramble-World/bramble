import { clientPlaysLives } from '@/lib/api/client-version';
import { assertStorylineForClient } from '@/lib/api/life-gate';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { uuidParam } from '@/lib/api/params';
import { storylineDetailView, withDeath } from '@/lib/api/views';
import { castDeathsFor } from '@/lib/services/life/deaths.service';
import * as storylines from '@/lib/services/storylines/storylines.service';
import * as persons from '@/lib/services/persons/persons.service';
import * as sessions from '@/lib/services/sessions/sessions.service';
import * as timelineReader from '@/lib/services/timeline/timeline.reader';
import { castStandings } from '@/lib/services/life/on-screen.service';
import { lifeCastFacts } from '@/lib/services/life/cast-facts.service';

type Params = { params: Promise<{ storylineId: string }> };

/**
 * One storyline, as the arc-detail screen shows it (screen 12).
 *
 * The cast is cut to people the reader has met. That is not politeness: a
 * character description is written by extraction, which has read the whole
 * conversation, and one of them really did read "the investor who offers
 * $300,000" — putting the ending on the first screen a reader opens.
 *
 * `setting` carries the premise. `arcSummary` is never returned; it describes
 * the whole arc.
 *
 * In the reader's current story, each person met carries `standing`: how they
 * see the reader, as a 10-cell bar and a few words (life state). Never their
 * facts or the scales behind the bar.
 */
export const GET = withUser(async (user, request, { params }: Params) => {
  const storylineId = uuidParam((await params).storylineId, 'storylineId');
  // A life is not there for an app that doesn't play lives (life-gate.ts).
  await assertStorylineForClient(request, storylineId);

  // Throws NotFoundError for a storyline that is not this user's — 404, never
  // 403, so "not yours" and "no such thing" are the same answer.
  const storyline = await storylines.getStoryline(user.id, storylineId);

  // listCharactersForUser proves ownership; everything after it is derived from
  // ids that came out of a userId-scoped query, never from the request.
  const [cast, session] = await Promise.all([
    storylines.listCharactersForUser(user.id, storylineId),
    sessions.currentSession(user.id, storylineId),
  ]);

  const [met, standings, lifeFacts] = await Promise.all([
    timelineReader.charactersMetUpTo(storylineId, session?.playheadOrder ?? 0),
    // How each person met sees the reader, when this playthrough is the one
    // they're in now; empty otherwise, or for a reader not shown standings.
    // Never throws.
    castStandings(user, session?.id ?? null, { lives: clientPlaysLives(request) }),
    // A life's cast, for an app that plays lives: each person's kind, the
    // year they joined, their age (unit B2c). Null for a story, and for an
    // older app. Never throws.
    lifeCastFacts(user.id, storylineId, { lives: clientPlaysLives(request) }),
  ]);

  const metPeople = await Promise.all(
    cast
      .filter((character) => met.has(character.id))
      .map((character) => persons.getPerson(user.id, character.personId))
  );

  // Who in a life's cast has died, for an app that plays lives.
  const deaths = await castDeathsFor(user.id, { lives: clientPlaysLives(request) });
  const view = storylineDetailView(storyline, metPeople, standings, lifeFacts);
  return json({
    storyline: { ...view, cast: view.cast.map((member) => withDeath(member, member.id, deaths)) },
  });
});
