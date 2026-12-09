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
 * The writers' system prompts are untouched by it; every consequence prompt,
 * plain and life (facts for everyone, the product owner's call), also gains
 * the canon's rules in its system prompt (and, on a story for two, that a
 * crossing beat never restates it) and `aboutReader` in its schema, the same
 * for every reader. `canon.prompt.test.ts` holds that the system prompts and
 * cache breaks are the same whatever the canon says.
 *
 * Then no dashes (2026-12-09, the product owner's call: em dashes read as an
 * instant AI giveaway): `NO_DASHES_RULE` in `VOICE` and in every consequence
 * system prompt, and every em dash taken out of the prompts' own text so the
 * model has none to mirror (the cast's "- Maya [id], role", the timeline's
 * "1000. Title: description", the history's "On your phone: Maya: ...", here
 * in the fixture's `surfaceLines` too) moved every pin, recomputed with the same
 * file. Every cache break is still in the same place: the same count, each
 * before the same line.
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': '5dfa2c3186e2bd24',
  'turn.generate:life': '911545857f94a34d',
  'turn.generate:paused': '6b2e1eac1c00ce5c',
  'turn.generate:closing': '844a410c10415af0',
  'turn.generate:crossing': '8ce66c91549befca',
  'turn.generate:episode': '855433cdc280662c',
  'turn.generate.more_surfaces:plain': 'a8d5ed1bccff27b8',
  'turn.generate.more_surfaces:life': '4fdfff3ee80aa152',
  'turn.generate.more_surfaces:paused': '78ec95123a6e2c85',
  'turn.generate.more_surfaces:closing': '75d82baa2e2724b1',
  'turn.generate.more_surfaces:crossing': 'a8c3695d42a56679',
  'turn.generate.more_surfaces:episode': '3d252330b9f07276',
  'turn.episode:plain': '8b2201df7e67646e',
  'turn.episode:life': '489ee69c81c705ae',
  'turn.episode:paused': '1b832c79c86813b2',
  'turn.episode:closing': 'ecb90afb400e1085',
  'turn.episode:crossing': '894056db0de8c706',
  'turn.episode:episode': '6ab89ec19d0f99e7',
  'turn.episode.more_surfaces:plain': '1acf66a2934ca02a',
  'turn.episode.more_surfaces:life': '2a00c554dcb0b5ed',
  'turn.episode.more_surfaces:paused': 'd72b323643f1673a',
  'turn.episode.more_surfaces:closing': '74c35f283dd51213',
  'turn.episode.more_surfaces:crossing': 'e629fa1f7da2be53',
  'turn.episode.more_surfaces:episode': '8b355bc875c63918',
  'consequence.commit:plain': '7302a7a029ead23a',
  'consequence.commit:life': 'c0b369f0f8a3becd',
  'consequence.commit:lifeYou': '8a0ab3b214a2b409',
  'consequence.commit:duet': '7adccfd100d75032',
  'consequence.duet:plain': 'ccc99b3bb5bf8839',
  'consequence.duet:life': '27b40d45af82d68f',
  'consequence.duet:lifeYou': '1cda46ab0611d60c',
  'consequence.duet:duet': '8ebbc426f05e1d6e',
  'consequence.life:plain': 'ed85337e8699f4c6',
  'consequence.life:life': '05200264b826100d',
  'consequence.life:lifeYou': '8aa012806f554100',
  'consequence.life:duet': 'ec5f850b30536349',
  'consequence.duet.life:plain': '5a48f85d14464f7b',
  'consequence.duet.life:life': '3da5f54125c69f41',
  'consequence.duet.life:lifeYou': 'd6f89f7d79b3274b',
  'consequence.duet.life:duet': 'c00a24538e082c75',
  'consequence.life.you:plain': '0ebd0cd62b76e0d0',
  'consequence.life.you:life': '154ea659a34e9c96',
  'consequence.life.you:lifeYou': 'd398b2f6d124f051',
  'consequence.life.you:duet': '943ce773540df08f',
  'consequence.duet.life.you:plain': 'ac5a98712f1679ef',
  'consequence.duet.life.you:life': '79cf3bc3c3ca42c0',
  'consequence.duet.life.you:lifeYou': '652b42d3173cf82d',
  'consequence.duet.life.you:duet': '1ef37ebb0e9863ee',
};

describe('everyone without phone apps', () => {
  it('is sent exactly the prompts, schemas and cache breaks they were before soon', () => {
    expect(unchangedFingerprints()).toStrictEqual(BEFORE_SOON);
  });
});
