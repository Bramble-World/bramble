import type { LifeTurnOutput } from '@/lib/ai/prompts/life-play.prompt';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import { actsFor, type ChoiceAct } from '@/lib/phone/acts';
import { addDays, weekdayOf } from '@/lib/phone/soon/dates';
import { fitToBalance } from '@/lib/phone/tab/ledger';
import {
  BANK_TYPE,
  BOARDING_PASS_TYPE,
  CALENDAR_INVITE_TYPE,
  DM_TYPE,
  EMAIL_TYPE,
  GROUP_TYPE,
  IMESSAGE_TYPE,
  groupFromModel,
  surfacesFromModel,
  type LifeSurfaceKind,
  type NewTurnSurface,
  type ResolvedSurface,
} from '@/lib/surfaces';
import { bankFromModel } from '@/lib/surfaces/bank.surface';
import { groupSenders } from '@/lib/surfaces/group.surface';
import { dateLabelOf } from './clock';
import { ADULT_AGE } from './guard';
import { placeGroup, type LifeGroup } from './groups';
import { maxBankCents } from './money';

/**
 * What a life's situation arrives on (the life game, unit B2b): the writer's
 * fields made into the same stored surfaces a story's beat has, by the same
 * code and the same checks, with two differences that are the point of it.
 *
 * - Every date is the life's own. The lock screen's date, a DM's, a bank
 *   entry's and a group chat's are stamped from the life's clock whatever the
 *   writer put; an invite's day is resolved against the life's date; a
 *   boarding pass's printed date is counted from it. Nothing here reads the
 *   real date.
 * - A surface this reader's phone can't show is written as what a story
 *   would have been written as for them: a DM as the same texts, and money,
 *   an invite, an email or a boarding pass as a plain beat.
 *
 * Pure: `play.service.ts` reads the life and stores what this returns.
 */

type Cast = Array<{ id: string; personId: string; name: string; isSelf: boolean }>;

export type LifeSurfaceContext = {
  /** What this reader's phone can show (`lifeSurfaceKinds`). */
  kinds: readonly LifeSurfaceKind[];
  /** Everyone in the life, the character included (`isSelf`). */
  cast: Cast;
  /** The date the beat is stamped with, after its jump. */
  date: string;
  /** The character's age and stage at that date. */
  age: number;
  stage: number;
  groups: readonly LifeGroup[];
  /** What the life's account can pay out now (`spendableCents`, money.ts): down to the overdraft floor when the money bar is empty. */
  spendableCents: number;
  newId: () => string;
};

const WEEKDAY_LABELS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/** A boarding pass's printed date, `inDays` days after `date` on the life's calendar: "SAT 03/09". */
export function tripDateLabel(date: string, inDays: number | null): string {
  const days = Math.min(60, Math.max(0, Math.round(inDays ?? 0)));
  const day = addDays(date, Number.isFinite(days) ? days : 0);
  return `${WEEKDAY_LABELS[weekdayOf(day)]} ${day.slice(5, 7)}/${day.slice(8, 10)}`;
}

/** The kind as this reader can be sent it: what a story would have been written as. */
function offered(kind: LifeSurfaceKind, kinds: readonly LifeSurfaceKind[]): LifeSurfaceKind {
  if (kinds.includes(kind)) return kind;
  return kind === DM_TYPE ? IMESSAGE_TYPE : 'none';
}

/**
 * The surfaces to store with a life's beat, the kind it ended up as, the
 * life's groups when this beat started or added to one (null when nothing
 * about them changed), and each choice's act in a phone app.
 */
export function buildLifeSurfaces(
  written: LifeTurnOutput,
  ctx: LifeSurfaceContext
): {
  kind: LifeSurfaceKind;
  surfaces: NewTurnSurface[];
  groups: LifeGroup[] | null;
  acts: Array<ChoiceAct | null>;
} {
  const others = ctx.cast.filter((member) => !member.isSelf);
  const who = idResolver(others.map((member) => member.id));
  const known = (id: string | null) => (id ? (who(id) ?? id) : id);
  // The life's date on everything that shows one.
  const dateLabel = dateLabelOf(ctx.date);
  const notifications = written.notifications.map((n) => ({
    ...n,
    senderCharacterId: who(n.senderCharacterId) ?? '',
  }));
  const texts = { clockTime: written.clockTime, dateLabel, notifications };
  type Built = ReturnType<typeof buildLifeSurfaces>;
  const none: Built = { kind: 'none', surfaces: [], groups: null, acts: [] };
  const asTexts = (): Built => {
    const surfaces = surfacesFromModel({ ...texts, surfaceKind: IMESSAGE_TYPE }, ctx.cast);
    return { ...none, kind: surfaces.length ? IMESSAGE_TYPE : 'none', surfaces };
  };

  const kind = offered(written.surfaceKind, ctx.kinds);
  switch (kind) {
    case 'none':
      return none;
    case IMESSAGE_TYPE:
      return asTexts();
    case DM_TYPE: {
      const surfaces = surfacesFromModel({ ...texts, surfaceKind: DM_TYPE }, ctx.cast);
      return surfaces.length ? { ...none, kind, surfaces } : none;
    }
    case GROUP_TYPE: {
      const group = idResolver(ctx.groups.map((g) => g.id));
      const placed = placeGroup(
        ctx.groups,
        {
          groupId: group(written.groupId) ?? null,
          name: written.groupName,
          members: written.groupMemberCharacterIds.flatMap((id) => who(id) ?? []),
          senders: groupSenders(texts, ctx.cast),
        },
        ctx.newId
      );
      const surface = placed ? groupFromModel(texts, ctx.cast, placed.group) : null;
      // No group to be in (one person, no name, too many groups): ordinary texts.
      if (!placed || !surface) return asTexts();
      const before = ctx.groups.find((g) => g.id === placed.group.id);
      const changed = !before || before.members.length !== placed.group.members.length;
      return { ...none, kind, surfaces: [surface], groups: changed ? placed.groups : null };
    }
    case EMAIL_TYPE: {
      const surfaces = surfacesFromModel(
        {
          ...texts,
          surfaceKind: EMAIL_TYPE,
          emailFromCharacterId: known(written.emailFromCharacterId),
          emailFrom: written.emailFrom,
          emailTimeLabel: written.emailTimeLabel,
          emailSubject: written.emailSubject,
          emailBody: written.emailBody,
        },
        ctx.cast
      );
      return surfaces.length ? { ...none, kind, surfaces } : none;
    }
    case BOARDING_PASS_TYPE: {
      const surfaces = surfacesFromModel(
        {
          ...texts,
          surfaceKind: BOARDING_PASS_TYPE,
          tripFromCode: written.tripFromCode,
          tripFromCity: written.tripFromCity,
          tripToCode: written.tripToCode,
          tripToCity: written.tripToCity,
          // Printed from the life's calendar, never the writer's or the real one.
          tripDateLabel: tripDateLabel(ctx.date, written.tripInDays),
          tripBoardsLabel: written.tripBoardsLabel,
          tripGate: written.tripGate,
          tripSeat: written.tripSeat,
          tripFlight: written.tripFlight,
          tripWhenLabel: written.tripWhenLabel,
        },
        ctx.cast
      );
      return surfaces.length ? { ...none, kind, surfaces } : none;
    }
    case BANK_TYPE: {
      const surface = bankFromModel(
        {
          bankKind: written.bankKind,
          bankCharacterId: known(written.bankCharacterId),
          bankMerchant: written.bankMerchant,
          bankAmount: written.bankAmount,
          bankNote: written.bankNote,
          bankWhat: written.bankWhat,
          bankWhen: written.bankWhen,
          clockTime: written.clockTime,
          dateLabel,
        },
        ctx.cast,
        // Real money for the stage; the everyday words only while under 18.
        { maxCents: maxBankCents(ctx.stage), everydayOnly: ctx.age < ADULT_AGE }
      );
      // Whatever the character pays is no bigger than the account can pay
      // out, and nothing at all when that is nothing.
      const { surfaces } = fitToBalance(surface ? [surface] : [], ctx.spendableCents, {
        ending: false,
      });
      if (surfaces.length === 0) return none;
      return {
        ...none,
        kind,
        surfaces,
        acts: actsFor(
          written.choices.map((choice) => choice.act),
          surfaces
        ),
      };
    }
    case CALENDAR_INVITE_TYPE: {
      const surfaces = surfacesFromModel(
        {
          ...texts,
          surfaceKind: CALENDAR_INVITE_TYPE,
          inviteFromCharacterId: known(written.inviteFromCharacterId),
          inviteTitle: written.inviteTitle,
          inviteDay: written.inviteDay,
          inviteWeekday: written.inviteWeekday,
          inviteInDays: written.inviteInDays,
          inviteMonth: written.inviteMonth,
          inviteDayOfMonth: written.inviteDayOfMonth,
          inviteTime: written.inviteTime,
          invitePlace: written.invitePlace,
          inviteNote: written.inviteNote,
          inviteGoingCharacterIds: written.inviteGoingCharacterIds.map((id) => who(id) ?? id),
        },
        ctx.cast,
        // "saturday" is the life's coming Saturday. The real moment and zone
        // are not read once `lifeDate` is given (`resolveWhen`).
        { now: new Date(0), timeZone: null, lifeDate: ctx.date }
      );
      if (surfaces.length === 0) return none;
      return {
        ...none,
        kind,
        surfaces,
        acts: actsFor(
          written.choices.map((choice) => choice.act),
          surfaces
        ),
      };
    }
    default:
      return none;
  }
}

/** In a word, what each kind of bank surface did: the money bar's reason on a bank beat. */
const BANK_REASONS = {
  received: 'received',
  sent: 'sent',
  purchase: 'bought',
  request: 'paid',
} as const;

/**
 * What a bank surface on an answered beat moved, in cents, signed: in for
 * money received, out for money sent or spent, and a request only when the
 * choice picked paid it. Zero for a beat with no money on it. `reason` is the
 * word for it, which is the money bar's reason on that beat: the bank's, not
 * the outcome writer's.
 */
export function bankMoved(
  surfaces: readonly ResolvedSurface[],
  picked: { type: string; surface: number } | null | undefined
): { cents: number; reason: string | null } {
  let cents = 0;
  let reason: string | null = null;
  surfaces.forEach((surface, index) => {
    if (surface.type !== BANK_TYPE) return;
    const paid = picked?.type === 'bank_pay' && picked.surface === index;
    if (surface.kind === 'request' && !paid) return;
    cents += surface.kind === 'received' ? surface.amountCents : -surface.amountCents;
    reason = BANK_REASONS[surface.kind];
  });
  return { cents, reason: cents === 0 ? null : reason };
}

/** `bankMoved`'s cents alone. */
export function bankMovedCents(
  surfaces: readonly ResolvedSurface[],
  picked: { type: string; surface: number } | null | undefined
): number {
  return bankMoved(surfaces, picked).cents;
}

/**
 * Every word of a written situation that could reach a screen or be kept: for
 * the age check and the twist guard, which read all of it or nothing. A new
 * field a life can show goes here.
 */
export function lifeBeatWords(written: LifeTurnOutput): Array<string | null> {
  return [
    written.headline,
    written.narrative,
    // The writer's own, like every label below: nothing here is server-made.
    written.clockTime,
    ...written.notifications.map((n) => n.text),
    written.groupName,
    written.emailFrom,
    written.emailTimeLabel,
    written.emailSubject,
    written.emailBody,
    written.bankMerchant,
    written.bankNote,
    written.bankWhat,
    written.bankWhen,
    written.inviteTitle,
    written.invitePlace,
    written.inviteNote,
    written.inviteTime,
    written.tripFromCity,
    written.tripToCity,
    written.tripWhenLabel,
    written.tripBoardsLabel,
    written.tripGate,
    written.tripSeat,
    written.tripFlight,
    written.tripFromCode,
    written.tripToCode,
    ...written.choices.flatMap((choice) => [
      choice.label,
      choice.description,
      choice.reply,
      choice.hint,
      choice.fact,
    ]),
  ];
}

/** The person ids of everyone a beat's surfaces put in front of the character. */
export function peopleOn(surfaces: readonly ResolvedSurface[]): string[] {
  const ids = surfaces.flatMap((surface): string[] => {
    switch (surface.type) {
      case IMESSAGE_TYPE:
        return surface.notifications.map((n) => n.sender.id);
      case GROUP_TYPE:
        return surface.messages.map((m) => m.sender.id);
      case DM_TYPE:
        return [surface.sender.id];
      case EMAIL_TYPE:
        return surface.fromPerson ? [surface.fromPerson.id] : [];
      case BANK_TYPE:
        return surface.person ? [surface.person.id] : [];
      case CALENDAR_INVITE_TYPE:
        return [surface.from.id, ...surface.going.map((person) => person.id)];
      default:
        return [];
    }
  });
  return [...new Set(ids)];
}
