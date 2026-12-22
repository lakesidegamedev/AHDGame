/**
 * Warehouse storage cap and smooth legacy-overhang drain for finished output stock.
 *
 * Multi-product plants kept at full run by a profitable sold-out sibling line
 * produce unsold co-products every turn. With only a 2%/turn excess write-down,
 * co-product piles accumulate to dozens of turns of output and get re-offered
 * each turn, inflating supply ledgers by multiples of real production.
 *
 * Pure: closing carry units and plant flow in, bounded kept stock out.
 */

const CO_PRODUCT_STOCK_COVER_MULTIPLIER = 0.25;
const SINGLE_PRODUCT_STOCK_COVER_MULTIPLIER = 4;
const OVERSTOCK_LEGACY_DRAIN_RATE = 0.25;

function positive(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Bound closing finished stock for an active production line when stock cover
 * is enabled and the plant has not opted into full stockpiling.
 *
 * Existing above-cap piles unwind smoothly at OVERSTOCK_LEGACY_DRAIN_RATE per
 * turn instead of cliff-dropping in one turn, while new overproduction cannot
 * raise stock above the draining ceiling. Idle plants (producedUnits === 0)
 * stay on the existing stock-cover write-down path.
 */
export function boundedClosingStock(input: {
  carriedUnits: number;
  openingUnits: number;
  producedUnits: number;
  deliveredUnits: number;
  recentSoldUnits?: number;
  coverTurns: number;
  isMultiProduct: boolean;
  runFullToStockpile?: boolean;
}): number {
  const carried = positive(input.carriedUnits);
  const coverTurns = positive(input.coverTurns);
  if (!(carried > 0) || !(coverTurns > 0) || input.runFullToStockpile === true) {
    return carried;
  }
  const produced = positive(input.producedUnits);
  if (!(produced > 0)) return carried;

  const delivered = positive(input.deliveredUnits);
  const recentSold = positive(input.recentSoldUnits);
  const cap = input.isMultiProduct
    ? coverTurns * CO_PRODUCT_STOCK_COVER_MULTIPLIER * Math.max(produced, delivered)
    : coverTurns *
      SINGLE_PRODUCT_STOCK_COVER_MULTIPLIER *
      Math.max(produced, delivered, recentSold);
  if (carried <= cap) return carried;

  const drainCeiling = Math.max(
    cap,
    positive(input.openingUnits) * (1 - OVERSTOCK_LEGACY_DRAIN_RATE)
  );
  return Math.min(carried, drainCeiling);
}
