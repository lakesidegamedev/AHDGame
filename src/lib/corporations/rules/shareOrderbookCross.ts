export interface CrossableShareOrder {
  id: string;
  type: "buy" | "sell";
  characterId: string;
  pricePerShare: number;
  sharesRemaining: number;
  createdAtMs: number;
  availableShares?: number;
}

export interface ShareOrderCrossFill {
  buyOrderId: string;
  sellOrderId: string;
  buyerCharacterId: string;
  sellerCharacterId: string;
  shares: number;
  executionPrice: number;
}

/**
 * Matches crossing character limit orders in price-time priority at the maker
 * (older order) price, skipping self-trades and capping each seller's total
 * matched shares by their live available holding.
 */
export function crossShareOrders(orders: readonly CrossableShareOrder[]): ShareOrderCrossFill[] {
  const buys = orders
    .filter((o) => o.type === "buy" && o.sharesRemaining > 0 && o.pricePerShare > 0)
    .map((o) => ({ ...o }))
    .sort((a, b) => b.pricePerShare - a.pricePerShare || a.createdAtMs - b.createdAtMs);

  const sells = orders
    .filter((o) => o.type === "sell" && o.sharesRemaining > 0 && o.pricePerShare > 0)
    .map((o) => ({ ...o }))
    .sort((a, b) => a.pricePerShare - b.pricePerShare || a.createdAtMs - b.createdAtMs);

  const sellerAvailable = new Map<string, number>();
  for (const s of sells) {
    if (s.availableShares != null && Number.isFinite(s.availableShares)) {
      const prev = sellerAvailable.get(s.characterId);
      const cap = Math.max(0, Math.floor(s.availableShares));
      sellerAvailable.set(s.characterId, prev == null ? cap : Math.min(prev, cap));
    }
  }

  const fills: ShareOrderCrossFill[] = [];
  for (const buy of buys) {
    if (buy.sharesRemaining <= 0) continue;
    for (const sell of sells) {
      if (buy.sharesRemaining <= 0) break;
      if (sell.sharesRemaining <= 0) continue;
      if (sell.pricePerShare > buy.pricePerShare) break;
      if (buy.characterId === sell.characterId) continue;

      const sellerCap = sellerAvailable.get(sell.characterId);
      const maxSell =
        sellerCap == null ? sell.sharesRemaining : Math.min(sell.sharesRemaining, sellerCap);
      const matched = Math.floor(Math.min(buy.sharesRemaining, maxSell));
      if (matched <= 0) continue;

      const executionPrice =
        buy.createdAtMs <= sell.createdAtMs ? buy.pricePerShare : sell.pricePerShare;
      buy.sharesRemaining -= matched;
      sell.sharesRemaining -= matched;
      if (sellerCap != null) {
        sellerAvailable.set(sell.characterId, Math.max(0, sellerCap - matched));
      }

      fills.push({
        buyOrderId: buy.id,
        sellOrderId: sell.id,
        buyerCharacterId: buy.characterId,
        sellerCharacterId: sell.characterId,
        shares: matched,
        executionPrice,
      });
    }
  }
  return fills;
}
