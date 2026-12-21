import { clientPlaysLives } from '@/lib/api/client-version';
import { assertPersonForClient } from '@/lib/api/life-gate';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { uuidParam } from '@/lib/api/params';
import { personDetailView, withDeath } from '@/lib/api/views';
import { castDeathsFor } from '@/lib/services/life/deaths.service';
import * as persons from '@/lib/services/persons/persons.service';
import { personStanding } from '@/lib/services/life/on-screen.service';
import { personLifeFacts } from '@/lib/services/life/cast-facts.service';

type Params = { params: Promise<{ personId: string }> };

/**
 * One person and the arcs they are in — screens 10 and 11 from one request.
 *
 * Screen 11 is a list of arcs against a person; it is served from this payload
 * rather than its own endpoint, because a person with four arcs carries four
 * short rows and a second round trip would buy nothing but a spinner.
 *
 * Only recorded facts travel: name, relationship type, arcs. No hook line and no
 * bio — the only way to fill those would be to have a model write a sentence
 * about a real person the reader knows, from a conversation it has read all of.
 *
 * Note for the client: until several conversations are imported, every person in
 * a thread yields the same single arc with the same title. That is the data
 * being sparse, not a bug — collapse screen 11 into screen 10 when `arcs` has
 * one entry.
 */
export const GET = withUser(async (user, request, { params }: Params) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };

  const personId = uuidParam((await params).personId, 'personId');

  // Someone who is only in a life is not there for an app that doesn't play
  // lives: the same 404 as someone who was never theirs (life-gate.ts).
  await assertPersonForClient(request, user.id, personId);

  // Throws NotFoundError for someone else's person — 404, never 403.
  // Standing: only someone met in the reader's current story, and only for a
  // reader shown standings (life state). Read alongside, never by this id (it
  // only picks from the reader's own), and never throws.
  const [detail, standing, lifeFacts, deaths] = await Promise.all([
    persons.personDetail(user.id, personId),
    personStanding(user, personId, reading),
    // Someone in a life, for an app that plays lives: their kind, the year
    // they joined, their age (unit B2c). Null otherwise. Never throws.
    personLifeFacts(user.id, personId, reading),
    // Whether they have died in a life, for an app that plays lives.
    castDeathsFor(user.id, reading),
  ]);

  return json({
    person: withDeath(personDetailView({ ...detail, standing, lifeFacts }), personId, deaths),
  });
});
