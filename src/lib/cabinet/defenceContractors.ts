/** One corporation that builds for a country's defence ministry, by cumulative value. */
export interface DefenceContractorView {
  corporationId: string;
  name: string;
  /** Value of every order this country has awarded the corporation, in local currency. */
  value: number;
  /** Orders counted. Cancelled and declined orders never became work. */
  orders: number;
  /** `value` as a share of the annual defence line, 0..1. Zero when there is no line. */
  shareOfDefenceLine: number;
}

/** Contractors shown. Long enough to name the industry, short enough to read. */
export const DEFENCE_CONTRACTOR_LIMIT = 10;

/**
 * Who the ministry's money actually goes to.
 *
 * Cumulative rather than live: a contractor that has delivered five orders is bigger than
 * one holding a single open order, and the panel is meant to show the shape of the
 * industry, not the current queue. Orders that were cancelled or declined are excluded:
 * a contract that never became work is not a contractor's size.
 */
export function topDefenceContractors(input: {
  contracts: ReadonlyArray<{
    corporationId: string;
    supplierName: string;
    lotsOrdered: number;
    pricePerLot: number;
    status?: string;
  }>;
  defenceLine: number;
  limit?: number;
}): DefenceContractorView[] {
  const byCorporation = new Map<string, { name: string; value: number; orders: number }>();
  for (const contract of input.contracts) {
    if (contract.status === "cancelled" || contract.status === "declined") continue;
    const value = Math.max(0, contract.lotsOrdered) * Math.max(0, contract.pricePerLot);
    if (!(value > 0)) continue;
    const row = byCorporation.get(contract.corporationId) ?? {
      name: contract.supplierName,
      value: 0,
      orders: 0,
    };
    row.value += value;
    row.orders += 1;
    byCorporation.set(contract.corporationId, row);
  }

  const line = input.defenceLine > 0 ? input.defenceLine : 0;
  return [...byCorporation.entries()]
    .map(([corporationId, row]) => ({
      corporationId,
      name: row.name,
      value: row.value,
      orders: row.orders,
      shareOfDefenceLine: line > 0 ? row.value / line : 0,
    }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    .slice(0, Math.max(1, Math.floor(input.limit ?? DEFENCE_CONTRACTOR_LIMIT)));
}
