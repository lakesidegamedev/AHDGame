/**
 * How much a store restocks. Orders follow smoothed demand, lean against
 * price spikes, and change by a bounded step each turn so retail damps swings
 * instead of amplifying them.
 */

/** Weight of the newest turn in expected sales. */
export const SALES_SMOOTHING = 1 / 6;
/** Weight of the newest turn in the store's reference wholesale price. */
export const REFERENCE_SMOOTHING = 1 / 3;
/** Most an order may grow or shrink from the last one, as a share. */
export const ORDER_STEP_LIMIT = 0.25;
export const PRICE_DAMPER_MIN = 0.5;
export const PRICE_DAMPER_MAX = 1.5;
/** Opportunistic buying starts once wholesale is this far under the reference. */
export const OPPORTUNISTIC_DISCOUNT = 0.95;
/** Least margin a store insists on over the most it could resell for. */
export const MIN_RESALE_MARGIN = 0.05;

export function smooth(previous: number | undefined, value: number, weight: number): number {
  if (typeof previous !== "number" || !Number.isFinite(previous)) return value;
  return previous + (value - previous) * weight;
}

/** Above 1 when wholesale is cheap against the reference, below 1 when it spikes. */
export function priceDamper(reference: number, current: number): number {
  if (!(reference > 0) || !(current > 0)) return 1;
  return Math.min(PRICE_DAMPER_MAX, Math.max(PRICE_DAMPER_MIN, reference / current));
}

/**
 * Most a store pays wholesale: what households would pay buying direct at the
 * reference price, less a minimum margin. Above it the store stops bidding
 * and households buying direct get the supply.
 */
export function bidCeiling(reference: number, friction: number): number {
  return reference / (Math.max(1e-9, 1 - friction) * (1 + MIN_RESALE_MARGIN));
}

export function restockOrder(input: {
  expectedSales: number;
  targetCoverTurns: number;
  onHand: number;
  lastOrder: number;
  /** Most stock the shelf space for this good holds. */
  shelfSpace: number;
  wholesale: number;
  reference: number;
  opportunistic: boolean;
}): number {
  const room = Math.max(0, input.shelfSpace - input.onHand);
  if (!(room > 0)) return 0;
  const damper = priceDamper(input.reference, input.wholesale);
  const cheap = input.opportunistic && input.wholesale < input.reference * OPPORTUNISTIC_DISCOUNT;
  const target = cheap
    ? input.shelfSpace
    : Math.max(0, input.targetCoverTurns) * Math.max(0, input.expectedSales) * damper;
  const desired = target - input.onHand;
  if (!(desired > 0)) return 0;
  const last = Math.max(0, input.lastOrder);
  const upper = Math.max(last, input.expectedSales) * (1 + ORDER_STEP_LIMIT);
  const lower = last * (1 - ORDER_STEP_LIMIT);
  const stepped = cheap ? desired : Math.min(upper, Math.max(lower, desired));
  return Math.min(room, stepped);
}
