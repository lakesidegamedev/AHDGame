import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";

/** Reference price of a good, used to add unlike goods up. */
export const basePrice = (good: string) => COMMODITY_BASE_PRICES[good as CommodityType] ?? 0;
