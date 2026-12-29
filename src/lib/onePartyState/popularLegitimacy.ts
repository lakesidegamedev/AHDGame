export const INITIAL_POPULAR_LEGITIMACY = 75;
export const MAX_POPULAR_LEGITIMACY = 100;
export const MIN_POPULAR_LEGITIMACY = 0;

/** Always-on drift target; popular legitimacy regresses toward this value. */
export const POPULAR_RECOVERY_TARGET = 60;

/**
 * Per-turn rate of natural-recovery drift toward POPULAR_RECOVERY_TARGET.
 * Sized so a healthy regime settles over ~150 turns instead of reading as a collapse.
 */
export const POPULAR_RECOVERY_RATE = 0.1;

/** Bleed from weak ruling-party confidence into popular legitimacy. */
export function intraPartyCouplingBleed(partyConfidence: number): number {
  if (partyConfidence >= 30) return 0;
  // Must stay below POPULAR_RECOVERY_RATE (0.1) or the two coupling
  // bleeds form an inescapable death spiral once both scalars cross their
  // thresholds.
  return -0.05;
}

/** Always-on drift toward the resting target. */
export function naturalRecoveryDrift(current: number): number {
  if (current === POPULAR_RECOVERY_TARGET) return 0;
  return current < POPULAR_RECOVERY_TARGET ? POPULAR_RECOVERY_RATE : -POPULAR_RECOVERY_RATE;
}
