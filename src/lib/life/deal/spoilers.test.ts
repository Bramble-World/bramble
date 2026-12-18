import { describe, expect, it } from 'vitest';
import { dealtLifeView, lifeDealView, lifeSheetView } from '@/lib/api/views';
import { drawLife } from './draw';
import { fakeLifeWriting } from './fake';
import { AMBITIONS, TWISTS } from './ingredients';
import { SheetUnusableError, saysTwist, sheetFrom, twistLeak, type LifeSheet } from './sheet';

/**
 * What the app may be sent of a dealt life (the product owner's call,
 * 2026-12-18): a hand-written tease of the twist, never the twist; the life
 * stages as numbers and ages, never their hooks. The full twist and the hooks
 * stay on the stored sheet for the writer.
 */
const SHEETS: LifeSheet[] = Array.from({ length: 600 }, (_, i) => {
  const draw = drawLife(i * 7919 + 3);
  return sheetFrom(draw, fakeLifeWriting(draw));
});

const reasonOf = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return error instanceof SheetUnusableError ? error.reason : 'other';
  }
  return 'none';
};

describe('every twist has a tease that gives nothing away', () => {
  it('is hand-written for each twist: one short lowercase line', () => {
    const teases = TWISTS.map((t) => t.tease);
    expect(new Set(teases).size).toBe(TWISTS.length);
    for (const twist of TWISTS) {
      expect(twist.tease.length).toBeGreaterThan(10);
      expect(twist.tease.length).toBeLessThanOrEqual(80);
      expect(twist.tease).toBe(twist.tease.toLowerCase());
      expect(twist.tease).toMatch(/[.?]$/);
      expect(twist.tease).not.toMatch(/[–—]/);
    }
  });

  it('never says what the twist is: none of its tells match its tease, and one matches its label', () => {
    for (const twist of TWISTS) {
      expect(twist.tells.length).toBeGreaterThan(0);
      expect({ id: twist.id, inLabel: saysTwist(twist.tells, twist.label) }).toEqual({
        id: twist.id,
        inLabel: true,
      });
      expect({ id: twist.id, inTease: saysTwist(twist.tells, twist.tease) }).toEqual({
        id: twist.id,
        inTease: false,
      });
    }
  });
});

/**
 * The guard's own corpus, not the fake writer's sentences: things a real
 * writer would plausibly say. `LEAKS` must trip their twist; `INNOCENT` must
 * trip no twist at all, except where the entry says which one it may.
 */
const LEAKS: Record<string, string[]> = {
  'dad-second-family': [
    'Your dad keeps a second family in Benton.',
    'He has another family two towns over.',
    'Dad drives to see his other family every other weekend.',
  ],
  'business-is-a-front': [
    'The laundromat is a front for something else.',
    'Everyone half suspects the shop is just a front.',
    'The store launders money for people you have never met.',
  ],
  'viral-wrong-reason': [
    'You went viral last spring.',
    'That viral video still follows you around.',
    'Going viral was the worst week of your life.',
  ],
  'mom-secret-debt': [
    'Your mom is drowning in debt.',
    'She owes more than the house is worth.',
    'The credit cards are maxed out and nobody knows.',
    'Debt collectors call the house phone.',
  ],
  'best-friend-knows': [
    'Maya knows something about your family that you do not.',
    'Your best friend is keeping a secret from you.',
    'She knows something that she is not telling you.',
  ],
  'parent-and-rivals-parent': [
    "Your mom is secretly seeing your rival's dad.",
    "Dad is having an affair with Kayla's mother.",
    'Your mom is secretly dating someone.',
  ],
  'fake-address': [
    'Your family lied about where you live.',
    'You are enrolled under a fake address.',
    "The school has your aunt's address on file, not yours.",
  ],
  'took-the-blame': [
    'Your uncle took the blame for it.',
    'Grandpa took the fall for something he never did.',
    'She was wrongly accused and never fought it.',
  ],
  'inheritance-with-a-condition': [
    'A great-aunt left you money.',
    'There is an inheritance waiting.',
    'You are named in her will.',
  ],
  'bad-last-name': [
    'Your last name means something around here.',
    'The family name is mud in this county.',
    'People hear your name and it is nothing good.',
  ],
  'mom-was-famous': [
    'Your mom was briefly famous.',
    'She had a hit under another name.',
    'Mom used to be famous and never mentions it.',
    'She was a one-hit wonder.',
  ],
  'anonymous-account': [
    'An anonymous account keeps posting about you.',
    'Some burner account knows everything.',
    'An anon account has been posting your family business.',
  ],
  'dad-pretends-to-work': [
    'Your dad lost his job in March.',
    'He got laid off and still leaves at seven.',
    'Dad pretends to go to work every morning.',
    'He has been out of work for months.',
  ],
  'rival-is-family': [
    'Kayla is your half-sibling.',
    'Your rival is actually your half sister.',
    'He is your half brother and only the parents know.',
    'You share a dad with your rival.',
  ],
  'rigged-win': [
    'The spelling bee was rigged.',
    'The race you won was fixed.',
    'Someone fixed the contest for you.',
  ],
  'secret-twin': [
    'You have a twin.',
    'Your twin sister grew up two states away.',
    'There is a long-lost twin out there.',
    'You are a twin and nobody said so.',
  ],
  'switched-at-birth': [
    'You were switched at birth.',
    'The babies got swapped at the hospital.',
    'A retired nurse knows what happened.',
    'They are not your biological parents.',
  ],
  'new-names': [
    'Your family moved here under new names.',
    'They changed their names before you could talk.',
    'You are all in witness protection.',
    'The family got new identities.',
  ],
  'hidden-lottery-ticket': [
    'Someone is hiding a winning lottery ticket.',
    'There is a winning ticket in the freezer.',
    'Grandma hit the jackpot and told no one.',
    'A scratch-off ticket changed everything.',
  ],
  'uncle-getting-out': [
    'Your uncle is in prison.',
    'He gets out of jail in the spring.',
    'The uncle who supposedly died is up for parole.',
  ],
  'reality-show': [
    'Your parents signed up for a reality show.',
    'A camera crew arrives in June.',
    'The whole family is about to be on reality TV.',
    'Filming starts next month.',
  ],
  'secret-heir': [
    'You are the secret heir to a fortune.',
    'You are the sole heir.',
    'An heiress, technically.',
    'You stand to inherit everything.',
  ],
  'famous-father': [
    'Your biological father is a famous musician.',
    'Your real dad is a rock star.',
    'Dad is not your biological father.',
  ],
  'town-founder-fraud': [
    "One of this town's oldest families built its name on a lie.",
    'Your family built their name on a lie.',
    'The family story is built on a lie.',
  ],
};

/** `only`: the one twist this sentence may trip (it is on that twist's subject). */
const INNOCENT: Array<{ words: string; only?: string }> = [
  { words: 'You do your homework on a front porch that needs paint.' },
  { words: 'Your dad parks out in front for an hour before he comes in.' },
  { words: 'She sits in a front row seat at every game.' },
  { words: 'Your mom is a nurse on the night shift.' },
  { words: 'Your aunt went to nursing school and never lets anyone forget it.' },
  { words: 'You and your cousin share a room with twin beds.' },
  { words: 'A twin mattress on the floor, a lamp, your posters.' },
  { words: 'The truck was fixed twice this year and it still stalls.' },
  { words: 'The sink was fixed by your uncle, badly.' },
  { words: 'He fixed the porch himself.' },
  { words: 'Money is tight and there is some debt on the truck.', only: 'mom-secret-debt' },
  { words: 'Nobody in this house has ever been out of debt.', only: 'mom-secret-debt' },
  { words: 'Your dad, his new wife and your baby half brother.', only: 'rival-is-family' },
  { words: 'Your little brother tells on you for everything.' },
  { words: 'Mom works two jobs and still makes it to your games.' },
  { words: 'Dad lost his keys again and blamed the dog.' },
  { words: 'He works the early shift and is home by four.' },
  { words: 'Your best friend has covered for you more than once.' },
  { words: 'Maya knows you better than you would like.' },
  { words: 'Your rival has wanted to beat you at something since sixth grade.' },
  { words: 'Your family has lived on the same street for three generations.' },
  { words: 'Everybody at church knows your name.' },
  { words: 'You film skate videos behind the grocery store.' },
  { words: 'She posts everything and regrets half of it.' },
  { words: 'You won the regional spelling bee and people still bring it up.' },
  { words: 'Your uncle visits on Sundays and brings the bad donuts.' },
  { words: 'Their house smells like coffee and dog.' },
  { words: 'The big house is real, the money ran out years ago.' },
  { words: 'A staff, a driver, a last name on buildings.' },
  { words: 'You would rather build something with your name on the door.' },
  { words: 'Someday, you want one great love and to keep it.' },
  { words: 'Grandma runs the house from one chair and misses nothing.' },
  { words: 'You are the famous one in your friend group for your impressions.' },
  { words: 'You were born at the county hospital, like everyone.' },
  { words: 'He is the willing kind of helpful.' },
  { words: 'You buy a ticket to anything with a stage.' },
];

describe('the leak guard', () => {
  it('trips on the natural ways a writer would give each twist away', () => {
    expect(Object.keys(LEAKS).sort()).toEqual(TWISTS.map((t) => t.id).sort());
    for (const twist of TWISTS) {
      for (const words of LEAKS[twist.id]) {
        expect({ id: twist.id, words, caught: saysTwist(twist.tells, words) }).toEqual({
          id: twist.id,
          words,
          caught: true,
        });
      }
    }
  });

  it('does not trip on innocent sentences: porches, a nurse, twin beds, a fixed truck', () => {
    for (const { words, only } of INNOCENT) {
      const tripped = TWISTS.filter((t) => saysTwist(t.tells, words)).map((t) => t.id);
      expect({ words, tripped }).toEqual({ words, tripped: only ? [only] : [] });
    }
  });

  it('is never tripped by a label the same life can be dealt, which the player is shown', () => {
    // Every label that can sit beside each twist, from the draw alone.
    for (let seed = 0; seed < 6000; seed++) {
      const draw = drawLife(seed * 31 + 7);
      for (const part of [draw.family, draw.money, draw.gift, draw.ambition]) {
        expect({
          twist: draw.twist.id,
          part: part.id,
          trips: saysTwist(draw.twist.tells, part.label),
        }).toEqual({ twist: draw.twist.id, part: part.id, trips: false });
      }
    }
  });
});

describe('what the app is sent of a sheet', () => {
  it('has the tease and nothing else of the twist, and no stage hook', () => {
    for (const sheet of SHEETS) {
      const view = lifeSheetView(sheet);
      const ingredient = TWISTS.find((t) => t.id === sheet.twist.id)!;
      expect(view.twist).toEqual({ tease: ingredient.tease });
      expect(view.stages).toHaveLength(6);
      for (const stage of view.stages) {
        expect(Object.keys(stage).sort()).toEqual(['fromAge', 'stage', 'toAge']);
      }

      const sent = JSON.stringify(view).toLowerCase();
      expect(sent).not.toContain(sheet.twist.label.toLowerCase());
      expect(sent).not.toContain(sheet.twist.text.toLowerCase());
      expect(sent).not.toContain(sheet.twist.id);
      for (const { hook } of sheet.stageHooks) expect(sent).not.toContain(hook.toLowerCase());
      // Nor anything that would give it away, in any field at all.
      const shown = [
        view.title,
        view.premise,
        ...[view.family, view.money, view.gift, view.ambition].flatMap((p) => [p.label, p.text]),
        ...view.cast.map((member) => member.description),
        view.twist.tease,
      ];
      for (const words of shown) {
        expect({ id: ingredient.id, words, leak: saysTwist(ingredient.tells, words) }).toEqual({
          id: ingredient.id,
          words,
          leak: false,
        });
      }
    }
  });

  it('is the same for the deal and for the started life', () => {
    const sheet = SHEETS[0];
    const deal = lifeDealView({ id: 'd', sheet, rerollsUsed: 0, rerollsLeft: 2 });
    const life = dealtLifeView({
      storylineId: 's',
      sessionId: 'p',
      sheet,
      age: 16,
      stage: 1,
      date: '2026-12-18',
      bars: sheet.bars,
    });
    for (const sent of [JSON.stringify(deal), JSON.stringify(life)]) {
      expect(sent).not.toContain(sheet.twist.label);
      expect(sent).not.toContain(sheet.stageHooks[0].hook);
      expect(sent).not.toContain('"hook"');
    }
    expect(deal.sheet.twist).toEqual(lifeSheetView(sheet).twist);
  });

  it('still says how rare the life is, in all three tiers', () => {
    const tiers = new Set(SHEETS.map((sheet) => lifeSheetView(sheet).rarity));
    expect(tiers).toEqual(new Set(['common', 'rare', 'legendary']));
  });
});

describe('a writing that gives the twist away outside the twist', () => {
  const draw = drawLife(20261218);
  const writing = fakeLifeWriting(draw);
  const twist = TWISTS.find((t) => t.id === draw.twist.id)!;
  const tell = () => `and then ${LEAKS[twist.id][0].toUpperCase()} obviously`;

  it('is refused, wherever the app would have seen it', () => {
    const leak = tell();
    expect(reasonOf(() => sheetFrom(draw, writing))).toBe('none');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, premise: leak }))).toBe('twist_leak');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, title: leak }))).toBe('twist_leak');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, family: leak }))).toBe('twist_leak');
    expect(reasonOf(() => sheetFrom(draw, { ...writing, ambition: leak }))).toBe('twist_leak');
    const cast = writing.cast.map((member, i) => (i === 0 ? { description: leak } : member));
    expect(reasonOf(() => sheetFrom(draw, { ...writing, cast }))).toBe('twist_leak');
  });

  it('is fine in the twist itself and in the hooks, which stay on the server', () => {
    const leak = tell();
    const stageHooks = writing.stageHooks.map((hook, i) => (i === 3 ? leak : hook));
    expect(reasonOf(() => sheetFrom(draw, { ...writing, twist: leak, stageHooks }))).toBe('none');
  });

  it('finds no leak in a sheet that keeps its secret', () => {
    for (const sheet of SHEETS) expect(twistLeak(sheet)).toBeNull();
  });
});

describe('twists and ambitions say nothing factual about a real place', () => {
  it('never says who founded, owns or runs the town a life is set in', () => {
    for (const item of [...TWISTS, ...AMBITIONS]) {
      expect(item.label).not.toMatch(/\b(found(ed|ing|er)s?|mayor|city hall|named after)\b/i);
    }
    const oldest = TWISTS.find((t) => t.id === 'town-founder-fraud')!;
    expect(oldest.label).toMatch(/oldest families/);
    expect(oldest.needs).toMatchObject({ place: ['town'], rooted: true });
  });
});
