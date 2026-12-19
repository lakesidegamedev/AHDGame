/**
 * Pure forward macro outlook builder shared by the Central Bank UI and API.
 * Projects CPI and consumer expectations forward under held policy so the
 * committee can see whether inflation or deflation is stabilizing or deepening.
 */
import { policyMoneyGrowth } from "@/lib/moneySupply/rules/policyGrowth";
import { computeEffectivePrimeRate } from "./effectivePrimeRate";
import type { ForwardGuidanceStance } from "@/lib/centralBank/rules/policyTarget";
import {
  classifyExpectationStatus,
  computeHouseholdExpectationShift,
  stepInflationExpectations,
  type InflationExpectationStatus,
} from "./inflationExpectations";
import { calculateInflationV2WithBreakdown, type InflationV2Inputs } from "./inflationRegimeV2";

export type MacroOutlookRisk =
  "deflation_trap" | "deflation_risk" | "on_track" | "overheating_risk" | "inflation_spiral";

export interface BaselineInflationOutlook {
  horizonTurns: number;
  currentInflation: number;
  expectedInflation: number;
  offTargetInflationStreak: number;
  status: InflationExpectationStatus;
  /** Signed percent shift on durable demand (e.g. -17 means -17% deferred, +24 means +24% front-loaded). */
  durableDemandShiftPct: number;
  /** Real policy rate measured against expected CPI (prime - expectedInflation). */
  realPolicyRatePct: number;
  /** Neutral real policy rate (neutralPrimeRate - targetInflation). */
  neutralRealRatePct: number;
  /** Projected CPI (%) at the end of the horizon if current policy holds. */
  projectedInflation: number;
  /** Projected consumer expected CPI (%) at the end of the horizon. */
  projectedExpectedInflation: number;
  /** Projected durable demand shift (%) at the end of the horizon. */
  projectedDurableShiftPct: number;
  /** Turn-by-turn baseline path for sparklines or tables. */
  trajectory: Array<{ step: number; cpi: number; expected: number; durableShiftPct: number }>;
  risk: MacroOutlookRisk;
}

export interface BaselineOutlookInput {
  v2Inputs: Omit<
    InflationV2Inputs,
    "consumerExpectationsEnabled" | "expectedInflation" | "offTargetInflationStreak"
  >;
  expectedInflation: number;
  offTargetInflationStreak: number;
  forwardGuidance?: ForwardGuidanceStance | null;
  horizonTurns?: number;
  primeRateHistory?: readonly number[];
  moneyHistory?: ReadonlyMap<number, number>;
  latestMoneyGrowth?: number | null;
  startOfTurnInflation?: number;
}

function classifyOutlookRisk(
  projectedCpi: number,
  projectedExp: number,
  target: number
): MacroOutlookRisk {
  if (projectedCpi <= -2.0 || projectedExp <= -1.5) return "deflation_trap";
  if (projectedCpi < 0 || projectedExp < 0) return "deflation_risk";
  if (projectedCpi >= target + 6.0 || projectedExp >= target + 4.5) return "inflation_spiral";
  if (projectedCpi > target + 2.0 || projectedExp > target + 1.5) return "overheating_risk";
  return "on_track";
}

/**
 * Deterministic multi-turn projection holding current policy and macro inputs flat.
 */
export function simulateBaselineInflationOutlook(
  input: BaselineOutlookInput
): BaselineInflationOutlook {
  const horizonTurns = Math.max(1, Math.min(24, Math.trunc(input.horizonTurns ?? 12)));
  const target = input.v2Inputs.targetInflation ?? 2.0;
  const neutral = input.v2Inputs.neutralPrimeRate ?? 3.0;
  const prime = input.v2Inputs.primeRate;
  const scrutiny = input.v2Inputs.centralBankScrutiny ?? 0;

  const rates = (input.primeRateHistory ?? []).filter(Number.isFinite);
  const stocks = new Map(input.moneyHistory);
  let snapshotTurn = Math.max(...stocks.keys());
  const heldStock = stocks.get(snapshotTurn);
  let growth =
    input.latestMoneyGrowth === undefined
      ? input.v2Inputs.moneySupplyGrowthPct
      : input.latestMoneyGrowth;
  let effective = rates.length
    ? computeEffectivePrimeRate(prime, rates)
    : input.v2Inputs.effectivePrimeRate;
  let cpi = input.startOfTurnInflation ?? input.v2Inputs.previousInflation;
  let exp = input.expectedInflation;
  let streak = input.offTargetInflationStreak;

  const currentShift = computeHouseholdExpectationShift({
    expectedInflation: exp,
    targetInflation: target,
    primeRate: effective,
    neutralPrimeRate: neutral,
  });

  const trajectory: Array<{
    step: number;
    cpi: number;
    expected: number;
    durableShiftPct: number;
  }> = [];
  for (let step = 1; step <= horizonTurns; step++) {
    const nextCpi = calculateInflationV2WithBreakdown({
      ...input.v2Inputs,
      previousInflation: cpi,
      effectivePrimeRate: effective,
      moneySupplyGrowthPct: growth ?? input.v2Inputs.gdpGrowth,
      consumerExpectationsEnabled: true,
      expectedInflation: exp,
      offTargetInflationStreak: streak,
    }).rate;
    const nextExp = stepInflationExpectations({
      prevExpectedInflation: exp,
      prevOffTargetStreak: streak,
      realizedInflation: nextCpi,
      targetInflation: target,
      chairInfamy: scrutiny,
      forwardGuidance: input.forwardGuidance,
      ...(input.v2Inputs.unionExpectedInflation !== undefined
        ? { unionExpectedInflation: input.v2Inputs.unionExpectedInflation }
        : {}),
    });
    cpi = nextCpi;
    exp = nextExp.expectedInflation;
    streak = nextExp.offTargetInflationStreak;
    rates.push(prime);
    effective = computeEffectivePrimeRate(prime, rates);
    if (heldStock != null) {
      snapshotTurn++;
      stocks.set(snapshotTurn, heldStock);
      growth = policyMoneyGrowth(stocks, snapshotTurn);
    }
    const stepShift = computeHouseholdExpectationShift({
      expectedInflation: exp,
      targetInflation: target,
      primeRate: effective,
      neutralPrimeRate: neutral,
    });
    trajectory.push({
      step,
      cpi,
      expected: exp,
      durableShiftPct: Math.round(stepShift.durableShift * 100),
    });
  }

  const endShift = computeHouseholdExpectationShift({
    expectedInflation: exp,
    targetInflation: target,
    primeRate: effective,
    neutralPrimeRate: neutral,
  });

  return {
    horizonTurns,
    currentInflation: Math.round(input.v2Inputs.previousInflation * 100) / 100,
    expectedInflation: Math.round(input.expectedInflation * 100) / 100,
    offTargetInflationStreak: Math.trunc(input.offTargetInflationStreak),
    status: classifyExpectationStatus(
      input.expectedInflation,
      target,
      input.offTargetInflationStreak
    ),
    durableDemandShiftPct: Math.round(currentShift.durableShift * 100),
    realPolicyRatePct: currentShift.realRate,
    neutralRealRatePct: currentShift.neutralRealRate,
    projectedInflation: cpi,
    projectedExpectedInflation: exp,
    projectedDurableShiftPct: Math.round(endShift.durableShift * 100),
    trajectory,
    risk: classifyOutlookRisk(cpi, exp, target),
  };
}
