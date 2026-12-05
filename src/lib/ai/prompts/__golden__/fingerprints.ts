import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { StorylineContext } from '@/lib/services/generation/generation.types';
import { turnPromptFor, type TurnVars } from '../turn.prompt';
import { SURFACE_KINDS } from '@/lib/surfaces';
import {
  consequencePrompt,
  duetConsequencePrompt,
  lifeConsequencePrompt,
  lifeDuetConsequencePrompt,
  lifeDuetYouConsequencePrompt,
  lifeYouConsequencePrompt,
  type ConsequenceVars,
} from '../consequence.prompt';
import type { PromptSpec } from '../../prompt';

/**
 * Fingerprints of every prompt a reader without phone apps can be sent: each
 * writer's system prompt, user prompt, cache breaks and JSON schema, rendered
 * from fixed context in every shape it takes. Computed on `dev` before soon
 * and pinned in `unchanged.prompt.test.ts`, so a change that moves a byte of
 * anyone else's prompt, schema or cache fails the build.
 *
 * Self-contained on purpose: it imports only what existed before soon, so the
 * same file runs on the commit it was pinned from.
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
    setting: 'A small town in winter.',
    tone: 'tender',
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
  background: { storylineLevel: ['It snowed all week.'], byCharacterId: {} },
  motifs: [],
};

const standings = [
  {
    characterId: MAYA.id,
    name: 'Maya',
    standing: { closeness: 72, trust: 31, tension: 58 },
    line: 'still a bit hurt about the party',
    memory: 'you covered for her',
    facts: ['you read her texts'],
  },
];

const turnVars: TurnVars = {
  storyline,
  session: {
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
  },
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
};

const TURN_VARIANTS: Record<string, TurnVars> = {
  plain: turnVars,
  life: { ...turnVars, standings, you: { mood: 30, social: 70 } },
  paused: { ...turnVars, pausesAllowed: true },
  closing: { ...turnVars, phase: 'closing' },
  crossing: {
    ...turnVars,
    crossing: {
      partnerCharacterId: MAYA.id,
      title: 'She told',
      description: 'Maya told your mum.',
    },
  },
  episode: {
    ...turnVars,
    episode: { number: 2, of: 4, beat: 1, phase: 'open', last: false, previousHook: 'who was it' },
  } as TurnVars,
};

const consequenceVars: ConsequenceVars = {
  storyline,
  playheadOrder: 6000,
  decision: {
    headline: 'Maya texts.',
    narrativeContent: 'You read it twice.',
    surfaceLines: ['On your phone — Maya: "saturday?"'],
    chosenLabel: 'Say yes to saturday',
    chosenDescription: null,
    rejectedLabels: ['Say nothing'],
  },
};

const CONSEQUENCE_VARIANTS: Record<string, ConsequenceVars> = {
  plain: consequenceVars,
  life: { ...consequenceVars, standings },
  lifeYou: { ...consequenceVars, standings, you: { mood: 30, social: 70 } },
  duet: {
    ...consequenceVars,
    partnerCharacterId: MAYA.id,
    standings,
    you: { mood: 30, social: 70 },
  },
};

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

function fingerprint<V>(spec: PromptSpec<V, unknown>, vars: V): string {
  const rendered = spec.render(vars);
  return hash({
    name: spec.name,
    system: rendered.system,
    prompt: rendered.prompt,
    cacheBreaks: rendered.cacheBreaks ?? null,
    schema: z.toJSONSchema(spec.schema as z.ZodType),
  });
}

/** Every writer and consequence prompt a reader without phone apps can be sent, fingerprinted. */
export function unchangedFingerprints(): Record<string, string> {
  const out: Record<string, string> = {};
  const MORE = [...SURFACE_KINDS, 'email', 'boarding_pass'] as const;
  for (const episode of [false, true]) {
    for (const kinds of [SURFACE_KINDS, MORE]) {
      const spec = turnPromptFor({ episode, kinds });
      for (const [variant, vars] of Object.entries(TURN_VARIANTS)) {
        out[`${spec.name}:${variant}`] = fingerprint(spec as PromptSpec<TurnVars, unknown>, vars);
      }
    }
  }
  const consequences = [
    consequencePrompt,
    duetConsequencePrompt,
    lifeConsequencePrompt,
    lifeDuetConsequencePrompt,
    lifeYouConsequencePrompt,
    lifeDuetYouConsequencePrompt,
  ] as PromptSpec<ConsequenceVars, unknown>[];
  for (const spec of consequences) {
    for (const [variant, vars] of Object.entries(CONSEQUENCE_VARIANTS)) {
      out[`${spec.name}:${variant}`] = fingerprint(spec, vars);
    }
  }
  return out;
}

if (process.argv[1]?.endsWith('fingerprints.ts')) {
  console.log(JSON.stringify(unchangedFingerprints(), null, 2));
}
