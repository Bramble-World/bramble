import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionContext, StorylineContext } from '@/lib/services/generation/generation.types';
import { episodePlan } from '@/lib/services/generation/story-phase';
import { SURFACE_KINDS } from '@/lib/surfaces';
import {
  allTurnParts,
  episodeMoreSurfacesTurnPrompt,
  episodeTurnOutputSchema,
  episodeTurnPrompt,
  turnMoreSurfacesPrompt,
  turnOutputSchema,
  turnOutputSchemaFor,
  turnPrompt,
  turnPromptFor,
  type TurnVars,
} from './turn.prompt';

/**
 * One writer built from parts (`turnPromptFor`): the base, the episode rules
 * in a story told in episodes, and the surface kinds the reader's app may be
 * written. Each combination has a stable name, and the combinations that
 * existed before are exactly what they were.
 */

const storyline: StorylineContext = {
  storyline: {
    id: 's1',
    title: 'A story',
    setting: null,
    tone: null,
    arcSummary: null,
    targetBeats: 20,
    openingId: null,
  },
  characters: [],
  relationships: [],
  timeline: Array.from({ length: 12 }, (_, i) => ({
    id: `e${i}`,
    narrativeOrder: (i + 1) * 1000,
    title: `Beat ${i}`,
    description: `Something happens at ${i}.`,
    stakes: null,
    origin: 'extracted' as const,
    occurredAt: null,
    participantCharacterIds: [],
  })),
  background: { storylineLevel: [], byCharacterId: {} },
  motifs: [],
};
const session: SessionContext = { sessionId: 'sess-1', storylineId: 's1', turns: [] };
const plan = { ...episodePlan([]), phase: 'closing' as const, beat: 4 };
const vars = (over: Partial<TurnVars> = {}): TurnVars => ({
  storyline,
  session,
  beyondScript: false,
  phase: 'open',
  beatsToEnding: null,
  ...over,
});

const MORE = ['none', 'imessage_notifications', 'email', 'boarding_pass'] as const;

/** The episodes schema exactly as it was on dev before the writer was composed. */
const episodeSchemaBefore = z.object({
  isEnding: turnOutputSchema.shape.isEnding,
  endsEpisode: z
    .boolean()
    .describe(
      'True only when this beat ends the episode, as the prompt allows. Never with isEnding.'
    ),
  headline: turnOutputSchema.shape.headline,
  surfaceKind: turnOutputSchema.shape.surfaceKind,
  clockTime: turnOutputSchema.shape.clockTime,
  dateLabel: turnOutputSchema.shape.dateLabel,
  notifications: turnOutputSchema.shape.notifications,
  narrative: turnOutputSchema.shape.narrative,
  episodeHook: z
    .string()
    .nullable()
    .describe(
      'With endsEpisode, the hook: one short lowercase line, under 60 characters, on what is left hanging. Null otherwise.'
    ),
  replyLater: turnOutputSchema.shape.replyLater,
  blockedByCharacterId: turnOutputSchema.shape.blockedByCharacterId,
  choices: turnOutputSchema.shape.choices,
});

describe('the writer for each combination of parts', () => {
  it('has a stable, composed name for every combination', () => {
    expect(allTurnParts().map((parts) => turnPromptFor(parts).name)).toStrictEqual([
      'turn.generate',
      'turn.generate.more_surfaces',
      'turn.generate.phone_apps',
      'turn.generate.more_surfaces.phone_apps',
      'turn.episode',
      'turn.episode.more_surfaces',
      'turn.episode.phone_apps',
      'turn.episode.more_surfaces.phone_apps',
    ]);
    expect(turnPromptFor({ episode: false, kinds: SURFACE_KINDS })).toBe(turnPrompt);
    expect(turnPromptFor({ episode: true, kinds: SURFACE_KINDS })).toBe(episodeTurnPrompt);
    expect(turnPromptFor({ episode: false, kinds: MORE })).toBe(turnMoreSurfacesPrompt);
    expect(turnPromptFor({ episode: true, kinds: [...MORE].reverse() })).toBe(
      episodeMoreSurfacesTurnPrompt
    );
    for (const parts of allTurnParts()) expect(turnPromptFor(parts).stage).toBe('turn');
  });

  it('refuses a part of a group: email without the boarding pass is no writer', () => {
    expect(() =>
      turnPromptFor({ episode: true, kinds: ['none', 'imessage_notifications', 'email'] })
    ).toThrow();
  });

  it('gives a story in episodes without more surfaces exactly the episodes writer it had', () => {
    expect(z.toJSONSchema(episodeTurnOutputSchema)).toStrictEqual(
      z.toJSONSchema(episodeSchemaBefore)
    );
    expect(turnOutputSchemaFor({ episode: true, kinds: SURFACE_KINDS })).toBe(
      episodeTurnOutputSchema
    );
    // Rendered by the usual prompt with the plan, as before.
    expect(episodeTurnPrompt.render(vars({ episode: plan }))).toEqual(
      turnPrompt.render(vars({ episode: plan }))
    );
  });

  it('gives an episodic story an email and a boarding pass, with the hook rules too', () => {
    const both = episodeMoreSurfacesTurnPrompt.render(vars({ episode: plan }));
    const episodes = episodeTurnPrompt.render(vars({ episode: plan }));
    const more = turnMoreSurfacesPrompt.render(vars({ episode: plan }));

    // The surface rules are the more-surfaces system prompt; the episode rules
    // are in the story, so the story and its cache breaks are the episodes one.
    expect(both.system).toBe(more.system);
    expect(both.system).toContain('set surfaceKind to email');
    expect(both.prompt).toBe(episodes.prompt);
    expect(both.cacheBreaks).toEqual(episodes.cacheBreaks);
    expect(both.prompt).toContain('This is beat 4 of');
    expect(both.prompt).toContain('episodeHook is that hook as one short lowercase line');
  });

  it('writes the episode fields and the surface fields in streaming order', () => {
    const keys = Object.keys(turnOutputSchemaFor({ episode: true, kinds: MORE }).shape);
    expect(keys).toStrictEqual([
      'isEnding',
      'endsEpisode',
      'headline',
      'surfaceKind',
      'clockTime',
      'dateLabel',
      'notifications',
      'emailFromCharacterId',
      'emailFrom',
      'emailTimeLabel',
      'emailSubject',
      'emailBody',
      'tripFromCode',
      'tripFromCity',
      'tripToCode',
      'tripToCity',
      'tripDateLabel',
      'tripBoardsLabel',
      'tripGate',
      'tripSeat',
      'tripFlight',
      'tripWhenLabel',
      'narrative',
      'episodeHook',
      'replyLater',
      'blockedByCharacterId',
      'choices',
    ]);
    expect(episodeMoreSurfacesTurnPrompt.schema).toBeDefined();
  });

  it('accepts a whole episodic email beat, and every writer has strict-mode-ready fields', () => {
    const beat = {
      isEnding: false,
      endsEpisode: true,
      headline: 'The housing office wrote.',
      surfaceKind: 'email',
      clockTime: null,
      dateLabel: null,
      notifications: [],
      emailFromCharacterId: null,
      emailFrom: 'housing office',
      emailTimeLabel: null,
      emailSubject: 'your room',
      emailBody: 'reply by friday.',
      tripFromCode: null,
      tripFromCity: null,
      tripToCode: null,
      tripToCity: null,
      tripDateLabel: null,
      tripBoardsLabel: null,
      tripGate: null,
      tripSeat: null,
      tripFlight: null,
      tripWhenLabel: null,
      narrative: 'You read it twice.',
      episodeHook: 'the room is not the only thing at stake.',
      replyLater: 'none',
      blockedByCharacterId: null,
      choices: [
        { label: 'Answer', description: null, reply: null },
        { label: 'Wait', description: null, reply: null },
      ],
    };
    expect(episodeMoreSurfacesTurnPrompt.schema.safeParse(beat).success).toBe(true);
    for (const parts of allTurnParts()) {
      const json = z.toJSONSchema(turnPromptFor(parts).schema) as {
        properties: object;
        required: string[];
      };
      expect(json.required.sort()).toStrictEqual(Object.keys(json.properties).sort());
    }
  });
});
