import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import { ALL_SURFACE_KINDS, SURFACE_KINDS } from '@/lib/surfaces';
import {
  allTurnParts,
  turnMoreSurfacesPrompt,
  turnOutputSchema,
  turnOutputSchemaFor,
  turnPrompt,
  turnPromptFor,
  type TurnVars,
} from './turn.prompt';

const MAYA = {
  id: 'maya-character',
  personId: 'p1',
  name: 'Maya',
  role: 'supporting' as const,
  description: null,
  voice: null,
  want: null,
  avoids: null,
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
  characters: [MAYA],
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

const session: SessionContext = { sessionId: 'sess-1', storylineId: 's1', turns: [] };

const vars: TurnVars = {
  storyline,
  session,
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
};

const MORE = ['none', 'imessage_notifications', 'email', 'boarding_pass'] as const;

/** The section as it was before an email or a boarding pass existed, word for word. */
const TODAYS_SURFACES = [
  'Surfaces:',
  '- When this beat is someone texting the reader right now, show it on their',
  '  phone: set surfaceKind to imessage_notifications and write the texts as',
  '  notifications: 1 to 3, newest first. Each comes from a cast member other',
  '  than you, named by the id in brackets, and is written in their own voice and',
  '  texting register. The texts are the beat; the narrative is your reaction.',
  '- One notification is ONE message: no line breaks, and under 90',
  '  characters, the way a single text reads on a lock screen. Someone sending',
  '  three thoughts sends three messages, so write three notifications, not one',
  '  with three lines in it.',
  '- Usually 1 or 2. Use 3 only when they are arriving in a burst, one',
  '  after another, because that is what a burst looks like and what it means.',
  '- Otherwise set surfaceKind to none, clockTime and dateLabel to null, and leave',
  '  notifications empty. Most beats are not texts: do not reach for a phone to',
  '  make a scene feel modern.',
].join('\n');

describe('the beat writer with MORE_SURFACES off, or an app that cannot show them', () => {
  it('is the usual writer, name, schema and all', () => {
    expect(turnPromptFor({ episode: false, kinds: SURFACE_KINDS })).toBe(turnPrompt);
    expect(turnOutputSchemaFor({ episode: false, kinds: SURFACE_KINDS })).toBe(turnOutputSchema);
    expect(turnPrompt.name).toBe('turn.generate');
  });

  it("keeps today's surface rules word for word, at the end of the system prompt", () => {
    const usual = turnPrompt.render(vars);
    expect(usual.system.endsWith(TODAYS_SURFACES)).toBe(true);
    expect(turnPrompt.render({ ...vars, surfaceKinds: SURFACE_KINDS })).toEqual(usual);
  });

  it('offers texts and nothing else', () => {
    expect(turnOutputSchema.shape.surfaceKind.options).toStrictEqual([
      'none',
      'imessage_notifications',
    ]);
    expect(Object.keys(turnOutputSchema.shape).some((k) => /^(email|trip)/.test(k))).toBe(false);
  });
});

describe('the beat writer with an email and a boarding pass', () => {
  const usual = turnPrompt.render(vars);
  const more = turnMoreSurfacesPrompt.render(vars);

  it('is its own writer, picked by the kinds', () => {
    expect(turnPromptFor({ episode: false, kinds: MORE })).toBe(turnMoreSurfacesPrompt);
    expect(turnPromptFor({ episode: false, kinds: [...MORE].reverse() })).toBe(
      turnMoreSurfacesPrompt
    );
    expect(turnMoreSurfacesPrompt.name).toBe('turn.generate.more_surfaces');
    expect(() => turnPromptFor({ episode: false, kinds: ['none', 'email'] })).toThrow();
  });

  it('sends a beat through the phone or the desk whenever it plausibly can', () => {
    for (const rule of [
      "- The reader's life reaches them through their phone and their desk: texts on",
      '  can plausibly arrive through one of them, it does: a text from someone, an',
      '  email (school, work, a landlord, a friend writing more than a text holds), a',
      '  boarding pass for a trip. A plain beat (surfaceKind none) is for moments in',
      '  person: the reader is with someone, or somewhere, and it is happening there.',
    ]) {
      expect(more.system).toContain(rule);
    }
    expect(more.system).not.toContain('Most beats are not texts');
    expect(more.system).not.toContain('do not reach for a phone');
  });

  it('keeps the texts to the cast, one message each, newest first', () => {
    expect(more.system).toContain(
      '  notifications: 1 to 3, newest first. Each comes from a cast member other'
    );
    expect(more.system).toContain(
      '  than you, named by the id in brackets, and is written in their own voice and'
    );
    expect(more.system).toContain(
      '- One notification is ONE message: no line breaks, and under 90'
    );
  });

  it('keeps a pause on texts', () => {
    expect(more.system).toContain('- A beat that pauses (replyLater not none) is always texts.');
  });

  it('keeps the narrative off whatever is on the surface', () => {
    expect(more.system).toContain('never repeats words that appear on a surface');
  });

  it('says how to write an email and a boarding pass', () => {
    expect(more.system).toContain('set surfaceKind to email');
    expect(more.system).toContain('emailFromCharacterId is their id in brackets');
    expect(more.system).toContain('set surfaceKind to boarding_pass');
    expect(more.system).toContain('airport codes as 3 capital letters');
  });

  it('names no one the reader has not met, and keeps to what a 16-year-old may read', () => {
    expect(more.system).toContain('- An email or a boarding pass names no one outside the cast');
    expect(more.system).toContain(
      'reader who may be 16: nothing sexual, no drinking or drugs as fun'
    );
    expect(more.system).toContain('email that asks for money, passwords or personal details');
  });

  it('changes nothing but the system prompt: the story, and every cache break, are the usual', () => {
    expect(usual.cacheBreaks?.length).toBeGreaterThan(0);
    expect(more.prompt).toBe(usual.prompt);
    expect(more.cacheBreaks).toEqual(usual.cacheBreaks);
    // Everything before the surface rules is the usual system prompt.
    const at = usual.system.indexOf('Surfaces:');
    expect(more.system.slice(0, at)).toBe(usual.system.slice(0, at));
  });

  it('keeps its instructions the same whatever the phase or the script', () => {
    const a = turnMoreSurfacesPrompt.render({ ...vars, phase: 'open', beatsToEnding: 9 }).system;
    const b = turnMoreSurfacesPrompt.render({
      ...vars,
      phase: 'closing',
      beatsToEnding: 0,
      beyondScript: true,
    }).system;
    expect(a).toBe(b);
  });

  // Streamed, a surface is written before the reaction to it (beat-draft.ts).
  it('writes the surface after the texts and before the narrative', () => {
    const schema = turnOutputSchemaFor({ episode: false, kinds: MORE });
    expect(Object.keys(schema.shape)).toStrictEqual([
      'isEnding',
      'headline',
      'surfaceKind',
      'clockTime',
      'dateLabel',
      'notifications',
      'emailFromCharacterId',
      'emailFrom',
      'emailTimeLabel',
      'emailSubject',
      'emailBody',
      'tripFromCode',
      'tripFromCity',
      'tripToCode',
      'tripToCity',
      'tripDateLabel',
      'tripBoardsLabel',
      'tripGate',
      'tripSeat',
      'tripFlight',
      'tripWhenLabel',
      'narrative',
      'replyLater',
      'blockedByCharacterId',
      'choices',
    ]);
    expect(schema.shape.surfaceKind.options).toStrictEqual([...MORE]);
    expect(turnMoreSurfacesPrompt.schema).toBeDefined();
    // Every group's kinds after the base: then DMs, tab and soon (phone apps).
    expect(ALL_SURFACE_KINDS).toStrictEqual([
      ...MORE,
      'dm_messages',
      'bank_transaction',
      'calendar_invite',
    ]);
  });
});

describe('answering an email (post)', () => {
  const RULE = [
    '- Answering an email: on an email beat, a choice that writes back to it carries',
    '  reply too, the one reply that is not a text: the words you send, in your own',
    '  voice, lowercase like your texts, short (a line or two, under',
    '  90 characters). The label still says what the choice is. On an email',
    '  beat reply is only ever the answer to the email: any other choice, texting',
    '  someone about it included, has reply null.',
  ].join('\n');

  const withoutEmail = allTurnParts().filter((parts) => !parts.kinds.includes('email'));
  const withEmail = allTurnParts().filter((parts) => parts.kinds.includes('email'));

  it('is a rule of the email group, with its other rules', () => {
    expect(withEmail.length).toBeGreaterThan(0);
    for (const parts of withEmail) {
      const system = turnPromptFor(parts).render(vars).system;
      expect(system).toContain(RULE);
      // Right after how an email is written.
      expect(system).toContain(`  emailTimeLabel when it came, like "1:31 am", or null.\n${RULE}`);
    }
  });

  it('never reaches a writer without email: its prompt and its schema are as they were', () => {
    expect(withoutEmail.length).toBeGreaterThan(0);
    for (const parts of withoutEmail) {
      const system = turnPromptFor(parts).render(vars).system;
      expect(system).not.toContain('Answering an email');
      expect(system).not.toContain('answering the email');
      // The base rule stands for them: a reply is only ever a text.
      expect(system).toContain('write a reply for a choice that is not literally sending a text.');
      const schema = turnOutputSchemaFor(parts);
      // The base choices, or tab's with its act (phone apps): `reply` is the base one.
      expect(schema.shape.choices.element.shape.reply).toBe(
        turnOutputSchema.shape.choices.element.shape.reply
      );
      expect(JSON.stringify(z.toJSONSchema(schema))).not.toContain('email');
    }
  });

  it("says in the email writer's schema that a reply can answer the email", () => {
    for (const parts of withEmail) {
      const choice = turnOutputSchemaFor(parts).shape.choices.element;
      expect(choice.shape.reply.description).toContain('your answer to the email');
      // With tab on offer too (phone apps), each choice still says what it does there.
      expect(Object.keys(choice.shape)).toStrictEqual(
        parts.kinds.includes('bank_transaction')
          ? ['label', 'description', 'reply', 'act']
          : ['label', 'description', 'reply']
      );
      const act = parts.kinds.includes('bank_transaction') ? { act: 'none' } : {};
      expect(
        choice.safeParse({ label: 'Write back', description: null, reply: 'ok', ...act }).success
      ).toBe(true);
    }
  });

  describe('in the playthrough', () => {
    const turn = {
      turnOrder: 1,
      headline: 'Maya wrote you an email.',
      narrativeContent: 'You read it twice.',
      surfaceLines: ['In your inbox, from Maya, "about the key": i kept it.'],
      choices: [],
      selectedChoiceLabel: 'Write back',
      selectedChoiceReply: 'keep it. i mean that.',
    };

    it('says a reply to an email was written back, not texted', () => {
      const session = { ...vars.session, turns: [{ ...turn, repliedByEmail: true }] };
      const { prompt } = turnMoreSurfacesPrompt.render({ ...vars, session });
      expect(prompt).toContain('  You wrote back to the email: keep it. i mean that.');
      expect(prompt).not.toContain('You texted');
    });

    it('keeps "You texted" for every other reply, in every writer', () => {
      const session = { ...vars.session, turns: [turn] };
      for (const parts of allTurnParts()) {
        const { prompt } = turnPromptFor(parts).render({ ...vars, session });
        expect(prompt).toContain('  You texted: keep it. i mean that.');
        expect(prompt).not.toContain('wrote back to the email');
      }
    });
  });
});
