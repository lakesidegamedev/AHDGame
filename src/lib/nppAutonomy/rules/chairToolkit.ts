/**
 * Portable rules for autonomous central-bank chair toolkit operation:
 * forward guidance, commercial-bank reserve requirements, IORB floor rate,
 * and Overnight Reverse Repo (ON RRP) liquidity sterilization.
 *
 * Plain data in, plain data out: no database, clock, or randomness.
 */
import { chairAlignmentPolicy, type ChairAlignment } from "@/lib/centralBank/chairAlignment";
import type { ForwardGuidanceStance } from "@/lib/centralBank/rules/policyTarget";
import { ON_RRP_MAX_DRAIN_SHARE } from "@/lib/centralBank/rules/overnightFacility";
import { PRIME_RATE_CEILING, snapToPrimeRateGrid } from "@/lib/db/types/centralBank";

export interface NppChairToolkitInput {
  inflationRate: number;
  expectedInflation?: number;
  targetInflation: number;
  primeRate: number;
  gdpGrowth: number;
  excessMoneyGrowth?: number | null;
  externalBroadMoney: number;
  overnightRepoBalance: number;
  currentOvernightRepoRate?: number | null;
  currentOvernightRepoTargetDrain?: number | null;
  sovereignBondHoldings: number;
  baselineReserveRequirement: number;
  alignment?: ChairAlignment | null;
}

export interface NppChairToolkitPlan {
  forwardGuidance: ForwardGuidanceStance;
  bankReserveRequirement: number;
  iorbRate: number;
  overnightRepoRate: number | null;
  overnightRepoTargetDrain: number;
  sterilizationActive: boolean;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Resolve the effective inflation signal seen by an autonomous chair when
 * consumer inflation expectations are active (mirrors computeNppChairRateTarget).
 */
export function resolveEffectiveInflationSignal(
  inflationRate: number,
  targetInflation: number,
  expectedInflation?: number
): number {
  if (typeof expectedInflation !== "number" || !Number.isFinite(expectedInflation)) {
    return inflationRate;
  }
  if (inflationRate < targetInflation && expectedInflation < targetInflation) {
    return Math.min(inflationRate, expectedInflation);
  }
  if (inflationRate > targetInflation && expectedInflation > targetInflation) {
    return Math.max(inflationRate, expectedInflation);
  }
  return 0.5 * (inflationRate + expectedInflation);
}

/**
 * Compute target settings for all autonomous central-bank policy tools
 * (forward guidance, reserve requirements, IORB, and ON RRP sterilization).
 */
export function computeNppChairToolkitPlan(input: NppChairToolkitInput): NppChairToolkitPlan {
  const policy = chairAlignmentPolicy(input.alignment);
  const target = finiteOr(input.targetInflation, 2.0);
  const effectiveTarget = target + policy.targetInflationDelta;
  const inflation = finiteOr(input.inflationRate, target);
  const effectiveInflation = resolveEffectiveInflationSignal(
    inflation,
    effectiveTarget,
    input.expectedInflation
  );
  const gap = effectiveInflation - effectiveTarget;
  const prime = Math.max(0, Math.min(PRIME_RATE_CEILING, finiteOr(input.primeRate, 3.0)));
  const gdpGrowth = finiteOr(input.gdpGrowth, 2.0);
  const excessM2 = finiteOr(input.excessMoneyGrowth, 0);
  const baselineReserve = Math.max(
    0.05,
    Math.min(0.3, finiteOr(input.baselineReserveRequirement, 0.1))
  );
  const holdings = Math.max(0, finiteOr(input.sovereignBondHoldings, 0));
  const combinedPool =
    Math.max(0, finiteOr(input.externalBroadMoney, 0)) +
    Math.max(0, finiteOr(input.overnightRepoBalance, 0));

  // 1. Formal forward guidance stance.
  const hawkishThreshold = input.alignment === "hawk" ? 1.5 : 2.0;
  let forwardGuidance: ForwardGuidanceStance = "neutral";
  if (gap >= hawkishThreshold) {
    forwardGuidance = "hawkish";
  } else if (effectiveInflation < 0 || gap <= -1.5) {
    forwardGuidance = "dovish";
  }

  // 2. Statutory commercial-bank reserve requirement (credit & M2 multiplier lever).
  let bankReserveRequirement = baselineReserve;
  if (gap >= 15) {
    bankReserveRequirement = Math.max(baselineReserve, 0.25);
  } else if (gap >= 8) {
    bankReserveRequirement = Math.max(baselineReserve, 0.2);
  } else if (gap >= 4) {
    bankReserveRequirement = Math.max(baselineReserve, 0.16);
  } else if (gap >= 2 || excessM2 >= 8) {
    bankReserveRequirement = Math.max(baselineReserve, 0.13);
  } else if (effectiveInflation <= -2) {
    bankReserveRequirement = Math.min(baselineReserve, 0.05);
  } else if (effectiveInflation < 0 || (gap <= -1.5 && gdpGrowth < 1.0)) {
    bankReserveRequirement = Math.min(baselineReserve, 0.07);
  }
  bankReserveRequirement = Math.round(bankReserveRequirement * 100) / 100;

  // 3. IORB rate floor (tracks prime on quarter-point grid; drops to 0 in deflation).
  let iorbRate: number;
  if (effectiveInflation < 0 || gap <= -2.0) {
    iorbRate = 0;
  } else if (gap >= 5.0) {
    iorbRate = snapToPrimeRateGrid(prime);
  } else if (gap >= 2.0) {
    iorbRate = snapToPrimeRateGrid(Math.max(0, prime - 0.25));
  } else {
    // Calm economies keep IORB at half of prime rather than prime - 0.50 so
    // banks are not paid near-prime risk-free returns for parking idle reserves.
    iorbRate = snapToPrimeRateGrid(Math.max(0, prime * 0.5));
  }
  iorbRate = Math.max(0, Math.min(prime, iorbRate));

  // 4. Overnight Reverse Repo (ON RRP) sterilization when tightening with zero
  // sovereign-bond holdings for QT, or during high/crisis inflation alongside QT.
  const tighteningNeeded = gap > 1.5 || excessM2 > 6;
  const shouldSterilize = combinedPool > 0 && tighteningNeeded && (holdings <= 0 || gap >= 6);
  const shouldUnwind = gap <= 0.5 && excessM2 <= 4;

  let overnightRepoRate: number | null;
  let overnightRepoTargetDrain: number;

  if (shouldSterilize) {
    let drainShare = 0.06;
    if (gap >= 20) drainShare = 0.3;
    else if (gap >= 12) drainShare = 0.22;
    else if (gap >= 6) drainShare = 0.15;
    else if (gap >= 3 || excessM2 > 10) drainShare = 0.1;
    drainShare = Math.min(ON_RRP_MAX_DRAIN_SHARE, drainShare);
    overnightRepoRate =
      gap >= 10 ? snapToPrimeRateGrid(prime) : snapToPrimeRateGrid(Math.max(0, prime - 0.25));
    overnightRepoTargetDrain = Math.round(combinedPool * drainShare);
  } else if (shouldUnwind || combinedPool <= 0) {
    overnightRepoRate = null;
    overnightRepoTargetDrain = 0;
  } else {
    // Hold existing sterilization target inside the deadband to avoid turn-to-turn thrash.
    const existingTarget = Math.max(0, finiteOr(input.currentOvernightRepoTargetDrain, 0));
    const existingRate =
      typeof input.currentOvernightRepoRate === "number" &&
      Number.isFinite(input.currentOvernightRepoRate)
        ? Math.min(prime, Math.max(0, input.currentOvernightRepoRate))
        : null;
    overnightRepoRate = existingTarget > 0 ? existingRate : null;
    overnightRepoTargetDrain = existingTarget > 0 ? Math.round(existingTarget) : 0;
  }

  return {
    forwardGuidance,
    bankReserveRequirement,
    iorbRate,
    overnightRepoRate,
    overnightRepoTargetDrain,
    sterilizationActive: overnightRepoRate !== null && overnightRepoTargetDrain > 0,
  };
}
