import type { TechTreeNode } from "@/lib/constants/techTree/nodes";

/** Minimum shortage price ratio at which v7 shortage scaling activates. */
export const V7_SHORTAGE_SCALE_TRIGGER = 1.8;

/** Minimum sell-through required so shortage scaling never builds into unsold inventory. */
export const V7_SHORTAGE_MIN_FILL = 0.9;

/** Minimum outside stake (%) triggering defensive share buybacks on independent NPP corps. */
export const V7_TAKEOVER_DEFENSE_STAKE_PCT = 25;

/** Minimum rate drop (percentage points) justifying corporate debt refinancing. */
export const V7_REFINANCE_MIN_SPREAD_PP = 2.5;

export interface V7ShortageScalingInput {
  peakShortageScore: number;
  fillRate: number;
  isSaturated: boolean;
  autopilot: boolean;
  /** True when the corp cannot open a new local site (all buckets occupied). */
  hasNoEnterableMarket: boolean;
}

export interface V7ShortageScalingResult {
  active: boolean;
  /** Multiplier on existing-plant growth step (1.0..1.6). */
  stepMultiplier: number;
  /** Additive boost to surplus cash deploy fraction (0..0.15). */
  deployFractionBonus: number;
}

/**
 * Break the "No open market to enter" shortage stall (NPP engine 7).
 * When a sector faces steep shortages (2x to 9x prices) and existing plants are
 * selling out into unsaturated markets, scale existing-site growth steps cleanly
 * while respecting in-flight queue caps and demand claims.
 */
export function computeV7ShortageScaling(input: V7ShortageScalingInput): V7ShortageScalingResult {
  if (
    input.autopilot ||
    input.isSaturated ||
    input.peakShortageScore < V7_SHORTAGE_SCALE_TRIGGER ||
    input.fillRate < V7_SHORTAGE_MIN_FILL
  ) {
    return { active: false, stepMultiplier: 1, deployFractionBonus: 0 };
  }

  const severity = Math.min(1, (input.peakShortageScore - V7_SHORTAGE_SCALE_TRIGGER) / 4);
  const baseStep = 1.15 + severity * 0.3;
  const trappedBonus = input.hasNoEnterableMarket ? 0.15 : 0;
  const stepMultiplier = Math.round(Math.min(1.6, baseStep + trappedBonus) * 100) / 100;
  const deployFractionBonus =
    Math.round(
      Math.min(0.15, 0.05 + severity * 0.07 + (input.hasNoEnterableMarket ? 0.03 : 0)) * 100
    ) / 100;

  return {
    active: true,
    stepMultiplier,
    deployFractionBonus,
  };
}

export interface V7TechBottleneckSignals {
  /** Input cost pressure ratio (>1.15 means expensive inputs are squeezing margin). */
  inputPressure: number;
  /** Average sell-through across active plants (0..1). */
  soldShare: number;
  /** True when company product quality trails sector peers. */
  qualityLagging: boolean;
}

/**
 * Derive bottleneck signals from a corporation's already-loaded sector stats
 * (zero DB reads).
 */
export function buildV7TechBottleneckSignals(
  sectors: ReadonlyArray<{ producedUnits?: number; soldUnits?: number }>,
  rdScore?: number
): V7TechBottleneckSignals {
  const inputPressure = sectors.reduce((max, s) => {
    const prod = s.producedUnits ?? 0;
    const sold = s.soldUnits ?? 0;
    return prod > 0 && sold / prod < 0.7 ? Math.max(max, 1.25) : max;
  }, 1.0);
  const soldShare =
    sectors.length > 0
      ? sectors.reduce((sum, s) => {
          const prod = s.producedUnits ?? 0;
          const sold = s.soldUnits ?? 0;
          return sum + (prod > 0 ? Math.min(1, sold / prod) : 0.8);
        }, 0) / sectors.length
      : 0.8;
  return { inputPressure, soldShare, qualityLagging: (rdScore ?? 0) < 25 };
}

/**
 * Score a candidate tech tree node against the corporation's actual operational
 * bottleneck instead of blindly picking the most expensive node (NPP engine 7).
 */
export function scoreV7TechNode(
  node: Pick<TechTreeNode, "lane" | "cost" | "effects">,
  signals: V7TechBottleneckSignals
): number {
  let score = node.lane === "sector" ? 20 : 10;

  let inputReduction = 0;
  let throughputGain = 0;
  let growthDiscount = 0;
  let unlocksMethod = false;

  for (const effect of node.effects) {
    if (effect.kind === "inputEfficiency" || effect.kind === "inputCost") {
      inputReduction += effect.pct;
    } else if (effect.kind === "plantOutput" || effect.kind === "outputRate") {
      throughputGain += effect.pct;
    } else if (effect.kind === "growthCostReduction" || effect.kind === "logisticsStrength") {
      growthDiscount += effect.kind === "growthCostReduction" ? effect.pct : effect.amount * 0.02;
    } else if (effect.kind === "unlockStrategy") {
      unlocksMethod = true;
    }
  }

  if (signals.inputPressure >= 1.15 && inputReduction > 0) {
    score += 35 + inputReduction * 200;
  }
  if (signals.soldShare >= 0.9 && (throughputGain > 0 || growthDiscount > 0)) {
    score += 30 + (throughputGain + growthDiscount) * 180;
  }
  if (signals.qualityLagging && (unlocksMethod || throughputGain > 0)) {
    score += 24;
  }

  // Mild tie-breaker toward deeper nodes when bottleneck scores match.
  score += Math.min(15, node.cost * 0.05);
  return Math.round(score * 100) / 100;
}

/**
 * Determine whether an NPP corporation should proactively bump wages during a
 * profitable shortage boom to retain output and lower strike risk.
 */
export function computeV7WorkforceWagePosture(input: {
  marginPct: number;
  soldShare: number;
  peakShortageScore: number;
  currentWageLevel: number;
}): number {
  if (
    input.marginPct >= 15 &&
    input.soldShare >= 0.92 &&
    input.peakShortageScore >= V7_SHORTAGE_SCALE_TRIGGER &&
    input.currentWageLevel < 1.15
  ) {
    return Math.round(Math.min(1.15, input.currentWageLevel + 0.05) * 100) / 100;
  }
  return input.currentWageLevel;
}

/**
 * Check whether an independent public NPP corporation should expand its share
 * buyback ceiling to defend against a hostile outside stake accumulator.
 * Never attacks player corporations; purely defensive on its own float.
 */
export function evaluateV7TakeoverDefense(input: {
  largestOutsideSharePct: number;
  cashAboveFloorLocal: number;
  floatFraction: number;
  isPlayerControlled: boolean;
}): { defensiveBuybackActive: boolean; maxBuybackFraction: number } {
  if (
    input.isPlayerControlled ||
    input.largestOutsideSharePct < V7_TAKEOVER_DEFENSE_STAKE_PCT ||
    input.cashAboveFloorLocal <= 0 ||
    input.floatFraction <= 0.22
  ) {
    return { defensiveBuybackActive: false, maxBuybackFraction: 0.02 };
  }
  return { defensiveBuybackActive: true, maxBuybackFraction: 0.04 };
}

/**
 * Decide whether existing corporate debt is worth refinancing when prime rates
 * have fallen materially below the existing coupon.
 */
export function shouldV7RefinanceDebt(input: {
  currentRatePct: number;
  primeRatePct: number;
  remainingTurns: number;
}): boolean {
  if (input.remainingTurns < 24) return false;
  return input.currentRatePct - input.primeRatePct >= V7_REFINANCE_MIN_SPREAD_PP;
}
