import { describe, expect, it } from 'vitest';
import type {
  CharacterContext,
  SessionContext,
  StorylineContext,
} from '@/lib/services/generation/generation.types';
import { FIXTURE_TEXTING } from '@/lib/ai/fixtures';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { TEXTING_RULES, type TextingProfile } from '@/lib/voices/texting';
import { allTurnParts, turnPromptFor, VOICE, type TurnVars } from './turn.prompt';
import { textingPrompt } from './texting.prompt';
import { rewritePrompt } from './pool.prompt';
import { personalRewritePrompt } from './personal.prompt';
import { duetWritePrompt } from './duet.prompt';
import { recastPrompt } from './recast.prompt';

/**
 * Texting profiles in the beat writer (2026-12-09): each person's profile is in
 * `## Cast`, in the user section, so the system prompt is the same for
 * everyone and every cache break stays where it was.
 */

const [HYPE, MOM, DRY] = FIXTURE_TEXTING;

const SELF: CharacterContext = {
  id: 'self-character',
  personId: 'p0',
  name: 'Blossom',
  role: 'protagonist',
  description: null,
  voice: null,
  want: null,
  avoids: null,
  isSelf: true,
};
const MAYA: CharacterContext = {
  ...SELF,
  id: 'maya-character',
  personId: 'p1',
  name: 'Maya',
  role: 'supporting',
  description: 'Your best friend since sixth grade.',
  voice: { tone: 'fast and loud' },
  isSelf: false,
};
const MOM_CHAR: CharacterContext = {
  ...MAYA,
  id: 'mom-character',
  personId: 'p2',
  name: 'Mom',
  description: 'Your mom.',
  voice: null,
};

const THEO: CharacterContext = {
  ...MAYA,
  id: 'theo-character',
  personId: 'p3',
  name: 'Theo',
  description: 'Your lab partner.',
  voice: { tone: 'deadpan' },
};

function storyline(texting: Record<string, TextingProfile | null>): StorylineContext {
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
    characters: [SELF, MAYA, MOM_CHAR, THEO].map((c) => ({
      ...c,
      texting: texting[c.name] ?? null,
    })),
    relationships: [],
    timeline: Array.from({ length: 9 }, (_, i) => ({
      id: `e${i}`,
      narrativeOrder: (i + 1) * 1000,
      title: `Beat ${i}`,
      description: `Something happens at ${i}.`,
      stakes: null,
      origin: 'extracted' as const,
      occurredAt: null,
      // Maya and Mom are in play; Theo was cast but isn't, lately.
      participantCharacterIds: [MAYA.id, MOM_CHAR.id],
    })),
    background: { storylineLevel: [], byCharacterId: {} },
    motifs: [],
  };
}

const session: SessionContext = { sessionId: 'sess-1', storylineId: 's1', turns: [] };
const vars = (texting: Record<string, TextingProfile | null>): TurnVars => ({
  storyline: storyline(texting),
  session,
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
});

/** The lines of `## Cast`, up to the blank line that ends it. */
function castOf(prompt: string): string {
  const from = prompt.indexOf('## Cast');
  return prompt.slice(from, prompt.indexOf('\n\n', from));
}

describe('texting profiles in the beat writer', () => {
  it.each(allTurnParts().map((p) => [turnPromptFor(p).name, p] as const))(
    '%s renders each profile in the cast, in the user section, and nowhere in the system prompt',
    (_name, parts) => {
      const writer = turnPromptFor(parts);
      const without = writer.render(vars({}));
      const withProfiles = writer.render(vars({ Maya: HYPE, Mom: MOM, Theo: DRY }));
      const other = writer.render(vars({ Maya: DRY, Mom: null }));

      // The same system prompt and the same cache breaks, whoever texts how.
      expect(withProfiles.system).toBe(without.system);
      expect(other.system).toBe(without.system);
      expect(withProfiles.cacheBreaks).toEqual(without.cacheBreaks);
      expect(withProfiles.system).not.toContain('nah gang');

      const cast = castOf(withProfiles.prompt);
      expect(cast).toContain(
        '- Maya [mayach] — supporting\n  Your best friend since sixth grade.\n  Voice: fast and loud\n  Texts: all lowercase; none, "??" when impatient; bursts of 2 to 4 short texts, a few words; abbreviates a lot; emoji rarely (💀); says "wait", "ok but"; their own slang "gang"; feelings: jokes it off.\n  Sounds like (style only; never send these exact texts): "nah gang, wbu?" / "wait WHAT"'
      );
      expect(cast).toContain(
        '  Texts: normal capitals; periods, always; one text at a time, a sentence or two; never abbreviates; emoji rarely (👍); feelings: over-explains.\n  Sounds like (style only; never send these exact texts): "Ok. Call me when you get there." / "Love, Mom"'
      );
      // The story's voice note stays beside the profile.
      expect(castOf(without.prompt)).toContain('  Voice: fast and loud');
      // Only for whoever is in play: Theo, cast but not lately, keeps his note
      // and none of his profile, so a big cast doesn't carry every sample.
      const theo = cast.slice(cast.indexOf('- Theo'));
      expect(theo).toBe('- Theo [theoch] — supporting\n  Your lab partner.\n  Voice: deadpan');
      // A dry friend's profile names no slang at all.
      expect(castOf(other.prompt)).toContain('never uses emoji; says "lol", "ok"; feelings');
      expect(castOf(other.prompt)).not.toContain('slang');
      // The reader never has one rendered.
      expect(cast.split('\n')[1]).toBe('- Blossom (you) [selfch] — protagonist');
      expect(cast.split('\n')[2]).toMatch(/^- Maya/);
    }
  );

  it('tells the writer the profile wins, slang is a person’s own and abbreviations are not slang', () => {
    const voice = VOICE.join('\n');
    expect(voice).toContain(
      '- Each person texts the way their profile says, every time: their case,\n  punctuation, emoji, message shape and words. Never let two people text\n  alike. The profile wins over these general notes on style; never over the\n  swearing limit or the safety lines.'
    );
    expect(voice).toContain(
      'in some of their texts, never every one: at most one slang word per\n  person per beat'
    );
    // The cringe example is cringe for stacked slang nobody owns, not for a word.
    expect(voice).toContain("The first is cringe for slang nobody's profile gives them, stacked");
    expect(voice).toContain('"wbu", "hbu"');
    expect(voice).toContain('ordinary texting, not slang');
    expect(voice).toContain('emails, invite notes and payment notes');
    // The cringe example is still marked as cringe.
    expect(voice).toContain('cringe: "omg bestie no cap');
    for (const line of VOICE) expect(line.length).toBeLessThanOrEqual(80);
  });

  it('keeps the reader’s own replies in their own plain style', () => {
    const { system } = turnPromptFor(allTurnParts()[0]).render(vars({}));
    expect(system).toContain(
      "in your own plain style, never borrowing anyone's slang, emoji or\n  signature words"
    );
  });
});

describe('the writers that make a story', () => {
  it('tell the model how to write each cast member’s texting', () => {
    const rules = TEXTING_RULES.join('\n');
    const systems = [
      rewritePrompt.render({ answer: { question: 1, role: null, text: 'x' }, targetBeats: 20 })
        .system,
      personalRewritePrompt.render({
        context: { about: 'x', people: [], you: null } as never,
        reader: null,
        targetBeats: 20,
      }).system,
      duetWritePrompt.render({ pairing: 'best friends', existing: [] }).system,
      recastPrompt.render({
        story: SEED_STORIES['close-friends'],
        reader: null,
        people: [],
        fixed: [],
      }).system,
    ];
    for (const system of systems) expect(system).toContain(rules);
    for (const line of TEXTING_RULES) expect(line.length).toBeLessThanOrEqual(80);
  });

  it('shows the recast its roles’ profiles, so it can keep them', () => {
    const { prompt } = recastPrompt.render({
      story: SEED_STORIES['close-friends'],
      reader: null,
      people: [],
      fixed: [],
    });
    expect(prompt).toContain('   Texts: lowercase, caps for emphasis;');
    expect(prompt).toContain('"girl i literally cannot 😭"');
  });

  it('shows the recast how each of your people already texts, and to keep it', () => {
    const { system, prompt } = recastPrompt.render({
      story: SEED_STORIES['close-friends'],
      reader: null,
      people: [
        {
          personId: '0f9e8d7c-0000-0000-0000-000000000001',
          name: 'Nessa',
          pronouns: 'she',
          toYou: 'your best friend',
          tier: 'main',
          standing: null,
          line: null,
          memory: null,
          facts: [],
          texting: DRY,
        },
      ],
      fixed: [],
    });
    expect(prompt).toContain(
      '- 0f9e8d — Nessa (she), your best friend, main cast\n  Texts: all lowercase; none; one text at a time'
    );
    expect(system).toContain('copy it exactly, never a new one');
  });

  it('tells a ChatGPT story writer its samples are invented', () => {
    const { system } = personalRewritePrompt.render({
      context: { about: 'x', people: [], you: null } as never,
      reader: null,
      targetBeats: 20,
    });
    expect(system).toContain('The samples are invented; never copy words from the notes.');
    expect(
      rewritePrompt.render({ answer: { question: 1, role: null, text: 'x' }, targetBeats: 20 })
        .system
    ).not.toContain('never copy words from the notes');
  });
});

describe('voice.texting, for people with no profile yet', () => {
  const render = (others: { name: string; texting: TextingProfile }[]) =>
    textingPrompt.render({
      title: 'the spare key',
      tone: 'tender',
      setting: null,
      people: [
        {
          id: '0f9e8d7c-0000-0000-0000-000000000000',
          name: 'Mom',
          pronouns: 'she',
          toYou: 'your mom',
          description: 'Worries.',
          voiceTone: null,
        },
      ],
      others,
    });

  it('lists who to write for by handle, and who already texts how, in the user section', () => {
    const { system, prompt } = render([{ name: 'Maya', texting: HYPE }]);
    expect(prompt).toContain('- [0f9e8d] Mom (she), your mom\n  Worries.');
    expect(prompt).toContain('## Already texting this way');
    expect(prompt).toContain('- Maya\n  Texts: all lowercase;');
    expect(system).toContain(TEXTING_RULES.join('\n'));
    expect(render([]).system).toBe(system);
    expect(render([]).prompt).not.toContain('Already texting');
  });

  it('is a cheap call: low effort, at flex', async () => {
    const { STAGE_MODELS } = await import('../models');
    expect(textingPrompt.stage).toBe('voice');
    expect(STAGE_MODELS.voice.reasoningEffort).toBe('low');
    expect(STAGE_MODELS.voice.flex).toBeDefined();
  });
});
