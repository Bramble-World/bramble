import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import { turnIsUsable, turnOutputSchema, turnPrompt, TurnVars } from './turn.prompt';

const storyline = (overrides: Partial<StorylineContext> = {}): StorylineContext => ({
  storyline: {
    id: 's1',
    title: 'A story',
    setting: null,
    tone: null,
    arcSummary: 'It began badly and ends reconciled.',
    targetBeats: 20,
    openingId: null,
  },
  characters: [],
  relationships: [],
  timeline: [
    {
      id: 'b1',
      narrativeOrder: 1000,
      title: 'Where things stood',
      description: 'They had not spoken in weeks.',
      stakes: null,
      origin: 'extracted',
      occurredAt: null,
      participantCharacterIds: [],
    },
  ],
  background: { storylineLevel: [], byCharacterId: {} },
  motifs: [],
  ...overrides,
});

const session: SessionContext = { sessionId: 'sess-1', storylineId: 's1', turns: [] };

const render = (vars: Partial<TurnVars> = {}) =>
  turnPrompt.render({
    storyline: storyline(),
    session,
    beyondScript: false,
    phase: 'open',
    beatsToEnding: null,
    ...vars,
  });

describe('turn prompt', () => {
  /**
   * The arc summary is computed from the *whole* timeline, so rendering it into
   * a turn hands the model the ending however carefully the timeline itself is
   * cut. It was the last channel leaking the future, and it is not worth the
   * compression it bought.
   */
  it('never states the arc summary, which describes beats the reader has not reached', () => {
    const { prompt } = render();

    expect(prompt).not.toContain('So far:');
    expect(prompt).not.toContain('It began badly and ends reconciled.');
  });

  it('still renders the history the reader has reached', () => {
    const { prompt } = render();

    expect(prompt).toContain('## What has happened');
    expect(prompt).toContain('Where things stood');
  });

  // Reachable now that the timeline is cut: a playhead of 0 leaves nothing, and
  // a bare heading reads to the model as history that was withheld.
  it('says so plainly when nothing has happened yet', () => {
    const { prompt } = render({ storyline: storyline({ timeline: [] }) });

    expect(prompt).toContain('Nothing yet. This is the very beginning.');
  });

  /**
   * The two regimes fail in opposite directions, so the model is told which one
   * it is in. With script left it copies the next real beat; with none left it
   * has been observed to stall — three consecutive turns of nobody replying.
   */
  it('tells the model when the setup it started from has run out', () => {
    expect(render({ beyondScript: true }).prompt).toContain('has run out');
    expect(render({ beyondScript: false }).prompt).not.toContain('has run out');
  });

  it('makes the beat the server chose pause, and no other', () => {
    const chosen = render({ pausesAllowed: true }).prompt;
    expect(chosen).toContain('This beat pauses the story.');
    expect(chosen).toContain('Never none.');
    expect(chosen).not.toContain('when in doubt');
    expect(chosen).not.toContain('replyLater is none.');

    for (const prompt of [render({ pausesAllowed: false }).prompt, render().prompt]) {
      expect(prompt).toContain('replyLater is none.');
      expect(prompt).not.toContain('This beat pauses the story.');
    }
  });
});

/**
 * Who acts, and whether the model is allowed to invent.
 *
 * Measured before this change, across one storyline's 17 generated beats: the
 * reader was the subject of 12, one housemate of 4, and the third housemate of
 * none — while being present in 11 of them. She reacted in the prose and never
 * initiated, because nothing gave her anything of her own to drive at.
 */
/**
 * OpenAI caches a request's prefix: what changes least goes first, and what
 * changes every beat (where the story is) last. With the phase rules in the
 * instructions, even a 100,000-token history was never served from cache.
 */
describe('cache-friendly order', () => {
  it('keeps the instructions the same whatever the phase or the script', () => {
    const a = render({ phase: 'open', beatsToEnding: 9, beyondScript: false }).system;
    const b = render({ phase: 'closing', beatsToEnding: 0, beyondScript: true }).system;
    expect(a).toBe(b);
  });

  it('puts the history before what moves, and where the story is just before the ask', () => {
    const { prompt } = render({ phase: 'closing' });
    const at = (heading: string) => prompt.indexOf(heading);
    expect(at('## What has happened')).toBeLessThan(at('## Cast'));
    expect(at('## Cast')).toBeLessThan(at('## Where the story is'));
    expect(at('## Where the story is')).toBeGreaterThan(at('## What has happened'));
    expect(at('## Where the story is')).toBeLessThan(prompt.lastIndexOf('Write the'));
  });
});

describe('agency and invention', () => {
  it('asks for a character who starts something, not one who merely answers', () => {
    const { system } = render();

    expect(system).toContain('starts something');
    expect(system).toContain('furniture');
  });

  /**
   * Framed as judgement, not as a rota. Rotating whose turn it is would replace
   * one formula with another; the instruction is to pick whoever has most at
   * stake, and only then to notice if that keeps being the same person.
   */
  it('makes the choice of who acts a judgement rather than a rotation', () => {
    const { system } = render();

    expect(system).toContain('most interesting to hear from');
    expect(system).toContain('rotate for a reason, never to be fair');
  });

  it('licenses invention while keeping the cast closed', () => {
    const { system } = render();

    expect(system).toContain('Invent what happens next');
    expect(system).toContain('may not invent is a person');
    // The sentence this replaced forbade exactly the new situations the story
    // needs. It must not drift back in.
    expect(system).not.toContain('Stay inside what the timeline');
  });

  it('tells the model what this particular story is good at', () => {
    const { prompt } = render({
      storyline: {
        ...storyline(),
        storyline: { ...storyline().storyline, tone: 'wry, unhurried' },
      },
    });

    expect(prompt).toContain('Play this for its register: wry, unhurried');
    // It used to be a bare label the model could note and ignore.
    expect(prompt).not.toMatch(/^Tone: /m);
  });
});

/** Background about a particular person was assembled and then dropped. */
describe('per-character background', () => {
  const withBackground = (byCharacterId: Record<string, string[]>, storylineLevel: string[] = []) =>
    turnPrompt.render({
      storyline: {
        ...storyline(),
        characters: [
          {
            id: 'c1',
            personId: 'p1',
            name: 'Maya',
            role: 'supporting',
            description: null,
            voice: null,
            isSelf: false,
          },
        ],
        background: { storylineLevel, byCharacterId },
      },
      session,
      beyondScript: false,
      phase: 'open',
      beatsToEnding: null,
    });

  it('names the person a piece of background is about', () => {
    const { prompt } = withBackground({ c1: ['She has been covering the rent since March.'] });

    // The whole bullet, so the id-to-name resolution is asserted: matching only
    // the sentence would pass if a raw uuid were rendered in place of the name.
    expect(prompt).toContain('- Maya: She has been covering the rent since March.');
  });

  // The guard used to be on storylineLevel.length, which rendered nothing at all
  // for a storyline whose background was entirely per-character.
  it('renders the section when only per-character background exists', () => {
    const { prompt } = withBackground({ c1: ['She has been covering the rent.'] });
    expect(prompt).toContain('## Background (known, not stated)');
  });

  it('drops background about someone who is not in the cast', () => {
    const { prompt } = withBackground({ ghost: ['Something about nobody.'] });

    expect(prompt).not.toContain('Something about nobody.');
    expect(prompt).not.toContain('someone:');
  });
});

/**
 * What a character is after.
 *
 * Voice governs how someone speaks; nothing governed what they were pursuing,
 * so a character the situation did not hand initiative to had no move available
 * except answering whoever spoke last. Measured before this existed: one
 * housemate caused four of seventeen beats, another caused none while being
 * present in eleven.
 */
describe('wants', () => {
  const cast = (over: Partial<StorylineContext['characters'][number]> = {}) => ({
    id: 'c1',
    personId: 'p1',
    name: 'Maya',
    role: 'supporting' as const,
    description: null,
    voice: null,
    want: 'the spare key back before the weekend',
    avoids: 'asking twice',
    isSelf: false,
    ...over,
  });

  const withCast = (
    characters: StorylineContext['characters'],
    timeline: StorylineContext['timeline'] = storyline().timeline
  ) =>
    turnPrompt.render({
      storyline: { ...storyline(), characters, timeline },
      session,
      beyondScript: false,
      phase: 'open',
      beatsToEnding: null,
    });

  it('tells the model what an on-stage character is after', () => {
    const onStageBeat = { ...storyline().timeline[0], participantCharacterIds: ['c1'] };
    const { prompt } = withCast([cast()], [onStageBeat]);

    expect(prompt).toContain('Wants: the spare key back before the weekend');
    expect(prompt).toContain('Avoids: asking twice');
  });

  /**
   * A twelve-person group chat rendering two lines each is unconditional growth
   * on a prompt that already carries a timeline and the whole playthrough. The
   * cast list itself still names everyone — only the extra lines are windowed.
   */
  it('leaves out the wants of someone who has not been near the story', () => {
    const offStageBeat = { ...storyline().timeline[0], participantCharacterIds: [] };
    const { prompt } = withCast([cast()], [offStageBeat]);

    expect(prompt).toContain('Maya');
    expect(prompt).not.toContain('Wants: the spare key back before the weekend');
  });

  // The reader is always in play, whatever the last few beats happen to record.
  it('always shows the protagonist their own want', () => {
    const offStageBeat = { ...storyline().timeline[0], participantCharacterIds: [] };
    const { prompt } = withCast(
      [cast({ id: 'self', name: 'Blossom', role: 'protagonist', isSelf: true })],
      [offStageBeat]
    );

    expect(prompt).toContain('Wants: the spare key back before the weekend');
  });
});

/**
 * Story surfaces: a beat can play out on the reader's phone.
 *
 * The model names senders by character id, so the cast has to carry ids; and
 * what was on the phone has to come back in the history, or the next beat
 * forgets the texts it is meant to be answering.
 */
describe('surfaces', () => {
  const maya = {
    id: 'c1',
    personId: 'p1',
    name: 'Maya',
    role: 'supporting' as const,
    description: null,
    voice: null,
    want: null,
    avoids: null,
    isSelf: false,
  };

  it('gives every cast member an id the model can name a sender by', () => {
    const { prompt } = render({ storyline: storyline({ characters: [maya] }) });

    expect(prompt).toContain('- Maya [c1], supporting');
  });

  it('keeps phones for beats that really are texts, and the narrative off the screen', () => {
    const { system } = render();

    expect(system).toContain('set surfaceKind to imessage_notifications');
    expect(system).toContain('Otherwise set surfaceKind to none');
    expect(system).toContain('never repeats words that appear on a surface');
  });

  it('remembers what was on the phone, and the headline, in the history', () => {
    const { prompt } = render({
      session: {
        ...session,
        turns: [
          {
            turnOrder: 1,
            headline: 'Maya just texted you.',
            narrativeContent: 'You put the phone face down.',
            surfaceLines: ['On your phone, Maya: "are you up"'],
            choices: [],
            selectedChoiceLabel: 'Leave it',
            selectedChoiceReply: null,
          },
        ],
      },
    });

    expect(prompt).toContain(
      '- Maya just texted you. You put the phone face down.\n  On your phone, Maya: "are you up"\n  You chose: Leave it'
    );
  });
});

/**
 * A choice that is a text carries the words it sends, so the app can show it as
 * a message ready to send rather than parse them out of the label.
 */
describe('replies', () => {
  it('asks for the words of a text, and null for anything else', () => {
    const { system } = render();

    expect(system).toContain('carries reply: the exact');
    expect(system).toContain('has reply null');
  });

  it('requires a reply on every choice, null allowed', () => {
    const beat = {
      isEnding: false,
      headline: 'Maya just texted you.',
      narrative: 'You read it twice.',
      surfaceKind: 'none',
      clockTime: null,
      dateLabel: null,
      notifications: [],
      replyLater: 'none',
      blockedByCharacterId: null,
    };
    const choice = { label: 'Text back: "tell me."', description: null };

    expect(
      turnOutputSchema.safeParse({ ...beat, choices: [{ ...choice, reply: 'tell me.' }] }).success
    ).toBe(true);
    expect(
      turnOutputSchema.safeParse({ ...beat, choices: [{ ...choice, reply: null }] }).success
    ).toBe(true);
    expect(turnOutputSchema.safeParse({ ...beat, choices: [choice] }).success).toBe(false);
  });

  it('remembers the words the reader texted, and says nothing for an action', () => {
    const turn = {
      turnOrder: 1,
      headline: 'Maya just texted you.',
      narrativeContent: 'You read it twice.',
      surfaceLines: [],
      choices: [],
    };
    const { prompt } = render({
      session: {
        ...session,
        turns: [
          {
            ...turn,
            selectedChoiceLabel: 'Text back: "tell me."',
            selectedChoiceReply: 'tell me.',
          },
          { ...turn, turnOrder: 2, selectedChoiceLabel: 'Call Maya', selectedChoiceReply: null },
        ],
      },
    });

    expect(prompt).toContain('  You chose: Text back: "tell me."\n  You texted: tell me.');
    expect(prompt.match(/You texted/g)).toHaveLength(1);
  });
});

/**
 * Stories end. The model decides when, inside the window `storyPhase` opens,
 * and the rules it cannot be trusted with are checked after it answers.
 */
describe('endings', () => {
  it('forbids an ending before the closing window', () => {
    const { prompt } = render({ phase: 'open' });

    expect(prompt).toContain('Do not resolve the story yet');
    expect(prompt).not.toContain('isEnding true');
  });

  it('lets the model end the story when it lands, and not merely because it may', () => {
    const { prompt } = render({ phase: 'closing' });

    expect(prompt).toContain('When the beat you');
    expect(prompt).toContain('Do not end it just because you may.');
    expect(prompt).toContain('isEnding true and no choices');
  });

  it('counts down to a fixed ending, without resolving anything early', () => {
    const { prompt } = render({ phase: 'open', beatsToEnding: 5 });

    expect(prompt).toContain('The story ends 5 beats after this one');
    expect(prompt).toContain('Do not resolve the story yet');
    expect(prompt).not.toContain('isEnding true');
  });

  it('makes the beat before a fixed ending its final decision', () => {
    const { prompt } = render({ phase: 'open', beatsToEnding: 1 });

    expect(prompt).toContain('The next beat is the last one');
    expect(prompt).toContain('the one the ending turns on');
  });

  it('says nothing about a countdown when there is none', () => {
    const { system, prompt } = render({ phase: 'open' });

    for (const text of [system, prompt]) {
      expect(text).not.toContain('beats after this one');
      expect(text).not.toContain('The next beat is the last one');
    }
  });

  it('asks for the ending past the cap, shaped by what the reader chose', () => {
    const { prompt } = render({ phase: 'must_end' });

    expect(prompt).toContain('It must end now.');
    expect(prompt).toContain('Their choices decide how it ends');
    expect(prompt).toContain('Write the ending of this story');
  });
});

describe('turnIsUsable', () => {
  const output = (isEnding: boolean, choices: number) =>
    ({
      isEnding,
      choices: Array.from({ length: choices }, (_, i) => ({
        label: `c${i}`,
        description: null,
        reply: null,
      })),
    }) as Parameters<typeof turnIsUsable>[0];

  it('takes an ordinary beat with two to four choices before the cap', () => {
    expect(turnIsUsable(output(false, 2), 'open')).toBe(true);
    expect(turnIsUsable(output(false, 4), 'closing')).toBe(true);
    expect(turnIsUsable(output(false, 1), 'open')).toBe(false);
    expect(turnIsUsable(output(false, 0), 'open')).toBe(false);
  });

  it('refuses an ending too early, or one that offers choices', () => {
    expect(turnIsUsable(output(true, 0), 'open')).toBe(false);
    expect(turnIsUsable(output(true, 2), 'closing')).toBe(false);
    expect(turnIsUsable(output(true, 0), 'closing')).toBe(true);
  });

  it('refuses anything but an ending past the cap', () => {
    expect(turnIsUsable(output(false, 3), 'must_end')).toBe(false);
    expect(turnIsUsable(output(true, 0), 'must_end')).toBe(true);
  });
});

/**
 * "You and Mae (crush)" with nothing else drifted into the ex who still wants
 * you back (player feedback, 2026-11-21), so the reader's own relationships say
 * what they mean in every beat.
 */
describe('turn prompt: what a relationship means', () => {
  const person = (id: string, name: string, isSelf: boolean) => ({
    id,
    personId: `p-${id}`,
    name,
    role: isSelf ? ('protagonist' as const) : ('supporting' as const),
    description: null,
    voice: null,
    want: null,
    avoids: null,
    isSelf,
  });
  const you = person('c0', 'You', true);
  const mae = person('c1', 'Mae', false);
  const sam = person('c2', 'Sam', false);
  const between = (a: string, b: string, relationshipType: string | null) => ({
    id: `r-${a}-${b}`,
    characterAId: a,
    characterBId: b,
    relationshipType,
    baselineDynamic: { closeness: 'friends, never more', tension: 'unsaid', powerBalance: null },
    currentDynamic: null,
    states: [],
  });
  const promptWith = (relationships: ReturnType<typeof between>[]) =>
    render({ storyline: storyline({ characters: [you, mae, sam], relationships }) }).prompt;

  it('says a crush is not an ex, every beat', () => {
    const prompt = promptWith([between('c0', 'c1', 'crush')]);

    expect(prompt).toContain('- You and Mae (crush): friends, never more; unsaid');
    expect(prompt).toContain(
      '  Mae is your crush: you have never been together, and your feelings are unspoken and unconfirmed; you do not know if they feel the same, and finding out is the story. Never write them as an ex, as wanting you back, or as if you had a past relationship or a breakup.'
    );
  });

  it('says an ex is someone you dated', () => {
    expect(promptWith([between('c1', 'c0', 'ex')])).toContain(
      '  Mae is your ex: you dated, and it ended.'
    );
  });

  it('reads a pool story\'s "your crush" the same way', () => {
    expect(promptWith([between('c0', 'c1', 'your crush')])).toContain(
      'Mae is your crush: you have never been together'
    );
  });

  it('keeps the label alone for any other relationship, or one without the reader', () => {
    const prompt = promptWith([between('c0', 'c2', 'coworkers'), between('c1', 'c2', 'crush')]);

    expect(prompt).toContain('- You and Sam (coworkers): friends, never more; unsaid');
    expect(prompt).toContain('- Mae and Sam (crush): friends, never more; unsaid');
    expect(prompt).not.toContain('is your crush');
    expect(prompt).not.toContain('Sam is');
  });
});
