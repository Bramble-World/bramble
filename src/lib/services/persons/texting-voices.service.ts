import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, ne, or } from 'drizzle-orm';
import { db } from '@/index';
import {
  characters,
  personRelationships,
  persons,
  storylines,
  storyTemplates,
} from '@/db/schema/tables';
import { getGenerator, type Generator } from '@/lib/ai';
import { withDeadline } from '@/lib/ai/deadline';
import { failureFields } from '@/lib/ai/failure';
import { idResolver } from '@/lib/ai/prompts/short-ids';
import {
  textingPrompt,
  type TextingPersonVars,
  type TextingVars,
} from '@/lib/ai/prompts/texting.prompt';
import { storyTemplateSchema } from '@/lib/pool/template';
import {
  readTexting,
  textingIsCurrent,
  textingText,
  type TextingProfile,
} from '@/lib/voices/texting';
import { getSafetyCheck, type SafetyCheck } from '@/lib/onboarding/safety';
import { fillTexting } from './texting';

/**
 * Texting profiles for the people who have none (`src/lib/voices/texting.ts`):
 * the people of stories written before profiles existed, and anyone a story
 * made without one. Every story writer gives its cast a profile now, so this
 * is for what came before.
 *
 * - **Lazily, after a beat** (`textingVoicesOwed`, from `generateTurn`): the
 *   beat writer met someone without one. Never before or during the beat, which
 *   goes without; the next beat has it. One call per story for everyone in it
 *   still without one, never twice at once for a person in this process, and
 *   not again for a while after a failure.
 * - **In bulk** (`backfillTextingVoices`, `src/scripts/backfill-texting-voices.ts`).
 *
 * A profile from before the current rules (`textingIsCurrent`) is owed too, on
 * the lazy path only: the next beat its person is in rewrites it from the old
 * one (`TextingPersonVars.before`), with the same claim, backoff and
 * moderation, and the beat uses the old one until then. Nothing rewrites them
 * all at once; the backfill still looks only for people with none.
 *
 * Every profile goes through moderation (`getSafetyCheck`, the pool's own)
 * before it's kept; a flagged one is dropped. Only ever fills a missing or
 * unreadable profile, or replaces one from before the current rules
 * (`fillTexting`). Logs counts and ids only,
 * never a name or a word of a profile.
 */

/** One call's deadline: a few labels and samples a person. */
const TEXTING_DEADLINE_MS = 60_000;

/** After a failure, how long before a person is tried again in this process. */
const RETRY_AFTER_MS = 10 * 60_000;

/** People being given a profile in this process right now, by person id. */
const writing = new Set<string>();

/** When a person whose call failed may be tried again, by person id. */
const failedUntil = new Map<string, number>();

/** For tests: forget who is being written and who failed. */
export function resetTextingVoices(): void {
  writing.clear();
  failedUntil.clear();
}

export type TextingDeps = {
  generator?: Generator;
  signal?: AbortSignal;
  /** Moderation for each profile before it's kept (the pool's own check); a flagged one is dropped. */
  safety?: SafetyCheck;
};

/**
 * Whether anyone in a story's cast still needs a profile, from the context the
 * beat already read (no query): the reader never does.
 */
export function textingVoicesOwed(
  cast: Array<{ personId: string; isSelf: boolean; texting?: TextingProfile | null }>
): boolean {
  const now = Date.now();
  return cast.some(
    (c) =>
      !c.isSelf &&
      !textingIsCurrent(c.texting) &&
      !writing.has(c.personId) &&
      (failedUntil.get(c.personId) ?? 0) <= now
  );
}

type CastRow = {
  personId: string;
  name: string;
  pronouns: 'he' | 'she' | 'they' | null;
  isSelf: boolean;
  description: string | null;
  personTexting: TextingProfile | null;
  storyTexting: TextingProfile | null;
  voiceTone: string | null;
};

/** A story's cast, with how each texts and what they are to the reader. */
async function castOf(userId: string, storylineId: string) {
  const [story] = await db
    .select({ title: storylines.title, tone: storylines.tone, setting: storylines.setting })
    .from(storylines)
    .where(and(eq(storylines.id, storylineId), eq(storylines.userId, userId)));
  if (!story) return null;

  const rows = await db
    .select({
      personId: persons.id,
      name: persons.name,
      pronouns: persons.pronouns,
      isSelf: persons.isSelf,
      voiceProfile: persons.voiceProfile,
      description: characters.description,
      override: characters.voiceProfileOverride,
    })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .where(and(eq(characters.storylineId, storylineId), eq(persons.userId, userId)))
    .orderBy(characters.createdAt, persons.id);

  const cast: CastRow[] = rows.map((row) => ({
    personId: row.personId,
    name: row.name,
    pronouns: row.pronouns ?? null,
    isSelf: row.isSelf,
    description: row.description,
    personTexting: readTexting(row.voiceProfile?.texting),
    storyTexting: readTexting(row.override?.texting),
    voiceTone: row.override?.tone ?? row.voiceProfile?.tone ?? null,
  }));

  const self = cast.find((c) => c.isSelf);
  const others = cast.filter((c) => !c.isSelf).map((c) => c.personId);
  const toYou = new Map<string, string>();
  if (self && others.length) {
    const pairs = await db
      .select({
        a: personRelationships.personAId,
        b: personRelationships.personBId,
        type: personRelationships.relationshipType,
      })
      .from(personRelationships)
      .where(
        and(
          eq(personRelationships.userId, userId),
          or(
            and(
              eq(personRelationships.personAId, self.personId),
              inArray(personRelationships.personBId, others)
            ),
            and(
              eq(personRelationships.personBId, self.personId),
              inArray(personRelationships.personAId, others)
            )
          )
        )
      );
    for (const pair of pairs) {
      if (pair.type) toYou.set(pair.a === self.personId ? pair.b : pair.a, pair.type);
    }
  }
  return { story, cast, toYou };
}

/**
 * Gives everyone in one story who has no texting profile one, in one call.
 * Returns how many profiles were written. Never throws: a failure is logged
 * and the people are left for a later beat, after `RETRY_AFTER_MS`.
 */
export async function ensureTextingVoices(
  userId: string,
  storylineId: string,
  deps: TextingDeps = {}
): Promise<number> {
  let claimed: string[] = [];
  const written = new Set<string>();
  try {
    const read = await castOf(userId, storylineId);
    if (!read) return 0;
    const now = Date.now();
    const owed = read.cast.filter(
      (c) =>
        !c.isSelf &&
        !textingIsCurrent(c.personTexting) &&
        !writing.has(c.personId) &&
        (failedUntil.get(c.personId) ?? 0) <= now
    );
    if (owed.length === 0) return 0;
    claimed = owed.map((c) => c.personId);
    claimed.forEach((id) => writing.add(id));

    const vars: TextingVars = {
      title: read.story.title,
      tone: read.story.tone,
      setting: read.story.setting,
      people: owed.map(
        (c): TextingPersonVars => ({
          id: c.personId,
          name: c.name,
          pronouns: c.pronouns,
          toYou: read.toYou.get(c.personId) ?? null,
          description: c.description,
          voiceTone: c.voiceTone,
          before: c.personTexting,
        })
      ),
      others: read.cast
        .filter((c) => !c.isSelf && !claimed.includes(c.personId))
        .flatMap((c) => {
          const texting = c.personTexting ?? c.storyTexting;
          return texting ? [{ name: c.name, texting }] : [];
        }),
    };

    const generator = deps.generator ?? getGenerator();
    const { value } = await withDeadline(
      (signal) => generator.run(textingPrompt, vars, { signal }),
      TEXTING_DEADLINE_MS,
      deps.signal
    );
    const resolve = idResolver(claimed);
    const safety = deps.safety ?? getSafetyCheck();
    const done = new Set<string>();
    let flagged = 0;
    for (const entry of value.people) {
      const personId = resolve(entry.id);
      // Unknown, already answered, or a profile that couldn't be held to its limits.
      if (!personId || done.has(personId) || !entry.texting) continue;
      done.add(personId);
      if ((await safety(textingText(entry.texting))).flagged) {
        flagged += 1;
        continue;
      }
      const filled = await db.transaction((tx) =>
        fillTexting(tx, personId, entry.texting!, { replaceOutdated: true })
      );
      if (filled) {
        written.add(personId);
      }
    }
    console.log(
      JSON.stringify({
        event: 'texting_voices_written',
        storylineId,
        owed: owed.length,
        written: written.size,
        flagged,
      })
    );
    return written.size;
  } catch (error) {
    console.warn(
      JSON.stringify({ event: 'texting_voices_failed', storylineId, ...failureFields(error) })
    );
    return written.size;
  } finally {
    // Anyone claimed and not given one (the call failed, the answer left them
    // out or couldn't be read, moderation flagged it) waits before another try.
    const until = Date.now() + RETRY_AFTER_MS;
    for (const id of claimed) {
      if (!written.has(id)) failedUntil.set(id, until);
      writing.delete(id);
    }
  }
}

/**
 * Fills the texting profile of every cast member of a stored template who has
 * none, in one call. A template being changed meanwhile keeps what it has: only
 * members still without one are filled, under a row lock. Returns how many.
 */
async function fillTemplate(templateId: string, deps: TextingDeps): Promise<number> {
  const [row] = await db
    .select({ content: storyTemplates.content })
    .from(storyTemplates)
    .where(eq(storyTemplates.id, templateId));
  const parsed = row?.content ? storyTemplateSchema.safeParse(row.content) : null;
  if (!parsed?.success) return 0;
  const story = parsed.data;
  const ids: string[] = story.cast.map(() => randomUUID());
  const owed = story.cast.flatMap((member, i) => (member.texting ? [] : [i]));
  if (owed.length === 0) return 0;

  const generator = deps.generator ?? getGenerator();
  const { value } = await withDeadline(
    (signal) =>
      generator.run(
        textingPrompt,
        {
          title: story.title,
          tone: story.tone,
          setting: story.setting,
          people: owed.map((i) => ({
            id: ids[i],
            name: story.cast[i].name,
            pronouns: story.cast[i].pronouns,
            toYou: story.cast[i].relationshipType,
            description: story.cast[i].description,
            voiceTone: story.cast[i].voiceTone,
          })),
          others: story.cast.flatMap((member) =>
            member.texting ? [{ name: member.name, texting: member.texting }] : []
          ),
        },
        { signal }
      ),
    TEXTING_DEADLINE_MS,
    deps.signal
  );
  const resolve = idResolver(owed.map((i) => ids[i]));
  const safety = deps.safety ?? getSafetyCheck();
  const byIndex = new Map<number, TextingProfile>();
  for (const entry of value.people) {
    const id = resolve(entry.id);
    const index = id ? ids.indexOf(id) : -1;
    if (index < 0 || byIndex.has(index) || !entry.texting) continue;
    // A profile moderation flags is dropped; the member is tried again next run.
    if ((await safety(textingText(entry.texting))).flagged) continue;
    byIndex.set(index, entry.texting);
  }
  if (byIndex.size === 0) return 0;

  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ content: storyTemplates.content })
      .from(storyTemplates)
      .where(eq(storyTemplates.id, templateId))
      .for('update');
    const current = locked?.content ? storyTemplateSchema.safeParse(locked.content) : null;
    if (!current?.success || current.data.cast.length !== story.cast.length) return 0;
    let filled = 0;
    const cast = current.data.cast.map((member, i) => {
      const texting = byIndex.get(i);
      if (member.texting || !texting) return member;
      filled += 1;
      return { ...member, texting };
    });
    if (filled === 0) return 0;
    await tx
      .update(storyTemplates)
      .set({ content: storyTemplateSchema.parse({ ...current.data, cast }) })
      .where(eq(storyTemplates.id, templateId));
    return filled;
  });
}

/**
 * Ready templates with a cast member who has no profile it can be read by,
 * newest first. Seeds are in the repo. Read in code (`storyTemplateSchema`,
 * `readTexting`), as `fillTemplate` judges it, so what's owed is what can be
 * filled.
 */
async function templatesOwed(): Promise<string[]> {
  const rows = await db
    .select({ id: storyTemplates.id, content: storyTemplates.content })
    .from(storyTemplates)
    .where(and(eq(storyTemplates.status, 'ready'), ne(storyTemplates.origin, 'seed')))
    .orderBy(desc(storyTemplates.createdAt), storyTemplates.id);
  return rows
    .filter((row) => {
      const parsed = storyTemplateSchema.safeParse(row.content);
      return parsed.success && parsed.data.cast.some((member) => !member.texting);
    })
    .map((row) => row.id);
}

/**
 * Stories with someone in them who has no profile that can be read, newest
 * first, one per person's newest story. Unreadable counts as none, as
 * `fillTexting` judges it.
 */
async function storiesOwed(): Promise<Array<{ userId: string; storylineId: string }>> {
  const rows = await db
    .select({
      userId: storylines.userId,
      storylineId: storylines.id,
      personId: persons.id,
      voiceProfile: persons.voiceProfile,
    })
    .from(characters)
    .innerJoin(persons, eq(persons.id, characters.personId))
    .innerJoin(storylines, eq(storylines.id, characters.storylineId))
    .where(and(eq(persons.isSelf, false), eq(storylines.status, 'ready')))
    .orderBy(desc(storylines.createdAt), storylines.id);
  const seen = new Set<string>();
  const stories = new Map<string, { userId: string; storylineId: string }>();
  for (const row of rows) {
    if (seen.has(row.personId) || readTexting(row.voiceProfile?.texting)) continue;
    seen.add(row.personId);
    stories.set(row.storylineId, { userId: row.userId, storylineId: row.storylineId });
  }
  return [...stories.values()];
}

export type TextingBackfillResult = {
  templates: { owed: number; called: number; filled: number };
  stories: { owed: number; called: number; filled: number };
};

/**
 * Gives existing pool templates and people a texting profile
 * (`src/scripts/backfill-texting-voices.ts`). One call per template and one
 * per story, `limit` calls in all (templates first). Idempotent: what has a
 * profile is never called for or changed, so a second run does nothing new.
 * `dryRun` counts what is owed and calls nothing.
 */
export async function backfillTextingVoices({
  dryRun = false,
  limit,
  generator,
  safety,
}: {
  dryRun?: boolean;
  limit?: number;
  generator?: Generator;
  safety?: SafetyCheck;
} = {}): Promise<TextingBackfillResult> {
  const [templateIds, stories] = await Promise.all([templatesOwed(), storiesOwed()]);
  const result: TextingBackfillResult = {
    templates: { owed: templateIds.length, called: 0, filled: 0 },
    stories: { owed: stories.length, called: 0, filled: 0 },
  };
  if (dryRun) return result;

  let budget = limit ?? Number.POSITIVE_INFINITY;
  for (const templateId of templateIds) {
    if (budget <= 0) break;
    budget -= 1;
    result.templates.called += 1;
    try {
      result.templates.filled += await fillTemplate(templateId, { generator, safety });
    } catch (error) {
      console.warn(
        JSON.stringify({ event: 'texting_template_failed', templateId, ...failureFields(error) })
      );
    }
  }
  for (const story of stories) {
    if (budget <= 0) break;
    budget -= 1;
    result.stories.called += 1;
    result.stories.filled += await ensureTextingVoices(story.userId, story.storylineId, {
      generator,
      safety,
    });
  }
  return result;
}
