/**
 * Portfolio diversification & concentration rebalance rules.
 *
 * Goals:
 * 1. Reward corporations whose sector book value is genuinely diversified across
 *    distinct sector types (value-weighted effective sector count, so tiny stub
 *    sites cannot game the bonus).
 * 2. Apply a progressive book-value discount to hyper-concentrated national
 *    positions (>35% national share), producing a slight/neutral effect on most
 *    firms, a moderate reduction on mega-corps, and a strong incentive to
 *    diversify or divest.
 * 3. Pair valuation incentives with market-power redistribution: a convex
 *    coordination surcharge on >50% national monopolies and a build-cost
 *    discount for diversified challengers entering sectors where they hold <20%.
 *
 * Note: This module adjusts going-concern portfolio book valuation (`corpSectorNPV`)
 * only. Salvage/exit/dissolution floor (`sectorBookValueAnchor`) is untouched so
 * no-mint liquidation invariants remain intact.
 */

export const SECTOR_DIVERSIFICATION_LOG_COEFF = 0.045;
export const SECTOR_DIVERSIFICATION_MAX_BONUS = 0.12;

export const SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT = 35;
export const SECTOR_CONCENTRATION_MAX_BOOK_DISCOUNT = 0.28;
export const SECTOR_CONCENTRATION_BOOK_EXPONENT = 1.5;

export const SECTOR_PORTFOLIO_MIN_MULTIPLIER = 0.72;
export const SECTOR_PORTFOLIO_MAX_MULTIPLIER = 1.12;

export const CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT = 20;
export const CHALLENGER_DIVERSIFICATION_MAX_BUILD_DISCOUNT = 0.18;

export const MEGA_CONCENTRATION_SURCHARGE_THRESHOLD_PCT = 50;
export const MEGA_CONCENTRATION_MAX_REVENUE_SURCHARGE = 0.08;
export const MEGA_CONCENTRATION_SURCHARGE_EXPONENT = 1.5;

export interface PortfolioSectorBookInput {
  sectorType: string;
  /** Non-negative going-concern sector value (anchor or local, same unit across entries). */
  value: number;
  /** Optional national market share percentage (0..100) for this sector's (country, sectorType). */
  nationalSharePct?: number | null;
}

export interface SectorPortfolioBookAdjustment {
  /** Value-weighted effective number of distinct sector types (1 / HHI_corp). */
  effectiveSectorCount: number;
  /** Additive diversification bonus in [0, SECTOR_DIVERSIFICATION_MAX_BONUS]. */
  diversificationBonus: number;
  /** Value-weighted concentration haircut in [0, SECTOR_CONCENTRATION_MAX_BOOK_DISCOUNT]. */
  concentrationDiscount: number;
  /** Final bounded multiplier applied to aggregate sector book value. */
  netMultiplier: number;
}

function clampFinite(value: number | null | undefined, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Progressive book-value discount for a single sector position based on its
 * national share (0 at <=35%, convex ramp to 28% at 100%).
 */
export function sectorConcentrationBookDiscount(
  nationalSharePct: number | null | undefined
): number {
  const share = clampFinite(nationalSharePct, 0, 100);
  if (share <= SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT) return 0;
  const excess =
    (share - SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT) /
    (100 - SECTOR_CONCENTRATION_BOOK_THRESHOLD_PCT);
  return (
    SECTOR_CONCENTRATION_MAX_BOOK_DISCOUNT * Math.pow(excess, SECTOR_CONCENTRATION_BOOK_EXPONENT)
  );
}

/**
 * Computes the portfolio-level book-value multiplier for a corporation's sectors.
 *
 * Uses value-weighted effective sector count (`N_eff = 1 / sum(w_t^2)`) so a corp
 * cannot game diversification with tiny 0.1% stub sites, while genuinely balanced
 * multi-sector portfolios earn up to +12% book-value recognition.
 */
export function computeSectorPortfolioBookMultiplier(
  sectors: readonly PortfolioSectorBookInput[]
): SectorPortfolioBookAdjustment {
  const positive = sectors
    .map((s) => ({
      sectorType: s.sectorType,
      value: typeof s.value === "number" && Number.isFinite(s.value) ? Math.max(0, s.value) : 0,
      nationalSharePct: s.nationalSharePct ?? 0,
    }))
    .filter((s) => s.value > 0);

  if (positive.length === 0) {
    return {
      effectiveSectorCount: 0,
      diversificationBonus: 0,
      concentrationDiscount: 0,
      netMultiplier: 1,
    };
  }

  const totalValue = positive.reduce((sum, s) => sum + s.value, 0);
  const valueByType = new Map<string, number>();
  let weightedDiscount = 0;

  for (const s of positive) {
    valueByType.set(s.sectorType, (valueByType.get(s.sectorType) ?? 0) + s.value);
    weightedDiscount +=
      (s.value / totalValue) * sectorConcentrationBookDiscount(s.nationalSharePct);
  }

  let hhi = 0;
  for (const typeVal of valueByType.values()) {
    const w = typeVal / totalValue;
    hhi += w * w;
  }

  const effectiveSectorCount = hhi > 0 ? 1 / hhi : 1;
  const diversificationBonus = Math.min(
    SECTOR_DIVERSIFICATION_MAX_BONUS,
    Math.max(0, SECTOR_DIVERSIFICATION_LOG_COEFF * Math.log(Math.max(1, effectiveSectorCount)))
  );

  const netMultiplier = Math.max(
    SECTOR_PORTFOLIO_MIN_MULTIPLIER,
    Math.min(SECTOR_PORTFOLIO_MAX_MULTIPLIER, 1 + diversificationBonus - weightedDiscount)
  );

  return {
    effectiveSectorCount,
    diversificationBonus,
    concentrationDiscount: weightedDiscount,
    netMultiplier,
  };
}

/**
 * Build-cost multiplier (< 1.0 = discount) for a diversified challenger entering
 * or expanding in a sector where it currently holds less than 20% national share.
 *
 * Requires operating in at least one other distinct sector type so the discount
 * rewards cross-sector diversification and entry against entrenched monopolies.
 */
export function getDiversifiedChallengerBuildMultiplier(args: {
  targetSectorSharePct: number | null | undefined;
  distinctOtherSectorTypes: number;
}): number {
  const otherTypes = Math.max(0, Math.floor(args.distinctOtherSectorTypes || 0));
  if (otherTypes < 1) return 1;
  const share = clampFinite(args.targetSectorSharePct, 0, 100);
  if (share >= CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT) return 1;
  const fraction =
    (CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT - share) / CHALLENGER_DIVERSIFICATION_MAX_SHARE_PCT;
  return 1 - CHALLENGER_DIVERSIFICATION_MAX_BUILD_DISCOUNT * fraction;
}

/**
 * Progressive coordination surcharge (fraction of hourly revenue) on ultra-dominant
 * national sector positions (>50% national share), ramping convexly to 8% at 100%.
 */
export function getMegaConcentrationCoordinationSurcharge(
  nationalSharePct: number | null | undefined
): number {
  const share = clampFinite(nationalSharePct, 0, 100);
  if (share <= MEGA_CONCENTRATION_SURCHARGE_THRESHOLD_PCT) return 0;
  const excess =
    (share - MEGA_CONCENTRATION_SURCHARGE_THRESHOLD_PCT) /
    (100 - MEGA_CONCENTRATION_SURCHARGE_THRESHOLD_PCT);
  return (
    MEGA_CONCENTRATION_MAX_REVENUE_SURCHARGE *
    Math.pow(excess, MEGA_CONCENTRATION_SURCHARGE_EXPONENT)
  );
}

export const CHALLENGER_REDISTRIBUTION_MAX_SHARE_PCT = 25;
export const CHALLENGER_REDISTRIBUTION_MAX_REVENUE_BOOST = 0.3;

export interface SectorRedistributionMember {
  sectorId: string;
  /** Non-negative hourly revenue (anchor) for this sector site. */
  hourlyRevenue: number;
  /** Older monopoly charges folded into the pool, as a share of revenue (0..1). */
  extraChargeRate?: number;
  /** National share percentage (0..100) in this (country, sectorType). */
  nationalSharePct: number;
  /** True for state-owned enterprises (exempt from surcharge and pool payouts). */
  isStateOwned?: boolean;
}

export interface SectorRedistributionResult {
  /** Total surcharge collected from >50% national monopolies in this (country, sectorType). */
  totalCollected: number;
  /** Total credit paid out to active <25% challengers (always <= totalCollected). */
  totalDistributed: number;
  /** Unspent remainder (e.g. if no eligible challengers exist; sinks cleanly, zero mint). */
  unspentRemainder: number;
  /** Per-sector surcharge paid (positive = cost). */
  surchargeBySectorId: Map<string, number>;
  /** Per-sector competitive credit received (positive = subsidy/cost offset). */
  creditBySectorId: Map<string, number>;
}

/**
 * Computes a strictly zero-sum, per-(country, sectorType) distributed cost pool:
 * - Incumbents above 50% national share pay a convex coordination surcharge (up to 8% of revenue).
 * - Active challengers below 25% national share with positive revenue share the pool pro-rata
 *   by operating revenue, capped at +30% of each challenger's hourly revenue so tiny shells
 *   cannot farm unbounded payouts.
 * - Strictly conservative: `totalDistributed <= totalCollected` always holds (zero money minted).
 */
export function computeSectorRedistributionPool(
  members: readonly SectorRedistributionMember[]
): SectorRedistributionResult {
  const surchargeBySectorId = new Map<string, number>();
  const creditBySectorId = new Map<string, number>();

  let totalCollected = 0;
  const eligible: Array<{ sectorId: string; weight: number; cap: number }> = [];

  for (const m of members) {
    const rev = Number.isFinite(m.hourlyRevenue) ? Math.max(0, m.hourlyRevenue) : 0;
    if (m.isStateOwned || rev <= 0) continue;

    const surchargeRate =
      getMegaConcentrationCoordinationSurcharge(m.nationalSharePct) +
      Math.max(0, m.extraChargeRate ?? 0);
    if (surchargeRate > 0) {
      const charge = rev * surchargeRate;
      surchargeBySectorId.set(m.sectorId, charge);
      totalCollected += charge;
    }
    // A small national company can dominate one state: it pays and still receives.
    if (m.nationalSharePct < CHALLENGER_REDISTRIBUTION_MAX_SHARE_PCT) {
      eligible.push({
        sectorId: m.sectorId,
        weight: rev,
        cap: rev * CHALLENGER_REDISTRIBUTION_MAX_REVENUE_BOOST,
      });
    }
  }

  let totalDistributed = 0;
  if (totalCollected > 0 && eligible.length > 0) {
    const totalWeight = eligible.reduce((sum, e) => sum + e.weight, 0);
    if (totalWeight > 0) {
      for (const e of eligible) {
        const rawShare = totalCollected * (e.weight / totalWeight);
        const payout = Math.min(e.cap, rawShare);
        if (payout > 0) {
          creditBySectorId.set(e.sectorId, payout);
          totalDistributed += payout;
        }
      }
    }
  }

  return {
    totalCollected,
    totalDistributed,
    unspentRemainder: Math.max(0, totalCollected - totalDistributed),
    surchargeBySectorId,
    creditBySectorId,
  };
}
