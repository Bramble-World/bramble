import { describe, expect, it } from 'vitest';
import { SEED_STORIES } from '@/lib/pool/seeds';
import type { StoryTemplate } from '@/lib/pool/template';
import { audienceOutputSchema, audiencePrompt, pooledAudiencePrompt } from './audience.prompt';

const story = SEED_STORIES['soft-launch'] as StoryTemplate;

describe('the audience prompt', () => {
  it('is its own stage, so a player waiting on their story never waits on flex', () => {
    expect(audiencePrompt.name).toBe('story.audience');
    expect(audiencePrompt.stage).toBe('audience');
    // The same prompt at flex, for stories nobody waits on.
    expect(pooledAudiencePrompt.name).toBe('story.audience');
    expect(pooledAudiencePrompt.stage).toBe('audienceFlex');
    expect(pooledAudiencePrompt.render({ story })).toEqual(audiencePrompt.render({ story }));
  });

  it('shows the model every word of the story', () => {
    // Every string in the story, with every optional field filled in.
    const full: StoryTemplate = {
      ...story,
      cast: story.cast.map((m, i) => ({
        ...m,
        voiceTone: m.voiceTone ?? `voice ${i}`,
        closeness: m.closeness ?? `closeness ${i}`,
        tension: m.tension ?? `tension ${i}`,
      })),
    };
    const strings: string[] = [];
    const collect = (value: unknown) => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(full);
    const { prompt } = audiencePrompt.render({ story: full });
    for (const text of strings) expect(prompt, text).toContain(text);
  });

  it('shows the whole story: who you are, the cast with pronouns, the opening and background', () => {
    const { prompt } = audiencePrompt.render({ story });
    expect(prompt).toContain(`hook: ${story.hook}`);
    expect(prompt).toContain(`setting: ${story.setting}`);
    expect(prompt).toContain(`you: ${story.self.description}`);
    expect(prompt).toContain(`you want: ${story.self.want}`);
    const lead = story.cast[0];
    expect(prompt).toContain(`- ${lead.name} (${lead.pronouns}), ${lead.relationshipType}`);
    for (const beat of story.opening) expect(prompt).toContain(beat.description);
    for (const line of story.background) expect(prompt).toContain(`- ${line}`);
  });

  it('names every kind of adult-only life, and what still fits', () => {
    const { system } = audiencePrompt.render({ story });
    for (const kind of [
      'their own marriage, engagement, wedding ceremony',
      'pregnancy or parenthood',
      'a mortgage',
      'lease',
      'owning or running a business',
      'breadwinner',
      'divorce',
    ]) {
      expect(system).toContain(kind);
    }
    for (const fits of [
      'part-time or summer job',
      'a dorm, student roommates, a flat-share',
      'a home they hold as a household, alone or with a partner',
      'moving away for university, living with family',
      "going to someone else's wedding",
    ]) {
      expect(system).toContain(fits);
    }
  });

  it('says who you date is not your gender', () => {
    const { system } = audiencePrompt.render({ story });
    expect(system).toContain('Who you date is not your gender');
    expect(system).toContain('"your ex soft-launched someone new" → null.');
  });

  it('counts a landlord only for a household, never for friends sharing a flat', () => {
    const { system } = audiencePrompt.render({ story });
    expect(system).toContain('Friends or students sharing a flat is not this.');
    expect(system).toContain(
      '"the landlord is keeping the deposit on the flat you share with two friends" → fits.'
    );
    expect(system).not.toContain('you and your boyfriend out');
  });

  it('parses a verdict and who "you" is, and nothing else', () => {
    expect(audienceOutputSchema.parse({ verdict: 'adult_life', youPronouns: 'she' })).toEqual({
      verdict: 'adult_life',
      youPronouns: 'she',
    });
    expect(audienceOutputSchema.parse({ verdict: 'fits', youPronouns: null })).toEqual({
      verdict: 'fits',
      youPronouns: null,
    });
    expect(() => audienceOutputSchema.parse({ verdict: 'adult', youPronouns: null })).toThrow();
    expect(() => audienceOutputSchema.parse({ verdict: 'fits', youPronouns: 'her' })).toThrow();
  });
});
