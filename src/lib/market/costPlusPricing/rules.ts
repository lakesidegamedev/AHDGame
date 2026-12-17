import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import type { CommodityType } from "@/lib/constants/commodities";
import { isCountryBookCommodity } from "@/lib/market/rules/commodityMarketScope";
import {
  PRICE_REALIZATION_MAX,
  PRICE_REALIZATION_MIN,
  priceRealizationFactor,
} from "../priceRealization";

export function supportsCostPlusPricing(sectorType: string): boolean {
  return Boolean(sectorType && sectorType !== "banking");
}

/** Same damped input prices used in physical P&L, weighted by recipe spend. */
export function inputBasketCostIndex(
  rates: Partial<Record<CommodityType, number>>,
  ratios: ReadonlyMap<CommodityType, number>
): number {
  let weight = 0;
  let priced = 0;
  for (const commodity of Object.keys(rates) as CommodityType[]) {
    const rate = rates[commodity] ?? 0;
    if (!Number.isFinite(rate) || rate <= 0) continue;
    weight += rate;
    priced += rate * priceRealizationFactor(ratios.get(commodity));
  }
  return weight > 0 ? priced / weight : 1;
}

export const PRICING_POSTURE_MIN = -0.2;
export const PRICING_POSTURE_MAX = 0.2;

export function clampPricingPosture(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(PRICING_POSTURE_MIN, Math.min(PRICING_POSTURE_MAX, value));
}

/**
 * Lowest utilisation the per-unit fixed cost is spread over.
 *
 * Matches the demand throttle's 10% floor. Below it a plant still runs a probe,
 * and dividing full-run overhead by a 1% run multiplies its quote by a hundred
 * every turn: higher price, fewer buyers, lower run, higher price again (#4352).
 * Spreading no further than the floor bounds the quote at what a plant
 * throttled to that floor would charge.
 */
export const COST_PLUS_MIN_UTILISATION = 0.1;

export interface CostPlusCostBasis {
  inputCostShare: number;
  fixedCostShare: number;
  turn: number;
}

export function validCostPlusBasis(
  basis: CostPlusCostBasis | undefined
): basis is CostPlusCostBasis {
  return (
    !!basis &&
    Number.isSafeInteger(basis.turn) &&
    basis.turn >= 0 &&
    Number.isFinite(basis.inputCostShare) &&
    basis.inputCostShare >= 0 &&
    Number.isFinite(basis.fixedCostShare) &&
    basis.fixedCostShare >= 0 &&
    Number.isFinite(basis.inputCostShare + basis.fixedCostShare) &&
    basis.inputCostShare + basis.fixedCostShare > 0
  );
}

/** True when a settled funded producer receipt recorded positive output and operating costs. */
export function hasFundedCostPlusReceipt(
  receipt:
    | {
        producedUnits?: number;
        inputsConsumed?: number;
        minorInputPremium?: number;
        labourPaid?: number;
        labourArrears?: number;
        otherOperatingPaid?: number;
        otherOperatingArrears?: number;
        products?: readonly { commodity: string; producedUnits?: number }[];
      }
    | null
    | undefined
): boolean {
  if (!receipt) return false;
  const num = (x: number | undefined) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const produced = num(receipt.producedUnits);
  const costs =
    Math.max(0, num(receipt.inputsConsumed) + num(receipt.minorInputPremium)) +
    Math.max(
      0,
      num(receipt.labourPaid) +
        num(receipt.labourArrears) +
        num(receipt.otherOperatingPaid) +
        num(receipt.otherOperatingArrears)
    );
  return produced > 0 && costs > 0;
}

/** Convert matching funded P&L charges from daily host currency to anchor per turn. */
export function costPlusExtraFixedCost(
  pnl:
    | {
        source?: "funded";
        turn?: number;
        managementOverhead?: number;
        dominanceCost?: number;
        compliance?: number;
        revenueEffects?: readonly { amount: number }[];
      }
    | undefined,
  turn: number,
  rawHostRate: number
): number {
  if (!pnl || pnl.source !== "funded" || pnl.turn !== turn) return 0;
  const hostRate = Number.isFinite(rawHostRate) && rawHostRate > 0 ? rawHostRate : 1;
  const dailyToAnchorTurn = 1 / (TURNS_PER_DAY * hostRate);
  const revenueEffect = (pnl.revenueEffects ?? []).reduce(
    (sum, line) => sum + (Number.isFinite(line.amount) ? line.amount : 0),
    0
  );
  return (
    (Math.max(0, pnl.managementOverhead ?? 0) +
      Math.max(0, pnl.dominanceCost ?? 0) +
      Math.max(0, pnl.compliance ?? 0) +
      Math.max(0, -revenueEffect)) *
    dailyToAnchorTurn
  );
}

/** Preserve actual operating cost per nominal output value, excluding taxes and financing. */
export function recordCostPlusBasis(input: {
  inputsCost: number;
  fixedCost: number;
  nominalProducedRevenue: number;
  /**
   * Revenue at a full-nameplate run for the same period. When supplied, fixed
   * cost is never spread over less than {@link COST_PLUS_MIN_UTILISATION} of
   * it. Omit where the full-run value is unknown; the produced-revenue divisor
   * then applies unchanged.
   */
  nominalFullRunRevenue?: number;
  inputCostIndex: number;
  turn: number;
}): CostPlusCostBasis | undefined {
  if (
    !Number.isFinite(input.nominalProducedRevenue) ||
    input.nominalProducedRevenue <= 0 ||
    !Number.isFinite(input.inputCostIndex) ||
    input.inputCostIndex <= 0
  )
    return undefined;
  const fullRun = input.nominalFullRunRevenue;
  // Inputs scale with output, so only the fixed share can spiral. Do not let it
  // exceed what the throttle floor would already charge.
  const fixedDenominator =
    typeof fullRun === "number" && Number.isFinite(fullRun) && fullRun > 0
      ? Math.max(input.nominalProducedRevenue, fullRun * COST_PLUS_MIN_UTILISATION)
      : input.nominalProducedRevenue;
  const basis = {
    inputCostShare: input.inputsCost / input.inputCostIndex / input.nominalProducedRevenue,
    fixedCostShare: input.fixedCost / fixedDenominator,
    turn: input.turn,
  };
  return validCostPlusBasis(basis) ? basis : undefined;
}

/**
 * Recorded operating cost plus markup; output scarcity never multiplies this price.
 *
 * The index is bounded by the same realization clamp the input bill uses
 * (`priceRealizationFactor`), so the quote passes material inflation through
 * exactly as far as the bill charges it. A tighter cap here (it was 1.5 while
 * the bill ran to 2.0) quoted below cost whenever inputs averaged above 2.25x
 * base, so a sold-out plant lost money at any markup.
 */
export function costPlusPriceFactor(
  index: number,
  markup: number,
  inputShare = 1,
  fixedShare = 0
): number {
  const boundedIndex = Number.isFinite(index)
    ? Math.max(PRICE_REALIZATION_MIN, Math.min(PRICE_REALIZATION_MAX, index))
    : 1;
  const share = Number.isFinite(inputShare) ? Math.max(0, inputShare) : 0;
  const fixed = Number.isFinite(fixedShare) ? Math.max(0, fixedShare) : 0;
  return (fixed + share * boundedIndex) * (1 + clampPricingPosture(markup));
}

/**
 * Last run's operating cost per unit made, per output lane: inputs at what the
 * plant paid, wages and site bills (arrears included), from its settled
 * receipt. A plant with several outputs splits the bill by each output's value
 * at the reference price. Wages and site bills are spread over no less than
 * COST_PLUS_MIN_UTILISATION of a full run, so a throttled plant cannot price
 * itself into a spiral. A lane that made nothing has no cost.
 */
export function costPlusUnitCosts(input: {
  receipt: {
    capacityUnits?: number;
    inputsConsumed?: number;
    minorInputPremium?: number;
    labourPaid?: number;
    labourArrears?: number;
    otherOperatingPaid?: number;
    otherOperatingArrears?: number;
    products?: readonly { commodity: string; book: string; producedUnits?: number }[];
  };
  /** Extra per-turn operating charges (overhead, dominance, compliance, revenue drag) in anchor units. */
  extraFixedCost?: number;
  outputs: readonly {
    commodity: string;
    book: string;
    unitsPerOutput: number;
    referenceUnitPrice: number;
  }[];
}): Record<string, number> {
  const num = (x: number | undefined) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const r = input.receipt;
  const inputs = Math.max(0, num(r.inputsConsumed) + num(r.minorInputPremium));
  const fixed = Math.max(
    0,
    num(r.labourPaid) +
      num(r.labourArrears) +
      num(r.otherOperatingPaid) +
      num(r.otherOperatingArrears) +
      Math.max(0, num(input.extraFixedCost))
  );
  const sameBook = (commodity: string, a: string, b: string) =>
    a === b ||
    (isCountryBookCommodity(commodity) &&
      (a.startsWith("state:") || a.startsWith("country:")) &&
      (b.startsWith("state:") || b.startsWith("country:")));
  const made = (o: { commodity: string; book: string }) =>
    Math.max(
      0,
      num(
        r.products?.find(
          (p) => p.commodity === o.commodity && sameBook(o.commodity, p.book, o.book)
        )?.producedUnits
      )
    );
  const produced = input.outputs.filter((o) => o.unitsPerOutput > 0 && made(o) > 0);
  const value = produced.reduce((sum, o) => sum + made(o) * Math.max(0, o.referenceUnitPrice), 0);
  const costs: Record<string, number> = {};
  for (const o of produced) {
    const units = made(o);
    const share =
      value > 0
        ? (units * Math.max(0, o.referenceUnitPrice)) / value
        : produced.length > 0
          ? 1 / produced.length
          : 0;
    const floorUnits =
      COST_PLUS_MIN_UTILISATION * Math.max(0, num(r.capacityUnits)) * o.unitsPerOutput;
    const unitCost = (inputs * share) / units + (fixed * share) / Math.max(units, floorUnits);
    if (Number.isFinite(unitCost) && unitCost > 0) costs[`${o.commodity}|${o.book}`] = unitCost;
  }
  return costs;
}

/**
 * The cost-plus ask: unit cost times (1 + markup), capped at the price ceiling.
 * Without a cost (no settled run yet) the seller asks the market price.
 */
export function costPlusAsk(input: {
  unitCost: number | undefined;
  markup: number;
  marketUnitPrice: number;
  ceilingUnitPrice: number;
}): { ask: number; basis: "cost" | "market"; capped: boolean } {
  const unitCost = input.unitCost;
  if (!(typeof unitCost === "number" && Number.isFinite(unitCost) && unitCost > 0))
    return { ask: Math.max(0, input.marketUnitPrice), basis: "market", capped: false };
  // The markup is the policy's own: a posture is clamped where the policy is built.
  const markup = Number.isFinite(input.markup) && input.markup > -1 ? input.markup : 0;
  const raw = unitCost * (1 + markup);
  const ceiling = input.ceilingUnitPrice;
  const effectiveCeiling =
    Number.isFinite(ceiling) && ceiling > 0
      ? ceiling < unitCost
        ? unitCost * (1 + Math.max(0, markup))
        : ceiling
      : Infinity;
  const capped = Number.isFinite(effectiveCeiling) && raw > effectiveCeiling;
  return { ask: capped ? effectiveCeiling : raw, basis: "cost", capped };
}
