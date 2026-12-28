import type { CommodityType } from "@/lib/constants/commodities";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { State } from "@/lib/db/types";
import type { CommodityPriceRatioFn } from "./marketSignals";
import { shortfallAwareStateRatio } from "./rules/stateShortfallSignal";

export function buildNppPriceSignals(priceByCommodity: ReadonlyMap<string, CommodityPrice>): {
  priceRatioOf: CommodityPriceRatioFn;
  stateDemandOf: (commodity: CommodityType, stateId: string) => number | null;
  statePriceRatioOf: (commodity: CommodityType, stateId: string) => number | null;
  stateInputAvailabilityOf: (commodity: CommodityType, stateId: string) => number | null;
  marketUnitPriceOf: (
    commodity: CommodityType,
    countryId: string,
    stateId?: string
  ) => number | null;
} {
  const priceRatioOf: CommodityPriceRatioFn = (commodity, countryId) => {
    const doc = priceByCommodity.get(commodity);
    if (!doc || !doc.basePrice) return null;
    // Prefer the reachable-market price: the NPP brain should chase the market
    // its sectors actually clear in, not the planet-wide aggregate.
    const price =
      doc.reachablePrices?.[countryId] ?? doc.nationalPrices?.[countryId] ?? doc.globalPrice;
    if (!price || !Number.isFinite(price)) return null;
    return price / doc.basePrice;
  };

  const statePriceRatioOf = (commodity: CommodityType, stateId: string): number | null => {
    const doc = priceByCommodity.get(commodity);
    if (!doc || !doc.basePrice) return null;
    const price = doc.statePrices?.[stateId];
    if (price == null || !Number.isFinite(price)) return null;
    const stored = price / doc.basePrice;
    // Freight cannot be shipped in from a neighbor, so its state shortfall
    // counts even when the blended state price looks calm.
    return shortfallAwareStateRatio({
      commodity,
      priceRatio: stored,
      supply: doc.stateSupply?.[stateId],
      demand: doc.stateDemand?.[stateId],
    });
  };

  const stateDemandOf = (commodity: CommodityType, stateId: string): number | null => {
    const value = priceByCommodity.get(commodity)?.stateDemand?.[stateId];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  // Delivered share of each state's input demand from the prior freight
  // settlement: the fill the corporation turn throttles plants against.
  // When a state had zero demand for the input last turn, a stored 0 is absence
  // of buyers rather than evidence of starvation, so return null (unknown).
  const stateInputAvailabilityOf = (commodity: CommodityType, stateId: string): number | null => {
    const doc = priceByCommodity.get(commodity);
    const value = doc?.stateInputAvailability?.[stateId];
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    const demand = doc?.stateDemand?.[stateId];
    if (value === 0 && typeof demand === "number" && demand <= 0) return null;
    return value;
  };
  const marketUnitPriceOf = (
    commodity: CommodityType,
    countryId: string,
    stateId?: string
  ): number | null => {
    const doc = priceByCommodity.get(commodity);
    if (!doc) return null;
    const price =
      (stateId ? doc.statePrices?.[stateId] : undefined) ??
      doc.reachablePrices?.[countryId] ??
      doc.nationalPrices?.[countryId] ??
      doc.globalPrice;
    return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : null;
  };
  return {
    priceRatioOf,
    statePriceRatioOf,
    stateDemandOf,
    stateInputAvailabilityOf,
    marketUnitPriceOf,
  };
}

/** Country demand per commodity: the sum of its states' demand, memoised per lookup. */
export function countryDemandResolver(
  priceByCommodity: ReadonlyMap<string, { stateDemand?: Record<string, number> | null }>,
  states: readonly Pick<State, "_id" | "countryId">[]
): (commodity: string, countryId: string) => number | null {
  const statesByCountry = new Map<string, string[]>();
  for (const s of states) {
    const list = statesByCountry.get(String(s.countryId)) ?? [];
    list.push(String(s._id));
    statesByCountry.set(String(s.countryId), list);
  }
  const memo = new Map<string, number | null>();
  return (commodity, countryId) => {
    const key = `${commodity}|${countryId}`;
    if (memo.has(key)) return memo.get(key)!;
    const byState = priceByCommodity.get(commodity)?.stateDemand;
    const ids = statesByCountry.get(countryId) ?? [];
    const value =
      byState && ids.length ? ids.reduce((n, id) => n + (Number(byState[id]) || 0), 0) : null;
    memo.set(key, value);
    return value;
  };
}
