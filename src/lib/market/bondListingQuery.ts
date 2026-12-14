/**
 * Filtering, ordering and paging for the bond market listing.
 *
 * `GET /api/bonds` reads every non-matured issue on the exchange. The bonds tab
 * renders ten rows at a time, so the browser is sent one page plus the tab
 * counts it needs instead of the whole book, which a phone cannot download and
 * parse before the request gives up.
 */
import type { BondListing } from "@/app/country/[code]/stockmarket/types";

/** "all" keeps the endpoint honest for callers that do not name a tab. */
export type BondTypeFilter = "corporate" | "sovereign";
export type BondListingTypeScope = BondTypeFilter | "all";
export type BondSortField = "yield" | "coupon" | "maturity" | "available" | "holders";
export type BondSortDir = "asc" | "desc";

export const BOND_LISTING_PAGE_SIZE = 10;
export const BOND_LISTING_MAX_PAGE_SIZE = 50;
export const BOND_LISTING_DEFAULT_SORT: BondSortField = "yield";

const TYPE_FILTERS: readonly BondTypeFilter[] = ["corporate", "sovereign"];
const SORT_FIELDS: readonly BondSortField[] = [
  "yield",
  "coupon",
  "maturity",
  "available",
  "holders",
];

export interface BondListingQuery {
  type: BondListingTypeScope;
  includeDefaulted: boolean;
  availableOnly: boolean;
  search: string;
  sort: BondSortField;
  sortDir: BondSortDir;
  page: number;
  pageSize: number;
}

export interface BondListingCounts {
  corpActive: number;
  corpDefaulted: number;
  sovActive: number;
  sovDefaulted: number;
  totalActive: number;
  totalDefaulted: number;
}

export interface BondListingPage {
  bonds: BondListing[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  counts: BondListingCounts;
}

function flag(value: string | null): boolean {
  return value === "1" || value === "true";
}

function positiveInt(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Unknown or missing values fall back to the tab's own defaults. */
export function parseBondListingQuery(params: URLSearchParams): BondListingQuery {
  const type = params.get("type");
  const sort = params.get("sort");
  const dir = params.get("sortDir") ?? params.get("dir");
  return {
    type:
      type === "all" || TYPE_FILTERS.includes(type as BondTypeFilter)
        ? (type as BondListingTypeScope)
        : "all",
    includeDefaulted: flag(params.get("includeDefaulted")),
    availableOnly: flag(params.get("availableOnly")),
    search: (params.get("search") ?? "").trim(),
    sort: SORT_FIELDS.includes(sort as BondSortField)
      ? (sort as BondSortField)
      : BOND_LISTING_DEFAULT_SORT,
    sortDir: dir === "asc" ? "asc" : "desc",
    page: positiveInt(params.get("page"), 1),
    pageSize: Math.min(
      positiveInt(params.get("pageSize"), BOND_LISTING_PAGE_SIZE),
      BOND_LISTING_MAX_PAGE_SIZE
    ),
  };
}

/** Tabs read counts over the whole book, not over the current page. */
export function countBondListings(bonds: readonly BondListing[]): BondListingCounts {
  let corpActive = 0;
  let corpDefaulted = 0;
  let sovActive = 0;
  let sovDefaulted = 0;
  for (const bond of bonds) {
    if (bond.issuerType === "sovereign") {
      if (bond.defaulted) sovDefaulted += 1;
      else sovActive += 1;
    } else if (bond.defaulted) {
      corpDefaulted += 1;
    } else {
      corpActive += 1;
    }
  }
  return {
    corpActive,
    corpDefaulted,
    sovActive,
    sovDefaulted,
    totalActive: corpActive + sovActive,
    totalDefaulted: corpDefaulted + sovDefaulted,
  };
}

/** Only the active tab's issues, with the defaulted toggle applied. */
export function scopeBondListings(
  bonds: readonly BondListing[],
  query: Pick<BondListingQuery, "type" | "includeDefaulted">
): BondListing[] {
  return bonds
    .filter((bond) => {
      if (query.type === "all") return true;
      return query.type === "sovereign"
        ? bond.issuerType === "sovereign"
        : bond.issuerType !== "sovereign";
    })
    .filter((bond) => query.includeDefaulted || !bond.defaulted);
}

function sortValue(bond: BondListing, field: BondSortField): number {
  switch (field) {
    case "coupon":
      return bond.couponRate;
    case "maturity":
      return bond.turnsRemaining;
    case "available":
      return bond.publicFloat ?? 0;
    case "holders":
      return bond.holders;
    case "yield":
      return bond.yieldToMaturity;
  }
}

function compareBonds(a: BondListing, b: BondListing, query: BondListingQuery): number {
  const delta = sortValue(a, query.sort) - sortValue(b, query.sort);
  const directed = query.sortDir === "desc" ? -delta : delta;
  // Stable, deterministic order for equal values so pages do not repeat or skip rows.
  return directed !== 0 ? directed : a._id.localeCompare(b._id);
}

/** One page of the listing for the requested tab, filters and sort. */
export function queryBondListings(
  bonds: readonly BondListing[],
  query: BondListingQuery
): BondListingPage {
  const counts = countBondListings(bonds);
  const search = query.search.toLowerCase();
  const scoped = scopeBondListings(bonds, query)
    .filter((bond) => !query.availableOnly || (bond.publicFloat ?? 0) > 0)
    .filter(
      (bond) =>
        !search ||
        bond.corporationName.toLowerCase().includes(search) ||
        bond.maturityLabel.toLowerCase().includes(search)
    )
    .sort((a, b) => compareBonds(a, b, query));

  const totalCount = scoped.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / query.pageSize));
  const page = Math.min(query.page, totalPages);
  const start = (page - 1) * query.pageSize;
  return {
    bonds: scoped.slice(start, start + query.pageSize),
    page,
    pageSize: query.pageSize,
    totalCount,
    totalPages,
    counts,
  };
}
