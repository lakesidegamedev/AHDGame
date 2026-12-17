import {
  forEachProducerTradeFlowIndexed,
  type ProducerTradeFlowIndexedVisitor,
  type ProducerTradeReceipt,
} from "./producerQuotes";

export interface BuyerTradeCollector {
  buyers: Iterable<string>;
  visit: ProducerTradeFlowIndexedVisitor;
}

/** Replay once in settlement order. Keep the aggregates, never a list of expanded trades. */
export function collectBuyerTrades(
  receipt: ProducerTradeReceipt,
  ...collectors: (BuyerTradeCollector | undefined)[]
) {
  const routes = new Map<string, ProducerTradeFlowIndexedVisitor[]>();
  for (const collector of collectors) {
    if (!collector) continue;
    for (const buyer of collector.buyers) {
      let visitors = routes.get(buyer);
      if (!visitors) routes.set(buyer, (visitors = []));
      if (!visitors.includes(collector.visit)) visitors.push(collector.visit);
    }
  }
  if (!routes.size) return;
  // A fill can expand into many supplier transfers for the same order.
  let previousOrder: number | undefined;
  let visitors: ProducerTradeFlowIndexedVisitor[] | undefined;
  forEachProducerTradeFlowIndexed(
    receipt,
    (sale, offer, order, units, price, amount) => {
      if (order !== previousOrder) {
        previousOrder = order;
        visitors = routes.get(receipt.orders[order].accountId);
      }
      if (!visitors) return;
      if (visitors.length === 1) {
        const visit = visitors[0]!;
        visit(sale, offer, order, units, price, amount);
        return;
      }
      for (const visit of visitors) visit(sale, offer, order, units, price, amount);
    },
    undefined,
    new Set(routes.keys())
  );
}
