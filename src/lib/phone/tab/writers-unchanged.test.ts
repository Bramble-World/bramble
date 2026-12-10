import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import { allTurnParts, turnPromptFor, type TurnVars } from '@/lib/ai/prompts/turn.prompt';
import { DM_TYPE } from '@/lib/surfaces';

/**
 * tab joins the phone-apps writers and no others: every writer without phone
 * apps renders, caches and parses exactly what it did before tab existed.
 * The fingerprints below were taken from `dev` at 77f835a (DMs, #320), before
 * tab, with the same inputs.
 */
const MAYA = {
  id: 'maya-character',
  personId: 'p1',
  name: 'Maya',
  role: 'friend' as const,
  description: null,
  voice: null,
  want: null,
  avoids: null,
  isSelf: false,
};
const storyline: StorylineContext = {
  storyline: {
    id: 's1',
    title: 'The spare key',
    setting: 'a small college town',
    tone: 'wry',
    arcSummary: null,
    targetBeats: 20,
    openingId: null,
  },
  characters: [{ ...MAYA, id: 'self', personId: 'p0', name: 'Blossom', isSelf: true }, MAYA],
  relationships: [],
  timeline: Array.from({ length: 12 }, (_, i) => ({
    id: `e${i}`,
    narrativeOrder: (i + 1) * 1000,
    title: `Beat ${i}`,
    description: `Something happens at ${i}.`,
    stakes: null,
    origin: 'extracted' as const,
    occurredAt: null,
    participantCharacterIds: [MAYA.id],
  })),
  background: { storylineLevel: [], byCharacterId: {} },
  motifs: [],
};
const session: SessionContext = {
  sessionId: 'sess-1',
  storylineId: 's1',
  turns: [
    {
      turnOrder: 1,
      headline: 'Maya just texted you.',
      narrativeContent: 'You read it twice.',
      surfaceLines: ['On your phone, Maya: "are you up"'],
      choices: [],
      selectedChoiceLabel: 'Text back',
      selectedChoiceReply: 'yeah',
    },
  ],
};
const vars: TurnVars = {
  storyline,
  session,
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
};

/** A writer as the model sees it: its name, both halves of the prompt, its cache breaks and its schema. */
function fingerprint(episode: boolean, kinds: readonly string[]): string {
  const writer = turnPromptFor({ episode, kinds: kinds as never });
  const rendered = writer.render(vars);
  return createHash('sha256')
    .update(
      JSON.stringify({
        name: writer.name,
        system: rendered.system,
        prompt: rendered.prompt,
        cacheBreaks: rendered.cacheBreaks ?? null,
        schema: z.toJSONSchema(writer.schema),
      })
    )
    .digest('hex');
}

/**
 * The two email writers were then changed on purpose by post (#330: a choice
 * can answer an email, a rule and `reply`'s description), not by tab; their
 * fingerprints are from after that change. The two without email are as
 * before tab. All four were then changed on purpose by the story voice
 * (2026-12-09: `VOICE` in the system prompt, messier episode and ending
 * shapes), and are from after it. All four were changed on purpose again by
 * the reader's pronouns (2026-12-09: `renderReader`'s "## The reader" in the
 * user section, the system prompt untouched), and are from after that. And
 * all four by the reader's canon (2026-12-09: `renderAboutReader`'s "## About
 * the reader" beside it, the system prompt untouched), from after that. And
 * all four by no dashes (2026-12-09: `NO_DASHES_RULE` in `VOICE`, and no em
 * dash left in the prompts' own text, the cast's lines and the history's "On
 * your phone, ..." included, here in the fixture too), from after that. And
 * all four by texting profiles (2026-12-09: `VOICE`'s lines on slang,
 * abbreviations and profiles, and the reply rule, in the system prompt; this
 * cast has no profile), from after that. And all four by younger texting
 * (2026-12-10: `VOICE`'s lines on age, gender, mess and subtext and four real
 * exchanges, in the system prompt only; prompt, cache breaks and schema
 * checked identical to dev's), from after that.
 */
const BEFORE_TAB: Record<string, string> = {
  'turn.generate': '7378b92e2e0504e46eb3eb2710b4c1e0d724cbc75e73399612cca72e32e2efbb',
  'turn.generate.more_surfaces': 'dd55b76abdf4d6761aa1a5317e5b6b01e23bc70ff9797486de1abd951738e543',
  'turn.episode': '033a976aba05f9fdb0d57c51f2da17f8bb4ef2439bfa6981f9da4f485c2cf221',
  'turn.episode.more_surfaces': 'e5bbe29883d434a1f036069410d1dae9903a38d73e21c89909947db585ed9cc7',
};

describe('every writer without phone apps', () => {
  it('is byte for byte what it was before tab: prompt, cache breaks and schema', () => {
    const without = allTurnParts().filter((parts) => !parts.kinds.includes(DM_TYPE));
    expect(without).toHaveLength(4);
    for (const parts of without) {
      const name = turnPromptFor(parts).name;
      expect({ name, hash: fingerprint(parts.episode, parts.kinds) }).toEqual({
        name,
        hash: BEFORE_TAB[name],
      });
    }
  });
});
