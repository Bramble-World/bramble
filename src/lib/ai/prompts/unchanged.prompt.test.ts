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
 * Then texting profiles (2026-12-09, `VOICE`'s lines on slang, abbreviations and
 * each person's profile, and the reader's replies kept in their own style)
 * moved every `turn.*` pin, recomputed with the same file. The fixture's cast
 * has no profile, so the user sections are as they were; the consequence
 * prompts are untouched by it, and their pins are as they were.
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': 'e6efe2a880f57dfc',
  'turn.generate:life': '388a70403cfd9e3c',
  'turn.generate:paused': 'e3650839c8a778f3',
  'turn.generate:closing': '6b7c08858f6e4157',
  'turn.generate:crossing': 'b10ae1af9962be27',
  'turn.generate:episode': 'c5459405cac7ce73',
  'turn.generate.more_surfaces:plain': 'dcb63be0d8dfa0df',
  'turn.generate.more_surfaces:life': 'f3dab910687a555a',
  'turn.generate.more_surfaces:paused': '2fa9859fb8ea75f9',
  'turn.generate.more_surfaces:closing': '20268457e49bb9d1',
  'turn.generate.more_surfaces:crossing': 'b67a953d3a5349a4',
  'turn.generate.more_surfaces:episode': 'ef777006378dfd71',
  'turn.episode:plain': '215da53594decd9e',
  'turn.episode:life': '9ac51ab2bbb731c0',
  'turn.episode:paused': 'e3543288fef49666',
  'turn.episode:closing': '18fa8c47ec16332c',
  'turn.episode:crossing': 'ce36fd8612073062',
  'turn.episode:episode': '6c16c480f60fb9c1',
  'turn.episode.more_surfaces:plain': '150e162327eb1ec1',
  'turn.episode.more_surfaces:life': 'e4786a209040d036',
  'turn.episode.more_surfaces:paused': '39a4aedea4b48416',
  'turn.episode.more_surfaces:closing': 'f4eccb5fd29fd20b',
  'turn.episode.more_surfaces:crossing': '1151047151daab93',
  'turn.episode.more_surfaces:episode': 'f8640ed0a6489de7',
  'consequence.commit:plain': 'c6232cd4aac67ca6',
  'consequence.commit:life': '72e479255459998e',
  'consequence.commit:lifeYou': 'c97cb11988fefb06',
  'consequence.commit:duet': '4c2363ee0b12c1f1',
  'consequence.duet:plain': 'b149681c857f486a',
  'consequence.duet:life': '2cbf1f8404eb93e5',
  'consequence.duet:lifeYou': '7b08e7f6f56c4b99',
  'consequence.duet:duet': 'a80c4d33bd6ffec8',
  'consequence.life:plain': '933f4de0e88ea766',
  'consequence.life:life': '803b91ef10a75779',
  'consequence.life:lifeYou': '3982315aa4c8afc1',
  'consequence.life:duet': '16465cdfc56a2ed0',
  'consequence.duet.life:plain': 'bdcb11746fb99d56',
  'consequence.duet.life:life': '2e62519e7dd707b4',
  'consequence.duet.life:lifeYou': '689e8133a7a19b56',
  'consequence.duet.life:duet': '3c6aee699cb8b94e',
  'consequence.life.you:plain': '1f848387e02d126c',
  'consequence.life.you:life': 'dfeb3a2355fcb87f',
  'consequence.life.you:lifeYou': '78d5e1092bae2798',
  'consequence.life.you:duet': 'd86e7de93c0d9e01',
  'consequence.duet.life.you:plain': 'dea087d5ee9fc64e',
  'consequence.duet.life.you:life': 'b1f8184f05911c12',
  'consequence.duet.life.you:lifeYou': 'e741d9c167f06589',
  'consequence.duet.life.you:duet': '2351af60b47451a9',
};

describe('everyone without phone apps', () => {
  it('is sent exactly the prompts, schemas and cache breaks they were before soon', () => {
    expect(unchangedFingerprints()).toStrictEqual(BEFORE_SOON);
  });
});
