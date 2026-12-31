import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";

/** Reference price of a good, for adding unlike goods together. */
export const basePrice = (good: string) => COMMODITY_BASE_PRICES[good as CommodityType] ?? 0;
