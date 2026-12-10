import { db } from '@/index';
import { answerTurn } from '../sessions.service';
import type { TurnWithChoices } from '../sessions.types';
import { insertTypedChoice } from '../sessions.writer';

/**
 * Answers a turn with a reply the reader typed, for tests that are about what
 * a typed reply does downstream (prompts, crossings): the typed row, then the
 * usual answer to it, with no moderation and no check that the beat takes a
 * typed reply. The route's own path is `answerTypedTurn`.
 */
export async function answerTyped(
  userId: string,
  turnId: string,
  words: string
): Promise<TurnWithChoices> {
  const choiceId = await insertTypedChoice(db, turnId, words);
  return answerTurn(userId, turnId, choiceId);
}
