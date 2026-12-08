import { describe, expect, it } from 'vitest';
import {
  chooseTeaser,
  cleanTeaser,
  daysShelvedBucket,
  MAX_SHELVED,
  nextInOrder,
  resumable,
  resumeTeaser,
  shelfOverflow,
  GENERIC_TEASER,
  DRIFT_PICK_EVERY,
  driftPickedRecently,
  hurt,
  onlyDrift,
  pickNext,
  PICK_REASONS,
  rankDeck,
  reasonCode,
  storytellerCovers,
  TEASER_MAX_CHARS,
  type CastMember,
  type DeckStory,
  type StorytellerState,
} from './storyteller';
import type { StoryTemplate } from '@/lib/pool/template';
import { SEED_CARDS, SEED_STORIES } from '@/lib/pool/seeds';
import { nextPickReasonEnum } from '@/db/schema/tables/storylineSessions';

const IVO = 'person-ivo';
const NESSA = 'person-nessa';
const LAST = 'storyline-last';

/** Someone in the main cast, at their baseline and never moved, unless said otherwise. */
function member(over: Partial<CastMember> & { personId: string }): CastMember {
  return {
    kind: 'friend',
    standing: null,
    baseline: { closeness: 60, trust: 60, tension: 20 },
    changes: [],
    ...over,
  };
}

/** Ivo, the player's ex: further apart over the last story, and tense. */
const hurtIvo = member({
  personId: IVO,
  kind: 'ex',
  baseline: { closeness: 30, trust: 30, tension: 55 },
  standing: { closeness: 14, trust: 25, tension: 70 },
  changes: [
    {
      storylineId: LAST,
      closenessDelta: -6,
      trustDelta: -3,
      tensionDelta: 8,
      closenessAfter: 14,
    },
    {
      storylineId: LAST,
      closenessDelta: -4,
      trustDelta: -2,
      tensionDelta: 7,
      closenessAfter: 20,
    },
  ],
});

const fineNessa = member({
  personId: NESSA,
  kind: 'best_friend',
  baseline: { closeness: 75, trust: 70, tension: 20 },
  standing: { closeness: 80, trust: 75, tension: 15 },
  changes: [
    { storylineId: LAST, closenessDelta: 5, trustDelta: 5, tensionDelta: -5, closenessAfter: 80 },
  ],
});

function story(templateId: string, over: Partial<DeckStory> = {}): DeckStory {
  return { templateId, origin: 'seed', weight: null, kinds: ['friend'], ...over };
}

function state(over: Partial<StorytellerState> = {}): StorytellerState {
  return {
    own: null,
    last: { storylineId: LAST, weight: null, personIds: [], repairedPersonId: null },
    mainCast: [],
    recasts: true,
    deck: [],
    ...over,
  };
}

describe('storytellerCovers', () => {
  it('follows the switch, and needs life state to cover the player too', () => {
    expect(storytellerCovers({ rollout: 'off', lifeState: true, isAdmin: true })).toBe(false);
    expect(storytellerCovers({ rollout: 'on', lifeState: true, isAdmin: false })).toBe(true);
    expect(storytellerCovers({ rollout: 'admins', lifeState: true, isAdmin: true })).toBe(true);
    expect(storytellerCovers({ rollout: 'admins', lifeState: true, isAdmin: false })).toBe(false);
    // No standings to read: today's selection.
    expect(storytellerCovers({ rollout: 'on', lifeState: false, isAdmin: true })).toBe(false);
  });
});

describe('hurt', () => {
  it('is nothing for someone who never moved', () => {
    expect(hurt(member({ personId: NESSA }), LAST).signals).toEqual([]);
  });

  it('reads a closeness drop, "further" moves, high tension and a bad ending', () => {
    expect(hurt(hurtIvo, LAST).signals.sort()).toEqual(
      ['drop', 'ended_badly', 'further', 'tension'].sort()
    );
  });

  it('counts the drop from their best, not their baseline', () => {
    const rose = member({
      personId: NESSA,
      baseline: { closeness: 40, trust: 50, tension: 20 },
      standing: { closeness: 45, trust: 50, tension: 20 },
      changes: [
        {
          storylineId: 'x',
          closenessDelta: -10,
          trustDelta: 0,
          tensionDelta: 0,
          closenessAfter: 45,
        },
        {
          storylineId: 'y',
          closenessDelta: 10,
          trustDelta: 0,
          tensionDelta: 0,
          closenessAfter: 55,
        },
        {
          storylineId: 'y',
          closenessDelta: 10,
          trustDelta: 0,
          tensionDelta: 0,
          closenessAfter: 45,
        },
      ],
    });
    expect(hurt(rose, LAST).signals).toEqual([]);
    const fell = { ...rose, standing: { closeness: 35, trust: 50, tension: 20 } };
    expect(hurt(fell, LAST).signals).toContain('drop');
  });

  it('is nothing for someone who is doing well', () => {
    expect(hurt(fineNessa, LAST).signals).toEqual([]);
  });
});

describe('pickNext', () => {
  it("puts the player's ChatGPT story first, whatever else is in the deck", () => {
    const pick = pickNext(
      state({
        own: { templateId: 'mine', origin: 'chatgpt' },
        mainCast: [hurtIvo],
        deck: [story('ex-story', { kinds: ['ex'] })],
      })
    );
    expect(pick).toEqual({
      templateId: 'mine',
      reason: 'chatgpt',
      focusPersonId: null,
      avoidPersonIds: [],
    });
  });

  it('puts a story for two first too', () => {
    expect(
      pickNext(state({ own: { templateId: 'ours', origin: 'duet' }, deck: [story('a')] }))?.reason
    ).toBe('duet');
  });

  it('gives someone hurt a story where they matter, over the usual order', () => {
    const pick = pickNext(
      state({
        mainCast: [fineNessa, hurtIvo],
        deck: [
          story('first-in-order', { kinds: ['best_friend'] }),
          story('with-an-ex', { kinds: ['friend', 'ex'] }),
        ],
      })
    );
    expect(pick).toMatchObject({ templateId: 'with-an-ex', reason: 'repair', focusPersonId: IVO });
  });

  it('never repairs without recasting: nobody of theirs could be in it', () => {
    const pick = pickNext(
      state({
        recasts: false,
        mainCast: [hurtIvo],
        deck: [story('first'), story('with-an-ex', { kinds: ['ex'] })],
      })
    );
    expect(pick).toMatchObject({ templateId: 'first', reason: 'deck', focusPersonId: null });
  });

  it('never repairs the same person twice in a row', () => {
    const pick = pickNext(
      state({
        last: { storylineId: LAST, weight: null, personIds: [IVO], repairedPersonId: IVO },
        mainCast: [hurtIvo],
        deck: [story('first'), story('with-an-ex', { kinds: ['ex'] })],
      })
    );
    expect(pick?.reason).not.toBe('repair');
  });

  it('repairs the next most hurt when nothing fits the most hurt', () => {
    const drifting = member({
      personId: NESSA,
      kind: 'best_friend',
      baseline: { closeness: 75, trust: 70, tension: 20 },
      standing: { closeness: 55, trust: 70, tension: 20 },
    });
    const pick = pickNext(
      state({
        mainCast: [hurtIvo, drifting],
        deck: [story('first'), story('with-a-best-friend', { kinds: ['best_friend'] })],
      })
    );
    expect(pick).toMatchObject({ templateId: 'with-a-best-friend', focusPersonId: NESSA });
  });

  it("doesn't invent anyone when nobody fits: the usual story, its own people", () => {
    const pick = pickNext(state({ mainCast: [hurtIvo], deck: [story('a'), story('b')] }));
    expect(pick).toMatchObject({ templateId: 'a', reason: 'deck', focusPersonId: null });
  });

  it('follows a heavy story with a lighter one', () => {
    const pick = pickNext(
      state({
        last: { storylineId: LAST, weight: 'heavy', personIds: [], repairedPersonId: null },
        deck: [
          story('heavy', { weight: 'heavy' }),
          story('twist', { weight: 'twist' }),
          story('light', { weight: 'light' }),
        ],
      })
    );
    expect(pick).toMatchObject({ templateId: 'light', reason: 'relief' });
  });

  it('follows a light story with a twist', () => {
    const pick = pickNext(
      state({
        last: { storylineId: LAST, weight: 'light', personIds: [], repairedPersonId: null },
        deck: [story('light', { weight: 'light' }), story('twist', { weight: 'twist' })],
      })
    );
    expect(pick).toMatchObject({ templateId: 'twist', reason: 'twist' });
  });

  it('weighs tone before origin, and origin before fit', () => {
    const ranked = rankDeck(
      state({
        last: { storylineId: LAST, weight: 'heavy', personIds: [], repairedPersonId: null },
        mainCast: [fineNessa],
        deck: [
          story('seed-heavy-fits', { weight: 'heavy', kinds: ['best_friend'] }),
          story('seed-light', { weight: 'light' }),
          story('seed-light-fits', { weight: 'light', kinds: ['best_friend'] }),
          story('reborn-light', { weight: 'light', origin: 'reborn' }),
        ],
      })
    ).map((p) => p.templateId);
    expect(ranked).toEqual(['reborn-light', 'seed-light-fits', 'seed-light', 'seed-heavy-fits']);
  });

  it('never puts the same person through two crises in a row', () => {
    // Only heavy stories left, after a heavy one with Ivo in it: one goes
    // ahead, but Ivo can't be cast in it.
    const pick = pickNext(
      state({
        last: { storylineId: LAST, weight: 'heavy', personIds: [IVO], repairedPersonId: null },
        mainCast: [hurtIvo],
        deck: [story('heavy-with-an-ex', { weight: 'heavy', kinds: ['ex'] })],
      })
    );
    expect(pick).toMatchObject({ templateId: 'heavy-with-an-ex', focusPersonId: null });
    expect(pick?.avoidPersonIds).toEqual([IVO]);
  });

  it('repairs after a crisis only with something lighter', () => {
    const last = {
      storylineId: LAST,
      weight: 'heavy' as const,
      personIds: [IVO],
      repairedPersonId: null,
    };
    const heavyOnly = pickNext(
      state({
        last,
        mainCast: [hurtIvo],
        deck: [
          story('heavy-ex', { weight: 'heavy', kinds: ['ex'] }),
          story('unknown-ex', { kinds: ['ex'] }),
          story('light-other', { weight: 'light' }),
        ],
      })
    );
    expect(heavyOnly).toMatchObject({ templateId: 'light-other', reason: 'relief' });

    const withLight = pickNext(
      state({
        last,
        mainCast: [hurtIvo],
        deck: [
          story('heavy-ex', { weight: 'heavy', kinds: ['ex'] }),
          story('twist-ex', { weight: 'twist', kinds: ['ex'] }),
        ],
      })
    );
    expect(withLight).toMatchObject({
      templateId: 'twist-ex',
      reason: 'repair',
      focusPersonId: IVO,
    });
    expect(withLight?.avoidPersonIds).toEqual([]);
  });

  it('keeps the people of a crisis out of an unknown story after it', () => {
    const pick = pickNext(
      state({
        last: {
          storylineId: LAST,
          weight: 'heavy',
          personIds: [IVO, NESSA],
          repairedPersonId: null,
        },
        deck: [story('unknown')],
      })
    );
    expect(pick?.avoidPersonIds).toEqual([IVO, NESSA]);
  });

  it('falls back on a thin deck: unknown weights, one story, or none', () => {
    expect(pickNext(state({ deck: [] }))).toBeNull();
    expect(pickNext(state({ deck: [story('only')] }))).toMatchObject({
      templateId: 'only',
      reason: 'deck',
    });
    // A light story after a light one, when it's all there is.
    expect(
      pickNext(
        state({
          last: { storylineId: LAST, weight: 'light', personIds: [], repairedPersonId: null },
          deck: [story('light', { weight: 'light' })],
        })
      )
    ).toMatchObject({ templateId: 'light', reason: 'deck' });
  });

  it('says fit when the main cast fits and nothing else decided it', () => {
    const pick = pickNext(
      state({ mainCast: [fineNessa], deck: [story('a'), story('b', { kinds: ['best_friend'] })] })
    );
    expect(pick).toMatchObject({ templateId: 'b', reason: 'fit' });
  });

  it('keeps the deck order otherwise', () => {
    expect(
      rankDeck(state({ deck: [story('a'), story('b'), story('c')] })).map((p) => p.templateId)
    ).toEqual(['a', 'b', 'c']);
  });
});

describe("the player's life (unit 7)", () => {
  // Neither is hurt (no repair arc): Rae is further off than Nessa.
  const driftingNessa = member({
    personId: NESSA,
    kind: 'best_friend',
    baseline: { closeness: 60, trust: 70, tension: 20 },
    standing: { closeness: 50, trust: 60, tension: 25 },
  });
  const RAE = 'person-rae';
  const rae = member({
    personId: RAE,
    kind: 'sister',
    baseline: { closeness: 45, trust: 60, tension: 20 },
    standing: { closeness: 40, trust: 60, tension: 20 },
  });
  const lonely = { reconnect: true, lowMood: false };
  const low = { reconnect: false, lowMood: true };

  it('at low social standing, picks a story where someone of theirs reaches out', () => {
    const pick = pickNext(
      state({
        life: lonely,
        last: { storylineId: LAST, weight: null, personIds: [RAE], repairedPersonId: null },
        mainCast: [driftingNessa, rae],
        deck: [
          story('plain'),
          story('sisters', { kinds: ['sister'] }),
          story('besties', { kinds: ['best_friend'] }),
        ],
      })
    );
    // Rae was just in the last story: Nessa is who they haven't seen.
    expect(pick).toMatchObject({
      templateId: 'besties',
      reason: 'reconnect',
      focusPersonId: NESSA,
    });
    expect(reasonCode(pick!)).toBe(`reconnect:${NESSA}`);
  });

  it('reaches for the furthest off when nobody was in the last story', () => {
    const pick = pickNext(
      state({
        life: lonely,
        mainCast: [driftingNessa, rae],
        deck: [
          story('besties', { kinds: ['best_friend'] }),
          story('sisters', { kinds: ['sister'] }),
        ],
      })
    );
    expect(pick).toMatchObject({ templateId: 'sisters', reason: 'reconnect', focusPersonId: RAE });
  });

  it('ranks a reconnect after their own story and a repair arc, before relief', () => {
    expect(
      pickNext(
        state({
          life: lonely,
          own: { templateId: 'mine', origin: 'chatgpt' },
          mainCast: [driftingNessa],
          deck: [story('besties', { kinds: ['best_friend'] })],
        })
      )
    ).toMatchObject({ templateId: 'mine', reason: 'chatgpt' });

    const ranked = rankDeck(
      state({
        life: lonely,
        last: { storylineId: LAST, weight: 'heavy', personIds: [], repairedPersonId: null },
        mainCast: [hurtIvo, driftingNessa],
        deck: [
          story('light', { weight: 'light' }),
          story('besties', { weight: 'heavy', kinds: ['best_friend'] }),
          story('exes', { weight: 'light', kinds: ['ex'] }),
        ],
      })
    ).map((p) => [p.templateId, p.reason]);
    expect(ranked).toEqual([
      ['exes', 'repair'],
      ['besties', 'reconnect'],
      ['light', 'relief'],
    ]);
  });

  it('never reconnects without recasting, or with nobody of theirs to fit', () => {
    const deck = [story('besties', { kinds: ['best_friend'] })];
    expect(
      pickNext(state({ life: lonely, recasts: false, mainCast: [driftingNessa], deck }))
    ).toMatchObject({ reason: 'deck', focusPersonId: null });
    expect(
      pickNext(state({ life: lonely, mainCast: [driftingNessa], deck: [story('plain')] }))
    ).toMatchObject({ reason: 'deck', focusPersonId: null });
  });

  it('at low mood, prefers a light story next, as after a heavy one', () => {
    const deck = [
      story('heavy', { weight: 'heavy' }),
      story('twist', { weight: 'twist' }),
      story('light', { weight: 'light' }),
    ];
    expect(pickNext(state({ life: low, deck }))).toMatchObject({
      templateId: 'light',
      reason: 'relief',
    });
    // Even after a light story, when a twist would otherwise come next.
    expect(
      pickNext(
        state({
          life: low,
          last: { storylineId: LAST, weight: 'light', personIds: [], repairedPersonId: null },
          deck,
        })
      )
    ).toMatchObject({ templateId: 'light', reason: 'relief' });
    // Low mood alone keeps nobody out: that's for after a crisis.
    expect(
      pickNext(
        state({
          life: low,
          last: { storylineId: LAST, weight: 'light', personIds: [IVO], repairedPersonId: null },
          deck: [story('heavy', { weight: 'heavy' })],
        })
      )
    ).toMatchObject({ templateId: 'heavy', avoidPersonIds: [] });
  });

  it("without life stats (the switches off), exactly today's pick", () => {
    const cases: Partial<StorytellerState>[] = [
      {
        mainCast: [driftingNessa],
        deck: [story('plain'), story('besties', { kinds: ['best_friend'] })],
      },
      {
        last: { storylineId: LAST, weight: 'light', personIds: [], repairedPersonId: null },
        deck: [story('light', { weight: 'light' }), story('twist', { weight: 'twist' })],
      },
    ];
    for (const over of cases) {
      const today = rankDeck(state(over));
      expect(rankDeck(state({ ...over, life: null }))).toEqual(today);
      expect(rankDeck(state({ ...over, life: { reconnect: false, lowMood: false } }))).toEqual(
        today
      );
    }
    expect(rankDeck(state(cases[0]))[0]).toMatchObject({ templateId: 'besties', reason: 'fit' });
    expect(rankDeck(state(cases[1]))[0]).toMatchObject({ templateId: 'twist', reason: 'twist' });
  });
});

describe('drift (stage 2, unit 1)', () => {
  /** Maya, the player's best friend: fine as the last choice left her, but unseen a while. */
  const driftingMaya = (points: number, daysUnseen: number) =>
    member({
      personId: 'person-maya',
      kind: 'best_friend',
      baseline: { closeness: 75, trust: 70, tension: 20 },
      // Already drifted by `points` from the 78 a choice left her at.
      standing: { closeness: 78 - points, trust: 70, tension: 20 },
      changes: [
        {
          storylineId: 'older',
          closenessDelta: 3,
          trustDelta: 0,
          tensionDelta: 0,
          closenessAfter: 78,
        },
      ],
      drift: { points, daysUnseen },
    });

  it('reads someone drifted and long unseen as drifting', () => {
    expect(hurt(driftingMaya(5, 8), LAST).signals).toEqual(['drifting']);
    // Not yet: too little drift, or not long enough.
    expect(hurt(driftingMaya(4, 8), LAST).signals).toEqual([]);
    expect(hurt(driftingMaya(5, 6), LAST).signals).toEqual([]);
  });

  it('counts drift in the drop from their best', () => {
    expect(hurt(driftingMaya(15, 18), LAST).signals.sort()).toEqual(['drifting', 'drop']);
  });

  it('tells a drift-only hurt from a real one', () => {
    expect(onlyDrift(driftingMaya(6, 9), LAST)).toBe(true);
    expect(onlyDrift(driftingMaya(0, 1), LAST)).toBe(false);
    // Hurt by choices as well as drifting: a repair.
    expect(onlyDrift({ ...hurtIvo, drift: { points: 6, daysUnseen: 9 } }, LAST)).toBe(false);
  });

  it('still counts drift once it is written down: a drop that is only drift stays a drift pick', () => {
    // Back in a story, 15 points of drift written down, nothing else wrong.
    const written = member({
      personId: 'person-maya',
      kind: 'best_friend',
      baseline: { closeness: 75, trust: 70, tension: 20 },
      standing: { closeness: 63, trust: 70, tension: 20 },
      changes: [
        {
          storylineId: 'older',
          closenessDelta: 3,
          trustDelta: 0,
          tensionDelta: 0,
          closenessAfter: 78,
        },
      ],
      drift: { points: 0, daysUnseen: 0, written: 15 },
    });
    expect(hurt(written, LAST).signals).toEqual(['drop']);
    expect(onlyDrift(written, LAST)).toBe(true);
    const deck = [story('with-a-best-friend', { kinds: ['best_friend'] })];
    expect(pickNext(state({ mainCast: [written], deck }))?.reason).toBe('drift');
    expect(pickNext(state({ mainCast: [written], deck, recentPicks: ['drift'] }))?.reason).not.toBe(
      'drift'
    );
  });

  it('picks a story where a drifting person reaches out, as a drift pick', () => {
    const pick = pickNext(
      state({
        mainCast: [fineNessa, driftingMaya(6, 9)],
        deck: [story('first-in-order'), story('with-a-best-friend', { kinds: ['best_friend'] })],
      })
    );
    expect(pick).toMatchObject({
      templateId: 'with-a-best-friend',
      reason: 'drift',
      focusPersonId: 'person-maya',
    });
  });

  it('still repairs someone hurt before someone only drifting', () => {
    const pick = pickNext(
      state({
        mainCast: [driftingMaya(6, 9), hurtIvo],
        deck: [
          story('with-a-best-friend', { kinds: ['best_friend'] }),
          story('with-an-ex', { kinds: ['ex'] }),
        ],
      })
    );
    expect(pick).toMatchObject({ reason: 'repair', focusPersonId: IVO });
  });

  it(`picks for drift at most once in ${DRIFT_PICK_EVERY} stories`, () => {
    const deck = [story('first-in-order'), story('with-a-best-friend', { kinds: ['best_friend'] })];
    const mainCast = [driftingMaya(6, 9)];
    expect(pickNext(state({ mainCast, deck, recentPicks: ['drift'] }))?.reason).not.toBe('drift');
    expect(pickNext(state({ mainCast, deck, recentPicks: ['deck', 'drift'] }))?.reason).not.toBe(
      'drift'
    );
    expect(pickNext(state({ mainCast, deck, recentPicks: ['deck', 'fit', 'drift'] }))?.reason).toBe(
      'drift'
    );
    // A real repair isn't capped.
    expect(
      pickNext(
        state({
          mainCast: [hurtIvo],
          deck: [story('with-an-ex', { kinds: ['ex'] })],
          recentPicks: ['drift'],
        })
      )?.reason
    ).toBe('repair');
    expect(driftPickedRecently([])).toBe(false);
    expect(driftPickedRecently([null, 'drift'])).toBe(true);
  });

  it('never picks for drift for the person the last story was for', () => {
    const pick = pickNext(
      state({
        last: { storylineId: LAST, weight: null, personIds: [], repairedPersonId: 'person-maya' },
        mainCast: [driftingMaya(6, 9)],
        deck: [story('with-a-best-friend', { kinds: ['best_friend'] })],
      })
    );
    expect(pick?.reason).not.toBe('drift');
  });

  it('logs a drift pick with the person, ids only', () => {
    expect(
      reasonCode({ templateId: 't', reason: 'drift', focusPersonId: IVO, avoidPersonIds: [] })
    ).toBe(`drift:${IVO}`);
  });
});

describe('PICK_REASONS', () => {
  it('matches the next_pick_reason enum, in order', () => {
    expect([...PICK_REASONS]).toEqual(nextPickReasonEnum.enumValues);
  });
});

describe('reasonCode', () => {
  it('is the reason, with the person for a repair: ids only', () => {
    expect(
      reasonCode({ templateId: 't', reason: 'repair', focusPersonId: IVO, avoidPersonIds: [] })
    ).toBe(`repair:${IVO}`);
    expect(
      reasonCode({ templateId: 't', reason: 'relief', focusPersonId: null, avoidPersonIds: [] })
    ).toBe('relief');
  });
});

describe('cleanTeaser', () => {
  it('keeps one short lowercase line', () => {
    expect(cleanTeaser('  Ivo hasn’t forgotten\nthe wedding.  ', [])).toBe(
      'ivo hasn’t forgotten the wedding.'
    );
  });

  it("drops a line that names someone the player hasn't met", () => {
    expect(cleanTeaser('ivo and jayden are back.', ['Jayden'])).toBeNull();
    expect(cleanTeaser("jayden's hoodie is back.", ['Jayden Cole'])).toBeNull();
  });

  it('allows a word that is also what someone is', () => {
    expect(cleanTeaser('your mom found out.', ['Mom'])).toBe('your mom found out.');
  });

  it('drops an empty or overlong line', () => {
    expect(cleanTeaser('   ', [])).toBeNull();
    expect(cleanTeaser(null, [])).toBeNull();
    expect(cleanTeaser('a'.repeat(TEASER_MAX_CHARS + 1), [])).toBeNull();
  });
});

describe('chooseTeaser', () => {
  const content = {
    hook: 'your ex soft-launched someone new. you know that hoodie.',
    cast: [{ name: 'Jayden' }, { name: 'Priya' }],
  } as unknown as StoryTemplate;

  it("prefers the recast's line, then the story's own, then the hook", () => {
    expect(
      chooseTeaser({ recastTeaser: 'ivo is back.', templateTeaser: 'b', content, metNames: [] })
    ).toBe('ivo is back.');
    expect(chooseTeaser({ recastTeaser: null, templateTeaser: 'b.', content, metNames: [] })).toBe(
      'b.'
    );
    expect(chooseTeaser({ recastTeaser: null, templateTeaser: null, content, metNames: [] })).toBe(
      content.hook
    );
  });

  it('skips a hook that names someone unmet, and never says nothing', () => {
    const naming = { ...content, hook: 'jayden soft-launched someone new.' } as StoryTemplate;
    expect(
      chooseTeaser({ recastTeaser: null, templateTeaser: null, content: naming, metNames: [] })
    ).toBe(GENERIC_TEASER);
    // Met (recast as them, or the other player of a story for two): fine.
    expect(
      chooseTeaser({
        recastTeaser: null,
        templateTeaser: null,
        content: naming,
        metNames: ['Jayden'],
      })
    ).toBe('jayden soft-launched someone new.');
  });
});

describe('seed cards', () => {
  it('gives every seed a weight and a teaser that passes, naming nobody in it', () => {
    for (const [slug, story] of Object.entries(SEED_STORIES)) {
      const card = SEED_CARDS[slug];
      expect(card, slug).toBeDefined();
      expect(
        cleanTeaser(
          card.teaser,
          story.cast.map((m) => m.name)
        ),
        slug
      ).toBe(card.teaser);
    }
  });
});

describe('the shelf (the season swap)', () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);

  it('puts their own story first, then the newest shelved season, then the deck', () => {
    const shelf = [
      { sessionId: 'old', shelvedAt: daysAgo(5) },
      { sessionId: 'new', shelvedAt: daysAgo(1) },
    ];
    expect(nextInOrder({ own: true, shelf }, now)).toEqual({ kind: 'own' });
    expect(nextInOrder({ own: false, shelf }, now)).toEqual({ kind: 'resume', sessionId: 'new' });
    expect(nextInOrder({ own: false, shelf: [] }, now)).toEqual({ kind: 'deck' });
  });

  it('takes up a season only within 30 days', () => {
    expect(resumable([{ sessionId: 'a', shelvedAt: daysAgo(30) }], now)?.sessionId).toBe('a');
    expect(resumable([{ sessionId: 'a', shelvedAt: daysAgo(31) }], now)).toBeNull();
    expect(
      nextInOrder({ own: false, shelf: [{ sessionId: 'a', shelvedAt: daysAgo(31) }] }, now)
    ).toEqual({ kind: 'deck' });
  });

  it('keeps at most two on the shelf, dropping the oldest', () => {
    const shelf = [
      { sessionId: 'b', shelvedAt: daysAgo(2) },
      { sessionId: 'a', shelvedAt: daysAgo(3) },
      { sessionId: 'c', shelvedAt: daysAgo(0) },
    ];
    expect(MAX_SHELVED).toBe(2);
    expect(shelfOverflow(shelf)).toEqual(['a']);
    expect(shelfOverflow(shelf.slice(0, 2))).toEqual([]);
  });

  it('says what came before, and buckets the days shelved', () => {
    expect(resumeTeaser('maya saw the text.')).toBe('previously: maya saw the text.');
    expect(daysShelvedBucket(daysAgo(0), now)).toBe('0');
    expect(daysShelvedBucket(daysAgo(3), now)).toBe('2-6');
    expect(daysShelvedBucket(daysAgo(20), now)).toBe('14-30');
  });

  it('lists resume among the pick reasons', () => {
    expect(PICK_REASONS).toContain('resume');
  });
});
