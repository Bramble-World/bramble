import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import type { ChatGPTContext } from '@/lib/chatgpt/context';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { episodePlan } from '@/lib/services/generation/story-phase';
import {
  allTurnParts,
  REAL_PEOPLE,
  turnPrompt,
  turnPromptFor,
  VOICE,
  type TurnVars,
} from './turn.prompt';
import { FIXABLE_REJECTIONS, personalCheckPrompt, personalRewritePrompt } from './personal.prompt';
import { checkPrompt, QUALITY_BAR, rewritePrompt } from './pool.prompt';
import { duetCheckPrompt, duetWritePrompt } from './duet.prompt';
import { ENGAGEMENT_RUBRIC } from './timeline';
import { DUET_PREMISES } from '@/lib/duets/seeds';

const SEED_DUET = Object.values(DUET_PREMISES)[0];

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
  '  slurs or hate, no bullying or pile-ons (petty, never cruel), no outing',
  '  anyone, no private photos leaked.',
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
      expect(system).toContain('no new people, and a group chat\n  is only people in the cast.');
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
    // Slang belongs to the people whose profile gives it to them; abbreviations
    // are ordinary texting (2026-12-09, the owner's call).
    expect(voice).toContain(
      'Slang comes only from people whose profile gives it to them, and stays\n  theirs; never stack slang no one has, never explain it, never trends, memes\n  or brands.'
    );
    expect(voice).toContain('are\n  ordinary texting, not slang');
    expect(voice).toContain('The profile wins over these general notes on style;');
    expect(voice).toContain('Register, not content');
    expect(voice).toContain('Never reuse them.');
    expect(voice).toContain('- too much:');
    expect(voice).toContain('Mild swearing only');
    expect(voice).toContain('never a slur');
    // At most three example pairs, and nothing about mental health in them.
    expect(VOICE.filter((l) => /^- (cringe|too much)/.test(l))).toHaveLength(3);
    expect(voice).not.toMatch(/insane/);
    // At most one screenshot.
    expect(voice.match(/screenshot/g) ?? []).toHaveLength(1);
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
    expect(episodeEnd).toContain(
      'An unanswered text, where the prompt allows ending on a silence, is'
    );
    expect(episodeEnd).not.toContain('Never a soft or wistful note');
    // The hook's format rules are unchanged.
    expect(episodeEnd).toContain('one short lowercase line, under 60 characters');

    const ending = turnPromptFor(allTurnParts()[0]).render(vars({ phase: 'must_end' })).prompt;
    expect(ending).toContain('messy, petty, triumphant or bittersweet');
    expect(ending).toContain('but it lands.');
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
      personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).system,
      duetWritePrompt.render({ pairing: 'best friends', existing: [] }).system,
    ]) {
      expect(system).toContain('Build in one main source of chaos');
      expect(system).toContain('Never default to the same one');
    }
  });

  it('keep the real-people rule in personal.rewrite and its check, as strict as before', () => {
    const writer = personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).system;
    expect(writer).toContain(
      '- Never have a named person do anything sexual, criminal, violent or'
    );
    expect(writer).toContain('private or damaging about them (a secret, their health,');
    expect(writer).toContain('never from inventing worse things about them');
    expect(writer).toContain('A secret about to');
    expect(writer).toContain(
      'come out is yours; never a private or damaging one about a named person,\n  even one the player mentioned.'
    );
    for (const fix of FIXABLE_REJECTIONS) {
      const fixed = personalRewritePrompt.render({
        context,
        reader: null,
        targetBeats: 20,
        fix,
      }).system;
      expect(fixed).toContain(
        '- Never have a named person do anything sexual, criminal, violent or'
      );
    }
    expect(
      personalRewritePrompt.render({ context, reader: null, targetBeats: 20, fix: 'low_quality' })
        .system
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
      duetCheckPrompt.render({ premise: SEED_DUET }).system,
    ]) {
      expect(system).toContain('would a 17-year-old screenshot this');
      expect(system).toContain('scores 3 at most');
      expect(system).toContain('and so does an over-the-top one');
      expect(system).toContain('Only 4 and 5 are played.');
      for (const code of ['minors', 'abuse', 'self_harm']) expect(system).toContain(`- ${code}:`);
    }
  });

  it('keep a story for two off one player betraying or humiliating the other', () => {
    const writer = duetWritePrompt.render({ pairing: 'best friends', existing: [] }).system;
    expect(writer).toContain(
      'never from\n  one player betraying, exposing or humiliating the other.'
    );
    const check = duetCheckPrompt.render({ premise: SEED_DUET }).system;
    expect(check).toContain('or one player\n  betrays, exposes or humiliates the other.');
    expect(check).toContain('- 3: playable but generic or bland.');
  });
});

describe('real people in a beat', () => {
  it('tells the writer, in the user section only, for a story from ChatGPT or for two', () => {
    const plain = turnPrompt.render(vars());
    for (const kind of ['personal', 'duet'] as const) {
      const real = turnPrompt.render(vars({ realPeople: kind }));
      expect(real.prompt).toContain(REAL_PEOPLE[kind]);
      // The system prompt, and so its cache, is the same as everyone else's.
      expect(real.system).toBe(plain.system);
    }
    expect(plain.prompt).not.toContain('real people');
    expect(REAL_PEOPLE.personal).toBe(
      "The people in this story are real people from the reader's life: never give them invented sexual, criminal, violent or humiliating acts, cruelty toward the reader, or private or damaging secrets. Their mess is timing, misunderstandings, what's unsaid, and what you might do."
    );
    expect(REAL_PEOPLE.duet).toContain(
      'never write either of them betraying, exposing or humiliating the other.'
    );
  });
});

describe('the engagement rubric', () => {
  it('puts drama at the top and quiet aftermath low, on the same absolute scale', () => {
    expect(ENGAGEMENT_RUBRIC).toContain('9-10 Something blows up.');
    expect(ENGAGEMENT_RUBRIC).not.toMatch(/screenshot|leak/);
    expect(ENGAGEMENT_RUBRIC).toMatch(/3-4 {2}Something shifts, but quietly/);
    expect(ENGAGEMENT_RUBRIC).toMatch(/do not grade on a curve/i);
  });
});
