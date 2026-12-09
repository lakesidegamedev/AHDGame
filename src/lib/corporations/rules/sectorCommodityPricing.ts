import type { CorporateSector } from "@/lib/db/types/corporation";
import { fundedClearingReading } from "@/lib/corporations/fundedClearingReading";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { fundedSaleRecord } from "./fundedSaleRecord";

/**
 * Each output's share of last turn's revenue. A settled plant was paid per
 * product on its receipt, so its split comes from there; the clearing split is
 * only for plants with no current receipt.
 */
export function outputRevenueShares(
  receiptSales: ReadonlyMap<string, { revenue: number }> | null,
  clearingShares: Partial<Record<string, number>> | null | undefined
): Partial<Record<string, number>> {
  if (!receiptSales)
    return clearingShares && typeof clearingShares === "object" ? clearingShares : {};
  let total = 0;
  for (const sale of receiptSales.values()) total += Math.max(0, sale.revenue);
  if (!(total > 0)) return {};
  const shares: Partial<Record<string, number>> = {};
  for (const [commodity, sale] of receiptSales)
    shares[commodity] = Math.max(0, sale.revenue) / total;
  return shares;
}

/**
 * One output's posted asking price, the average this plant was actually paid
 * per unit sold, and the price that cleared its lane, anchor per unit.
 */
export interface PricingAsk {
  commodity: string;
  askingUnitPrice: number;
  /** Revenue over units sold outside, null when nothing sold. */
  paidUnitPrice: number | null;
  /** The lane's clearing price: a market reading, not this plant's own sales. */
  marketUnitPrice: number | null;
  /** Cost-plus basis of the ask; no unitCost = no cost history, so it asked the market. */
  costPlus?: { markup: number; unitCost?: number; capped?: true };
}

/** Offer-weighted ask per output, beside what this plant was paid and its lane's clearing price. */
export function pricingAsks(
  products:
    | readonly {
        commodity: string;
        book: string;
        offeredUnits: number;
        askingUnitPrice?: number;
        soldUnits?: number;
        revenue?: number;
        costPlus?: { markup: number; unitCost?: number; capped?: true };
      }[]
    | undefined,
  laneClearingPrices: Readonly<Record<string, number | undefined>> | undefined
): PricingAsk[] {
  const rows = new Map<
    string,
    {
      offered: number;
      askValue: number;
      sold: number;
      revenue: number;
      market: number | null;
      costPlus?: PricingAsk["costPlus"];
    }
  >();
  for (const product of products ?? []) {
    const ask = product.askingUnitPrice;
    if (!(product.offeredUnits > 0) || typeof ask !== "number" || !(ask > 0)) continue;
    const market = laneClearingPrices?.[laneKeyOf(product.commodity, product.book)];
    const row = rows.get(product.commodity) ?? {
      offered: 0,
      askValue: 0,
      sold: 0,
      revenue: 0,
      market: null,
    };
    row.offered += product.offeredUnits;
    row.askValue += ask * product.offeredUnits;
    if (typeof product.soldUnits === "number" && product.soldUnits > 0) {
      row.sold += product.soldUnits;
      row.revenue +=
        typeof product.revenue === "number" && product.revenue > 0 ? product.revenue : 0;
    }
    if (row.market == null && typeof market === "number" && market > 0) row.market = market;
    if (!row.costPlus && product.costPlus) row.costPlus = product.costPlus;
    rows.set(product.commodity, row);
  }
  return [...rows]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([commodity, row]) => ({
      commodity,
      askingUnitPrice: row.askValue / row.offered,
      paidUnitPrice: row.sold > 0 ? row.revenue / row.sold : null,
      marketUnitPrice: row.market,
      ...(row.costPlus ? { costPlus: row.costPlus } : {}),
    }));
}

/** Prefer funded sales from the receipt, with legacy clearing figures as an estimate. */
export function pricingSalesReading(
  sector: Pick<
    CorporateSector,
    | "producerSettlement"
    | "soldByCommodityTurn"
    | "effectivePosture"
    | "soldFraction"
    | "clearingFactor"
  >,
  isCeo: boolean
): {
  salesBasis: "settlement" | "estimate";
  effectivePosture: number | null;
  soldFraction: number | null;
  ownSiteFraction?: number | null;
  clearingFactor: number | null;
} {
  const record = fundedSaleRecord(sector.producerSettlement, sector.soldByCommodityTurn);
  if (record) {
    const funded = fundedClearingReading(record, record.turn);
    return {
      salesBasis: "settlement",
      effectivePosture: null,
      soldFraction: funded?.soldFraction ?? null,
      // Own-site deliveries are CEO-only intel, like the per-output rows.
      ...(funded && isCeo ? { ownSiteFraction: funded.ownSiteFraction } : {}),
      clearingFactor: funded?.clearingFactor ?? null,
    };
  }
  const finiteOrNull = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  return {
    salesBasis: "estimate",
    effectivePosture: finiteOrNull(sector.effectivePosture),
    soldFraction: finiteOrNull(sector.soldFraction),
    clearingFactor: finiteOrNull(sector.clearingFactor),
  };
}
