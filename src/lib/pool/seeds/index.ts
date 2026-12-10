import { writtenStoryTemplateSchema, type WrittenStoryTemplate } from '../template';
import type { StoryWeight } from '@/lib/life/storyteller';
import closeFriends from './close-friends.json';
import decisionDay from './decision-day.json';
import groupProject from './group-project.json';
import locationShared from './location-shared.json';
import newRoommate from './new-roommate.json';
import softLaunch from './soft-launch.json';
import summerShift from './summer-shift.json';
import theAccount from './the-account.json';
import theLeak from './the-leak.json';
import twoTickets from './two-tickets.json';

/**
 * The stories your team writes, so the pool is never empty.
 *
 * One file per story, named by its slug. The seed script upserts them by slug on
 * every deploy, so editing a file changes the story for players who have not
 * started it yet (a copy already started is theirs). Removing a file does not
 * remove its story: set it aside in the database instead.
 *
 * Parsed as a writer's answer, so every person in a seed has a texting
 * profile, as a written story's do.
 */
export const SEED_STORIES: Record<string, WrittenStoryTemplate> = Object.fromEntries(
  Object.entries({
    'close-friends': closeFriends,
    'decision-day': decisionDay,
    'group-project': groupProject,
    'location-shared': locationShared,
    'new-roommate': newRoommate,
    'soft-launch': softLaunch,
    'summer-shift': summerShift,
    'the-account': theAccount,
    'the-leak': theLeak,
    'two-tickets': twoTickets,
  }).map(([slug, story]) => [slug, writtenStoryTemplateSchema.parse(story)])
);

/**
 * Each seed's weight and teaser (`story_templates.weight`, `.teaser`), written
 * by hand rather than judged: the team knows its own stories. The teaser names
 * nobody, since the player hasn't met anyone in a story before it starts. A
 * seed without one here is judged like any other story by `judge-story-cards`.
 */
export const SEED_CARDS: Record<string, { weight: StoryWeight; teaser: string }> = {
  'close-friends': {
    weight: 'heavy',
    teaser: 'your best friend is at a party you never heard about.',
  },
  'decision-day': {
    weight: 'heavy',
    teaser: 'one acceptance letter, and a promise you can’t keep.',
  },
  'group-project': { weight: 'light', teaser: 'due at 8 a.m., with your crush and your enemy.' },
  'location-shared': { weight: 'twist', teaser: 'his location says he’s at your best friend’s.' },
  'new-roommate': { weight: 'twist', teaser: 'your new roommate doesn’t remember what she did.' },
  'soft-launch': { weight: 'light', teaser: 'your ex has someone new. you know that hoodie.' },
  'summer-shift': { weight: 'light', teaser: 'a summer job, and someone who wants you on camera.' },
  'the-account': { weight: 'twist', teaser: 'someone is posting a secret only two people knew.' },
  'the-leak': { weight: 'twist', teaser: 'the group chat leaked. your name is on the worst one.' },
  'two-tickets': { weight: 'light', teaser: 'two tickets, and three of you.' },
};

/**
 * Who "you" is written as in each seed (`story_templates.you_pronouns`), read
 * by hand rather than judged (`story.audience`): the team knows its own
 * stories. Every seed needs one, and every seed fits the audience: a seed that
 * hands the player adult-only life (their own wedding, a pregnancy, a lease, a
 * business) doesn't belong here. Null: "you" is never gendered, so it's for
 * anyone. Who you date isn't your gender: "your ex" being a he doesn't make
 * you a girl.
 */
export const SEED_AUDIENCE: Record<string, { youPronouns: 'he' | 'she' | 'they' | null }> = {
  'close-friends': { youPronouns: null },
  'decision-day': { youPronouns: null },
  'group-project': { youPronouns: null },
  'location-shared': { youPronouns: null },
  'new-roommate': { youPronouns: null },
  'soft-launch': { youPronouns: null },
  'summer-shift': { youPronouns: null },
  'the-account': { youPronouns: null },
  'the-leak': { youPronouns: null },
  'two-tickets': { youPronouns: null },
};
