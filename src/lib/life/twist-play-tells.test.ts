import { describe, expect, it } from 'vitest';
import { TWISTS } from './deal/ingredients/twists';
import { TWIST_PLAY_TELLS } from './twist-play-tells';
import { leaksTwist } from './guard';

/**
 * Ordinary sentences a life is full of, by theme. None states anyone's
 * secret, so none may trip ANY twist's play tells: a life with the debt twist
 * still has money trouble in it, and one with the prison twist still has a
 * cousin who got arrested.
 */
const ORDINARY: readonly string[] = [
  // money trouble
  'You owe Dani twenty bucks and she has not forgotten.',
  'Rent is due and the card gets declined at the gas station.',
  'Your mom says debt is a trap and cuts up the store card.',
  'Student debt is the only thing anyone at the table talks about.',
  'A debt collector calls about the hospital bill, again.',
  'You maxed out the card on the trip and regret nothing.',
  'Your dad says Marcus lost his job at the plant.',
  'You got fired from the diner for the thing with the milkshake machine.',
  'You buy a lottery ticket at the gas station and win four dollars.',
  'The jackpot is huge this week and the whole line is talking about it.',
  // relatives mentioned
  'Your uncle jokes that school is a prison.',
  'Your cousin spent a night in jail after the party.',
  'Your uncle comes for dinner and stays too long.',
  "Your dad's side of the family is loud at weddings.",
  'Another family moved in next door.',
  'Your mom knows something is up with you.',
  'You can tell she is keeping something from you.',
  'Your aunt inherited the house and sold it within a month.',
  'Grandpa is rewriting his will again, to annoy everyone.',
  'Your half of the room is the messy one.',
  'The Miller twins are both in your chemistry class.',
  'You sleep on a twin bed in the spare room.',
  'Your mom used a different name on the dating app, which you did not need to know.',
  'Your dad thinks he is famous at the bowling alley.',
  'Your biological clock, your aunt says, is ticking.',
  // school
  'You are wrongly accused of cheating on the chemistry final.',
  'You took the blame for the broken window in the gym.',
  'Everyone says the vote for prom queen was rigged.',
  'The game was fixed, your coach says, by the referee.',
  'Her video went viral and now she has a manager.',
  'She made a burner account to watch his stories.',
  'The pizza goes to the wrong address.',
  'The school needs a new address on file after the move.',
  'Your rival gets the solo. Of course she does.',
  "You run into your rival's mom at the grocery store.",
  'There is nothing good on TV.',
  'Your last name gets mispronounced at graduation.',
  'You watch a reality show with your sister until two.',
  'A camera crew is filming a commercial downtown.',
  // a will, a business, a town
  'The business is doing badly and the shop might close.',
  'You stand at the front of the line for an hour.',
  'A storm front comes in off the water.',
  'She has an affair with the yoga teacher and everybody knows.',
  'He is secretly seeing someone from work.',
  'One of the oldest families in town owns the hardware store.',
  'It all started on a lie about a fake ID.',
  'You get a new name tag at work with the wrong spelling.',
  'The heir to the throne is on every magazine at the checkout.',
  'The retired nurse next door waters your plants.',
];

/** Plain statements of each secret, in words a writer would use: every one must trip. */
const STATED: Readonly<Record<string, readonly string[]>> = {
  'dad-second-family': [
    'Your dad has another family in Dayton.',
    'It is a photo of his other family.',
  ],
  'business-is-a-front': [
    'The laundromat is a front.',
    'The shop was only ever a front for something else.',
  ],
  'viral-wrong-reason': ['You went viral last year.', 'The clip of you went viral.'],
  'mom-secret-debt': [
    'Your mom has been hiding a mountain of debt.',
    "You find the statements: your mom's secret debt.",
    'Your mom secretly owes sixty thousand dollars.',
  ],
  'best-friend-knows': ['Priya knows something about your family.'],
  'parent-and-rivals-parent': [
    "Your mom is dating your rival's dad.",
    "Your rival's mom has been seeing your dad.",
  ],
  'fake-address': [
    'Your family lied about where you live.',
    'The school has a fake address on file for you.',
  ],
  'took-the-blame': ['Your uncle took the fall for it.', 'Your dad took the blame.'],
  'inheritance-with-a-condition': [
    'Your great-aunt left you money.',
    'You inherit all of it, on one condition.',
  ],
  'bad-last-name': ['Your last name means something around here.'],
  'mom-was-famous': ['Your mom was famous once.', 'Your mom recorded it under another name.'],
  'anonymous-account': ['An anonymous account is posting about your family.'],
  'dad-pretends-to-work': [
    'Your dad lost his job in March.',
    'Your dad has been pretending to go to work.',
  ],
  'rival-is-family': ['She is your half-sister.', 'You share a dad with her.'],
  'rigged-win': ['Your win was fixed.', 'The title everyone knows you for was rigged.'],
  'secret-twin': ['You have a twin.', 'Your twin sister is standing on the porch.'],
  'switched-at-birth': ['You were switched at birth.', 'They are not your biological parents.'],
  'new-names': [
    'Your family moved here under new names.',
    'Your parents were in witness protection.',
  ],
  'hidden-lottery-ticket': [
    'Your brother is hiding a winning lottery ticket.',
    'She won the lottery and has not told anyone.',
  ],
  'uncle-getting-out': [
    'Your uncle is in prison.',
    'Your uncle is not dead.',
    'Your uncle gets out in June.',
  ],
  'reality-show': ['They signed the family up for a reality show.'],
  'secret-heir': ['You are the heir to a fortune.', 'You are the secret heir.'],
  'famous-father': ['Your biological father is a famous musician.', 'He is not your real dad.'],
  'town-founder-fraud': ["The town's oldest family built its name on a lie, and it is yours."],
};

describe("a twist's play tells (what counts as saying the secret in play)", () => {
  it.each(TWISTS.map((twist) => [twist.id, twist] as const))(
    '%s: has narrow tells of its own, tripped by its secret said plainly',
    (id, twist) => {
      const tells = TWIST_PLAY_TELLS[id] ?? [];
      expect(tells.length).toBeGreaterThan(0);
      // The secret as the sheet words it.
      expect(leaksTwist(tells, [twist.label])).toBe(true);
      expect(STATED[id]?.length ?? 0).toBeGreaterThan(0);
      for (const said of STATED[id]) {
        expect(leaksTwist(tells, [said]), said).toBe(true);
      }
    }
  );

  it.each(TWISTS.map((twist) => [twist.id] as const))(
    '%s: is never tripped by an ordinary sentence about money, family, school or a will',
    (id) => {
      const tells = TWIST_PLAY_TELLS[id] ?? [];
      for (const sentence of ORDINARY) {
        expect(leaksTwist(tells, [sentence]), sentence).toBe(false);
      }
    }
  );

  it('is narrower than the deal: common words the deal rejects pass in play', () => {
    const dealTells = (id: string) => TWISTS.find((t) => t.id === id)!.tells;
    const cases: Array<[string, string]> = [
      ['mom-secret-debt', 'You owe Dani twenty bucks and she has not forgotten.'],
      ['uncle-getting-out', 'Your cousin spent a night in jail after the party.'],
      ['secret-heir', 'Your aunt inherited the house and sold it within a month.'],
      ['bad-last-name', 'There is nothing good on TV.'],
    ];
    for (const [id, sentence] of cases) {
      const narrow = TWIST_PLAY_TELLS[id] ?? [];
      // (The deal's own tells are unchanged, and stricter.)
      expect(dealTells(id).length).toBeGreaterThan(0);
      expect(narrow.length).toBeGreaterThan(0);
      expect(leaksTwist(narrow, [sentence]), sentence).toBe(false);
    }
  });

  it('has tells for every twist and for nothing else', () => {
    expect(Object.keys(TWIST_PLAY_TELLS).sort()).toEqual(TWISTS.map((t) => t.id).sort());
  });
});
