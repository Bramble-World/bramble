import { describe, expect, it } from 'vitest';
import {
  standingsBackfillOutputSchema,
  standingsBackfillPrompt,
  type StandingsBackfillVars,
} from './standings-backfill.prompt';
import { shortId } from './short-ids';

const vars: StandingsBackfillVars = {
  title: 'The spare key',
  tone: 'wry',
  cast: [
    { characterId: 'maya-character', name: 'Maya', toYou: 'your ex: you dated, and it ended.' },
    { characterId: 'jordan-character', name: 'Jordan', toYou: null },
  ],
  people: [
    {
      characterId: 'maya-character',
      name: 'Maya',
      toYou: 'your ex',
      standing: { closeness: 30, trust: 30, tension: 55 },
      line: null,
      memory: null,
      facts: [],
    },
  ],
  session: {
    sessionId: 's1',
    storylineId: 'l1',
    turns: [
      {
        turnOrder: 1,
        headline: '1:47 am.',
        narrativeContent: 'Maya texts you out of nowhere.',
        surfaceLines: ['Maya: are you up'],
        choices: [],
        selectedChoiceLabel: 'Answer her',
        selectedChoiceReply: 'yeah. what is it',
      },
      {
        turnOrder: 2,
        headline: null,
        narrativeContent: 'She asks about the key.',
        surfaceLines: [],
        choices: [],
        selectedChoiceLabel: null,
        selectedChoiceReply: null,
      },
    ],
  },
};

describe('the standings backfill prompt', () => {
  const { system, prompt } = standingsBackfillPrompt.render(vars);

  it('shows the cast met, the playthrough and who to record, by short handles', () => {
    expect(prompt).toContain(`- ${shortId('maya-character')} (Maya): your ex: you dated`);
    expect(prompt).toContain(`- ${shortId('jordan-character')} (Jordan)`);
    expect(prompt).toContain('### Beat 1\n1:47 am. Maya texts you out of nowhere.');
    expect(prompt).toContain('You chose: Answer her');
    expect(prompt).toContain('You sent: "yeah. what is it"');
    expect(prompt.indexOf('## Record')).toBeGreaterThan(prompt.indexOf('## The playthrough'));
    const record = prompt.slice(prompt.indexOf('## Record'));
    expect(record).toContain(`${shortId('maya-character')} (Maya): starts at`);
    expect(record).not.toContain('Jordan');
  });

  it('never shows the hidden numbers, only words', () => {
    expect(prompt).not.toMatch(/\b(30|55)\b/);
    expect(prompt).toContain('closeness low');
    expect(prompt).toContain('tension middling');
  });

  it('asks for the step sizes the consequence step uses, and nothing past the playthrough', () => {
    expect(system).toContain('3-5');
    expect(system).toContain('6-8');
    expect(system).toContain('10 is a betrayal');
    expect(system).toContain('only what\n  the playthrough below shows');
  });

  it('shows where an earlier story left someone, in words', () => {
    const { prompt: later } = standingsBackfillPrompt.render({
      ...vars,
      people: [
        {
          ...vars.people[0],
          line: 'warming to you',
          memory: 'you kept her secret',
          facts: ['you still have her key'],
        },
      ],
    });
    const record = later.slice(later.indexOf('## Record'));
    expect(record).toContain('  now: warming to you');
    expect(record).toContain('  remembers: you kept her secret');
    expect(record).toContain('  knows: you still have her key');
    expect(prompt).not.toContain('now:');
  });

  it('leaves the register out when the story has none', () => {
    expect(standingsBackfillPrompt.render({ ...vars, tone: null }).prompt).not.toContain(
      'Register'
    );
  });

  it('accepts an overshoot, for the code to clamp, and refuses a fraction', () => {
    const person = {
      characterId: 'abc',
      closeness: 45,
      trust: -12,
      tension: null,
      line: null,
      memory: null,
      facts: [],
    };
    expect(standingsBackfillOutputSchema.safeParse({ people: [person] }).success).toBe(true);
    expect(
      standingsBackfillOutputSchema.safeParse({ people: [{ ...person, closeness: 1.5 }] }).success
    ).toBe(false);
  });
});
