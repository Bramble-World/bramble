import { describe, expect, it } from 'vitest';
import { unchangedFingerprints } from './__golden__/fingerprints';

/**
 * soon (phone apps, phase 3) adds a calendar invite to the phone-apps writer
 * and plans to the life consequence step. Everyone else's prompt, schema and
 * cache breaks must be byte for byte what they were: these are the
 * fingerprints of every other writer and consequence prompt, in every shape
 * it renders, computed on dev (6dbcc89, after tab) without soon with the same file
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
  'turn.generate.more_surfaces:plain': 'fd4a11b226187c73',
  'turn.generate.more_surfaces:life': 'c791bfe40264e84f',
  'turn.generate.more_surfaces:paused': 'd5ca0819f02298ad',
  'turn.generate.more_surfaces:closing': '871722cf2430b5fb',
  'turn.generate.more_surfaces:crossing': '94fb9dfa60f3b754',
  'turn.generate.more_surfaces:episode': 'bc8f5e5ef8bcd4e7',
  'turn.episode:plain': '256a2af2d0f9bd29',
  'turn.episode:life': 'ed23e296bbd1cc47',
  'turn.episode:paused': 'e3863f5fd4dbe6df',
  'turn.episode:closing': 'efa50c03a00a2265',
  'turn.episode:crossing': 'dd048744a6c1b18e',
  'turn.episode:episode': '67f2a25a250e131d',
  'turn.episode.more_surfaces:plain': '6e8b9da123b65f85',
  'turn.episode.more_surfaces:life': '33c01de9f3b9b50d',
  'turn.episode.more_surfaces:paused': 'b9237663cf0cb89c',
  'turn.episode.more_surfaces:closing': 'b8a7d81f13e0bc61',
  'turn.episode.more_surfaces:crossing': '96c7158fedfb9f09',
  'turn.episode.more_surfaces:episode': '7018074015bb3249',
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
