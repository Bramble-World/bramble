import type { LifeGroup } from '@/lib/life/groups';
import type { LifeMarks } from '@/lib/life/marks';
import type { NewTurnSurface, ResolvedSurface } from '@/lib/surfaces';
import type { ChoiceAct } from '@/lib/phone/acts';
import type { LifeResult } from '@/lib/life/play';
import type { ChoiceStakes } from '@/lib/life/roll';

export type PublicSession = {
  id: string;
  storylineId: string;
  lastActiveAt: Date;
  /** The highest `events.narrativeOrder` this playthrough has reached. 0 = before everything. */
  playheadOrder: number;
  /** The beat this playthrough was opened at, or null when begun from the top. */
  startedFromEventId: string | null;
  /** When the story's ending was written. Null while it is still going. */
  endedAt: Date | null;
  /** Someone replies later: no next beat until then (pauses.ts). Null when nothing is owed. */
  replyDueAt: Date | null;
  /** That pause's kind (`soon`, `tonight`, `tomorrow`), set with `replyDueAt`. */
  replyDueKind: string | null;
  /** Told in episodes (story-phase.ts), decided when it started. */
  episodic: boolean;
  /** On the shelf for the player's own story (the season swap); never `current` while set. */
  shelvedAt: Date | null;
  /** When a shelved season was taken up again: its break is over, and the next beat free. */
  resumedAt: Date | null;
  /** Replaced (a first story) or dropped from the shelf: never played again. */
  droppedAt: Date | null;
};

export type PublicChoice = {
  id: string;
  turnId: string;
  label: string;
  description: string | null;
  /** The text the reader sends by picking it. Null for an action. */
  reply: string | null;
  /** A big fork's option only (the life game): its hint, in words. Null or absent otherwise. */
  hint?: string | null;
  /**
   * What picking it does in a phone app, with `surface` as an index into the
   * turn's resolved `surfaces`; null when it does nothing there, or when what
   * it acts on can't be shown.
   */
  act: ChoiceAct | null;
  orderIndex: number;
  /**
   * The reader's own reply, typed rather than picked (`turn_choices.typed`):
   * `reply` holds their words. Only ever a turn's answer, never offered.
   */
  typed?: boolean;
};

export type PublicTurn = {
  id: string;
  sessionId: string;
  turnOrder: number;
  narrativeContent: string;
  /** The one-sentence hook. Null on turns written before turns had one. */
  headline: string | null;
  /** The story's last beat: no choices, never answered. */
  isEnding: boolean;
  selectedChoiceId: string | null;
  respondedAt: Date | null;
  /** The reply to this beat's answer comes later (pauses.ts). Null for nearly every beat. */
  replyLater?: string | null;
  /** Set aside by the reply sweep for a reply that came due (pauses.ts). Null for nearly every beat. */
  setAsideAt?: Date | null;
  /** In an episodic playthrough, this beat's episode (1–4). Null otherwise. */
  episode?: number | null;
  /** This beat ends its episode: the app shows the break once it's answered. */
  endsEpisode?: boolean;
  /** The hook it ends on, for the break. */
  episodeHook?: string | null;
  /**
   * A life's beat only (the life game): the character's age and the date in
   * the life when it happens (`YYYY-MM-DD`), and the whole months since the
   * beat before. Null or absent on every story's beat.
   */
  age?: number | null;
  lifeDate?: string | null;
  jumpMonths?: number | null;
  /** A life's beat only: what kind of situation it is (`LIFE_KINDS`); `fork` for a big fork. */
  lifeKind?: string | null;
  /** A life's beat only: what the server decided it is (`LifeMarks`, src/lib/life/marks.ts). */
  lifeMarks?: unknown;
  /**
   * A life's beat only: what came of the choice answered just before it, as
   * the app is told (`lifeResult`). Set by the reader (`withLifeResults`);
   * null on a life's first beat and until that choice's consequences are in.
   */
  result?: LifeResult | null;
  /**
   * In a life: this is the beat the twist came out on (`twistReveals`). Set
   * by the reader beside `result`; absent on every other beat.
   */
  revealsTwist?: true;
};

/**
 * A turn always travels with its options; one without the other is not usable.
 * Its surfaces travel too, already resolved — empty for a text-only beat.
 */
export type TurnWithChoices = PublicTurn & {
  choices: PublicChoice[];
  surfaces: ResolvedSurface[];
};

/** Everything needed to open a turn. Surfaces are validated before they get here. */
export type NewTurn = {
  headline: string | null;
  /** True for the story's last beat, which must offer no choices. */
  isEnding?: boolean;
  /** Written without spending energy (the first beat of a next story). */
  free?: boolean;
  /** Written by the reply sweep: a pause's reply or a morning text (`storyTurns.writtenBySweep`). */
  writtenBySweep?: boolean;
  /** The story pauses after this beat (pauses.ts). */
  replyLater?: 'soon' | 'tonight' | 'tomorrow';
  /** In an episodic playthrough, the episode this beat is in. */
  episode?: number;
  /** This beat ends its episode, on `episodeHook`. Never with `isEnding`. */
  endsEpisode?: boolean;
  episodeHook?: string | null;
  /** Someone blocks the reader in this beat, for the rest of the story (blocks.ts): who. */
  blockedByCharacterId?: string | null;
  /**
   * A life's beat (the life game): when it happens, and where that leaves the
   * life's clock. Written with the beat, and the session's clock moved to it
   * in the same transaction (`openTurn`).
   */
  life?: {
    age: number;
    stage: number;
    date: string;
    jumpMonths: number;
    kind: string;
    /** A fork given up on: its slot is used (`story_turns.life_fork_spent`). */
    forkSpent?: boolean;
    /** This beat reveals the life's twist (`twist_revealed_at`). */
    revealsTwist?: boolean;
    /** The crisis record as of this beat (`life_crises`). */
    crises?: Record<string, number>;
    /** The life's group chats as of this beat (`life_groups`), when it started or added to one. */
    groups?: LifeGroup[];
    /** What the server decided this situation is (`story_turns.life_marks`). */
    marks?: LifeMarks | null;
    /** Who in the cast dies in this situation (`deathDue`): stamped with the beat. */
    died?: { characterId: string };
  };
  narrativeContent: string;
  choices: NewChoice[];
  surfaces: NewTurnSurface[];
};

/** Order is positional — the caller's array order becomes `orderIndex`. */
export type NewChoice = {
  label: string;
  description?: string;
  /** The text the reader sends by picking it. Absent for an action. */
  reply?: string;
  /** What picking it does in a phone app, by the position of its surface in `surfaces`. */
  act?: ChoiceAct;
  /** A life's choice: what the writer marked it as, for the roll (`roll.ts`). */
  stakes?: ChoiceStakes;
  /** A big fork's option (the life game, forks.ts): its hint, when it has one, and the fact picking it makes. */
  hint?: string | null;
  fact?: string;
};
