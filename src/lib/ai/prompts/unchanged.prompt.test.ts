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
  'turn.generate:plain': 'b4799287a3adaeac',
  'turn.generate:life': 'a96150cc0756b3cf',
  'turn.generate:paused': 'fecf040cd7b66f64',
  'turn.generate:closing': 'd2be821cfca9f335',
  'turn.generate:crossing': '9ff4d6eb5f2363d1',
  'turn.generate:episode': 'b69decee2f1e05d7',
  'turn.generate.more_surfaces:plain': 'ada011d2d420a8ac',
  'turn.generate.more_surfaces:life': '85435dcd7b5e707a',
  'turn.generate.more_surfaces:paused': '280592c885ca04fd',
  'turn.generate.more_surfaces:closing': '620f8367ea624f6c',
  'turn.generate.more_surfaces:crossing': '5648b0ba5a4fc576',
  'turn.generate.more_surfaces:episode': 'a8c323e476d1e6a9',
  'turn.episode:plain': 'e1eae2d07de05400',
  'turn.episode:life': 'deb965b4d28170f4',
  'turn.episode:paused': '70e691759de6a3b5',
  'turn.episode:closing': '9212d43596b2d8a3',
  'turn.episode:crossing': '78800deb6ca8a085',
  'turn.episode:episode': '880cb70dfc56a6f8',
  'turn.episode.more_surfaces:plain': 'ab352a86d4d5755c',
  'turn.episode.more_surfaces:life': '5681b3771771e784',
  'turn.episode.more_surfaces:paused': '22c1ce72759ca0c6',
  'turn.episode.more_surfaces:closing': 'd314fc5d067fe1ab',
  'turn.episode.more_surfaces:crossing': 'a2e67f14984a8975',
  'turn.episode.more_surfaces:episode': '8a0a41fc4f08a10d',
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
