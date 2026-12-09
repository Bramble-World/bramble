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
 *
 * Then the reader's canon (2026-12-09, `renderAboutReader`: a "## About the
 * reader" section in the user section of every writer and consequence prompt,
 * here the "nothing known yet" version with the romance rule, as the fixture's
 * reader has no canon) moved every pin again, recomputed with the same file.
 * The writers' system prompts are untouched by it; the life consequence
 * prompts (`consequence.life*`, `consequence.duet.life*`) also gain the canon's
 * rules in their system prompt and `aboutReader` in their schema, the same
 * for every reader. `canon.prompt.test.ts` holds that the system prompts and
 * cache breaks are the same whatever the canon says.
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': '64d65209228483a2',
  'turn.generate:life': '3d6103ab5b7d7d37',
  'turn.generate:paused': 'fbf2cff007de1c00',
  'turn.generate:closing': '792b6cf70d42c74f',
  'turn.generate:crossing': 'f636fc0a2f6194e7',
  'turn.generate:episode': '560f434ff7bcd3b8',
  'turn.generate.more_surfaces:plain': '6a472a2203b82605',
  'turn.generate.more_surfaces:life': '8a8afb713c72f2b2',
  'turn.generate.more_surfaces:paused': '1dce1ef1a08a9e4c',
  'turn.generate.more_surfaces:closing': '4ba7662a1397f0e9',
  'turn.generate.more_surfaces:crossing': '358f294b5a1417a9',
  'turn.generate.more_surfaces:episode': 'e070dd0422003c93',
  'turn.episode:plain': 'f32b67a5af292fc0',
  'turn.episode:life': 'cfd654975502ccf5',
  'turn.episode:paused': 'a2300fac6b5a79a7',
  'turn.episode:closing': '9cfcfdd323910d26',
  'turn.episode:crossing': '722134d61e52d1d6',
  'turn.episode:episode': 'ef2b379f220717c2',
  'turn.episode.more_surfaces:plain': 'cbad4034666e72b8',
  'turn.episode.more_surfaces:life': '363c4e528736c064',
  'turn.episode.more_surfaces:paused': 'ab8247d5b1e394d9',
  'turn.episode.more_surfaces:closing': '66674e9024f015d9',
  'turn.episode.more_surfaces:crossing': '983722ae84aaec57',
  'turn.episode.more_surfaces:episode': 'e5b703a566cf3501',
  'consequence.commit:plain': '00ef230df8ec053e',
  'consequence.commit:life': '4952acb644dfa49a',
  'consequence.commit:lifeYou': '436f0f8b4671c558',
  'consequence.commit:duet': 'a12b3890f72515f8',
  'consequence.duet:plain': '3595c1acb233d204',
  'consequence.duet:life': '6303b702631a486a',
  'consequence.duet:lifeYou': 'b5615c4472fb1c1c',
  'consequence.duet:duet': 'b7dd5b6392121741',
  'consequence.life:plain': '2a8615555918b1cd',
  'consequence.life:life': 'a0cb65971cb9c6b7',
  'consequence.life:lifeYou': 'f83ca1c7bd9a4c8e',
  'consequence.life:duet': '8ac4f08710d46395',
  'consequence.duet.life:plain': 'a7843a67ee177f7e',
  'consequence.duet.life:life': '0de496fcaa90f564',
  'consequence.duet.life:lifeYou': '904468e03c10d072',
  'consequence.duet.life:duet': '5ee0f09209b67d42',
  'consequence.life.you:plain': 'd83aba068fe3888b',
  'consequence.life.you:life': 'ed5a1cf147c13f55',
  'consequence.life.you:lifeYou': 'f44d7b11a6043f11',
  'consequence.life.you:duet': 'bfd6af444d15b54b',
  'consequence.duet.life.you:plain': 'b90cd55a5939addf',
  'consequence.duet.life.you:life': 'a031c5fa84daf442',
  'consequence.duet.life.you:lifeYou': '73101403790a12e8',
  'consequence.duet.life.you:duet': '5898a1f602303271',
};

describe('everyone without phone apps', () => {
  it('is sent exactly the prompts, schemas and cache breaks they were before soon', () => {
    expect(unchangedFingerprints()).toStrictEqual(BEFORE_SOON);
  });
});
