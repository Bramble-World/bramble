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
 * "1000. Title: description", the history's "On your phone, Maya: ...", here
 * in the fixture's `surfaceLines` too, and a person's standing as "- id (Maya):
 * ...") moved every pin, recomputed with the same file. Every cache break is still in the same place: the same count, each
 * before the same line.
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': '4e111e963339f34e',
  'turn.generate:life': '70d7c59a7840fc10',
  'turn.generate:paused': '4dd7336fcb0447bc',
  'turn.generate:closing': '9f31a8863a492e0f',
  'turn.generate:crossing': '3ed456a360aff479',
  'turn.generate:episode': '972e725e472d96da',
  'turn.generate.more_surfaces:plain': '68c0bdaa8a88cdd9',
  'turn.generate.more_surfaces:life': '9477b5e52698127a',
  'turn.generate.more_surfaces:paused': '15b71870f85ad8ac',
  'turn.generate.more_surfaces:closing': '1fc9486897e0ca90',
  'turn.generate.more_surfaces:crossing': '17f91de7564bbc18',
  'turn.generate.more_surfaces:episode': 'b94bcc905f65db68',
  'turn.episode:plain': '32119c066a4a8b27',
  'turn.episode:life': '5e803e8e543b124b',
  'turn.episode:paused': '1f8302bda916dda6',
  'turn.episode:closing': '6adcfd78e78c9eab',
  'turn.episode:crossing': '23e5c8a500fb2cf6',
  'turn.episode:episode': '193a9bbde7924f16',
  'turn.episode.more_surfaces:plain': '5ab83ae17a5101bb',
  'turn.episode.more_surfaces:life': 'f164bff0dad27784',
  'turn.episode.more_surfaces:paused': 'aaae8256684b3ac5',
  'turn.episode.more_surfaces:closing': 'd17b4975b0e9d25c',
  'turn.episode.more_surfaces:crossing': '4e09c24bf2b638e2',
  'turn.episode.more_surfaces:episode': '8449d6b4fe169ef7',
  'consequence.commit:plain': '0b9fb64d6bc2dc1a',
  'consequence.commit:life': '0698425ea66defd6',
  'consequence.commit:lifeYou': '8e1693ecc43b8b2e',
  'consequence.commit:duet': '4b5bc9fb161f2ac6',
  'consequence.duet:plain': 'b0f21072ac16379a',
  'consequence.duet:life': '93d56ff0ece1fe05',
  'consequence.duet:lifeYou': '6e5f010fd968210b',
  'consequence.duet:duet': '1c657365a3bed71d',
  'consequence.life:plain': '75026dbcc12e21c3',
  'consequence.life:life': 'a729a8e6edba427a',
  'consequence.life:lifeYou': '6f8cb71d34aa44c0',
  'consequence.life:duet': '5338dd5ecc0334b2',
  'consequence.duet.life:plain': 'db504fc22b0eb269',
  'consequence.duet.life:life': 'fdb29cf2b334e217',
  'consequence.duet.life:lifeYou': '73457cf79266ddea',
  'consequence.duet.life:duet': '1f3ec0d4e7a1f333',
  'consequence.life.you:plain': 'd65154dd6ae0575a',
  'consequence.life.you:life': '9c632c26a895edc4',
  'consequence.life.you:lifeYou': '6307f60c2ca3d903',
  'consequence.life.you:duet': '92d1cf4d2f90e4e0',
  'consequence.duet.life.you:plain': '342983a82419aa44',
  'consequence.duet.life.you:life': '50b5f6bb0757c7d3',
  'consequence.duet.life.you:lifeYou': '957240da9c063fa7',
  'consequence.duet.life.you:duet': 'd1953df8f36aa38e',
};

describe('everyone without phone apps', () => {
  it('is sent exactly the prompts, schemas and cache breaks they were before soon', () => {
    expect(unchangedFingerprints()).toStrictEqual(BEFORE_SOON);
  });
});
