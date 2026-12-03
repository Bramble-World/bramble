/**
 * Recasting a next story with the player's own people: the rules code holds,
 * whatever the model wrote. Pure, so every one of them is tested on its own.
 *
 * The model (`story.recast`) picks who takes which role and rewrites the story
 * to fit them; this decides whether what it wrote can be played (`problemsWith`),
 * how well a template's roles fit a cast before any of that (`fitScore`), who a
 * ChatGPT story's people already are (`matchByName`), and when to stop trying
 * for a while (`breakerTripped`).
 */
import type { StoryTemplate } from '@/lib/pool/template';
import { templateText } from '@/lib/pool/template';
import { relationshipKind } from './standing';
import type { CastTier } from './cast';

/** How long the player waits on "finding your next story…" for a recast, from when it was asked for. */
export const RECAST_WAIT_MS = 90_000;
/** Attempts before a recast is given up on. */
export const RECAST_MAX_ATTEMPTS = 5;
/** Waits before each retry, by the attempt that failed: 15 s, 1 min, then 5 min. */
const RECAST_BACKOFF_MS = [15_000, 60_000, 5 * 60_000];

/** How long to wait after a failed attempt before the next (`attempts` counts the failed one). */
export function recastRetryDelayMs(attempts: number): number {
  return RECAST_BACKOFF_MS[Math.min(Math.max(attempts, 1), RECAST_BACKOFF_MS.length) - 1];
}

/** The breaker's window, its bar and how long it stays open. */
export const BREAKER_WINDOW_MS = 15 * 60_000;
export const BREAKER_MIN_ATTEMPTS = 10;
export const BREAKER_OPEN_MS = 10 * 60_000;

/**
 * Whether recasting should stop for a while: more than half of the attempts in
 * the window failed, and there were enough of them to say so. A provider having
 * a bad quarter of an hour shouldn't make every player wait out the budget.
 */
export function breakerTripped(succeeded: number, failed: number): boolean {
  const total = succeeded + failed;
  return total >= BREAKER_MIN_ATTEMPTS && failed / total > 0.5;
}

/** Someone the player knows, as recasting sees them. */
export type CastPerson = {
  personId: string;
  name: string;
  pronouns: 'he' | 'she' | 'they' | null;
  /** What they are to the player, as stored ("your best friend"). */
  relationshipType: string | null;
  tier: CastTier | null;
};

const TIER_ORDER: Record<CastTier, number> = { main: 2, supporting: 1, extra: 0 };

/**
 * How well a template's roles fit the player's main cast: how many of the kinds
 * of relationship the main cast holds (best friend, ex, sibling…) the template
 * has a role for. Each kind counts once. Zero for a template nobody fits.
 */
export function fitScore(template: Pick<StoryTemplate, 'cast'>, mainCast: CastPerson[]): number {
  const wanted = new Set(
    mainCast.map((p) => relationshipKind(p.relationshipType)).filter((k): k is string => !!k)
  );
  const offered = new Set(
    template.cast.map((m) => relationshipKind(m.relationshipType)).filter((k): k is string => !!k)
  );
  let score = 0;
  for (const kind of wanted) if (offered.has(kind)) score += 1;
  return score;
}

/** Kinds close enough that one story's "friend" can be another's "best friend". */
const FRIENDS = new Set(['friend', 'best_friend', 'old_friend']);

/** Whether two relationship kinds could be the same person; unknown fits anything. */
function compatible(a: string | null, b: string | null): boolean {
  return !a || !b || a === b || (FRIENDS.has(a) && FRIENDS.has(b));
}

/** The first word of a name, for matching people by first name. */
function firstName(name: string): string {
  return name.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
}

/**
 * For a ChatGPT story, which of the player's people each cast member already
 * is: the same first name, and not plainly a different relationship (both
 * known and different kinds: "Maya, your sister" is not Maya your best friend;
 * the kinds of friend count as one).
 * Several candidates: the highest tier, then the order given (most recent
 * first). Each person once. Null where nobody matches: they're someone new.
 */
export function matchByName(
  cast: Pick<StoryTemplate['cast'][number], 'name' | 'relationshipType'>[],
  people: CastPerson[]
): (string | null)[] {
  const taken = new Set<string>();
  return cast.map((member) => {
    const name = firstName(member.name);
    const kind = relationshipKind(member.relationshipType);
    const candidates = people
      .map((person, order) => ({ person, order }))
      .filter(({ person }) => !taken.has(person.personId) && firstName(person.name) === name)
      .filter(({ person }) => compatible(kind, relationshipKind(person.relationshipType)))
      .sort(
        (a, b) =>
          (b.person.tier ? TIER_ORDER[b.person.tier] : -1) -
            (a.person.tier ? TIER_ORDER[a.person.tier] : -1) || a.order - b.order
      );
    const found = candidates[0]?.person;
    if (!found) return null;
    taken.add(found.personId);
    return found.personId;
  });
}

/** Names that are also what someone is ("Mom"): the word stays in the story after a recast. */
const ROLE_WORDS = new Set([
  'mom',
  'mum',
  'dad',
  'mother',
  'father',
  'grandma',
  'grandpa',
  'nan',
  'nana',
]);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `name` appears in `text` as a whole word, in any case. */
export function mentions(text: string, name: string): boolean {
  const word = name.trim();
  if (!word) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

/** Everything in a template a player reads, but the cast's own name fields. */
function storyText(template: StoryTemplate): string {
  return templateText({
    ...template,
    cast: template.cast.map((member) => ({ ...member, name: '' })),
  });
}

/**
 * What's wrong with a recast, in words the model can act on; empty when it can
 * be played. `assignments` is per cast member, in order: the person who took the
 * role, or null. `fixed` are cast members nobody may replace (in a story for
 * two, the other player's character).
 *
 * Checked: the same roles in the same order; nobody fixed replaced or renamed;
 * everyone not recast keeps their name; each recast role carries the person's
 * own name and pronouns; each person once; a recast person is named in the
 * story wherever the original was; and no replaced name is left anywhere.
 */
export function problemsWith(
  source: StoryTemplate,
  recast: StoryTemplate,
  assignments: (string | null)[],
  people: CastPerson[],
  fixed: readonly number[] = []
): string[] {
  const problems: string[] = [];
  if (recast.cast.length !== source.cast.length || assignments.length !== source.cast.length) {
    return [`The cast must keep its ${source.cast.length} roles, in the same order.`];
  }

  const byId = new Map(people.map((p) => [p.personId, p]));
  const seen = new Set<string>();
  const text = storyText(recast);
  const finalNames = recast.cast.map((m) => m.name);

  source.cast.forEach((original, i) => {
    const member = recast.cast[i];
    const personId = assignments[i];
    if (member.role !== original.role) {
      problems.push(`Role ${i + 1} must stay ${original.role}.`);
    }

    if (fixed.includes(i)) {
      if (personId) problems.push(`Role ${i + 1} (${original.name}) can't be recast.`);
      if (member.name !== original.name) {
        problems.push(`Role ${i + 1} must keep the name ${original.name}.`);
      }
      return;
    }

    if (!personId) {
      if (member.name !== original.name) {
        problems.push(`Role ${i + 1} isn't recast, so it must keep the name ${original.name}.`);
      }
      return;
    }

    const person = byId.get(personId);
    if (!person) {
      problems.push(`Role ${i + 1} is given to someone who isn't in "## Your people".`);
      return;
    }
    if (seen.has(personId)) {
      problems.push(`${person.name} is cast in more than one role.`);
      return;
    }
    seen.add(personId);

    if (member.name.trim().toLowerCase() !== person.name.trim().toLowerCase()) {
      problems.push(
        `Role ${i + 1} is ${person.name}: write their name exactly as "${person.name}".`
      );
    }
    if (person.pronouns && member.pronouns !== person.pronouns) {
      problems.push(`${person.name}'s pronouns are ${person.pronouns}.`);
    }
    // Wherever the story named the original, it names the person now.
    if (mentions(storyText(source), original.name) && !mentions(text, person.name)) {
      problems.push(`${person.name} must be named in the story where ${original.name} was.`);
    }
    // The replaced name is gone, unless someone in the story is really called
    // it, or it's a word the story needs anyway ("Mom" recast as Linda leaves
    // "your mom" standing).
    const stillSomeone = finalNames.some(
      (name) => name.trim().toLowerCase() === original.name.trim().toLowerCase()
    );
    const roleWord = ROLE_WORDS.has(original.name.trim().toLowerCase());
    if (!stillSomeone && !roleWord && mentions(templateText(recast), original.name)) {
      problems.push(
        `${original.name} was replaced by ${person.name}: remove every "${original.name}".`
      );
    }
  });

  return problems;
}

/**
 * A recast with the names and pronouns written exactly as the player's people
 * have them (the model may change a capital), so the copy, the turn prompts and
 * the cast all agree. Assumes `problemsWith` found nothing.
 */
export function withExactNames(
  recast: StoryTemplate,
  assignments: (string | null)[],
  people: CastPerson[]
): StoryTemplate {
  const byId = new Map(people.map((p) => [p.personId, p]));
  return {
    ...recast,
    cast: recast.cast.map((member, i) => {
      const person = assignments[i] ? byId.get(assignments[i]!) : undefined;
      return person
        ? { ...member, name: person.name, pronouns: person.pronouns ?? member.pronouns }
        : member;
    }),
  };
}
