import { fundedBuyerKind } from "./fundedBuyerDemandRules";
import type { ProducerTradeReceipt } from "./producerQuotes";

/** Actual healthcare purchases by government wallets, in settlement units per turn. */
export interface RegionalGovernmentPurchases {
  byState: Record<string, number>;
  /** Sales whose seller market cannot be resolved to a state. */
  unlocated: number;
}

export function regionalGovernmentPurchases(
  receipt: ProducerTradeReceipt
): RegionalGovernmentPurchases | null {
  try {
    return readRegionalGovernmentPurchases(receipt);
  } catch {
    // Reporting must never interrupt settlement if a receipt is incomplete.
    return null;
  }
}

function readRegionalGovernmentPurchases(
  receipt: ProducerTradeReceipt
): RegionalGovernmentPurchases | null {
  if (
    !receipt ||
    !Array.isArray(receipt.orders) ||
    !Array.isArray(receipt.offers) ||
    !Array.isArray(receipt.fills)
  )
    return null;
  const orders = new Map<string, ProducerTradeReceipt["orders"][number]>(
    receipt.orders.map((order) => [order.id, order])
  );
  const offers = new Map<string, ProducerTradeReceipt["offers"][number]>(
    receipt.offers.map((offer) => [offer.id, offer])
  );
  const byState: Record<string, number> = {};
  let unlocated = 0;
  for (const fill of receipt.fills) {
    const order = orders.get(fill.orderId);
    if (!order || typeof order.commodity !== "string" || typeof order.accountId !== "string")
      return null;
    if (
      order.commodity !== "healthcare_services" ||
      fundedBuyerKind(order.accountId) !== "publicBuyer" ||
      fill.kind !== "sale"
    )
      continue;
    if (!Number.isFinite(fill.units) || fill.units < 0) return null;
    const book = fill.spillBook ?? order.book;
    if (typeof book !== "string" || !book) return null;
    const match = /^(?:wide:)?state:([A-Za-z0-9_-]+)$/.exec(book);
    const validWide =
      !book.startsWith("wide:") ||
      (fill.spillBook === book &&
        order.fallbackOfferIds?.some((id) => {
          const offer = offers.get(id);
          return offer?.book === book && offer.commodity === order.commodity;
        }));
    if (book.startsWith("wide:") && (!match || !validWide)) return null;
    if (match && validWide) byState[match[1]] = (byState[match[1]] ?? 0) + fill.units;
    else unlocated += fill.units;
  }
  return { byState, unlocated };
}
