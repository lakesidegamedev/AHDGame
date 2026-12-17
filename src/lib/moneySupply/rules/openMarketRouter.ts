import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import {
  planOpenMarketOperation,
  quotedQeMarketPrice,
  type OpenMarketOperation,
} from "@/lib/moneySupply/quantitativeEasing";

export type MaturityBucket = "short" | "medium" | "long" | "all";

/** Remaining-turn cutoffs defining sovereign maturity buckets (48 turns = 1 game year). */
export const SHORT_MATURITY_MAX_TURNS = 24;
export const MEDIUM_MATURITY_MAX_TURNS = 72;

export interface RoutableSovereignBond {
  _id: string;
  couponRate: number;
  maturityTurn: number;
  marketPrice: number;
  publicFloat: number;
  centralBankHoldings: number;
  totalIssued: number;
  qeSupportRatio: number;
}

export interface RoutedBondLeg {
  bondId: string;
  units: number;
  unitPrice: number;
  consideration: number;
  moneySupplyDelta: number;
  publicFloatAfter: number;
  centralBankHoldingsAfter: number;
  qeSupportRatioAfter: number;
  marketPriceAfter: number;
  remainingTurns: number;
  couponRate: number;
}

export interface RoutedOpenMarketPlan {
  operation: OpenMarketOperation;
  bucket: MaturityBucket;
  requestedAmount: number;
  totalConsideration: number;
  totalMoneySupplyDelta: number;
  totalUnits: number;
  weightedAvgPrice: number;
  weightedAvgCoupon: number;
  weightedAvgRemainingTurns: number;
  unfilledAmount: number;
  legs: RoutedBondLeg[];
}

export interface MaturityBucketSummary {
  bucket: MaturityBucket;
  seriesCount: number;
  availableBuyUnits: number;
  availableBuyValue: number;
  availableSellUnits: number;
  availableSellValue: number;
  weightedAvgCoupon: number;
  weightedAvgRemainingTurns: number;
}

export function classifyMaturityBucket(remainingTurns: number): Exclude<MaturityBucket, "all"> {
  if (remainingTurns <= SHORT_MATURITY_MAX_TURNS) return "short";
  if (remainingTurns <= MEDIUM_MATURITY_MAX_TURNS) return "medium";
  return "long";
}

function unitMarketPrice(marketPrice: number): number {
  return BOND_UNIT_FACE_VALUE * Math.max(0.01, Number.isFinite(marketPrice) ? marketPrice : 0.01);
}

function matchesBucket(remainingTurns: number, bucket: MaturityBucket): boolean {
  if (bucket === "all") return true;
  return classifyMaturityBucket(remainingTurns) === bucket;
}

/**
 * Route a dollar-denominated QE or QT order across sovereign bond series in a
 * maturity bucket so the chair specifies size and duration instead of picking raw IDs.
 */
export function routeOpenMarketOrder(input: {
  operation: OpenMarketOperation;
  targetAmount: number;
  bucket: MaturityBucket;
  currentTurn: number;
  bonds: readonly RoutableSovereignBond[];
  maxPoolConsideration?: number;
}): RoutedOpenMarketPlan {
  const requestedAmount =
    Number.isFinite(input.targetAmount) && input.targetAmount > 0 ? input.targetAmount : 0;
  const effectiveBudget =
    input.operation === "qt" &&
    typeof input.maxPoolConsideration === "number" &&
    Number.isFinite(input.maxPoolConsideration)
      ? Math.min(requestedAmount, Math.max(0, input.maxPoolConsideration))
      : requestedAmount;

  const eligible = input.bonds
    .map((bond) => ({
      bond,
      remainingTurns: Math.max(1, bond.maturityTurn - input.currentTurn),
      availableUnits:
        input.operation === "qe"
          ? Math.max(0, Math.floor(bond.publicFloat))
          : Math.max(0, Math.floor(bond.centralBankHoldings)),
      pricePerUnit: unitMarketPrice(bond.marketPrice),
    }))
    .filter(
      (entry) => entry.availableUnits > 0 && matchesBucket(entry.remainingTurns, input.bucket)
    );

  // Long-bucket ops prefer longest duration first; short/medium/all start near the front end.
  eligible.sort((a, b) => {
    const turnDiff =
      input.bucket === "long"
        ? b.remainingTurns - a.remainingTurns
        : a.remainingTurns - b.remainingTurns;
    if (turnDiff !== 0) return turnDiff;
    return a.bond._id.localeCompare(b.bond._id);
  });

  let remainingBudget = effectiveBudget;
  const legs: RoutedBondLeg[] = [];
  let totalConsideration = 0;
  let totalMoneySupplyDelta = 0;
  let totalUnits = 0;
  let weightedPriceNumer = 0;
  let weightedCouponNumer = 0;
  let weightedTurnsNumer = 0;

  for (const entry of eligible) {
    if (remainingBudget < entry.pricePerUnit) continue;
    const desiredUnits = Math.floor(remainingBudget / entry.pricePerUnit);
    if (desiredUnits <= 0) continue;

    const plan = planOpenMarketOperation({
      operation: input.operation,
      requestedUnits: desiredUnits,
      publicFloat: entry.bond.publicFloat,
      centralBankHoldings: entry.bond.centralBankHoldings,
      totalIssued: entry.bond.totalIssued,
      marketPrice: entry.bond.marketPrice,
    });
    if (plan.units <= 0 || plan.consideration <= 0) continue;

    const marketPriceAfter = quotedQeMarketPrice(
      entry.bond.marketPrice,
      entry.bond.qeSupportRatio,
      plan.qeSupportRatio
    );
    legs.push({
      bondId: entry.bond._id,
      units: plan.units,
      unitPrice: entry.pricePerUnit,
      consideration: plan.consideration,
      moneySupplyDelta: plan.moneySupplyDelta,
      publicFloatAfter: plan.publicFloat,
      centralBankHoldingsAfter: plan.centralBankHoldings,
      qeSupportRatioAfter: plan.qeSupportRatio,
      marketPriceAfter,
      remainingTurns: entry.remainingTurns,
      couponRate: entry.bond.couponRate,
    });

    totalConsideration = Math.round((totalConsideration + plan.consideration) * 100) / 100;
    totalMoneySupplyDelta = Math.round((totalMoneySupplyDelta + plan.moneySupplyDelta) * 100) / 100;
    totalUnits += plan.units;
    weightedPriceNumer += entry.bond.marketPrice * plan.units;
    weightedCouponNumer += entry.bond.couponRate * plan.units;
    weightedTurnsNumer += entry.remainingTurns * plan.units;
    remainingBudget = Math.max(0, remainingBudget - plan.consideration);
  }

  return {
    operation: input.operation,
    bucket: input.bucket,
    requestedAmount,
    totalConsideration,
    totalMoneySupplyDelta,
    totalUnits,
    weightedAvgPrice: totalUnits > 0 ? weightedPriceNumer / totalUnits : 0,
    weightedAvgCoupon: totalUnits > 0 ? weightedCouponNumer / totalUnits : 0,
    weightedAvgRemainingTurns: totalUnits > 0 ? weightedTurnsNumer / totalUnits : 0,
    unfilledAmount: Math.max(0, Math.round((requestedAmount - totalConsideration) * 100) / 100),
    legs,
  };
}

/** Aggregate sovereign curve capacity into four clean buckets for policy quoting and UI display. */
export function summarizeSovereignCurve(
  bonds: readonly RoutableSovereignBond[],
  currentTurn: number
): MaturityBucketSummary[] {
  const buckets: MaturityBucket[] = ["short", "medium", "long", "all"];
  return buckets.map((bucket) => {
    let seriesCount = 0;
    let availableBuyUnits = 0;
    let availableBuyValue = 0;
    let availableSellUnits = 0;
    let availableSellValue = 0;
    let weightTotal = 0;
    let couponWeighted = 0;
    let turnsWeighted = 0;

    for (const bond of bonds) {
      const remainingTurns = Math.max(1, bond.maturityTurn - currentTurn);
      if (!matchesBucket(remainingTurns, bucket)) continue;
      seriesCount += 1;
      const buyUnits = Math.max(0, Math.floor(bond.publicFloat));
      const sellUnits = Math.max(0, Math.floor(bond.centralBankHoldings));
      const price = unitMarketPrice(bond.marketPrice);
      availableBuyUnits += buyUnits;
      availableBuyValue += buyUnits * price;
      availableSellUnits += sellUnits;
      availableSellValue += sellUnits * price;

      const weight = buyUnits + sellUnits || 1;
      weightTotal += weight;
      couponWeighted += bond.couponRate * weight;
      turnsWeighted += remainingTurns * weight;
    }

    return {
      bucket,
      seriesCount,
      availableBuyUnits,
      availableBuyValue: Math.round(availableBuyValue * 100) / 100,
      availableSellUnits,
      availableSellValue: Math.round(availableSellValue * 100) / 100,
      weightedAvgCoupon: weightTotal > 0 ? couponWeighted / weightTotal : 0,
      weightedAvgRemainingTurns: weightTotal > 0 ? turnsWeighted / weightTotal : 0,
    };
  });
}
