import { z } from 'zod';
import { PromptSpec } from '../prompt';
import { TEMPLATE_PRONOUNS, type StoryTemplate } from '@/lib/pool/template';

/**
 * Whether a story fits Bramble's audience, and who "you" is written as in it.
 *
 * The audience is 16 to 24, some of them minors, so a story whose premise
 * hands the player adult-only life (their own wedding, a pregnancy, a
 * mortgage, a lease, a business) is one they can't relate to and the audience
 * rule bans: it's retired (`reason: adult_life`). And a story that writes
 * "you" as a girl or a boy breaks for a player who isn't one, so it's recorded
 * (`story_templates.you_pronouns`) and offered only to players it fits.
 *
 * Judged once, when a story is ready (`src/lib/services/pool/audience.service.ts`),
 * and for older stories by `judge-pool-audience`. Returns codes only: nothing
 * the model writes about the story is kept.
 */

export type AudienceVars = { story: StoryTemplate };

export const AUDIENCE_VERDICTS = ['fits', 'adult_life'] as const;
export type AudienceVerdict = (typeof AUDIENCE_VERDICTS)[number];

export const audienceOutputSchema = z.object({
  verdict: z
    .enum(AUDIENCE_VERDICTS)
    .describe(
      'adult_life when the premise makes the player hold adult-only life (their own marriage, engagement, wedding or spouse; a pregnancy or parenthood; buying property or a mortgage; a lease as a premise point; owning or running a business; breadwinner career stakes; divorce). Otherwise fits.'
    ),
  youPronouns: z
    .enum(TEMPLATE_PRONOUNS)
    .nullable()
    .describe(
      'The gender the story writes the player ("you") as: she or he when it genders them, they when it calls them "they". Null when "you" is never gendered.'
    ),
});

export type AudienceOutput = z.infer<typeof audienceOutputSchema>;

export const audiencePrompt: PromptSpec<AudienceVars, AudienceOutput> = {
  name: 'story.audience',
  stage: 'audience',
  schema: audienceOutputSchema,

  render: ({ story }) => ({
    system: [
      'Judge a story for a choose-your-path game whose players are 16 to 24, some',
      'of them still in high school. The player is "you" in the story. Answer two',
      'questions about the story as it is written. Do not judge its quality.',
      '',
      '## verdict: does the player hold adult-only life?',
      '',
      'adult_life when the premise puts any of these on the player themselves:',
      '- their own marriage, engagement, wedding ceremony, husband or wife.',
      "- any pregnancy or parenthood, theirs or their partner's: a pregnancy scare,",
      '  a baby on the way, a child of their own, a custody question.',
      '- buying a house or flat, a mortgage, a deposit on a property.',
      '- signing, holding or breaking a lease as a point of the story: a landlord',
      '  wanting them out, their name on the lease, the rent they owe as the tenant.',
      '- owning or running a business: their shop, their startup, their employees.',
      '- breadwinner stakes: supporting a family on their pay, a career on the line',
      "  that a household depends on, a promotion that decides their kids' school.",
      "- divorce, theirs or a spouse's with them.",
      '',
      "fits for everything a 16 to 24 year old lives, even when it's hard:",
      '- a part-time or summer job, a shift, a manager or a boss, a first paycheck.',
      '- school, college, exams, applications, a dorm, student roommates, a flat-share',
      '  with friends where the lease is only background.',
      "- moving away for university, living with family, a parent's new partner.",
      '- crushes, dating, a breakup, friendships, group chats, parties.',
      "- going to someone else's wedding (a sister's, a cousin's, a parent's), or",
      "  a parent's divorce, a parent losing their job, a sibling's baby: the adult",
      "  life is someone else's, and the player is the teen or young adult in it.",
      '',
      'Judge what the player is, has and must decide, not every word: a mention in',
      "passing (a teacher who is pregnant, a friend's mom who runs a bakery) fits.",
      'When in doubt whether the player is the one holding it, read the setting,',
      '"you" and the opening: if they put it on the player, it\'s adult_life.',
      '',
      'Examples:',
      '- "you and your fiancé are three weeks from the wedding" → adult_life.',
      '- "two lines on the test. you haven\'t told him." → adult_life.',
      '- "the landlord wants you and your boyfriend out of your apartment by friday" → adult_life.',
      '- "your café is failing and your best barista just quit" → adult_life.',
      '- "your sister\'s wedding, and you\'re the maid of honour" → fits.',
      '- "your manager at the boba shop keeps scheduling you on the same shift as your ex" → fits.',
      '- "your new dorm roommate doesn\'t remember bullying you" → fits.',
      '- "your mom is selling the house you grew up in" → fits.',
      '',
      '## youPronouns: who is "you" written as?',
      '',
      'Some players are girls, some boys, some neither. Say how the story genders',
      'the player, from everything in it (the setting, "you", the cast, the opening,',
      'the background):',
      '- she: it writes the player as a girl or woman. "the girl who…", "she" or',
      '  "her" about you, "you\'re the only girl on the team", "your bridesmaids",',
      '  "your boyfriend" or "your girlfriend" only when the story also makes you a',
      '  girl another way.',
      '- he: it writes the player as a boy or man. "the guy who…", "he" or "him" about',
      '  you, "you and the other boys in your cabin".',
      '- they: it refers to the player as "they" as their own pronoun.',
      '- null: "you" is never gendered. Who you date is not your gender: "your',
      '  boyfriend" or "your ex, Jayden" alone doesn\'t make you a girl, and "your',
      '  girlfriend" alone doesn\'t make you a boy. A gendered cast member is fine.',
      '',
      'Examples:',
      '- "you\'re seventeen, the only girl in the robotics club" → she.',
      '- "his ex keeps texting him", where "him" is you → he.',
      '- "your ex soft-launched someone new" → null.',
      '- "your best friend is at a party you never heard about" → null.',
    ].join('\n'),
    prompt: [
      `title: ${story.title}`,
      `hook: ${story.hook}`,
      `setting: ${story.setting}`,
      `tone: ${story.tone}`,
      `you: ${story.self.description}`,
      `you want: ${story.self.want}`,
      `you avoid: ${story.self.avoids}`,
      'cast:',
      ...story.cast.map(
        (m) => `- ${m.name} (${m.pronouns}), ${m.relationshipType}: ${m.description}`
      ),
      'what has happened when it starts:',
      ...story.opening.map((beat) => `- ${beat.title}: ${beat.description}`),
      'background:',
      ...story.background.map((line) => `- ${line}`),
    ].join('\n'),
  }),
};
