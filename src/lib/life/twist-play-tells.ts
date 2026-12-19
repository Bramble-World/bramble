/**
 * What counts as SAYING a life's twist while it is played (the life game).
 *
 * Not the deal's tells (`deal/ingredients/twists.ts`). Those keep a dealt
 * sheet's shown parts clear of anything near the secret, so they are strict on
 * purpose: any "debt", any "jail", any "inherit". A played life can't be held
 * to that: a life with the debt twist is full of money trouble, and one with
 * the uncle in prison still has a cousin who got arrested. Run on every beat
 * and outcome, tells that broad throw honest writing away.
 *
 * These are narrow: each matches a statement of the secret itself, who and
 * what together ("your mom ... hiding ... debt", "your uncle is in prison",
 * "his other family"), within one sentence, never a single common word. A
 * hint, a shadow, the theme, or the same fact about somebody else passes.
 *
 * They are also how a reveal is recognised: a beat marked as the reveal only
 * counts as one when it trips these (`play.service.ts`).
 *
 * A twist about someone the sheet names only by role ("your rival") is matched
 * by the role; a writer who states it by that person's name alone is not
 * caught here. The writers are told what must not be said (`TWIST_RULE`).
 *
 * `twist-play-tells.test.ts` holds the corpus: ordinary sentences that must
 * trip none of them, and plain statements of each secret that must.
 */

const FAMILY =
  '(?:mom|mother|dad|father|brother|sister|uncle|aunt|grandpa|grandma|grandfather|grandmother|cousin|stepmom|stepdad|family)';
const WIN = '(?:win|wins|won|title|trophy|victory|championship|crown|medal)';
const SHOP =
  '(?:business|shop|store|restaurant|company|garage|salon|farm|diner|bakery|laundromat|bar|dealership|firm|office)';

const re = (source: string) => new RegExp(source, 'i');

export const TWIST_PLAY_TELLS: Readonly<Record<string, readonly RegExp[]>> = {
  'dad-second-family': [
    re(
      String.raw`\b(?:dad|father) (?:has|had|keeps|kept|is hiding|was hiding|has been hiding)\b[^.!?]{0,30}\b(?:second|other|another|whole other) family\b`
    ),
    /\bhis (second|other|whole other) family\b/i,
    /\b(dad|father)'s (second|other|whole other) family\b/i,
    /\b(dad|father)\b[^.!?]{0,30}\btwo families\b/i,
  ],
  'business-is-a-front': [
    re(String.raw`\b${SHOP}\b[^.!?]{0,40}\b(?:is|was|as|just|only|really|been|ever) a front\b`),
    /\ba front for\b/i,
    /\b(launder(s|ed|ing)? (the |their |his |her )?money|money launder\w*)\b/i,
  ],
  'viral-wrong-reason': [
    /\byou (went|had gone|have gone) viral\b/i,
    /\b(video|clip|post|photo) of you (went|go|goes|going|gone|has gone) viral\b/i,
    /\byour viral (video|clip|post|moment|photo)\b/i,
  ],
  'mom-secret-debt': [
    /\b(mom|mother)\b[^.!?]{0,50}\b(hiding|hid|hidden|secret|secretly|buried in|drowning in|mountain of)\b[^.!?]{0,40}\bdebts?\b/i,
    /\b(mom|mother)'s (secret |hidden )?debts?\b/i,
    /\b(mom|mother) (secretly )?owes\b/i,
    /\bher (secret|hidden) debts?\b/i,
  ],
  'best-friend-knows': [
    /\bknows (something|a secret|the truth|what happened) about your (family|mom|dad|mother|father|parents)\b/i,
    /\bsecret about your (family|mom|dad|mother|father|parents)\b[^.!?]{0,30}\byou (do not|don't) know\b/i,
  ],
  'parent-and-rivals-parent': [
    /\b(seeing|dating|sleeping with|affair with|in love with|involved with)\b[^.!?]{0,30}\brival'?s (mom|dad|mother|father|parent)\b/i,
    /\brival'?s (mom|dad|mother|father|parent)\b[^.!?]{0,50}\b(seeing|dating|sleeping with|affair with|in love with|involved with)\b/i,
  ],
  'fake-address': [
    /\blied about where (you|they|we) live\b/i,
    /\b(fake|false|borrowed|someone else's) address\b[^.!?]{0,40}\b(school|enroll\w*|district|form|on file)\b/i,
    /\b(school|enroll\w*|district)\b[^.!?]{0,60}\b(fake|false|borrowed|someone else's) address\b/i,
  ],
  'took-the-blame': [
    re(
      String.raw`\b(?:${FAMILY}|someone in (?:your|the) family)\b[^.!?]{0,40}\b(?:took|take|takes|taking|taken) the (?:blame|fall)\b`
    ),
    re(String.raw`\b${FAMILY}\b[^.!?]{0,30}\bwrongly (?:accused|blamed|convicted)\b`),
  ],
  'inheritance-with-a-condition': [
    /\bleft you (money|something|everything|it all|a fortune|\$?\d[\d,]*)\b/i,
    /\byou (inherit|inherited|will inherit|stand to inherit|are inheriting)\b/i,
    /\byour inheritance\b/i,
    /\bleft (it|money|everything|it all) to you\b/i,
  ],
  'bad-last-name': [
    /\b(last|family) name (means|meant) (something|nothing good|trouble)\b/i,
    /\b(last|family) name is mud\b/i,
    /\byour (last |family )?name\b[^.!?]{0,40}\bnothing good\b/i,
  ],
  'mom-was-famous': [
    /\b(mom|mother) (was|used to be|had been)\b[^.!?]{0,15}\bfamous\b/i,
    /\b(mom|mother)\b[^.!?]{0,30}\bunder (another|a different|a stage) name\b/i,
    /\b(mom|mother)\b[^.!?]{0,30}\bone[- ]hit wonder\b/i,
    /\bher stage name\b/i,
  ],
  'anonymous-account': [
    /\b(anonymous|anon|burner) (account|page|profile)\b[^.!?]{0,60}\b(your family|about you|your (mom|dad|mother|father|parents))\b/i,
    /\b(your family|about you|your (mom|dad|mother|father|parents))\b[^.!?]{0,60}\b(anonymous|anon|burner) (account|page|profile)\b/i,
  ],
  'dad-pretends-to-work': [
    /\b(dad|father) (has |had |secretly )?(lost his job|was laid off|got laid off|was fired|got fired|is unemployed|has been unemployed|is out of work|has been out of work)\b/i,
    /\b(dad|father)\b[^.!?]{0,30}\bpretend(s|ing|ed)? (to (go to |be at |have )?(work|a job)|he still)\b/i,
  ],
  'rival-is-family': [
    /\b(is|are|was) (actually |really |secretly )?your half[- ]?(sibling|brother|sister)\b/i,
    /\brival\b[^.!?]{0,40}\bhalf[- ]?(sibling|brother|sister)\b/i,
    /\b(you|rival) shares? a (dad|mom|father|mother|parent) with\b/i,
  ],
  'rigged-win': [
    re(String.raw`\byour ${WIN}\b[^.!?]{0,40}\b(?:was|were|been) (?:fixed|rigged)\b`),
    re(String.raw`\b${WIN}\b[^.!?]{0,40}\byou\b[^.!?]{0,30}\b(?:was|were|been) (?:fixed|rigged)\b`),
    /\b(fixed|rigged)\b[^.!?]{0,20}\b(for you|so (that )?you (would|could|'d) win|in your favou?r)\b/i,
  ],
  'secret-twin': [
    /\byou have a twin\b/i,
    /\byour (secret |identical |fraternal |long[- ]lost )?twin\b(?! (beds?|mattress(es)?|size|sized))/i,
    /\ba twin (nobody|no one) told you about\b/i,
  ],
  'switched-at-birth': [
    /\bswitched at birth\b/i,
    /\b(swapped|switched|mixed up) (at|in) the hospital\b/i,
    /\bnot your (real |biological )?parents\b/i,
    /\byour biological parents\b/i,
  ],
  'new-names': [
    /\b(family|parents|you all|all of you)\b[^.!?]{0,50}\b(under|with|took|given|using) (new|different|false|fake) names\b/i,
    /\b(family|parents)\b[^.!?]{0,40}\bchanged (their|your|our) (last )?names?\b/i,
    /\bwitness protection\b/i,
  ],
  'hidden-lottery-ticket': [
    /\b(hiding|hid|hidden|hides)\b[^.!?]{0,40}\b(winning|lottery|lotto|scratch[- ]off) ticket\b/i,
    /\b(winning|lottery|lotto) ticket\b[^.!?]{0,40}\b(hiding|hid|hidden|hides)\b/i,
    /\b(won|hit) the (lottery|lotto|jackpot)\b[^.!?]{0,60}\b(secret|hiding|hid|told no one|(has|had) not told|hasn't told|did not tell|didn't tell)\b/i,
  ],
  'uncle-getting-out': [
    /\buncle\b[^.!?]{0,40}\b(is|was|'s|has been|still|sitting) (in|out of|getting out of) (prison|jail)\b/i,
    /\buncle\b[^.!?]{0,40}\b(on parole|locked up|behind bars|doing time|gets out|getting out)\b/i,
    /\buncle\b[^.!?]{0,30}\b(is not|isn't|was not|wasn't|never) (really |actually )?dead\b/i,
    /\buncle\b[^.!?]{0,30}\b(is|was) (still |actually |really )?alive\b/i,
  ],
  'reality-show': [
    /\b(signed|sign|signing)\b[^.!?]{0,40}\breality (show|tv|series)\b/i,
    /\breality (show|tv|series)\b[^.!?]{0,30}\babout (your|the) family\b/i,
    /\b(your|the whole) family\b[^.!?]{0,40}\b(on|in|for) a reality (show|series)\b/i,
  ],
  'secret-heir': [
    /\b(you are|you're|you were) (the |a )?(secret |sole |only |rightful )?heir(ess)?\b/i,
    /\bheir(ess)? to (a|the|his|her) fortune\b/i,
    /\byou (inherit|inherited|will inherit|stand to inherit)\b[^.!?]{0,30}\bfortune\b/i,
  ],
  'famous-father': [
    /\byour (biological|real|birth) (father|dad)\b/i,
    /\b(not|isn't|is not|wasn't|was not) your (real |biological )?(father|dad)\b/i,
    /\byour (father|dad) is (a |the )?famous (musician|singer|rapper|rock star)\b/i,
  ],
  'town-founder-fraud': [
    /\b(family|families|name|fortune|town)\b[^.!?]{0,50}\b(built|founded|made|rests|rested) (its name |their name |it |itself )?on a lie\b/i,
    /\byour (family|ancestors?|great[- ][\w-]+)\b[^.!?]{0,60}\b(a fraud|stole|forged|swindled|never (really |actually )?founded)\b/i,
  ],
};

/** The play tells of the twist a sheet was dealt; none if it isn't one of ours. */
export function twistPlayTells(sheet: { twist: { id: string } }): readonly RegExp[] {
  return TWIST_PLAY_TELLS[sheet.twist.id] ?? [];
}
