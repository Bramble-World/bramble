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
 * Then texting profiles (2026-12-09, `VOICE`'s lines on slang, abbreviations and
 * each person's profile, and the reader's replies kept in their own style)
 * moved every `turn.*` pin, recomputed with the same file. The fixture's cast
 * has no profile, so the user sections are as they were; the consequence
 * prompts are untouched, and their pins are as they were.
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': '98ec38a13799ac6d',
  'turn.generate:life': 'd8116e83db4dda07',
  'turn.generate:paused': '61aa6395275322d8',
  'turn.generate:closing': 'f5dac0e8621fd2a3',
  'turn.generate:crossing': '8d0ed34fa0ea803a',
  'turn.generate:episode': 'b171acc50c4c360f',
  'turn.generate.more_surfaces:plain': '5a76cbcbe9f05a4d',
  'turn.generate.more_surfaces:life': '05d9459405629827',
  'turn.generate.more_surfaces:paused': '5f7eee0757928a5a',
  'turn.generate.more_surfaces:closing': '8a76ff8d52ebf798',
  'turn.generate.more_surfaces:crossing': '48fda0d2a6b08394',
  'turn.generate.more_surfaces:episode': '38d9aea9945e8e32',
  'turn.episode:plain': 'f76c4f984077acb1',
  'turn.episode:life': '97e0575a47cbbaaf',
  'turn.episode:paused': 'b27060135a926a60',
  'turn.episode:closing': '5c35d3b05f298078',
  'turn.episode:crossing': '99eab341387d1893',
  'turn.episode:episode': 'a370788e89b5cd32',
  'turn.episode.more_surfaces:plain': 'eee3ea57715e1177',
  'turn.episode.more_surfaces:life': '8ae25949801354ff',
  'turn.episode.more_surfaces:paused': '1c28789486e42ba7',
  'turn.episode.more_surfaces:closing': '21b2fcfc1d77c309',
  'turn.episode.more_surfaces:crossing': 'f2117cf3250e253b',
  'turn.episode.more_surfaces:episode': 'd7dc7dfcf0aea90a',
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
