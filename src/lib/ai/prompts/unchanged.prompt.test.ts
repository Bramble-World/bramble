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
 */
const BEFORE_SOON: Record<string, string> = {
  'turn.generate:plain': '2630cc342e37edb2',
  'turn.generate:life': '7c6ed94c7fa7438a',
  'turn.generate:paused': 'a13004b571081a14',
  'turn.generate:closing': 'c5b74b2087638996',
  'turn.generate:crossing': 'eebea28a77063277',
  'turn.generate:episode': 'd702f391ce3553b0',
  'turn.generate.more_surfaces:plain': '03b135ac90ad7a65',
  'turn.generate.more_surfaces:life': '0bb354d2f07466c3',
  'turn.generate.more_surfaces:paused': '5652274f31b3161a',
  'turn.generate.more_surfaces:closing': 'd5d1626849de928f',
  'turn.generate.more_surfaces:crossing': '648829f383af4ed0',
  'turn.generate.more_surfaces:episode': 'c8c32102ed698eaa',
  'turn.episode:plain': '0707eda372a941bc',
  'turn.episode:life': 'ff91120383dbc08a',
  'turn.episode:paused': '5963f78aa4fbe4e3',
  'turn.episode:closing': '83070f261413d6e6',
  'turn.episode:crossing': '0e388e8461aea8ce',
  'turn.episode:episode': 'c2a3625b5dadcfd1',
  'turn.episode.more_surfaces:plain': 'aaea750b2db0bd7f',
  'turn.episode.more_surfaces:life': '5fc801e71edbb301',
  'turn.episode.more_surfaces:paused': '281819067d58fb7f',
  'turn.episode.more_surfaces:closing': '9008d29ccd674855',
  'turn.episode.more_surfaces:crossing': '6c1e394242c1f94f',
  'turn.episode.more_surfaces:episode': 'c941dfc5467517b9',
  'consequence.commit:plain': '427971df7abb3273',
  'consequence.commit:life': '156f4db4994db725',
  'consequence.commit:lifeYou': '8af3405ecd8161a6',
  'consequence.commit:duet': 'cae5eab96a773418',
  'consequence.duet:plain': '974e7cb3e7cf6dcb',
  'consequence.duet:life': 'a329cc091cbf2bdf',
  'consequence.duet:lifeYou': '5ba81c656eb2bff7',
  'consequence.duet:duet': '358ea1fd1f969373',
  'consequence.life:plain': 'bbd84a5410b695c0',
  'consequence.life:life': 'd9d5faa935d36401',
  'consequence.life:lifeYou': '3b4f23ad255e96f7',
  'consequence.life:duet': '4e876b912ee7e467',
  'consequence.duet.life:plain': 'bbbf957529362b3c',
  'consequence.duet.life:life': '38dd01729f48146d',
  'consequence.duet.life:lifeYou': '7e0d0300bc1c64f5',
  'consequence.duet.life:duet': 'd02abe70ff20f804',
  'consequence.life.you:plain': 'efabadfb76249e5d',
  'consequence.life.you:life': '46d6b95c24f1895f',
  'consequence.life.you:lifeYou': '62287732bf2caa26',
  'consequence.life.you:duet': '895318354360bc49',
  'consequence.duet.life.you:plain': '6e4c538903662619',
  'consequence.duet.life.you:life': '6325212b4dca9791',
  'consequence.duet.life.you:lifeYou': '45b39e82ea77a547',
  'consequence.duet.life.you:duet': '4e878861be440450',
};

describe('everyone without phone apps', () => {
  it('is sent exactly the prompts, schemas and cache breaks they were before soon', () => {
    expect(unchangedFingerprints()).toStrictEqual(BEFORE_SOON);
  });
});
