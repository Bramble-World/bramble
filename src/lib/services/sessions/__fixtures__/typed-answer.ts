import { eq, max } from 'drizzle-orm';
import { db } from '@/index';
import { turnChoices } from '@/db/schema/tables';
import { answerTurn } from '../sessions.service';
import type { TurnWithChoices } from '../sessions.types';
import { TYPED_REPLY_LABEL } from '../typed-reply';

/**
 * Answers a turn with a reply the reader typed, for tests: the typed row
 * (after the choices offered), then the usual answer to it. The route that
 * does this for real, with moderation and in one transaction, comes later;
 * until then this is the only writer of typed rows.
 */
export async function answerTyped(
  userId: string,
  turnId: string,
  words: string
): Promise<TurnWithChoices> {
  const [last] = await db
    .select({ order: max(turnChoices.orderIndex) })
    .from(turnChoices)
    .where(eq(turnChoices.turnId, turnId));
  const [row] = await db
    .insert(turnChoices)
    .values({
      turnId,
      label: TYPED_REPLY_LABEL,
      reply: words,
      typed: true,
      orderIndex: (last?.order ?? -1) + 1,
    })
    .returning({ id: turnChoices.id });
  return answerTurn(userId, turnId, row.id);
}
