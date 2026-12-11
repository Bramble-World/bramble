import type { TextingProfile } from '@/lib/voices/texting';
import type { ReaderCanon } from '@/lib/life/canon';
import { Dynamic } from '../storylines/storylines.types';
import { VoiceProfile } from '../persons/persons.types';

/**
 * Everything a prompt needs to know about a storyline.
 *
 * Three properties are deliberate and worth keeping:
 *
 * 1. **Fully JSON-serialisable.** No drizzle row types, no `Date`s. That lets a
 *    fixture be checked in and compared, and keeps prompt renderers pure.
 * 2. **Derived values are resolved here, once.** Effective voice, current
 *    dynamic, participant ids. Re-deriving them in each prompt is how four
 *    prompts end up disagreeing about what "current" means.
 * 3. **It structurally cannot leak raw messages.** Everything in it came out of
 *    a database that never holds any, which is a real invariants.md §1 property
 *    rather than a convention to remember.
 */
export type StorylineContext = {
  storyline: {
    id: string;
    title: string;
    setting: string | null;
    tone: string | null;
    arcSummary: string | null;
    /** The soft length budget; see `endingBounds`. */
    targetBeats: number;
    /** The scripted opening it was written from: set only on the first story, which ends exactly on its `targetBeats` (`FIRST_STORY_BEATS`). */
    openingId: string | null;
    /** With `openingId`, the premise behind the opening (premises.ts), when recorded: its season arc. */
    premiseId?: string | null;
  };
  characters: CharacterContext[];
  relationships: RelationshipContext[];
  timeline: BeatContext[];
  /** Backstory the story implies but never states. */
  background: {
    storylineLevel: string[];
    byCharacterId: Record<string, string[]>;
  };
  motifs: MotifContext[];
  /**
   * The player's canon (`src/lib/life/canon.ts`): what earlier stories
   * established about "you", read for every player. Absent or null, every
   * prompt says nothing is established yet.
   */
  aboutReader?: ReaderCanon | null;
};

export type CharacterContext = {
  id: string;
  personId: string;
  name: string;
  role: 'protagonist' | 'antagonist' | 'supporting';
  description: string | null;
  /** `voiceProfileOverride` when this story deviates, else the person's own. */
  voice: VoiceProfile | null;
  /**
   * How they text (`src/lib/voices/texting.ts`): the person's, else this
   * story's; null for the reader and for anyone without one yet. Optional so a
   * context built by hand (tests, the lab) needn't say.
   */
  texting?: TextingProfile | null;
  /**
   * What they are trying to get, and what they steer around.
   *
   * The difference between a character who can act and one who can only reply.
   * Voice governs how someone speaks; this governs whether they have anything
   * of their own to bring into a scene.
   */
  want: string | null;
  avoids: string | null;
  isSelf: boolean;
  /**
   * 'he', 'she' or 'they' when the reader said which — the iPhone's naming
   * screen does. Null for everyone an import created, and the model then reads
   * it from the story as it always has.
   */
  pronouns?: 'he' | 'she' | 'they' | null;
};

export type RelationshipContext = {
  id: string;
  characterAId: string;
  characterBId: string;
  /** The persistent, structural fact — "siblings" — from personRelationships. */
  relationshipType: string | null;
  /** How things stood at the story's outset. */
  baselineDynamic: Dynamic | null;
  /** The latest state, by the narrative order of the event that caused it. */
  currentDynamic: Dynamic | null;
  /**
   * Every recorded state and the beat that caused it, ascending.
   *
   * `currentDynamic` is the latest of these overall, which is what the arc and
   * consequence stages want. The turn stage wants the latest as of where the
   * reader has actually got to, and cannot recompute that from a single
   * collapsed value — so the history is carried rather than thrown away.
   */
  states: Array<{ narrativeOrder: number; dynamic: Dynamic }>;
};

export type BeatContext = {
  id: string;
  narrativeOrder: number;
  title: string;
  description: string;
  stakes: string | null;
  origin: 'extracted' | 'conversation_generated';
  occurredAt: string | null;
  participantCharacterIds: string[];
};

export type MotifContext = {
  id: string;
  label: string;
  description: string | null;
  personIds: string[];
};

/** The decision loop so far, for a prompt that must not repeat itself. */
export type SessionContext = {
  sessionId: string;
  storylineId: string;
  turns: Array<{
    turnOrder: number;
    headline: string | null;
    narrativeContent: string;
    /** One line per surface the turn was shown on, so the next beat remembers the texts. */
    surfaceLines: string[];
    /**
     * The type of each surface it was shown on (`turn_surfaces.type`), so the
     * writer can tell how long since a beat came in a phone app. Absent where
     * a caller doesn't read it.
     */
    surfaceTypes?: string[];
    /** What was offered, and which was taken. Null while awaiting an answer. */
    choices: Array<{ id: string; label: string; description: string | null }>;
    selectedChoiceLabel: string | null;
    /** The text the reader sent by that choice, word for word. Null for an action. */
    selectedChoiceReply: string | null;
    /**
     * That reply was typed in the reader's own words, not picked
     * (`turn_choices.typed`): prompts quote it as data (`renderTypedReply`).
     * Absent otherwise.
     */
    selectedChoiceTyped?: boolean;
    /** That reply answered an email (post), not a text. Absent otherwise. */
    repliedByEmail?: boolean;
    /** This beat ended its episode (an episodic story only; story-phase.ts). */
    endsEpisode?: boolean;
    /** The hook it ended on. */
    episodeHook?: string | null;
    /** Someone blocked the reader in this beat, for the rest of the story (blocks.ts): who. Absent otherwise. */
    blockedByCharacterId?: string;
  }>;
};

/**
 * What extraction has to work with, which is deliberately not a StorylineContext.
 *
 * Extraction has no storyline yet — that is the thing it produces — so forcing
 * it through the same shape would mean an optional-everything type that pretends
 * two genuinely different inputs are the same. What it needs instead is who the
 * user already knows, so a person who appears in a second transcript is matched
 * to the row that already exists rather than duplicated.
 */
export type UserContext = {
  userId: string;
  self: { id: string; name: string } | null;
  persons: Array<{ id: string; name: string; voice: VoiceProfile | null }>;
  motifs: Array<{ id: string; label: string; description: string | null }>;
};
