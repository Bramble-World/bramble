import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import { episodePlan, type EpisodePlan } from '@/lib/services/generation/story-phase';
import { turnPrompt, type TurnVars } from './turn.prompt';

/** The story going on around a pending reply (pauses.ts): the turn prompt's parts. */
const JORDAN = '11111111-1111-4111-8111-111111111111';

const storyline: StorylineContext = {
  storyline: {
    id: 's1',
    title: 'A story',
    setting: null,
    tone: null,
    arcSummary: null,
    targetBeats: 20,
    openingId: null,
  },
  characters: [
    {
      id: JORDAN,
      name: 'Jordan',
      role: 'supporting',
    } as unknown as StorylineContext['characters'][number],
  ],
  relationships: [],
  timeline: [],
  background: { storylineLevel: [], byCharacterId: {} },
  motifs: [],
} as unknown as StorylineContext;

const session: SessionContext = { sessionId: 'sess-1', storylineId: 's1', turns: [] };

const render = (vars: Partial<TurnVars> = {}) =>
  turnPrompt.render({
    storyline,
    session,
    beyondScript: false,
    phase: 'open',
    beatsToEnding: null,
    ...vars,
  }).prompt;

const plan = (over: Partial<EpisodePlan>): EpisodePlan => ({ ...episodePlan([]), ...over });

describe('the story going on around a pending reply', () => {
  it('leaves every other beat exactly as it was', () => {
    expect(render()).not.toContain('Waiting on');
    expect(render()).not.toContain('hasn’t replied');
  });

  it('tells the model who hasn’t replied, and never to write them', () => {
    const prompt = render({ waitingOn: { characterId: JORDAN } });
    expect(prompt).toContain('## Waiting on Jordan');
    expect(prompt).toContain('Never write Jordan texting, messaging, calling or appearing.');
    expect(prompt).not.toContain('may end on the silence');
  });

  it('lets an episode end on the silence, with the unanswered text as the hook', () => {
    const prompt = render({
      waitingOn: { characterId: JORDAN },
      episode: plan({ number: 2, beat: 5, phase: 'closing', last: false }),
    });
    expect(prompt).toContain('it may end on the silence');
    expect(prompt).toContain("jordan still hasn't written back.");
  });

  it('never on the last episode, whose end is the story’s and is held', () => {
    const prompt = render({
      waitingOn: { characterId: JORDAN },
      episode: plan({ number: 4, beat: 5, phase: 'closing', last: true }),
    });
    expect(prompt).not.toContain('may end on the silence');
  });

  it('opens an episode with the reply, and says what it interrupts', () => {
    const prompt = render({
      reply: {
        channel: 'texts',
        fromCharacterId: JORDAN,
        opensEpisode: true,
        setAside: 'The party is getting loud.',
      },
    });
    expect(prompt).toContain("## Jordan's reply");
    expect(prompt).toContain('The reply opens this episode');
    expect(prompt).toContain(
      'It interrupts what the reader was in the middle of ("The party is getting loud.")'
    );
  });

  it('a plain reply says neither', () => {
    const prompt = render({ reply: { channel: 'texts', fromCharacterId: JORDAN } });
    expect(prompt).not.toContain('opens this episode');
    expect(prompt).not.toContain('It interrupts');
    expect(prompt).toContain('never contradicts those beats');
  });
});
