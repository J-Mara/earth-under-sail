/**
 * Fast-forwarding: sail the boat through a stretch of time as quickly as the
 * computer can, using exactly the same physics as normal sailing.
 *
 * This is how a voyage "keeps going" while the page is closed or in the
 * background: on return, the time away is sailed through in one burst, with
 * the wind and sea that actually occurred along the way.
 */

import type { World } from './world';

/** Simulated seconds advanced between checks of the clock and the data. */
const CHUNK_SECONDS = 5;

export type CatchUpProgress =
  /** The world's clock has reached the target. */
  | 'done'
  /** Stopped because conditions for the next stretch are not loaded yet. */
  | 'waiting'
  /** Ran out of time budget for this call; call again. */
  | 'working';

/**
 * Advance `world` towards `targetTime` (ms), stopping after roughly
 * `budgetMs` of real time so the page stays responsive.
 *
 * @param ready reports whether conditions are available at a simulation time
 *   for the boat's current position. Checked before each chunk.
 */
export function advanceTowards(
  world: World,
  targetTime: number,
  ready: (time: number) => boolean,
  budgetMs: number,
  clock: () => number = () => performance.now(),
): CatchUpProgress {
  const deadline = clock() + budgetMs;
  for (;;) {
    const remaining = (targetTime - world.time) / 1000;
    if (remaining <= 0.02) return 'done';
    const chunk = Math.min(remaining, CHUNK_SECONDS);
    if (!ready(world.time) || !ready(world.time + chunk * 1000)) return 'waiting';
    world.advance(chunk);
    if (clock() >= deadline) return 'working';
  }
}
