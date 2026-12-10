import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import {
  lifeConsequencePrompt,
  lifeDuetYouConsequenceOutputSchema,
  lifeDuetYouConsequencePrompt,
  lifeYouConsequenceOutputSchema,
  lifeYouConsequencePrompt,
  type ConsequenceVars,
  type PromptStanding,
} from './consequence.prompt';
import { turnPrompt, type TurnVars } from './turn.prompt';
import { endingLifeOutputSchema, endingLifePrompt, endingPrompt } from './ending.prompt';
import { lifeBackfillPrompt } from './life-backfill.prompt';
import { MOOD_WORDS, SOCIAL_WORDS } from '@/lib/life/your-life';

/**
 * "Your life" in the prompts: the reader's own mood and social standing reach
 * the consequence step and the beat writer as words, never numbers, after
 * everything a cache break covers; off, every prompt is exactly what it was.
 */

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

const maya: PromptStanding = {
  characterId: MAYA.id,
  name: 'Maya',
  standing: { closeness: 72, trust: 31, tension: 58 },
  line: 'still a bit hurt about the party',
  memory: null,
  facts: [],
};

/** Odd numbers no word or rule contains, so a leak would show. */
const LOW = { mood: 23, social: 37 };
const FINE = { mood: 67, social: 83 };

const consequenceVars: ConsequenceVars = {
  storyline,
  playheadOrder: 3000,
  standings: [maya],
  decision: {
    headline: 'Maya texts.',
    narrativeContent: 'You read it twice.',
    surfaceLines: [],
    chosenLabel: 'Tell her the truth',
    chosenDescription: null,
    rejectedLabels: ['Say nothing'],
  },
};

describe('the consequence step with "your life"', () => {
  it('is exactly the life prompt without standings: it only rides along with them', () => {
    const none = { ...consequenceVars, standings: undefined };
    expect(lifeYouConsequencePrompt.render({ ...none, you: LOW })).toEqual(
      lifeConsequencePrompt.render(none)
    );
  });

  it('shows the reader in words after the standings, before the decision', () => {
    const { prompt } = lifeYouConsequencePrompt.render({ ...consequenceVars, you: LOW });
    const section = prompt.indexOf('## How the reader is lately');
    expect(section).toBeGreaterThan(prompt.indexOf('## How they see the reader'));
    expect(section).toBeLessThan(prompt.indexOf('## The decision'));
    expect(prompt).toContain('mood kind of meh, socially a bit on the outside');
    // The hidden numbers never reach the model.
    expect(prompt).not.toMatch(/\b(23|37)\b/);
  });

  it('asks for small steps, mostly none, and keeps it light', () => {
    const { system } = lifeYouConsequencePrompt.render({ ...consequenceVars, you: FINE });
    expect(system).toContain('Most choices touch neither: leave both null.');
    expect(system).toContain('1-2 for an ordinary moment, 3-5');
    expect(system).toContain('This is everyday life, not a diagnosis: keep it light.');
    expect(lifeConsequencePrompt.render(consequenceVars).system).not.toContain('moodStep');
  });

  it('keeps every cache break the life prompt has in the user prompt (its rules change the system prompt)', () => {
    const life = lifeConsequencePrompt.render(consequenceVars);
    const you = lifeYouConsequencePrompt.render({ ...consequenceVars, you: LOW });
    expect(you.cacheBreaks).toEqual(life.cacheBreaks);
    for (const at of life.cacheBreaks ?? []) {
      expect(you.prompt.slice(0, at)).toBe(life.prompt.slice(0, at));
    }
  });

  it('has its own names, so off is the old prompt by name too', () => {
    expect(lifeYouConsequencePrompt.name).toBe('consequence.life.you');
    expect(lifeDuetYouConsequencePrompt.name).toBe('consequence.duet.life.you');
  });

  it('accepts a step past the cap and null steps: code clamps them', () => {
    const base = {
      events: [],
      contextEntries: [],
      relationshipStates: [],
      standing: [],
      aboutReader: {
        source: 'story' as const,
        relationship: null,
        partnerCharacterId: null,
        home: null,
        schoolOrWork: null,
        household: [],
      },
    };
    expect(
      lifeYouConsequenceOutputSchema.parse({ ...base, moodStep: 40, socialStep: null }).moodStep
    ).toBe(40);
    const duet = lifeDuetYouConsequenceOutputSchema.parse({
      ...base,
      moodStep: null,
      socialStep: -2,
    });
    expect(duet.socialStep).toBe(-2);
  });
});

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

const turnVars: TurnVars = {
  storyline,
  session,
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
};

describe('the beat writer with "your life"', () => {
  it('is exactly the usual prompt without it', () => {
    const usual = turnPrompt.render(turnVars);
    expect(usual.prompt).not.toContain('How the reader is lately');
    expect(turnPrompt.render({ ...turnVars, you: undefined })).toEqual(usual);
  });

  it('adds one line of words after the playthrough and standings, before where the story is', () => {
    const { prompt } = turnPrompt.render({ ...turnVars, standings: [maya], you: FINE });
    const section = prompt.indexOf('## How the reader is lately');
    expect(section).toBeGreaterThan(prompt.indexOf('## How they see the reader'));
    expect(section).toBeLessThan(prompt.indexOf('## Where the story is'));
    expect(prompt).toContain('mood good, socially well liked');
    expect(prompt).toContain('Let it colour the beat lightly. Never name it.');
    expect(prompt).not.toMatch(/\b(67|83)\b/);
  });

  it('asks for a quieter beat and someone checking in when mood is low', () => {
    const { prompt } = turnPrompt.render({ ...turnVars, you: LOW });
    expect(prompt).toContain('mood kind of meh, socially a bit on the outside');
    expect(prompt).toContain('keep this beat a little quieter, and let someone check in on them');
    expect(prompt).not.toMatch(/\b(23|37)\b/);
  });

  it('never changes the system prompt or a cache break', () => {
    const usual = turnPrompt.render(turnVars);
    const you = turnPrompt.render({ ...turnVars, you: LOW });
    expect(you.system).toBe(usual.system);
    expect(usual.cacheBreaks?.length).toBeGreaterThan(0);
    expect(you.cacheBreaks).toEqual(usual.cacheBreaks);
    for (const at of usual.cacheBreaks ?? []) {
      expect(you.prompt.slice(0, at)).toBe(usual.prompt.slice(0, at));
    }
  });
});

const endingVars = {
  title: 'the night before',
  tone: 'tender',
  people: ['Maya'],
  toYou: [],
  reader: null,
  session: {
    sessionId: 's',
    storylineId: 'l',
    turns: [
      {
        turnOrder: 1,
        headline: 'Maya just texted you.',
        narrativeContent: 'You read it twice.',
        surfaceLines: [],
        choices: [],
        selectedChoiceLabel: 'Text back',
        selectedChoiceReply: 'hey',
      },
    ],
  } as SessionContext,
};

describe('the ending step with "your life"', () => {
  it('asks for no line without it', () => {
    expect(endingPrompt.render(endingVars).system).not.toContain('Line:');
  });

  it('asks for a short "you" line in the same call, naming nobody unmet', () => {
    const { system } = endingLifePrompt.render({ ...endingVars, lifeLine: true });
    expect(system).toContain('- Line: how the story went for the reader, under 8 words');
    expect(endingLifePrompt.name).toBe('ending.summarise.life');
    expect(endingLifeOutputSchema.shape.line.description).toContain(
      'naming nobody the reader did not meet'
    );
  });
});

describe('the backfill', () => {
  const rendered = lifeBackfillPrompt.render({
    stories: [
      {
        key: 's1',
        title: 'the wedding',
        endingTitle: 'the last dance',
        summary: 'you danced with maya. it was worth it.',
        choices: ['you asked her to dance'],
        needsLine: true,
      },
      {
        key: 's2',
        title: 'the spare key',
        endingTitle: 'locked out',
        summary: 'you never gave it back. she noticed.',
        choices: [],
        needsLine: false,
      },
    ],
  });

  it('shows ending pages only, newest first, and marks the stories that need a line', () => {
    expect(rendered.prompt).toContain('### s1: the wedding (needs a line)');
    expect(rendered.prompt).toContain('### s2: the spare key\n');
    expect(rendered.prompt).toContain('what led there, quoted: "you asked her to dance"');
    expect(rendered.prompt.indexOf('s1')).toBeLessThan(rendered.prompt.indexOf('s2'));
  });

  it('asks for words from the fixed scales, never a number', () => {
    for (const word of [...MOOD_WORDS, ...SOCIAL_WORDS]) expect(rendered.system).toContain(word);
    // The only number is the line's length.
    expect(rendered.system.replace('under 8 words', '')).not.toMatch(/\d/);
    expect(rendered.system).toContain('keep it light');
  });
});
