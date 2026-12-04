import { env } from '@/env';

/**
 * Who gets stories told in episodes (story-phase.ts), by `EPISODES`: `admins`
 * (the default), `on` (everyone) or `off`, the kill switch. Read only when a
 * story starts; the answer is kept on its playthrough
 * (`storyline_sessions.episodic`), so a story already going keeps its shape
 * whatever the switch says later.
 */
export type EpisodesRollout = 'admins' | 'on' | 'off';

export function episodesCover(isAdmin: boolean, rollout: EpisodesRollout = env.EPISODES): boolean {
  if (rollout === 'off') return false;
  if (rollout === 'on') return true;
  return isAdmin;
}

/**
 * Whether a story of this origin, started now, is told in episodes: pool and
 * ChatGPT stories only. A story for two keeps its length (each side's episodes
 * would fall at different beats), and the first story is never a pool story.
 */
export function startsEpisodic(
  origin: 'seed' | 'reborn' | 'reddit' | 'chatgpt' | 'duet',
  isAdmin: boolean,
  rollout: EpisodesRollout = env.EPISODES
): boolean {
  return origin !== 'duet' && episodesCover(isAdmin, rollout);
}
