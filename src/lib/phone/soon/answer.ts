import type { Executor } from '@/lib/services/executor';
import { track } from '@/lib/analytics/analytics';
import { CALENDAR_INVITE_TYPE } from '@/lib/surfaces/calendar-invite.surface';
import type { ActContext } from '../apply-act';
import { insertPlan } from './plans';
import { localDate } from './dates';

/**
 * soon's acts: a beat's calendar invite answered through its choices
 * (`calendar_accept`, `calendar_decline`), applied in the answer's own
 * transaction (`src/lib/phone/apply-act.ts`).
 *
 * Accepting puts it on the player's calendar (`accepted`). Saying no is kept
 * too (`declined`), never shown on the calendar, so the story's later beats
 * on that day can know the player said no. Both carry the invite's own date,
 * worked out when the beat was written, and only the people it names, who
 * the player had met. Answered once: a second write for the same beat is a
 * no-op (`insertPlan`).
 */
export async function answerInvite(
  tx: Executor,
  { userId, turn, storylineId, surface }: ActContext,
  status: 'accepted' | 'declined'
): Promise<void> {
  if (surface.type !== CALENDAR_INVITE_TYPE) return;
  // Answered after its day had gone by (a beat left open for days): nothing
  // to put on the calendar.
  // In a life (the life game) the day is the life's own: the invite was dated
  // against the beat's date, and it is answered on that same date.
  const today = turn.lifeDate ?? localDate(new Date(), surface.timeZone);
  if (surface.date < today) return;
  const added = await insertPlan(tx, {
    userId,
    storylineId,
    sessionId: turn.sessionId,
    turnId: turn.id,
    source: 'invite',
    status,
    title: surface.title,
    place: surface.place,
    note: surface.note,
    fromPersonId: surface.from.id,
    date: surface.date,
    time: surface.time,
    timeZone: surface.timeZone,
    approximate: surface.approximate,
    personIds: [surface.from.id, ...surface.going.map((p) => p.id)],
  });
  if (added) {
    await track(userId, { name: 'calendar_invite_answered', properties: { outcome: status } });
  }
}
