/** What builds under way add to each plant, and how a price path is marked afterwards. Pure. */

export interface BuildOrderRow {
  /** The plant the order belongs to. */
  id: string;
  /** The plant's size when the order was read, in the same daily units as the order. */
  size: number;
  units: number;
  startTurn: number;
  onlineTurn: number;
  /** Share already in place when the order was read, for orders that follow their materials. */
  delivered: number | null;
  /** Share in place when the delivery line starts. */
  base: number;
  /** Money the whole order spends on building work. Copies kept by older versions lack these. */
  cost?: number;
  country?: string;
  industry?: string;
}

/** Share of an order in place on a turn. Orders paced by materials run on from where they were. */
export function shareInPlace(order: BuildOrderRow, turn: number, readAt: number): number {
  const from = order.delivered === null ? order.startTurn : readAt;
  const start = order.delivered ?? order.base;
  if (turn >= order.onlineTurn || order.onlineTurn <= from) return turn >= order.onlineTurn ? 1 : 0;
  const passed = Math.max(0, (turn - from) / (order.onlineTurn - from));
  return start + (1 - start) * passed;
}

/** How much bigger each plant gets between two turns from builds already ordered, as a fraction. */
export function growthFromBuilds(
  orders: readonly BuildOrderRow[],
  from: number,
  to: number,
  readAt: number
): Map<string, number> {
  const plants = new Map<string, { before: number; gained: number }>();
  for (const order of orders) {
    const placed = (turn: number) => order.units * shareInPlace(order, turn, readAt);
    const plant = plants.get(order.id) ?? { before: order.size, gained: 0 };
    plant.before += placed(from) - placed(readAt);
    plant.gained += placed(to) - placed(from);
    plants.set(order.id, plant);
  }
  const growth = new Map<string, number>();
  for (const [id, { before, gained }] of plants)
    if (before > 0 && gained > 0) growth.set(id, gained / before);
  return growth;
}

export type Prices = Readonly<Record<string, number>>;

export interface PathMark {
  turn: number;
  goods: number;
  /** Average size of the miss, as a fraction of the real price. */
  miss: number;
  /** The same for "prices stay where they were". */
  noChange: number;
  worst: { good: string; miss: number }[];
}

export function markPath(
  start: Prices,
  path: readonly { turn: number; prices: Prices }[],
  actual: ReadonlyMap<number, Prices>
): PathMark[] {
  return path.flatMap((step): PathMark[] => {
    const real = actual.get(step.turn);
    if (!real) return [];
    const goods = Object.keys(real).filter(
      (good) => real[good] > 0 && step.prices[good] > 0 && start[good] > 0
    );
    if (goods.length === 0) return [];
    const off = (prices: Prices, good: string) => Math.abs(prices[good] / real[good] - 1);
    const average = (prices: Prices) =>
      goods.reduce((sum, good) => sum + off(prices, good), 0) / goods.length;
    return [
      {
        turn: step.turn,
        goods: goods.length,
        miss: average(step.prices),
        noChange: average(start),
        worst: goods
          .map((good) => ({ good, miss: step.prices[good] / real[good] - 1 }))
          .sort((a, b) => Math.abs(b.miss) - Math.abs(a.miss))
          .slice(0, 5),
      },
    ];
  });
}
