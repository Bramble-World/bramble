import { describeLife, type LifeStats } from '@/lib/life/your-life';

/**
 * How the reader is doing lately ("your life", `src/lib/life/your-life.ts`),
 * as a prompt is shown it: one line of fixed words, never the numbers behind
 * them. Shared by the consequence step and the beat writer, so both read the
 * same words.
 */
export function renderYou(you: LifeStats): string[] {
  return ['## How the reader is lately', describeLife(you), ''];
}
