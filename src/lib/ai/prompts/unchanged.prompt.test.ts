import { describe, expect, it } from 'vitest';
import { unchangedFingerprints } from './__golden__/fingerprints';

/**
 * soon (phone apps, phase 3) adds a calendar invite to the phone-apps writer
 * and plans to the life consequence step. Everyone else's prompt, schema and
 * cache breaks must be byte for byte what they were: these are the
 * fingerprints of every other writer and consequence prompt, in every shape
 * it renders, computed on dev (cbc928f, after tab and post) without soon with the same file
 * (`__golden__/fingerprints.ts`). A change to any of them is a change to
 * what those readers are sent, and has to be made here on purpose.
 *
 * Changed on purpose since: the story voice (2026-12-09, `VOICE` in every
 * writer's system prompt, messier episode and ending shapes and season arc
 * lines) moved every `turn.*` pin, recomputed with the same file. The
 * consequence prompts are untouched, and their pins are as they were.
 *
 * Then the reader's pronouns (2026-12-09, `renderReader`: a "## The reader"
 * section in the user section of every writer and consequence prompt, here
 * the "gender not known" line, as the fixture's reader gave none) moved every
 * pin, `turn.*` and `consequence.*`, recomputed with the same file. The system
 * prompts are untouched by it; `you.prompt.test.ts` holds that for every
 * pronoun value.
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': 'f5c1902cf3375094',
  'turn.generate:life': 'ea377a1086c141d5',
  'turn.generate:paused': '3201c59028062e10',
  'turn.generate:closing': 'a724ebde3dec0ca8',
  'turn.generate:crossing': 'b37325b4899782de',
  'turn.generate:episode': 'e3cb67b872d58235',
  'turn.generate.more_surfaces:plain': '40b7c11fde5b047a',
  'turn.generate.more_surfaces:life': '8d73c7c7d27cff14',
  'turn.generate.more_surfaces:paused': 'b9dfbaccfa70cd1c',
  'turn.generate.more_surfaces:closing': 'e815f55635d6ef32',
  'turn.generate.more_surfaces:crossing': 'e882dffb497d698c',
  'turn.generate.more_surfaces:episode': '15685593630395f7',
  'turn.episode:plain': '57864f86ae6545b6',
  'turn.episode:life': '0434bc50503d1fc0',
  'turn.episode:paused': '8505868f03994407',
  'turn.episode:closing': 'f1825bb266ae5136',
  'turn.episode:crossing': '08ddac88d4d87c71',
  'turn.episode:episode': '7c66b916a3161445',
  'turn.episode.more_surfaces:plain': '26d8d2e9431cba46',
  'turn.episode.more_surfaces:life': 'a05cb36f98be78e1',
  'turn.episode.more_surfaces:paused': '640c8f58afbbc71a',
  'turn.episode.more_surfaces:closing': 'f1c25a8a5e1159a5',
  'turn.episode.more_surfaces:crossing': 'd022dd7c95fc6d1e',
  'turn.episode.more_surfaces:episode': '8bdf6236a69a36d2',
  'consequence.commit:plain': '67469decc308b42c',
  'consequence.commit:life': '8d44c55fc1c8b716',
  'consequence.commit:lifeYou': 'd36f5783b001852c',
  'consequence.commit:duet': '196eb9a3f96e3753',
  'consequence.duet:plain': '697bed5beac7e10a',
  'consequence.duet:life': 'b95158f30d03ab12',
  'consequence.duet:lifeYou': '9087bec2dbd84c3a',
  'consequence.duet:duet': 'f34a812d8d96c779',
  'consequence.life:plain': '628e53db60399087',
  'consequence.life:life': 'a42e3a0b7062e5ef',
  'consequence.life:lifeYou': 'dd5df6351cab3165',
  'consequence.life:duet': '864907932f3b814d',
  'consequence.duet.life:plain': '31f30e79fe63f7db',
  'consequence.duet.life:life': 'eaeda21562a66776',
  'consequence.duet.life:lifeYou': '2af4bf13e015bd3d',
  'consequence.duet.life:duet': '52c0180d8977ecaa',
  'consequence.life.you:plain': 'ecd8eeec3da1fc8d',
  'consequence.life.you:life': '4acc21d51dad53a8',
  'consequence.life.you:lifeYou': '224a2e956c4e0fd8',
  'consequence.life.you:duet': '0c50368aa9971fe5',
  'consequence.duet.life.you:plain': '994d3d8164667512',
  'consequence.duet.life.you:life': '960e8f358b1a9b25',
  'consequence.duet.life.you:lifeYou': 'c0139c2c41e93cf7',
  'consequence.duet.life.you:duet': '10cf94f9bd2013d1',
};

describe('everyone without phone apps', () => {
  it('is sent exactly the prompts, schemas and cache breaks they were before soon', () => {
    expect(unchangedFingerprints()).toStrictEqual(BEFORE_SOON);
  });
});
