/**
 * Pure funded-turn country and world-book pricing rules.
 *
 * Translates measured funded country books (including cross-border imports and
 * exports) and world-book lane clearing prices into country pricing inputs so
 * open importing economies track reachable market conditions rather than
 * pinning on domestic-only scarcity, while embargoed or blockaded countries
 * retain isolated scarcity pricing.
 */
import { domesticDemandOf, type ReachableBookEntry } from "@/lib/trade/reachableBook";

/** Global supply-to-demand ratio above which a world-book good is in active surplus. */
const FUNDED_GLOBAL_SURPLUS_RATIO = 1.05;

function nonNegative(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Trade-inclusive supply and demand for a country's funded pricing balance.
 *
 * Adding imports to supply and exports to domestic demand measures the balance
 * buyers and sellers actually faced instead of subtracting imports out of both
 * sides (which explodes D/S whenever domestic production is small relative to
 * imports). Embargoed countries (imports = 0) and local services reduce to
 * their exact domestic balance.
 */
export function tradeInclusiveCountryBook(book: ReachableBookEntry): {
  supply: number;
  demand: number;
} {
  return {
    supply: nonNegative(book.supply) + nonNegative(book.imports),
    demand: nonNegative(domesticDemandOf(book)) + nonNegative(book.exports),
  };
}

/**
 * Whether a funded global price should follow the traded lane clearing price.
 *
 * In a balanced market, traded clearing discovers equilibrium and unwinds stale
 * prices. During any global shortage (`demand > supply`), pay-as-asked clearing
 * on stale low asks is only a lower bound on unmet willingness to pay and must
 * not drag the global price downward below the shortage S/D price. Symmetrically,
 * during an active surplus (`supply > 1.05 * demand`), stale high asks must not
 * prop the global price above the surplus S/D price (while lower clearing prices
 * are still accepted to unwind stale high caps).
 */
export function shouldUseTradedWorldPrice(input: {
  tradedWorldPrice: number | undefined;
  globalSupply: number;
  globalDemand: number;
  fallbackGlobalPrice: number;
}): boolean {
  const { tradedWorldPrice, globalSupply, globalDemand, fallbackGlobalPrice } = input;
  if (
    tradedWorldPrice === undefined ||
    !Number.isFinite(tradedWorldPrice) ||
    tradedWorldPrice <= 0
  ) {
    return false;
  }
  const supply = nonNegative(globalSupply);
  const demand = nonNegative(globalDemand);
  const inShortage = demand > supply;
  if (
    inShortage &&
    Number.isFinite(fallbackGlobalPrice) &&
    tradedWorldPrice < fallbackGlobalPrice
  ) {
    return false;
  }
  const inSurplus = supply > 0 && supply > demand * FUNDED_GLOBAL_SURPLUS_RATIO;
  if (inSurplus && Number.isFinite(fallbackGlobalPrice) && tradedWorldPrice > fallbackGlobalPrice) {
    return false;
  }
  return true;
}

/**
 * Continuous world-market access share in [0, 1] for one country on a
 * world-book commodity. Unblocked economies have full access (1); economies
 * cut off by embargoes or blockades smoothly approach 0 in proportion to the
 * blocked share of world supply.
 */
function worldBookAccessShare(
  book: Pick<ReachableBookEntry, "blockedSupply"> | undefined,
  globalSupply: number
): number {
  const blocked = nonNegative(book?.blockedSupply);
  const total = nonNegative(globalSupply);
  if (!(blocked > 0) || !(total > 0)) return 1;
  return Math.max(0, Math.min(1, 1 - blocked / total));
}

/**
 * Blend a world-book country's target price between the active world clearing
 * anchor and its trade-inclusive local book price, weighted smoothly by
 * world-market access.
 */
export function resolveFundedCountryWorldAnchor(input: {
  worldAnchorPrice: number;
  localMarketPrice: number;
  book?: Pick<ReachableBookEntry, "blockedSupply">;
  globalSupply: number;
}): { targetPrice: number; worldAccess: number } {
  const worldAccess = worldBookAccessShare(input.book, input.globalSupply);
  const targetPrice =
    worldAccess * input.worldAnchorPrice + (1 - worldAccess) * input.localMarketPrice;
  return { targetPrice, worldAccess };
}
