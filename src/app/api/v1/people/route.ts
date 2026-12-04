import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { lifeView } from '@/lib/api/views';
import { peopleInLife } from '@/lib/services/life/your-people.service';

/**
 * "who's in your life?": everyone the reader has met across all their
 * stories, as the desk's People frame lists them under the current story's
 * cast. `{ life: { yourPeople, aroundYou } }`, or `{ life: null }` for a guest,
 * a reader the switches (`LIFE_SCREEN`, `LIFE_STATE`) don't cover, or a read
 * that failed. Read-only: nothing the reader does here changes who's in it.
 */
export const GET = withUser(async (user) => {
  const life = await peopleInLife(user);
  return json({ life: life ? lifeView(life) : null });
});
