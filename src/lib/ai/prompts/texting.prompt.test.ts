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
        '- Maya [mayach], supporting\n  Your best friend since sixth grade.\n  Voice: fast and loud\n  Texts: all lowercase; none, "??" when impatient; bursts of 2 to 4 short texts, a few words; abbreviates a lot; emoji rarely (💀); says "wait", "ok but"; their own slang "gang"; feelings: jokes it off.\n  Sounds like (style only; never send these exact texts): "nah gang, wbu?" / "wait WHAT"'
      );
      expect(cast).toContain(
        '  Texts: normal capitals; periods, always; one text at a time, a sentence or two; never abbreviates; emoji rarely (👍); feelings: over-explains.\n  Sounds like (style only; never send these exact texts): "Ok. Call me when you get there." / "Love, Mom"'
      );
      // The story's voice note stays beside the profile.
      expect(castOf(without.prompt)).toContain('  Voice: fast and loud');
      // Only for whoever is in play: Theo, cast but not lately, keeps his note
      // and none of his profile, so a big cast doesn't carry every sample.
      const theo = cast.slice(cast.indexOf('- Theo'));
      expect(theo).toBe('- Theo [theoch], supporting\n  Your lab partner.\n  Voice: deadpan');
      // A dry friend's profile names no slang at all.
      expect(castOf(other.prompt)).toContain('never uses emoji; says "lol", "ok"; feelings');
      expect(castOf(other.prompt)).not.toContain('slang');
      // The reader never has one rendered.
      expect(cast.split('\n')[1]).toBe('- Blossom (you) [selfch], protagonist');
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
      '- 0f9e8d: Nessa (she), your best friend, main cast\n  Texts: all lowercase; none; one text at a time'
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

/**
 * Younger, gendered, less sterile texting (2026-12-10, the product owner's
 * call: texts were "still a little too sterile"): people text their age (14 to
 * 22 unless they're adults), their gender and their personality, with real
 * mess, and adults stay adults. All of it static, in the system prompts.
 */
describe('texting that sounds young and real', () => {
  const voice = VOICE.join('\n');
  const rules = TEXTING_RULES.join('\n');

  it('tells the beat writer to text 14 to 22, by age read from the cast, adults as adults', () => {
    expect(voice).toContain('Texts sound like real Americans aged 14 to 22 in 2026');
    expect(voice).toContain('a 15 year old, a senior and a junior in college each text');
    expect(voice).toContain('Read their age from what they are to you');
    expect(voice).toContain(
      '- Adults (parents, teachers, bosses) text like adults: capitals, full\n  sentences, the wrong emoji, signing their name. Keep the contrast, but\n  adults are people, not a running joke.'
    );
    expect(voice).not.toContain('Love, Mom');
    expect(voice).toContain('like an adult if they are one.');
  });

  it('tells the beat writer to use gender from pronouns, never as a costume, personality first', () => {
    expect(voice).toContain('Read their gender from their pronouns, else their name and');
    expect(voice).toContain('never as\n  a costume');
    expect(voice).toContain('a nonbinary person');
    expect(voice).toContain('Personality wins, and plenty of people break the pattern');
    expect(voice).toContain('Never give everyone of one gender\n  the same habits.');
    // Slang comes only from a profile, so the gender line names none.
    const gender = voice.slice(
      voice.indexOf('- Gender shapes'),
      voice.indexOf('- Texts are messy')
    );
    expect(gender).not.toMatch(/"bro"|"girl"|"dude"/);
  });

  it('keeps anyone romantic 16 to 22, never 14 or 15 and never an adult', () => {
    expect(voice).toContain(
      "- Anyone romantic (a crush, an ex, someone you're seeing or talking to) is\n  about your age, never younger than 16 and never an adult. The 14 and 15\n  year olds are siblings, cousins and younger friends."
    );
    expect(rules).toContain(
      "- Anyone romantic (a crush, an ex, someone you're seeing or talking to) is\n  about your age, 16 to 22: never younger than 16 and never an adult. 14 and\n  15 are for siblings, cousins and younger friends."
    );
    // Said before the age bands, so the bands are read with it.
    expect(rules.indexOf('Anyone romantic')).toBeLessThan(rules.indexOf('Around 14 or 15:'));
  });

  it('asks for mess, specifics and subtext, with a few real exchanges as register', () => {
    expect(voice).toContain('- Texts are messy, not tidy: a typo left in');
    expect(voice).toContain('"k."');
    expect(voice).toContain(
      'At\n  most one of these per person per beat; most texts are just texts.'
    );
    expect(voice).toContain('- Specifics over feelings');
    expect(voice).toContain('nobody texts "I feel hurt"');
    expect(voice).toContain('People talk past each other');
    const from = VOICE.indexOf(
      'Exchanges that sound real, each a burst of texts, oldest first. Register only;'
    );
    expect(from).toBeGreaterThan(
      VOICE.indexOf('Register, not content: these show how it should sound. Never reuse them.')
    );
    const examples = VOICE.slice(from).filter((l) => l.startsWith('- '));
    expect(examples).toHaveLength(4);
    const text = VOICE.slice(from).join('\n');
    expect(text).toContain('- a mom:');
    expect(text).toContain('"this is so embarrassing lol"');
    // No real app's feature ("story"), and nothing about mental health.
    expect(text).not.toMatch(/story|not ok/);
  });

  it('keeps every new line safe for a 16 year old, and free of dashes', () => {
    // Every line this change added to VOICE, and all of TEXTING_RULES.
    const added = VOICE.slice(
      VOICE.findIndex((l) => l.startsWith('- Texts sound like real Americans')),
      VOICE.findIndex((l) => l.startsWith('- Each person texts the way'))
    );
    const examples = VOICE.slice(VOICE.findIndex((l) => l.startsWith('Exchanges that sound real')));
    expect(added.length).toBeGreaterThan(10);
    for (const text of [added.join('\n'), examples.join('\n'), rules]) {
      expect(text).not.toMatch(/[–—]/);
      expect(text).not.toMatch(/drunk|\bhigh\b|vape|weed|\bsex\b|sexy|hook ?up|fuck|\bkill/i);
    }
    // "wait" is no habit any more, and "Love, Mom" is said once at most.
    expect(added.join('\n')).not.toContain('"wait"');
    expect(rules.match(/Love, Mom/g) ?? []).toHaveLength(1);
    expect(rules).not.toMatch(/"wait"|wait no/);
  });

  it('keeps the safety lines, the swearing limit, no dashes and the profile winning', () => {
    expect(voice).toContain('Mild swearing only');
    expect(voice).toContain('nothing\n  sexual, no drinking or drugs as fun');
    expect(voice).toContain('Never use em dashes or en dashes');
    expect(voice).toContain('The profile wins over these general notes on style;');
  });

  it('keeps every writer’s system prompt and cache the same whoever is cast, pronouns and all', () => {
    for (const parts of allTurnParts()) {
      const writer = turnPromptFor(parts);
      const plain = writer.render(vars({}));
      const withPronouns = {
        ...vars({}),
        storyline: {
          ...storyline({}),
          characters: storyline({}).characters.map((c) =>
            c.name === 'Maya'
              ? { ...c, pronouns: 'she' as const }
              : c.name === 'Theo'
                ? { ...c, pronouns: 'he' as const }
                : c
          ),
        },
      };
      const rendered = writer.render(withPronouns);
      expect(rendered.system).toBe(plain.system);
      expect(rendered.cacheBreaks).toEqual(plain.cacheBreaks);
      expect(castOf(rendered.prompt)).toContain('  Pronouns: she/her');
    }
  });

  it('tells every story writer the age bands, the adults’ contrast and gender', () => {
    expect(rules).toContain('their age, their gender, their personality and what they are to you');
    expect(rules).toContain('Work out their age first. Nothing stores it');
    expect(rules).toContain('Anyone near your age is 14 to 22');
    expect(rules).toContain('Around 14 or 15:');
    expect(rules).toContain('Around 16 to 18:');
    expect(rules).toContain('Around 19 to 22,');
    expect(rules).toContain('text like American\n  adults, never like teens');
    expect(rules).toContain('adults are people, not a running joke');
    expect(rules).not.toContain('comedy');
    expect(rules).toContain('Their gender comes from their pronouns');
    expect(rules).toContain('"they" can mean nonbinary or only that nobody said');
    expect(rules).toContain('never as a costume');
    expect(rules).toContain('Never give everyone of one gender the same\n  habits.');
    expect(rules).toContain('typos they never fix, double texting');
    expect(rules).toContain('no drinking or drugs as fun');
    expect(rules).not.toMatch(/[–—]/);
  });

  it('has the profile writer work out age and gender first, from the person’s lines', () => {
    const vars = {
      title: 'the spare key',
      tone: 'tender',
      setting: null,
      people: [
        {
          id: '0f9e8d7c-0000-0000-0000-000000000000',
          name: 'Jaden',
          pronouns: 'he' as const,
          toYou: 'your lab partner',
          description: 'A junior on the swim team.',
          voiceTone: null,
        },
      ],
      others: [],
    };
    const fresh = textingPrompt.render(vars);
    expect(fresh.system).toContain(
      'For each person, first work out roughly how old they are and their gender,'
    );
    expect(fresh.prompt).toContain(
      '- [0f9e8d] Jaden (he), your lab partner\n  A junior on the swim team.'
    );
    expect(fresh.prompt).not.toContain('How they texted before');

    // A rewrite: the old profile, in the user prompt only.
    const rewrite = textingPrompt.render({
      ...vars,
      people: [{ ...vars.people[0], before: DRY }],
    });
    expect(rewrite.system).toBe(fresh.system);
    expect(rewrite.prompt).toContain(
      '  A junior on the swim team.\n  How they texted before:\n    Texts: all lowercase; none; one text at a time'
    );
    expect(fresh.system).toContain('keep what is\ntheirs');
  });
});
