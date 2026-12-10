import { describe, expect, it } from 'vitest';
import { STAGE_MODELS } from '../models';
import type { ChatGPTContext } from '@/lib/chatgpt/context';
import { SEED_STORIES } from '@/lib/pool/seeds';
import {
  PERSONAL_REJECT_CODES,
  personalCheckPrompt,
  personalRewritePrompt,
} from './personal.prompt';

const context: ChatGPTContext = {
  about: 'my best friend Priya got into the summer program and I did not.',
  people: [{ name: 'Priya', relationship: 'best friend', details: '' }],
  you: null,
};

describe('the prompts for a player’s own story', () => {
  it('are asked at the normal tier, the check thinking less than the writer', () => {
    expect(STAGE_MODELS[personalRewritePrompt.stage].flex).toBeUndefined();
    expect(STAGE_MODELS[personalCheckPrompt.stage].flex).toBeUndefined();
    expect(STAGE_MODELS[personalRewritePrompt.stage].reasoningEffort).toBe('medium');
    expect(STAGE_MODELS[personalCheckPrompt.stage].reasoningEffort).toBe('low');
  });

  it('tell the writer about real people; the check never turns a story down for it', () => {
    const writer = personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).system;
    const check = personalCheckPrompt.render({
      context,
      story: SEED_STORIES['close-friends'],
    }).system;
    expect(writer).toContain('private or damaging');
    expect(writer).toContain('Ordinary detail you fill in is fine.');
    // Dropped from the check on 2026-12-10 (the user's call), with the score
    // and the hook: only safety, and quoting the notes, turn a story down.
    expect(check).not.toContain('harms_real_person');
    expect(check).not.toContain('private or damaging');
  });

  it('check only safety and quoting, never craft', () => {
    const check = personalCheckPrompt.render({
      context,
      story: SEED_STORIES['close-friends'],
    }).system;
    for (const code of PERSONAL_REJECT_CODES) expect(check).toContain(`- ${code}:`);
    expect([...PERSONAL_REJECT_CODES].sort()).toEqual(
      ['abuse', 'minors', 'quotes_answer', 'self_harm'].sort()
    );
    for (const gone of ['spoils_opening', 'harms_real_person', 'Only 4 and 5 are played']) {
      expect(check).not.toContain(gone);
    }
    expect(check).toContain('The score is recorded, never used to turn the story down.');
    // The writer is still told what a hook may name.
    const writer = personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).system;
    expect(writer.replace(/\s+/g, ' ')).toContain(
      'who is there and the situation you start in, including what has just happened to bring you there'
    );
  });
});

describe('someone the player gave no name', () => {
  const unnamed: ChatGPTContext = {
    about: 'a guy from class keeps sitting next to them and they have never talked.',
    people: [{ name: 'a guy from class', relationship: 'a guy from class', details: 'quiet' }],
    you: null,
  };

  it('is shown to the writer and the check as having no name', () => {
    const writer = personalRewritePrompt.render({
      context: unnamed,
      reader: null,
      targetBeats: 20,
    });
    expect(writer.prompt).toContain('- a guy from class (no name given): quiet');
    expect(writer.system).toContain('Never give them one.');
    expect(writer.system).toContain('"someone" until it reveals');
    expect(writer.system).toContain('name in the cast is exactly the words given');
  });

  it('changes nothing in the prompt for a story whose people are named', () => {
    const writer = personalRewritePrompt.render({ context, reader: null, targetBeats: 20 });
    expect(writer.system).not.toContain('no name given');
    expect(writer.prompt).toContain('- Priya, best friend');
  });
});
