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

describe('the morning text (morning-text.ts)', () => {
  it('says plainly that someone texts them first thing, and is no pause’s reply', () => {
    const prompt = render({
      reply: { channel: 'texts', fromCharacterId: JORDAN, morning: 'first_text' },
    });
    expect(prompt).toContain('## Jordan texts first thing');
    expect(prompt).toContain('Time has passed since the reader last played.');
    expect(prompt).toContain('thing, picking up from where things were.');
    // Never claims when they left: it may not have been yesterday.
    expect(prompt).not.toMatch(/yesterday|last night/);
    expect(prompt).toContain('texts them first');
    expect(prompt).not.toContain('went quiet');
    expect(prompt).not.toContain('Waiting on');
  });

  it('answers what the reader texted, in the app they texted in', () => {
    const prompt = render({ reply: { channel: 'dms', fromCharacterId: JORDAN, morning: 'reply' } });
    expect(prompt).toContain('answering what the reader last texted them');
    expect(prompt).toContain('surfaceKind dm_messages');
  });

  it('texts again after being left unanswered, naming the beat it takes the place of', () => {
    const prompt = render({
      reply: {
        channel: 'dms',
        fromCharacterId: JORDAN,
        morning: 'follow_up',
        setAside: 'Jordan wants to know where you are.',
        unanswered: ['where are you', 'hello??'],
      },
    });
    expect(prompt).toContain('## Jordan texts again');
    expect(prompt).not.toContain('texts first thing');
    expect(prompt).toContain('never got an');
    // What went unanswered is given, to be repeated word for word under the new text.
    expect(prompt).toContain('- "where are you"\n- "hello??"');
    // The server puts them under the new text: the model writes only the new one.
    expect(prompt).toContain('Write only the new ones: never repeat the messages');
    expect(prompt).not.toContain('word for word');
    expect(prompt).toContain('surfaceKind dm_messages');
    expect(prompt).toContain('"Jordan wants to know where you are."');
    expect(prompt).not.toContain('answering what the reader last texted them');
  });

  it('a first text that takes an unanswered beat’s place says what it interrupts', () => {
    const prompt = render({
      reply: {
        channel: 'texts',
        fromCharacterId: JORDAN,
        morning: 'first_text',
        setAside: 'The party is winding down.',
      },
    });
    expect(prompt).toContain('It interrupts what the reader was in the middle of');
    expect(prompt).toContain('"The party is winding down."');
  });

  it('at a break, is the next episode’s first beat', () => {
    const prompt = render({
      reply: {
        channel: 'texts',
        fromCharacterId: JORDAN,
        morning: 'first_text',
        opensEpisode: true,
      },
    });
    expect(prompt).toContain('This text opens the new episode');
  });
});

describe('a reach-out (reach-out.ts)', () => {
  const reachOut = (why: 'drift' | 'unfinished' | 'reconnect', more: object = {}) =>
    render({
      reply: {
        channel: 'texts',
        fromCharacterId: JORDAN,
        morning: 'first_text',
        reachOut: why,
        ...more,
      },
    });

  it('leaves the morning text’s first text exactly as it was', () => {
    const prompt = render({
      reply: { channel: 'texts', fromCharacterId: JORDAN, morning: 'first_text' },
    });
    expect(prompt).toContain('## Jordan texts first thing');
    expect(prompt).not.toContain('reaches out');
  });

  it.each([
    ['drift', "haven't really talked in a while"],
    ['unfinished', 'left tense, and it has had time to'],
    ['reconnect', 'is getting back in touch'],
  ] as const)('%s: says why they text, as texts from them', (why, line) => {
    const prompt = reachOut(why);
    expect(prompt).toContain('## Jordan reaches out');
    expect(prompt).toContain(line);
    expect(prompt).toContain('surfaceKind imessage_notifications');
    expect(prompt).not.toContain('## Jordan texts first thing');
    expect(prompt).not.toContain("## Jordan's reply");
  });

  it('is never guilt, whatever the reason, and never counts the days', () => {
    for (const why of ['drift', 'unfinished', 'reconnect'] as const) {
      const prompt = reachOut(why);
      expect(prompt).toContain('Warm or curious, never guilt');
      expect(prompt).toContain('counts the days');
      expect(prompt).not.toMatch(/\d+ days/);
    }
  });

  it('says what it interrupts, and opens an episode at a break', () => {
    const prompt = reachOut('drift', {
      setAside: 'The party is winding down.',
      opensEpisode: true,
    });
    expect(prompt).toContain('"The party is winding down."');
    expect(prompt).toContain('This text opens the new episode');
  });

  it('the same person trying again: stands on its own, never repeats or mentions the first', () => {
    const prompt = reachOut('reconnect', { again: { earlier: ['saw this and thought of you'] } });
    expect(prompt).toContain('## Jordan reaches out');
    expect(prompt).toContain('This is Jordan');
    expect(prompt).toContain('trying again, a different way in');
    expect(prompt).toContain('("saw this and thought of you")');
    expect(prompt).toContain('never repeat the earlier message');
    expect(prompt).toContain('never mention it or that it went unanswered');
    expect(prompt).toContain('never guilt');
    expect(prompt).not.toContain('It interrupts what the reader was in the middle of');
  });

  it('trying again is said for a reply and a first text too, and never without it', () => {
    for (const morning of ['reply', 'first_text'] as const) {
      const prompt = render({
        reply: { channel: 'texts', fromCharacterId: JORDAN, morning, again: { earlier: [] } },
      });
      expect(prompt).toContain('trying again');
      expect(prompt).toContain('tried the reader once already while they were away;');
    }
    expect(reachOut('drift')).not.toContain('trying again');
  });

  it('a follow-up replacing an unopened try: follows up on what they saw, and only the try is called unopened', () => {
    const prompt = render({
      reply: {
        channel: 'texts',
        fromCharacterId: JORDAN,
        morning: 'follow_up',
        unanswered: ['where are you'],
        again: { earlier: ['you there?'] },
      },
    });
    expect(prompt).toContain('## Jordan texts again');
    expect(prompt).toContain('- "where are you"');
    expect(prompt).toContain(
      'Jordan has also tried once since ("you there?"); the reader never opened that'
    );
    expect(prompt).toContain('this follows up only on what the reader saw');
    // The texts they saw are never among the unopened ones.
    const unopened = prompt.slice(prompt.indexOf('has also tried once since'));
    expect(unopened.slice(0, unopened.indexOf('never opened'))).not.toContain('where are you');
    // Without a try in between, nothing is said of one.
    expect(
      render({
        reply: {
          channel: 'texts',
          fromCharacterId: JORDAN,
          morning: 'follow_up',
          unanswered: ['where are you'],
        },
      })
    ).not.toContain('has also tried');
  });

  it('leaves the system prompt, with its safety and real-people lines, as it is', () => {
    const vars = {
      storyline,
      session,
      beyondScript: false,
      phase: 'open' as const,
      beatsToEnding: null,
    };
    const plain = turnPrompt.render(vars);
    const reaching = turnPrompt.render({
      ...vars,
      reply: {
        channel: 'texts',
        fromCharacterId: JORDAN,
        morning: 'first_text',
        reachOut: 'drift',
      },
    });
    expect(reaching.system).toBe(plain.system);
  });
});
