/**
 * Tuning constants for NPP corporation behaviour.
 *
 * Extracted verbatim from nppCorporationBehavior.ts so that file stays under
 * the 2000 LOC architecture cap. Values and comments are unchanged; every
 * constant is re-exported from the behaviour module for existing importers.
 */
import { inTrialReopen } from "@/lib/turn/npp/rules/trialReopen";
import type { CeoArchetype } from "@/lib/npp/ceoArchetype";

/**
 * Largest share of a sector's gross margin that may be spent on growth before an
 * NPP stops expanding it. Half leaves the other half to cover corporate
 * overhead and still return a profit.
 */
export const GROWTH_COST_MARGIN_SHARE = 0.5;

// Plants reinvestment converts the existing growth judgement into purchased
// replacement and growth capacity, bounded by fill, headroom, cash, and queue
// rails. Aggression is the calibration knob; the other values are safety caps.
export const NPP_REINVEST_AGGRESSION = 1.0;
/** Minimum evidence of demand before buying more capacity. */
export const NPP_REINVEST_MIN_FILL = 0.85;
/** Queue depth is a storage bound; replacement size carries the cadence. */
export const NPP_REINVEST_MAX_QUEUE_DEPTH = 20;
/**
 * Stop tiny replacement orders sooner than the storage bound. It also sets how
 * many per-turn growth steps may be in flight at once (this many times
 * `NPP_GROWTH_MAX_STEP_OF_RUN` of run capacity), counted in pending UNITS so a
 * replacement-sized slice cannot use up a growth slot.
 */
export const NPP_REINVEST_MAX_GROWTH_QUEUE_DEPTH = 2;
/**
 * Growth builds from nothing, like a player's `buildCapacity` — it is NOT gated
 * or sized by a stored market pool. A plant that is profitable, selling
 * through its output (fill >= MIN_FILL) and in a market that is not glutted
 * grows by deploying this share of its post-floor surplus into capacity each
 * turn it can. The per-sector affordability rail and the cash floor bound the
 * spend; a selling-out plant that overbuilds sees fill fall and stops.
 */
export const NPP_GROWTH_DEPLOY_FRACTION = 0.5;
/**
 * Minimum state shortage score for a growth build — do not add capacity to a
 * glutted market. Mirrors the stranded-decay glut threshold: at or below this
 * the plant is shrinking, not growing.
 */
export const NPP_GROWTH_MIN_SHORTAGE = 0.85;
/**
 * Minimum nameplate utilization (runUnits / capitalStock) for a growth build.
 * Sell-through (fill) alone is not enough: a plant that runs 1,000 of a
 * 100,000,000 nameplate and sells all 1,000 has fill 1 but is 99.999% idle, and
 * adding capacity there is pure waste. Growth requires the plant to be actually
 * near capacity AND selling out before it buys more.
 */
export const NPP_GROWTH_MIN_UTILIZATION = 0.85;
/**
 * NPP-run plants add no growth capacity in a sector whose demand throttle is
 * below this share of capacity: the market is not buying what the plant already
 * makes, so more capacity only adds payroll and upkeep on idle units.
 * Replacement of worn capacity is unaffected.
 */
export const NPP_GROWTH_MIN_THROTTLE = 0.9;
/**
 * Per-turn growth ceiling as a fraction of the capacity the plant actually RUNS.
 * The demand anchor: a plant's proven
 * throughput is the honest read on how much more it can sell, so it grows by up
 * to this share of run capacity a turn and reassesses next turn (a player adds a
 * chunk to a selling-out plant, not 10,000x it because they hold cash). Growth
 * compounds over turns and self-limits — a plant that outruns its demand sees
 * fill/utilization fall and stops. Floored at one unit so an existing small plant can
 * still take a first step.
 */
export const NPP_GROWTH_MAX_STEP_OF_RUN = 0.5;
/** A cash-rich conglomerate expands several owned plants a turn, as a player would. */
export const NPP_REINVEST_MAX_SECTORS_PER_TURN = 4;
/** Maintenance may use a cash share even below the discretionary entry floor. */
export const NPP_REINVEST_MAINTENANCE_CASH_SHARE = 0.25;

// Anchor-denominated rails gate expansion, dividends, and growth capex. Their
// ratios preserve a cash buffer while fitting the 1953 economy scale.
export const CASH_FLOOR = 200_000; // Never spend below this
export const EXPANSION_COST = 500_000;
export const EXPANSION_MIN_CASH = 625_000; // Need this much above floor to expand
export const EXPANSION_MIN_MARGIN = 15; // Corp-level avg margin must be healthy

/**
 * Every market entry path shares one corporation cohort slot per eight turns.
 * A shortage changes target priority and financing, never expansion frequency.
 * Each eligible corporation can add at most one site in its slot, and capacity
 * still waits half the normal build lead time.
 */
/** One decision can found only one sector, even with several shortages. */
export const NPP_SHORTAGE_ENTRIES_PER_TURN = 1;

/**
 * Founding build size as a fraction of surplus, not a single facility. A player
 * entering a market does not stop at one plant — they follow the entry with a
 * `buildCapacity` order scaled to their cash and the shortage. An NPP founds at
 * the same scale, committing this share of its post-floor, post-fee surplus to
 * the first build (still capped by the market's unmet demand, still floored
 * at one facility). Kept below 1 so a single founding bet never zeroes the
 * treasury or starves reinvestment. Fixes the "$2M treasury funds one plant"
 * under-deployment.
 */
export const NPP_FOUNDING_DEPLOY_FRACTION = 0.6;

/**
 * Extraction founds against DEPOSITS, not local demand, so it has no
 * demand-headroom cap. This bounds how big a single new-mine founding may be, in
 * facility quanta, so a cash-rich miner seeds a real mine without dumping its
 * whole treasury into one unproven deposit. The state deposit haircut caps
 * actual output, and the reinvestment growth leg deepens the mine over turns if
 * it sells. See the extraction branch of the founding sizing.
 */
export const NPP_EXTRACTION_FOUNDING_MAX_FACILITIES = 8;

/** Per-step unit ceiling for NPP founding and reinvestment, independent of the player order cap. */
export const NPP_MAX_BUILD_UNITS_PER_ORDER = 10_000_000;

// Archetypes may scale the rails but never remove the minimum buffer.
export const SAFE_CASH_FLOOR_MIN = 100_000; // an aggressive floor still leaves a buffer
export const MAX_DIVIDEND_RATE = 12; // cap any archetype-boosted payout

/** Default archetype for corps whose CEO NPP can't be resolved (legacy / mid-migration). */
export const DEFAULT_ARCHETYPE: CeoArchetype = "cautious";

// Glut response uses fill as the linear signal and a wide restart band.
export const GLUT_MOTHBALL_FILL_THRESHOLD = 0.25;
export const GLUT_MOTHBALL_PRICE_RATIO = 0.65;
export const GLUT_RESTART_PRICE_RATIO = 0.9;

/**
 * Consecutive P&L-losing turns before an NPP corp mothballs a cost-bleeding
 * plant (demand audit step 5). Fill-based machinery cannot see a plant that
 * sells everything yet loses money on costs — live, 248 of 254 losing plants
 * clear above the mothball fill gate — so chronicity on measured P&L is the
 * trigger. 12 turns matches the stranded-divest chronic window: long enough
 * that an investing corp's lumpy capex turns never trip it, short enough to
 * stop the bleed within half a game year.
 */
export const COST_MOTHBALL_LOSS_TURNS = 12;

/**
 * Turns an autopilot corporation leaves a sector running after its owner
 * restarted it by hand. Covers every autopilot mothball path (glut, floor-stuck,
 * chronic cost loss); the owner can still mothball the sector themselves.
 */
export const MANUAL_RESTART_GRACE_TURNS = 24;

/** True while a sector's owner-restart grace holds off automatic mothballing. */
export function inManualRestartGrace(
  sector: { manualReactivatedTurn?: number | null },
  turn: number
): boolean {
  const restarted = sector.manualReactivatedTurn;
  return restarted != null && turn < restarted + MANUAL_RESTART_GRACE_TURNS;
}

/** True while an owner restart or a trial reopening holds off every automatic closing rule. */
export function inRestartGrace(
  sector: { manualReactivatedTurn?: number | null; trialReopenedTurn?: number | null },
  turn: number
): boolean {
  return inManualRestartGrace(sector, turn) || inTrialReopen(sector, turn);
}

/** First turn autopilot may mothball the sector again, or null when no grace applies. */
export function manualRestartGraceEndsTurn(sector: {
  manualReactivatedTurn?: number | null;
}): number | null {
  const restarted = sector.manualReactivatedTurn;
  return restarted == null ? null : restarted + MANUAL_RESTART_GRACE_TURNS;
}

/**
 * Ordinary (non-essential-shortage) NPP foundings require the target's peak
 * output shortage score above this bar (demand audit step 5). The growth
 * governor already treats ≤0.85 as glut worth shrinking out of; founding
 * into the same market would build the loser the governor is trying to
 * shed. Peak, not mean, so a mixed plant with one healthy leg still founds.
 * A score of exactly 0 means no leg was priced (early-world thin markets) —
 * fail open, never block on missing signal. The essential-shortage override
 * (≥ ESSENTIAL_SHORTAGE_SCORE) bypasses this entirely.
 */
export const ORDINARY_ENTRY_MIN_SHORTAGE = 0.85;

/** Per-turn wage step toward the target. 0.02 × ~4 turns reaches the shortage premium. */
export const NPP_WAGE_STEP = 0.02;
export const NPP_WAGE_BASELINE = 1;
export const NPP_WAGE_SHORTAGE_TARGET = 1.08;
export const NPP_WAGE_GLUT_TARGET = 0.95;

/**
 * Engine 6 R&D maintenance. Any positive R&D budget earns the flat per-turn
 * base gain (`RD_BASE_GAIN_PER_TURN`), which against 3% decay settles rdScore
 * above the quality tech reference. A thin-margin or loss-making corp keeps
 * this token budget instead of zero, so quality does not decay into a spiral.
 */
export const NPP_RD_MAINTENANCE_BUDGET_MIN = 1;
export const NPP_RD_MAINTENANCE_SHARE = 0.001;

/**
 * Share of a cell's unmet demand, net of capacity already under construction,
 * that all NPP corporations together may order as new capacity in one turn
 * (founding plus expansion). The gap only closes as plants come online, so
 * ordering all of it at once overshoots by the number of builders that read
 * it; half a turn closes a real shortage in a handful of turns, never orders
 * more than the open gap, and lets each reading correct the next step.
 */
export const NPP_PACE_UNMET_SHARE = 0.5;

/**
 * Plants all NPP corporations together may order in one cell per turn when its
 * gap cannot be read. A measured gap is paced by NPP_PACE_UNMET_SHARE alone.
 */
export const NPP_PACE_UNREADABLE_GAP_PLANTS = 6;
