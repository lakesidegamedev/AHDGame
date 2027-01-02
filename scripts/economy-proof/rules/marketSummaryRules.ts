/** The figures a quick check compares, read from one solved market. */

export interface GoodSummary {
  /** Units buyers asked for and got, all buyers together. */
  requested: number;
  delivered: number;
  /** Average price paid per unit, or null when nothing sold. */
  price: number | null;
}

export interface MarketSummary {
  goods: Record<string, GoodSummary>;
  /** Share of physical capacity that ran, each plant weighted by its output's reference value. */
  capacityUsed: number;
  /** Output by kind of plant, in units. */
  madeBySector: Record<string, number>;
  revenue: number;
  profit: number;
  wages: number;
  /** Share of household orders delivered, weighted by reference value. */
  householdFill: number;
  /** Share of goods where buyers got under 90% of what they asked for. */
  goodsShort: number;
  averageFill: number;
  /** Cash after the market over cash before, minus one. Trade moves cash and never makes it. */
  cashDrift: number;
}

export function fillOf(row: { requested: number; delivered: number }): number {
  return row.requested > 0 ? Math.min(1, row.delivered / row.requested) : 1;
}

export function fillFigures(goods: Record<string, GoodSummary>) {
  const fills = Object.values(goods)
    .filter((row) => row.requested > 0)
    .map(fillOf);
  if (fills.length === 0) return { goodsShort: 0, averageFill: 1 };
  return {
    goodsShort: fills.filter((fill) => fill < 0.9).length / fills.length,
    averageFill: fills.reduce((sum, fill) => sum + fill, 0) / fills.length,
  };
}
