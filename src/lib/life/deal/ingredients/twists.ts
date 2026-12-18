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
 * gives nothing away. `tells` are how a writer would give it away: patterns
 * on whole words, specific to this twist and its natural variants ("second
 * family", "other family"), never a bare common word ("a front" is a porch,
 * a "nurse" is a job, "twin" is a bed). A sheet whose shown parts match one
 * is thrown away (`twistLeak`), and no tease may match one. Two are strict on
 * purpose: with the debt twist any mention of debt in a shown part counts,
 * and with the rival twist any half-sibling (so it isn't dealt beside the
 * family that has a half brother at home). `spoilers.test.ts` holds a corpus
 * of leaks that must trip and innocent sentences that must not.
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
    tells: [/\b(second|other|another|whole other) family\b/i, /\btwo families\b/i],
    rarity: 'common',
    needs: { person: 'dad' },
    label: 'your dad has a second family two towns over',
    bars: { happiness: -2 },
  },
  {
    id: 'business-is-a-front',
    tease: "something at home doesn't add up.",
    tells: [/\ba front for\b/i, /\b(is|was|as|just|only|really) a front\b/i, /\blaunder\w*/i],
    rarity: 'common',
    label: 'the family business is a front for something else',
  },
  {
    id: 'viral-wrong-reason',
    tease: "last year isn't as over as you think.",
    tells: [/\b(went|go|goes|going|gone) viral\b/i, /\bviral (video|clip|post|moment)\b/i],
    rarity: 'common',
    label: 'you went viral for the wrong reason last year, and the internet has not forgotten',
    bars: { reputation: -10 },
  },
  {
    id: 'mom-secret-debt',
    tease: "something about your mom. you'll find out.",
    tells: [/\bdebts?\b/i, /\bowes\b/i, /\bmaxed[- ]out\b/i, /\bcollectors?\b/i],
    rarity: 'common',
    needs: { person: 'mom' },
    label: 'your mom has been hiding a mountain of debt from everyone',
    bars: { money: -4 },
  },
  {
    id: 'best-friend-knows',
    tease: 'someone close to you is keeping something back.',
    tells: [/\bknows something (about|that)\b/i, /\bkeeping (a secret|something) from you\b/i],
    rarity: 'common',
    label: 'your best friend knows something about your family that you do not',
  },
  {
    id: 'parent-and-rivals-parent',
    tease: "someone at home has a secret. it's awkward.",
    tells: [
      /\brival'?s (mom|dad|mother|father|parent)\b/i,
      /\bsecretly (seeing|dating)\b/i,
      /\baffair\b/i,
    ],
    rarity: 'common',
    label: "one of the adults who raise you is secretly seeing your rival's parent",
  },
  {
    id: 'fake-address',
    tease: "there's a lie on a form somewhere. it has your name on it.",
    tells: [
      /\blied about where (you|they|we) live\b/i,
      /\b(fake|false|wrong|borrowed) address\b/i,
      /\baddress on file\b/i,
    ],
    rarity: 'common',
    label: 'you only go to your school because your family lied about where you live',
  },
  {
    id: 'took-the-blame',
    tease: "your family is carrying something that isn't theirs.",
    tells: [
      /\b(took|take|takes|taking|taken) the (blame|fall)\b/i,
      /\bwrongly (accused|blamed|convicted)\b/i,
    ],
    rarity: 'common',
    label: 'someone in your family took the blame for something they did not do',
  },
  {
    id: 'inheritance-with-a-condition',
    tease: "something is coming your way. there's a catch.",
    tells: [
      /\bleft you (money|something|everything|it all)\b/i,
      /\binherit\w*/i,
      /\bin (her|his|their|the) will\b/i,
    ],
    rarity: 'common',
    label: 'a relative left you money, with a condition nobody has told you about yet',
  },
  {
    id: 'bad-last-name',
    tease: "ask around about your family. actually, don't.",
    tells: [/\bnothing good\b/i, /\b(last|family) name (means|is mud)\b/i],
    rarity: 'common',
    needs: { rooted: true },
    label: 'your last name means something around here, and nothing good',
    bars: { reputation: -8 },
  },
  {
    id: 'mom-was-famous',
    tease: "something about your mom. she won't bring it up.",
    tells: [
      /\b(briefly|used to be|once) famous\b/i,
      /\b(another|a different|a stage) name\b/i,
      /\bone[- ]hit wonder\b/i,
    ],
    rarity: 'common',
    needs: { person: 'mom', notFamily: ['famous-mom'] },
    label: 'your mom was briefly famous under another name and never talks about it',
  },
  {
    id: 'anonymous-account',
    tease: 'someone out there knows a lot about your family.',
    tells: [/\b(anonymous|anon|burner) (account|page|profile)\b/i],
    rarity: 'common',
    label: 'an anonymous account keeps posting things about your family, and they are all true',
    bars: { reputation: -4 },
  },
  {
    id: 'dad-pretends-to-work',
    tease: "something about your dad. it's been months.",
    tells: [
      /\blost his job\b/i,
      /\b(laid off|fired|unemployed|out of work)\b/i,
      /\bpretend(s|ing)? to (go to )?work\b/i,
    ],
    rarity: 'common',
    needs: { person: 'dad' },
    label: 'your dad lost his job months ago and still leaves the house every morning',
    bars: { money: -5 },
  },
  {
    id: 'rival-is-family',
    needs: { notFamily: ['dad-remarried'] },
    tease: "you and your rival have more in common than you'd like.",
    tells: [
      /\bhalf[- ]?(sibling|brother|sister)s?\b/i,
      /\bshare a (dad|mom|father|mother|parent) with\b/i,
    ],
    rarity: 'common',
    label: 'your rival is your half-sibling, and only the parents know',
  },
  {
    id: 'rigged-win',
    tease: "the thing you're known for has a story you haven't heard.",
    tells: [
      /\brigged\b/i,
      /\b(win|won|title|trophy|game|race|contest|competition|match|result|vote|pageant|election)\b[^.]{0,40}\b(was|were|been) fixed\b/i,
      /\bfixed the (win|game|race|contest|competition|match|result|vote|pageant|election)\b/i,
    ],
    rarity: 'common',
    label: 'the win everyone knows you for was fixed, and you had no idea',
    bars: { reputation: 5 },
  },
  {
    id: 'secret-twin',
    tease: "you're missing someone you've never met.",
    tells: [
      /\b(a|your|secret|identical|fraternal|long[- ]lost) twin\b(?! (beds?|mattress(es)?|size|sized|cities|engines?))/i,
      /\btwin (brother|sister|sibling)\b/i,
    ],
    rarity: 'rare',
    label: 'you have a twin nobody told you about',
  },
  {
    id: 'switched-at-birth',
    tease: 'something happened the day you were born. one person knows.',
    tells: [
      /\bswitched at birth\b/i,
      /\b(swapped|switched|mixed up) (at|in) the hospital\b/i,
      /\bretired nurse\b/i,
      /\bnot your (real |biological )?parents\b/i,
      /\bbiological parents\b/i,
    ],
    rarity: 'rare',
    label: 'you were switched at birth, and one retired nurse knows',
  },
  {
    id: 'new-names',
    tease: 'your family has a before. nobody talks about it.',
    tells: [
      /\bnew names?\b/i,
      /\b(changed|fake|false) (their |your |our )?(last )?names?\b/i,
      /\bwitness protection\b/i,
      /\bnew identit(y|ies)\b/i,
    ],
    rarity: 'rare',
    needs: { rooted: true },
    label:
      'your family moved here under new names, and you were too young to remember the old ones',
  },
  {
    id: 'hidden-lottery-ticket',
    tease: 'someone in your house is hiding something small and enormous.',
    tells: [
      /\blotter(y|ies)\b/i,
      /\blotto\b/i,
      /\bjackpot\b/i,
      /\b(winning|scratch[- ]off) ticket\b/i,
    ],
    rarity: 'rare',
    label: 'someone in your house is hiding a winning lottery ticket',
  },
  {
    id: 'uncle-getting-out',
    tease: "someone you were told about isn't where you were told.",
    tells: [/\b(prison|jail|parole)\b/i, /\b(locked up|behind bars|doing time)\b/i],
    rarity: 'rare',
    needs: { notFamily: ['aunt-and-uncle'] },
    label: 'the uncle you were told had died is in prison, and he gets out soon',
  },
  {
    id: 'reality-show',
    tease: 'the adults at home signed something. it involves you.',
    tells: [/\breality (show|tv|series)\b/i, /\b(camera|film) crew\b/i, /\bfilming starts\b/i],
    rarity: 'rare',
    label:
      'the adults at home have signed the whole family up for a reality show, and filming starts soon',
    bars: { reputation: 4 },
  },
  {
    id: 'secret-heir',
    tease: "someone you've never met has plans for you.",
    tells: [/\bheir(ess)?\b/i, /\binherit\w*/i],
    rarity: 'legendary',
    label: 'you are the secret heir to a fortune built by someone you have never met',
  },
  {
    id: 'famous-father',
    tease: 'half of who you are is a question mark.',
    tells: [
      /\b(biological|real) (father|dad)\b/i,
      /\bfamous (musician|singer|rapper|father|dad)\b/i,
      /\brock star\b/i,
    ],
    rarity: 'legendary',
    label: 'your biological father is a famous musician who does not know you exist',
  },
  {
    id: 'town-founder-fraud',
    tease: "there's something under your family's good name.",
    tells: [/\bon a lie\b/i, /\boldest families\b/i],
    rarity: 'legendary',
    needs: { place: ['town'], rooted: true, notPlace: ['utqiagvik-ak', 'hilo-hi'] },
    label: "one of this town's oldest families built its name on a lie, and it is yours",
  },
];
