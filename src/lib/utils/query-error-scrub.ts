import { DrizzleQueryError } from 'drizzle-orm';

/**
 * A failed query's error carries the values it was sent: drizzle's
 * `DrizzleQueryError` puts them in `params` and in its message ("Failed
 * query: … params: …"), and Postgres's own error can quote a row in its
 * `detail` ("Key (reply)=(…)"). Those values can be a player's words (a typed
 * reply, a name), so neither an error report nor a log line ever carries them:
 * Sentry's `beforeSend` (`sentry.server.config.ts`) and `handleError`'s log
 * both go through here. The query's SQL stays: it is ours, with `$1` for
 * every value.
 */

const PARAMS = /\nparams: [\s\S]*$/;
const KEY_VALUES = /Key \(([^)]*)\)=\([\s\S]*?\)(?= |$)/g;

/** A message with any query parameters and quoted row values taken out. */
export function scrubQueryText(text: string): string {
  return text.replace(PARAMS, '\nparams: [scrubbed]').replace(KEY_VALUES, 'Key ($1)=([scrubbed])');
}

/** Whether an error, or anything in its cause chain, is a failed query. */
export function isQueryError(error: unknown): boolean {
  for (let e = error, depth = 0; e && depth < 5; depth++) {
    if (e instanceof DrizzleQueryError) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * What a log line may say about a failed query: its class, the scrubbed
 * message and Postgres's error code. Never `params`, `detail` or the cause's
 * own fields.
 */
export function describeQueryError(error: unknown): Record<string, string> {
  const e = error as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
  const cause = e?.cause as { code?: unknown } | undefined;
  const code = e?.code ?? cause?.code;
  return {
    name: error instanceof DrizzleQueryError ? 'DrizzleQueryError' : String(e?.name ?? 'Error'),
    message: scrubQueryText(String(e?.message ?? '')),
    ...(typeof code === 'string' ? { code } : {}),
  };
}

type SentryEventLike = {
  message?: string;
  exception?: { values?: Array<{ value?: string }> };
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
};

/**
 * Sentry's `beforeSend`: every exception's text scrubbed of query values,
 * whatever threw it, and any extra data the SDK copied off a query error
 * dropped. Returns the event to send.
 */
export function scrubQueryErrorEvent<E extends SentryEventLike>(event: E): E {
  if (event.message) event.message = scrubQueryText(event.message);
  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = scrubQueryText(value.value);
  }
  for (const bag of [event.extra, event.contexts]) {
    if (!bag) continue;
    for (const [key, data] of Object.entries(bag)) {
      if (data && typeof data === 'object' && ('params' in data || 'detail' in data)) {
        delete bag[key];
      }
    }
  }
  return event;
}
