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
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': 'b127175f37ef6522',
  'turn.generate:life': '010a07672301ce65',
  'turn.generate:paused': '3cab9573ac9254a4',
  'turn.generate:closing': 'e6871c6cfe56fc07',
  'turn.generate:crossing': 'a75ec06ce70bcc2b',
  'turn.generate:episode': '92c035d843b6342a',
  'turn.generate.more_surfaces:plain': '9a8693364113c0e1',
  'turn.generate.more_surfaces:life': '98d8b24d8fe965b6',
  'turn.generate.more_surfaces:paused': '5d140a280e0760d8',
  'turn.generate.more_surfaces:closing': 'e2afcd8049f660d4',
  'turn.generate.more_surfaces:crossing': '8bceb4ed81032f7b',
  'turn.generate.more_surfaces:episode': 'ef29d8dedd769e2c',
  'turn.episode:plain': 'efca7bba75a610c3',
  'turn.episode:life': '7941bbc8256fddf6',
  'turn.episode:paused': 'e71b12e0b2d5c2e1',
  'turn.episode:closing': '4a3f24db2a0b6d6b',
  'turn.episode:crossing': 'db388ccd09d5ae35',
  'turn.episode:episode': 'cff116a26852bee5',
  'turn.episode.more_surfaces:plain': '75fce7abbe6bd45f',
  'turn.episode.more_surfaces:life': 'ddae0dcae332d589',
  'turn.episode.more_surfaces:paused': '82f9315926159f67',
  'turn.episode.more_surfaces:closing': '13fe12969b8bf068',
  'turn.episode.more_surfaces:crossing': '98db3cfa50714257',
  'turn.episode.more_surfaces:episode': '27f7ef43563633ab',
  'consequence.commit:plain': 'b7052851f704a767',
  'consequence.commit:life': 'e3e4d81a63d71c6b',
  'consequence.commit:lifeYou': 'f066e0052e895f9c',
  'consequence.commit:duet': '7d7db2cde0732ba2',
  'consequence.duet:plain': 'f9987cb5b2d82957',
  'consequence.duet:life': '2ee558b598b6f85a',
  'consequence.duet:lifeYou': 'dd03ce430105dbf8',
  'consequence.duet:duet': 'dbf00c9fb252ed12',
  'consequence.life:plain': '7c1859c526c37197',
  'consequence.life:life': '24579c965d807a59',
  'consequence.life:lifeYou': 'd97637d63f27db56',
  'consequence.life:duet': '1610c0ec48a6e98b',
  'consequence.duet.life:plain': '277e1ece2c84391b',
  'consequence.duet.life:life': 'c74ae860ce1a74d7',
  'consequence.duet.life:lifeYou': '53efa495eb4976cf',
  'consequence.duet.life:duet': 'e84cc645fb94cf7e',
  'consequence.life.you:plain': 'b23867962f49274e',
  'consequence.life.you:life': '3d90699af987de12',
  'consequence.life.you:lifeYou': '06f64204cae25a78',
  'consequence.life.you:duet': '47a2e8f8d0a93ef0',
  'consequence.duet.life.you:plain': '202755ba4de0f465',
  'consequence.duet.life.you:life': 'b37b3c03d7dfae94',
  'consequence.duet.life.you:lifeYou': '04d529011cb37c48',
  'consequence.duet.life.you:duet': '99645abfc82f95d1',
};

describe('everyone without phone apps', () => {
  it('is sent exactly the prompts, schemas and cache breaks they were before soon', () => {
    expect(unchangedFingerprints()).toStrictEqual(BEFORE_SOON);
  });
});
