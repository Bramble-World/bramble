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
  BANK_TYPE,
  BOARDING_PASS_TYPE,
  CALENDAR_INVITE_TYPE,
  DM_TYPE,
  EMAIL_TYPE,
  SURFACE_KINDS,
} from '@/lib/surfaces';

const PHONE = [DM_TYPE, BANK_TYPE, CALENDAR_INVITE_TYPE] as const;
const turnPhoneAppsOutputSchema = turnOutputSchemaFor({
  episode: false,
  kinds: [...SURFACE_KINDS, ...PHONE],
});

/** The phone-apps rules in the user section: DMs, then tab, then soon, each ending on a blank line. */
const PHONE_RULES =
  /## Phone apps[\s\S]*?\n\n## DMs[\s\S]*?\n\n## tab[\s\S]*?\n\n## Calendar invites[\s\S]*?\n\n/;
import type { PromptStanding } from './standings';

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
      surfaceLines: ['On your phone, Maya: "are you up"'],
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
      const at = phone.prompt.indexOf('## Phone apps');
      expect(at).toBeGreaterThan(0);
      expect(usual.prompt.startsWith(phone.prompt.slice(0, at))).toBe(true);
      const after = phone.prompt.slice(phone.prompt.indexOf('## Where the story is'));
      expect(usual.prompt.endsWith(after)).toBe(true);
      expect(phone.prompt.replace(PHONE_RULES, '')).toBe(usual.prompt);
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
    ]) {
      expect(prompt).toContain(rule);
    }
  });

  it('tells the model about tab, and the balance it has to fit, after the DMs', () => {
    const { prompt } = turnPhoneAppsPrompt.render({ ...vars, tabBalanceCents: 21_240 });
    const tab = prompt.indexOf('## tab');
    expect(tab).toBeGreaterThan(prompt.indexOf('## DMs'));
    expect(tab).toBeLessThan(prompt.indexOf('## Where the story is'));
    for (const rule of [
      'Their balance is $212.40.',
      'set surfaceKind to bank_transaction',
      'On a request, one choice pays it (act bank_pay)',
      '(act bank_decline)',
      'Never over $100',
      'nothing with alcohol,\n  gambling or bets, no loans, debt, rent or bills',
      'an ending is never a request',
    ]) {
      expect(prompt).toContain(rule);
    }
    // Only the balance line moves with the balance: the cache breaks never do.
    const other = turnPhoneAppsPrompt.render({ ...vars, tabBalanceCents: 650 });
    expect(other.cacheBreaks).toEqual(turnPhoneAppsPrompt.render(vars).cacheBreaks);
    expect(other.prompt.replace('$6.50', '$212.40')).toBe(prompt);
  });

  it('lets a beat of DMs pause, its reply coming in DMs', () => {
    const { prompt } = turnPhoneAppsPrompt.render(vars);
    expect(prompt).toContain('A beat of DMs can pause too (replyLater not none)');
    expect(prompt).not.toContain('is texts, never DMs');
  });

  it("opens a reply owed since a pause with them, in the conversation's app", () => {
    const dms = turnPhoneAppsPrompt.render({
      ...vars,
      reply: { channel: 'dms', fromCharacterId: MAYA.id },
    }).prompt;
    expect(dms).toContain("## Maya's reply");
    expect(dms).toContain('as DMs from\nMaya: surfaceKind dm_messages');
    const texts = turnPhoneAppsPrompt.render({
      ...vars,
      reply: { channel: 'texts', fromCharacterId: MAYA.id },
    }).prompt;
    expect(texts).toContain('as texts from\nMaya: surfaceKind imessage_notifications');
    // Absent, the prompt is exactly the usual one.
    expect(turnPhoneAppsPrompt.render(vars).prompt).not.toContain("'s reply");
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
    blockedByCharacterId: null,
    choices: [
      { label: 'DM back', description: null, reply: 'lol thanks' },
      { label: 'Leave it on read', description: null, reply: null },
    ],
  };
  // Every phone app's fields, null: tab's, then soon's.
  const noBank = {
    bankKind: null,
    bankCharacterId: null,
    bankMerchant: null,
    bankAmount: null,
    bankNote: null,
    bankWhat: null,
    bankWhen: null,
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
  };
  /** The same beat as the phone-apps writer writes it: tab's fields, and an act on each choice. */
  const phoneBeat = {
    ...beat,
    ...noBank,
    choices: beat.choices.map((c) => ({ ...c, act: 'none' })),
  };

  it('lets only the phone-apps writer choose DMs and tab', () => {
    const dm = { ...phoneBeat, surfaceKind: 'dm_messages' };
    expect(turnPhoneAppsOutputSchema.safeParse(dm).success).toBe(true);
    expect(turnOutputSchema.safeParse({ ...beat, surfaceKind: 'dm_messages' }).success).toBe(false);
    const request = {
      ...phoneBeat,
      surfaceKind: 'bank_transaction',
      notifications: [],
      bankKind: 'request',
      bankCharacterId: 'k1',
      bankAmount: 18,
      bankNote: '🍕 pizza night',
      choices: [
        { label: 'Pay Maya back', description: null, reply: null, act: 'bank_pay' },
        { label: 'Not right now', description: null, reply: null, act: 'bank_decline' },
      ],
    };
    expect(turnPhoneAppsOutputSchema.safeParse(request).success).toBe(true);
    expect(turnOutputSchema.safeParse({ ...beat, surfaceKind: 'bank_transaction' }).success).toBe(
      false
    );
    expect(
      turnPhoneAppsOutputSchema.safeParse({
        ...request,
        choices: request.choices.map((c) => ({ ...c, act: 'bank_refund' })),
      }).success
    ).toBe(false);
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
    // A day as a date is the model's arithmetic, which the schema refuses.
    expect(
      turnPhoneAppsOutputSchema.safeParse({ ...invite, inviteDay: '2026-12-12' }).success
    ).toBe(false);
  });

  it('takes texts and plain beats in both', () => {
    for (const surfaceKind of ['imessage_notifications', 'none']) {
      expect(turnOutputSchema.safeParse({ ...beat, surfaceKind }).success).toBe(true);
      expect(turnPhoneAppsOutputSchema.safeParse({ ...phoneBeat, surfaceKind }).success).toBe(true);
    }
  });

  it("has the usual fields in the usual order, with tab's after the texts and before the narrative", () => {
    const usual = Object.keys(turnOutputSchema.shape);
    const narrative = usual.indexOf('narrative');
    expect(Object.keys(turnPhoneAppsOutputSchema.shape)).toEqual([
      ...usual.slice(0, narrative),
      ...Object.keys(noBank),
      ...usual.slice(narrative),
    ]);
  });

  it('leaves the usual choice alone, and adds act last on the phone-apps one', () => {
    const element = (schema: typeof turnPhoneAppsOutputSchema | typeof turnOutputSchema) =>
      Object.keys(
        (schema.shape.choices as unknown as { element: { shape: object } }).element.shape
      );
    expect(element(turnOutputSchema)).toEqual(['label', 'description', 'reply']);
    expect(element(turnPhoneAppsOutputSchema)).toEqual(['label', 'description', 'reply', 'act']);
  });
});

const noBankFields = {
  bankKind: null,
  bankCharacterId: null,
  bankMerchant: null,
  bankAmount: null,
  bankNote: null,
  bankWhat: null,
  bankWhen: null,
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
};

describe('composed with the other parts', () => {
  const MORE = [...SURFACE_KINDS, EMAIL_TYPE, BOARDING_PASS_TYPE] as const;

  it('names each writer by its parts, phone apps last', () => {
    expect(turnPromptFor({ episode: false, kinds: [...SURFACE_KINDS, ...PHONE] }).name).toBe(
      'turn.generate.phone_apps'
    );
    expect(turnPromptFor({ episode: true, kinds: [...SURFACE_KINDS, ...PHONE] }).name).toBe(
      'turn.episode.phone_apps'
    );
    expect(turnPromptFor({ episode: true, kinds: [...MORE, ...PHONE] }).name).toBe(
      'turn.episode.more_surfaces.phone_apps'
    );
  });

  it('is one group: any of DMs, tab and soon without the others is no writer', () => {
    expect(() => turnPromptFor({ episode: false, kinds: [...SURFACE_KINDS, DM_TYPE] })).toThrow();
    expect(() => turnPromptFor({ episode: false, kinds: [...SURFACE_KINDS, BANK_TYPE] })).toThrow();
    expect(() =>
      turnPromptFor({ episode: false, kinds: [...SURFACE_KINDS, DM_TYPE, BANK_TYPE] })
    ).toThrow();
  });

  it('adds only its user-section rules and its kind to any writer', () => {
    for (const episode of [false, true]) {
      for (const base of [SURFACE_KINDS, MORE]) {
        const without = turnPromptFor({ episode, kinds: base });
        const withPhone = turnPromptFor({ episode, kinds: [...base, ...PHONE] });
        const given = { ...vars, tabBalanceCents: 21_240 };
        const a = without.render(given);
        const b = withPhone.render(given);
        expect(b.system).toBe(a.system);
        expect(b.cacheBreaks).toEqual(a.cacheBreaks);
        expect(b.prompt.replace(PHONE_RULES, '')).toBe(a.prompt);
        // The writer without phone apps never hears of tab, whatever it's given.
        expect(a.prompt).not.toContain('tab');
        expect(Object.keys((withPhone.schema as unknown as { shape: object }).shape)).toEqual(
          Object.keys((without.schema as unknown as { shape: object }).shape).flatMap((key) =>
            key === 'narrative' ? [...Object.keys(noBankFields), key] : [key]
          )
        );
      }
    }
  });

  it('lets an episodic writer write DMs, tab and soon', () => {
    const schema = turnOutputSchemaFor({ episode: true, kinds: [...SURFACE_KINDS, ...PHONE] });
    const options = (schema.shape.surfaceKind as unknown as { options: string[] }).options;
    expect(options).toContain('dm_messages');
    expect(options).toContain('bank_transaction');
    expect(options).toContain('calendar_invite');
  });
});

/**
 * Why no app beat was ever written (2026-12-07): the system prompt the
 * phone-apps writer shares with the usual one says a beat is texts or none,
 * and every app's own rules said it was rare ("Most beats are still neither",
 * "An invite is rare", "most beats are not money"). Since PHONE_APPS went on,
 * 138 beats were offered the apps and none was written in one.
 */
describe('how often the writer reaches for a phone app', () => {
  /** A playthrough of beats, each on the given surface types. */
  const played = (...types: string[][]): SessionContext => ({
    ...session,
    turns: types.map((surfaceTypes, i) => ({
      ...session.turns[0]!,
      turnOrder: i + 1,
      surfaceTypes,
    })),
  });
  const TEXTS = ['imessage_notifications'];
  const NUDGE = 'none of the last';

  it('says the apps widen the surface rules above, and how often to use them', () => {
    const { prompt } = turnPhoneAppsPrompt.render(vars);
    expect(prompt).toContain('## Phone apps');
    expect(prompt).toContain("The Surfaces rules above leave out the phone's apps.");
    expect(prompt).toContain('about one in five');
    expect(prompt).toContain('Never force one');
    expect(prompt.indexOf('## Phone apps')).toBeLessThan(prompt.indexOf('## DMs'));
  });

  it('no longer tells the model that each app is rare', () => {
    const { prompt } = turnPhoneAppsPrompt.render(vars);
    for (const damper of ['An invite is rare', 'most beats are not money']) {
      expect(prompt).not.toContain(damper);
    }
  });

  it('nudges once several beats on the phone in a row came in texts', () => {
    const due = turnPhoneAppsPrompt.render({
      ...vars,
      session: played(TEXTS, [], TEXTS, TEXTS, TEXTS),
    }).prompt;
    expect(due).toContain(NUDGE);
    // Not yet: three texts beats, or an app beat among the last few.
    for (const recent of [
      played(TEXTS, TEXTS, TEXTS),
      played(TEXTS, TEXTS, ['dm_messages'], TEXTS, TEXTS),
      played(TEXTS, TEXTS, TEXTS, ['bank_transaction'], TEXTS, TEXTS),
    ]) {
      expect(turnPhoneAppsPrompt.render({ ...vars, session: recent }).prompt).not.toContain(NUDGE);
    }
  });

  it('never nudges a writer without phone apps, nor on a reply owed or an ending', () => {
    const long = played(TEXTS, TEXTS, TEXTS, TEXTS, TEXTS);
    expect(turnPrompt.render({ ...vars, session: long }).prompt).not.toContain(NUDGE);
    expect(
      turnPhoneAppsPrompt.render({
        ...vars,
        session: long,
        reply: { channel: 'texts', fromCharacterId: MAYA.id },
      }).prompt
    ).not.toContain(NUDGE);
    expect(
      turnPhoneAppsPrompt.render({ ...vars, session: long, phase: 'must_end' }).prompt
    ).not.toContain(NUDGE);
  });
});
