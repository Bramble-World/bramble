import { sweepCastTiers } from '@/lib/services/life/cast.sweep';
import { runSweep } from './run';

/**
 * Judges the casts of stories that have ended into main, supporting and
 * extra (life state, behind `LIFE_STATE`). Every five minutes.
 *
 * Its own job rather than part of the ending sweep, so a slow run of model
 * calls here never pushes the endings past their timeout. Bounded per run, and
 * each session to `CAST_MAX_ATTEMPTS` in all.
 */
void runSweep('cast-sweep', () => sweepCastTiers());
