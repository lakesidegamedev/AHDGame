/**
 * World market balance classification for one commodity.
 *
 * Total supply (new output plus unsold stock carried from earlier turns)
 * determines whether buyers are short: a market whose total offers cover
 * orders is never short. Only new output determines a surplus, so an old
 * stock overhang is distinguished from plants overproducing this turn.
 *
 * Pure: quantities in, classification out.
 */

/** Total supply below this share of demand is a shortage. */
export const COMMODITY_SHORT_SUPPLY_RATIO = 0.95;

/** Supply above this share of demand is a surplus (new output) or old stock overhang (total). */
export const COMMODITY_SURPLUS_SUPPLY_RATIO = 1.05;

export type CommodityBalanceKind = "no-trade" | "short" | "surplus" | "old-stock" | "balanced";

export interface CommodityBalanceClassification {
  kind: CommodityBalanceKind;
  /** Total supply offered this turn (newSupply + stock). */
  totalSupply: number;
  /** New output produced this turn (totalSupply - stock). */
  newSupply: number;
  /** Unsold stock from earlier turns included in totalSupply. */
  stock: number;
  /** totalSupply / demand, or null when demand is zero. */
  totalRatio: number | null;
  /** newSupply / demand, or null when demand is zero. */
  newRatio: number | null;
  /**
   * True when total supply covers orders, carried stock is present, and new
   * output alone sits below the short threshold (stock is drawing down).
   */
  drawingDownStock: boolean;
}

function positive(x: number | undefined): number {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0;
}

export function classifyCommodityBalance(input: {
  supply: number;
  demand: number;
  carriedStock?: number;
}): CommodityBalanceClassification {
  const totalSupply = positive(input.supply);
  const totalDemand = positive(input.demand);
  const stock = Math.min(positive(input.carriedStock), totalSupply);
  const newSupply = totalSupply - stock;

  if (totalSupply <= 0 && totalDemand <= 0) {
    return {
      kind: "no-trade",
      totalSupply,
      newSupply,
      stock,
      totalRatio: null,
      newRatio: null,
      drawingDownStock: false,
    };
  }

  if (totalDemand <= 0) {
    return {
      kind: newSupply > 0 ? "surplus" : "old-stock",
      totalSupply,
      newSupply,
      stock,
      totalRatio: null,
      newRatio: null,
      drawingDownStock: false,
    };
  }

  const totalRatio = totalSupply / totalDemand;
  const newRatio = newSupply / totalDemand;
  const drawingDownStock =
    stock > 0 &&
    totalRatio >= COMMODITY_SHORT_SUPPLY_RATIO &&
    newRatio < COMMODITY_SHORT_SUPPLY_RATIO;

  let kind: CommodityBalanceKind;
  if (totalRatio < COMMODITY_SHORT_SUPPLY_RATIO) {
    kind = "short";
  } else if (newRatio > COMMODITY_SURPLUS_SUPPLY_RATIO) {
    kind = "surplus";
  } else if (totalRatio > COMMODITY_SURPLUS_SUPPLY_RATIO) {
    kind = "old-stock";
  } else {
    kind = "balanced";
  }

  return {
    kind,
    totalSupply,
    newSupply,
    stock,
    totalRatio,
    newRatio,
    drawingDownStock,
  };
}
