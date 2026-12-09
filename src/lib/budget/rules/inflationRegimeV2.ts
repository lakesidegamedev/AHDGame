import { fractionalAlpha } from "@/lib/turn/subhour/stepFraction";
import { transmissionMultiplier } from "@/lib/centralBank/credibility";
import { TARIFF_INFLATION_BASELINE } from "@/lib/tariffs/rules/tariffInflationExposure";

/**
 * Toggleable Inflation & Hyperinflation V2 rules engine (`gameConfig.inflationRegimeV2Enabled`).
 *
 * Addresses three structural reasons V1 cannot reflect severe shortages or hyperinflation:
 * 1. Physical commodity shortages stay inflationary even after prices hit market ceilings.
 * 2. Inflation expectations de-anchor when CPI runs well above target with negative real rates
 *    or low credibility, fading unconditional mean reversion until policy turns restrictive.
 * 3. Excess M2 growth, currency collapses, and monetized fiscal deficits scale convexly rather
 *    than stopping at small linear clamps.
 *
 * Calibrated so healthy economies stay calm near target, chronic shortage economies force active
 * Fed tightening, reckless monetization/neglect can reach 50%+ hyperinflation, and decisive
 * Volcker-style positive real rates + liquidity draining always restore stability.
 */

export type InflationRegime =
  "deflation" | "anchored" | "elevated" | "high" | "runaway" | "hyperinflation";

export const MIN_INFLATION_V2 = -2.0;
export const MAX_INFLATION_V2 = 500.0;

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
const WAGE_COEFF_UP_ANCHORED = 0.18;
const WAGE_COEFF_UP_UNANCHORED = 0.28;
const WAGE_COEFF_DOWN = 0.08;

// Commodity price momentum: wider upward envelope than V1 (+8 pp vs +3 pp).
const COMMODITY_MOMENTUM_COEFF = 10.0;
const COMMODITY_MOMENTUM_CLAMP_UP = 0.8;
const COMMODITY_MOMENTUM_CLAMP_DOWN = -0.25;

// Physical shortage channel (from demand/supply imbalance): 0 on balanced markets,
// ~1.5-2.5 pp on partial shortages, up to +8.5 pp under economy-wide collapse.
const SHORTAGE_COEFF = 4.2;
const SHORTAGE_MAX_PP = 8.5;

// FX depreciation pass-through: allows major currency crises to drive up to +14 pp.
const FOREX_COEFF_UP = 9.0;
const FOREX_COEFF_DOWN = 4.0;
const FOREX_CLAMP_UP = 1.55;
const FOREX_CLAMP_DOWN = -0.25;
const FOREX_DEFLATION_ATTENUATION_HALFLIFE = 4.0;

const SAVINGS_COEFF_UP = 1.0;
const SAVINGS_COEFF_DOWN = 0.5;

// Excess M2 growth: linear up to 15% excess, convex above 15%, capped at +35 pp.
const M2_CONVEX_KINK_PCT = 15.0;
const M2_FLOOR_PP = -3.0;
const M2_CEILING_PP = 35.0;

const BASE_INERTIA = 0.35;
const BASE_MEAN_REVERSION = 0.07;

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

  // Real policy stance relative to realized inflation: negative means the Fed is behind the curve.
  const realRate = effectiveRate - prevInfl;
  const inflOvershoot = Math.max(0, prevInfl - target);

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
  // Once inflation climbs meaningfully above target, the neutral nominal rate itself rises
  // with expected inflation; holding nominal rates flat becomes deeply stimulative.
  const rateGap = neutral - effectiveRate;
  const monetaryRaw = rateGap >= 0 ? rateGap * MONETARY_COEFF_LOW : rateGap * MONETARY_COEFF_HIGH;
  // Additional disinflationary bite when the bank pushes nominal rates above CPI (Volcker cure).
  const volckerBonus =
    prevInfl > target + 4 && realRate > 0.5 ? -Math.min(14, (realRate - 0.5) * 1.15) : 0;
  const monetary = monetaryRaw * credMult + volckerBonus;

  // 3. Fiscal stance + fiscal monetization amplifier when large deficits meet loose money.
  const deficitPctRaw = -surplusToGdp * 100;
  const deficitPct = Math.max(
    FISCAL_DEFICIT_PCT_FLOOR,
    Math.min(FISCAL_DEFICIT_PCT_CEILING, deficitPctRaw)
  );
  const excessM2 = m2Growth - gdpGrowthIn;
  const monetizationAmp =
    deficitPct > 8 && (realRate < 0 || excessM2 > 10)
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
  const wage = wageGap >= 0 ? wageGap * wageCoeffUp : wageGap * WAGE_COEFF_DOWN;

  const clampedMomentum = Math.max(
    COMMODITY_MOMENTUM_CLAMP_DOWN,
    Math.min(COMMODITY_MOMENTUM_CLAMP_UP, commodityMomentum)
  );
  const commodity = clampedMomentum * COMMODITY_MOMENTUM_COEFF;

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

  // 5. Money supply (convex above 15% excess M2 growth so printing trillions causes runaway CPI).
  let rawMoneySupply: number;
  if (excessM2 <= M2_CONVEX_KINK_PCT) {
    rawMoneySupply = excessM2 * m2Coeff;
  } else {
    const linearPart = M2_CONVEX_KINK_PCT * m2Coeff;
    const convexPart = (excessM2 - M2_CONVEX_KINK_PCT) * (m2Coeff * 1.9);
    rawMoneySupply = linearPart + convexPart;
  }
  const moneySupply = Math.max(M2_FLOOR_PP, Math.min(M2_CEILING_PP, rawMoneySupply));

  // 6. Inflation expectations & hyperinflation spiral:
  // Stays 0 in anchored economies (prev <= target + 3pp and non-negative real rate).
  // De-anchors into stagflation/runaway (10-45%) when CPI stays elevated with a passive Fed.
  // True hyperinflation escape velocity (50%+) requires genuine monetary/FX/monetization fuel
  // (e.g. rapid M2 printing + currency depreciation + large deficit) alongside deeply negative
  // real rates so supply shocks or deficits alone do not accidentally detonate.
  const behindCurve = Math.max(0, -realRate);
  const unanchorGap = Math.max(0, prevInfl - (target + 3.0));
  const credibilityDrag = 1 + (scrutiny / 100) * 0.4;
  const monetizedDeficitFuel =
    deficitPct > 15 && (excessM2 > 10 || realRate < -8.0)
      ? Math.max(0, deficitPct - 15) * 0.012
      : 0;
  const monetaryFxFuel =
    Math.max(0, excessM2 - 14) * 0.032 + Math.max(0, forexPressure - 0.18) * 1.1;
  const hyperFuel = Math.min(1, monetaryFxFuel + monetizedDeficitFuel);
  let expectations = 0;
  if (unanchorGap > 0 && realRate < 1.5) {
    const linearDrift = Math.min(4.5, unanchorGap * 0.14 * credibilityDrag);
    const behindCurveKick = Math.min(2.5, behindCurve * 0.12);
    const runawayExcess = Math.max(0, prevInfl - 18.0);
    // Only true monetary/FX printing (monetaryFxFuel >= 0.35) pushes the feedback slope >= 1.0
    // for self-sustaining 50%+ hyperinflation; deficit-only neglect stays damped in 25-48% runaway.
    const spiralSlope = monetaryFxFuel >= 0.35 ? 0.25 + 0.85 * hyperFuel : 0.14 + 0.32 * hyperFuel;
    const spiralKick =
      runawayExcess > 0 && realRate < -5.0 && hyperFuel > 0.22
        ? Math.min(260, runawayExcess * spiralSlope)
        : 0;
    const realDampener = realRate > 0 ? Math.max(0.2, 1 - realRate / 2.0) : 1;
    expectations = (linearDrift + behindCurveKick + spiralKick) * realDampener;
  } else if (prevInfl > target + 4.0 && realRate >= 2.0) {
    // Credible Volcker tightening pulls expectations down cleanly.
    expectations = -Math.min(8.0, (realRate - 1.5) * 0.4 * credMult);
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

  // Mean reversion fades toward 0 once expectations unanchor so hyperinflation is not
  // artificially dragged back down while policy remains irresponsible.
  const anchorStrength = Math.max(0, Math.min(1, 1 - unanchorGap / 14));
  const effectiveMeanReversion = BASE_MEAN_REVERSION * anchorStrength;
  const smoothedRaw = BASE_INERTIA * prevInfl + (1 - BASE_INERTIA) * rawInflation;
  const meanReversion = effectiveMeanReversion * (target - smoothedRaw);
  const smoothed = smoothedRaw + meanReversion;

  // Dynamic per-turn delta envelope: stays tight (+/- 2.0 pp/turn) in normal worlds,
  // widens smoothly during high/runaway inflation (up to 18 pp/turn) so hyperinflation
  // and Volcker disinflation can play out over realistic 15-30 turn arcs.
  const regimeDeltaCap =
    prevInfl >= 30 ? Math.min(25, 4 + prevInfl * 0.16) : prevInfl >= 12 ? 4.0 : 2.0;

  const delta = smoothed - prevInfl;
  const recoveringFromDeepDeflation =
    prevInfl < target - 4.0 && rawInflation > target - 1 && delta > 0;
  const maxPositiveDelta = recoveringFromDeepDeflation
    ? Math.max(regimeDeltaCap, target - prevInfl)
    : regimeDeltaCap;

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
    ? Math.max(-regimeDeltaCap * stepScale, Math.min(maxPositiveDelta * stepScale, stepDelta))
    : Math.max(-regimeDeltaCap, Math.min(maxPositiveDelta, delta));

  const rate =
    Math.round(
      Math.max(MIN_INFLATION_V2, Math.min(MAX_INFLATION_V2, prevInfl + clampedDelta)) * 100
    ) / 100;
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
