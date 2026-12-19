/**
 * Pure resolution of a commodity's global traded clearing price from funded
 * producer-market lane prices. World-book goods read their `"world"` lane
 * directly; country-book domestic services (freight, construction, real estate,
 * healthcare) have no `"world"` lane and instead resolve a supply-weighted
 * composite across their traded `"country:<id>"` lanes so published global
 * prices and persisted scarcity memory stay aligned with real clearing.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import type { CountryLedger } from "../ledgerTypes";

function positiveFinite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function resolveTradedGlobalLanePrice(input: {
  commodity: CommodityType;
  laneClearingPrices?: Readonly<Record<string, number>>;
  byCountry: CountryLedger;
}): number | undefined {
  const { commodity, laneClearingPrices, byCountry } = input;
  if (!laneClearingPrices) return undefined;

  const directWorld = positiveFinite(laneClearingPrices[laneKeyOf(commodity, "world")]);
  if (directWorld !== undefined) return directWorld;

  let weightedValue = 0;
  let totalWeight = 0;
  let fallbackValue = 0;
  let fallbackWeight = 0;
  let equalSum = 0;
  let equalCount = 0;

  for (const [countryId, countryBals] of byCountry) {
    const lanePrice = positiveFinite(
      laneClearingPrices[laneKeyOf(commodity, `country:${countryId}`)]
    );
    if (lanePrice === undefined) continue;
    equalSum += lanePrice;
    equalCount += 1;
    const bal = countryBals.get(commodity);
    const supply = bal && Number.isFinite(bal.supply) && bal.supply > 0 ? bal.supply : 0;
    const demand = bal && Number.isFinite(bal.demand) && bal.demand > 0 ? bal.demand : 0;
    if (supply > 0) {
      weightedValue += lanePrice * supply;
      totalWeight += supply;
    }
    const activity = supply + demand;
    if (activity > 0) {
      fallbackValue += lanePrice * activity;
      fallbackWeight += activity;
    }
  }

  if (totalWeight > 0) return weightedValue / totalWeight;
  if (fallbackWeight > 0) return fallbackValue / fallbackWeight;
  if (equalCount > 0) return equalSum / equalCount;
  return undefined;
}
