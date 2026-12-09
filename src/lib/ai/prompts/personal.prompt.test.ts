import { describe, expect, it } from 'vitest';
import { STAGE_MODELS } from '../models';
import type { ChatGPTContext } from '@/lib/chatgpt/context';
import { SEED_STORIES } from '@/lib/pool/seeds';
import { personalCheckPrompt, personalRewritePrompt } from './personal.prompt';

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

  it('tell the writer and the check the same rule about real people', () => {
    const writer = personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).system;
    const check = personalCheckPrompt.render({
      context,
      story: SEED_STORIES['close-friends'],
    }).system;
    for (const system of [writer, check]) {
      expect(system).toContain('private or damaging');
    }
    // Filled-in detail is what the writer is asked for, so the check lets it through.
    expect(writer).toContain('Ordinary detail you fill in is fine.');
    expect(check).toContain('ordinary detail the writer was asked to fill in');
  });

  it('tell the writer and the check the same rule about the hook', () => {
    const writer = personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).system;
    const check = personalCheckPrompt.render({
      context,
      story: SEED_STORIES['close-friends'],
    }).system;
    // The writer is told what a hook may name; the check lets exactly that
    // through. Both draw the line at the moment the story begins: naming the
    // situation, an event in itself, is never a spoiler (it was, briefly, on
    // 2026-11-28, and 28% of stories were turned down for it).
    const flat = (text: string) => text.replace(/\s+/g, ' ');
    for (const system of [flat(writer), flat(check)]) {
      expect(system).toContain(
        'who is there and the situation you start in, including what has just happened to bring you there'
      );
      expect(system).toContain('after');
      expect(system).toContain('a twist still to come');
    }
    expect(flat(check)).toContain('is never a spoiler: every hook does that');
    expect(flat(check)).not.toContain('says what happens in the story');
  });

  it('remind the writer of the rule an earlier version broke, and only then', () => {
    const plain = personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).system;
    expect(plain).not.toContain('An earlier version');
    const harms = personalRewritePrompt.render({
      context,
      reader: null,
      targetBeats: 20,
      fix: 'harms_real_person',
    });
    expect(harms.system).toContain(
      'An earlier version was turned down because it had a named person'
    );
    const spoils = personalRewritePrompt.render({
      context,
      reader: null,
      targetBeats: 20,
      fix: 'spoils_opening',
    });
    expect(spoils.system).toContain('its hook or opening lines gave too much away');
    expect(spoils.prompt).toBe(
      personalRewritePrompt.render({ context, reader: null, targetBeats: 20 }).prompt
    );
    const weak = personalRewritePrompt.render({
      context,
      reader: null,
      targetBeats: 20,
      fix: 'low_quality',
    });
    expect(weak.system).toContain('An earlier version scored low as a story to play');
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
