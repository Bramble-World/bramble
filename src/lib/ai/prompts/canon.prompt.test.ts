import { describe, expect, it } from 'vitest';
import type { StorylineContext } from '@/lib/services/generation/generation.types';
import type { ChatGPTContext } from '@/lib/chatgpt/context';
import { SEED_STORIES } from '@/lib/pool/seeds';
import type { StoryTemplate } from '@/lib/pool/template';
import type { ReaderCanon } from '@/lib/life/canon';
import type { PromptSpec } from '../prompt';
import { renderAboutReader } from './you';
import { allTurnParts, turnPromptFor, type TurnVars } from './turn.prompt';
import {
  consequencePrompt,
  duetConsequencePrompt,
  lifeConsequenceOutputSchema,
  lifeConsequencePromptFor,
  type ConsequenceVars,
} from './consequence.prompt';
import { endingLifePrompt, endingPrompt, type EndingVars } from './ending.prompt';
import { recastPrompt, type RecastVars } from './recast.prompt';
import { personalRewritePrompt } from './personal.prompt';
import { canonBackfillOutputSchema, canonBackfillPrompt } from './canon-backfill.prompt';

const TOGETHER: ReaderCanon = {
  relationship: 'together',
  partner: { personId: 'p-jordan', name: 'Jordan' },
  home: 'lives with mom and her little brother',
  schoolOrWork: 'high school senior, shifts at a boba place',
  household: [
    { personId: 'p-dana', name: 'Dana', role: 'mom' },
    { personId: 'p-theo', name: 'Theo', role: 'little brother' },
  ],
};
const SINGLE: ReaderCanon = {
  relationship: 'single',
  partner: null,
  home: null,
  schoolOrWork: 'sophomore at a state school',
  household: [],
};

const OVERRIDE =
  "These are true in every story: a new story must fit them, and where its set-up says otherwise, change the set-up's detail to fit, without remarking on it.";
const ROMANCE_WITH_JORDAN =
  "Romance: the reader is with Jordan. A story may tempt them with someone else, but then the story is about that mess: Jordan exists, knows or finds out, and remembers. Never a quiet second relationship. If the cast lists someone else as the reader's partner, they are a temptation, not a partner.";
const ROMANCE_ANYONE =
  'Romance: one partner at a time. A story may start something with someone, but if the reader is with someone else, that person exists, knows or finds out, and it is a mess. Never a quiet second relationship.';

describe('renderAboutReader', () => {
  it('says what stories settled about the reader, and that a set-up bends to fit it', () => {
    expect(renderAboutReader(TOGETHER)).toEqual([
      '## About the reader',
      `What stories have settled about the reader. ${OVERRIDE}`,
      '- Love life: together with Jordan.',
      '- Home: lives with mom and her little brother.',
      '- Lives with: Dana (mom), Theo (little brother).',
      '- School or work: high school senior, shifts at a boba place.',
      ROMANCE_WITH_JORDAN,
      '',
    ]);
  });

  it("says what isn't known yet, and the single reader's romance rule", () => {
    expect(renderAboutReader(SINGLE)).toEqual([
      '## About the reader',
      `What stories have settled about the reader. ${OVERRIDE}`,
      '- Love life: single.',
      '- School or work: sophomore at a state school.',
      'Not known yet: home. Once a story settles one, it stays true in every story after.',
      'Romance: the reader is single. A story may start something, and the reader may be torn between two people, but ends up with at most one: never a quiet second relationship on the side.',
      '',
    ]);
  });

  it('with nothing known, says so and still gives the romance rule', () => {
    const nothing = [
      '## About the reader',
      "Nothing about the reader's love life, home, or school or work is known yet. Once a story settles one, it stays true in every story after.",
      ROMANCE_ANYONE,
      '',
    ];
    expect(renderAboutReader(null)).toEqual(nothing);
    expect(renderAboutReader(undefined)).toEqual(nothing);
    expect(
      renderAboutReader({
        relationship: null,
        partner: null,
        home: null,
        schoolOrWork: null,
        household: [],
      })
    ).toEqual(nothing);
  });

  it('seeing someone, or with a partner whose person is gone', () => {
    expect(renderAboutReader({ ...TOGETHER, relationship: 'seeing_someone' })).toContain(
      '- Love life: seeing Jordan.'
    );
    const gone = renderAboutReader({ ...TOGETHER, partner: null });
    expect(gone).toContain('- Love life: in a relationship.');
    expect(gone.join('\n')).toContain('Romance: the reader is with their partner.');
  });

  it("from the player's own notes, the notes win where they speak", () => {
    expect(renderAboutReader(TOGETHER, { notes: true })[1]).toBe(
      "What stories have settled about the reader. These are true in every story. The notes below are the reader's own life, so where they say otherwise the notes win; everything they don't say must fit these."
    );
  });
});

function storyline(aboutReader?: ReaderCanon | null): StorylineContext {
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
    pronouns: null,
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
    characters: [self, maya],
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
    ...(aboutReader !== undefined ? { aboutReader } : {}),
  };
}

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

type Rendered = { system: string; prompt: string; cacheBreaks?: number[] };

/** Every prompt that writes "you", rendered with this canon. */
const PROMPTS: Record<string, (canon: ReaderCanon | null) => Rendered> = {
  ...Object.fromEntries(
    allTurnParts().map((parts) => {
      const writer = turnPromptFor(parts);
      return [
        writer.name,
        (canon: ReaderCanon | null) =>
          writer.render({
            storyline: storyline(canon),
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
      (canon: ReaderCanon | null) =>
        (spec as PromptSpec<ConsequenceVars, unknown>).render({
          storyline: storyline(canon),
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
      (aboutReader: ReaderCanon | null) =>
        (spec as PromptSpec<EndingVars, unknown>).render({
          title: 'the night before',
          tone: 'tender',
          people: ['Maya'],
          toYou: [],
          reader: null,
          aboutReader,
          session,
          lifeLine: spec === endingLifePrompt,
        }),
    ])
  ),
  [recastPrompt.name]: (aboutReader) =>
    recastPrompt.render({
      story: SEED_STORIES['soft-launch'] as StoryTemplate,
      reader: null,
      aboutReader,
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
  [personalRewritePrompt.name]: (aboutReader) =>
    personalRewritePrompt.render({
      context: {
        about: 'my best friend Priya got into the summer program and I did not.',
        people: [{ name: 'Priya', relationship: 'best friend', details: '' }],
        you: null,
      } satisfies ChatGPTContext,
      reader: null,
      aboutReader,
      targetBeats: 20,
    }),
};

const CANONS = [TOGETHER, SINGLE, null];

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
    '%s carries "## About the reader" in its user section, never its system prompt',
    (name) => {
      for (const canon of CANONS) {
        const { system, prompt } = PROMPTS[name](canon);
        const section = renderAboutReader(canon, { notes: name === 'personal.rewrite' }).join('\n');
        expect(prompt).toContain(section);
        // Right after the reader's pronouns, wherever they are.
        expect(prompt.indexOf('## About the reader')).toBeGreaterThan(
          name.startsWith('consequence.') ? -1 : prompt.indexOf('## The reader')
        );
        expect(system).not.toContain('## About the reader\n');
        expect(system).not.toContain('Jordan');
        expect(system).not.toContain('boba');
      }
    }
  );

  it.each(Object.keys(PROMPTS))('%s has the same system prompt whatever the canon says', (name) => {
    const systems = new Set(CANONS.map((canon) => PROMPTS[name](canon).system));
    expect(systems.size).toBe(1);
  });

  it.each(
    Object.keys(PROMPTS).filter((n) => n.startsWith('turn.') || n.startsWith('consequence.'))
  )('%s cuts the cache in the same places whatever the canon, all before the section', (name) => {
    const rendered = CANONS.map((canon) => PROMPTS[name](canon));
    for (const { prompt, cacheBreaks } of rendered) {
      expect(cacheBreaks?.length).toBeGreaterThan(0);
      for (const cut of cacheBreaks ?? []) {
        expect(cut).toBeLessThan(prompt.indexOf('## About the reader'));
      }
      expect(cacheBreaks).toEqual(rendered[0].cacheBreaks);
    }
  });

  it('puts it in the beat writer just after the pronouns and before the cast', () => {
    const { prompt } = PROMPTS['turn.generate'](TOGETHER);
    const at = prompt.indexOf('## The reader');
    expect(prompt.slice(at)).toMatch(
      /^## The reader\n.*\n\n## About the reader\n(.*\n)+?\n## Cast\n/
    );
  });

  it('puts it in the consequence step after the timeline, before the decision', () => {
    const { prompt } = PROMPTS['consequence.life'](TOGETHER);
    const at = prompt.indexOf('## About the reader');
    expect(at).toBeGreaterThan(prompt.indexOf('## Timeline'));
    expect(at).toBeLessThan(prompt.indexOf('## The decision'));
  });
});

describe('every consequence step writes the canon', () => {
  it('asks for aboutReader in every life schema, and its rules in the system prompt', () => {
    for (const duet of [false, true]) {
      for (const you of [false, true]) {
        for (const plans of [false, true]) {
          const spec = lifeConsequencePromptFor({ duet, you, plans });
          const shape = (spec.schema as unknown as typeof lifeConsequenceOutputSchema).shape;
          expect(shape.aboutReader, spec.name).toBeDefined();
          expect(PROMPTS[spec.name](null).system).toContain(
            'record what this story establishes about them (aboutReader)'
          );
        }
      }
    }
  });

  it('asks the usual prompts for it too, with the same rules (facts for everyone)', () => {
    for (const spec of [consequencePrompt, duetConsequencePrompt]) {
      expect('aboutReader' in spec.schema.shape).toBe(true);
      const { system, prompt } = spec.render({
        storyline: storyline(TOGETHER),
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
      expect(system).toContain('record what this story establishes about them (aboutReader)');
      expect(system).toContain('schoolOrWork stays generic');
      // Told what's settled, so what it records fits it.
      expect(prompt).toContain(renderAboutReader(TOGETHER).join('\n'));
    }
  });

  it("keeps the reader's canon out of what crosses to the other player", () => {
    const vars = {
      storyline: storyline(TOGETHER),
      playheadOrder: 6000,
      partnerCharacterId: 'c-jordan',
      decision: {
        headline: null,
        narrativeContent: 'You read it twice.',
        surfaceLines: [],
        chosenLabel: 'Say yes',
        chosenDescription: null,
        rejectedLabels: [],
      },
    };
    for (const spec of [
      duetConsequencePrompt,
      lifeConsequencePromptFor({ duet: true, you: false, plans: false }),
    ]) {
      expect(spec.render(vars as never).system).toContain(
        'A beat the other player would know never restates "## About the reader"'
      );
    }
    expect(
      consequencePrompt.render({ ...vars, partnerCharacterId: undefined } as never).system
    ).not.toContain('never restates');
  });

  it('reads a source, a relationship, a partner, home, school and household', () => {
    const parsed = lifeConsequenceOutputSchema.shape.aboutReader.parse({
      source: 'choice',
      relationship: 'single',
      partnerCharacterId: null,
      home: 'lives alone now',
      schoolOrWork: null,
      household: [],
    });
    expect(parsed.relationship).toBe('single');
    expect(
      lifeConsequenceOutputSchema.shape.aboutReader.safeParse({
        ...parsed,
        relationship: 'married',
      }).success
    ).toBe(false);
  });
});

describe('the recast', () => {
  it('casts within the canon: the household, and one partner', () => {
    const { system } = PROMPTS['story.recast'](null);
    expect(system).toContain(
      '- Fit "## About the reader". A role that is someone the reader lives with\n  ("your mom") goes to that person. With a partner, a romantic role goes to\n  them, never to someone else; someone else may only be a temptation in a\n  story that also casts the partner and is about that mess. Never cast the\n  partner as an ex.'
    );
  });
});

describe('the backfill', () => {
  it('reads the ending pages and the people met, newest first, and answers by handle', () => {
    const { prompt, system } = canonBackfillPrompt.render({
      stories: [
        {
          title: 'the night shift',
          endingTitle: 'you stayed',
          summary: 'You and Jordan made it official.',
          choices: ['you asked jordan out'],
          people: [{ key: 'p1', name: 'Jordan', toYou: 'your boyfriend' }],
        },
      ],
    });
    expect(system).toContain('Where stories disagree, the newest story wins.');
    expect(prompt).toContain('- p1: Jordan, your boyfriend');
    expect(
      canonBackfillOutputSchema.parse({
        relationship: 'together',
        partner: 'p1',
        home: null,
        schoolOrWork: null,
        household: [],
      }).partner
    ).toBe('p1');
  });
});
