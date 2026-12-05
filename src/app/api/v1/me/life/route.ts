import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { yourLifeView } from '@/lib/api/views';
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
export const GET = withUser(async (user) => {
  const life = await yourLife(user);
  return json({ life: life ? yourLifeView(life) : null });
});
