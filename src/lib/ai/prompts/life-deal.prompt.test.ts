import { describe, expect, it } from 'vitest';
import { createFakeGenerator } from '../generator.fake';
import { registerFixtures } from '../fixtures';
import { STAGE_MODELS } from '../models';
import { drawLife } from '@/lib/life/deal/draw';
import { sheetFrom } from '@/lib/life/deal/sheet';
import { z } from 'zod';
import { TWISTS } from '@/lib/life/deal/ingredients';
import { saysTwist } from '@/lib/life/deal/sheet';
import { lifeDealOutputSchema, lifeDealPrompt } from './life-deal.prompt';

const a = drawLife(1);
const b = drawLife(987654321);

describe('life.deal', () => {
  it('sends the same system prompt for every deal', () => {
    expect(lifeDealPrompt.render({ draw: a }).system).toBe(
      lifeDealPrompt.render({ draw: b }).system
    );
  });

  it('holds the content rules in the system prompt', () => {
    const { system } = lifeDealPrompt.render({ draw: a });
    expect(system).toContain('The character is 16');
    // No romance or attraction now, for anyone under 18; a hope for someday is allowed.
    expect(system).toMatch(/No romance or attraction in the present/);
    expect(system).toMatch(/hope for the future/);
    expect(system).not.toMatch(/Nothing sexual or romantic for them/);
    // Who the character is into is the player's to decide: the sheet never says.
    expect(system).not.toMatch(/crush/i);
    expect(system).toMatch(/never say or hint who the character likes/i);
    // The twist stays in the twist and the hooks: the rest is shown to the player.
    expect(system).toMatch(/only in "twist" and "stageHooks"/);
    expect(system).toMatch(/under 18/);
    expect(system).toMatch(/No self-harm, no suicide, no eating disorders/);
    expect(system).toMatch(/Never\s+name or point at a real person/);
    expect(system).toMatch(/is invented/);
    expect(system).toMatch(/Violence is never described/);
    expect(system).toMatch(/never run it down/);
    expect(system).not.toMatch(/[–—]/);
  });

  it('gives the writer the whole draw, and the bars in words, never numbers', () => {
    const { prompt } = lifeDealPrompt.render({ draw: a });
    expect(prompt).toContain(`Name: ${a.name} (${a.pronouns})`);
    expect(prompt).toContain(`Hometown: ${a.where.city}, ${a.where.state}`);
    // The full set-up where the card's label leaves something out (`detail`).
    for (const part of [a.family, a.money, a.gift, a.twist, a.ambition]) {
      expect(prompt).toContain(('detail' in part && part.detail) || part.label);
    }
    for (const member of a.cast) {
      expect(prompt).toContain(`${member.name} (${member.pronouns}), your ${member.relationship}`);
    }
    expect(prompt).toContain('ages 16 to 17');
    expect(prompt).toContain('ages 65+');
    const bars = prompt.split('\n').find((line) => line.startsWith('happiness '))!;
    expect(bars).not.toMatch(/\d/);
  });

  it('is asked at the normal tier: the player is waiting on the reveal', () => {
    expect(lifeDealPrompt.stage).toBe('deal');
    expect(STAGE_MODELS.deal.flex).toBeUndefined();
  });

  it('has a fixture that writes a sheet for any draw, through the real schema', async () => {
    const fake = createFakeGenerator();
    registerFixtures(fake);
    for (const draw of [a, b, drawLife(55), drawLife(4242)]) {
      const { value } = await fake.run(lifeDealPrompt, { draw });
      const sheet = sheetFrom(draw, value);
      expect(sheet.name).toBe(draw.name);
      expect(sheet.cast).toHaveLength(draw.cast.length);
    }
    expect(fake.calls.map((call) => call.promptName)).toEqual(Array(4).fill('life.deal'));
  });

  /**
   * The title, the premise and the rest are shown to the player, so nothing
   * the writer is told about how to write them may model giving a twist away:
   * an example like "the pastor's kid with a secret twin" teaches exactly that.
   */
  it('gives no example or description that contains any twist', () => {
    const schema = JSON.stringify(z.toJSONSchema(lifeDealOutputSchema));
    expect(schema).toContain('"description"');
    const { system } = lifeDealPrompt.render({ draw: a });
    for (const twist of TWISTS) {
      for (const [where, words] of [
        ['schema', schema],
        ['system', system],
      ]) {
        expect({ id: twist.id, where, said: saysTwist(twist.tells, words) }).toEqual({
          id: twist.id,
          where,
          said: false,
        });
      }
    }
    expect(schema).toContain("the pastor's kid");
  });
});
