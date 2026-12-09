import type { settleProducerMarket } from "./rules";
import { wideEconomySeededFills } from "./wideEconomyRules";

type Result = ReturnType<typeof settleProducerMarket>;
type SpilloverMarket = Partial<Pick<Result, "tradeReceipt">> & {
  orders: readonly Pick<Result["orders"][number], "id" | "cost" | "deliveredUnits">[];
  seededFills?: ReadonlyMap<string, { units: number; cost: number }>;
};

export function spilloverOrderOutcomes(
  market: SpilloverMarket,
  householdOrderIds: ReadonlySet<string>
): Map<string, { cost: number; deliveredUnits: number }> {
  // Seeded sales count as stranded so households try real stock first.
  const seeded =
    "seededFills" in market
      ? market.seededFills
      : market.tradeReceipt && wideEconomySeededFills(market.tradeReceipt.fills);
  const outcomes = new Map<string, { cost: number; deliveredUnits: number }>();
  for (const order of market.orders) {
    if (!householdOrderIds.has(order.id)) continue;
    const fallback = seeded?.get(order.id);
    outcomes.set(order.id, {
      cost: order.cost - (fallback?.cost ?? 0),
      deliveredUnits: order.deliveredUnits - (fallback?.units ?? 0),
    });
  }
  return outcomes;
}
