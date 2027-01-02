/** Seller pricing: the range a price target may take, and what a unit cost to make. */
import type { CommodityType } from "@/lib/constants/commodities";
import { isCountryBookCommodity } from "@/lib/market/rules/commodityMarketScope";

export const PRICING_POSTURE_MIN = -0.5;
export const PRICING_POSTURE_MAX = 1.0;

export function clampPricingPosture(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(PRICING_POSTURE_MIN, Math.min(PRICING_POSTURE_MAX, value));
}

/**
 * Lowest utilisation the per-unit fixed cost is spread over.
 *
 * Matches the demand throttle's 10% floor. Below it a plant still runs a probe,
 * and dividing full-run overhead by a 1% run multiplies its quote by a hundred
 * every turn: higher price, fewer buyers, lower run, higher price again.
 * Spreading no further than the floor bounds the quote at what a plant
 * throttled to that floor would charge.
 */
export const UNIT_COST_MIN_UTILISATION = 0.1;

/**
 * Per-commodity unit operating cost from a settled funded receipt (anchor per
 * unit), splitting total operating cost by each product's value at its asking
 * or lane price. Mirrors `runUnitCosts` without requiring recipe rates, for
 * the pricing screens.
 */
export function fundedReceiptUnitCostByCommodity(
  receipt:
    | {
        inputsConsumed?: number;
        minorInputPremium?: number;
        labourPaid?: number;
        labourArrears?: number;
        otherOperatingPaid?: number;
        otherOperatingArrears?: number;
        products?: readonly {
          commodity: string;
          book: string;
          producedUnits?: number;
          askingUnitPrice?: number;
        }[];
      }
    | null
    | undefined,
  lanePrices?: Readonly<Record<string, number | undefined>>
): Map<string, number> {
  const out = new Map<string, number>();
  if (!receipt?.products?.length) return out;
  const num = (x: number | undefined) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const totalCost =
    Math.max(0, num(receipt.inputsConsumed) + num(receipt.minorInputPremium)) +
    Math.max(
      0,
      num(receipt.labourPaid) +
        num(receipt.labourArrears) +
        num(receipt.otherOperatingPaid) +
        num(receipt.otherOperatingArrears)
    );
  if (!(totalCost > 0)) return out;

  const byCommodity = new Map<string, { units: number; value: number }>();
  let totalValue = 0;
  for (const p of receipt.products) {
    const made = Math.max(0, num(p.producedUnits));
    if (!(made > 0)) continue;
    const refPrice =
      lanePrices?.[`${p.commodity}|${p.book}`] ??
      (typeof p.askingUnitPrice === "number" && p.askingUnitPrice > 0 ? p.askingUnitPrice : 1);
    const val = made * (refPrice > 0 ? refPrice : 1);
    const cur = byCommodity.get(p.commodity) ?? { units: 0, value: 0 };
    cur.units += made;
    cur.value += val;
    byCommodity.set(p.commodity, cur);
    totalValue += val;
  }

  for (const [commodity, row] of byCommodity) {
    const share = totalValue > 0 ? row.value / totalValue : 1 / byCommodity.size;
    const unitCost = (totalCost * share) / row.units;
    if (Number.isFinite(unitCost) && unitCost > 0) out.set(commodity, unitCost);
  }
  return out;
}

/**
 * Last run's operating cost per unit made, per output lane: inputs at what the
 * plant paid, wages and site bills (arrears included), from its settled
 * receipt. A plant with several outputs splits the bill by each output's value
 * at the reference price. Wages and site bills are spread over no less than
 * UNIT_COST_MIN_UTILISATION of a full run, so a throttled plant cannot price
 * itself into a spiral. A lane that made nothing has no cost.
 */
export function runUnitCosts(input: {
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
      UNIT_COST_MIN_UTILISATION * Math.max(0, num(r.capacityUnits)) * o.unitsPerOutput;
    const unitCost = (inputs * share) / units + (fixed * share) / Math.max(units, floorUnits);
    if (Number.isFinite(unitCost) && unitCost > 0) costs[`${o.commodity}|${o.book}`] = unitCost;
  }
  return costs;
}

/**
 * The lowest price an owner accepts: last run's cost of a unit times (1 +
 * markup), held under the market's price ceiling unless the cost itself is
 * above it. 0 without a recorded cost, which is no floor at all.
 */
export function priceFloor(input: {
  unitCost: number | undefined;
  markup: number;
  ceilingUnitPrice: number;
}): number {
  const { unitCost, ceilingUnitPrice: ceiling } = input;
  if (!(typeof unitCost === "number" && Number.isFinite(unitCost) && unitCost > 0)) return 0;
  const markup = Number.isFinite(input.markup) ? Math.max(0, input.markup) : 0;
  const wanted = unitCost * (1 + markup);
  return ceiling > 0 ? Math.min(wanted, Math.max(unitCost, ceiling)) : wanted;
}
