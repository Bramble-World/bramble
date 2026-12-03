import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import { turnPrompt, type TurnVars } from './turn.prompt';
import type { PromptStanding } from './standings';
import { shortId } from './short-ids';

const SELF = {
  id: 'self-character',
  personId: 'p0',
  name: 'Blossom',
  role: 'protagonist' as const,
  description: null,
  voice: null,
  want: null,
  avoids: null,
  isSelf: true,
};
const MAYA = {
  ...SELF,
  id: 'maya-character',
  personId: 'p1',
  name: 'Maya',
  role: 'supporting' as const,
  isSelf: false,
};

// Long enough that the timeline carries cache breaks.
const storyline: StorylineContext = {
  storyline: {
    id: 's1',
    title: 'The spare key',
    setting: null,
    tone: null,
    arcSummary: null,
    targetBeats: 20,
    openingId: null,
  },
  characters: [SELF, MAYA],
  relationships: [
    {
      id: 'r1',
      characterAId: SELF.id,
      characterBId: MAYA.id,
      relationshipType: 'friend',
      baselineDynamic: null,
      currentDynamic: null,
      states: [],
    },
  ],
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
      headline: 'Maya texts.',
      narrativeContent: 'You read it twice.',
      surfaceLines: [],
      selectedChoiceLabel: 'Tell her the truth',
      selectedChoiceReply: null,
    } as SessionContext['turns'][number],
  ],
};

const vars: TurnVars = {
  storyline,
  session,
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
};

const maya: PromptStanding = {
  characterId: MAYA.id,
  name: 'Maya',
  standing: { closeness: 72, trust: 31, tension: 58 },
  line: 'still a bit hurt about the party',
  memory: 'you covered for her with her mom',
  facts: ['you read the texts'],
};

describe('the beat writer with life state', () => {
  it('is exactly the usual prompt when no standings are given', () => {
    const usual = turnPrompt.render(vars);
    expect(turnPrompt.render({ ...vars, standings: [] })).toEqual(usual);
    expect(usual.prompt).not.toContain('How they see the reader');
    expect(usual.system).not.toContain('How they see the reader');
  });

  it('never changes the system prompt: the rules travel with the standings', () => {
    const usual = turnPrompt.render(vars);
    const life = turnPrompt.render({ ...vars, standings: [maya] });
    expect(life.system).toBe(usual.system);
  });

  it('shows each person in words after the playthrough, before where the story is', () => {
    const { prompt } = turnPrompt.render({ ...vars, standings: [maya] });

    const section = prompt.indexOf('## How they see the reader');
    expect(section).toBeGreaterThan(prompt.indexOf('## This playthrough so far'));
    expect(section).toBeLessThan(prompt.indexOf('## Where the story is'));
    expect(prompt).toContain(
      `- ${shortId(MAYA.id)} — Maya: closeness high, trust low, tension middling`
    );
    expect(prompt).toContain('now: still a bit hurt about the party');
    expect(prompt).toContain('remembers: you covered for her with her mom');
    expect(prompt).toContain('knows: you read the texts');
    // The hidden numbers never reach the model.
    expect(prompt).not.toMatch(/\b(72|31|58)\b/);
  });

  it('puts its rules just before the standings, and only with them', () => {
    const { prompt } = turnPrompt.render({ ...vars, standings: [maya] });
    const rules = prompt.indexOf("The people below are part of the reader's ongoing life.");
    expect(rules).toBeGreaterThan(prompt.indexOf('## This playthrough so far'));
    expect(rules).toBeLessThan(prompt.indexOf('## How they see the reader'));
    for (const rule of [
      'Let it shape how they talk to the reader',
      'Show it, never announce it',
      'These are notes on how they feel, not lines: never quote them.',
      "What happens on the page is what's true now; the standing is how they feel",
      'For a character another player plays (a story for two), what that player',
      'actually did wins over the standing.',
    ]) {
      expect(prompt).toContain(rule);
    }
    expect(turnPrompt.render(vars).prompt).not.toContain('never quote them');
  });

  it('keeps every cache break the usual prompt has', () => {
    const usual = turnPrompt.render(vars);
    const life = turnPrompt.render({ ...vars, standings: [maya] });
    expect(usual.cacheBreaks?.length).toBeGreaterThan(0);
    expect(life.cacheBreaks).toEqual(usual.cacheBreaks);
    for (const at of usual.cacheBreaks ?? []) {
      expect(life.prompt.slice(0, at)).toBe(usual.prompt.slice(0, at));
    }
    // Everything up to the rules is the usual prompt, word for word.
    const at = life.prompt.indexOf("The people below are part of the reader's ongoing life.");
    expect(usual.prompt.startsWith(life.prompt.slice(0, at))).toBe(true);
  });
});
