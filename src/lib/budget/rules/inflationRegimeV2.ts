import { fractionalAlpha } from "@/lib/turn/subhour/stepFraction";
import { transmissionMultiplier } from "@/lib/centralBank/credibility";
import { TARIFF_INFLATION_BASELINE } from "@/lib/tariffs/rules/tariffInflationExposure";
import {
  computeHouseholdExpectationShift,
  MIN_INFLATION_V2_EXPECTATIONS,
} from "./inflationExpectations";

/**
 * Toggleable Inflation & Hyperinflation V2 rules engine (`gameConfig.inflationRegimeV2Enabled`).
 * Models physical commodity shortage pressure beyond price ceilings, de-anchoring inflation
 * expectations under negative real rates or low credibility, and convex monetary/FX pass-through.
 * Decisive positive real rates and liquidity draining always restore stability.
 */

export type InflationRegime =
  "deflation" | "anchored" | "elevated" | "high" | "runaway" | "hyperinflation";

export const MIN_INFLATION_V2 = -2.0;
export const MAX_INFLATION_V2 = 500.0;

/**
 * Bounded cost-push CPI pressure (pp) from steep statutory minimum-wage floors.
 * Zero up to Kaitz 0.45 (~$11.70/hr); ramps smoothly up to +1.5pp at Kaitz >= 0.85.
 */
export function minWageInflationCostPushPp(minWageKaitzRatio?: number | null): number {
  if (
    typeof minWageKaitzRatio !== "number" ||
    !Number.isFinite(minWageKaitzRatio) ||
    minWageKaitzRatio <= 0.45
  ) {
    return 0;
  }
  return Math.min(1.5, Math.pow((minWageKaitzRatio - 0.45) / 0.4, 1.35) * 1.5);
}

const BASE_TARGET = 2.0;
const NEUTRAL_RATE = 3.0;
const NAIRU = 5.0;
const UNEMPLOYMENT_COEFF_UP = 0.32;
const UNEMPLOYMENT_COEFF_DOWN = 0.2;
const GDP_GROWTH_COEFF_UP = 0.22;
const GDP_GROWTH_COEFF_DOWN = 0.15;
const TREND_GDP_GROWTH = 2.0;
const OUTPUT_GAP_COEFF_UP = 0.28;
const OUTPUT_GAP_COEFF_DOWN = 0.2;

const MONETARY_COEFF_LOW = 0.85;
const MONETARY_COEFF_HIGH = 1.25;

const FISCAL_DEFICIT_PCT_FLOOR = -30;
const FISCAL_DEFICIT_PCT_CEILING = 75;
const FISCAL_COEFF_DEFICIT = 0.18;
const FISCAL_COEFF_SURPLUS = 0.08;

const TARIFF_COEFF_UP = 0.06;
const TARIFF_COEFF_DOWN = 0.025;
const WAGE_GROWTH_BASELINE = 2.5;
const WAGE_COEFF_UP_ANCHORED = 0.16;
const WAGE_COEFF_UP_UNANCHORED = 0.24;
const WAGE_COEFF_DOWN = 0.08;

// Commodity price momentum: wider upward envelope than V1 (+7.2 pp vs +3 pp).
const COMMODITY_MOMENTUM_COEFF_UP = 9.0;
const COMMODITY_MOMENTUM_COEFF_DOWN = 10.0;
const COMMODITY_MOMENTUM_CLAMP_UP = 0.8;
const COMMODITY_MOMENTUM_CLAMP_DOWN = -0.25;

// Physical shortage channel (from demand/supply imbalance): 0 on balanced markets,
// ~1.5-2.5 pp on partial shortages, up to +6.5 pp under economy-wide collapse.
const SHORTAGE_COEFF = 3.4;
const SHORTAGE_MAX_PP = 6.5;

// FX depreciation pass-through: allows major currency crises to drive up to +14 pp.
const FOREX_COEFF_UP = 9.0;
const FOREX_COEFF_DOWN = 4.0;
const FOREX_CLAMP_UP = 1.55;
const FOREX_CLAMP_DOWN = -0.25;
const FOREX_DEFLATION_ATTENUATION_HALFLIFE = 4.0;

const SAVINGS_COEFF_UP = 0.85;
const SAVINGS_COEFF_DOWN = 0.45;

// Excess M2 growth: linear up to 25% excess, convex above 25%, capped at +25 pp.
const M2_CONVEX_KINK_PCT = 25.0;
const M2_FLOOR_PP = -3.0;
const M2_CEILING_PP = 25.0;

const BASE_INERTIA = 0.82;
const BASE_MEAN_REVERSION = 0.02;
const RESTRICTIVE_NOMINAL_BUFFER = 3.0;
const UNION_REAL_RATE_ANCHOR_WEIGHT = 0.75;
const UNION_ARBITRAGE_PULL_COEFF = 0.25;
const UNION_ARBITRAGE_MAX_PP = 3.5;

export interface MonetaryUnionInflationAnchor {
  /** Real-GDP-weighted expected annual CPI (%) across the monetary union. */
  unionExpectedInflation: number;
  /** Real-GDP-weighted realized annual CPI (%) across the monetary union. */
  unionRealizedInflation: number;
}

/**
 * Computes a real-GDP-weighted inflation and expectations anchor for a
 * multi-member currency union (e.g. Eurozone). Normalizes nominal GDP by each
 * member's price index so hyperinflated members do not dominate the weights.
 */
export function computeMonetaryUnionInflationAnchor(
  members: ReadonlyArray<{
    gdpLocal: number;
    householdPriceIndex?: number;
    ledgerUnitsPerAnchorUnit?: number;
    inflationRate: number;
    expectedInflation?: number;
  }>
): MonetaryUnionInflationAnchor | undefined {
  const valid: Array<{ weight: number; realized: number; expected: number }> = [];
  let maxWeight = 0;
  for (const member of members) {
    if (!Number.isFinite(member.gdpLocal) || !(member.gdpLocal > 0)) continue;
    if (!Number.isFinite(member.inflationRate)) continue;
    const priceIndex =
      typeof member.householdPriceIndex === "number" &&
      Number.isFinite(member.householdPriceIndex) &&
      member.householdPriceIndex > 0
        ? Math.max(0.1, member.householdPriceIndex)
        : 1;
    const unitsPerAnchor =
      typeof member.ledgerUnitsPerAnchorUnit === "number" &&
      Number.isFinite(member.ledgerUnitsPerAnchorUnit) &&
      member.ledgerUnitsPerAnchorUnit > 0
        ? member.ledgerUnitsPerAnchorUnit
        : 1;
    const weight = member.gdpLocal / (priceIndex * unitsPerAnchor);
    if (!Number.isFinite(weight) || !(weight > 0)) continue;
    const expected =
      typeof member.expectedInflation === "number" && Number.isFinite(member.expectedInflation)
        ? member.expectedInflation
        : member.inflationRate;
    valid.push({ weight, realized: member.inflationRate, expected });
    if (weight > maxWeight) maxWeight = weight;
  }
  if (valid.length < 2 || !(maxWeight > 0)) return undefined;
  let totalNormWeight = 0;
  let weightedRealized = 0;
  let weightedExpected = 0;
  for (const row of valid) {
    const w = row.weight / maxWeight;
    totalNormWeight += w;
    weightedRealized += w * row.realized;
    weightedExpected += w * row.expected;
  }
  if (!(totalNormWeight > 0)) return undefined;
  return {
    unionRealizedInflation: Math.round((weightedRealized / totalNormWeight) * 100) / 100,
    unionExpectedInflation: Math.round((weightedExpected / totalNormWeight) * 100) / 100,
  };
}

function resolveRegimeDeltaCaps(
  prevInfl: number,
  hyperFuel: number,
  realRate: number
): { upCap: number; downCap: number } {
  if (prevInfl >= 20) {
    const genuineHyper = hyperFuel > 0.22 && realRate < -5.0;
    return {
      upCap: genuineHyper ? Math.min(8.0, 0.9 + (prevInfl - 20) * 0.14) : 0.9,
      downCap: Math.min(6.0, 0.9 + (prevInfl - 20) * 0.06),
    };
  }
  if (prevInfl >= 12) return { upCap: 0.7, downCap: 0.7 };
  return { upCap: 0.35, downCap: 0.35 };
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function classifyInflationRegime(rate: number, target = 2.0): InflationRegime {
  if (!Number.isFinite(rate)) return "anchored";
  if (rate < 0) return "deflation";
  if (rate >= 50) return "hyperinflation";
  if (rate >= 20) return "runaway";
  if (rate >= 8) return "high";
  if (rate > target + 2.0) return "elevated";
  return "anchored";
}

export interface InflationV2Inputs {
  targetInflation?: number;
  neutralPrimeRate?: number;
  unemployment: number;
  gdpGrowth: number;
  primeRate: number;
  effectivePrimeRate: number;
  surplusToGdp: number;
  tariffRate: number;
  wageGrowth: number;
  /** Optional statutory national minimum-wage Kaitz ratio for bounded cost-push CPI pressure. */
  minWageKaitzRatio?: number;
  commodityPressure: number;
  shortagePressure?: number;
  forexPressure: number;
  savingsPressure: number;
  previousInflation: number;
  outputGap?: number;
  outputGapWeight?: number;
  policyStancePressure?: number;
  moneySupplyGrowthPct?: number;
  moneyGrowthCoeff?: number;
  centralBankScrutiny?: number;
  stepFraction?: number;
  /** Enables two-sided adaptive consumer expectations, real-rate stance, and -6% floor. */
  consumerExpectationsEnabled?: boolean;
  /** Consumer expected annual CPI (%). Used when consumerExpectationsEnabled is true. */
  expectedInflation?: number;
  /** Signed consecutive off-target inflation streak (+ high, - deflation). */
  offTargetInflationStreak?: number;
  /** Real-GDP-weighted union expected CPI (%) for members of a shared currency union. */
  unionExpectedInflation?: number;
  /** Real-GDP-weighted union realized CPI (%) for members of a shared currency union. */
  unionRealizedInflation?: number;
}

export interface InflationV2Breakdown {
  base: number;
  unemployment: number;
  gdp: number;
  monetary: number;
  fiscal: number;
  tariff: number;
  wage: number;
  commodity: number;
  shortage: number;
  forex: number;
  savings: number;
  housing: number;
  policy: number;
  moneySupply: number;
  expectations: number;
  inertia: number;
}

export function calculateInflationV2WithBreakdown(inputs: InflationV2Inputs): {
  rate: number;
  regime: InflationRegime;
  breakdown: InflationV2Breakdown;
} {
  const target = finiteOr(inputs.targetInflation, BASE_TARGET);
  const neutral = finiteOr(inputs.neutralPrimeRate, NEUTRAL_RATE);
  const unemploymentIn = finiteOr(inputs.unemployment, NAIRU);
  const gdpGrowthIn = finiteOr(inputs.gdpGrowth, TREND_GDP_GROWTH);
  const primeIn = finiteOr(inputs.primeRate, neutral);
  const effectiveRate = finiteOr(inputs.effectivePrimeRate, primeIn);
  const surplusToGdp = finiteOr(inputs.surplusToGdp, 0);
  const tariffRate = finiteOr(inputs.tariffRate, TARIFF_INFLATION_BASELINE);
  const wageGrowth = finiteOr(inputs.wageGrowth, WAGE_GROWTH_BASELINE);
  const commodityMomentum = finiteOr(inputs.commodityPressure, 0);
  const shortageIndex = Math.max(0, finiteOr(inputs.shortagePressure, 0));
  const forexPressure = finiteOr(inputs.forexPressure, 0);
  const savingsPressure = finiteOr(inputs.savingsPressure, 0);
  const prevInfl = finiteOr(inputs.previousInflation, target);
  const policy = finiteOr(inputs.policyStancePressure, 0);
  const m2Growth = finiteOr(inputs.moneySupplyGrowthPct, gdpGrowthIn);
  const m2Coeff = Math.max(0.08, finiteOr(inputs.moneyGrowthCoeff, 0.14));
  const scrutiny = Math.max(0, Math.min(100, finiteOr(inputs.centralBankScrutiny, 0)));
  const credMult = transmissionMultiplier(scrutiny);

  const expectationsMode = inputs.consumerExpectationsEnabled === true;
  const expInfl = expectationsMode ? finiteOr(inputs.expectedInflation, prevInfl) : prevInfl;
  const hasUnionExpected =
    typeof inputs.unionExpectedInflation === "number" &&
    Number.isFinite(inputs.unionExpectedInflation);
  const hasUnionRealized =
    typeof inputs.unionRealizedInflation === "number" &&
    Number.isFinite(inputs.unionRealizedInflation);
  const offTargetStreak = finiteOr(inputs.offTargetInflationStreak, 0);
  const neutralReal = neutral - target;
  // Shared-currency members anchor their real policy rate mostly to union expectations
  // so a single hawkish central bank cools high-inflation members instead of stimulating them.
  const monetaryExpInfl =
    expectationsMode && hasUnionExpected
      ? UNION_REAL_RATE_ANCHOR_WEIGHT * inputs.unionExpectedInflation! +
        (1 - UNION_REAL_RATE_ANCHOR_WEIGHT) * expInfl
      : expInfl;
  const realRate = effectiveRate - monetaryExpInfl;
  const inflOvershoot = Math.max(0, (expectationsMode ? expInfl : prevInfl) - target);

  // 1. Demand-pull (Phillips curve / output gap)
  const uGap = NAIRU - unemploymentIn;
  const unemployment = uGap >= 0 ? uGap * UNEMPLOYMENT_COEFF_UP : uGap * UNEMPLOYMENT_COEFF_DOWN;

  const gGap = gdpGrowthIn - TREND_GDP_GROWTH;
  const legacyGdp = gGap >= 0 ? gGap * GDP_GROWTH_COEFF_UP : gGap * GDP_GROWTH_COEFF_DOWN;
  let gdp = legacyGdp;
  if (typeof inputs.outputGap === "number" && Number.isFinite(inputs.outputGap)) {
    const gapTerm =
      inputs.outputGap >= 0
        ? inputs.outputGap * OUTPUT_GAP_COEFF_UP
        : inputs.outputGap * OUTPUT_GAP_COEFF_DOWN;
    const w = Math.max(0, Math.min(1, finiteOr(inputs.outputGapWeight, 1)));
    gdp = (1 - w) * legacyGdp + w * gapTerm;
  }

  // 2. Monetary policy (Taylor real-rate anchor + credibility transmission).
  let monetary: number;
  if (expectationsMode) {
    const realRateGap = Math.max(-18, Math.min(18, neutralReal - realRate));
    const rateTransmission = 0.75 + 0.25 * credMult;
    let monetaryRaw = realRateGap >= 0 ? realRateGap * 0.48 : realRateGap * 0.68;
    // Deeply restrictive nominal rates never generate loose-money stimulus even if
    // unanchored domestic expectations exceed the nominal policy rate.
    if (effectiveRate >= neutral + RESTRICTIVE_NOMINAL_BUFFER && monetaryRaw > 0) {
      monetaryRaw = 0;
    }
    const highInflRamp = Math.max(0, Math.min(1, (prevInfl - (target + 2.0)) / 4.0));
    const volckerBonus =
      highInflRamp > 0 && realRate > neutralReal + 0.5
        ? -Math.min(8, (realRate - neutralReal - 0.5) * 0.75 * highInflRamp * credMult)
        : 0;
    monetary = monetaryRaw * rateTransmission + volckerBonus;
  } else {
    const rateGap = neutral - effectiveRate;
    const monetaryRaw = rateGap >= 0 ? rateGap * MONETARY_COEFF_LOW : rateGap * MONETARY_COEFF_HIGH;
    const volckerBonus =
      prevInfl > target + 4 && realRate > 0.5 ? -Math.min(14, (realRate - 0.5) * 1.15) : 0;
    monetary = monetaryRaw * credMult + volckerBonus;
  }

  // 3. Fiscal stance + fiscal monetization amplifier when large deficits meet loose money.
  const deficitPctRaw = -surplusToGdp * 100;
  const deficitPct = Math.max(
    FISCAL_DEFICIT_PCT_FLOOR,
    Math.min(FISCAL_DEFICIT_PCT_CEILING, deficitPctRaw)
  );
  const excessM2 = m2Growth - gdpGrowthIn;
  const monetizationAmp =
    deficitPct > 8 && (realRate < 0 || excessM2 > 12)
      ? 1 + Math.min(0.65, ((deficitPct - 8) / 40) * 0.45 + Math.max(0, -realRate) * 0.03)
      : 1;
  const fiscal =
    deficitPct >= 0
      ? deficitPct * FISCAL_COEFF_DEFICIT * monetizationAmp
      : deficitPct * FISCAL_COEFF_SURPLUS;

  // 4. Cost-push: tariffs, wages (stronger pass-through when unanchored), commodity momentum, physical shortages, FX.
  const tariffGap = tariffRate - TARIFF_INFLATION_BASELINE;
  const tariff = tariffGap >= 0 ? tariffGap * TARIFF_COEFF_UP : tariffGap * TARIFF_COEFF_DOWN;

  const wageGap = wageGrowth - WAGE_GROWTH_BASELINE;
  const wageCoeffUp = inflOvershoot > 3 ? WAGE_COEFF_UP_UNANCHORED : WAGE_COEFF_UP_ANCHORED;
  const wage =
    (wageGap >= 0 ? wageGap * wageCoeffUp : wageGap * WAGE_COEFF_DOWN) +
    minWageInflationCostPushPp(inputs.minWageKaitzRatio);

  const clampedMomentum = Math.max(
    COMMODITY_MOMENTUM_CLAMP_DOWN,
    Math.min(COMMODITY_MOMENTUM_CLAMP_UP, commodityMomentum)
  );
  const commodity =
    clampedMomentum >= 0
      ? clampedMomentum * COMMODITY_MOMENTUM_COEFF_UP
      : clampedMomentum * COMMODITY_MOMENTUM_COEFF_DOWN;

  // Physical shortage pressure bypasses the ceiling-lock paradox of price-change-only metrics.
  const shortage = Math.min(SHORTAGE_MAX_PP, shortageIndex * SHORTAGE_COEFF);

  const clampedForex = Math.max(FOREX_CLAMP_DOWN, Math.min(FOREX_CLAMP_UP, forexPressure));
  const rawForex =
    clampedForex >= 0 ? clampedForex * FOREX_COEFF_UP : clampedForex * FOREX_COEFF_DOWN;
  const deflationDepth = Math.max(0, target - prevInfl);
  const forex =
    rawForex < 0
      ? rawForex *
        (FOREX_DEFLATION_ATTENUATION_HALFLIFE /
          (FOREX_DEFLATION_ATTENUATION_HALFLIFE + deflationDepth))
      : rawForex;

  const savings =
    savingsPressure >= 0
      ? savingsPressure * SAVINGS_COEFF_UP
      : savingsPressure * SAVINGS_COEFF_DOWN;

  // 5. Money supply (convex above 25% excess M2 growth so printing trillions causes runaway CPI).
  let rawMoneySupply: number;
  if (excessM2 <= M2_CONVEX_KINK_PCT) {
    rawMoneySupply = excessM2 * m2Coeff;
  } else {
    const linearPart = M2_CONVEX_KINK_PCT * m2Coeff;
    const convexPart = (excessM2 - M2_CONVEX_KINK_PCT) * (m2Coeff * 1.5);
    rawMoneySupply = linearPart + convexPart;
  }
  const moneySupply = Math.max(M2_FLOOR_PP, Math.min(M2_CEILING_PP, rawMoneySupply));

  // 6. Inflation expectations & hyperinflation / deflation-trap loop.
  const behindCurve = Math.max(0, -realRate);
  const unanchorGap = Math.max(0, prevInfl - (target + 3.0));
  const credibilityDrag = 1 + (scrutiny / 100) * 0.35;
  const monetizedDeficitFuel =
    deficitPct > 15 && (excessM2 > 12 || realRate < -8.0)
      ? Math.max(0, deficitPct - 15) * 0.012
      : 0;
  const monetaryFxFuel =
    Math.max(0, excessM2 - 18) * 0.03 + Math.max(0, forexPressure - 0.18) * 1.1;
  const hyperFuel = Math.min(1, monetaryFxFuel + monetizedDeficitFuel);
  let expectations = 0;
  if (expectationsMode) {
    const expGapUp = Math.max(0, expInfl - target);
    const expGapDown = Math.max(0, -expInfl);
    if (expInfl > target + 1.5) {
      const linearDrift = Math.min(4.0, expGapUp * 0.22 * credibilityDrag);
      const behindCurveKick = Math.min(2.0, behindCurve * 0.09);
      const runawayExcess = Math.max(0, prevInfl - 18.0);
      const spiralSlope =
        monetaryFxFuel >= 0.35 ? 0.22 + 0.75 * hyperFuel : 0.12 + 0.28 * hyperFuel;
      const spiralKick =
        runawayExcess > 0 && realRate < -5.0 && hyperFuel > 0.22
          ? Math.min(200, runawayExcess * spiralSlope)
          : 0;
      const realDampener = realRate > 0 ? Math.max(0.1, 1 - realRate / 3.5) : 1;
      expectations = (linearDrift + behindCurveKick + spiralKick) * realDampener;
    } else if (expInfl < -0.25) {
      const streakBoost = offTargetStreak <= -6 ? 1.2 : 1.0;
      expectations = -Math.min(3.0, expGapDown * 0.5 * credibilityDrag * streakBoost);
    }
    const hhShift = computeHouseholdExpectationShift({
      expectedInflation: expInfl,
      targetInflation: target,
      primeRate: effectiveRate,
      neutralPrimeRate: neutral,
    });
    const durableVelocityPp =
      hhShift.durableShift < 0
        ? Math.max(-1.0, hhShift.durableShift * 2.0)
        : Math.min(0.6, hhShift.durableShift * 1.5);
    expectations += durableVelocityPp;
  } else if (unanchorGap > 0 && realRate < 1.5) {
    const linearDrift = Math.min(4.0, unanchorGap * 0.14 * credibilityDrag);
    const behindCurveKick = Math.min(2.0, behindCurve * 0.1);
    const runawayExcess = Math.max(0, prevInfl - 18.0);
    const spiralSlope = monetaryFxFuel >= 0.35 ? 0.22 + 0.75 * hyperFuel : 0.12 + 0.28 * hyperFuel;
    const spiralKick =
      runawayExcess > 0 && realRate < -5.0 && hyperFuel > 0.22
        ? Math.min(200, runawayExcess * spiralSlope)
        : 0;
    const realDampener = realRate > 0 ? Math.max(0.15, 1 - realRate / 2.5) : 1;
    expectations = (linearDrift + behindCurveKick + spiralKick) * realDampener;
  } else if (prevInfl > target + 4.0 && realRate >= 2.0) {
    expectations = -Math.min(8.0, (realRate - 1.5) * 0.4 * credMult);
  }
  if (hasUnionRealized) {
    // Common-market goods and factor arbitrage pulls extreme currency-union
    // outliers gradually back toward the shared union inflation rate.
    const unionArbitrage = Math.max(
      -UNION_ARBITRAGE_MAX_PP,
      Math.min(
        UNION_ARBITRAGE_MAX_PP,
        (inputs.unionRealizedInflation! - prevInfl) * UNION_ARBITRAGE_PULL_COEFF
      )
    );
    expectations += unionArbitrage;
  }

  const base = target;
  const rawInflation =
    base +
    unemployment +
    gdp +
    monetary +
    fiscal +
    tariff +
    wage +
    commodity +
    shortage +
    forex +
    savings +
    policy +
    moneySupply +
    expectations;

  const anchorStrength = expectationsMode
    ? Math.max(0, Math.min(1, 1 - Math.max(0, Math.abs(expInfl - target) - 1.5) / 6.0))
    : Math.max(0, Math.min(1, 1 - unanchorGap / 14));
  const effectiveMeanReversion = BASE_MEAN_REVERSION * anchorStrength;
  const smoothedRaw = BASE_INERTIA * prevInfl + (1 - BASE_INERTIA) * rawInflation;
  const meanReversion = effectiveMeanReversion * (target - smoothedRaw);
  const smoothed = smoothedRaw + meanReversion;

  const { upCap, downCap } = resolveRegimeDeltaCaps(prevInfl, hyperFuel, realRate);

  const delta = smoothed - prevInfl;
  const activeStimulus = realRate < 0 || policy > 0.3 || excessM2 > 4;
  const recoveringFromDeepDeflation =
    prevInfl < target - 4.0 &&
    rawInflation > target - 1 &&
    delta > 0 &&
    (!expectationsMode || activeStimulus);
  const maxPositiveDelta = recoveringFromDeepDeflation
    ? Math.max(upCap, Math.min(0.7, (target - prevInfl) * 0.15))
    : upCap;

  const stepAlpha = 1 - (1 - effectiveMeanReversion) * BASE_INERTIA;
  const stepFraction = inputs.stepFraction;
  const partial =
    typeof stepFraction === "number" &&
    Number.isFinite(stepFraction) &&
    stepFraction > 0 &&
    stepFraction < 1;
  const stepDelta = partial
    ? (fractionalAlpha(stepAlpha, stepFraction) / stepAlpha) * delta
    : delta;
  const stepScale = partial ? stepFraction : 1;
  const clampedDelta = partial
    ? Math.max(-downCap * stepScale, Math.min(maxPositiveDelta * stepScale, stepDelta))
    : Math.max(-downCap, Math.min(maxPositiveDelta, delta));

  const floorRate = expectationsMode ? MIN_INFLATION_V2_EXPECTATIONS : MIN_INFLATION_V2;
  const rate =
    Math.round(Math.max(floorRate, Math.min(MAX_INFLATION_V2, prevInfl + clampedDelta)) * 100) /
    100;
  const inertia = rate - rawInflation;

  return {
    rate,
    regime: classifyInflationRegime(rate, target),
    breakdown: {
      base,
      unemployment,
      gdp,
      monetary,
      fiscal,
      tariff,
      wage,
      commodity,
      shortage,
      forex,
      savings,
      housing: 0,
      policy,
      moneySupply,
      expectations,
      inertia,
    },
  };
}
