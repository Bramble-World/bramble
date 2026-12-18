import type { Twist } from '../types';

/**
 * The scandal engine: what's waiting to come out in this life. The character
 * doesn't know it in full at 16; later stages bring it out (B2, B3).
 *
 * Every one is about adults' secrets, money, names or the internet. None is
 * sexual about the character or anyone under 18, and none is about self-harm
 * or an eating disorder. The writer invents every name in it (`life.deal`).
 *
 * The player is never shown a twist (the product owner's call, 2026-12-18):
 * the app gets `tease`, one hand-written lowercase line that intrigues and
 * gives nothing away. `tells` are the words that would give it away, lowercase
 * and from the label: a sheet whose other parts say one is thrown away
 * (`twistLeak`), and no tease may contain one.
 *
 * No twist claims anything factual about a real place: nothing about who
 * founded, owns or runs the town a life is set in.
 *
 * `needs` keeps a twist out of a draw it makes no sense in: one about a parent
 * needs that parent at home, one about "this town" needs a town and a family
 * that has been there.
 */
export const TWISTS: readonly Twist[] = [
  {
    id: 'dad-second-family',
    tease: "something about your dad. you'll find out.",
    tells: ['second family'],
    rarity: 'common',
    needs: { person: 'dad' },
    label: 'your dad has a second family two towns over',
    bars: { happiness: -2 },
  },
  {
    id: 'business-is-a-front',
    tease: "something at home doesn't add up.",
    tells: ['a front'],
    rarity: 'common',
    label: 'the family business is a front for something else',
  },
  {
    id: 'viral-wrong-reason',
    tease: "last year isn't as over as you think.",
    tells: ['viral'],
    rarity: 'common',
    label: 'you went viral for the wrong reason last year, and the internet has not forgotten',
    bars: { reputation: -10 },
  },
  {
    id: 'mom-secret-debt',
    tease: "something about your mom. you'll find out.",
    tells: ['debt'],
    rarity: 'common',
    needs: { person: 'mom' },
    label: 'your mom has been hiding a mountain of debt from everyone',
    bars: { money: -4 },
  },
  {
    id: 'best-friend-knows',
    tease: 'someone close to you is keeping something back.',
    tells: ['knows something about your family'],
    rarity: 'common',
    label: 'your best friend knows something about your family that you do not',
  },
  {
    id: 'parent-and-rivals-parent',
    tease: "someone at home has a secret. it's awkward.",
    tells: ["rival's parent", 'secretly seeing'],
    rarity: 'common',
    label: "one of the adults who raise you is secretly seeing your rival's parent",
  },
  {
    id: 'fake-address',
    tease: "there's a lie on a form somewhere. it has your name on it.",
    tells: ['lied about where you live'],
    rarity: 'common',
    label: 'you only go to your school because your family lied about where you live',
  },
  {
    id: 'took-the-blame',
    tease: "your family is carrying something that isn't theirs.",
    tells: ['took the blame'],
    rarity: 'common',
    label: 'someone in your family took the blame for something they did not do',
  },
  {
    id: 'inheritance-with-a-condition',
    tease: "something is coming your way. there's a catch.",
    tells: ['left you money'],
    rarity: 'common',
    label: 'a relative left you money, with a condition nobody has told you about yet',
  },
  {
    id: 'bad-last-name',
    tease: "ask around about your family. actually, don't.",
    tells: ['nothing good'],
    rarity: 'common',
    needs: { rooted: true },
    label: 'your last name means something around here, and nothing good',
    bars: { reputation: -8 },
  },
  {
    id: 'mom-was-famous',
    tease: "something about your mom. she won't bring it up.",
    tells: ['briefly famous', 'another name'],
    rarity: 'common',
    needs: { person: 'mom', notFamily: ['famous-mom'] },
    label: 'your mom was briefly famous under another name and never talks about it',
  },
  {
    id: 'anonymous-account',
    tease: 'someone out there knows a lot about your family.',
    tells: ['anonymous account'],
    rarity: 'common',
    label: 'an anonymous account keeps posting things about your family, and they are all true',
    bars: { reputation: -4 },
  },
  {
    id: 'dad-pretends-to-work',
    tease: "something about your dad. it's been months.",
    tells: ['lost his job'],
    rarity: 'common',
    needs: { person: 'dad' },
    label: 'your dad lost his job months ago and still leaves the house every morning',
    bars: { money: -5 },
  },
  {
    id: 'rival-is-family',
    tease: "you and your rival have more in common than you'd like.",
    tells: ['half-sibling'],
    rarity: 'common',
    label: 'your rival is your half-sibling, and only the parents know',
  },
  {
    id: 'rigged-win',
    tease: "the thing you're known for has a story you haven't heard.",
    tells: ['was fixed'],
    rarity: 'common',
    label: 'the win everyone knows you for was fixed, and you had no idea',
    bars: { reputation: 5 },
  },
  {
    id: 'secret-twin',
    tease: "you're missing someone you've never met.",
    tells: ['twin'],
    rarity: 'rare',
    label: 'you have a twin nobody told you about',
  },
  {
    id: 'switched-at-birth',
    tease: 'something happened the day you were born. one person knows.',
    tells: ['switched at birth', 'nurse'],
    rarity: 'rare',
    label: 'you were switched at birth, and one retired nurse knows',
  },
  {
    id: 'new-names',
    tease: 'your family has a before. nobody talks about it.',
    tells: ['new names'],
    rarity: 'rare',
    needs: { rooted: true },
    label:
      'your family moved here under new names, and you were too young to remember the old ones',
  },
  {
    id: 'hidden-lottery-ticket',
    tease: 'someone in your house is hiding something small and enormous.',
    tells: ['lottery'],
    rarity: 'rare',
    label: 'someone in your house is hiding a winning lottery ticket',
  },
  {
    id: 'uncle-getting-out',
    tease: "someone you were told about isn't where you were told.",
    tells: ['prison'],
    rarity: 'rare',
    needs: { notFamily: ['aunt-and-uncle'] },
    label: 'the uncle you were told had died is in prison, and he gets out soon',
  },
  {
    id: 'reality-show',
    tease: 'the adults at home signed something. it involves you.',
    tells: ['reality show', 'filming'],
    rarity: 'rare',
    label:
      'the adults at home have signed the whole family up for a reality show, and filming starts soon',
    bars: { reputation: 4 },
  },
  {
    id: 'secret-heir',
    tease: "someone you've never met has plans for you.",
    tells: ['secret heir'],
    rarity: 'legendary',
    label: 'you are the secret heir to a fortune built by someone you have never met',
  },
  {
    id: 'famous-father',
    tease: 'half of who you are is a question mark.',
    tells: ['famous musician', 'biological father'],
    rarity: 'legendary',
    label: 'your biological father is a famous musician who does not know you exist',
  },
  {
    id: 'town-founder-fraud',
    tease: "there's something under your family's good name.",
    tells: ['built its name on a lie'],
    rarity: 'legendary',
    needs: { place: ['town'], rooted: true },
    label: "one of this town's oldest families built its name on a lie, and it is yours",
  },
];
