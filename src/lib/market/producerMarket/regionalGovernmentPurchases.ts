import { fundedBuyerKind } from "./fundedBuyerDemandRules";
import { rustBinaryFillViews, type ProducerTradeReceipt } from "./producerQuotes";
import { rustBinaryReceiptOrderIndices } from "./wideEconomyRules";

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
  const binary = rustBinaryFillViews.get(receipt.fills);
  const isHealthcareOrder = binary && new Uint8Array(receipt.orders.length);
  const lastOrderIndex = binary && new Map<string, number>();
  const duplicates: [number, number][] = [];
  for (let i = 0; i < receipt.orders.length; i++) {
    const order = receipt.orders[i];
    if (lastOrderIndex) {
      const previous = lastOrderIndex.get(order.id);
      if (previous !== undefined) duplicates.push([previous, i]);
      lastOrderIndex.set(order.id, i);
    } else {
      allOrderIds.add(order.id);
      invalidOrderIds.delete(order.id);
      healthcareOrders.delete(order.id);
    }
    if (typeof order.commodity !== "string" || typeof order.accountId !== "string") {
      if (isHealthcareOrder) isHealthcareOrder[i] = 2;
      else invalidOrderIds.add(order.id);
      continue;
    }
    if (order.commodity !== "healthcare_services") continue;
    let kind = kinds.get(order.accountId);
    if (kind === undefined) {
      kind = fundedBuyerKind(order.accountId);
      kinds.set(order.accountId, kind);
    }
    if (kind === "publicBuyer") {
      if (isHealthcareOrder) isHealthcareOrder[i] = 1;
      else healthcareOrders.set(order.id, order);
    }
  }
  let offers: Map<string, ProducerTradeReceipt["offers"][number]> | undefined;
  const byState: Record<string, number> = {};
  let unlocated = 0;
  if (binary && isHealthcareOrder) {
    const { fillsU32, fillsF64, books } = binary;
    const orderIndices = rustBinaryReceiptOrderIndices.get(receipt.fills);
    for (let i = duplicates.length - 1; i >= 0; i--) {
      const [previous, next] = duplicates[i];
      isHealthcareOrder[previous] = isHealthcareOrder[next];
    }
    for (let i = 0; i < receipt.fills.length; i++) {
      const u = i * 8;
      const index = fillsU32[u];
      const oi = orderIndices ? orderIndices[index] : index;
      if (!(oi < isHealthcareOrder.length) || isHealthcareOrder[oi] === 2) return null;
      if (!isHealthcareOrder[oi] || (fillsU32[u + 1] & 1) !== 0) continue;
      const order = receipt.orders[oi];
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
