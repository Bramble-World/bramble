import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { lifeView } from '@/lib/api/views';
import { peopleInLife } from '@/lib/services/life/your-people.service';
import { currentLifeFacts } from '@/lib/services/life/cast-facts.service';

/**
 * "who's in your life?": everyone the reader has met across all their
 * stories, as the desk's People frame lists them under the current story's
 * cast. `{ life: { yourPeople, aroundYou } }`, or `{ life: null }` for a guest,
 * a reader the switches (`LIFE_SCREEN`, `LIFE_STATE`) don't cover, or a read
 * that failed. Read-only: nothing the reader does here changes who's in it.
 */
export const GET = withUser(async (user, request) => {
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };
  const life = await peopleInLife(user, reading);
  // The people of the life being lived, for an app that plays lives: each
  // one's kind, the year they joined, their age (unit B2c). Null otherwise.
  const lifeFacts = life ? await currentLifeFacts(user.id, reading) : null;
  return json({ life: life ? lifeView(life, lifeFacts) : null });
});
