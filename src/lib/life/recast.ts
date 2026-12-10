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
import { isRoleName } from '@/lib/people/role-name';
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

/** A name's words, lowercased: first name first, surname last. */
function nameWords(name: string): string[] {
  // Someone known only by their role is one word, the whole role: "a guy from
  // class" has no first name "a" to share with anyone (role-name.ts).
  if (isRoleName(name)) return [name.trim().toLowerCase()];
  return name.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * For a ChatGPT story, which of the player's people each cast member already
 * is. Only a sure match counts, because merging two real people is worse than
 * meeting one twice: the same first name, no different surname, the same
 * pronouns, and the same kind of relationship, known on both sides ("Maya, your
 * sister" is not Maya your best friend; "Maya, someone" is nobody yet).
 * `people` is who may be matched at all (the caller's choice: the main and
 * supporting cast, and people from the player's own ChatGPT stories). Several
 * candidates: the highest tier, then the order given. Each person once.
 */
export function matchByName(
  cast: Pick<StoryTemplate['cast'][number], 'name' | 'relationshipType' | 'pronouns'>[],
  people: CastPerson[]
): (string | null)[] {
  const taken = new Set<string>();
  return cast.map((member) => {
    // Someone known only by their role is never matched by it: two "your ex"
    // from two ChatGPT stories are two people (role-name.ts).
    if (isRoleName(member.name)) return null;
    const [first, ...rest] = nameWords(member.name);
    const surname = rest.at(-1);
    const kind = relationshipKind(member.relationshipType);
    if (!first || !kind) return null;
    const candidates = people
      .map((person, order) => ({ person, order, words: nameWords(person.name) }))
      .filter(({ person, words }) => {
        if (taken.has(person.personId) || isRoleName(person.name) || words[0] !== first) {
          return false;
        }
        const theirSurname = words.length > 1 ? words.at(-1) : undefined;
        if (surname && theirSurname && surname !== theirSurname) return false;
        if (person.pronouns !== member.pronouns) return false;
        return relationshipKind(person.relationshipType) === kind;
      })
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

/**
 * Whether a name appears in `text`. A capitalised name ("Will", "Rose") only
 * as itself, capitalised, so the ordinary word it also is never counts; a
 * lowercase one (the opening lines are written lowercase) in any case.
 */
export function mentionsName(text: string, name: string): boolean {
  const word = name.trim();
  if (!word) return false;
  const capitalised = word[0] !== word[0].toLowerCase();
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`,
    capitalised ? 'u' : 'iu'
  ).test(text);
}

/**
 * Whether a name appears anywhere a player reads in a template: as a name in
 * the story's text (`mentionsName`), and in any case in the hook and opening
 * lines, which are written all lowercase.
 */
export function namedIn(template: StoryTemplate, name: string): boolean {
  const lowercase = [template.hook, ...template.openingLines].join('\n');
  const rest = templateText({ ...withoutTexting(template), hook: '', openingLines: [] });
  return mentionsName(rest, name) || mentions(lowercase, name);
}

/** A name and, for a name of several words, each of its words: what a remnant could be. */
function nameParts(name: string): string[] {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  return words.length > 1 ? [name.trim(), ...words] : [name.trim()];
}

/** Everything in a template a player reads, but the cast's own name fields. */
function storyText(template: StoryTemplate): string {
  return templateText({
    ...template,
    cast: template.cast.map((member) => ({ ...member, name: '', texting: undefined })),
  });
}

/**
 * A template without its cast's texting profiles: their samples are style, not
 * story ("Ok. Call me when you get there."), never shown to the player, so a
 * capitalised word in them is never a name left behind.
 */
function withoutTexting(template: StoryTemplate): StoryTemplate {
  return { ...template, cast: template.cast.map((member) => ({ ...member, texting: undefined })) };
}

/**
 * What's wrong with a recast, in words the model can act on; empty when it can
 * be played. `assignments` is per cast member, in order: the person who took the
 * role, or null. `fixed` are cast members nobody may replace (in a story for
 * two, the other player's character).
 *
 * Checked: the same roles in the same order; nobody fixed replaced or renamed;
 * everyone not recast keeps their name; each recast role carries the person's
 * own name and pronouns; each person once; nobody recast shares a first name
 * with a role that stays; a recast person is named in the story wherever the
 * original was; no replaced name, nor any word of one, is left anywhere; and
 * nobody from the player's people who wasn't given a role appears at all.
 * Capitalised names are matched as names only (`mentionsName`).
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
    // Nobody recast may share a first name with a role that stays: two Mayas.
    const first = nameWords(person.name)[0];
    const clash = recast.cast.find(
      (other, j) => j !== i && !assignments[j] && nameWords(other.name)[0] === first
    );
    if (clash) {
      problems.push(
        `${person.name} shares a first name with ${clash.name}, who stays: cast someone else.`
      );
    }
    // Wherever the story named the original, it names the person now.
    if (mentionsName(storyText(source), original.name) && !mentionsName(text, person.name)) {
      problems.push(`${person.name} must be named in the story where ${original.name} was.`);
    }
    // The replaced name is gone, and every word of it, unless someone in the
    // story is really called that, or it's a word the story needs anyway
    // ("Mom" recast as Linda leaves "your mom" standing).
    for (const part of nameParts(original.name)) {
      const stillSomeone = finalNames.some((name) =>
        nameParts(name).some((p) => p.toLowerCase() === part.toLowerCase())
      );
      if (stillSomeone || ROLE_WORDS.has(part.toLowerCase())) continue;
      if (namedIn(recast, part)) {
        problems.push(`${original.name} was replaced by ${person.name}: remove every "${part}".`);
      }
    }
  });

  // Nobody from the player's people who wasn't given a role appears anywhere:
  // only the people cast may cross into the story.
  const cast = new Set(assignments.filter(Boolean));
  for (const person of people) {
    if (cast.has(person.personId)) continue;
    const namesARole = finalNames.some((name) => nameWords(name)[0] === nameWords(person.name)[0]);
    if (!namesARole && namedIn(recast, person.name)) {
      problems.push(`${person.name} has no role in this story: remove every "${person.name}".`);
    }
  }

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
