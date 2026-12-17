import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { PRIME_RATE_CEILING } from "@/lib/db/types/centralBank";

/**
 * Overnight Reverse Repo (ON RRP) liquidity-sterilization facility.
 * Lets a central bank drain broad money (M2) even when it holds zero sovereign bonds
 * by offering an interest-bearing overnight parking facility that absorbs cash from
 * externalBroadMoney into sterilized central-bank liabilities.
 */

export const ON_RRP_MAX_RATE_PERCENT = PRIME_RATE_CEILING;
export const ON_RRP_RATE_STEP = 0.25;
/** Maximum share of total broad external money + ON RRP that can be sterilized at once. */
export const ON_RRP_MAX_DRAIN_SHARE = 0.35;
/** Maximum fraction of the gap closed per turn so M2 drains smoothly instead of teleporting. */
export const ON_RRP_TURN_ADJUSTMENT_SPEED = 0.18;
/** Maximum single-turn shift as a share of the combined external money pool. */
export const ON_RRP_MAX_TURN_FLOW_SHARE = 0.05;
/** Maximum direct CPI drag (pp) when ON RRP sterilization hits the 35% cap. */
const MAX_ON_RRP_INFLATION_PRESSURE_PP = 2.5;

interface OvernightRepoMacroEffect {
  /** Fraction of combined external broad money + ON RRP currently sterilized (0..1). */
  sterilizedShare: number;
  /** Direct CPI drag (pp) from active sterilization: 0 when idle, down to -2.50 pp at cap. */
  inflationPressurePp: number;
}

/**
 * Direct policy tightening pressure (pp) from active ON RRP sterilization.
 * Scales linearly with sterilized share up to the 35% cap and returns smoothly
 * to 0 as balances unwind without injecting phantom M2-growth spikes.
 */
export function computeOvernightRepoMacroEffect(
  overnightRepoBalance: number | null | undefined,
  externalBroadMoney: number | null | undefined
): OvernightRepoMacroEffect {
  const balance =
    typeof overnightRepoBalance === "number" &&
    Number.isFinite(overnightRepoBalance) &&
    overnightRepoBalance > 0
      ? overnightRepoBalance
      : 0;
  const external =
    typeof externalBroadMoney === "number" &&
    Number.isFinite(externalBroadMoney) &&
    externalBroadMoney > 0
      ? externalBroadMoney
      : 0;
  const combinedPool = balance + external;
  if (balance <= 0 || combinedPool <= 0) {
    return { sterilizedShare: 0, inflationPressurePp: 0 };
  }
  const sterilizedShare = balance / combinedPool;
  const normalized = Math.min(1, sterilizedShare / ON_RRP_MAX_DRAIN_SHARE);
  const inflationPressurePp =
    -Math.round(normalized * MAX_ON_RRP_INFLATION_PRESSURE_PP * 100) / 100;
  return {
    sterilizedShare: Math.round(sterilizedShare * 10000) / 10000,
    inflationPressurePp,
  };
}

export interface OvernightRepoSettingsValidation {
  ok: true;
  ratePercent: number | null;
  targetDrain: number;
}

export interface OvernightRepoSettingsError {
  ok: false;
  error: string;
}

export function validateOvernightRepoSettings(input: {
  ratePercent: number | null;
  targetDrain?: number;
  primeRate: number;
}): OvernightRepoSettingsValidation | OvernightRepoSettingsError {
  const { ratePercent, primeRate } = input;
  const maxAllowedRate = Math.min(ON_RRP_MAX_RATE_PERCENT, Math.max(0, primeRate));

  if (ratePercent !== null) {
    if (!Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > maxAllowedRate + 1e-9) {
      return {
        ok: false,
        error: `Overnight reverse repo rate must be between 0% and the prime rate (${maxAllowedRate.toFixed(2)}%).`,
      };
    }
  }

  const rawTarget = input.targetDrain ?? 0;
  if (!Number.isFinite(rawTarget) || rawTarget < 0) {
    return { ok: false, error: "Target sterilization amount must be zero or positive." };
  }

  const snappedRate =
    ratePercent === null ? null : Math.round(ratePercent / ON_RRP_RATE_STEP) * ON_RRP_RATE_STEP;

  return {
    ok: true,
    ratePercent: snappedRate,
    targetDrain: Math.round(rawTarget * 100) / 100,
  };
}

export interface OvernightRepoTurnInput {
  /** Null or <= 0 with zero targetDrain unwinds any existing balance back into M2. */
  overnightRepoRate: number | null | undefined;
  /** Optional explicit sterilization target set by the chair (native currency). */
  overnightRepoTargetDrain?: number | null;
  primeRate: number;
  inflationRate: number;
  currentBalance: number;
  externalBroadMoney: number;
}

export interface OvernightRepoTurnStep {
  nextBalance: number;
  /** Positive drains cash from externalBroadMoney into ON RRP; negative releases cash back. */
  sterilizationDelta: number;
  /** Interest paid to counterparties this turn (credited to externalBroadMoney). */
  interestPaid: number;
  /** Net change to externalBroadMoney: -sterilizationDelta + interestPaid. */
  externalBroadMoneyDelta: number;
  /** Effective equilibrium balance the facility is converging toward. */
  equilibriumBalance: number;
  /** Maximum sterilizable cap for this currency pool. */
  maxDrainCap: number;
}

/**
 * Compute one turn of ON RRP liquidity absorption/release and interest payout.
 * Conserves `externalBroadMoney + overnightRepoBalance` on every sterilization leg.
 */
export function computeOvernightRepoStep(input: OvernightRepoTurnInput): OvernightRepoTurnStep {
  const currentBalance =
    Number.isFinite(input.currentBalance) && input.currentBalance > 0 ? input.currentBalance : 0;
  const externalBroadMoney =
    Number.isFinite(input.externalBroadMoney) && input.externalBroadMoney > 0
      ? input.externalBroadMoney
      : 0;
  const combinedPool = externalBroadMoney + currentBalance;
  const maxDrainCap = combinedPool * ON_RRP_MAX_DRAIN_SHARE;

  const rate =
    typeof input.overnightRepoRate === "number" && Number.isFinite(input.overnightRepoRate)
      ? Math.max(0, input.overnightRepoRate)
      : null;
  const targetDrain =
    typeof input.overnightRepoTargetDrain === "number" &&
    Number.isFinite(input.overnightRepoTargetDrain) &&
    input.overnightRepoTargetDrain > 0
      ? input.overnightRepoTargetDrain
      : 0;

  // Facility disabled when rate is null (or 0 with no explicit auction target): unwind cleanly.
  if (rate === null || (rate <= 0 && targetDrain <= 0) || combinedPool <= 0) {
    const unwind = Math.min(
      currentBalance,
      Math.max(currentBalance * ON_RRP_TURN_ADJUSTMENT_SPEED, combinedPool * 0.04)
    );
    const roundedUnwind =
      currentBalance - unwind < 1 ? currentBalance : Math.round(unwind * 100) / 100;
    const nextBalance = Math.max(0, currentBalance - roundedUnwind);
    const sterilizationDelta = nextBalance - currentBalance;
    return {
      nextBalance,
      sterilizationDelta,
      interestPaid: 0,
      externalBroadMoneyDelta: -sterilizationDelta,
      equilibriumBalance: 0,
      maxDrainCap,
    };
  }

  // Rate-driven demand rises when ON RRP offers a competitive yield relative to market rates
  // and real return; explicit chair auction target sets an upper bound or active floor up to cap.
  const prime = Number.isFinite(input.primeRate) ? Math.max(0, input.primeRate) : 0;
  const inflation = Number.isFinite(input.inflationRate) ? input.inflationRate : 2;
  const spreadVsMarket = rate - Math.max(0, prime - 1.0);
  const realYield = rate - inflation;
  // Base uptake rises from ~2% of pool near prime-1pp up to ~20% when offered right at prime
  // with positive real returns.
  const rateShare = Math.max(
    0,
    Math.min(
      ON_RRP_MAX_DRAIN_SHARE,
      0.04 + Math.max(0, spreadVsMarket) * 0.1 + Math.max(0, realYield) * 0.015
    )
  );
  const rateDrivenDemand = combinedPool * rateShare;
  const desired =
    targetDrain > 0 ? Math.min(maxDrainCap, targetDrain) : Math.min(maxDrainCap, rateDrivenDemand);

  const rawStep = (desired - currentBalance) * ON_RRP_TURN_ADJUSTMENT_SPEED;
  const maxTurnStep = combinedPool * ON_RRP_MAX_TURN_FLOW_SHARE;
  let clampedStep = Math.max(-maxTurnStep, Math.min(maxTurnStep, rawStep));
  if (clampedStep > 0) {
    clampedStep = Math.min(clampedStep, externalBroadMoney);
  } else {
    clampedStep = -Math.min(Math.abs(clampedStep), currentBalance);
  }
  const sterilizationDelta = Math.round(clampedStep * 100) / 100;
  const nextBalance = Math.max(0, Math.round((currentBalance + sterilizationDelta) * 100) / 100);
  const interestPaid = Math.round(((nextBalance * (rate / 100)) / TURNS_PER_YEAR) * 100) / 100;

  return {
    nextBalance,
    sterilizationDelta,
    interestPaid,
    externalBroadMoneyDelta: Math.round((-sterilizationDelta + interestPaid) * 100) / 100,
    equilibriumBalance: Math.round(desired * 100) / 100,
    maxDrainCap: Math.round(maxDrainCap * 100) / 100,
  };
}
