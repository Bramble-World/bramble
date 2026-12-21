import type { LifeTurnOutput } from '@/lib/ai/prompts/life-play.prompt';
import { ageNow, type CastKind } from './cast-kind';

/**
 * Small children don't text (the life game, unit B2c). The character's own
 * child (`kind: child`, cast-kind.ts) under `CHILD_TEXTS_FROM_AGE` never
 * sends anything: no texts, DMs or group messages, no email, no money and no
 * invite, and is never added to a group chat. From that age they do, like
 * anyone in the life. A child whose age isn't known is treated as too young.
 *
 * The writers are told (`TURN_SYSTEM`); this is the server's own check. A
 * situation that has such a child send is written again, told why, while a
 * write is left; the last one is kept with that child's messages and
 * membership taken out (`withoutChildSenders`), never shown as written.
 *
 * Pure: `play.service.ts` reads the life and stores what this decides.
 */
export const CHILD_TEXTS_FROM_AGE = 12;

type Member = { characterId: string; kind: CastKind | string | null; bornAtAge: number | null };

/** Whether this person can send anything yet, when the character is `characterAge`. */
export function textsYet(
  member: Pick<Member, 'kind' | 'bornAtAge'>,
  characterAge: number
): boolean {
  if (member.kind !== 'child') return true;
  const age = ageNow(member.bornAtAge, characterAge);
  return age !== null && age >= CHILD_TEXTS_FROM_AGE;
}

/** The character ids of everyone in the cast too young to send anything. */
export function tooYoungToText(cast: readonly Member[], characterAge: number): Set<string> {
  return new Set(
    cast.filter((member) => !textsYet(member, characterAge)).map((member) => member.characterId)
  );
}

type Resolve = (handle: string | null | undefined) => string | null | undefined;

/** The one person an email, a bank entry or an invite is from, by the surface written. */
function fromOf(written: LifeTurnOutput): string | null {
  switch (written.surfaceKind) {
    case 'email':
      return written.emailFromCharacterId;
    case 'bank_transaction':
      return written.bankCharacterId;
    case 'calendar_invite':
      return written.inviteFromCharacterId;
    default:
      return null;
  }
}

/**
 * Who of `tooYoung` a written situation has sending something or being added
 * to a group chat: character ids, each once. `resolve` reads the writer's
 * handle for someone in the life.
 */
export function childSenders(
  written: LifeTurnOutput,
  resolve: Resolve,
  tooYoung: ReadonlySet<string>
): string[] {
  if (tooYoung.size === 0 || written.surfaceKind === 'none') return [];
  const named = [
    ...written.notifications.map((n) => n.senderCharacterId),
    ...(written.surfaceKind === 'group_messages' ? written.groupMemberCharacterIds : []),
    fromOf(written),
  ];
  return [...new Set(named.flatMap((handle) => resolve(handle) ?? []))].filter((id) =>
    tooYoung.has(id)
  );
}

/**
 * The situation with everything `tooYoung` sent taken out: their messages,
 * their place in a new group, and a surface that is theirs alone (an email,
 * a bank entry, an invite), which becomes a plain beat. Nothing else changes.
 */
export function withoutChildSenders(
  written: LifeTurnOutput,
  resolve: Resolve,
  tooYoung: ReadonlySet<string>
): LifeTurnOutput {
  if (childSenders(written, resolve, tooYoung).length === 0) return written;
  const theirs = (handle: string | null | undefined) => {
    const id = resolve(handle);
    return !!id && tooYoung.has(id);
  };
  return {
    ...written,
    surfaceKind: theirs(fromOf(written)) ? 'none' : written.surfaceKind,
    notifications: written.notifications.filter((n) => !theirs(n.senderCharacterId)),
    groupMemberCharacterIds: written.groupMemberCharacterIds.filter((id) => !theirs(id)),
  };
}

/** Why such a writing was thrown away, told to the next write. Our words and the cast's names only. */
export function childTextsLine(names: readonly string[]): string {
  const who = names.length ? names.join(' and ') : 'a small child';
  return (
    `it had ${who} send a message, money or an invite, or be in a group chat. ` +
    `${who} is the character's child and under ${CHILD_TEXTS_FROM_AGE}: no phone yet. ` +
    `A child under ${CHILD_TEXTS_FROM_AGE} is only ever in the narrative. Have someone else send it, or let the situation arrive on nothing.`
  );
}
