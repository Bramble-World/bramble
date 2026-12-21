/**
 * Story surfaces: the artifacts a turn plays out on.
 *
 * A turn always has a headline, a narrative and choices. A surface is extra —
 * the thing the beat is *shown on*: texts arriving on a lock screen, an email,
 * a boarding pass. Each type has its own fields and none of them has a
 * headline, so a surface is stored as `{ type, version, payload }` in
 * `turn_surfaces` and each type validates its own payload.
 *
 * Three shapes per type, and they are deliberately different:
 *
 * - the **payload** is what is stored. People are ids, never names, so a rename
 *   flows through and a sender can only ever be someone in the cast.
 * - the **resolved** surface is the payload with people looked up. It is what
 *   services pass around and what views turn into wire types.
 * - the **history line** is one sentence about it, so later beats and the
 *   consequence prompt remember what was on the screen.
 */

/** A person as a surface shows them. The same fields as `PersonView`. */
export type SurfacePerson = {
  id: string;
  name: string;
  isSelf: boolean;
};

/** What the writer stores. Already validated against its type's schema. */
export type NewTurnSurface = {
  type: string;
  version: number;
  payload: unknown;
};

/** A row as read back, before its payload has been trusted. */
export type StoredTurnSurface = NewTurnSurface;

/** iMessage notifications on the reader's lock screen. */
export type ResolvedImessageNotifications = {
  type: 'imessage_notifications';
  /** The clock on the lock screen, e.g. "1:47". Null when the moment has no particular time. */
  clockTime: string | null;
  /** The date under it, e.g. "Saturday, June 14". Null likewise. */
  dateLabel: string | null;
  /** Newest first, as the lock screen stacks them. Never empty. */
  notifications: Array<{ sender: SurfacePerson; text: string }>;
};

/** DMs in the phone's social app: one person's messages (`dm.surface.ts`). */
export type ResolvedDmMessages = {
  type: 'dm_messages';
  /** As on texts: the lock screen's clock, e.g. "1:47", or null. */
  clockTime: string | null;
  /** As on texts: e.g. "Saturday, June 14", or null. */
  dateLabel: string | null;
  /** Who it's from: someone the reader has met, never the reader. */
  sender: SurfacePerson;
  /** Newest first. Never empty. */
  messages: Array<{ text: string }>;
};

/**
 * A group chat in the texts app (`group.surface.ts`): several people's
 * messages in one named thread. The life game only.
 */
export type ResolvedGroupMessages = {
  type: 'group_messages';
  /** As on texts: the lock screen's clock, e.g. "1:47", or null. */
  clockTime: string | null;
  /** As on texts: e.g. "Saturday, June 14", or null. */
  dateLabel: string | null;
  /** The thread: stable for the life, with its name. */
  group: { id: string; name: string };
  /**
   * Everyone in the group when the beat was written, never the reader: every
   * sender is one. Set by `resolveGroup`; absent only on a value built
   * without it, where the senders stand in.
   */
  members?: SurfacePerson[];
  /** Newest first. Never empty. Senders are people in the life, never the reader. */
  messages: Array<{ sender: SurfacePerson; text: string }>;
};

/**
 * Money moving in tab, the phone's bank app (`bank.surface.ts`): someone paid
 * the reader, the reader paid someone, someone asks to be paid back, or the
 * reader bought something.
 */
export type ResolvedBankTransaction = {
  type: 'bank_transaction';
  kind: 'received' | 'sent' | 'request' | 'purchase';
  /** Who it's with: someone the reader has met, never the reader. Null for a purchase. */
  person: SurfacePerson | null;
  /** Where a purchase was made ("corner deli"). Null otherwise. */
  merchant: string | null;
  /** What it's for, in cents, always positive: 1800 is $18.00. */
  amountCents: number;
  /** An emoji and a few words: "🍕 pizza night". */
  note: string;
  /** Tickets: what they are ("2 tickets · ferry hall"). Null otherwise. */
  what: string | null;
  /** Tickets: when the event is ("tue, dec 15, 8 pm"). Null otherwise. */
  eventLabel: string | null;
  /** The plan in soon this ticket is for (phase 3). Always null for now. */
  planId: string | null;
  /** As on texts: the lock screen's clock and date, or null. */
  clockTime: string | null;
  dateLabel: string | null;
};

/** An email arriving on the reader's laptop (`email.surface.ts`). */
export type ResolvedEmail = {
  type: 'email';
  /**
   * Who it's from, as an inbox shows it: the name of someone the reader has
   * met, or a place ("study abroad office"). Never someone they haven't met.
   */
  from: string;
  /**
   * The person, when someone in the cast sent it (the met person it was
   * stored with, looked up now so a rename flows through); null for a place.
   */
  fromPerson: SurfacePerson | null;
  /** e.g. "1:31 am". Null when the moment has no particular time. */
  timeLabel: string | null;
  subject: string;
  body: string;
};

/** A boarding pass for a trip coming up, by the passport (`boarding-pass.surface.ts`). */
export type ResolvedBoardingPass = {
  type: 'boarding_pass';
  /** Airport codes and cities: "JFK" "new york" → "LIS" "lisbon". */
  fromCode: string;
  fromCity: string;
  toCode: string;
  toCity: string;
  /** As printed: "FRI 10/03", "9:40 PM". */
  dateLabel: string;
  boardsLabel: string;
  gate: string;
  seat: string;
  flight: string;
  /** How far off it is in the story: "six days from now". Null to leave it out. */
  whenLabel: string | null;
};

/** An invite in soon, the phone's calendar (`calendar-invite.surface.ts`). */
export type ResolvedCalendarInvite = {
  type: 'calendar_invite';
  /** Who invited the reader: someone they have met, never the reader. */
  from: SurfacePerson;
  /** Lowercase, short: "party at maya's". */
  title: string;
  /** The real date, `YYYY-MM-DD`, in `timeZone`. */
  date: string;
  /** 24-hour `HH:MM`, or null when no time was said. */
  time: string | null;
  /** "9:00 pm", or null. */
  timeLabel: string | null;
  /** The zone the date was worked out in: the reader's, or `UTC`. */
  timeZone: string;
  /** Worked out in UTC: the reader's zone wasn't known. */
  approximate: boolean;
  place: string | null;
  note: string | null;
  /** Who else is going: people the reader has met. Never the reader or the sender. */
  going: SurfacePerson[];
  /** The lock screen's clock when it arrived, e.g. "1:47", or null. */
  clockTime: string | null;
};

/** Every surface type the backend can serve. Grows by one member per new type. */
export type ResolvedSurface =
  | ResolvedImessageNotifications
  | ResolvedDmMessages
  | ResolvedBankTransaction
  | ResolvedEmail
  | ResolvedBoardingPass
  | ResolvedCalendarInvite
  | ResolvedGroupMessages;

/** A cast member the model may name on a surface. A subset of `CharacterContext`. */
export type SurfaceCastMember = {
  id: string;
  personId: string;
  isSelf: boolean;
};
