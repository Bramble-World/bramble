/**
 * The shape of a life (the life game): where it starts, its six stages and how
 * long it runs. One place, so the length can be tuned (the product owner's
 * defaults, 2026-12-18). B1 only starts a life at stage 1; the stage rules and
 * breaks are B3's.
 */

/** Every life starts here. Under 18 is the first stage: school, family, crushes; nothing sexual. */
export const START_AGE = 16;

/** How many decisions a whole life is, about. */
export const LIFE_DECISIONS = 90;

export type LifeStage = {
  /** 1–6, as stored on `storyline_sessions.stage`. */
  stage: number;
  fromAge: number;
  /** Null for the last stage, which runs to the end of the life. */
  toAge: number | null;
};

export const LIFE_STAGES: readonly LifeStage[] = [
  { stage: 1, fromAge: 16, toAge: 17 },
  { stage: 2, fromAge: 18, toAge: 24 },
  { stage: 3, fromAge: 25, toAge: 34 },
  { stage: 4, fromAge: 35, toAge: 49 },
  { stage: 5, fromAge: 50, toAge: 64 },
  { stage: 6, fromAge: 65, toAge: null },
];

export const FIRST_STAGE = 1;
export const LAST_STAGE = LIFE_STAGES.length;

/** "16–17", "65+": how a stage's ages are said to the writer. */
export function stageAges(stage: LifeStage): string {
  return stage.toAge === null ? `${stage.fromAge}+` : `${stage.fromAge} to ${stage.toAge}`;
}

/** The stage an age falls in. Below the start is the first; there is no age past the last. */
export function stageForAge(age: number): LifeStage {
  return (
    LIFE_STAGES.find((s) => age >= s.fromAge && (s.toAge === null || age <= s.toAge)) ??
    LIFE_STAGES[0]
  );
}
