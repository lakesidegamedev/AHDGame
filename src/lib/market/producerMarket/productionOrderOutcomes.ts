/**
 * Production order observations feed shortage and price views without changing
 * trades. productionOrderOutcomes counts lower-price steps only when delivered.
 */
import type { ProducerMarketResult, PurchaseOrder } from "./rules";
import { compareId } from "./producerQuotes";

/** Compact observations for downstream price and shortage views; never mutates a fill. */
export function productionOrderOutcomes(
  orders: readonly PurchaseOrder[],
  results: ProducerMarketResult["orders"],
  spilloverUnits: ReadonlyMap<string, number>,
  hasExcludedBuyers = false
) {
  const meta = hasExcludedBuyers
    ? new Map(
        orders.map((o) => [
          o.id,
          {
            commodity: o.commodity,
            book: o.book,
            accountId: o.accountId,
            ...(o.stateId && o.id.startsWith("public:") ? { stateId: o.stateId } : {}),
            lowerStep: !!(o.demandStep && o.demandStep > 0),
          },
        ])
      )
    : null;
  let alignedOrders = orders;
  if (!meta) {
    for (let i = 1; i < orders.length; i++) {
      if (compareId(orders[i - 1].id, orders[i].id) > 0) {
        alignedOrders = [...orders].sort((a, b) => compareId(a.id, b.id));
        break;
      }
    }
  }
  return results.flatMap((o, index) => {
    const source = alignedOrders[index];
    const m = meta
      ? meta.get(o.id)
      : source
        ? {
            commodity: source.commodity,
            book: source.book,
            accountId: source.accountId,
            ...(source.stateId && source.id.startsWith("public:")
              ? { stateId: source.stateId }
              : {}),
            lowerStep: !!(source.demandStep && source.demandStep > 0),
          }
        : undefined;
    if (!m) return [];
    const { lowerStep, ...where } = m;
    // Lower-price ladder steps count only what they actually bought.
    const requestedUnits = lowerStep ? o.deliveredUnits : o.requestedUnits;
    const spilled = lowerStep ? 0 : Math.min(requestedUnits, spilloverUnits.get(o.id) ?? 0);
    return [
      {
        ...where,
        requestedUnits,
        deliveredUnits: o.deliveredUnits,
        ...(spilled > 0 ? { spilloverRequestedUnits: spilled, spilloverOrderId: o.id } : {}),
      },
    ];
  });
}
