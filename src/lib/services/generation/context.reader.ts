import { and, eq, inArray, or } from 'drizzle-orm';
import { db } from '@/index';
import { personRelationships, storylines, storyTemplates } from '@/db/schema/tables';
import { NotFoundError } from '@/lib/utils/errors';
import { EMAIL_TYPE, surfaceHistoryLine } from '@/lib/surfaces';
import { resolveTurnSurfaces } from '../sessions/sessions.reader';
import { offered } from '../sessions/typed-reply';
import { readTexting } from '@/lib/voices/texting';
import { readerCanon } from '../life/canon.service';
import {
  BeatContext,
  RelationshipContext,
  SessionContext,
  StorylineContext,
  UserContext,
} from './generation.types';

/**
 * Whether a storyline was made from what ChatGPT sent. Never throws: a failed
 * read is treated as one, so the canon it gates shows less, never more.
 */
async function fromRealLife(userId: string, storylineId: string): Promise<boolean> {
  try {
    const [row] = await db
      .select({ origin: storyTemplates.origin })
      .from(storylines)
      .innerJoin(storyTemplates, eq(storyTemplates.id, storylines.templateId))
      .where(and(eq(storylines.id, storylineId), eq(storylines.userId, userId)))
      .limit(1);
    return row?.origin === 'chatgpt';
  } catch {
    return true;
  }
}

/** Compares by code unit, not locale, so the order never depends on the runtime's ICU data. */
function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** How the cast is ordered after the reader: the order the roles are declared in. */
const ROLE_ORDER = { protagonist: 0, antagonist: 1, supporting: 2 } as const;

/**
 * Assembles everything a prompt needs to know about a storyline.
 *
 * Plain functions returning plain data, composed at the call site rather than
 * merged into one reader with an options bag — that is what stops this becoming
 * the object every stage reaches into for whatever it needs next.
 *
 * Never called inside a transaction. These are reads, and a model call follows
 * them; holding a transaction open across one is the thing the whole pipeline is
 * arranged to avoid.
 */
export async function assembleStorylineContext(
  userId: string,
  storylineId: string
): Promise<StorylineContext> {
  // The player's canon, read alongside (never throws; null when nothing is
  // known yet): every prompt that writes "you" shows it. A story from the
  // player's real life (made from what ChatGPT sent) is shown only what such
  // stories set, never what fiction did (the first story, pool stories).
  const aboutReader = fromRealLife(userId, storylineId).then((forRealLife) =>
    readerCanon(userId, { forRealLife })
  );

  // One nested read. This is what PR #22's relational graph was for; the
  // alternative is six hand-written joins that drift apart.
  const storyline = await db.query.storylines.findFirst({
    where: { id: storylineId, userId },
    with: {
      characters: { with: { person: true } },
      relationships: {
        with: { states: { with: { event: true } } },
      },
      events: {
        with: { participants: true },
        orderBy: { narrativeOrder: 'asc' },
      },
      contextEntries: true,
      motifOccurrences: { with: { motif: { with: { persons: true } } } },
    },
  });

  if (!storyline) throw new NotFoundError('Storyline', storylineId);

  // In a fixed order, because the prompts list the cast in it: the rows come
  // back in whatever order Postgres finds them, so the same story could render
  // two different casts (and the first story's guest beats flaked on exactly
  // that). The reader first, then by role, then when they were cast; a story's
  // cast is inserted together, so ties are broken by name and then id.
  const cast = [...storyline.characters].sort(
    (a, b) =>
      Number(b.person.isSelf) - Number(a.person.isSelf) ||
      ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      byCodeUnit(a.person.name, b.person.name) ||
      byCodeUnit(a.id, b.id)
  );

  const characters = cast.map((character) => ({
    id: character.id,
    personId: character.personId,
    name: character.person.name,
    role: character.role,
    description: character.description,
    // Resolved once, here. A storyline-specific voice wins over the person's
    // canonical one; everything downstream just reads `voice`.
    voice: character.voiceProfileOverride ?? character.person.voiceProfile ?? null,
    // How they text follows the person from story to story; a story's own is
    // only read where the person has none. Never the reader's: their replies
    // keep their own plain style.
    texting: character.person.isSelf
      ? null
      : (readTexting(character.person.voiceProfile?.texting) ??
        readTexting(character.voiceProfileOverride?.texting)),
    want: character.want,
    avoids: character.avoids,
    isSelf: character.person.isSelf,
    pronouns: character.person.pronouns ?? null,
  }));

  const relationships = await withStructuralTypes(
    userId,
    characters,
    storyline.relationships.map((relationship): RelationshipContext => {
      // "Current" means the state attached to the latest beat, by the order the
      // story is told in — not by when the row was written. Defining it in one
      // place is the point of this layer.
      // Ascending, so the last is the latest and a consumer can cut the tail
      // off at a playhead without re-sorting.
      const states = [...relationship.states]
        .sort((a, b) => a.event.narrativeOrder - b.event.narrativeOrder)
        .map((state) => ({ narrativeOrder: state.event.narrativeOrder, dynamic: state.dynamic }));

      return {
        id: relationship.id,
        characterAId: relationship.characterAId,
        characterBId: relationship.characterBId,
        relationshipType: null,
        baselineDynamic: relationship.baselineDynamic ?? null,
        currentDynamic: states.at(-1)?.dynamic ?? null,
        states,
      };
    })
  );

  const timeline: BeatContext[] = storyline.events.map((event) => ({
    id: event.id,
    narrativeOrder: event.narrativeOrder,
    title: event.title,
    description: event.description,
    stakes: event.stakes,
    origin: event.origin,
    occurredAt: event.occurredAt?.toISOString() ?? null,
    participantCharacterIds: event.participants.map((c) => c.id),
  }));

  const byCharacterId: Record<string, string[]> = {};
  const storylineLevel: string[] = [];
  for (const entry of storyline.contextEntries) {
    if (entry.characterId) {
      (byCharacterId[entry.characterId] ??= []).push(entry.content);
    } else {
      storylineLevel.push(entry.content);
    }
  }

  // A motif can recur in one storyline through several beats; the prompt only
  // needs to know it is in play.
  const motifs = [
    ...new Map(
      storyline.motifOccurrences.map((occurrence) => [
        occurrence.motif.id,
        {
          id: occurrence.motif.id,
          label: occurrence.motif.label,
          description: occurrence.motif.description,
          personIds: occurrence.motif.persons.map((p) => p.id),
        },
      ])
    ).values(),
  ];

  return {
    storyline: {
      id: storyline.id,
      title: storyline.title,
      setting: storyline.setting,
      tone: storyline.tone,
      arcSummary: storyline.arcSummary,
      targetBeats: storyline.targetBeats,
      openingId: storyline.openingId,
      premiseId: storyline.premiseId,
    },
    characters,
    relationships,
    timeline,
    background: { storylineLevel, byCharacterId },
    motifs,
    ...(await aboutReader.then((canon) => (canon ? { aboutReader: canon } : {}))),
  };
}

/**
 * Fills in `relationshipType` from `personRelationships`.
 *
 * Separate query because the structural fact lives on the *persons* behind the
 * characters, deliberately: two people are siblings regardless of which story
 * you are reading. Joining it in the nested read above is not possible, since
 * the relation runs through a different pair of ids.
 */
async function withStructuralTypes(
  userId: string,
  characters: Array<{ id: string; personId: string }>,
  relationships: RelationshipContext[]
): Promise<RelationshipContext[]> {
  if (relationships.length === 0) return relationships;

  const personIdOf = new Map(characters.map((c) => [c.id, c.personId]));
  const personIds = [...new Set(characters.map((c) => c.personId))];
  if (personIds.length === 0) return relationships;

  const rows = await db
    .select({
      personAId: personRelationships.personAId,
      personBId: personRelationships.personBId,
      relationshipType: personRelationships.relationshipType,
    })
    .from(personRelationships)
    .where(
      and(
        eq(personRelationships.userId, userId),
        or(
          inArray(personRelationships.personAId, personIds),
          inArray(personRelationships.personBId, personIds)
        )
      )
    );

  // Pair tables store the ids sorted, so the lookup key is sorted too.
  const byPair = new Map(
    rows.map((r) => [[r.personAId, r.personBId].sort().join(':'), r.relationshipType])
  );

  return relationships.map((relationship) => {
    const a = personIdOf.get(relationship.characterAId);
    const b = personIdOf.get(relationship.characterBId);
    if (!a || !b) return relationship;
    return {
      ...relationship,
      relationshipType: byPair.get([a, b].sort().join(':')) ?? null,
    };
  });
}

/** The decision loop so far, so a prompt does not offer the same choice twice. */
export async function assembleSessionContext(
  userId: string,
  sessionId: string
): Promise<SessionContext> {
  const session = await db.query.storylineSessions.findFirst({
    where: { id: sessionId, userId },
    with: {
      turns: {
        // A beat set aside for a reply (pauses.ts) is not part of the story told.
        where: { setAsideAt: { isNull: true } },
        orderBy: { turnOrder: 'asc' },
        with: {
          choices: { orderBy: { orderIndex: 'asc' } },
          selectedChoice: true,
          surfaces: { orderBy: { position: 'asc' } },
        },
      },
    },
  });

  if (!session) throw new NotFoundError('Session', sessionId);

  const turns = await resolveTurnSurfaces(db, session.turns);

  return {
    sessionId: session.id,
    storylineId: session.storylineId,
    turns: turns.map((turn) => ({
      turnOrder: turn.turnOrder,
      headline: turn.headline,
      narrativeContent: turn.narrativeContent,
      surfaceLines: turn.surfaces.map(surfaceHistoryLine),
      surfaceTypes: turn.surfaces.map((surface) => surface.type),
      // The options offered: never the reader's own reply.
      choices: offered(turn.choices).map((choice) => ({
        id: choice.id,
        label: choice.label,
        description: choice.description,
      })),
      selectedChoiceLabel: turn.selectedChoice?.label ?? null,
      selectedChoiceReply: turn.selectedChoice?.reply ?? null,
      // Set only for a reply the reader typed, so every other context is as it was.
      ...(turn.selectedChoice?.typed ? { selectedChoiceTyped: true } : {}),
      // Set only for an email beat's reply, so every other context is as it was.
      ...(turn.selectedChoice?.reply && turn.surfaces.some((s) => s.type === EMAIL_TYPE)
        ? { repliedByEmail: true }
        : {}),
      endsEpisode: turn.endsEpisode,
      episodeHook: turn.episodeHook,
      // Set only on a beat someone blocked the reader in (blocks.ts).
      ...(turn.blockedByCharacterId ? { blockedByCharacterId: turn.blockedByCharacterId } : {}),
    })),
  };
}

/**
 * Who the user already knows.
 *
 * Extraction's input, and deliberately a different shape from
 * `StorylineContext` — it has no storyline to describe. Its job is to let the
 * model recognise someone it has seen before, so a person appearing in a second
 * transcript is matched to the existing row rather than duplicated.
 */
export async function assembleUserContext(userId: string): Promise<UserContext> {
  const [persons, motifs] = await Promise.all([
    db.query.persons.findMany({ where: { userId } }),
    db.query.motifs.findMany({ where: { userId } }),
  ]);

  const self = persons.find((p) => p.isSelf);

  return {
    userId,
    self: self ? { id: self.id, name: self.name } : null,
    // sourceContactRef is not projected. It is a hash, it is useless to a
    // prompt, and the model has no business seeing contact identifiers at all.
    persons: persons.map((person) => ({
      id: person.id,
      name: person.name,
      voice: person.voiceProfile ?? null,
    })),
    motifs: motifs.map((motif) => ({
      id: motif.id,
      label: motif.label,
      description: motif.description,
    })),
  };
}
