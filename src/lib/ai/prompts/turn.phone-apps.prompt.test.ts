import { describe, expect, it } from 'vitest';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import {
  turnOutputSchema,
  turnOutputSchemaFor,
  turnPhoneAppsPrompt,
  turnPrompt,
  turnPromptFor,
  type TurnVars,
} from './turn.prompt';
import {
  BOARDING_PASS_TYPE,
  CALENDAR_INVITE_TYPE,
  DM_TYPE,
  EMAIL_TYPE,
  SURFACE_KINDS,
} from '@/lib/surfaces';

const turnPhoneAppsOutputSchema = turnOutputSchemaFor({
  episode: false,
  kinds: [...SURFACE_KINDS, DM_TYPE, CALENDAR_INVITE_TYPE],
});
import type { PromptStanding } from './standings';

const INVITE_FIELDS = [
  'inviteFromCharacterId',
  'inviteTitle',
  'inviteDay',
  'inviteWeekday',
  'inviteInDays',
  'inviteMonth',
  'inviteDayOfMonth',
  'inviteTime',
  'invitePlace',
  'inviteNote',
  'inviteGoingCharacterIds',
];

/**
 * The beat writer with phone apps: the usual prompt and the usual schema, plus
 * DMs. Everything any other reader is sent stays word for word what it was,
 * and so does everything a phone-apps reader's cache relies on.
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
const MAYA = { ...SELF, id: 'maya-character', personId: 'p1', name: 'Maya', isSelf: false };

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

const session: SessionContext = {
  sessionId: 'sess-1',
  storylineId: 's1',
  turns: [
    {
      turnOrder: 1,
      headline: 'Maya just texted you.',
      narrativeContent: 'You read it twice.',
      surfaceLines: ['On your phone — Maya: "are you up"'],
      choices: [],
      selectedChoiceLabel: 'Text back',
      selectedChoiceReply: 'yeah',
    },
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
  memory: null,
  facts: [],
};

const RULES = "Besides texts, the reader's phone has DMs";

describe('the beat writer with phone apps', () => {
  it('is its own prompt, so the usual one is never asked for DMs', () => {
    expect(turnPhoneAppsPrompt.name).toBe('turn.generate.phone_apps');
    expect(turnPrompt.name).toBe('turn.generate');
    expect(turnPhoneAppsPrompt.stage).toBe(turnPrompt.stage);
    expect(turnPrompt.render(vars).prompt).not.toContain(RULES);
    expect(turnPrompt.render(vars).prompt).not.toContain('dm_messages');
  });

  it('never changes the system prompt: the rules travel in the user section', () => {
    expect(turnPhoneAppsPrompt.render(vars).system).toBe(turnPrompt.render(vars).system);
  });

  it('keeps every cache break the usual prompt has, and the text before each', () => {
    for (const given of [vars, { ...vars, standings: [maya] }]) {
      const usual = turnPrompt.render(given);
      const phone = turnPhoneAppsPrompt.render(given);
      expect(usual.cacheBreaks?.length).toBeGreaterThan(0);
      expect(phone.cacheBreaks).toEqual(usual.cacheBreaks);
      for (const at of usual.cacheBreaks ?? []) {
        expect(phone.prompt.slice(0, at)).toBe(usual.prompt.slice(0, at));
      }
      // Everything up to the rules is the usual prompt, word for word, and the
      // rest is the usual prompt's rest.
      const at = phone.prompt.indexOf('## DMs');
      expect(at).toBeGreaterThan(0);
      expect(usual.prompt.startsWith(phone.prompt.slice(0, at))).toBe(true);
      const after = phone.prompt.slice(phone.prompt.indexOf('## Where the story is'));
      expect(usual.prompt.endsWith(after)).toBe(true);
    }
  });

  it('puts its rules after the playthrough and the standings, before where the story is', () => {
    const { prompt } = turnPhoneAppsPrompt.render({ ...vars, standings: [maya] });
    const rules = prompt.indexOf('## DMs');
    expect(rules).toBeGreaterThan(prompt.indexOf('## This playthrough so far'));
    expect(rules).toBeGreaterThan(prompt.indexOf('## How they see the reader'));
    expect(rules).toBeLessThan(prompt.indexOf('## Where the story is'));
    for (const rule of [
      RULES,
      'set\n  surfaceKind to dm_messages',
      'Every message in a DM beat is from that one person.',
      'carries reply, the words you send',
      'Most beats are still neither.',
    ]) {
      expect(prompt).toContain(rule);
    }
  });

  it('is the usual prompt in every other way: pauses, crossings and endings still apply', () => {
    const paused = turnPhoneAppsPrompt.render({ ...vars, pausesAllowed: true }).prompt;
    expect(paused).toContain('This beat pauses the story.');
    const ending = turnPhoneAppsPrompt.render({ ...vars, phase: 'must_end' }).prompt;
    expect(ending).toContain('Write the ending of this story');
  });
});

describe('the turn schemas', () => {
  const beat = {
    isEnding: false,
    headline: 'Maya just DMed you.',
    clockTime: '1:47',
    dateLabel: null,
    notifications: [{ senderCharacterId: 'k1', text: 'saw your story' }],
    narrative: 'You stare at it.',
    replyLater: 'none',
    choices: [
      { label: 'DM back', description: null, reply: 'lol thanks' },
      { label: 'Leave it on read', description: null, reply: null },
    ],
  };

  // The phone-apps writer's beat: the invite's fields too (null), and an act on each choice.
  const phoneBeat = {
    ...beat,
    inviteFromCharacterId: null,
    inviteTitle: null,
    inviteDay: null,
    inviteWeekday: null,
    inviteInDays: null,
    inviteMonth: null,
    inviteDayOfMonth: null,
    inviteTime: null,
    invitePlace: null,
    inviteNote: null,
    inviteGoingCharacterIds: [],
    choices: beat.choices.map((choice) => ({ ...choice, act: 'none' })),
  };

  it('lets only the phone-apps writer choose DMs', () => {
    expect(
      turnPhoneAppsOutputSchema.safeParse({ ...phoneBeat, surfaceKind: 'dm_messages' }).success
    ).toBe(true);
    expect(turnOutputSchema.safeParse({ ...beat, surfaceKind: 'dm_messages' }).success).toBe(false);
  });

  it('lets only the phone-apps writer write a calendar invite, with acts on its choices', () => {
    const invite = {
      ...phoneBeat,
      surfaceKind: 'calendar_invite',
      inviteFromCharacterId: 'k1',
      inviteTitle: "party at maya's",
      inviteDay: 'weekday',
      inviteWeekday: 'saturday',
      inviteTime: '21:00',
      choices: [
        { label: "i'm in", description: null, reply: null, act: 'calendar_accept' },
        { label: "can't make it", description: null, reply: null, act: 'calendar_decline' },
      ],
    };
    expect(turnPhoneAppsOutputSchema.safeParse(invite).success).toBe(true);
    expect(turnOutputSchema.safeParse({ ...beat, surfaceKind: 'calendar_invite' }).success).toBe(
      false
    );
    // An act that isn't one is refused by the schema.
    const wrong = {
      ...invite,
      choices: [{ ...invite.choices[0], act: 'bank_pay' }, invite.choices[1]],
    };
    expect(turnPhoneAppsOutputSchema.safeParse(wrong).success).toBe(false);
  });

  it('takes texts and plain beats in both', () => {
    for (const surfaceKind of ['imessage_notifications', 'none']) {
      expect(turnOutputSchema.safeParse({ ...beat, surfaceKind }).success).toBe(true);
      expect(turnPhoneAppsOutputSchema.safeParse({ ...phoneBeat, surfaceKind }).success).toBe(true);
    }
  });

  it('has the usual fields in the usual order, with the invite after the texts', () => {
    const usual = Object.keys(turnOutputSchema.shape);
    const at = usual.indexOf('narrative');
    expect(Object.keys(turnPhoneAppsOutputSchema.shape)).toEqual([
      ...usual.slice(0, at),
      ...INVITE_FIELDS,
      ...usual.slice(at),
    ]);
  });
});

describe('composed with the other parts', () => {
  const MORE = [...SURFACE_KINDS, EMAIL_TYPE, BOARDING_PASS_TYPE] as const;

  it('names each writer by its parts, phone apps last', () => {
    expect(
      turnPromptFor({ episode: false, kinds: [...SURFACE_KINDS, DM_TYPE, CALENDAR_INVITE_TYPE] })
        .name
    ).toBe('turn.generate.phone_apps');
    expect(
      turnPromptFor({ episode: true, kinds: [...SURFACE_KINDS, DM_TYPE, CALENDAR_INVITE_TYPE] })
        .name
    ).toBe('turn.episode.phone_apps');
    expect(
      turnPromptFor({ episode: true, kinds: [...MORE, DM_TYPE, CALENDAR_INVITE_TYPE] }).name
    ).toBe('turn.episode.more_surfaces.phone_apps');
  });

  it('adds only its user-section rules and its kind to any writer', () => {
    for (const episode of [false, true]) {
      for (const base of [SURFACE_KINDS, MORE]) {
        const without = turnPromptFor({ episode, kinds: base });
        const withDms = turnPromptFor({ episode, kinds: [...base, DM_TYPE, CALENDAR_INVITE_TYPE] });
        const a = without.render(vars);
        const b = withDms.render(vars);
        expect(b.system).toBe(a.system);
        expect(b.cacheBreaks).toEqual(a.cacheBreaks);
        expect(b.prompt.replace(/## DMs[\s\S]*?\n\n## Calendar invites[\s\S]*?\n\n/, '')).toBe(
          a.prompt
        );
        const usual = Object.keys((without.schema as unknown as { shape: object }).shape);
        const at = usual.indexOf('narrative');
        expect(Object.keys((withDms.schema as unknown as { shape: object }).shape)).toEqual([
          ...usual.slice(0, at),
          ...INVITE_FIELDS,
          ...usual.slice(at),
        ]);
      }
    }
  });

  it('lets an episodic writer write DMs', () => {
    const schema = turnOutputSchemaFor({
      episode: true,
      kinds: [...SURFACE_KINDS, DM_TYPE, CALENDAR_INVITE_TYPE],
    });
    expect((schema.shape.surfaceKind as unknown as { options: string[] }).options).toContain(
      'dm_messages'
    );
  });
});
