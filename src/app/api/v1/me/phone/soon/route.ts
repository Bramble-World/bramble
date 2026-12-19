import { clientPlaysLives } from '@/lib/api/client-version';
import { withUser } from '@/lib/api/with-user';
import { json } from '@/lib/api/respond';
import { phoneSoonView } from '@/lib/api/views';
import { soonMonth } from '@/lib/services/phone/soon.service';
import { isMonth } from '@/lib/phone/soon/dates';
import { ValidationError } from '@/lib/utils/errors';

/**
 * soon, the phone's calendar: the month's plans, "coming up" and "earlier".
 * The desk's wall calendar reads the same.
 *
 * `?month=YYYY-MM` picks the month; without it, the reader's current month
 * in their time zone (`X-Bramble-Timezone`, as last sent). Free, like
 * every phone app; it changes nothing but marking a plan whose day has gone
 * by as past. Empty for a guest and for a reader
 * `PHONE_APPS` doesn't cover.
 */
export const GET = withUser(async (user, request) => {
  const month = new URL(request.url).searchParams.get('month') ?? undefined;
  if (month !== undefined && !isMonth(month)) {
    throw new ValidationError('month must be YYYY-MM', { month: 'must be YYYY-MM' });
  }
  // Nothing of a life for an app that doesn't play lives (reading.ts).
  const reading = { lives: clientPlaysLives(request) };
  return json(phoneSoonView(await soonMonth(user, month, new Date(), reading)));
});
