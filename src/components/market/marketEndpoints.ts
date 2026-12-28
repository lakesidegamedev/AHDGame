/**
 * Endpoint paths and response shapes shared by the market hub and its tab
 * panels.
 *
 * The panels are lazily imported (`MarketHub` renders one per tab), so any
 * constant the hub itself needs cannot live beside a panel: a static import of
 * `MarketPanels` or `SupplyDealsPanel` pulled the whole panel, its tables and
 * the commodity catalogue into the hub's first load. Keep this module to URLs,
 * types and plain literals so it stays cheap for both sides.
 */
import type { BondListing, SortDir, SortField } from "@/app/country/[code]/stockmarket/types";
import type { FundListItem } from "@/components/indexFunds/types";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  OFFER_SORT_DEFAULT_DIR,
  type OfferView,
} from "@/lib/corporations/supplyExchange/offerOrdering";
import type { SupplyListingView } from "@/lib/db/types/supplyListing";
import type {
  BondCounts,
  BondListingTypeFilter,
  BondSortDir,
  BondSortField,
} from "@/lib/bonds/listing";
import type { OfferCorporation } from "./SupplyOfferRow";

export const STOCKS_URL = "/api/stock-exchange?exchange=global";
export const STOCKS_PAGE_SIZE = 50;

export interface StocksUrlOptions {
  page?: number;
  pageSize?: number;
  sort?: SortField;
  sortDir?: SortDir;
  timeframe?: "1h" | "24h" | "48h";
  search?: string;
  includeNpp?: boolean;
  owner?: "all" | "npp" | "player";
}

export const stocksUrl = (exchange: string, options?: StocksUrlOptions) => {
  const base = `/api/stock-exchange?exchange=${encodeURIComponent(exchange)}`;
  if (!options) return base;
  const params = new URLSearchParams();
  if (options.page != null) params.set("page", String(options.page));
  if (options.pageSize != null) params.set("pageSize", String(options.pageSize));
  if (options.sort) params.set("sort", options.sort);
  if (options.sortDir) params.set("sortDir", options.sortDir);
  if (options.timeframe) params.set("timeframe", options.timeframe);
  if (options.owner !== undefined) {
    params.set("owner", options.owner);
    params.set("includeNpp", options.owner === "player" ? "0" : "1");
  } else if (options.includeNpp !== undefined) {
    params.set("includeNpp", options.includeNpp ? "1" : "0");
  }
  const trimmed = options.search?.trim();
  if (trimmed) params.set("search", trimmed);
  const qs = params.toString();
  return qs ? `${base}&${qs}` : base;
};
export const BONDS_URL = "/api/bonds";

export interface BondsUrlOptions {
  exchange?: string;
  type?: BondListingTypeFilter;
  showDefaulted?: boolean;
  availableOnly?: boolean;
  search?: string;
  sort?: BondSortField;
  sortDir?: BondSortDir;
  page?: number;
  pageSize?: number;
}

/** One page of the bonds listing: the route pages, sorts and filters in full. */
export const bondsUrl = (options: BondsUrlOptions = {}) => {
  const params = new URLSearchParams();
  if (options.exchange && options.exchange !== "global") {
    params.set("exchange", options.exchange);
  }
  if (options.type && options.type !== "all") params.set("type", options.type);
  if (options.showDefaulted) params.set("defaulted", "1");
  if (options.availableOnly) params.set("available", "1");
  if (options.sort) params.set("sort", options.sort);
  if (options.sortDir) params.set("sortDir", options.sortDir);
  if (options.page != null) params.set("page", String(options.page));
  if (options.pageSize != null) params.set("pageSize", String(options.pageSize));
  const trimmed = options.search?.trim();
  if (trimmed) params.set("search", trimmed);
  const qs = params.toString();
  return qs ? `${BONDS_URL}?${qs}` : BONDS_URL;
};

/** Overview cards show five rows, so they ask for only those. */
export const STOCKS_PREVIEW_URL = `${STOCKS_URL}&preview=5`;
export const BONDS_PREVIEW_URL = `${BONDS_URL}?preview=5`;
export const FUNDS_URL = "/api/investment-funds?exchange=global";

export function sectorsUrl(page: number, filters?: { country?: string; type?: string }) {
  const params = new URLSearchParams({
    view: "forSale",
    sort: "revenue",
    dir: "desc",
    page: String(page),
  });
  if (filters?.country) params.set("country", filters.country);
  if (filters?.type) params.set("type", filters.type);
  return `/api/sectors?${params}`;
}

export const SUPPLY_PAGE_SIZE = 20;

/** GET /api/supply-offers, as both the hub preview and the deals panel read it. */
export interface SupplyOffersResponse {
  enabled: boolean;
  offers: SupplyListingView[];
  myCorporations: OfferCorporation[];
  currentTurn: number;
  page: number;
  hasMore: boolean;
  /** Offers matching the filters. */
  total: number;
  /** Every open offer in the commodity scope, before the source and side filters. */
  totalAll?: number;
}

/** Query string for GET /api/supply-offers; omits anything left at its default. */
export function offersQuery(filters: OfferView, page?: number, pageSize?: number): string {
  const params = new URLSearchParams();
  if (page) params.set("page", String(page));
  if (pageSize) params.set("pageSize", String(pageSize));
  params.set("kind", filters.kind);
  if (filters.side !== "both") params.set("side", filters.side);
  if (filters.commodity) params.set("commodity", filters.commodity);
  params.set("sort", filters.sort);
  if (filters.dir !== OFFER_SORT_DEFAULT_DIR[filters.sort]) params.set("dir", filters.dir);
  return params.toString();
}

export interface BondsResponse {
  bonds?: BondListing[];
  totalOutstanding?: number;
  totalCount?: number;
  page?: number;
  pageSize?: number;
  totalPages?: number;
  counts?: BondCounts;
}

export interface FundsResponse {
  funds?: FundListItem[];
}

/** One sector offered for sale, as the sectors tab renders it. */
export interface SectorForSale {
  id: string;
  sectorType: OperatingSectorType;
  sectorTypeLabel: string;
  stateName: string;
  countryName: string;
  countryFlag: string;
  corporationId: string | null;
  corporationName: string | null;
  corporationSequentialId: number | null;
  revenueAnchor: number;
  margin: number | null;
  growthRate: number | null;
  forSalePrice: number | null;
}

export interface SectorsForSaleResponse {
  page: number;
  totalPages: number;
  totalItems: number;
  sectors: SectorForSale[];
  counts: { unowned: number; owned: number; forSale: number };
  filters: {
    countries: { value: CountryId; label: string; flag: string }[];
    sectorTypes: { value: OperatingSectorType; label: string }[];
  };
}
