/**
 * Local commodity demand and supply agreements. Local services clear on one
 * national book per country, so every supply agreement is corporation-wide and
 * keys on the commodity alone; see commodityDemandGap and
 * supplyAgreementScopeKey.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { ReachableBookEntry } from "@/lib/trade/reachableBook";
import { domesticDemandOf } from "@/lib/trade/reachableBook";
import { isStateScopedCommodity } from "./rules/commodityMarketScope";
export {
  commodityMarketScope,
  isStateScopedCommodity,
  STATE_SCOPED_COMMODITIES,
  type CommodityMarketScope,
} from "./rules/commodityMarketScope";

type Balance = { supply: number; demand: number };

/**
 * Key under which one agreement's volume is reserved, cleared, delivered and
 * settled. Every agreement is corporation-wide, so the key is the commodity
 * alone; historical `commodity@stateId` keys still parse.
 */
export function supplyAgreementScopeKey(commodity: CommodityType): string {
  return commodity;
}

/** Inverse of {@link supplyAgreementScopeKey}, including legacy `commodity@stateId` keys. */
export function parseSupplyAgreementScopeKey(key: string): {
  commodity: CommodityType;
  stateId?: string;
} {
  const at = key.indexOf("@");
  if (at < 0) return { commodity: key as CommodityType };
  return { commodity: key.slice(0, at) as CommodityType, stateId: key.slice(at + 1) };
}

/**
 * Buyers' room for a commodity, using the same physical scope as clearing.
 *
 * State-local commodities fail closed when their state balance is missing. An
 * aggregate fallback would let an unlocated seller claim demand already used
 * by correctly located state books. Reachable commodities retain the existing
 * world fallback for pre-snapshot worlds.
 */
export function commodityDemandGap(args: {
  commodity: CommodityType;
  stateBalance?: Balance;
  reachableBook?: ReachableBookEntry;
  globalBalance?: Balance;
}): number {
  if (isStateScopedCommodity(args.commodity)) {
    return args.stateBalance ? Math.max(0, args.stateBalance.demand - args.stateBalance.supply) : 0;
  }
  if (args.reachableBook) {
    const book = args.reachableBook;
    const domesticGap = Math.max(0, domesticDemandOf(book) + book.exports - book.supply);
    const foreign = book.unmetForeignDemand;
    const reachableForeign = typeof foreign === "number" && Number.isFinite(foreign) ? foreign : 0;
    return domesticGap + Math.max(0, reachableForeign);
  }
  return Math.max(0, (args.globalBalance?.demand ?? 0) - (args.globalBalance?.supply ?? 0));
}
