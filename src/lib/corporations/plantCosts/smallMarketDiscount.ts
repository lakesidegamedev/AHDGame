import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import type { State } from "@/lib/db/types/state";

const MAX_RUNNING_COST_DISCOUNT = 0.2;
const SMALL_MARKET_PERCENTILE = 0.1;

/** Use comparable regional GDP so the smallest markets are eligible in every era. */
export function smallMarketRunningCostDiscounts(
  regions: readonly Pick<State, "_id" | "countryId" | "gdp">[],
  preset?: string
): Map<string, number> {
  const marketSizes = regions
    .filter((region) => region.gdp > 0 && !NATIONAL_SCOPE_IDS.has(region._id))
    .map((region) => ({
      id: region._id,
      value: gdpToAnchor(region.gdp, region.countryId, preset),
    }))
    .filter(({ value }) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a.value - b.value);
  const ceiling =
    marketSizes[Math.floor((marketSizes.length - 1) * SMALL_MARKET_PERCENTILE)]?.value;
  const discounts = new Map<string, number>();
  if (ceiling === undefined) return discounts;
  for (const { id, value } of marketSizes) {
    if (value >= ceiling) break;
    discounts.set(id, MAX_RUNNING_COST_DISCOUNT * (1 - value / ceiling));
  }
  return discounts;
}
