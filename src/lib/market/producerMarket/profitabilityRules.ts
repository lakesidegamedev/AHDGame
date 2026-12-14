/**
 * Corporate profitability and shortage resilience rules.
 * Keeps healthy margins prevalent while letting shortages compress margins
 * without bankrupting viable firms via immediate input-cost passthrough,
 * softer minor-input shortfall premiums (1.35x), and balanced wage-share caps.
 * Pure: plain numbers in, plain numbers out.
 */

/** Softer minor-input shortage surcharge (vs legacy 2.0x) so shortages compress margins, not kill corps. */
export const RESILIENT_MINOR_SHORTFALL_PREMIUM = 1.35;

/** Target minimum operating margin floor built into automatic cost-passthrough asks (8%). */
export const AUTO_ASK_COST_PASSTHROUGH_MARGIN = 0.08;

/** Maximum share of operating surplus automatic wage-share raises may take under consumer economy. */
export const RESILIENT_WAGE_SHARE_SURPLUS_CAP = 0.55;

/** Maximum multiplier above reference price that cost-passthrough may lift an automatic ask (stays inside buyer 1.25x headroom). */
export const COST_PASSTHROUGH_MAX_REF_MULTIPLIER = 1.2;

/**
 * Realized sell-through below which automatic cost floors release so a tiny
 * residual sale (e.g. 1-5% of offered units) cannot trap a seller above
 * market clearing indefinitely.
 */
export const COST_FLOOR_RELEASE_SELL_THROUGH = 0.25;

/**
 * Computes a resilient floor for an automatic seller's ask when input costs
 * rise during a shortage.
 *
 * If the seller's market-derived ask drops below its operating unit cost
 * (inputs at market/clearing prices + normal wages and site bill), lifts the
 * ask toward cost x (1 + targetMargin), never exceeding either the buyer
 * headroom ceiling or the highest funded buyer's bid in the book so the seller
 * never prices itself out to zero sales.
 */
export function costPassthroughAskFloor(input: {
  candidateAsk: number;
  variableUnitCost: number;
  fixedCost: number;
  offeredUnits: number;
  referenceUnitPrice: number;
  /** Highest maximumUnitPrice among buyers in this lane, if known. */
  highestBuyerBid?: number;
  /** True when the seller sold nothing last turn (deep oversupply). */
  soldNothingLastTurn?: boolean;
  /** True when realized sell-through fell below COST_FLOOR_RELEASE_SELL_THROUGH. */
  lowSellThroughLastTurn?: boolean;
  /** Optional market ceiling multiplier above reference price. */
  maxMultiplier?: number;
}): number {
  const candidate = Number.isFinite(input.candidateAsk) ? Math.max(0, input.candidateAsk) : 0;
  if (input.soldNothingLastTurn || input.lowSellThroughLastTurn) return candidate;
  const units =
    Number.isFinite(input.offeredUnits) && input.offeredUnits > 0 ? input.offeredUnits : 0;
  const variable =
    Number.isFinite(input.variableUnitCost) && input.variableUnitCost > 0
      ? input.variableUnitCost
      : 0;
  const fixedPerUnit =
    units > 0 && Number.isFinite(input.fixedCost) && input.fixedCost > 0
      ? input.fixedCost / units
      : 0;
  const ref =
    Number.isFinite(input.referenceUnitPrice) && input.referenceUnitPrice > 0
      ? input.referenceUnitPrice
      : candidate;
  // Cap fixed-per-unit contribution to 25% of reference so an input-cut run
  // cannot blow up its ask off idle overhead.
  const cappedFixed = ref > 0 ? Math.min(fixedPerUnit, ref * 0.25) : fixedPerUnit;
  const unitCost = variable + cappedFixed;
  if (!(unitCost > 0)) return candidate;

  const targetFloor = unitCost * (1 + AUTO_ASK_COST_PASSTHROUGH_MARGIN);
  const maxMult =
    typeof input.maxMultiplier === "number" &&
    Number.isFinite(input.maxMultiplier) &&
    input.maxMultiplier > 1
      ? Math.min(input.maxMultiplier, COST_PASSTHROUGH_MAX_REF_MULTIPLIER)
      : COST_PASSTHROUGH_MAX_REF_MULTIPLIER;
  let ceiling = ref > 0 ? ref * maxMult : targetFloor;
  if (
    typeof input.highestBuyerBid === "number" &&
    Number.isFinite(input.highestBuyerBid) &&
    input.highestBuyerBid > 0
  ) {
    ceiling = Math.min(ceiling, input.highestBuyerBid);
  }
  const boundedFloor = Math.min(targetFloor, ceiling);

  return Math.max(candidate, boundedFloor);
}

/**
 * Determines whether a temporary loss should be absorbed gently rather than
 * triggering a hard run-cut death spiral.
 *
 * A plant that sold at least 75% of what it offered AND covered its raw
 * material costs (positive gross value added) is experiencing a temporary
 * margin squeeze, not structural collapse.
 */
export function isTemporaryMarginSqueeze(input: {
  sellThrough: number;
  revenue: number;
  inputsConsumed: number;
}): boolean {
  if (
    !Number.isFinite(input.sellThrough) ||
    !Number.isFinite(input.revenue) ||
    !Number.isFinite(input.inputsConsumed)
  )
    return false;
  return input.sellThrough >= 0.75 && input.revenue > input.inputsConsumed;
}
