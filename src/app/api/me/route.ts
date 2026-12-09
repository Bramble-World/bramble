import { NextResponse } from 'next/server';
import { withRequestLog } from '@/lib/api/request-log';
import { requireCurrentUser } from '@/lib/services/auth/auth.service';
import { handleError } from '@/lib/utils/api.handler-errors';
import { chatgptStatus } from '@/lib/services/chatgpt/chatgpt.service';
import { clientShowsPhoneApps } from '@/lib/api/client-version';
import { writesPhoneApps } from '@/lib/phone/rollout';
import { rememberTimeZone } from '@/lib/services/users/time-zone';
import { ownPronouns } from '@/lib/services/persons/self';

// The reference shape for every protected handler: call requireCurrentUser with
// the Request, and let the thrown AppError fall through to handleError. The auth
// layer never builds a Response, so the error envelope stays defined in one place.
async function handleGET(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    // The app's time zone (`X-Bramble-Timezone`), as on every other route
    // (`withUser`): kept when valid and new, never a reason to fail.
    await rememberTimeZone(user, request);
    // clerkId is an internal join key and is deliberately not returned.
    // shareUsage rides along so the Mac's settings toggle has a value to render
    // without a second request. Changed through PUT /api/v1/me/preferences.
    //
    // A guest answers here too, with `email: null` and `isGuest: true`: the
    // iPhone identifies its analytics by `id` from the first screen, before
    // anyone has an email to show.
    //
    // `chatgpt` is whether the account uses Bramble in ChatGPT and a story is
    // being written there now, for the iPhone's ChatGPT chip. A guest can't
    // connect, so it's always off for them.
    //
    // `isAdmin` is whether this reader is on the team (Clerk public metadata
    // `{ "role": "admin" }`), so the iPhone stops its own analytics for them as
    // the server does. Always present; only ever the reader's own.
    //
    // `phoneApps` is whether this app shows the phone's home screen and apps
    // (gleam, then tab and soon): `PHONE_APPS` covers the reader, the app's
    // build can show them, and it's an account. Exactly when DMs can be
    // written (`writesPhoneApps`), so the two never disagree.
    //
    // `pronouns` is the player's own ("he", "she" or "they"), from their self
    // person; null when unset or there is no self person yet. Set through
    // PUT /api/v1/me/pronouns.
    return NextResponse.json({
      id: user.id,
      email: user.email,
      shareUsage: user.shareUsage,
      isGuest: user.isGuest,
      isAdmin: user.role === 'admin',
      phoneApps: writesPhoneApps(
        { isAdmin: user.role === 'admin', isGuest: user.isGuest },
        clientShowsPhoneApps(request)
      ),
      pronouns: await ownPronouns(user.id),
      chatgpt: user.isGuest ? { connected: false, writing: false } : await chatgptStatus(user.id),
    });
  } catch (error) {
    return handleError(error);
  }
}

/** Logged once per request, with its status: see request-log.ts. */
export const GET = withRequestLog(handleGET);
