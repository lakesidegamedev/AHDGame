/**
 * Subsidiary-corporations constants (feature-gated).
 *
 * Turn scale: 1 turn ≈ 1 real hour (hourly cron), 48 turns = 1 game year.
 */

/**
 * Voting-power threshold a parent must exceed to formalize / manage a subsidiary.
 * Must stay in sync with SUBSIDIARY_OWNERSHIP_THRESHOLD_PERCENT in
 * corporateOwnership.ts (both express "> this % of VOTING power").
 */
export const SUBSIDIARY_FORMALIZATION_THRESHOLD_PERCENT = 50;

/** Anti-flip-flap: min turns between formalize and release (≈1 real day). */
export const SUBSIDIARY_MIN_AGE_TURNS = 24;

/** One capital injection ≤ 75% of parent liquid capital. */
export const SUBSIDIARY_CAPITAL_INJECTION_MAX_PCT_OF_PARENT_LIQUID = 0.75;
/** Per-subsidiary cooldown between capital injections (0 = no wait between turns). */
export const SUBSIDIARY_CAPITAL_INJECTION_COOLDOWN_TURNS = 0;

/** Spin-off cooldown per parent (1 game day / 24 turns). */
export const SPIN_OFF_COOLDOWN_TURNS = 24;
/** Spin-off modest fixed cost in ₳ (anchor units). */
export const SPIN_OFF_BASE_COST_ANCHOR = 500_000;
/**
 * Spin-off additional per-sector transfer fee in ₳, charged for each
 * sector of the chosen type moved into the new corp. Total cost is
 * SPIN_OFF_BASE_COST_ANCHOR + SPIN_OFF_PER_SECTOR_COST_ANCHOR × (# sectors moved).
 */
export const SPIN_OFF_PER_SECTOR_COST_ANCHOR = 100_000;

/** Total spin-off cost in ₳ for moving `sectorCount` sectors. */
export function spinOffCostAnchor(sectorCount: number): number {
  return SPIN_OFF_BASE_COST_ANCHOR + SPIN_OFF_PER_SECTOR_COST_ANCHOR * Math.max(0, sectorCount);
}

/**
 * Turns left before this parent may spin off again.
 *
 * The command refuses a spin-off while this is above zero, and the UI shows the
 * same number, so the countdown a player reads is the countdown that blocks
 * them. Returns 0 when no spin-off has been recorded.
 */
export function spinOffCooldownTurnsRemaining(
  lastSpinOffTurn: number | null | undefined,
  currentTurn: number
): number {
  if (lastSpinOffTurn == null) return 0;
  return Math.max(0, SPIN_OFF_COOLDOWN_TURNS - (currentTurn - lastSpinOffTurn));
}

// Synergy constants intentionally omitted (deferred, separate flag).
