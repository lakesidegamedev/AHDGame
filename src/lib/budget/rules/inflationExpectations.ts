/**
 * Pure adaptive consumer inflation/deflation expectations and household
 * intertemporal demand shift rules (portable: no DB, clock, or randomness).
 */
import { transmissionMultiplier } from "@/lib/centralBank/credibility";
import type { ForwardGuidanceStance } from "@/lib/centralBank/rules/policyTarget";

export const MIN_EXPECTED_INFLATION = -8.0;
export const MAX_EXPECTED_INFLATION = 250.0;
export const MIN_INFLATION_V2_EXPECTATIONS = -6.0;

export const MAX_DURABLE_DEFERRAL_CUT = 0.45;
export const MAX_DURABLE_FRONTLOAD_BOOST = 0.3;

const ESSENTIAL_EXPECTATION_GOODS = new Set<string>([
  "food",
  "real_estate_services",
  "energy",
  "natural_gas",
  "healthcare_services",
  "pharmaceuticals",
]);

const HIGH_DEFERRAL_DURABLES = new Set<string>([
  "vehicles",
  "electronics",
  "consumer_goods",
  "construction_services",
]);

const MODERATE_DISCRETIONARY_GOODS = new Set<string>([
  "network_services",
  "financial_services",
  "advertising",
  "software",
  "consulting_services",
]);

export type InflationExpectationStatus =
  "unanchored_deflation" | "drifting_low" | "anchored" | "drifting_high" | "unanchored_inflation";

export interface ExpectationsStepInput {
  prevExpectedInflation: number;
  prevOffTargetStreak: number;
  realizedInflation: number;
  targetInflation: number;
  chairInfamy: number;
  forwardGuidance?: ForwardGuidanceStance | null;
  /** Real-GDP-weighted union expected CPI (%) for members of a shared currency union. */
  unionExpectedInflation?: number;
}

export interface ExpectationsStepResult {
  expectedInflation: number;
  offTargetInflationStreak: number;
  status: InflationExpectationStatus;
}

export interface HouseholdExpectationShiftInput {
  expectedInflation: number;
  targetInflation: number;
  primeRate: number;
  neutralPrimeRate: number;
}

export interface HouseholdExpectationShift {
  /** Signed shift on full-elasticity durables (-0.45 deflation deferral to +0.30 inflation front-load). */
  durableShift: number;
  /** Demand multiplier for deferrable durables (0.55..1.30). */
  durableMultiplier: number;
  /** Demand multiplier for moderate discretionary services (0.775..1.15). */
  moderateMultiplier: number;
  /** Essentials are always 1.0 (0% deferral). */
  essentialMultiplier: number;
  /** Real policy rate measured against expected CPI (prime - expectedInflation). */
  realRate: number;
  /** Neutral real policy rate (neutralPrimeRate - targetInflation). */
  neutralRealRate: number;
  /** Signed real rate gap above neutral real rate (+ restrictive, - stimulative). */
  realRateGap: number;
  /** Scale applied to static lower-step price elasticity on durables in deflation (0.25..1.0). */
  bargainElasticityScale: number;
  /** M4 household PCE share dampener under entrenched deflation (0.75..1.0). */
  m4PceMultiplier: number;
  /** True when entrenched deflation should pause upward M4 plateau unlocks. */
  m4PausePlateauUnlock: boolean;
  /** Maximum low-real-rate bank deposit withdrawal share per turn (0.08..0.14). */
  maxBankWithdrawalShare: number;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * Intertemporal expectation elasticity per commodity:
 * 0 for essentials (never deferred), 1.0 for major durables,
 * 0.5 for moderate discretionary services, 0.25 for other non-essentials.
 */
export function commodityExpectationElasticity(commodity: string): number {
  if (ESSENTIAL_EXPECTATION_GOODS.has(commodity)) return 0;
  if (HIGH_DEFERRAL_DURABLES.has(commodity)) return 1.0;
  if (MODERATE_DISCRETIONARY_GOODS.has(commodity)) return 0.5;
  return 0.25;
}

export function classifyExpectationStatus(
  expectedInflation: number,
  targetInflation: number,
  offTargetStreak = 0
): InflationExpectationStatus {
  const exp = finiteOr(expectedInflation, targetInflation);
  const target = finiteOr(targetInflation, 2.0);
  if (exp <= -1.0 || (exp < -0.25 && offTargetStreak <= -6)) return "unanchored_deflation";
  if (exp < Math.min(0.5, target - 1.25)) return "drifting_low";
  if (exp >= target + 3.0 || (exp > target + 1.5 && offTargetStreak >= 6)) {
    return "unanchored_inflation";
  }
  if (exp > target + 1.25) return "drifting_high";
  return "anchored";
}

/**
 * Advances consumer expected annual CPI (%) and the signed off-target streak
 * by one turn after realized CPI settles.
 */
export function stepInflationExpectations(input: ExpectationsStepInput): ExpectationsStepResult {
  const target = finiteOr(input.targetInflation, 2.0);
  const prevExpected = finiteOr(input.prevExpectedInflation, target);
  const prevStreak = Number.isFinite(input.prevOffTargetStreak)
    ? Math.trunc(input.prevOffTargetStreak)
    : 0;
  const realized = finiteOr(input.realizedInflation, target);
  const scrutiny = Math.max(0, Math.min(100, finiteOr(input.chairInfamy, 0)));
  const credMult = transmissionMultiplier(scrutiny);

  const credWeight = 0.25 * credMult;
  const guidanceNudge =
    input.forwardGuidance === "hawkish"
      ? -0.35 * credMult
      : input.forwardGuidance === "dovish"
        ? 0.35 * credMult
        : 0;
  const anchorTarget = target + guidanceNudge;

  const offTargetDist = Math.abs(realized - target);
  const learningRate = offTargetDist > 2.5 ? 0.085 : 0.05;
  const domesticSignal = (1 - credWeight) * realized + credWeight * anchorTarget;
  const targetSignal =
    typeof input.unionExpectedInflation === "number" &&
    Number.isFinite(input.unionExpectedInflation)
      ? 0.8 * domesticSignal + 0.2 * input.unionExpectedInflation
      : domesticSignal;
  const rawNext = (1 - learningRate) * prevExpected + learningRate * targetSignal;
  const expectedInflation =
    Math.round(Math.max(MIN_EXPECTED_INFLATION, Math.min(MAX_EXPECTED_INFLATION, rawNext)) * 100) /
    100;

  let nextStreak = prevStreak;
  if (realized > target + 1.5) {
    nextStreak = nextStreak >= 0 ? nextStreak + 1 : 1;
  } else if (realized < 0) {
    nextStreak = nextStreak <= 0 ? nextStreak - 1 : -1;
  } else {
    nextStreak = nextStreak > 0 ? nextStreak - 1 : nextStreak < 0 ? nextStreak + 1 : 0;
  }

  return {
    expectedInflation,
    offTargetInflationStreak: nextStreak,
    status: classifyExpectationStatus(expectedInflation, target, nextStreak),
  };
}

/**
 * Computes intertemporal durable deferral/front-loading, real policy rate gap,
 * bargain-elasticity damping, and M4 demand-ramp caution from expected CPI.
 */
export function computeHouseholdExpectationShift(
  input: HouseholdExpectationShiftInput
): HouseholdExpectationShift {
  const target = finiteOr(input.targetInflation, 2.0);
  const expected = finiteOr(input.expectedInflation, target);
  const neutral = finiteOr(input.neutralPrimeRate, 3.0);
  const prime = finiteOr(input.primeRate, neutral);

  const neutralRealRate = neutral - target;
  const realRate = prime - expected;
  const realRateGap = realRate - neutralRealRate;
  const nominalEaseShare =
    neutral > 0 ? Math.min(1, Math.max(0, (neutral - prime) / Math.max(1.0, neutral))) : 0;

  let durableShift = 0;
  if (expected < 0) {
    // Active central-bank rate cuts below neutral ease durable hoarding during mild deflation.
    const easingRelief = 1 - 0.65 * nominalEaseShare;
    durableShift = -Math.min(MAX_DURABLE_DEFERRAL_CUT, Math.abs(expected) * 0.1 * easingRelief);
  } else if (expected > target + 1.5) {
    durableShift = Math.min(MAX_DURABLE_FRONTLOAD_BOOST, (expected - target - 1.5) * 0.035);
  }

  const durableMultiplier = Math.round((1 + durableShift) * 1000) / 1000;
  const moderateMultiplier = Math.round((1 + durableShift * 0.5) * 1000) / 1000;
  const bargainElasticityScale =
    expected < -0.5 ? Math.round(Math.max(0.25, 1 - Math.abs(expected) * 0.25) * 1000) / 1000 : 1.0;

  const m4PausePlateauUnlock = expected < -0.5 && nominalEaseShare < 0.5;
  const m4PceMultiplier =
    expected < -0.5 ? Math.round(Math.max(0.75, 1 - Math.abs(expected) * 0.06) * 1000) / 1000 : 1.0;

  // High inflation or stimulative real rates encourage households to mobilize bank deposits into goods faster.
  const inflBankDrainBoost =
    expected > target + 4.0 ? Math.min(0.06, (expected - target - 4.0) * 0.01) : 0;
  const lowRateDrainBoost = realRateGap < 0 ? Math.min(0.06, -realRateGap * 0.025) : 0;
  const maxBankWithdrawalShare =
    Math.round((0.08 + Math.max(inflBankDrainBoost, lowRateDrainBoost)) * 1000) / 1000;

  return {
    durableShift: Math.round(durableShift * 1000) / 1000,
    durableMultiplier,
    moderateMultiplier,
    essentialMultiplier: 1.0,
    realRate: Math.round(realRate * 100) / 100,
    neutralRealRate: Math.round(neutralRealRate * 100) / 100,
    realRateGap: Math.round(realRateGap * 100) / 100,
    bargainElasticityScale,
    m4PceMultiplier,
    m4PausePlateauUnlock,
    maxBankWithdrawalShare,
  };
}

/**
 * Multiplier applied to one commodity's discretionary demand weight under consumer expectations.
 * Essentials always return 1.0.
 */
export function commodityExpectationMultiplier(
  commodity: string,
  shift: Pick<HouseholdExpectationShift, "durableShift">
): number {
  const elasticity = commodityExpectationElasticity(commodity);
  if (elasticity === 0 || shift.durableShift === 0) return 1.0;
  return Math.max(0.5, 1 + shift.durableShift * elasticity);
}

/**
 * Additional corporate refinancing spread (percentage points) priced by lenders
 * during entrenched deflation (expectedInflation < -1%): +0.50pp per pp below -1%, capped at +2.50pp.
 */
export function deflationCreditSpreadPct(expectedInflation?: number): number {
  if (typeof expectedInflation !== "number" || !Number.isFinite(expectedInflation)) return 0;
  if (expectedInflation >= -1.0) return 0;
  return Math.min(2.5, Math.round((-1.0 - expectedInflation) * 0.5 * 100) / 100);
}

/**
 * Builds a continuous per-turn expected CPI series from persisted snapshots,
 * filling gaps via `stepInflationExpectations` on realized inflation.
 */
export function reconstructExpectedInflationHistory(input: {
  inflationHistory: ReadonlyArray<{ turn: number; rate: number }>;
  persistedExpectedHistory?: ReadonlyArray<{ turn: number; rate: number }>;
  targetInflation: number;
  chairInfamy?: number;
  forwardGuidance?: ForwardGuidanceStance | null;
}): Array<{ turn: number; rate: number }> {
  const persistedByTurn = new Map<number, number>();
  for (const pt of input.persistedExpectedHistory ?? []) {
    if (Number.isFinite(pt.turn) && Number.isFinite(pt.rate)) {
      persistedByTurn.set(pt.turn, pt.rate);
    }
  }
  const inflByTurn = new Map<number, number>();
  for (const pt of input.inflationHistory) {
    if (Number.isFinite(pt.turn) && Number.isFinite(pt.rate)) {
      inflByTurn.set(pt.turn, pt.rate);
    }
  }
  const turns = Array.from(new Set([...inflByTurn.keys(), ...persistedByTurn.keys()])).sort(
    (a, b) => a - b
  );
  if (turns.length === 0) return [];

  const target = finiteOr(input.targetInflation, 2.0);
  let exp = target;
  let streak = 0;
  const out: Array<{ turn: number; rate: number }> = [];

  for (const turn of turns) {
    const stored = persistedByTurn.get(turn);
    const realized = inflByTurn.get(turn);
    if (stored !== undefined) {
      exp = Math.round(stored * 100) / 100;
      if (realized !== undefined) {
        streak = stepInflationExpectations({
          prevExpectedInflation: exp,
          prevOffTargetStreak: streak,
          realizedInflation: realized,
          targetInflation: target,
          chairInfamy: input.chairInfamy ?? 0,
          forwardGuidance: input.forwardGuidance,
        }).offTargetInflationStreak;
      }
      out.push({ turn, rate: exp });
      continue;
    }
    if (realized !== undefined) {
      const next = stepInflationExpectations({
        prevExpectedInflation: exp,
        prevOffTargetStreak: streak,
        realizedInflation: realized,
        targetInflation: target,
        chairInfamy: input.chairInfamy ?? 0,
        forwardGuidance: input.forwardGuidance,
      });
      exp = next.expectedInflation;
      streak = next.offTargetInflationStreak;
      out.push({ turn, rate: exp });
    }
  }

  return out;
}
