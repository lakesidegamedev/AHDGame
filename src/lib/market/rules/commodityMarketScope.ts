/**
 * Local service markets. Visits, leases, crew-days, events and haulage sell
 * in the state where they are produced; see commodityMarketScope. Remote
 * services and physical goods can reach other countries.
 */
import { COMMODITY_TYPES, type CommodityType } from "@/lib/constants/commoditiesCore";

export type CommodityMarketScope = "reachable" | "state";

/** Software, consulting and other remotely delivered services remain reachable. */
export function commodityMarketScope(commodity: CommodityType): CommodityMarketScope {
  switch (commodity) {
    case "freight":
    case "construction_services":
    case "healthcare_services":
    case "real_estate_services":
      return "state";
    default:
      return "reachable";
  }
}

export function isStateScopedCommodity(commodity: CommodityType): boolean {
  return commodityMarketScope(commodity) === "state";
}

export const STATE_SCOPED_COMMODITIES = COMMODITY_TYPES.filter(isStateScopedCommodity);

/**
 * Non-tradeable domestic services the funded market books per country:
 * all four domestic services (freight, construction, healthcare, real estate)
 * share one consistent national book instead of splitting across state vs
 * country special cases.
 */
export function isCountryBookCommodity(commodity: string): boolean {
  return (
    commodity === "freight" ||
    commodity === "construction_services" ||
    commodity === "healthcare_services" ||
    commodity === "real_estate_services"
  );
}

export type CommodityBookScope = "state" | "country" | "world";

/** Unified book scope used across clearing, preparation, and UI. */
export function commodityBookScope(commodity: CommodityType): CommodityBookScope {
  if (isCountryBookCommodity(commodity)) return "country";
  if (isStateScopedCommodity(commodity)) return "state";
  return "world";
}
