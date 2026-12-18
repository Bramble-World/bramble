import type { Twist } from '../types';

/**
 * The scandal engine: what's waiting to come out in this life. The character
 * doesn't know it in full at 16; later stages bring it out (B2, B3).
 *
 * Every one is about adults' secrets, money, names or the internet. None is
 * sexual about the character or anyone under 18, and none is about self-harm
 * or an eating disorder. The writer invents every name in it (`life.deal`).
 *
 * `needs` keeps a twist out of a draw it makes no sense in: one about a parent
 * needs that parent at home, one about "this town" needs a town and a family
 * that has been there.
 */
export const TWISTS: readonly Twist[] = [
  {
    id: 'dad-second-family',
    rarity: 'common',
    needs: { person: 'dad' },
    label: 'your dad has a second family two towns over',
    bars: { happiness: -2 },
  },
  {
    id: 'business-is-a-front',
    rarity: 'common',
    label: 'the family business is a front for something else',
  },
  {
    id: 'viral-wrong-reason',
    rarity: 'common',
    label: 'you went viral for the wrong reason last year, and the internet has not forgotten',
    bars: { reputation: -10 },
  },
  {
    id: 'mom-secret-debt',
    rarity: 'common',
    needs: { person: 'mom' },
    label: 'your mom has been hiding a mountain of debt from everyone',
    bars: { money: -4 },
  },
  {
    id: 'best-friend-knows',
    rarity: 'common',
    label: 'your best friend knows something about your family that you do not',
  },
  {
    id: 'parent-and-rivals-parent',
    rarity: 'common',
    label: "one of the adults who raise you is secretly seeing your rival's parent",
  },
  {
    id: 'fake-address',
    rarity: 'common',
    label: 'you only go to your school because your family lied about where you live',
  },
  {
    id: 'took-the-blame',
    rarity: 'common',
    label: 'someone in your family took the blame for something they did not do',
  },
  {
    id: 'inheritance-with-a-condition',
    rarity: 'common',
    label: 'a relative left you money, with a condition nobody has told you about yet',
  },
  {
    id: 'bad-last-name',
    rarity: 'common',
    needs: { rooted: true },
    label: 'your last name means something around here, and nothing good',
    bars: { reputation: -8 },
  },
  {
    id: 'mom-was-famous',
    rarity: 'common',
    needs: { person: 'mom', notFamily: ['famous-mom'] },
    label: 'your mom was briefly famous under another name and never talks about it',
  },
  {
    id: 'anonymous-account',
    rarity: 'common',
    label: 'an anonymous account keeps posting things about your family, and they are all true',
    bars: { reputation: -4 },
  },
  {
    id: 'dad-pretends-to-work',
    rarity: 'common',
    needs: { person: 'dad' },
    label: 'your dad lost his job months ago and still leaves the house every morning',
    bars: { money: -5 },
  },
  {
    id: 'rival-is-family',
    rarity: 'common',
    label: 'your rival is your half-sibling, and only the parents know',
  },
  {
    id: 'rigged-win',
    rarity: 'common',
    label: 'the win everyone knows you for was fixed, and you had no idea',
    bars: { reputation: 5 },
  },
  { id: 'secret-twin', rarity: 'rare', label: 'you have a twin nobody told you about' },
  {
    id: 'switched-at-birth',
    rarity: 'rare',
    label: 'you were switched at birth, and one retired nurse knows',
  },
  {
    id: 'new-names',
    rarity: 'rare',
    needs: { rooted: true },
    label:
      'your family moved here under new names, and you were too young to remember the old ones',
  },
  {
    id: 'hidden-lottery-ticket',
    rarity: 'rare',
    label: 'someone in your house is hiding a winning lottery ticket',
  },
  {
    id: 'uncle-getting-out',
    rarity: 'rare',
    needs: { notFamily: ['aunt-and-uncle'] },
    label: 'the uncle you were told had died is in prison, and he gets out soon',
  },
  {
    id: 'reality-show',
    rarity: 'rare',
    label:
      'the adults at home have signed the whole family up for a reality show, and filming starts soon',
    bars: { reputation: 4 },
  },
  {
    id: 'secret-heir',
    rarity: 'legendary',
    label: 'you are the secret heir to a fortune built by someone you have never met',
  },
  {
    id: 'famous-father',
    rarity: 'legendary',
    label: 'your biological father is a famous musician who does not know you exist',
  },
  {
    id: 'town-founder-fraud',
    rarity: 'legendary',
    needs: { place: ['town'], rooted: true },
    label: 'your family founded this town on a lie, and you are about to find the proof',
  },
];
