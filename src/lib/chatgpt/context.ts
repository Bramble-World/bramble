import { z } from 'zod';

/**
 * What `write_my_story` takes from ChatGPT: a real situation in its user's life,
 * the people in it, and who the user is.
 *
 * ChatGPT fills this from what it knows about them, shows them what it will
 * send, and sends it once they say so. The limits are the minimum a story needs
 * (Apps SDK: collect only what the app needs), and the descriptions are what
 * ChatGPT reads, so they say what to leave out as well as what to send.
 */

export const CONTEXT_ABOUT_MAX_CHARS = 2000;
export const CONTEXT_DETAIL_MAX_CHARS = 300;
export const CONTEXT_MAX_PEOPLE = 3;

export const contextPersonSchema = z.object({
  name: z.string().trim().min(1).max(40).describe('Their first name, as the user calls them.'),
  relationship: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe('Who they are to the user, in a few words: "best friend", "ex", "older sister".'),
  details: z
    .string()
    .trim()
    .max(CONTEXT_DETAIL_MAX_CHARS)
    .describe('What the story needs to know about them, in a sentence or two.'),
});

export const chatgptContextShape = {
  about: z
    .string()
    .trim()
    .min(1)
    .max(CONTEXT_ABOUT_MAX_CHARS)
    .describe(
      "A real situation in the user's life that is still unresolved, in one to three short paragraphs: what happened, what they want, what they are avoiding. Only what the story needs."
    ),
  people: z
    .array(contextPersonSchema)
    .min(1)
    .max(CONTEXT_MAX_PEOPLE)
    .describe('The one to three people the situation is about.'),
  you: z
    .string()
    .trim()
    .max(CONTEXT_DETAIL_MAX_CHARS)
    .nullable()
    .optional()
    .describe(
      'Who the user is, in a sentence: age range, school or work, what matters to them. Null if not needed.'
    ),
};

export const chatgptContextSchema = z.object(chatgptContextShape);

export type ChatGPTContext = z.infer<typeof chatgptContextSchema>;

/**
 * Someone a link's fallback kept with no name, only who they are to the player
 * (the user's call, 2026-12-07: a ChatGPT that knows little writes "a guy from
 * class", not a name). Their `name` and `relationship` are the same lowercase
 * role ("your ex"), never a name made up for them: the writer is told so
 * (personal.prompt.ts), and the story's cast, the person and the phone's sender
 * all carry that role as their name. A name ChatGPT gave is never lowercase
 * and its relationship at once, so a named person never reads as one.
 */
export function isUnnamed(person: { name: string; relationship: string }): boolean {
  return person.name === person.relationship && person.name === person.name.toLowerCase();
}

/**
 * Who someone is to the player, as the name of a person with none: their
 * relationship as given ("your ex", "a guy from class"), lowercase, on one
 * line, without trailing punctuation, at most 40 characters. Empty when there
 * is nothing to go on.
 */
export function roleName(relationship: string | null | undefined): string {
  return (relationship ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:]+$/, '')
    .slice(0, 40)
    .trim();
}

/** Everything in a context, in one string: what moderation reads. */
export function contextText(context: ChatGPTContext): string {
  return [
    context.about,
    ...context.people.map((p) => `${p.name}, ${p.relationship}: ${p.details}`),
    context.you ?? '',
  ]
    .filter(Boolean)
    .join('\n');
}
