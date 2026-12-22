/**
 * Inflation's economic referendum penalty. The country target centers a fixed-width
 * neutral band; missing targets retain the legacy band. See calculateInflationPenalty.
 */

export const INFLATION_BAND_PCT: readonly [number, number] = [1, 4];
export const INFLATION_SLOPE = 0.4;
export const INFLATION_CAP = 3;
export const STRONG_INFLATION_SLOPE = 0.6;
export const STRONG_DEFLATION_SLOPE = 1.2;
export const STRONG_INFLATION_CAP = 6;

export interface InflationPenalty {
  excessPct: number;
  contributionPts: number;
}

export interface InflationPenaltyOptions {
  /** Enables steeper election penalties for both high inflation and deflation. */
  strongerPriceInstability?: boolean;
}

/** Calculate the portable inflation component from plain values. */
export function calculateInflationPenalty(
  inflationRatePct: number,
  inflationTargetPct?: number,
  options?: InflationPenaltyOptions
): InflationPenalty {
  const targetIsValid =
    typeof inflationTargetPct === "number" && Number.isFinite(inflationTargetPct);
  const band: readonly [number, number] = targetIsValid
    ? [
        inflationTargetPct - (INFLATION_BAND_PCT[1] - INFLATION_BAND_PCT[0]) / 2,
        inflationTargetPct + (INFLATION_BAND_PCT[1] - INFLATION_BAND_PCT[0]) / 2,
      ]
    : INFLATION_BAND_PCT;
  const excessPct =
    inflationRatePct > band[1]
      ? inflationRatePct - band[1]
      : inflationRatePct < band[0]
        ? band[0] - inflationRatePct
        : 0;

  if (options?.strongerPriceInstability === true) {
    if (inflationRatePct > band[1]) {
      const highExcess = inflationRatePct - band[1];
      return {
        excessPct: highExcess,
        contributionPts: -Math.min(STRONG_INFLATION_CAP, STRONG_INFLATION_SLOPE * highExcess),
      };
    }
    if (inflationRatePct < 0) {
      const deflationDepth = -inflationRatePct;
      return {
        excessPct: band[0] - inflationRatePct,
        contributionPts: -Math.min(STRONG_INFLATION_CAP, STRONG_DEFLATION_SLOPE * deflationDepth),
      };
    }
    if (excessPct > 0) {
      return {
        excessPct,
        contributionPts: -Math.min(STRONG_INFLATION_CAP, INFLATION_SLOPE * excessPct),
      };
    }
    return { excessPct: 0, contributionPts: 0 };
  }

  return {
    excessPct,
    contributionPts:
      excessPct === 0
        ? 0
        : Math.max(-INFLATION_CAP, Math.min(INFLATION_CAP, -INFLATION_SLOPE * excessPct)),
  };
}

/** 100-centered cost-of-living index threshold above which households punish incumbents. */
export const COST_OF_LIVING_ANCHOR = 105;
export const COST_OF_LIVING_SLOPE = 0.12;
export const COST_OF_LIVING_CAP = 3;

export interface CostOfLivingPenalty {
  excessPct: number;
  contributionPts: number;
}

/** Penalize affordability spikes above COST_OF_LIVING_ANCHOR; leaves low-cost neutral. */
export function calculateCostOfLivingPenalty(
  costOfLiving: number | undefined
): CostOfLivingPenalty {
  if (typeof costOfLiving !== "number" || !Number.isFinite(costOfLiving)) {
    return { excessPct: 0, contributionPts: 0 };
  }
  if (costOfLiving <= COST_OF_LIVING_ANCHOR) {
    return { excessPct: 0, contributionPts: 0 };
  }
  const excessPct = costOfLiving - COST_OF_LIVING_ANCHOR;
  return {
    excessPct,
    contributionPts: -Math.min(COST_OF_LIVING_CAP, COST_OF_LIVING_SLOPE * excessPct),
  };
}
