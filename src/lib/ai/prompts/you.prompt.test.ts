import { describe, expect, it } from 'vitest';
import type { StorylineContext } from '@/lib/services/generation/generation.types';
import type { ChatGPTContext } from '@/lib/chatgpt/context';
import { SEED_STORIES } from '@/lib/pool/seeds';
import type { StoryTemplate } from '@/lib/pool/template';
import type { PromptSpec } from '../prompt';
import { readerPronouns, renderReader, type ReaderPronouns } from './you';
import { allTurnParts, turnPromptFor, type TurnVars } from './turn.prompt';
import {
  consequencePrompt,
  duetConsequencePrompt,
  lifeConsequencePromptFor,
  type ConsequenceVars,
} from './consequence.prompt';
import { endingLifePrompt, endingPrompt, type EndingVars } from './ending.prompt';
import { recastPrompt, type RecastVars } from './recast.prompt';
import { personalRewritePrompt } from './personal.prompt';
import { duetWritePrompt } from './duet.prompt';
import { cardPrompt } from './card.prompt';

const VALUES: ReaderPronouns[] = ['he', 'she', 'they', null];

const OVERRIDE =
  'If anything else in this prompt (your line in the cast, what has happened, the background) implies otherwise, these pronouns win: change that detail to fit, without remarking on it.';
const HE = `The reader is he/him. Everyone refers to the reader this way, and the reader's body, life and roles fit it: the reader is never pregnant, never "the girl who…", never called "she". ${OVERRIDE}`;
const SHE = `The reader is she/her. Everyone refers to the reader this way, and the reader's body, life and roles fit it: the reader is never "the guy who…", never called "he". ${OVERRIDE}`;
const THEY = `The reader is they/them. Everyone refers to the reader this way, and the reader's body, life and roles fit it: the reader is never called "he" or "she", and no gendered words for the reader. ${OVERRIDE}`;
const UNKNOWN =
  'The reader\'s gender is not known, and that outranks anything else in this prompt that implies one: never give the reader a gender. No gendered words for the reader (girl, guy, bridesmaid, groomsman, girlfriend, boyfriend): keep the role and drop the word ("maid of honor" becomes "in the wedding party"). No plot that needs a gender, and when anyone mentions the reader they say "they".';
const UNKNOWN_FROM_NOTES =
  "The reader's gender is not known: follow only what the notes below say about the reader, and never add a gender they don't.";

const LINES: Record<string, string> = { he: HE, she: SHE, they: THEY, null: UNKNOWN };
/** The line a prompt should carry: `personal.rewrite` has its own for null. */
const lineFor = (pronouns: ReaderPronouns, name?: string) =>
  pronouns === null && name === 'personal.rewrite' ? UNKNOWN_FROM_NOTES : LINES[String(pronouns)];

describe('renderReader', () => {
  it.each(VALUES)('says who the reader is for %s', (pronouns) => {
    expect(renderReader(pronouns)).toEqual(['## The reader', lineFor(pronouns), '']);
  });

  it("from the player's own notes, follows them when there are no pronouns", () => {
    expect(renderReader(null, { unknown: 'notes' })).toEqual([
      '## The reader',
      UNKNOWN_FROM_NOTES,
      '',
    ]);
    expect(renderReader('he', { unknown: 'notes' })).toEqual(renderReader('he'));
  });
});

function storylineFor(pronouns: ReaderPronouns): StorylineContext {
  const self = {
    id: 'self-character',
    personId: 'p0',
    name: 'Blossom',
    role: 'protagonist' as const,
    description: null,
    voice: null,
    want: null,
    avoids: null,
    isSelf: true,
    pronouns,
  };
  const maya = { ...self, id: 'maya-character', personId: 'p1', name: 'Maya', isSelf: false };
  return {
    storyline: {
      id: 's1',
      title: 'The spare key',
      setting: 'A small town in winter.',
      tone: 'tender',
      arcSummary: null,
      targetBeats: 20,
      openingId: null,
    },
    characters: [maya, self],
    relationships: [],
    timeline: Array.from({ length: 12 }, (_, i) => ({
      id: `e${i}`,
      narrativeOrder: (i + 1) * 1000,
      title: `Beat ${i}`,
      description: `Something happens at ${i}.`,
      stakes: null,
      origin: 'extracted' as const,
      occurredAt: null,
      participantCharacterIds: [maya.id],
    })),
    background: { storylineLevel: [], byCharacterId: {} },
    motifs: [],
  };
}

describe('readerPronouns', () => {
  it("is the self character's, wherever it is in the cast", () => {
    for (const pronouns of VALUES) expect(readerPronouns(storylineFor(pronouns))).toBe(pronouns);
  });

  it('is null without a self character', () => {
    const story = storylineFor('he');
    expect(readerPronouns({ characters: story.characters.filter((c) => !c.isSelf) })).toBeNull();
  });
});

const session = {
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

/**
 * Every prompt that writes "you", rendered for a reader with these pronouns.
 * Each must put the reader's line in its user section and leave its system
 * prompt (and with it the cache every reader shares) as it is for anyone.
 */
const PROMPTS: Record<string, (pronouns: ReaderPronouns) => { system: string; prompt: string }> = {
  ...Object.fromEntries(
    allTurnParts().map((parts) => {
      const writer = turnPromptFor(parts);
      return [
        writer.name,
        (pronouns: ReaderPronouns) =>
          writer.render({
            storyline: storylineFor(pronouns),
            session,
            beyondScript: false,
            phase: 'open',
            beatsToEnding: null,
          } satisfies TurnVars),
      ];
    })
  ),
  ...Object.fromEntries(
    [
      consequencePrompt,
      duetConsequencePrompt,
      ...[false, true].flatMap((duet) =>
        [false, true].flatMap((you) =>
          [false, true].map((plans) => lifeConsequencePromptFor({ duet, you, plans }))
        )
      ),
    ].map((spec) => [
      spec.name,
      (pronouns: ReaderPronouns) =>
        (spec as PromptSpec<ConsequenceVars, unknown>).render({
          storyline: storylineFor(pronouns),
          playheadOrder: 6000,
          standings: [
            {
              characterId: 'maya-character',
              name: 'Maya',
              standing: { closeness: 72, trust: 31, tension: 58 },
              line: null,
              memory: null,
              facts: [],
            },
          ],
          you: { mood: 30, social: 70 },
          decision: {
            headline: 'Maya texts.',
            narrativeContent: 'You read it twice.',
            surfaceLines: [],
            chosenLabel: 'Say yes',
            chosenDescription: null,
            rejectedLabels: [],
          },
        }),
    ])
  ),
  ...Object.fromEntries(
    [endingPrompt, endingLifePrompt].map((spec) => [
      spec.name,
      (reader: ReaderPronouns) =>
        (spec as PromptSpec<EndingVars, unknown>).render({
          title: 'the night before',
          tone: 'tender',
          people: ['Maya'],
          toYou: [],
          reader,
          session,
          lifeLine: spec === endingLifePrompt,
        }),
    ])
  ),
  [recastPrompt.name]: (reader) =>
    recastPrompt.render({
      story: SEED_STORIES['soft-launch'] as StoryTemplate,
      reader,
      fixed: [],
      people: [
        {
          personId: '7f3a9c10-0000-4000-8000-000000000001',
          name: 'Nessa',
          pronouns: 'she',
          toYou: 'your best friend',
          tier: 'main',
          standing: null,
          line: null,
          memory: null,
          facts: [],
        },
      ],
    } satisfies RecastVars),
  [personalRewritePrompt.name]: (reader) =>
    personalRewritePrompt.render({
      context: {
        about: 'my best friend Priya got into the summer program and I did not.',
        people: [{ name: 'Priya', relationship: 'best friend', details: '' }],
        you: null,
      } satisfies ChatGPTContext,
      reader,
      targetBeats: 20,
    }),
};

describe('every prompt that writes "you"', () => {
  it('covers every beat writer, consequence step, ending, recast and personal story', () => {
    const names = Object.keys(PROMPTS);
    expect(names).toEqual(expect.arrayContaining(allTurnParts().map((p) => turnPromptFor(p).name)));
    expect(names.filter((n) => n.startsWith('consequence.'))).toHaveLength(10);
    expect(names).toEqual(
      expect.arrayContaining([
        'ending.summarise',
        'ending.summarise.life',
        'story.recast',
        'personal.rewrite',
      ])
    );
  });

  it.each(Object.keys(PROMPTS))(
    '%s says who the reader is, in the user section, for every value',
    (name) => {
      for (const pronouns of VALUES) {
        const { system, prompt } = PROMPTS[name](pronouns);
        expect(prompt).toContain(`## The reader\n${lineFor(pronouns, name)}\n`);
        for (const any of VALUES) expect(system).not.toContain(lineFor(any, name));
        for (const other of VALUES.filter((v) => v !== pronouns)) {
          expect(prompt).not.toContain(lineFor(other, name));
        }
      }
    }
  );

  it.each(Object.keys(PROMPTS))('%s has the same system prompt for every reader', (name) => {
    const systems = new Set(VALUES.map((pronouns) => PROMPTS[name](pronouns).system));
    expect(systems.size).toBe(1);
  });

  it('puts the line in the beat writer just before the cast, after every cache break', () => {
    const writer = turnPromptFor({ episode: false, kinds: allTurnParts()[0].kinds });
    const rendered = writer.render({
      storyline: storylineFor('he'),
      session,
      beyondScript: false,
      phase: 'open',
      beatsToEnding: null,
    });
    const at = rendered.prompt.indexOf('## The reader');
    // Then what earlier stories settled about the reader, then the cast.
    expect(rendered.prompt.slice(at)).toMatch(
      /^## The reader\n.*\n\n## About the reader\n(.*\n)+?\n## Cast\n/
    );
    for (const cut of rendered.cacheBreaks ?? []) expect(cut).toBeLessThan(at);
    // The same cuts for every reader, so the stretches before them are shared.
    const others = VALUES.map(
      (pronouns) =>
        writer.render({
          storyline: storylineFor(pronouns),
          session,
          beyondScript: false,
          phase: 'open',
          beatsToEnding: null,
        }).cacheBreaks
    );
    for (const cuts of others) expect(cuts).toEqual(rendered.cacheBreaks);
  });

  it('puts the line in the consequence step before the cast, its first cache break unmoved past it', () => {
    const rendered = consequencePrompt.render({
      storyline: storylineFor('she'),
      playheadOrder: 6000,
      decision: {
        headline: null,
        narrativeContent: 'You read it twice.',
        surfaceLines: [],
        chosenLabel: 'Say yes',
        chosenDescription: null,
        rejectedLabels: [],
      },
    });
    const at = rendered.prompt.indexOf('## The reader');
    expect(rendered.prompt.slice(at)).toMatch(/^## The reader\n.*\n\n## Cast\n/);
    expect(rendered.cacheBreaks?.[0]).toBeGreaterThan(rendered.prompt.indexOf('## Cast'));
  });
});

describe('the recast', () => {
  it('rewrites the reader to fit their pronouns, whoever it casts', () => {
    const { system } = PROMPTS['story.recast']('he');
    expect(system).toContain(
      '- Rewrite the `you:` line and every reference to the reader to fit the\n  reader\'s pronouns ("## The reader"), whoever you cast.'
    );
  });
});

describe('the recast, casting nobody', () => {
  it("still fits the reader's pronouns, so the two rules never disagree", () => {
    const { system } = PROMPTS['story.recast']('she');
    expect(system).toContain(
      "- If nobody fits any role, assign nobody and return the story unchanged except\n  where the reader's pronouns need it."
    );
  });
});

describe('prompts written before anyone plays them', () => {
  it('never gender the reader in a duet premise, on either side', () => {
    const { system, prompt } = duetWritePrompt.render({ pairing: 'best friends', existing: [] });
    expect(prompt).toContain(`## The reader\n${UNKNOWN}\nThat holds on both sides`);
    expect(system).not.toContain('## The reader');
  });

  it("never gender the reader in a story's card", () => {
    const { system, prompt } = cardPrompt.render({
      story: SEED_STORIES['soft-launch'] as StoryTemplate,
    });
    expect(prompt.startsWith(`## The reader\n${UNKNOWN}\n`)).toBe(true);
    expect(system).not.toContain('## The reader');
  });
});
