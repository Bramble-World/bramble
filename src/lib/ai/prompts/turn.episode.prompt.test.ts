import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import { episodePlan, type EpisodePlan } from '@/lib/services/generation/story-phase';
import {
  episodeTurnOutputSchema,
  episodeTurnPrompt,
  turnOutputSchema,
  turnPrompt,
  type TurnVars,
} from './turn.prompt';

/** Episodes (story-phase.ts): what the model is told, and that nothing changes without them. */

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
  characters: [],
  relationships: [],
  timeline: [],
  background: { storylineLevel: [], byCharacterId: {} },
  motifs: [],
};

const turn = (endsEpisode = false, episodeHook: string | null = null) => ({
  turnOrder: 1,
  headline: 'Maya just texted you.',
  narrativeContent: 'You read it twice.',
  surfaceLines: [],
  choices: [],
  selectedChoiceLabel: 'Say the true thing',
  selectedChoiceReply: null,
  endsEpisode,
  episodeHook,
});

const session = (turns: SessionContext['turns'] = []): SessionContext => ({
  sessionId: 'sess-1',
  storylineId: 's1',
  turns,
});

const vars = (over: Partial<TurnVars> = {}): TurnVars => ({
  storyline,
  session: session(),
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
  ...over,
});

const plan = (over: Partial<EpisodePlan>): EpisodePlan => ({ ...episodePlan([]), ...over });

describe('episodes in the turn prompt', () => {
  it('leaves a story without episodes exactly as it was', () => {
    const without = turnPrompt.render(vars());
    expect(without.prompt).not.toContain('episode');
    expect(without.prompt).not.toContain('endsEpisode');
    // The same history renders the same when no beat ended an episode.
    expect(turnPrompt.render(vars({ session: session([turn()]) })).prompt).not.toContain('episode');
  });

  it("keeps the system prompt the same, so the cache isn't broken", () => {
    expect(episodeTurnPrompt.render(vars({ episode: plan({}) })).system).toBe(
      turnPrompt.render(vars()).system
    );
  });

  it('keeps an episode open before its window', () => {
    const { prompt } = episodeTurnPrompt.render(vars({ episode: plan({ beat: 2 }) }));
    expect(prompt).toContain('This is beat 2 of');
    expect(prompt).toContain('episode 1.');
    expect(prompt).toContain('endsEpisode is false and episodeHook is null');
    expect(prompt).toContain('Do not resolve the story yet');
  });

  it('lets the model end an episode when its moment lands, on a hook', () => {
    const { prompt } = episodeTurnPrompt.render(
      vars({ episode: plan({ number: 2, beat: 4, phase: 'closing' }) })
    );
    expect(prompt).toContain('Episode 2 is near its end');
    expect(prompt).toContain('Do not end it just because');
    expect(prompt).toContain('ends on a hook');
    expect(prompt).toContain('2-4 choices');
    // The story itself stays open.
    expect(prompt).toContain('Do not resolve the story yet');
  });

  it('makes the last beat of the window end the episode', () => {
    const { prompt } = episodeTurnPrompt.render(
      vars({ episode: plan({ number: 3, beat: 6, phase: 'must_end' }) })
    );
    expect(prompt).toContain('This beat ends episode 3: endsEpisode true, with episodeHook.');
  });

  it('picks up after a break from the hook the last episode ended on', () => {
    const { prompt } = episodeTurnPrompt.render(
      vars({
        session: session([turn(true, 'who was in the car?')]),
        episode: plan({ number: 2, beat: 1, previousHook: 'who was in the car?' }),
      })
    );
    expect(prompt).toContain('This beat opens episode 2, after a break.');
    expect(prompt).toContain('It ended on: who was in the car?');
    expect(prompt).toContain('— End of an episode. It ended on: who was in the car?');
  });

  it("gives the last episode the story's own ending rules", () => {
    const { prompt } = episodeTurnPrompt.render(
      vars({
        phase: 'closing',
        episode: plan({ number: 4, beat: 4, phase: 'closing', last: true }),
      })
    );
    expect(prompt).toContain('This is the last episode: the story ends in it.');
    expect(prompt).toContain('isEnding true and no choices');
    expect(prompt).not.toContain('Episode 4 is near its end');
    expect(prompt).not.toContain('endsEpisode true');
  });
});

describe('the episodic output', () => {
  it('is the usual beat plus whether it ends its episode and on what hook', () => {
    const usual = Object.keys(turnOutputSchema.shape);
    const episodic = Object.keys(episodeTurnOutputSchema.shape);
    expect(episodic.filter((key) => !usual.includes(key))).toEqual(['endsEpisode', 'episodeHook']);
    expect(usual.every((key) => episodic.includes(key))).toBe(true);
    // Streamed in this order: the narrative before the hook, the choices last.
    expect(episodic.indexOf('narrative')).toBeLessThan(episodic.indexOf('episodeHook'));
    expect(episodic.at(-1)).toBe('choices');
  });

  it('is its own prompt', () => {
    expect(episodeTurnPrompt.name).not.toBe(turnPrompt.name);
    expect(episodeTurnPrompt.stage).toBe(turnPrompt.stage);
  });
});

describe('the first season in the turn prompt', () => {
  const arc = 'Episode 2: the wedding day.\nEpisode 4: the story ends there.';

  it('counts episode 1 down to its break, and only a pinned episode does', () => {
    const pinned = episodeTurnPrompt.render(
      vars({ episode: episodePlan([{}, {}], { firstSeason: true }) })
    ).prompt;
    expect(pinned).toContain('Episode 1 ends 2 beats after this one');
    const usual = episodeTurnPrompt.render(vars({ episode: episodePlan([{}, {}]) })).prompt;
    expect(usual).not.toContain('ends 2 beats after this one');
  });

  it('gives the arc from episode 2 on, and nowhere without an episode', () => {
    const two = episodePlan(
      [{}, {}, {}, {}, { endsEpisode: true, episodeHook: 'who was at the door' }],
      { firstSeason: true }
    );
    const { prompt, system } = episodeTurnPrompt.render(vars({ episode: two, seasonArc: arc }));
    expect(prompt).toContain('goes on as a season');
    expect(prompt).toContain('  Episode 2: the wedding day.');
    expect(prompt).toContain('It ended on: who was at the door');
    // In the user section: the system prompt, and its cache, stay the same.
    expect(system).toBe(turnPrompt.render(vars()).system);
    // Without an episode the arc isn't rendered, and the usual writer is unchanged.
    expect(turnPrompt.render(vars({ seasonArc: arc })).prompt).toBe(
      turnPrompt.render(vars()).prompt
    );
  });
});
