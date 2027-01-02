/**
 * Per-country neutral-rate household bank deposit and 3-tier (`low`, `middle`,
 * `high`) household demand rules emitting native `HouseholdSpec` rows.
 *
 * - Anchors rate sensitivity to each country's own canonical neutral rate
 *   (with a 0.5pp deadband and clamped rate gap) instead of a fixed 5% rate.
 * - Emits native `HouseholdSpec` so live demand curves, store routing,
 *   PRICE_HEADROOM ceilings, climate energy multipliers, and spillover all run.
 * - Bank deposits and income tiers can be toggled independently or together.
 * Pure: plain data in, `HouseholdSpec`, bank transfer, and diagnostics out.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";
import { MONETARY_BASELINES } from "@/lib/constants/currencies";
import { getEraMonetaryBaseline } from "@/lib/constants/monetaryEra";
import { getOpeningPolicyRate } from "@/lib/centralBank/rules/openingPolicyRate";
import {
  DEFAULT_INCOME_POPULATION,
  incomeBaseShares,
  type IncomeShares,
  type IncomeTier,
} from "@/lib/budget/rules/incomeTaxTiers";
import type { HouseholdSpec } from "./householdDemandRules";
import {
  commodityExpectationElasticity,
  commodityExpectationMultiplier,
  computeHouseholdExpectationShift,
} from "@/lib/budget/rules/inflationExpectations";

export const ESSENTIAL_CONSUMER_GOODS: readonly CommodityType[] = [
  "food",
  "real_estate_services",
  "energy",
  "natural_gas",
  "healthcare_services",
  "pharmaceuticals",
];

export const DISCRETIONARY_CONSUMER_GOODS: readonly CommodityType[] = [
  "consumer_goods",
  "vehicles",
  "electronics",
  "network_services",
  "financial_services",
  "advertising",
  "software",
  "construction_services",
];

const ESSENTIAL_SET = new Set<CommodityType>(ESSENTIAL_CONSUMER_GOODS);

/** Fallback neutral prime rate (%) only when a country has no canonical baseline. */
export const TIER_NEUTRAL_RATE_PCT = 5.0;

/** Deadband (pp) around a country's own neutral rate where no forced bank drain fires. */
export const RATE_GAP_DEADBAND_PCT = 0.5;

/** Maximum signed effective rate gap (pp) so extreme hikes/cuts stay bounded. */
export const RATE_GAP_MAX_PCT = 6.0;

/** Maximum share of a state's tracked bank deposit balance withdrawn in one turn on low rates. */
export const MAX_LOW_RATE_BANK_WITHDRAWAL_SHARE = 0.08;

/** Default buyer price headroom matching live funded household orders (1.25x reference). */
export const DEFAULT_HOUSEHOLD_PRICE_HEADROOM = 1.25;

export interface IncomeTierProfile {
  tier: IncomeTier;
  baseSpendFraction: number;
  rateSensitivity: number;
  minSpendFraction: number;
  maxSpendFraction: number;
  welfareShare: number;
  capitalIncomeShare: number;
  essentialTilt: number;
  discretionaryTilt: number;
  /** Target working cash buffer (turns of income) kept in wallet before depositing surplus. */
  walletBufferTurns: number;
}

export const INCOME_TIER_PROFILES: Readonly<Record<IncomeTier, IncomeTierProfile>> = {
  low: {
    tier: "low",
    baseSpendFraction: 0.96,
    rateSensitivity: 0.004,
    minSpendFraction: 0.9,
    maxSpendFraction: 0.98,
    welfareShare: 0.75,
    capitalIncomeShare: 0.05,
    essentialTilt: 1.38,
    discretionaryTilt: 0.52,
    walletBufferTurns: 0.6,
  },
  middle: {
    tier: "middle",
    baseSpendFraction: 0.89,
    rateSensitivity: 0.012,
    minSpendFraction: 0.78,
    maxSpendFraction: 0.95,
    welfareShare: 0.22,
    capitalIncomeShare: 0.25,
    essentialTilt: 1.0,
    discretionaryTilt: 1.0,
    walletBufferTurns: 1.0,
  },
  high: {
    tier: "high",
    baseSpendFraction: 0.78,
    rateSensitivity: 0.02,
    minSpendFraction: 0.62,
    maxSpendFraction: 0.9,
    welfareShare: 0.03,
    capitalIncomeShare: 0.7,
    essentialTilt: 0.68,
    discretionaryTilt: 1.42,
    walletBufferTurns: 1.2,
  },
};

/** Single-block profile when bank deposits run standalone without income-tier splitting. */
const UNIFORM_BANK_PROFILE: Omit<IncomeTierProfile, "tier"> = {
  baseSpendFraction: 0.9,
  rateSensitivity: 0.01,
  minSpendFraction: 0.75,
  maxSpendFraction: 0.96,
  welfareShare: 1,
  capitalIncomeShare: 1,
  essentialTilt: 1,
  discretionaryTilt: 1,
  walletBufferTurns: 1.0,
};

export interface TieredHouseholdStateInput {
  accountId: string;
  stateId: string;
  countryId: string;
  /** Current total cash available in the state's household wallet (anchor). */
  walletCashAnchor: number;
  /** Wages + site operating income flowing into this state's households this turn (anchor). */
  wageIncomeAnchor: number;
  /** Federal + state welfare & social transfers entering this state this turn (anchor). */
  welfareIncomeAnchor: number;
  /** Capital / spending-power / float inflows entering this state this turn (anchor). */
  capitalIncomeAnchor: number;
  /** Current stored household bank deposit balance attributable to this state (anchor). */
  bankDepositBalanceAnchor: number;
  /** Country's central-bank prime rate in percent (e.g. 2.5 for US, 20 for TR). */
  primeRatePct: number;
  /** Explicit per-country neutral rate (%). Absent: resolved via `resolveCountryNeutralRatePct`. */
  neutralRatePct?: number;
  /** Era year for resolving canonical per-country neutral rates when `neutralRatePct` is absent. */
  eraYear?: number | null;
  /** Current country inflation (%) for Fisher real-rate neutrality when inflation is elevated. */
  currentInflationPct?: number;
  /** Enables adaptive consumer inflation expectations (durable deferral/front-loading + real-rate spending). */
  consumerExpectationsEnabled?: boolean;
  /** Consumer expected annual CPI (%). Used when consumerExpectationsEnabled is true. */
  expectedInflationPct?: number;
  /** Central bank target inflation (%) for computing neutral real rate. */
  targetInflationPct?: number;
  /** Optional state income population shares (from StateBudget.incomeTaxShares); defaults to 30/50/20. */
  incomePopulationShares?: Partial<IncomeShares>;
  /** Optional state poverty rate (%) to tilt low-income share when incomeTaxShares is absent. */
  povertyRatePct?: number;
  /** Optional private healthcare access factor (0.3..1.0) from uninsured rate. */
  privateHealthcareAccess?: number;
  /** Optional climate heat energy demand multiplier for hot states (default 1). */
  climateEnergyDemand?: number;
  /** Optional public-transit vs. private-auto mobility weights (`producerPublicTransitStage`). */
  mobilityWeights?: { freightWeight: number; vehiclesWeight: number };
  /** Optional live demand-curve state income index (from `incomeIndexByState`). */
  demandCurveIncomeIndex?: number;
  /** Optional working-household demand propensity multiplier in [0.95, 1.12] (default 1). */
  workingHouseholdDemandMultiplier?: number;
  /** Whether the live demand-curve price ladder is active for this wallet. */
  useDemandCurve?: boolean;
  /** Buyer price headroom multiplier over reference price (default 1.25). */
  priceHeadroom?: number;
  /** Opt-in: pass `wholeUnits: true` onto the emitted `HouseholdSpec` (default false). */
  wholeUnits?: boolean;
  /** Whether to split into low/middle/high tiers (default true). False runs single-block bank deposits. */
  enableIncomeTiers?: boolean;
  /** Whether to compute real guarded household <-> bank deposit transfers (default true). */
  enableBankDeposits?: boolean;
  /** Base consumer basket weights. */
  basket: Readonly<Partial<Record<CommodityType, number>>>;
  /** Current reference market price per commodity for this state (anchor). */
  marketUnitPrice: (commodity: CommodityType) => number | null;
  /** Book key for each commodity (`state:<id>` or `world`). */
  bookForCommodity: (commodity: CommodityType) => string;
  /** Optional eligible offer IDs per commodity (route filtering). */
  eligibleOfferIds?: (commodity: CommodityType) => readonly string[] | undefined;
  /** Optional country tag for funded-book attribution. */
  tagCountryId?: string;
}

export interface TierOutcomeSummary {
  tier: IncomeTier;
  turnIncomeAnchor: number;
  spendFraction: number;
  essentialBudgetAnchor: number;
  discretionaryBudgetAnchor: number;
  unmetEssentialAnchor: number;
  /** Positive = deposit into bank; negative = withdraw from bank into household wallet. */
  netBankDepositDeltaAnchor: number;
}

export interface TieredHouseholdPlanResult {
  accountId: string;
  stateId: string;
  countryId: string;
  /** Resolved per-country neutral policy rate (%) used for this state. */
  neutralRatePct: number;
  /** Effective signed rate gap (pp) after deadband and clamping. */
  effectiveRateGapPct: number;
  /** Native `HouseholdSpec` routed through `householdPurchaseOrders` (stores, demand curve, headroom, spillover). */
  householdSpec: HouseholdSpec;
  /** Effective blended wallet spend fraction after rate and income-tier adjustments. */
  effectiveSpendFraction: number;
  /**
   * Net real cash transfer between this state's household wallet and
   * `centralBanks.externalBroadMoney`: > 0 deposit into banks, < 0 withdraw to spend.
   */
  netBankDepositTransferAnchor: number;
  /** Unmet essential value when wallet + bank savings fall below baseline essential needs. */
  totalUnmetEssentialAnchor: number;
  /** Unmet essential share of essential target (0..1 hardship index). */
  hardshipRatio: number;
  /** Per-tier diagnostic breakdown. */
  tiers: TierOutcomeSummary[];
}

function pos(x: number | undefined): number {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0;
}

/**
 * Resolves a country's canonical neutral policy rate (%) so every country
 * starts balanced at its own monetary regime (e.g. US ~2.8%, JP ~1.0%,
 * TR ~20%, RU ~16% in 2027) instead of assuming 5% globally.
 */
export function resolveCountryNeutralRatePct(input: {
  countryId?: string;
  eraYear?: number | null;
  currentInflationPct?: number;
  fallbackNeutralRatePct?: number;
}): number {
  const fallback =
    typeof input.fallbackNeutralRatePct === "number" &&
    Number.isFinite(input.fallbackNeutralRatePct)
      ? input.fallbackNeutralRatePct
      : TIER_NEUTRAL_RATE_PCT;
  if (!input.countryId) return fallback;
  const cid = input.countryId as CountryId;
  const era = getEraMonetaryBaseline(cid, input.eraYear);
  const structural = era?.neutralPrimeRate ?? MONETARY_BASELINES[cid]?.neutralPrimeRate ?? fallback;
  const targetInfl = era?.targetInflation ?? MONETARY_BASELINES[cid]?.targetInflation ?? 2;
  const opening = getOpeningPolicyRate(cid, input.eraYear ?? undefined, structural);
  // Honor authored high-rate openings (such as RU 16% in 2027) as well as lower
  // authored regime openings (such as DE/ECB 2.0% in 2027) near current equilibrium.
  const regimeBase =
    opening > structural + 3 ? opening : opening < structural ? opening : structural;
  const inflExcess =
    typeof input.currentInflationPct === "number" && Number.isFinite(input.currentInflationPct)
      ? Math.max(0, input.currentInflationPct - targetInfl)
      : 0;
  return Math.max(0.5, Math.max(regimeBase, structural + inflExcess));
}

/** Signed rate gap (pp) after deadband and clamping to [-RATE_GAP_MAX_PCT, +RATE_GAP_MAX_PCT]. */
export function effectivePolicyRateGap(primeRatePct: number, neutralRatePct: number): number {
  if (!Number.isFinite(primeRatePct) || !Number.isFinite(neutralRatePct)) return 0;
  const raw = primeRatePct - neutralRatePct;
  if (Math.abs(raw) <= RATE_GAP_DEADBAND_PCT) return 0;
  const shifted = raw > 0 ? raw - RATE_GAP_DEADBAND_PCT : raw + RATE_GAP_DEADBAND_PCT;
  return Math.min(RATE_GAP_MAX_PCT, Math.max(-RATE_GAP_MAX_PCT, shifted));
}

/**
 * Single unified interest-rate spend fraction for a given income tier relative
 * to the country's own neutral policy rate. Replaces legacy `householdSpendFraction`
 * so interest rates are never double-applied.
 */
export function tierSpendFractionForRate(
  tier: IncomeTier,
  primeRatePct: number | undefined,
  neutralRatePct: number = TIER_NEUTRAL_RATE_PCT
): number {
  const profile = INCOME_TIER_PROFILES[tier];
  if (typeof primeRatePct !== "number" || !Number.isFinite(primeRatePct)) {
    return profile.baseSpendFraction;
  }
  const gap = effectivePolicyRateGap(primeRatePct, neutralRatePct);
  const shifted = profile.baseSpendFraction - profile.rateSensitivity * gap;
  return Math.min(profile.maxSpendFraction, Math.max(profile.minSpendFraction, shifted));
}

/**
 * Resolves the state's wage-income shares across `low`, `middle`, `high` tiers
 * using AHD's canonical `incomeBaseShares` (adjusted gently by poverty rate
 * when explicit census shares are absent).
 */
export function resolveTierWageShares(
  incomePopulationShares?: Partial<IncomeShares>,
  povertyRatePct?: number
): IncomeShares {
  if (
    incomePopulationShares &&
    (pos(incomePopulationShares.low) > 0 ||
      pos(incomePopulationShares.middle) > 0 ||
      pos(incomePopulationShares.high) > 0)
  ) {
    return incomeBaseShares(incomePopulationShares);
  }
  const pov =
    typeof povertyRatePct === "number" && Number.isFinite(povertyRatePct)
      ? Math.min(60, Math.max(2, povertyRatePct))
      : 12;
  const lowPop = Math.min(55, Math.max(15, DEFAULT_INCOME_POPULATION.low + (pov - 12) * 0.7));
  const highPop = Math.min(35, Math.max(8, DEFAULT_INCOME_POPULATION.high - (pov - 12) * 0.25));
  const midPop = Math.max(20, 100 - lowPop - highPop);
  return incomeBaseShares({ low: lowPop, middle: midPop, high: highPop });
}

/**
 * Computes native `HouseholdSpec` demand (preserving live demand curves, store
 * routing, PRICE_HEADROOM ceilings, and climate energy demand) plus guarded
 * household <-> bank deposit/withdrawal transfers anchored to each country's
 * own canonical neutral policy rate.
 */
export function planTieredHouseholdDemand(
  input: TieredHouseholdStateInput
): TieredHouseholdPlanResult {
  const enableIncomeTiers = input.enableIncomeTiers !== false;
  const enableBankDeposits = input.enableBankDeposits !== false;
  const headroom =
    typeof input.priceHeadroom === "number" &&
    Number.isFinite(input.priceHeadroom) &&
    input.priceHeadroom >= 1
      ? input.priceHeadroom
      : DEFAULT_HOUSEHOLD_PRICE_HEADROOM;
  const neutralRatePct =
    typeof input.neutralRatePct === "number" && Number.isFinite(input.neutralRatePct)
      ? input.neutralRatePct
      : resolveCountryNeutralRatePct({
          countryId: input.countryId,
          eraYear: input.eraYear,
          currentInflationPct: input.currentInflationPct,
        });
  const rate =
    typeof input.primeRatePct === "number" && Number.isFinite(input.primeRatePct)
      ? input.primeRatePct
      : neutralRatePct;
  const expectationsActive =
    input.consumerExpectationsEnabled === true &&
    typeof input.expectedInflationPct === "number" &&
    Number.isFinite(input.expectedInflationPct);
  const targetInflPct =
    typeof input.targetInflationPct === "number" && Number.isFinite(input.targetInflationPct)
      ? input.targetInflationPct
      : (getEraMonetaryBaseline(input.countryId as CountryId, input.eraYear)?.targetInflation ??
        MONETARY_BASELINES[input.countryId as CountryId]?.targetInflation ??
        2.0);
  const expShift = expectationsActive
    ? computeHouseholdExpectationShift({
        expectedInflation: input.expectedInflationPct!,
        targetInflation: targetInflPct,
        primeRate: rate,
        neutralPrimeRate: neutralRatePct,
      })
    : null;
  // When consumer expectations are active, evaluate household saving/spending on the real rate,
  // blending active nominal cuts below neutral so ZLB refinancing still transmits during mild deflation.
  const nominalRateGap = effectivePolicyRateGap(rate, neutralRatePct);
  const rawRateGap = expShift
    ? effectivePolicyRateGap(expShift.realRate, expShift.neutralRealRate)
    : nominalRateGap;
  const rateGap =
    expShift && nominalRateGap < 0 && rawRateGap > nominalRateGap
      ? rawRateGap * 0.55 + nominalRateGap * 0.45
      : rawRateGap;
  const maxBankWithdrawShare = expShift
    ? expShift.maxBankWithdrawalShare
    : MAX_LOW_RATE_BANK_WITHDRAWAL_SHARE;

  const walletCash = pos(input.walletCashAnchor);
  const wageShares = resolveTierWageShares(input.incomePopulationShares, input.povertyRatePct);
  const climateEnergy =
    typeof input.climateEnergyDemand === "number" &&
    Number.isFinite(input.climateEnergyDemand) &&
    input.climateEnergyDemand > 0
      ? input.climateEnergyDemand
      : 1;
  const healthcareAccess =
    typeof input.privateHealthcareAccess === "number" &&
    Number.isFinite(input.privateHealthcareAccess) &&
    input.privateHealthcareAccess >= 0
      ? input.privateHealthcareAccess
      : 1;

  const effectiveBasket: Readonly<Partial<Record<CommodityType, number>>> = input.mobilityWeights
    ? {
        ...input.basket,
        freight: input.mobilityWeights.freightWeight,
        vehicles: input.mobilityWeights.vehiclesWeight,
      }
    : input.basket;

  // Resolve priced basket entries with climate energy and uninsured healthcare access applied.
  const pricedItems: Array<{
    commodity: CommodityType;
    baseWeight: number;
    price: number;
    book: string;
    isEssential: boolean;
  }> = [];
  for (const [commodity, rawW] of (
    Object.entries(effectiveBasket) as [CommodityType, number][]
  ).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (typeof rawW !== "number" || !Number.isFinite(rawW) || !(rawW > 0)) continue;
    const price = input.marketUnitPrice(commodity);
    if (price == null || !Number.isFinite(price) || !(price > 0)) continue;
    let w = rawW;
    if (commodity === "energy") w *= climateEnergy;
    else if (commodity === "healthcare_services") w *= healthcareAccess;
    if (!(w > 0)) continue;
    pricedItems.push({
      commodity,
      baseWeight: w,
      price,
      book: input.bookForCommodity(commodity),
      // Under public-transit mobility mode, passenger transit (`freight`) acts as a
      // commute essential (heavier for low-income riders) while `vehicles` stays discretionary.
      isEssential:
        ESSENTIAL_SET.has(commodity) || (Boolean(input.mobilityWeights) && commodity === "freight"),
    });
  }

  // Active tier configs: either 3 canonical income groups or 1 uniform group when bank deposits run standalone.
  const activeGroups: Array<{
    tier: IncomeTier;
    prof: Omit<IncomeTierProfile, "tier">;
    wageShare: number;
    walletBufferWeight: number;
    bankWeight: number;
  }> = enableIncomeTiers
    ? [
        {
          tier: "low",
          prof: INCOME_TIER_PROFILES.low,
          wageShare: wageShares.low,
          walletBufferWeight: 0.1,
          bankWeight: 0.05,
        },
        {
          tier: "middle",
          prof: INCOME_TIER_PROFILES.middle,
          wageShare: wageShares.middle,
          walletBufferWeight: 0.4,
          bankWeight: 0.3,
        },
        {
          tier: "high",
          prof: INCOME_TIER_PROFILES.high,
          wageShare: wageShares.high,
          walletBufferWeight: 0.5,
          bankWeight: 0.65,
        },
      ]
    : [
        {
          tier: "middle",
          prof: UNIFORM_BANK_PROFILE,
          wageShare: 1,
          walletBufferWeight: 1,
          bankWeight: 1,
        },
      ];

  const groupIncomes = new Map<IncomeTier, number>();
  let totalTurnIncome = 0;
  for (const g of activeGroups) {
    const inc =
      pos(input.wageIncomeAnchor) * g.wageShare +
      pos(input.welfareIncomeAnchor) * g.prof.welfareShare +
      pos(input.capitalIncomeAnchor) * g.prof.capitalIncomeShare;
    groupIncomes.set(g.tier, inc);
    totalTurnIncome += inc;
  }

  const carriedWalletCash = Math.max(0, walletCash - totalTurnIncome);
  const incomeScale =
    totalTurnIncome > 0 && walletCash < totalTurnIncome ? walletCash / totalTurnIncome : 1;

  const commodityBudgetAccum = new Map<CommodityType, number>();
  const tiers: TierOutcomeSummary[] = [];
  let weightedSpendNum = 0;
  let weightedSpendDen = 0;
  let totalNetDepositDelta = 0;
  let totalEssentialTarget = 0;
  let totalUnmetEssential = 0;

  const workingDemandMult =
    typeof input.workingHouseholdDemandMultiplier === "number" &&
    Number.isFinite(input.workingHouseholdDemandMultiplier) &&
    input.workingHouseholdDemandMultiplier > 0
      ? input.workingHouseholdDemandMultiplier
      : 1;
  const workingDemandSpendShift = (workingDemandMult - 1) * 0.45;

  for (const g of activeGroups) {
    const inc = groupIncomes.get(g.tier) ?? 0;
    const availWallet =
      totalTurnIncome > 0
        ? inc * incomeScale + carriedWalletCash * g.walletBufferWeight
        : walletCash * g.walletBufferWeight;
    const availBank = pos(input.bankDepositBalanceAnchor) * g.bankWeight;

    const frontloadSpendBump =
      expShift && expShift.durableShift > 0 ? expShift.durableShift * 0.35 : 0;
    const lowRateSpendBoost = rateGap < 0 ? Math.min(0.05, -rateGap * 0.015) : 0;
    const spendMaxCap =
      (expShift && expShift.durableShift > 0) || rateGap < 0 || workingDemandSpendShift > 0
        ? Math.max(g.prof.maxSpendFraction, 0.98)
        : g.prof.maxSpendFraction;
    const spendFrac = Math.min(
      spendMaxCap,
      Math.max(
        g.prof.minSpendFraction,
        g.prof.baseSpendFraction -
          g.prof.rateSensitivity * rateGap +
          frontloadSpendBump +
          lowRateSpendBoost +
          workingDemandSpendShift
      )
    );

    // Low-rate bank withdrawal only fires when rate is strictly below country neutral - deadband.
    let bankWithdrawal = 0;
    if (enableBankDeposits && rateGap < 0 && availBank > 0) {
      const withdrawFrac = Math.min(maxBankWithdrawShare, -rateGap * g.prof.rateSensitivity * 2.5);
      bankWithdrawal = Math.min(availBank, availBank * withdrawFrac);
    }

    let essWeightSum = 0;
    let discWeightSum = 0;
    for (const item of pricedItems) {
      if (item.isEssential) essWeightSum += item.baseWeight * g.prof.essentialTilt;
      else discWeightSum += item.baseWeight * g.prof.discretionaryTilt;
    }
    const totalW = essWeightSum + discWeightSum;

    if (!(totalW > 0)) {
      tiers.push({
        tier: g.tier,
        turnIncomeAnchor: inc,
        spendFraction: spendFrac,
        essentialBudgetAnchor: 0,
        discretionaryBudgetAnchor: 0,
        unmetEssentialAnchor: 0,
        netBankDepositDeltaAnchor: 0,
      });
      continue;
    }

    const desiredWalletBuffer = inc * g.prof.walletBufferTurns;
    const excessWalletCash = Math.max(0, availWallet - inc - desiredWalletBuffer);
    const frontloadExcessDraw = expShift && expShift.durableShift > 0 ? expShift.durableShift : 0;
    const lowRateExcessDraw = rateGap < 0 ? Math.min(0.25, -rateGap * 0.08) : 0;
    const excessDrawRate = Math.min(0.55, 0.25 + Math.max(frontloadExcessDraw, lowRateExcessDraw));
    const baseSpendBasis = totalTurnIncome > 0 ? inc : availWallet;
    const plannedSpend = Math.min(
      availWallet + bankWithdrawal,
      baseSpendBasis * spendFrac + bankWithdrawal + excessWalletCash * excessDrawRate
    );

    const essentialShare = essWeightSum / totalW;
    const baselineEssentialTarget = baseSpendBasis * g.prof.baseSpendFraction * essentialShare;
    let essentialBudget = Math.min(
      availWallet + bankWithdrawal,
      Math.max(plannedSpend * essentialShare, baselineEssentialTarget)
    );

    // Draw emergency bank savings before recording essential hardship.
    if (
      enableBankDeposits &&
      essentialBudget < baselineEssentialTarget &&
      availBank > bankWithdrawal
    ) {
      const emergencyDraw = Math.min(
        availBank - bankWithdrawal,
        baselineEssentialTarget - essentialBudget
      );
      bankWithdrawal += emergencyDraw;
      essentialBudget += emergencyDraw;
    }

    const essentialUnmet = Math.max(0, baselineEssentialTarget - essentialBudget);
    const plannedDiscretionaryBudget =
      essentialUnmet > 0 ? 0 : Math.max(0, plannedSpend - essentialBudget);

    totalEssentialTarget += baselineEssentialTarget;
    totalUnmetEssential += essentialUnmet;

    // Deflation deferral withholds cash from durable goods without renormalizing into essentials;
    // inflation front-loading and stimulative rates tilt discretionary spending toward durables.
    let discretionaryBudget = 0;
    const lowRateDurableTilt = rateGap < 0 ? Math.min(0.2, -rateGap * 0.05) : 0;
    const hasPositiveDurableTilt =
      !(expShift && expShift.durableShift < 0) &&
      ((expShift && expShift.durableShift > 0) || lowRateDurableTilt > 0);
    let tiltedDiscSum = 0;
    if (hasPositiveDurableTilt) {
      for (const item of pricedItems) {
        if (!item.isEssential) {
          const inflMult =
            expShift && expShift.durableShift > 0
              ? commodityExpectationMultiplier(item.commodity, expShift)
              : 1;
          const rateMult = 1 + lowRateDurableTilt * commodityExpectationElasticity(item.commodity);
          tiltedDiscSum += item.baseWeight * g.prof.discretionaryTilt * inflMult * rateMult;
        }
      }
    }

    for (const item of pricedItems) {
      let shareBudget = 0;
      if (item.isEssential) {
        shareBudget =
          essWeightSum > 0
            ? essentialBudget * ((item.baseWeight * g.prof.essentialTilt) / essWeightSum)
            : 0;
      } else if (discWeightSum > 0 && plannedDiscretionaryBudget > 0) {
        if (expShift && expShift.durableShift < 0) {
          const baseShare =
            plannedDiscretionaryBudget *
            ((item.baseWeight * g.prof.discretionaryTilt) / discWeightSum);
          shareBudget = baseShare * commodityExpectationMultiplier(item.commodity, expShift);
        } else if (hasPositiveDurableTilt && tiltedDiscSum > 0) {
          const inflMult =
            expShift && expShift.durableShift > 0
              ? commodityExpectationMultiplier(item.commodity, expShift)
              : 1;
          const rateMult = 1 + lowRateDurableTilt * commodityExpectationElasticity(item.commodity);
          shareBudget =
            plannedDiscretionaryBudget *
            ((item.baseWeight * g.prof.discretionaryTilt * inflMult * rateMult) / tiltedDiscSum);
        } else {
          shareBudget =
            plannedDiscretionaryBudget *
            ((item.baseWeight * g.prof.discretionaryTilt) / discWeightSum);
        }
        discretionaryBudget += shareBudget;
      }
      if (shareBudget > 0) {
        commodityBudgetAccum.set(
          item.commodity,
          (commodityBudgetAccum.get(item.commodity) ?? 0) + shareBudget
        );
      }
    }

    const groupSpend = essentialBudget + discretionaryBudget;
    const plannedGroupSpend = essentialBudget + plannedDiscretionaryBudget;
    const deferralSpendRatio =
      expShift && expShift.durableShift < 0 && plannedGroupSpend > 0
        ? Math.max(0.5, Math.min(1, groupSpend / plannedGroupSpend))
        : 1;
    const realizedSpendFrac = spendFrac * deferralSpendRatio;
    let bankDeposit = 0;
    if (enableBankDeposits && essentialUnmet <= 0) {
      const cashLeftAfterSpend = Math.max(0, availWallet + bankWithdrawal - groupSpend);
      if (cashLeftAfterSpend > desiredWalletBuffer) {
        const depositRate =
          rateGap > 0
            ? Math.min(0.45, 0.18 + rateGap * 0.05)
            : Math.max(0.04, 0.12 + rateGap * 0.03);
        bankDeposit = Math.min(
          Math.max(0, availWallet - groupSpend),
          (cashLeftAfterSpend - desiredWalletBuffer) * depositRate
        );
      }
    }

    const netBankDelta = enableBankDeposits ? bankDeposit - bankWithdrawal : 0;
    totalNetDepositDelta += netBankDelta;
    const spendWeight = totalTurnIncome > 0 ? inc : availWallet;
    weightedSpendNum += spendWeight * realizedSpendFrac;
    weightedSpendDen += spendWeight;

    tiers.push({
      tier: g.tier,
      turnIncomeAnchor: inc,
      spendFraction: realizedSpendFrac,
      essentialBudgetAnchor: essentialBudget,
      discretionaryBudgetAnchor: discretionaryBudget,
      unmetEssentialAnchor: essentialUnmet,
      netBankDepositDeltaAnchor: netBankDelta,
    });
  }

  // Convert accumulated essential-first tier budgets into normalized product weights on HouseholdSpec.
  const totalBudgetSum = [...commodityBudgetAccum.values()].reduce((s, v) => s + v, 0);
  const products: HouseholdSpec["products"][number][] = pricedItems.map((item) => ({
    commodity: item.commodity,
    book: item.book,
    maximumUnitPrice: item.price * headroom,
    weight:
      totalBudgetSum > 0
        ? (commodityBudgetAccum.get(item.commodity) ?? 0) / totalBudgetSum
        : item.baseWeight,
    ...(input.eligibleOfferIds?.(item.commodity)
      ? { eligibleOfferIds: input.eligibleOfferIds(item.commodity) }
      : {}),
  }));

  // Income-weighted effective spend fraction across active tiers (replaces legacy householdSpendFraction).
  const fallbackSpendFrac = Math.min(
    UNIFORM_BANK_PROFILE.maxSpendFraction,
    Math.max(
      UNIFORM_BANK_PROFILE.minSpendFraction,
      UNIFORM_BANK_PROFILE.baseSpendFraction - UNIFORM_BANK_PROFILE.rateSensitivity * rateGap
    )
  );
  const rawEffectiveSpend =
    weightedSpendDen > 0 ? weightedSpendNum / weightedSpendDen : fallbackSpendFrac;
  const spendFloor = expShift && expShift.durableShift < 0 ? 0.45 : 0.6;
  const effectiveSpendFraction = Math.min(0.98, Math.max(spendFloor, rawEffectiveSpend));

  const householdSpec: HouseholdSpec = {
    accountId: input.accountId,
    stateId: input.stateId,
    ...(input.tagCountryId ? { countryId: input.tagCountryId } : {}),
    spendFraction: effectiveSpendFraction,
    products,
    ...(input.useDemandCurve
      ? {
          demandCurve: {
            incomeIndex:
              typeof input.demandCurveIncomeIndex === "number" &&
              Number.isFinite(input.demandCurveIncomeIndex)
                ? input.demandCurveIncomeIndex
                : 1,
            ...(expShift && expShift.bargainElasticityScale < 1
              ? { durableElasticityScale: expShift.bargainElasticityScale }
              : {}),
          },
        }
      : {}),
    ...(input.wholeUnits ? { wholeUnits: true } : {}),
  };

  return {
    accountId: input.accountId,
    stateId: input.stateId,
    countryId: input.countryId,
    neutralRatePct,
    effectiveRateGapPct: rateGap,
    householdSpec,
    effectiveSpendFraction,
    netBankDepositTransferAnchor: enableBankDeposits ? totalNetDepositDelta : 0,
    totalUnmetEssentialAnchor: totalUnmetEssential,
    hardshipRatio:
      totalEssentialTarget > 0 ? Math.min(1, totalUnmetEssential / totalEssentialTarget) : 0,
    tiers,
  };
}
