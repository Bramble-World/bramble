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
      surfaceLines: ['On your phone — Maya: "are you up"'],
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
 * the reader" beside it, the system prompt untouched), from after that.
 */
const BEFORE_TAB: Record<string, string> = {
  'turn.generate': '42f5fa78b8b7a87e0d6cb3e015ece06d2e349e354297b6b36047a1d573a4e2e5',
  'turn.generate.more_surfaces': '38d0905524ade2f83605082e31142231169ceda83d1369230de2a655e9e71108',
  'turn.episode': '0e6201e9791e63074ea08ffe5811a99508897af51803d47daad3ca2ce422c0f0',
  'turn.episode.more_surfaces': 'd9a828c786cebdeb01dc2d780ee696717acfd536e8c88abea99dd359dc269208',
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
