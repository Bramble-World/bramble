import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '@/env';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters as charactersTable,
  persons as personsTable,
  storylines as storylinesTable,
  storylineSessions,
  turnSurfaces,
  users,
} from '@/db/schema/tables';
import {
  ConflictError,
  GenerationFailedError,
  GenerationUnusableError,
  NotFoundError,
  StorylineNotReadyError,
  ValidationError,
} from '@/lib/utils/errors';
import * as sessionReader from '../sessions/sessions.reader';
import { createFakeGenerator, FakeGenerator } from '@/lib/ai';
import { FIXTURE_TEXTING, NOTHING_ABOUT_THE_READER, registerFixtures } from '@/lib/ai/fixtures';
import { consequencePrompt } from '@/lib/ai/prompts/consequence.prompt';
import { turnMoreSurfacesPrompt, turnPrompt, type TurnOutput } from '@/lib/ai/prompts/turn.prompt';
import { shortId } from '@/lib/ai/prompts/short-ids';
import { renderReader } from '@/lib/ai/prompts/you';
import { assembleStorylineContext } from './context.reader';
import * as persons from '../persons/persons.service';
import * as storylines from '../storylines/storylines.service';
import * as sessions from '../sessions/sessions.service';
import * as timeline from '../timeline/timeline.service';
import { advanceSession, commitChoice, generateConsequences, generateTurn } from './turns.service';
import { writeEnding } from '../endings/ending.service';
import type { BeatDraft } from './beat-draft';

/**
 * The decision loop, end to end, against the fake generator and a real database.
 *
 * The fake is the point: everything downstream of the model call is the real
 * thing — real context assembly, real transactions, real constraints — so what
 * these prove is the plumbing, which is what this PR is. Prompt quality is a
 * separate question and no test can answer it.
 */
const CLERK = 'user_turnloop_owner';
let userId: string;
let storylineId: string;
let fake: FakeGenerator;

beforeAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
  const [user] = await db
    .insert(users)
    .values({ clerkId: CLERK, email: 'owner@turnloop.local' })
    .returning({ id: users.id });
  userId = user.id;

  const storyline = await storylines.createStoryline(userId, {
    title: 'The Unsent Apology',
    sourceSurface: 'imessage',
    tone: 'wistful',
  });
  storylineId = storyline.id;
  await storylines.markStatus(userId, storylineId, 'ready');

  const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
  const maya = await persons.createPerson(userId, {
    name: 'Maya',
    // How she texts, so a beat's \`later\` work is only the settle: a person
    // without one is given one there (texting-voices.service.ts).
    voiceProfile: { texting: FIXTURE_TEXTING[2] },
  });
  const a = await storylines.castCharacter(userId, storylineId, self.id, { role: 'protagonist' });
  const b = await storylines.castCharacter(userId, storylineId, maya.id);
  await storylines.relateCharacters(userId, storylineId, a.id, b.id, { closeness: 'was close' });

  await timeline.appendEvent(userId, storylineId, {
    origin: 'extracted',
    title: 'Where things stood',
    description: 'They had not spoken in three weeks.',
    participantCharacterIds: [a.id, b.id],
  });
  await timeline.appendEvent(userId, storylineId, {
    origin: 'extracted',
    title: 'The message',
    description: 'One of them finally typed something.',
  });
});

afterAll(async () => {
  await db.delete(users).where(eq(users.clerkId, CLERK));
});

beforeEach(async () => {
  fake = createFakeGenerator();
  registerFixtures(fake);

  // Playthroughs are cleared between tests, and turns cascade with them. Without
  // this the suite shares one account across ~25 tests that each play a turn,
  // which is past the daily energy allowance — so later tests would fail on a
  // 429 that has nothing to do with what they are asserting. Every test makes
  // its own session anyway; the storyline, cast and timeline fixture survives.
  await db.delete(storylineSessions).where(eq(storylineSessions.userId, userId));
});

async function freshSession() {
  return sessions.startSession(userId, storylineId);
}

describe('generateTurn', () => {
  it('produces a beat with choices and persists it', async () => {
    const session = await freshSession();

    const turn = await generateTurn(userId, session.id, { generator: fake });

    expect(turn.narrativeContent.length).toBeGreaterThan(0);
    expect(turn.choices.length).toBeGreaterThanOrEqual(2);
    expect(turn.selectedChoiceId).toBeNull();
  });

  // The check is before the model call, not after: a session has at most one
  // open turn, so generating first would be paying for output to discard.
  it('returns the open turn without calling the model again', async () => {
    const session = await freshSession();

    const first = await generateTurn(userId, session.id, { generator: fake });
    const callsAfterFirst = fake.foregroundCalls.length;
    const second = await generateTurn(userId, session.id, { generator: fake });

    expect(second.id).toBe(first.id);
    expect(fake.foregroundCalls.length).toBe(callsAfterFirst);
  });

  it('gives the model the storyline and the loop so far', async () => {
    const session = await freshSession();

    await generateTurn(userId, session.id, { generator: fake });

    const call = fake.foregroundCalls.at(-1)!;
    expect(call.promptName).toBe('turn.generate');
    expect(call.prompt).toContain('The Unsent Apology');
    expect(call.prompt).toContain('Where things stood');
    expect(call.prompt).toContain('Maya');
  });

  it('never puts a contact reference in front of the model', async () => {
    const session = await freshSession();
    await generateTurn(userId, session.id, { generator: fake });

    const stored = await db.query.persons.findMany({ where: { userId } });
    for (const person of stored) {
      if (person.sourceContactRef) {
        expect(fake.foregroundCalls.at(-1)!.prompt).not.toContain(person.sourceContactRef);
      }
    }
  });
});

describe('commitChoice then generateConsequences', () => {
  it('records the answer without calling the model', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    const before = fake.foregroundCalls.length;

    const answered = await commitChoice(userId, turn.id, turn.choices[0].id);

    expect(answered.selectedChoiceId).toBe(turn.choices[0].id);
    expect(answered.respondedAt).not.toBeNull();
    // The user is waiting on this half; a model call here would put a
    // multi-second wait inside their click.
    expect(fake.foregroundCalls.length).toBe(before);
  });

  /**
   * The bug this column exists for.
   *
   * Idempotence used to be inferred from a beat pointing at the turn, but the
   * consequence prompt is allowed to decide a choice changed nothing — and that
   * outcome writes no beat. So "ran, and nothing happened" was stored exactly
   * like "never ran": every retry paid for a fresh generation, and could write a
   * beat the second time that the first had not. Measured on real data, 38 of 65
   * answered turns were in that state.
   *
   * This is the test that could not have passed before, and it needs an
   * empty-then-nonempty fixture, because a fake that always returns the same
   * thing cannot tell the two readings apart.
   */
  it('does not recompute a turn whose consequences were legitimately empty', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    let calls = 0;
    fake.register(consequencePrompt, () => {
      calls += 1;
      // Empty the first time, and emphatically not empty afterwards — so a
      // second generation would be visible in the timeline rather than silent.
      return calls === 1
        ? {
            events: [],
            contextEntries: [],
            relationshipStates: [],
            aboutReader: NOTHING_ABOUT_THE_READER,
          }
        : {
            aboutReader: NOTHING_ABOUT_THE_READER,
            events: [
              {
                title: 'Should never exist',
                description: 'Written by a generation that should not have happened.',
                stakes: null,
                participantCharacterIds: [],
                actorCharacterId: null,
                generationRationale: 'x',
                engagementScore: 5,
              },
            ],
            contextEntries: [],
            relationshipStates: [],
          };
    });

    const first = await generateConsequences(userId, turn.id, { generator: fake });
    expect(first.events).toBe(0);

    const second = await generateConsequences(userId, turn.id, { generator: fake });

    expect(second.events).toBe(0);
    // The model was asked once, not twice.
    expect(calls).toBe(1);
    const beats = await timeline.listTimeline(storylineId);
    expect(beats.map((b) => b.title)).not.toContain('Should never exist');
  });

  it('writes generated beats with lineage back to the decision', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    // Force the branch that changes canon, rather than depending on the seed.
    fake.register(consequencePrompt, ({ vars }) => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'A different answer',
          description: 'It was said out loud this time.',
          stakes: null,
          participantCharacterIds: vars.storyline.characters.map((c) => c.id),
          actorCharacterId: null,
          generationRationale: 'The reader chose directness where the original was evasive.',
          engagementScore: 5,
        },
      ],
      contextEntries: [{ content: 'It had been building for months.', characterId: null }],
      relationshipStates: vars.storyline.relationships.length
        ? [
            {
              relationshipId: vars.storyline.relationships[0].id,
              closeness: 'closer',
              tension: null,
              powerBalance: null,
            },
          ]
        : [],
    }));

    const result = await generateConsequences(userId, turn.id, { generator: fake });
    expect(result.events).toBe(1);

    const generated = await db.query.events.findMany({ where: { triggeredByTurnId: turn.id } });
    expect(generated).toHaveLength(1);
    // invariants.md §4: a generated beat carries its lineage.
    expect(generated[0].origin).toBe('conversation_generated');
    // Lineage, not a note: the consequence stage no longer writes a rationale.
    expect(generated[0].triggeredByTurnId).toBe(turn.id);

    // And it lands in the gap, not at the end — the whole point of gap numbering.
    const beats = await timeline.listTimeline(storylineId);
    const orders = beats.map((b) => b.narrativeOrder);
    expect(orders).toStrictEqual([...orders].sort((a, b) => a - b));
    expect(generated[0].narrativeOrder).toBeGreaterThan(orders[0]);
    expect(generated[0].narrativeOrder).toBeLessThan(orders[orders.length - 1] + 1);
  });

  // The lineage column is the idempotency key. A retry after a lost response must
  // not pay for a second generation or append a duplicate beat.
  it('is a no-op the second time, without calling the model', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    fake.register(consequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'Once only',
          description: 'x',
          stakes: null,
          participantCharacterIds: [],
          actorCharacterId: null,
          generationRationale: 'because',
          engagementScore: 5,
        },
      ],
      contextEntries: [],
      relationshipStates: [],
    }));

    await generateConsequences(userId, turn.id, { generator: fake });
    const callsAfterFirst = fake.foregroundCalls.length;
    const second = await generateConsequences(userId, turn.id, { generator: fake });

    expect(second.events).toBe(0);
    expect(fake.foregroundCalls.length).toBe(callsAfterFirst);
    expect(await db.query.events.findMany({ where: { triggeredByTurnId: turn.id } })).toHaveLength(
      1
    );
  });

  it('accepts a decision that changes nothing', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    fake.register(consequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [],
      contextEntries: [],
      relationshipStates: [],
    }));

    await expect(generateConsequences(userId, turn.id, { generator: fake })).resolves.toStrictEqual(
      { events: 0, contextEntries: 0, relationshipStates: 0 }
    );
  });

  it('refuses to generate consequences for an unanswered turn', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });

    await expect(generateConsequences(userId, turn.id, { generator: fake })).rejects.toBeInstanceOf(
      ValidationError
    );
  });

  it('refuses to answer the same turn twice', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    await expect(commitChoice(userId, turn.id, turn.choices[1].id)).rejects.toBeInstanceOf(
      ConflictError
    );
  });

  // A model can name ids that do not exist. Dropping them is better than losing
  // the whole beat, and the timeline service would refuse the write regardless.
  it('discards character ids the model invented', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    fake.register(consequencePrompt, ({ vars }) => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'Hallucinated cast',
          description: 'x',
          stakes: null,
          participantCharacterIds: [
            vars.storyline.characters[0].id,
            '00000000-0000-0000-0000-000000000000',
          ],
          actorCharacterId: null,
          generationRationale: 'because',
          engagementScore: 5,
        },
      ],
      contextEntries: [],
      relationshipStates: [],
    }));

    const result = await generateConsequences(userId, turn.id, { generator: fake });
    expect(result.events).toBe(1);

    const [written] = await db.query.events.findMany({
      where: { triggeredByTurnId: turn.id },
      with: { participants: true },
    });
    expect(written.participants).toHaveLength(1);
  });

  /**
   * The reader has to be able to see what their own decision caused.
   *
   * Consequences used to be placed wherever the model named, and it named
   * badly — anchoring at 1500-3500 in a session whose narration had reached
   * 6000. A beat filed above the playhead is invisible to the person who caused
   * it; one filed far below it silently rewrites history they have already read.
   */
  it('lands a consequence at the playhead and moves the playhead to cover it', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    const before = await sessions.getSession(userId, session.id);

    fake.register(consequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'Placed',
          description: 'x',
          stakes: null,
          participantCharacterIds: [],
          actorCharacterId: null,
          generationRationale: 'because',
          engagementScore: 5,
        },
      ],
      contextEntries: [],
      relationshipStates: [],
    }));

    await generateConsequences(userId, turn.id, { generator: fake });

    const [written] = await db.query.events.findMany({ where: { triggeredByTurnId: turn.id } });
    // Directly above where the reader stood, not at the far end of a story they
    // have not read yet.
    expect(written.narrativeOrder).toBeGreaterThan(before.playheadOrder);

    const after = await sessions.getSession(userId, session.id);
    expect(after.playheadOrder).toBeGreaterThanOrEqual(written.narrativeOrder);

    const beats = await timeline.listTimeline(storylineId);
    const orders = beats.map((b) => b.narrativeOrder);
    expect(orders).toStrictEqual([...orders].sort((a, b) => a - b));
    expect(new Set(orders).size).toBe(orders.length);
  });
});

/**
 * What the reader is allowed to see.
 *
 * A storyline extracted from a real conversation carries the whole of it,
 * including the parts the reader has not reached. Handed all of it and asked
 * for "the next beat", the model narrates the next *real* one — measured on
 * live data, seven turns mapped 1:1 onto extracted beats and quoted their
 * dates, and a twenty-turn session ended by narrating the final beat verbatim.
 *
 * These pin the cut at the only place it can be observed: what the generator
 * was actually handed.
 */
/**
 * Who set a beat in motion.
 *
 * Distinct from who was present, and that distinction was the whole of a
 * reported defect: a housemate appeared in eleven of seventeen beats and caused
 * none of them, with no way to see it except by reading titles. Recorded for
 * measurement — no prompt reads it, because feeding it back would turn choosing
 * who acts into a rota.
 */
describe('the actor behind a beat', () => {
  it('records which character caused it', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    const cast = await storylines.listCharacters(storylineId);
    const other = cast.find((c) => c.role !== 'protagonist')!;

    fake.register(consequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'She moved first',
          description: 'x',
          stakes: null,
          participantCharacterIds: [],
          actorCharacterId: other.id,
          generationRationale: 'because',
          engagementScore: 5,
        },
      ],
      contextEntries: [],
      relationshipStates: [],
    }));

    await generateConsequences(userId, turn.id, { generator: fake });

    const [written] = await db.query.events.findMany({ where: { triggeredByTurnId: turn.id } });
    expect(written.actorCharacterId).toBe(other.id);
  });

  // Same treatment as participants: a hallucinated id must not throw away an
  // otherwise good beat, and must not be written either.
  it('drops an actor who is not in this storyline', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    fake.register(consequencePrompt, () => ({
      aboutReader: NOTHING_ABOUT_THE_READER,
      events: [
        {
          title: 'Nobody in particular',
          description: 'x',
          stakes: null,
          participantCharacterIds: [],
          actorCharacterId: '00000000-0000-0000-0000-000000000000',
          generationRationale: 'because',
          engagementScore: 5,
        },
      ],
      contextEntries: [],
      relationshipStates: [],
    }));

    await generateConsequences(userId, turn.id, { generator: fake });

    const [written] = await db.query.events.findMany({ where: { triggeredByTurnId: turn.id } });
    expect(written.title).toBe('Nobody in particular');
    expect(written.actorCharacterId).toBeNull();
  });
});

describe('the playhead', () => {
  const orders = (call: { vars: unknown }) =>
    (
      call.vars as { storyline: { timeline: Array<{ narrativeOrder: number }> } }
    ).storyline.timeline.map((b) => b.narrativeOrder);

  it('starts a new session at the first beat, not at the end of the story', async () => {
    const session = await freshSession();
    expect(session.playheadOrder).toBe(1000);
  });

  it('shows the turn only what the reader has reached', async () => {
    const session = await freshSession();

    await generateTurn(userId, session.id, { generator: fake });
    const call = fake.foregroundCalls.at(-1)!;

    expect(orders(call)).toStrictEqual([1000]);
    // Both halves matter. Without the first, deleting renderTimeline entirely
    // would pass; without the second, the leak this whole change exists to
    // close would go unnoticed.
    expect(call.prompt).toContain('Where things stood');
    expect(call.prompt).not.toContain('The message');
  });

  // The complementary failure: a cut that is correct and never moves is a
  // reader frozen at the opening beat for the rest of the story.
  it('moves on when the reader answers, revealing the next beat', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    expect((await sessions.getSession(userId, session.id)).playheadOrder).toBe(2000);

    await generateTurn(userId, session.id, { generator: fake });
    expect(fake.foregroundCalls.at(-1)!.prompt).toContain('The message');
  });

  it('tells the turn once the source conversation is spent', async () => {
    const session = await freshSession();

    const first = await generateTurn(userId, session.id, { generator: fake });
    expect((fake.foregroundCalls.at(-1)!.vars as { beyondScript: boolean }).beyondScript).toBe(
      false
    );

    // Past the last extracted beat (2000).
    await commitChoice(userId, first.id, first.choices[0].id);
    const second = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, second.id, second.choices[0].id);
    await generateTurn(userId, session.id, { generator: fake });

    expect((fake.foregroundCalls.at(-1)!.vars as { beyondScript: boolean }).beyondScript).toBe(
      true
    );
  });

  /**
   * The leak that prompted this.
   *
   * A real storyline's first turn named an investor and proposed messaging him,
   * at a playhead whose only visible beat was two siblings in a kitchen —
   * because extraction had described him as "the investor who offers $300,000"
   * and the cast list was rendered in full from turn one. Hiding the beat he
   * appears in is not enough if his name and his ending are in the prompt
   * anyway.
   */
  it('does not name a character the reader has not met', async () => {
    const outsider = await persons.createPerson(userId, {
      name: 'Zenobia',
      voiceProfile: { texting: FIXTURE_TEXTING[0] },
    });
    const cast = await storylines.castCharacter(userId, storylineId, outsider.id, {
      description: 'The investor who eventually wires the money.',
    });
    await timeline.appendEvent(userId, storylineId, {
      origin: 'extracted',
      title: 'Much later, the money arrives',
      description: 'x',
      participantCharacterIds: [cast.id],
    });

    const session = await freshSession();
    await generateTurn(userId, session.id, { generator: fake });
    const call = fake.foregroundCalls.at(-1)!;

    // Present in the storyline, absent from the prompt — including the
    // description, which is where the ending was actually leaking.
    expect(call.prompt).toContain('Where things stood');
    expect(call.prompt).not.toContain('Zenobia');
    expect(call.prompt).not.toContain('eventually wires the money');
  });

  /**
   * Consequences reason about what a decision changed, which needs the story
   * entire — and the relationship states they write must be able to attach to
   * any beat. Narrowing this is the tempting "consistency" fix that would
   * silently break both, so it is pinned here rather than left to a comment.
   */
  it('still gives the consequence stage the whole timeline', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    await generateConsequences(userId, turn.id, { generator: fake });

    const call = fake.foregroundCalls.filter((c) => c.promptName === 'consequence.commit').at(-1)!;
    expect(orders(call)).toStrictEqual(expect.arrayContaining([1000, 2000]));
  });
});

/**
 * Stories end. A short budget brings the closing window to beat 2, where the
 * fake ends as soon as it may.
 */
describe('endings', () => {
  beforeEach(async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 6 })
      .where(eq(storylinesTable.id, storylineId));
  });
  afterAll(async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 20 })
      .where(eq(storylinesTable.id, storylineId));
  });

  async function playToTheEnd() {
    const session = await freshSession();
    const first = await advanceSession(userId, session.id, { generator: fake });
    expect(first.isEnding).toBe(false);
    await commitChoice(userId, first.id, first.choices[0].id);
    const ending = await advanceSession(userId, session.id, { generator: fake });
    return { session, first, ending };
  }

  it('writes an ending with no choices and ends the session with it', async () => {
    const { session, ending } = await playToTheEnd();

    expect(ending.isEnding).toBe(true);
    expect(ending.choices).toStrictEqual([]);
    const snapshot = await sessions.sessionSnapshot(userId, session.id);
    expect(snapshot.state).toBe('ended');
    expect(snapshot.session.endedAt).toBeInstanceOf(Date);
    expect(snapshot.turn?.id).toBe(ending.id);
    expect(snapshot.history).toHaveLength(1);
  });

  it('tells the model it may end the story, and when it must', async () => {
    await playToTheEnd();

    const [opening, closing] = fake.foregroundCalls.filter((c) => c.promptName === 'turn.generate');
    expect(opening.prompt).toContain('Do not resolve the story yet');
    expect(closing.prompt).toContain('Do not end it just because you may.');
  });

  it('serves the ending again for free, without calling the model', async () => {
    const { session, ending } = await playToTheEnd();
    const calls = fake.foregroundCalls.length;

    expect((await generateTurn(userId, session.id, { generator: fake })).id).toBe(ending.id);
    expect((await advanceSession(userId, session.id, { generator: fake })).id).toBe(ending.id);
    expect(fake.foregroundCalls.length).toBe(calls);
  });

  it('refuses an answer to the ending', async () => {
    const { first, ending } = await playToTheEnd();

    await expect(commitChoice(userId, ending.id, first.choices[0].id)).rejects.toBeInstanceOf(
      ConflictError
    );
  });

  it('keeps the story open for a client that cannot show an ending', async () => {
    const session = await freshSession();
    const first = await advanceSession(userId, session.id, { generator: fake, endings: false });
    await commitChoice(userId, first.id, first.choices[0].id);

    const second = await advanceSession(userId, session.id, { generator: fake, endings: false });

    expect(second.isEnding).toBe(false);
    expect(second.choices.length).toBeGreaterThanOrEqual(2);
    // The beat's call: the first choice's consequences are settled after it.
    const beat = fake.foregroundCalls.filter((c) => c.promptName === 'turn.generate').at(-1)!;
    expect(beat.prompt).toContain('Do not resolve the story yet');
  });

  it('retries once when the model ends the story too early, then gives up', async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 20 })
      .where(eq(storylinesTable.id, storylineId));
    fake.register(turnPrompt, () => ({
      isEnding: true,
      headline: 'It is over.',
      narrative: 'And that was that.',
      choices: [],
      surfaceKind: 'none',
      replyLater: 'none',
      blockedByCharacterId: null,
      clockTime: null,
      dateLabel: null,
      notifications: [],
    }));
    const session = await freshSession();

    await expect(generateTurn(userId, session.id, { generator: fake })).rejects.toBeInstanceOf(
      GenerationUnusableError
    );
    expect(fake.foregroundCalls.filter((c) => c.promptName === 'turn.generate')).toHaveLength(2);
    expect(await sessionReader.getOpenTurn(db, session.id)).toBeNull();
  });
});

describe('a streamed beat written again', () => {
  afterAll(async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 20 })
      .where(eq(storylinesTable.id, storylineId));
  });

  it('tells the reader to start over, then streams the beat that is kept', async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 20 })
      .where(eq(storylinesTable.id, storylineId));
    let calls = 0;
    fake.register(turnPrompt, () => {
      calls += 1;
      // The first ends the story far too early, which only the finished beat shows.
      return calls === 1
        ? {
            isEnding: true,
            headline: 'It is over.',
            surfaceKind: 'none' as const,
            replyLater: 'none' as const,
            blockedByCharacterId: null,
            clockTime: null,
            dateLabel: null,
            notifications: [],
            narrative: 'And that was that.',
            choices: [],
          }
        : {
            isEnding: false,
            headline: 'Maya waits for you outside.',
            surfaceKind: 'none' as const,
            replyLater: 'none' as const,
            blockedByCharacterId: null,
            clockTime: null,
            dateLabel: null,
            notifications: [],
            narrative: 'You see her before she sees you.',
            choices: [
              { label: 'Wave', description: null, reply: null },
              { label: 'Keep walking', description: null, reply: null },
            ],
          };
    });
    const session = await freshSession();
    const drafts: BeatDraft[] = [];
    let restarts = 0;

    const turn = await generateTurn(userId, session.id, {
      generator: fake,
      onDraft: (draft) => drafts.push(draft),
      onRestart: () => {
        restarts += 1;
      },
    });

    expect(restarts).toBe(1);
    expect(drafts[0].headline).toBe('It is over.');
    expect(drafts.at(-1)?.headline).toBe('Maya waits for you outside.');
    expect(turn.isEnding).toBe(false);
  });
});

describe('playing several turns', () => {
  it('runs the loop repeatedly without colliding', async () => {
    const session = await freshSession();

    for (let i = 0; i < 3; i += 1) {
      const turn = await generateTurn(userId, session.id, { generator: fake });
      await commitChoice(userId, turn.id, turn.choices[0].id);
      await generateConsequences(userId, turn.id, { generator: fake });
    }

    const played = await db.query.storyTurns.findMany({ where: { sessionId: session.id } });
    expect(played).toHaveLength(3);
    for (const turn of played) expect(turn.selectedChoiceId).not.toBeNull();

    const orders = (await timeline.listTimeline(storylineId)).map((b) => b.narrativeOrder);
    expect(new Set(orders).size).toBe(orders.length);
    expect(orders).toStrictEqual([...orders].sort((a, b) => a - b));
  });
});

/**
 * The two readers that take no userId.
 *
 * `listCharacters(storylineId)` and `listTimeline(storylineId)` are scoped only
 * by storyline, which makes them the most likely tenancy hole in a naive route:
 * a handler that passes a URL id straight through returns another user's data
 * with no error anywhere. The `*ForUser` wrappers exist so a route never has to
 * remember — and these prove the wrappers throw rather than merely look like
 * they do. One of them did not, when first written: the underlying reader
 * returns null rather than throwing, so the `await` guarding it was decorative.
 */
describe('ownership on the unscoped readers', () => {
  let otherUserId: string;
  const OTHER_CLERK = 'user_ownership_other';

  beforeAll(async () => {
    await db.delete(users).where(eq(users.clerkId, OTHER_CLERK));
    const [other] = await db
      .insert(users)
      .values({ clerkId: OTHER_CLERK, email: 'other@ownership.local' })
      .returning({ id: users.id });
    otherUserId = other.id;
  });

  afterAll(async () => {
    await db.delete(users).where(eq(users.clerkId, OTHER_CLERK));
  });

  it('returns the cast to the owner', async () => {
    await expect(storylines.listCharactersForUser(userId, storylineId)).resolves.not.toHaveLength(
      0
    );
  });

  it('refuses the cast to anyone else, as not-found rather than forbidden', async () => {
    await expect(storylines.listCharactersForUser(otherUserId, storylineId)).rejects.toBeInstanceOf(
      NotFoundError
    );
  });

  it('returns the timeline to the owner', async () => {
    await expect(timeline.listTimelineForUser(userId, storylineId)).resolves.not.toHaveLength(0);
  });

  it('refuses the timeline to anyone else', async () => {
    await expect(timeline.listTimelineForUser(otherUserId, storylineId)).rejects.toBeInstanceOf(
      NotFoundError
    );
  });
});

/**
 * One call that brings a session to a playable state.
 *
 * The ordering constraint — consequences before the next turn, because the turn
 * prompt reads the canon they write — used to be publishable only as three calls
 * in the right order. A client that skipped the middle one would generate every
 * later turn against stale canon, with no error anywhere and quality quietly
 * decaying. Here it is structural: the client cannot get it wrong because it
 * cannot express it.
 */
describe('advanceSession', () => {
  // These pin the order with the settle after the beat; `SETTLE_ALONGSIDE`
  // has its own suite (settle-alongside.integration.test.ts).
  beforeEach(() => {
    env.SETTLE_ALONGSIDE = 'off';
  });
  /** The player waits for the beat alone; what their choice changed comes after. */
  it('writes the beat first, then settles the choice just made', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);
    const before = fake.foregroundCalls.length;

    await advanceSession(userId, session.id, { generator: fake });

    expect(fake.foregroundCalls.slice(before).map((c) => c.promptName)).toStrictEqual([
      'turn.generate',
      'consequence.commit',
    ]);
    expect(await sessionReader.findTurnsOwedConsequences(db, session.id)).toStrictEqual([]);
  });

  it('hands that settling to `later`, so the response never waits for it', async () => {
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);
    const queued: Array<() => Promise<void>> = [];
    const before = fake.foregroundCalls.length;

    const next = await advanceSession(userId, session.id, {
      generator: fake,
      later: (work) => queued.push(work),
    });

    // Returned with the beat written and the consequences not yet started.
    expect(next.id).not.toBe(turn.id);
    expect(fake.foregroundCalls.slice(before).map((c) => c.promptName)).toStrictEqual([
      'turn.generate',
    ]);
    expect(queued).toHaveLength(1);
    const owed = await sessionReader.findTurnsOwedConsequences(db, session.id);
    expect(owed.map((t) => t.id)).toStrictEqual([turn.id]);

    await queued[0]();

    expect(await sessionReader.findTurnsOwedConsequences(db, session.id)).toStrictEqual([]);
  });

  /** Everything owed is settled after the beat, oldest first; none of it in the wait. */
  it('settles every owed choice after the beat, oldest first', async () => {
    const session = await freshSession();
    const first = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, first.id, first.choices[0].id);
    const second = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, second.id, second.choices[0].id);
    const owedBefore = await sessionReader.findTurnsOwedConsequences(db, session.id);
    expect(owedBefore.map((t) => t.id)).toStrictEqual([first.id, second.id]);
    const before = fake.foregroundCalls.length;

    await advanceSession(userId, session.id, { generator: fake });

    expect(fake.foregroundCalls.slice(before).map((c) => c.promptName)).toStrictEqual([
      'turn.generate',
      'consequence.commit',
      'consequence.commit',
    ]);
    expect(await sessionReader.findTurnsOwedConsequences(db, session.id)).toStrictEqual([]);
  });

  /**
   * Settled after the beat, a choice's consequences can still be writing when
   * the reader answers the next beat. Both write the session's playhead; before
   * both took the session's lock first, Postgres found a deadlock here.
   */
  it('lets the reader answer while the last choice is still settling', async () => {
    for (let round = 0; round < 4; round++) {
      const session = await freshSession();
      const first = await generateTurn(userId, session.id, { generator: fake });
      await commitChoice(userId, first.id, first.choices[0].id);
      const queued: Array<() => Promise<void>> = [];
      const next = await advanceSession(userId, session.id, {
        generator: fake,
        later: (work) => queued.push(work),
      });

      await Promise.all([queued[0](), commitChoice(userId, next.id, next.choices[0].id)]);

      const owed = await sessionReader.findTurnsOwedConsequences(db, session.id);
      expect(owed.map((t) => t.id)).toStrictEqual([next.id]);
    }
  });

  it('is safe to call twice — the second finds the work done', async () => {
    const session = await freshSession();
    await advanceSession(userId, session.id, { generator: fake });
    const callsAfterFirst = fake.foregroundCalls.length;

    const again = await advanceSession(userId, session.id, { generator: fake });

    expect(again).toBeTruthy();
    // No new generation: the open turn is returned as it stands.
    expect(fake.foregroundCalls.length).toBe(callsAfterFirst);
  });

  // A storyline can fail after a session has begun, and nothing else re-checks.
  it('refuses a session whose storyline is no longer ready', async () => {
    const session = await freshSession();
    await storylines.markFailed(userId, storylineId, 'went wrong');

    await expect(advanceSession(userId, session.id, { generator: fake })).rejects.toBeInstanceOf(
      StorylineNotReadyError
    );

    await storylines.markStatus(userId, storylineId, 'ready');
  });
});

/**
 * Story surfaces, end to end: what the model puts on the reader's phone is
 * validated against who they have met, stored apart from the turn, resolved to
 * names on the way out, and remembered by the prompts that come after.
 */
describe('surfaces', () => {
  async function castIds() {
    const cast = await db.query.characters.findMany({
      where: { storylineId },
      with: { person: true },
    });
    const id = (name: string) => cast.find((c) => c.person.name === name)!.id;
    return { blossom: id('Blossom'), maya: id('Maya') };
  }

  const phoneBeat = (notifications: TurnOutput['notifications']): TurnOutput => ({
    isEnding: false,
    headline: 'Maya just texted you at 1:47.',
    narrative: 'You read it with the sound off.',
    choices: [
      { label: 'Text back: "what is it"', description: null, reply: '  what is it ' },
      { label: 'Leave it', description: null, reply: null },
    ],
    surfaceKind: 'imessage_notifications',
    replyLater: 'none',
    blockedByCharacterId: null,
    clockTime: '1:47',
    dateLabel: 'Saturday, June 14',
    notifications,
  });

  /** Streamed, the reader sees the headline, then each text, then the narrative. */
  it('streams the headline, then each text, then the narrative, and saves the same beat', async () => {
    const { maya } = await castIds();
    fake.register(turnPrompt, () =>
      phoneBeat([
        { senderCharacterId: maya, text: 'i have to tell you something' },
        { senderCharacterId: maya, text: 'are you up' },
      ])
    );
    const session = await freshSession();
    const drafts: BeatDraft[] = [];

    const turn = await generateTurn(userId, session.id, {
      generator: fake,
      onDraft: (draft) => drafts.push(draft),
    });

    const texts = drafts.map((d) => d.surfaces.flatMap((s) => s.notifications.map((n) => n.text)));
    expect(drafts[0]).toMatchObject({ headline: 'Maya just texted you at 1:47.', narrative: null });
    expect(texts).toContainEqual(['i have to tell you something']);
    expect(texts.at(-1)).toStrictEqual(['i have to tell you something', 'are you up']);
    expect(drafts.at(-1)?.narrative).toBe('You read it with the sound off.');
    expect(drafts.at(-1)?.surfaces[0].notifications[0].sender.name).toBe('Maya');
    expect(turn.surfaces[0].notifications.map((n) => n.text)).toStrictEqual(texts.at(-1));
  });

  it('stores the headline and the texts, and serves them with the sender named', async () => {
    const { maya } = await castIds();
    fake.register(turnPrompt, () =>
      phoneBeat([
        { senderCharacterId: maya, text: 'i have to tell you something' },
        { senderCharacterId: maya, text: 'are you up' },
      ])
    );
    const session = await freshSession();

    const turn = await generateTurn(userId, session.id, { generator: fake });

    expect(turn.headline).toBe('Maya just texted you at 1:47.');
    expect(turn.narrativeContent).toBe('You read it with the sound off.');
    expect(turn.surfaces).toStrictEqual([
      {
        type: 'imessage_notifications',
        clockTime: '1:47',
        dateLabel: 'Saturday, June 14',
        notifications: [
          {
            sender: { id: expect.any(String), name: 'Maya', isSelf: false },
            text: 'i have to tell you something',
          },
          {
            sender: { id: expect.any(String), name: 'Maya', isSelf: false },
            text: 'are you up',
          },
        ],
      },
    ]);
    // The text a choice sends is kept, trimmed; an action sends none.
    expect(turn.choices.map((c) => c.reply)).toStrictEqual(['what is it', null]);
    // A resumed turn reads the same as a fresh one.
    expect(await sessionReader.getOpenTurn(db, session.id)).toStrictEqual(turn);
  });

  it('plays as text when every sender is someone the reader cannot get a text from', async () => {
    const { blossom } = await castIds();
    fake.register(turnPrompt, () =>
      phoneBeat([
        { senderCharacterId: blossom, text: 'a text from yourself' },
        { senderCharacterId: '00000000-0000-0000-0000-000000000000', text: 'from nobody' },
      ])
    );
    const session = await freshSession();

    const turn = await generateTurn(userId, session.id, { generator: fake });

    expect(turn.surfaces).toStrictEqual([]);
    expect(turn.headline).toBe('Maya just texted you at 1:47.');
    expect(turn.choices).toHaveLength(2);
  });

  it('remembers the texts in the next beat and in the consequences', async () => {
    const { maya } = await castIds();
    fake.register(turnPrompt, () => phoneBeat([{ senderCharacterId: maya, text: 'are you up' }]));
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);

    await generateConsequences(userId, turn.id, { generator: fake });
    expect(fake.foregroundCalls.at(-1)!.prompt).toContain('On your phone, Maya: "are you up"');

    await generateTurn(userId, session.id, { generator: fake });
    const next = fake.foregroundCalls.at(-1)!;
    expect(next.promptName).toBe('turn.generate');
    expect(next.prompt).toContain(
      '- Maya just texted you at 1:47. You read it with the sound off.'
    );
    expect(next.prompt).toContain('  On your phone, Maya: "are you up"');
  });

  /** With MORE_SURFACES: an email from someone met, remembered like the texts. */
  describe('an email', () => {
    const emailBeat = (from: string): TurnOutput => ({
      ...phoneBeat([]),
      headline: 'Maya wrote you an actual email.',
      surfaceKind: 'email',
      clockTime: null,
      dateLabel: null,
      emailFromCharacterId: from,
      emailFrom: null,
      emailTimeLabel: '1:31 am',
      emailSubject: 'about the key',
      emailBody: 'i kept it on purpose.',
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
    });

    beforeEach(() => {
      env.MORE_SURFACES = 'on';
    });
    afterAll(() => {
      env.MORE_SURFACES = 'admins';
    });

    it('is stored with its sender by id and remembered in the next beat and the consequences', async () => {
      const { maya } = await castIds();
      fake.register(turnMoreSurfacesPrompt, () => emailBeat(shortId(maya)));
      const session = await freshSession();

      const turn = await generateTurn(userId, session.id, { generator: fake, moreSurfaces: true });
      expect(turn.surfaces).toStrictEqual([
        {
          type: 'email',
          from: 'Maya',
          fromPerson: { id: expect.any(String), name: 'Maya', isSelf: false },
          timeLabel: '1:31 am',
          subject: 'about the key',
          body: 'i kept it on purpose.',
        },
      ]);
      const [row] = await db.select().from(turnSurfaces).where(eq(turnSurfaces.turnId, turn.id));
      expect(row.payload).toMatchObject({ fromCharacterId: maya, fromName: null });

      await commitChoice(userId, turn.id, turn.choices[0].id);
      await generateConsequences(userId, turn.id, { generator: fake });
      const line = 'In your inbox, from Maya, "about the key": i kept it on purpose.';
      expect(fake.foregroundCalls.at(-1)!.prompt).toContain(line);

      await generateTurn(userId, session.id, { generator: fake, moreSurfaces: true });
      expect(fake.foregroundCalls.at(-1)!.promptName).toBe('turn.generate.more_surfaces');
      expect(fake.foregroundCalls.at(-1)!.prompt).toContain(`  ${line}`);
    });

    // The one thing the model may not invent is a person: an email from
    // someone the reader hasn't met is not shown, and the beat plays as text.
    it('plays as text when it is from someone the reader has not met, or from themselves', async () => {
      const { blossom } = await castIds();
      for (const from of ['00000000-0000-0000-0000-000000000000', shortId(blossom), 'Theo']) {
        fake.register(turnMoreSurfacesPrompt, () => ({ ...emailBeat(from), emailFrom: 'Theo' }));
        const session = await freshSession();
        const turn = await generateTurn(userId, session.id, {
          generator: fake,
          moreSurfaces: true,
        });
        expect(turn.surfaces).toStrictEqual([]);
        expect(turn.choices).toHaveLength(2);
        await db.delete(storylineSessions).where(eq(storylineSessions.id, session.id));
      }
    });

    // Every other caller (the reply sweep, the next story's first beat) leaves
    // `moreSurfaces` unset, and gets the usual writer.
    it('is never offered to a caller that does not say the app can show it', async () => {
      const session = await freshSession();
      await generateTurn(userId, session.id, { generator: fake });
      expect(fake.foregroundCalls.at(-1)!.promptName).toBe('turn.generate');
    });
  });

  it('skips a stored surface this build cannot read, and keeps the turn', async () => {
    const { maya } = await castIds();
    fake.register(turnPrompt, () => phoneBeat([{ senderCharacterId: maya, text: 'are you up' }]));
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });

    await db.insert(turnSurfaces).values([
      { turnId: turn.id, position: 1, type: 'boarding_pass', version: 1, payload: { gate: 'B12' } },
      { turnId: turn.id, position: 2, type: 'imessage_notifications', version: 1, payload: {} },
    ]);

    const read = await sessionReader.getTurn(db, turn.id);
    expect(read!.surfaces).toStrictEqual(turn.surfaces);
  });

  it('goes with its turn when the session is deleted', async () => {
    const { maya } = await castIds();
    fake.register(turnPrompt, () => phoneBeat([{ senderCharacterId: maya, text: 'are you up' }]));
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });

    await db.delete(storylineSessions).where(eq(storylineSessions.id, session.id));

    expect(await db.query.turnSurfaces.findMany({ where: { turnId: turn.id } })).toStrictEqual([]);
  });
});

describe('the ending page', () => {
  beforeEach(async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 6 })
      .where(eq(storylinesTable.id, storylineId));
  });
  afterAll(async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 20 })
      .where(eq(storylinesTable.id, storylineId));
  });

  async function endedSession() {
    const session = await freshSession();
    const first = await advanceSession(userId, session.id, { generator: fake });
    await commitChoice(userId, first.id, first.choices[0].id);
    await advanceSession(userId, session.id, { generator: fake });
    return { session, first };
  }

  it('is written once, from the playthrough alone', async () => {
    const { session } = await endedSession();

    const ending = await writeEnding(userId, session.id, { generator: fake });
    const again = await writeEnding(userId, session.id, { generator: fake });

    expect(ending?.title).toBe('the long way home');
    expect(again).toEqual(ending);
    const calls = fake.foregroundCalls.filter((c) => c.promptName === 'ending.summarise');
    expect(calls).toHaveLength(1);
    // Neither the storyline's timeline nor its arc summary reaches the prompt:
    // only the beats the reader lived.
    expect(calls[0].prompt).not.toContain('Where things stood');
    expect(calls[0].prompt).not.toContain('They had not spoken in three weeks.');
  });

  it('keeps only key choices the reader actually made', async () => {
    const { session, first } = await endedSession();

    const ending = await writeEnding(userId, session.id, { generator: fake });

    expect(ending?.keyChoices).toEqual([
      { turnId: first.id, label: `you chose to ${first.choices[0].label.toLowerCase()}` },
    ]);
    expect(ending?.peopleMet).toContain('Maya');
  });

  it('writes nothing for a story that is still going', async () => {
    const session = await freshSession();
    await advanceSession(userId, session.id, { generator: fake });

    expect(await writeEnding(userId, session.id, { generator: fake })).toBeNull();
    expect(fake.foregroundCalls.some((c) => c.promptName === 'ending.summarise')).toBe(false);
  });
});

describe('a provider failure', () => {
  const failing = (status: number | undefined) =>
    Object.assign(new GenerationFailedError('Generation failed for "turn.generate"'), {
      cause:
        status === undefined
          ? new Error('socket hang up')
          : { name: 'AI_APICallError', statusCode: status },
    });

  it('is tried once more when it might not happen twice, and the beat is written', async () => {
    let calls = 0;
    fake.register(turnPrompt, (): TurnOutput => {
      calls += 1;
      if (calls === 1) throw failing(503);
      return {
        isEnding: false,
        headline: 'Maya has gone quiet.',
        narrative: 'You wait.',
        choices: [
          { label: 'Text her', description: null, reply: 'you ok?' },
          { label: 'Leave it', description: null, reply: null },
        ],
        surfaceKind: 'none',
        replyLater: 'none',
        blockedByCharacterId: null,
        clockTime: null,
        dateLabel: null,
        notifications: [],
      };
    });
    const session = await freshSession();

    const turn = await generateTurn(userId, session.id, { generator: fake });

    expect(turn.choices.length).toBeGreaterThanOrEqual(2);
    expect(calls).toBe(2);
  });

  it('is not tried again after a 4xx, which would fail the same way', async () => {
    let calls = 0;
    fake.register(turnPrompt, () => {
      calls += 1;
      throw failing(400);
    });
    const session = await freshSession();

    await expect(generateTurn(userId, session.id, { generator: fake })).rejects.toBeInstanceOf(
      GenerationFailedError
    );
    expect(calls).toBe(1);
  });
});

/**
 * The first story (the one written from the 1:47 am opening) ends exactly on
 * its target, 10 or 5, and counts down to it over the five beats before. The
 * fake ends as soon as it may, so any beat before the target that could end
 * would.
 */
describe('the first story', () => {
  beforeEach(async () => {
    await db
      .update(storylinesTable)
      .set({ openingId: 'are_you_up', targetBeats: 10 })
      .where(eq(storylinesTable.id, storylineId));
  });
  afterAll(async () => {
    await db
      .update(storylinesTable)
      .set({ openingId: null, targetBeats: 20 })
      .where(eq(storylinesTable.id, storylineId));
  });

  it('ends on beat 10, building to it from beat 5', async () => {
    const session = await freshSession();
    const beats = [];
    for (let beat = 1; beat <= 10; beat++) {
      const turn = await advanceSession(userId, session.id, { generator: fake });
      beats.push(turn);
      if (turn.isEnding) break;
      await commitChoice(userId, turn.id, turn.choices[0].id);
    }

    expect(beats.map((turn) => turn.isEnding)).toStrictEqual([
      ...Array<boolean>(9).fill(false),
      true,
    ]);
    const asks = fake.foregroundCalls
      .filter((c) => c.promptName === 'turn.generate')
      .map((c) => c.prompt);
    expect(asks[3]).not.toContain('beats after this one');
    expect(asks[4]).toContain('The story ends 5 beats after this one');
    expect(asks[8]).toContain('The next beat is the last one');
    expect(asks[9]).toContain('It must end now.');
  });

  it('at 5 beats, ends on beat 5 and says which arm it was', async () => {
    await db
      .update(storylinesTable)
      .set({ targetBeats: 5 })
      .where(eq(storylinesTable.id, storylineId));
    const session = await freshSession();
    const beats = [];
    for (let beat = 1; beat <= 5; beat++) {
      const turn = await advanceSession(userId, session.id, { generator: fake });
      beats.push(turn);
      if (turn.isEnding) break;
      await commitChoice(userId, turn.id, turn.choices[0].id);
    }
    expect(beats.map((turn) => turn.isEnding)).toStrictEqual([false, false, false, false, true]);
  });

  it('leaves every other story to its own window', async () => {
    await db
      .update(storylinesTable)
      .set({ openingId: null, targetBeats: 20 })
      .where(eq(storylinesTable.id, storylineId));
    const session = await freshSession();
    for (let beat = 1; beat <= 10; beat++) {
      const turn = await advanceSession(userId, session.id, { generator: fake });
      expect(turn.isEnding).toBe(false);
      await commitChoice(userId, turn.id, turn.choices[0].id);
    }
  });
});

describe("the reader's pronouns", () => {
  async function setSelfPronouns(pronouns: 'he' | 'she' | 'they' | null) {
    await db
      .update(personsTable)
      .set({ pronouns })
      .where(and(eq(personsTable.userId, userId), eq(personsTable.isSelf, true)));
  }

  afterEach(() => setSelfPronouns(null));

  it("reach the beat writer and the consequence step from the self person's", async () => {
    await setSelfPronouns('he');
    const session = await freshSession();
    const turn = await generateTurn(userId, session.id, { generator: fake });
    await commitChoice(userId, turn.id, turn.choices[0].id);
    await generateConsequences(userId, turn.id, { generator: fake });

    const he = `## The reader\n${renderReader('he')[1]}\n`;
    const beat = fake.foregroundCalls.find((c) => c.promptName.startsWith('turn.'))!;
    expect(beat.prompt).toContain(he);
    expect(beat.system).not.toContain(renderReader('he')[1]);
    const consequence = fake.foregroundCalls.find((c) => c.promptName.startsWith('consequence.'))!;
    expect(consequence.prompt).toContain(he);
  });

  it('say the gender is not known when the self person has none', async () => {
    const session = await freshSession();
    await generateTurn(userId, session.id, { generator: fake });
    const beat = fake.foregroundCalls.find((c) => c.promptName.startsWith('turn.'))!;
    expect(beat.prompt).toContain(`## The reader\n${renderReader(null)[1]}\n`);
  });
});

describe('the cast, as the prompts list it', () => {
  it('is the reader first, then by role, when cast, and name, every time', async () => {
    const extra = await storylines.createStoryline(userId, {
      title: 'Cast order',
      sourceSurface: 'imessage',
    });
    const self = await persons.getOrCreateSelfPerson(userId, 'Blossom');
    const made = await Promise.all(
      ['Zed', 'Ana', 'Rival', 'Bo', 'Al'].map((name) => persons.createPerson(userId, { name }))
    );
    const [zed, ana, rival, bo, al] = made;
    // When each was cast, set outright a second apart rather than left to the
    // clock: Ana before Zed, and Bo and Al together, so their names decide.
    const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
    const cast = async (personId: string, seconds: number, role?: 'antagonist' | 'protagonist') => {
      const character = await storylines.castCharacter(userId, extra.id, personId, { role });
      await db
        .update(charactersTable)
        .set({ createdAt: at(seconds) })
        .where(eq(charactersTable.id, character.id));
    };
    await cast(zed.id, 2);
    await cast(bo.id, 3);
    await cast(rival.id, 4, 'antagonist');
    await cast(ana.id, 1);
    await cast(al.id, 3);
    await cast(self.id, 5, 'protagonist');
    try {
      const names = async () =>
        (await assembleStorylineContext(userId, extra.id)).characters.map((c) => c.name);
      expect(await names()).toEqual(['Blossom', 'Rival', 'Ana', 'Zed', 'Al', 'Bo']);
      for (let i = 0; i < 3; i += 1) {
        expect(await names()).toEqual(['Blossom', 'Rival', 'Ana', 'Zed', 'Al', 'Bo']);
      }
    } finally {
      await db.delete(storylinesTable).where(eq(storylinesTable.id, extra.id));
      await db.delete(personsTable).where(
        inArray(
          personsTable.id,
          made.map((p) => p.id)
        )
      );
    }
  });
});
