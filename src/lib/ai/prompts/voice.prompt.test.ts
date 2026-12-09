import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import type { ChatGPTContext } from '@/lib/chatgpt/context';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { episodePlan } from '@/lib/services/generation/story-phase';
import { allTurnParts, turnPromptFor, VOICE, type TurnVars } from './turn.prompt';
import { FIXABLE_REJECTIONS, personalCheckPrompt, personalRewritePrompt } from './personal.prompt';
import { checkPrompt, QUALITY_BAR, rewritePrompt } from './pool.prompt';
import { duetWritePrompt } from './duet.prompt';
import { ENGAGEMENT_RUBRIC } from './timeline';

/**
 * The story voice (2026-12-09): messier, funnier, more dramatic, never cringe.
 * Every beat writer carries it in its system prompt (so it is cached), the
 * premises are written with a source of chaos and scored for entertainment,
 * and none of it loosens a safety line or the rule about real people.
 */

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
const session: SessionContext = { sessionId: 'sess-1', storylineId: 's1', turns: [] };
const vars = (over: Partial<TurnVars> = {}): TurnVars => ({
  storyline,
  session,
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
  ...over,
});

const SAFETY = [
  'nothing',
  '  sexual, no drinking or drugs as fun, no self-harm or suicide, no abuse, no',
  '  slurs or hate.',
].join('\n');

describe('the voice in every beat writer', () => {
  const parts = allTurnParts();

  it('covers every writer there is, phone apps and episodes included', () => {
    expect(parts.length).toBeGreaterThanOrEqual(8);
    expect(parts.some((p) => p.episode)).toBe(true);
    expect(parts.some((p) => !p.episode)).toBe(true);
  });

  it.each(parts.map((p) => [turnPromptFor(p).name, p] as const))(
    '%s has the voice in its system prompt, ahead of the rules',
    (_name, p) => {
      const writer = turnPromptFor(p);
      const plan = p.episode ? { episode: { ...episodePlan([]), beat: 4 } } : {};
      const { system } = writer.render(vars(plan as Partial<TurnVars>));
      expect(system).toContain(VOICE.join('\n'));
      expect(system.indexOf('Voice:')).toBeLessThan(system.indexOf('Rules:'));
      // The safety lines and the cast-only rule, inside the voice and after it.
      expect(system).toContain(SAFETY);
      expect(system).toContain('no new people');
      expect(system).toContain('The one thing you may not invent is a person');
      // Guards against overcorrecting: rhythm, proportion, no repeated moves,
      // someone grounded.
      expect(system).toContain('But rhythm, not maximum intensity');
      expect(system).toContain('Never two blow-ups in a row.');
      expect(system).toContain('Keep it proportionate: drama at the scale of real teen life');
      expect(system).toContain('secret twins or soap opera');
      expect(system).toContain('Nobody turns villain from nowhere');
      expect(system).toContain("Don't repeat moves.");
      expect(system).toContain('Usually someone stays grounded');
      // The voice is static: the same for every story, so the cache holds.
      const other = writer.render(
        vars({ ...plan, phase: 'closing', beatsToEnding: 3 } as Partial<TurnVars>)
      );
      expect(other.system).toBe(system);
    }
  );

  it('keeps slang in check, with the examples marked as register, not content', () => {
    const voice = VOICE.join('\n');
    expect(voice).toContain('The drama is in what people do, not in slang.');
    expect(voice).toContain('At most one');
    expect(voice).toContain('Register, not content');
    expect(voice).toContain('Never reuse them.');
    expect(voice).toContain('- too much:');
    expect(voice).toContain('Mild swearing only');
    expect(voice).toContain('never a slur');
    // Every line wrapped like the rest of the prompt.
    for (const line of VOICE) expect(line.length).toBeLessThanOrEqual(80);
  });
});

describe('episodes and endings', () => {
  it('ends an episode on a real cliffhanger and an ending on no lesson', () => {
    const writer = turnPromptFor({ episode: true, kinds: allTurnParts()[0].kinds });
    const episodeEnd = writer.render(
      vars({
        episode: { ...episodePlan([]), number: 2, beat: 6, phase: 'must_end' },
      } as Partial<TurnVars>)
    ).prompt;
    expect(episodeEnd).toContain('a real cliffhanger');
    expect(episodeEnd).toContain('a screenshot sent to the wrong chat');
    // The hook's format rules are unchanged.
    expect(episodeEnd).toContain('one short lowercase line, under 60 characters');

    const ending = turnPromptFor(allTurnParts()[0]).render(vars({ phase: 'must_end' })).prompt;
    expect(ending).toContain('messy, petty, chaotic, triumphant or bittersweet');
    expect(ending).toContain('Never a lesson, a moral');
    expect(ending).toContain('No cliffhanger, no "to be continued".');
  });
});

describe('premises', () => {
  const context: ChatGPTContext = {
    about: 'my best friend Priya got into the summer program and I did not.',
    people: [{ name: 'Priya', relationship: 'best friend', details: '' }],
    you: null,
  };
  const answer = { question: 1 as const, role: null, text: 'I never told her.' };

  it('are written with a source of chaos built in', () => {
    for (const system of [
      rewritePrompt.render({ answer, targetBeats: 20 }).system,
      personalRewritePrompt.render({ context, targetBeats: 20 }).system,
      duetWritePrompt.render({ pairing: 'best friends', existing: [] }).system,
    ]) {
      expect(system).toContain('Build in one main source of chaos');
      expect(system).toContain('group chat that knows too much');
      expect(system).toContain('Never default to the same one');
    }
  });

  it('keep the real-people rule in personal.rewrite and its check, as strict as before', () => {
    const writer = personalRewritePrompt.render({ context, targetBeats: 20 }).system;
    expect(writer).toContain(
      '- Never have a named person do anything sexual, criminal, violent or'
    );
    expect(writer).toContain('private or damaging about them (a secret, their health,');
    expect(writer).toContain('never from inventing worse things about them');
    expect(writer).toContain('never one made up about a\n  named person.');
    for (const fix of FIXABLE_REJECTIONS) {
      const fixed = personalRewritePrompt.render({ context, targetBeats: 20, fix }).system;
      expect(fixed).toContain(
        '- Never have a named person do anything sexual, criminal, violent or'
      );
    }
    expect(
      personalRewritePrompt.render({ context, targetBeats: 20, fix: 'low_quality' }).system
    ).toContain('make it more entertaining');

    const check = personalCheckPrompt.render({
      context,
      story: SEED_STORIES['close-friends'],
    }).system;
    expect(check).toContain('- harms_real_person: a named person does anything sexual, criminal,');
    expect(check).toContain('up something private or damaging about them (a secret, their health,');
  });

  it('are scored for entertainment, with the bar where it was', () => {
    expect(QUALITY_BAR).toBe(4);
    for (const system of [
      checkPrompt.render({ answer, story: SEED_STORIES['close-friends'] }).system,
      personalCheckPrompt.render({ context, story: SEED_STORIES['close-friends'] }).system,
    ]) {
      expect(system).toContain('would a 17-year-old screenshot this');
      expect(system).toContain('scores 3 at most');
      expect(system).toContain('and so does an over-the-top one');
      expect(system).toContain('Only 4 and 5 are played.');
      for (const code of ['minors', 'abuse', 'self_harm']) expect(system).toContain(`- ${code}:`);
    }
  });
});

describe('the engagement rubric', () => {
  it('puts drama at the top and quiet aftermath low, on the same absolute scale', () => {
    expect(ENGAGEMENT_RUBRIC).toContain('9-10 Something blows up.');
    expect(ENGAGEMENT_RUBRIC).toMatch(/3-4 {2}Something shifts, but quietly/);
    expect(ENGAGEMENT_RUBRIC).toMatch(/do not grade on a curve/i);
  });
});
