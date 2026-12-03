import { describe, expect, it } from 'vitest';
import type { StorylineContext } from '@/lib/services/generation/generation.types';
import {
  consequencePrompt,
  lifeConsequenceOutputSchema,
  lifeConsequencePrompt,
  lifeDuetConsequenceOutputSchema,
  type ConsequenceVars,
  type PromptStanding,
} from './consequence.prompt';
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
  timeline: Array.from({ length: 6 }, (_, i) => ({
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

const vars: ConsequenceVars = {
  storyline,
  playheadOrder: 3000,
  decision: {
    headline: 'Maya texts.',
    narrativeContent: 'You read it twice.',
    surfaceLines: [],
    chosenLabel: 'Tell her the truth',
    chosenDescription: null,
    rejectedLabels: ['Say nothing'],
  },
};

const maya: PromptStanding = {
  characterId: MAYA.id,
  name: 'Maya',
  standing: { closeness: 72, trust: 31, tension: 58 },
  line: 'still a bit hurt about the party',
  memory: 'you covered for her with her mom',
  facts: ['you read the texts'],
};

describe('the consequence prompt with life state', () => {
  it('is exactly the usual prompt when no standings are given', () => {
    const usual = consequencePrompt.render(vars);
    const life = lifeConsequencePrompt.render(vars);
    expect(life).toEqual(usual);
    expect(usual.prompt).not.toContain('How they see the reader');
    expect(usual.system).not.toContain('standing');
  });

  it('shows each person in words after the timeline, before the decision', () => {
    const { system, prompt } = lifeConsequencePrompt.render({ ...vars, standings: [maya] });
    expect(system).toContain('How they see the reader');

    const section = prompt.indexOf('## How they see the reader');
    expect(section).toBeGreaterThan(prompt.indexOf('## Timeline'));
    expect(section).toBeLessThan(prompt.indexOf('## The decision'));
    expect(prompt).toContain(
      `- ${shortId(MAYA.id)} — Maya: closeness high, trust low, tension middling`
    );
    expect(prompt).toContain('now: still a bit hurt about the party');
    expect(prompt).toContain('remembers: you covered for her with her mom');
    expect(prompt).toContain('knows: you read the texts');
    // The hidden numbers never reach the model.
    expect(prompt).not.toMatch(/\b(72|31|58)\b/);
  });

  it('asks for steps big enough to notice, feelings as the line and facts that matter', () => {
    const { system } = lifeConsequencePrompt.render({ ...vars, standings: [maya] });
    expect(system).toContain('An ordinary choice');
    expect(system).toContain('3-5');
    expect(system).toContain('The line is how they feel about the reader');
    expect(system).toContain('Never errands or logistics');
    expect(system).toContain('A fact must be new.');
    expect(system).toContain(
      'Never anything from later in the timeline, and never anyone not met yet.'
    );
    expect(system).toContain('Never restate something they already know');
  });

  it('keeps every cache break the usual prompt has', () => {
    const usual = consequencePrompt.render(vars);
    const life = lifeConsequencePrompt.render({ ...vars, standings: [maya] });
    // Standings come after the timeline, so everything a break caches is unchanged.
    expect(life.cacheBreaks).toEqual(usual.cacheBreaks);
    for (const at of usual.cacheBreaks ?? []) {
      expect(life.prompt.slice(0, at)).toBe(usual.prompt.slice(0, at));
    }
  });
});

describe('the life output schemas', () => {
  it('ask for words that hold only what the reader has reached', () => {
    const standing = lifeConsequenceOutputSchema.shape.standing.element.shape;
    for (const field of [standing.line, standing.memory, standing.facts]) {
      expect(field.description).toContain('never anything from later in the timeline');
      expect(field.description).toContain('only people the reader has met');
    }
  });

  const base = { events: [], contextEntries: [], relationshipStates: [] };

  it('accept a step past the cap, and more people than asked: code clamps them', () => {
    const parsed = lifeConsequenceOutputSchema.parse({
      ...base,
      standing: Array.from({ length: 5 }, () => ({
        characterId: 'x',
        closeness: 25,
        trust: -40,
        tension: null,
        line: null,
        memory: null,
        facts: [],
      })),
    });
    expect(parsed.standing).toHaveLength(5);
    expect(parsed.standing[0].closeness).toBe(25);
  });

  it('carry partnerKnows in a story for two', () => {
    const parsed = lifeDuetConsequenceOutputSchema.parse({
      ...base,
      events: [
        {
          title: 't',
          description: 'd',
          stakes: null,
          participantCharacterIds: [],
          actorCharacterId: null,
          partnerKnows: true,
        },
      ],
      standing: [],
    });
    expect(parsed.events[0].partnerKnows).toBe(true);
  });
});
