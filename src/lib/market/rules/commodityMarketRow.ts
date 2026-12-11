/**
 * Pure supply/demand reconciliation and proportional bar geometry for a
 * commodity table row. Keeps displayed component rows summing exactly to the
 * displayed supply and demand totals.
 */

export interface CommodityFlowBreakdown {
  totalSupply: number;
  producerNewOutput: number;
  oldStock: number;
  backgroundSold: number;
  totalDemand: number;
  activeBuyerDemand: number;
  backgroundBought: number;
  /** Signed supply minus demand (positive = surplus, negative = deficit). */
  netUnits: number;
  /** Signed supply vs demand percent: (supply / demand - 1) * 100, null if demand <= 0. */
  balanceDeltaPct: number | null;
  /** Bar widths on a shared 0..100 scale relative to max(totalSupply, totalDemand). */
  bars: {
    newSupplyPct: number;
    oldStockPct: number;
    demandPct: number;
  };
}

function nonneg(n: number | undefined | null): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
}

export function buildCommodityFlowBreakdown(input: {
  globalSupply: number;
  globalDemand: number;
  carriedStock?: number;
  backgroundEconomy?: { sold: number; bought: number };
}): CommodityFlowBreakdown {
  const rawSupply = nonneg(input.globalSupply);
  const rawDemand = nonneg(input.globalDemand);
  const rawOldStock = Math.min(nonneg(input.carriedStock), rawSupply);
  const rawBackgroundSold = Math.min(
    nonneg(input.backgroundEconomy?.sold),
    Math.max(0, rawSupply - rawOldStock)
  );
  const rawBackgroundBought = Math.min(nonneg(input.backgroundEconomy?.bought), rawDemand);

  // Round to display integers while preserving exact additivity across every row.
  const totalSupply = Math.round(rawSupply);
  const oldStock = Math.min(Math.round(rawOldStock), totalSupply);
  const backgroundSold = Math.min(
    Math.round(rawBackgroundSold),
    Math.max(0, totalSupply - oldStock)
  );
  const producerNewOutput = Math.max(0, totalSupply - oldStock - backgroundSold);

  const totalDemand = Math.round(rawDemand);
  const backgroundBought = Math.min(Math.round(rawBackgroundBought), totalDemand);
  const activeBuyerDemand = Math.max(0, totalDemand - backgroundBought);

  const netUnits = totalSupply - totalDemand;
  const balanceDeltaPct = rawDemand > 0 ? ((rawSupply - rawDemand) / rawDemand) * 100 : null;

  const scaleMax = Math.max(rawSupply, rawDemand);
  const newSupplyTotal = Math.max(0, rawSupply - rawOldStock);
  const newSupplyPct = scaleMax > 0 ? (newSupplyTotal / scaleMax) * 100 : 0;
  const oldStockPct = scaleMax > 0 ? (rawOldStock / scaleMax) * 100 : 0;
  const demandPct = scaleMax > 0 ? (rawDemand / scaleMax) * 100 : 0;

  return {
    totalSupply,
    producerNewOutput,
    oldStock,
    backgroundSold,
    totalDemand,
    activeBuyerDemand,
    backgroundBought,
    netUnits,
    balanceDeltaPct,
    bars: {
      newSupplyPct,
      oldStockPct,
      demandPct,
    },
  };
}
