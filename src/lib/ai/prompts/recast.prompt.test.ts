import { describe, expect, it } from 'vitest';
import { SEED_STORIES } from '@/lib/pool/seeds';
import type { StoryTemplate } from '@/lib/pool/template';
import { recastOutputSchema, recastPrompt, type RecastVars } from './recast.prompt';
import { shortId } from './short-ids';

const story = SEED_STORIES['soft-launch'] as StoryTemplate;
const vars: RecastVars = {
  story,
  reader: null,
  fixed: [],
  people: [
    {
      personId: '7f3a9c10-0000-4000-8000-000000000001',
      name: 'Nessa',
      pronouns: 'she',
      toYou: 'your best friend',
      tier: 'main',
      standing: 'closeness high, trust high, tension low',
      line: 'more secure in being chosen',
      memory: 'you signed the lease to stay',
      facts: ['you gave up the house'],
    },
  ],
};

describe('the recast prompt', () => {
  it("shows the story's cast by number and the reader's people by handle, in words", () => {
    const { system, prompt } = recastPrompt.render(vars);
    expect(system).toMatch(/Never cast\s+someone against what they are/);
    expect(prompt).toContain(`1. ${story.cast[0].name}`);
    expect(prompt).toContain(
      `- ${shortId(vars.people[0].personId)}: Nessa (she), your best friend, main cast`
    );
    expect(prompt).toContain('where you stand: closeness high, trust high, tension low');
    expect(prompt).toContain('knows: you gave up the house');
    expect(prompt).not.toMatch(/\b(72|75|17)\b/);
    expect(prompt).not.toContain(vars.people[0].personId);
  });

  it('marks the person a story was picked for, and only them', () => {
    expect(recastPrompt.render(vars).prompt).not.toContain('THIS STORY IS FOR THEM');
    const { system, prompt } = recastPrompt.render({ ...vars, focus: vars.people[0].personId });
    expect(prompt).toMatch(/Nessa .*main cast \(THIS STORY IS FOR THEM\)/);
    expect(system).toContain('Teaser:');
  });

  it('says what the story is for: a repair by default, or someone reaching out', () => {
    const focus = vars.people[0].personId;
    expect(recastPrompt.render({ ...vars, focus }).system).toContain('chance to mend it');
    const reconnect = recastPrompt.render({ ...vars, focus, focusWhy: 'reconnect' }).system;
    expect(reconnect).toContain('them reaching out');
    expect(reconnect).not.toContain('chance to mend it');
  });

  it('marks a role nobody may recast', () => {
    const { prompt } = recastPrompt.render({ ...vars, fixed: [1] });
    expect(prompt).toMatch(/2\. .*FIXED: never recast/);
    expect(prompt).not.toMatch(/1\. .*FIXED/);
  });

  it('lists the problems only on the second try', () => {
    expect(recastPrompt.render(vars).prompt).not.toContain('Fix these');
    const { prompt } = recastPrompt.render({
      ...vars,
      problems: ['remove every "Priya"'],
      previous: '{"story":{"background":["Priya still has a key."]}}',
    });
    expect(prompt).toContain('## Fix these in your last version\n- remove every "Priya"');
    expect(prompt).toContain(
      '## Your last version\n{"story":{"background":["Priya still has a key."]}}'
    );
  });

  it('parses a recast with a person or nobody per role', () => {
    const parsed = recastOutputSchema.parse({
      assignments: [
        { role: 1, person: null },
        { role: 2, person: 'abc123' },
      ],
      story,
      teaser: null,
    });
    expect(parsed.assignments[1].person).toBe('abc123');
  });
});
