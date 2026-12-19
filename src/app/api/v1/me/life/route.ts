import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { lifeCharacterView, yourLifeView } from '@/lib/api/views';
import { clientPlaysLives } from '@/lib/api/client-version';
import { lifeNow } from '@/lib/services/life/deal.service';
import { yourLife } from '@/lib/services/life/your-life.service';

/**
 * The notebook's "your life" page (unit 7 of the life build): the player's
 * own mood and social standing as cells and words, the story they're in now,
 * and their finished stories, each with a line about how it went for them.
 *
 * `{ "life": null }` for a guest, a player `LIFE_SCREEN` (with `LIFE_STATE`)
 * doesn't cover, or when it can't be read (logged): the page falls back to
 * what the app already shows. Only ever the player's own: in a story for two,
 * never the other player's.
 */
export const GET = withUser(async (user, request) => {
  // Nothing of a life in the story game's page for an app that doesn't play lives.
  const life = await yourLife(user, new Date(), { lives: clientPlaysLives(request) });
  const body = { life: life ? yourLifeView(life) : null };
  // The life the player is in (the life game), for an app that plays lives:
  // beside `life`, which is the story game's and is sent exactly as it was.
  // A guest's too. Absent for an older app and for a player in no life.
  if (!clientPlaysLives(request)) return json(body);
  const now = await lifeNow(user.id);
  return json(now ? { ...body, character: lifeCharacterView(now) } : body);
});
