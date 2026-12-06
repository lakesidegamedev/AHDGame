import { fundedBuyerKind } from "./fundedBuyerDemandRules";
import { rustBinaryFillViews, type ProducerTradeReceipt } from "./producerQuotes";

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
  const allOrderIds = new Set<string>();
  const invalidOrderIds = new Set<string>();
  const healthcareOrders = new Map<string, ProducerTradeReceipt["orders"][number]>();
  const kinds = new Map<string, ReturnType<typeof fundedBuyerKind>>();
  for (const order of receipt.orders) {
    allOrderIds.add(order.id);
    invalidOrderIds.delete(order.id);
    healthcareOrders.delete(order.id);
    if (typeof order.commodity !== "string" || typeof order.accountId !== "string") {
      invalidOrderIds.add(order.id);
      continue;
    }
    if (order.commodity !== "healthcare_services") continue;
    let kind = kinds.get(order.accountId);
    if (kind === undefined) {
      kind = fundedBuyerKind(order.accountId);
      kinds.set(order.accountId, kind);
    }
    if (kind === "publicBuyer") healthcareOrders.set(order.id, order);
  }
  let offers: Map<string, ProducerTradeReceipt["offers"][number]> | undefined;
  const byState: Record<string, number> = {};
  let unlocated = 0;
  const binary = rustBinaryFillViews.get(receipt.fills);
  if (binary) {
    const { fillsU32, fillsF64, books } = binary;
    for (let i = 0; i < receipt.fills.length; i++) {
      const u = i * 8;
      const oi = fillsU32[u];
      const order = receipt.orders[oi];
      if (!order || !allOrderIds.has(order.id) || invalidOrderIds.has(order.id)) return null;
      if (!healthcareOrders.has(order.id) || (fillsU32[u + 1] & 1) !== 0) continue;
      const units = fillsF64[i * 3 + 1];
      if (!Number.isFinite(units) || units < 0) return null;
      const spill = fillsU32[u + 5];
      const book = spill === 0xffffffff ? order.book : books[spill];
      if (typeof book !== "string" || !book) return null;
      const match = /^(?:wide:)?state:([A-Za-z0-9_-]+)$/.exec(book);
      if (book.startsWith("wide:") && !offers)
        offers = new Map(receipt.offers.map((offer) => [offer.id, offer]));
      const validWide =
        !book.startsWith("wide:") ||
        (spill !== 0xffffffff &&
          order.fallbackOfferIds?.some((id: string) => {
            const offer = offers?.get(id);
            return offer?.book === book && offer.commodity === order.commodity;
          }));
      if (book.startsWith("wide:") && (!match || !validWide)) return null;
      if (match && validWide) byState[match[1]] = (byState[match[1]] ?? 0) + units;
      else unlocated += units;
    }
    return { byState, unlocated };
  }
  for (const fill of receipt.fills) {
    if (!allOrderIds.has(fill.orderId) || invalidOrderIds.has(fill.orderId)) return null;
    const order = healthcareOrders.get(fill.orderId);
    if (!order || fill.kind !== "sale") continue;
    if (!Number.isFinite(fill.units) || fill.units < 0) return null;
    const book = fill.spillBook ?? order.book;
    if (typeof book !== "string" || !book) return null;
    const match = /^(?:wide:)?state:([A-Za-z0-9_-]+)$/.exec(book);
    if (book.startsWith("wide:") && !offers)
      offers = new Map(receipt.offers.map((offer) => [offer.id, offer]));
    const validWide =
      !book.startsWith("wide:") ||
      (fill.spillBook === book &&
        order.fallbackOfferIds?.some((id) => {
          const offer = offers?.get(id);
          return offer?.book === book && offer.commodity === order.commodity;
        }));
    if (book.startsWith("wide:") && (!match || !validWide)) return null;
    if (match && validWide) byState[match[1]] = (byState[match[1]] ?? 0) + fill.units;
    else unlocated += fill.units;
  }
  return { byState, unlocated };
}
