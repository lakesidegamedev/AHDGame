/**
 * Shared corporation API contract types.
 *
 * Response shapes consumed by both API routes (src/app/api/corporations/…)
 * and client components. Living here keeps components from importing API
 * route modules directly (architecture audit: "app/components importing API
 * route modules").
 */
import type { CommodityType } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CommodityOutputBasisChange } from "@/lib/corporations/corpCommoditySnapshot";

export type CommodityHistoryBasisChange = CommodityOutputBasisChange;

/** One chart point of a corporation's commodity output/share history. */
export interface CommodityHistoryPoint {
  turn: number;
  outputUnits: number;
  globalSupplyUnits: number | null;
  sharePercent: number | null;
  corporateSupplyUnits?: number | null;
  corporateSharePercent?: number | null;
  stockUnits: number | null;
  outputEstimated?: boolean;
}

/** Per-commodity series returned by GET /api/corporations/[id]/commodity-history. */
export interface CommodityHistorySeries {
  commodity: CommodityType;
  label: string;
  icon: string;
  unit: string;
  points: CommodityHistoryPoint[];
}

export interface CommodityHistoryCountryScope {
  countryId: CountryId;
  isHome: boolean;
}

export interface CommodityHistoryResponse {
  isPrivate?: boolean;
  homeCountryId?: CountryId;
  scope?: "global" | CountryId;
  availableCountries?: CommodityHistoryCountryScope[];
  series: CommodityHistorySeries[];
  basisChange?: CommodityHistoryBasisChange | null;
}
