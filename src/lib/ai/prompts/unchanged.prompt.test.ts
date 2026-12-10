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
 *
 * Then texting profiles (2026-12-09, `VOICE`'s lines on slang, abbreviations and
 * each person's profile, slang at most once per person per beat, the profile
 * never over the safety lines, and the reader's replies kept in their own
 * style) moved every `turn.*` pin, recomputed with the same file. The fixture's
 * cast has no profile, so the user sections are as they were; the consequence
 * prompts are untouched by it, and their pins are as they were.
 *
 * Then younger texting (2026-12-10, the product owner's call: texts were
 * "still a little too sterile"): `VOICE`'s lines on age (14 to 22, read from
 * the cast; adults as adults), gender (from pronouns, never a costume), mess,
 * specifics and subtext, the line for someone with no profile, and four real
 * exchanges, all in the system prompt, moved every `turn.*` pin, recomputed
 * with the same file. The user prompts, cache breaks (the same count, each in
 * the same place) and schemas of every writer, phone apps included, were
 * checked identical to dev's; the consequence prompts are untouched, and their
 * pins are as they were.
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': 'a3371e4f2641524a',
  'turn.generate:life': '5ea964d8e65d5cc2',
  'turn.generate:paused': '58bc6df21cca751f',
  'turn.generate:closing': 'e382568acb495ce2',
  'turn.generate:crossing': '0616f640cef13ffd',
  'turn.generate:episode': '695d119fac383679',
  'turn.generate.more_surfaces:plain': '5f0657cc6925687c',
  'turn.generate.more_surfaces:life': 'd9a87b38a8d2ca3c',
  'turn.generate.more_surfaces:paused': '448410dacc816df2',
  'turn.generate.more_surfaces:closing': '98a820c90a6dcd84',
  'turn.generate.more_surfaces:crossing': 'c139f1104cc5edfd',
  'turn.generate.more_surfaces:episode': 'd906e0d2ac2ee212',
  'turn.episode:plain': '6014d50afd413fc1',
  'turn.episode:life': '9b1d497252129479',
  'turn.episode:paused': '79bfc8b2e7b63818',
  'turn.episode:closing': '7e445f5f5d96cb1c',
  'turn.episode:crossing': 'd5ef1ca6ee426ef4',
  'turn.episode:episode': 'a801db8ef5f2b5de',
  'turn.episode.more_surfaces:plain': '595a66d7fe090615',
  'turn.episode.more_surfaces:life': 'fdb0c74ab61de303',
  'turn.episode.more_surfaces:paused': '4ff8662a3a3f72b7',
  'turn.episode.more_surfaces:closing': 'd36db206834090b4',
  'turn.episode.more_surfaces:crossing': '1cbd15046cb7afdf',
  'turn.episode.more_surfaces:episode': '2caec9cf554571dd',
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
