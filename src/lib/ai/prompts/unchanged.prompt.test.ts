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
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': '24be955997a3551b',
  'turn.generate:life': '8e4837da819ad961',
  'turn.generate:paused': '81636f03205082cf',
  'turn.generate:closing': 'a96cae9d609ff9e8',
  'turn.generate:crossing': '11be2adcacd679ee',
  'turn.generate:episode': '206f3f05bde50310',
  'turn.generate.more_surfaces:plain': '5b6ac7e0509ffa26',
  'turn.generate.more_surfaces:life': '92c587baea121e17',
  'turn.generate.more_surfaces:paused': '2f6f550d93d4518b',
  'turn.generate.more_surfaces:closing': 'af9ff5b3ad419a1d',
  'turn.generate.more_surfaces:crossing': 'd00ed374c87fc04d',
  'turn.generate.more_surfaces:episode': '06cead2d3d2d0314',
  'turn.episode:plain': '256a2af2d0f9bd29',
  'turn.episode:life': 'ed23e296bbd1cc47',
  'turn.episode:paused': 'e3863f5fd4dbe6df',
  'turn.episode:closing': 'efa50c03a00a2265',
  'turn.episode:crossing': 'dd048744a6c1b18e',
  'turn.episode:episode': '67f2a25a250e131d',
  'turn.episode.more_surfaces:plain': 'fc8c21d64c20a780',
  'turn.episode.more_surfaces:life': 'e4e6e53c2c26a224',
  'turn.episode.more_surfaces:paused': 'ed13678cec4349dd',
  'turn.episode.more_surfaces:closing': 'c66cf7f13b7c54bb',
  'turn.episode.more_surfaces:crossing': '6a558a5042622a24',
  'turn.episode.more_surfaces:episode': 'f7bb3ebed5166072',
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
