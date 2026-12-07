import { describe, expect, it } from 'vitest';
import { chatgptContextSchema } from '@/lib/chatgpt/context';
import { MAX_LINK_SITUATIONS, situationsOutputSchema, situationsPrompt } from './situations.prompt';

const note = 'my ex Jordan texted me after six months.\n\nI have a doctor appointment on friday.';

describe('chatgpt.situations', () => {
  const { system, prompt } = situationsPrompt.render({ text: note });

  it('shows the model the note, and only there', () => {
    expect(prompt).toContain(note);
    expect(system).not.toContain(note);
  });

  it('keeps the kinds of situation that make a story', () => {
    expect(system).toContain('crushes, exes, fights, secrets, rivalries');
    expect(system).toContain(`at most ${MAX_LINK_SITUATIONS} situations`);
  });

  it('drops what is sensitive, whatever the note says', () => {
    expect(system).toContain('Drop, whatever the note says');
    for (const topic of [
      'medical care',
      'sexual health (such as STIs)',
      'mental-health crises, self-harm',
      'money and debt',
      'legal trouble',
      'addresses',
      'work or school logistics',
      'anything at all sexual involving a minor',
      'too thin to play',
    ]) {
      expect(system).toContain(topic);
    }
  });

  it('keeps a situation whenever it can: they asked for these stories', () => {
    expect(system).toContain('keep a situation whenever you can');
    expect(system).toContain('When in doubt, keep it.');
    expect(system).toContain('When you keep none, put in fallback the strongest situation');
  });

  it('keeps real names as given and never invents one', () => {
    expect(system).toContain('Keep their first names');
    expect(system).toContain('Never invent a name');
  });

  it('lets the fallback have someone given only by who they are, never a made-up name', () => {
    expect(system).toContain('The person may be unnamed, given only by who they are to');
    expect(system).toContain('"someone you used to talk to", "your ex", "a guy from class"');
    expect(system).toContain('their name is null and their relationship says who they are');
    expect(system).toContain('invent a name for them');
    // Still nothing from the Drop list.
    expect(system).toContain('with a person in it and nothing from the Drop list');
  });
});

describe('situationsOutputSchema', () => {
  const situation = {
    about: 'my ex Jordan texted me happy birthday after six months and I never answered.',
    people: [{ name: 'Jordan', relationship: 'ex', details: 'we broke up in march' }],
    you: null,
  };

  it('takes an empty list: nothing worth a story', () => {
    expect(situationsOutputSchema.parse({ situations: [], fallback: null, skipped: [] })).toEqual({
      situations: [],
      fallback: null,
      skipped: [],
    });
  });

  it('takes a situation that is also what write_my_story takes', () => {
    const { situations } = situationsOutputSchema.parse({
      situations: [situation],
      fallback: null,
      skipped: [],
    });
    expect(chatgptContextSchema.safeParse(situations[0]).success).toBe(true);
  });

  it("leaves lengths to write_my_story's schema, which a situation with no one in it fails", () => {
    const { situations } = situationsOutputSchema.parse({
      skipped: [],
      fallback: null,
      situations: [{ ...situation, people: [] }],
    });
    expect(chatgptContextSchema.safeParse(situations[0]).success).toBe(false);
  });

  it('takes a fallback, when nothing else was kept', () => {
    const { fallback } = situationsOutputSchema.parse({
      situations: [],
      fallback: situation,
      skipped: ['too_thin'],
    });
    expect(chatgptContextSchema.safeParse(fallback).success).toBe(true);
  });

  it('requires every field', () => {
    expect(situationsOutputSchema.safeParse({ situations: [{ about: 'x' }] }).success).toBe(false);
  });
});

describe('a fallback with someone given only by who they are', () => {
  const unnamed = {
    about: 'someone the user used to talk to liked their story at 2am after months of silence.',
    people: [{ name: null, relationship: 'someone you used to talk to', details: '' }],
    you: null,
  };

  it('is taken by the schema, name and all left null', () => {
    const parsed = situationsOutputSchema.parse({
      situations: [],
      fallback: unnamed,
      skipped: ['too_thin'],
    });
    expect(parsed.fallback?.people[0].name).toBeNull();
  });

  it('is never a kept situation: write_my_story still needs a name', () => {
    expect(chatgptContextSchema.safeParse(unnamed).success).toBe(false);
  });
});
