import { describe, expect, it } from 'vitest';
import { SEED_STORIES } from '@/lib/pool/seeds';
import type { StoryTemplate } from '@/lib/pool/template';
import { cardOutputSchema, cardPrompt } from './card.prompt';

const story = SEED_STORIES['soft-launch'] as StoryTemplate;

describe('the card prompt', () => {
  it('shows the story and its cast, and asks for a line naming nobody', () => {
    const { system, prompt } = cardPrompt.render({ story });
    expect(system).toContain('No names at all');
    expect(prompt).toContain(`hook: ${story.hook}`);
    expect(prompt).toContain(`- ${story.cast[0].name}, ${story.cast[0].relationshipType}`);
  });

  it('parses a weight and a line, and nothing else', () => {
    expect(cardOutputSchema.parse({ weight: 'heavy', teaser: 'x.' })).toEqual({
      weight: 'heavy',
      teaser: 'x.',
    });
    expect(() => cardOutputSchema.parse({ weight: 'medium', teaser: 'x.' })).toThrow();
  });
});
