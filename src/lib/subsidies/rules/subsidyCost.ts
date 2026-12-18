import { TURNS_PER_DAY, TURNS_PER_YEAR } from "@/lib/constants/turnTime";

/** Fixed margin bonus applied per qualifying subsidy (percentage points). */
export const SUBSIDY_MARGIN_BONUS = 7.5;

/** Fiscal inefficiency premium on top of the delivered corporate margin benefit. */
const SUBSIDY_DEADWEIGHT_FACTOR = 1.4;

/**
 * Multiplier converting annualized qualifying sector revenue into annual
 * fiscal subsidy cost (`SUBSIDY_MARGIN_BONUS / 100 * SUBSIDY_DEADWEIGHT_FACTOR`).
 */
export const SUBSIDY_COST_MULTIPLIER = (SUBSIDY_MARGIN_BONUS / 100) * SUBSIDY_DEADWEIGHT_FACTOR;

/** Financial days per game year (`48 turns / 24 turns per day = 2`). */
const SUBSIDY_GAME_DAYS_PER_YEAR = TURNS_PER_YEAR / TURNS_PER_DAY;

/**
 * Annualize a sector's stored daily economic revenue (`revenue` or
 * `realizedRevenue`, recorded on a 24-turn financial-day basis) to a
 * 48-turn game year.
 */
export function annualizeDailySectorRevenue(dailyRevenue: number): number {
  if (!Number.isFinite(dailyRevenue) || dailyRevenue <= 0) return 0;
  return dailyRevenue * SUBSIDY_GAME_DAYS_PER_YEAR;
}

/**
 * Compute annualized fiscal subsidy cost from total daily qualifying sector
 * revenue and subsidy intensity percentage (`0..200`, default `100`).
 */
export function annualSubsidyCostFromDailyRevenue(
  dailySubsidizedRevenue: number,
  intensityPercent = 100
): number {
  const annualRevenue = annualizeDailySectorRevenue(dailySubsidizedRevenue);
  if (annualRevenue === 0) return 0;
  const clampedIntensity = Number.isFinite(intensityPercent)
    ? Math.max(0, Math.min(200, intensityPercent))
    : 100;
  return annualRevenue * SUBSIDY_COST_MULTIPLIER * (clampedIntensity / 100);
}
