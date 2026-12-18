/**
 * Typed application errors.
 *
 * Throw these from services and readers/writers. Route handlers catch them in
 * `handleError`, which maps `statusCode` and `code` onto the HTTP response — so
 * a service never needs to know it is being called over HTTP.
 */
export class AppError extends Error {
  constructor(
    message: string,
    public code: string,
    public statusCode: number = 500
  ) {
    super(message);
    // `new.target` is the subclass actually constructed, so logs and Sentry
    // show "NotFoundError" rather than a uniform "AppError".
    this.name = new.target.name;
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string, id?: string) {
    super(id ? `${resource} not found: ${id}` : `${resource} not found`, 'NOT_FOUND', 404);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 'UNAUTHORIZED', 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You don't have permission to do this") {
    super(message, 'FORBIDDEN', 403);
  }
}

/**
 * A guest has reached something only an account can do: a fourth beat, or an
 * import.
 *
 * 403 rather than 401, because the guest token is perfectly valid and
 * refreshing it would change nothing — and a client that read this as an auth
 * failure would throw away the token that holds the story it is about to save.
 * Its own code, because the remedy is a screen (save your story) rather than an
 * error message.
 */
export class SignupRequiredError extends AppError {
  constructor(message = 'Sign up to keep playing.') {
    super(message, 'SIGNUP_REQUIRED', 403);
  }
}

/**
 * Something that can't be undone needs a sign-in from the last few minutes —
 * deleting an account, so far. 403, not 401: the session is valid, and a
 * client that refreshed its token on 401 would change nothing. The remedy is
 * to confirm with Face ID or the player's sign-in, then send the request again.
 */
export class ReverificationRequiredError extends AppError {
  constructor(message = 'Confirm it is you, then try again.') {
    super(message, 'REVERIFICATION_REQUIRED', 403);
  }
}

export class ValidationError extends AppError {
  constructor(
    message: string,
    public fields?: Record<string, string>
  ) {
    super(message, 'VALIDATION_ERROR', 400);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 'CONFLICT', 409);
  }
}

/**
 * The reply sweep's set-aside lost a race (pauses.ts): the beat it meant to set
 * aside was answered, or is gone, while the reply was written. Rolled back; the
 * reader's own request writes the reply after their answer.
 */
export class SetAsideLostError extends ConflictError {
  constructor() {
    super('The beat to set aside was answered first');
  }
}

export class RateLimitError extends AppError {
  constructor(public retryAfter: number) {
    super('Rate limit exceeded', 'RATE_LIMITED', 429);
  }
}

export class InternalServerError extends AppError {
  constructor(message = 'An unexpected error occurred') {
    super(message, 'INTERNAL_SERVER_ERROR', 500);
  }
}

/**
 * Generation failures, split by what the client should do about them.
 *
 * They were one error until now — `generator.openai.ts` mapped both "the model
 * answered but not against the schema" and "the provider blew up" onto a generic
 * InternalServerError. That is fine for a page and wrong for a client, because
 * the two want opposite retry policies: a schema mismatch is usually
 * deterministic and retrying burns money for the same failure, while a provider
 * blip usually clears.
 */
export class GenerationUnusableError extends AppError {
  constructor(message = 'The model returned no usable output') {
    super(message, 'GENERATION_UNUSABLE', 500);
  }
}

export class GenerationFailedError extends AppError {
  constructor(message = 'Generation failed') {
    super(message, 'GENERATION_FAILED', 503);
  }
}

/**
 * Our own deadline fired, not the provider's.
 *
 * 504 rather than 500 because the work may well have succeeded on their side;
 * we simply stopped waiting. Safe to retry: every generation in this app is
 * get-or-create against database state, so a retry either finds the finished
 * work or redoes it exactly once.
 */
export class GenerationTimeoutError extends AppError {
  constructor(public retryAfter = 5) {
    super('Generation took too long', 'GENERATION_TIMEOUT', 504);
  }
}

/**
 * The provider throttled us — distinct from our own quota.
 *
 * Kept apart from RateLimitError on purpose. They would otherwise be
 * indistinguishable on the wire while needing opposite client behaviour: this
 * one clears on its own and should be retried after `retryAfter`, whereas our
 * quota means stop and tell the user.
 */
export class UpstreamBusyError extends AppError {
  constructor(public retryAfter = 60) {
    super('The model provider is busy', 'UPSTREAM_BUSY', 429);
  }
}

/**
 * A storyline that is not playable yet, or never will be.
 *
 * 409 rather than 400: nothing is wrong with the request, the resource is in the
 * wrong state. The client shows "still preparing" and polls, which is a
 * different screen from "you sent something bad".
 */
export class StorylineNotReadyError extends AppError {
  constructor(public storylineStatus: string) {
    super(
      `This storyline is not ready to play (status: ${storylineStatus})`,
      'STORYLINE_NOT_READY',
      409
    );
  }
}

/** A generation is already running for this session. Wait and re-call. */
/**
 * Someone in the story replies later, in real time, and it isn't time yet
 * (pauses.ts). 409 like the other "not in this state" refusals; nothing was
 * written or spent. `retryAfter` is the seconds until the reply is due, and the
 * reply sweep writes it then and sends a notification, so a client should wait
 * for that rather than retry.
 */
export class ReplyPendingError extends AppError {
  constructor(public retryAfter: number) {
    super('The reply is not here yet', 'REPLY_PENDING', 409);
  }
}

/**
 * The season swap: this playthrough was put away for the player's own story
 * (`storyline_sessions.shelved_at` or `dropped_at`), so nothing is written into
 * or answered in it. The story they're playing is `/world`'s `current`; a
 * shelved one comes back as a next story (`resumes`).
 */
export class StoryNotCurrentError extends AppError {
  constructor() {
    super('This story is not the one being played now', 'STORY_NOT_CURRENT', 409);
  }
}

/**
 * The season swap: at this break the story the player asked ChatGPT for takes
 * over (`episodeBreak.replaces`), so the story doesn't go on. With
 * `retryAfter`, it's still being written (`nextStatus: preparing`): read the
 * session again shortly. Without, it's ready: start it with `POST .../next`.
 */
export class NextStoryReadyError extends AppError {
  constructor(public retryAfter?: number) {
    super(
      retryAfter === undefined
        ? 'Your next story is ready: start it with POST .../next'
        : 'Your next story is being written',
      'NEXT_STORY_READY',
      409
    );
  }
}

/**
 * A typed reply that can't be sent (typed replies): moderation flagged it.
 * `flag` is what the app shows: `care` (it talks about self-harm: the care
 * check, with helplines) or `blocked` (something a story can't carry). 422:
 * the request is well-formed, its words are what's refused. Nothing was
 * written or spent. The message is fixed and never quotes the reply.
 */
export class ReplyFlaggedError extends AppError {
  constructor(public flag: 'care' | 'blocked') {
    super('That reply cannot be sent', 'REPLY_FLAGGED', 422);
  }
}

/**
 * A typed reply to a beat that doesn't take one (`TurnView.typable` is null
 * for it): a guest, an app that can't type, an ending, a beat that doesn't
 * open on texts or DMs, or one whose choices act in an app or send no words.
 * Nothing was written or spent.
 */
export class ReplyNotTypableError extends AppError {
  constructor() {
    super('This beat cannot be answered in your own words', 'REPLY_NOT_TYPABLE', 409);
  }
}

/**
 * Too many typed replies flagged lately (5 in 10 minutes): no more are
 * checked until `retryAfter` seconds have passed. Hide the compose field for
 * this beat and pick a choice instead. Nothing was written or spent.
 */
export class ReplyLimitError extends AppError {
  constructor(public retryAfter: number) {
    super('Too many replies could not be sent. Pick a reply for now.', 'REPLY_LIMITED', 429);
  }
}

/**
 * The life game: the player already has a life in progress, so no other can be
 * dealt or started. A life can't be abandoned midway for another (the product
 * owner's call, 2026-12-18). 409: the request is fine, the player's state isn't.
 */
export class LifeInProgressError extends AppError {
  constructor() {
    super('You already have a life in progress', 'LIFE_IN_PROGRESS', 409);
  }
}

/**
 * The life game: the deal isn't the one the app was showing. A re-roll
 * replaced the life on it since (another tap, another device), so starting it
 * or re-rolling it again would act on a life the player hasn't seen. Nothing
 * was written: read the deal again (`POST /api/v1/life/deal`) and show it.
 */
export class DealChangedError extends AppError {
  constructor() {
    super('This deal has changed since it was shown', 'DEAL_CHANGED', 409);
  }
}

/**
 * The life game: this deal has used its re-rolls (`REROLLS_PER_DEAL`). Start
 * the life on offer. Nothing was dealt or written.
 */
export class NoRerollsLeftError extends AppError {
  constructor() {
    super('This deal has no re-rolls left', 'NO_REROLLS_LEFT', 409);
  }
}

/**
 * The life game: a beat was asked for on a life. Life situations are not
 * written yet (they are the next backend unit), and a life is never written
 * as a story, so nothing is written or spent. No shipped app can reach this.
 */
export class LifeNotPlayableError extends AppError {
  constructor() {
    super('Life situations are not available yet', 'LIFE_NOT_PLAYABLE', 409);
  }
}

export class GenerationInProgressError extends AppError {
  constructor(public retryAfter = 2) {
    super('A turn is already being generated for this session', 'GENERATION_IN_PROGRESS', 409);
  }
}

/**
 * The account has spent its conversation allowance.
 *
 * 409 rather than 403: nothing about the caller is unauthorised, the resource
 * simply cannot be created in the state the account is currently in. A client
 * that treated this as an auth failure would sign the reader out.
 */
export class ImportLimitReachedError extends AppError {
  constructor(public limit: number) {
    super(`This account can import ${limit} conversations.`, 'IMPORT_LIMIT_REACHED', 409);
  }
}

/**
 * The transcript is past what a single extraction can carry.
 *
 * 413 rather than 400, because the request is well-formed — it is only too big,
 * and the remedy is to send less of it rather than to fix its shape. The Mac
 * already trims to the newest messages that fit; reaching this means the two
 * ceilings have drifted apart.
 */
export class TranscriptTooLargeError extends AppError {
  constructor(public maxChars: number) {
    super(
      `That transcript is past the ${maxChars} character ceiling.`,
      'TRANSCRIPT_TOO_LARGE',
      413
    );
  }
}

/**
 * The transcript was gone before the worker read it.
 *
 * Retryable, and the client already holds the only durable copy: expiry,
 * eviction and a crash between enqueue and read all land here, and the remedy
 * for each is the same re-send.
 */
export class TranscriptExpiredError extends AppError {
  constructor() {
    super('That transcript is no longer being held.', 'TRANSCRIPT_EXPIRED', 410);
  }
}

/**
 * The client is older than this server supports.
 *
 * 426 Upgrade Required, which is the one status that means exactly this. A 400
 * would read as "you sent something malformed" and a 403 as "you are not
 * allowed" — both send a reader looking in the wrong place, and the client
 * cannot act on either.
 *
 * The message is written to be shown to a person, because it is the one error
 * here whose remedy the reader performs themselves.
 */
export class ClientTooOldError extends AppError {
  constructor() {
    super('This version of Bramble is too old. Please update.', 'CLIENT_TOO_OLD', 426);
  }
}

/** An invite past its 7 days (`invites`). The inviter can send a new one. */
export class InviteExpiredError extends AppError {
  constructor() {
    super('This invite has expired', 'INVITE_EXPIRED', 410);
  }
}

/** An invite someone has already accepted: each is good for one story for two. */
export class InviteUsedError extends AppError {
  constructor() {
    super('This invite has already been used', 'INVITE_USED', 409);
  }
}

/** Accepting your own invite. */
export class OwnInviteError extends AppError {
  constructor() {
    super("You can't accept your own invite", 'OWN_INVITE', 409);
  }
}
