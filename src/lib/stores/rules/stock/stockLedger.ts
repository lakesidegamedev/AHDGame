/**
 * Shelf stock at average cost, and a store's turn laid out so the rows add up:
 * stock value moves only by purchases, cost of goods sold and spoilage.
 */
import type { ShelfLine, StoreGood } from "./types";

export const EMPTY_SHELF: ShelfLine = { units: 0, averageCost: 0 };

export function receive(line: ShelfLine | undefined, units: number, unitCost: number): ShelfLine {
  const held = line ?? EMPTY_SHELF;
  if (!(units > 0) || !(unitCost >= 0)) return held;
  const total = held.units + units;
  return {
    units: total,
    averageCost: (held.units * held.averageCost + units * unitCost) / total,
  };
}

export function take(
  line: ShelfLine | undefined,
  units: number
): { line: ShelfLine; units: number; costOfGoods: number } {
  const held = line ?? EMPTY_SHELF;
  const taken = Math.min(held.units, Math.max(0, units));
  const left = held.units - taken;
  return {
    line: { units: left > 1e-12 ? left : 0, averageCost: held.averageCost },
    units: taken,
    costOfGoods: taken * held.averageCost,
  };
}

export function spoil(
  line: ShelfLine | undefined,
  rate: number
): { line: ShelfLine; spoiledUnits: number; writeOff: number } {
  const held = line ?? EMPTY_SHELF;
  const lost = held.units * Math.min(1, Math.max(0, rate));
  return {
    line: { units: held.units - lost, averageCost: held.averageCost },
    spoiledUnits: lost,
    writeOff: lost * held.averageCost,
  };
}

export const stockValue = (line: ShelfLine | undefined) =>
  line ? line.units * line.averageCost : 0;

/** One store's turn. Money is per turn in the store's currency. */
export interface StoreTurnLedger {
  storeId: string;
  salesRevenue: number;
  /** Markup earned on the legacy pass-through slice during a phase-in; 0 afterwards. */
  legacyMarkupEarned: number;
  costOfGoodsSold: number;
  spoilageWriteOff: number;
  fixedRunningCost: number;
  variableRunningCost: number;
  outsideFreightCost: number;
  /** Extra running cost for generalist multi-category complexity. */
  complexityCost: number;
  /** Signed conglomerate scope surcharge (negative = single-sector credit, positive = off-focus surcharge). */
  scopeAdjustment: number;
  /** Physical freight units pulled for local/inbound vs interstate deliveries. */
  freightUnitsLocal: number;
  freightUnitsInterstate: number;
  /** Sales revenue plus any legacy markup, less cost of goods, spoilage and running costs. */
  profit: number;
  openingStockValue: number;
  purchases: number;
  closingStockValue: number;
  unitsSold: GoodRowMap;
  unitsSpoiled: GoodRowMap;
  unitsBought: GoodRowMap;
  openingUnits: GoodRowMap;
  closingUnits: GoodRowMap;
}

export type GoodRowMap = Partial<Record<StoreGood, number>>;

export function ledgerProfit(
  l: Pick<
    StoreTurnLedger,
    | "salesRevenue"
    | "legacyMarkupEarned"
    | "costOfGoodsSold"
    | "spoilageWriteOff"
    | "fixedRunningCost"
    | "variableRunningCost"
    | "outsideFreightCost"
    | "complexityCost"
    | "scopeAdjustment"
  >
): number {
  return (
    l.salesRevenue +
    l.legacyMarkupEarned -
    l.costOfGoodsSold -
    l.spoilageWriteOff -
    l.fixedRunningCost -
    l.variableRunningCost -
    l.outsideFreightCost -
    l.complexityCost -
    l.scopeAdjustment
  );
}

const near = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** Opening stock value plus purchases, less cost of goods and spoilage, is closing stock value. */
export function stockValueReconciles(l: StoreTurnLedger): boolean {
  return near(
    l.openingStockValue + l.purchases - l.costOfGoodsSold - l.spoilageWriteOff,
    l.closingStockValue
  );
}

/** Per good: opening units plus bought, less sold and spoiled, is closing units. */
export function stockUnitsReconcile(l: StoreTurnLedger): boolean {
  const goods = new Set([
    ...Object.keys(l.openingUnits),
    ...Object.keys(l.closingUnits),
    ...Object.keys(l.unitsBought),
    ...Object.keys(l.unitsSold),
  ]) as Set<StoreGood>;
  for (const g of goods) {
    const expected =
      (l.openingUnits[g] ?? 0) +
      (l.unitsBought[g] ?? 0) -
      (l.unitsSold[g] ?? 0) -
      (l.unitsSpoiled[g] ?? 0);
    if (!near(expected, l.closingUnits[g] ?? 0)) return false;
  }
  return true;
}
