import type { StockListing, SortDir, SortField } from "@/app/country/[code]/stockmarket/types";
import type { PriceChangeTimeframe } from "@/app/country/[code]/stockmarket/components/StockList";
import { finitePriceChange } from "@/lib/stockExchange/listingEligibility";

export const STOCK_EXCHANGE_DEFAULT_PAGE_SIZE = 100;
export const STOCK_EXCHANGE_MAX_PAGE_SIZE = 200;

export const STOCK_EXCHANGE_SORT_FIELDS = [
  "marketCap",
  "sharePrice",
  "priceChange",
  "income",
  "revenue",
  "publicFloat",
  "tickerSymbol",
  "name",
  "dividend",
] as const satisfies readonly SortField[];

export const STOCK_EXCHANGE_SORT_DIRS = ["asc", "desc"] as const satisfies readonly SortDir[];
export const STOCK_EXCHANGE_TIMEFRAMES = [
  "1h",
  "24h",
  "48h",
] as const satisfies readonly PriceChangeTimeframe[];

export type StockOwnerFilter = "all" | "npp" | "player";

export const STOCK_OWNER_FILTERS = [
  "all",
  "npp",
  "player",
] as const satisfies readonly StockOwnerFilter[];

export interface StockExchangeQueryOptions {
  page: number;
  pageSize: number;
  sort: SortField;
  sortDir: SortDir;
  timeframe: PriceChangeTimeframe;
  search: string;
  includeNpp: boolean;
  owner?: StockOwnerFilter;
}

export type ParsedStockExchangeQuery =
  | { ok: true; mode: "summary" }
  | { ok: true; mode: "full" }
  | { ok: true; mode: "paginated"; options: StockExchangeQueryOptions }
  | { ok: false; error: string };

function parsePositiveInt(raw: string): number | null {
  if (raw.length === 0) return null;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function parseBooleanFlag(raw: string | null, fallback: boolean): boolean | null {
  if (raw === null) return fallback;
  const lower = raw.toLowerCase();
  if (lower === "1" || lower === "true") return true;
  if (lower === "0" || lower === "false") return false;
  return null;
}

const PAGINATED_PARAM_KEYS = [
  "page",
  "pageSize",
  "limit",
  "sort",
  "sortDir",
  "dir",
  "search",
  "includeNpp",
  "owner",
] as const;

/**
 * Parses `/api/stock-exchange` query options. Preserves unpaginated full-snapshot
 * responses when no paging/sorting/filtering/summary parameters are present.
 */
export function parseStockExchangeQuery(searchParams: URLSearchParams): ParsedStockExchangeQuery {
  const summaryRaw = searchParams.get("summary");
  if (summaryRaw !== null) {
    const summary = parseBooleanFlag(summaryRaw, false);
    if (summary === null) {
      return { ok: false, error: "Invalid summary parameter" };
    }
    if (summary) {
      return { ok: true, mode: "summary" };
    }
  }

  const isPaginated = PAGINATED_PARAM_KEYS.some((key) => searchParams.has(key));
  if (!isPaginated) {
    return { ok: true, mode: "full" };
  }

  const pageRaw = searchParams.get("page");
  const page = pageRaw === null ? 1 : parsePositiveInt(pageRaw);
  if (page === null) {
    return { ok: false, error: "Invalid page parameter" };
  }

  const sizeRaw = searchParams.get("pageSize") ?? searchParams.get("limit");
  const parsedSize =
    sizeRaw === null ? STOCK_EXCHANGE_DEFAULT_PAGE_SIZE : parsePositiveInt(sizeRaw);
  if (parsedSize === null) {
    return { ok: false, error: "Invalid pageSize parameter" };
  }
  const pageSize = Math.min(parsedSize, STOCK_EXCHANGE_MAX_PAGE_SIZE);

  const sortRaw = searchParams.get("sort");
  const sort: SortField =
    sortRaw === null
      ? "marketCap"
      : (STOCK_EXCHANGE_SORT_FIELDS as readonly string[]).includes(sortRaw)
        ? (sortRaw as SortField)
        : ("" as SortField);
  if (!sort) {
    return { ok: false, error: "Invalid sort parameter" };
  }

  const dirRaw = searchParams.get("sortDir") ?? searchParams.get("dir");
  const sortDir: SortDir =
    dirRaw === null
      ? "desc"
      : (STOCK_EXCHANGE_SORT_DIRS as readonly string[]).includes(dirRaw)
        ? (dirRaw as SortDir)
        : ("" as SortDir);
  if (!sortDir) {
    return { ok: false, error: "Invalid sortDir parameter" };
  }

  const tfRaw = searchParams.get("timeframe");
  const timeframe: PriceChangeTimeframe =
    tfRaw === null
      ? "24h"
      : (STOCK_EXCHANGE_TIMEFRAMES as readonly string[]).includes(tfRaw)
        ? (tfRaw as PriceChangeTimeframe)
        : ("" as PriceChangeTimeframe);
  if (!timeframe) {
    return { ok: false, error: "Invalid timeframe parameter" };
  }

  const includeNpp = parseBooleanFlag(searchParams.get("includeNpp"), true);
  if (includeNpp === null) {
    return { ok: false, error: "Invalid includeNpp parameter" };
  }

  const ownerRaw = searchParams.get("owner");
  const owner: StockOwnerFilter | undefined =
    ownerRaw === null
      ? undefined
      : (STOCK_OWNER_FILTERS as readonly string[]).includes(ownerRaw.toLowerCase())
        ? (ownerRaw.toLowerCase() as StockOwnerFilter)
        : ("" as StockOwnerFilter);
  if (ownerRaw !== null && !owner) {
    return { ok: false, error: "Invalid owner parameter" };
  }

  const search = (searchParams.get("search") ?? "").trim().toLowerCase();

  return {
    ok: true,
    mode: "paginated",
    options: { page, pageSize, sort, sortDir, timeframe, search, includeNpp, owner },
  };
}

type ListingComparable = Pick<
  StockListing,
  | "name"
  | "typeLabel"
  | "exchange"
  | "tickerSymbol"
  | "isNpp"
  | "isNatcorp"
  | "marketCap"
  | "marketCapAnchor"
  | "sharePrice"
  | "sharePriceAnchor"
  | "income"
  | "incomeAnchor"
  | "totalRevenue"
  | "totalRevenueAnchor"
  | "priceChange1h"
  | "priceChange24h"
  | "priceChange48h"
  | "publicFloat"
  | "dividendRate"
>;

function priceChangeForTimeframe(listing: ListingComparable, tf: PriceChangeTimeframe): number {
  switch (tf) {
    case "1h":
      return listing.priceChange1h ?? 0;
    case "24h":
      return listing.priceChange24h ?? 0;
    case "48h":
      return listing.priceChange48h ?? 0;
  }
}

function numericSortValue(
  listing: ListingComparable,
  sort: SortField,
  timeframe: PriceChangeTimeframe
): number | null {
  switch (sort) {
    case "marketCap":
      return listing.marketCapAnchor ?? listing.marketCap;
    case "sharePrice":
      return listing.sharePriceAnchor ?? listing.sharePrice;
    case "income":
      return listing.incomeAnchor ?? listing.income;
    case "revenue":
      return listing.totalRevenueAnchor ?? listing.totalRevenue;
    case "priceChange":
      return finitePriceChange(priceChangeForTimeframe(listing, timeframe));
    case "publicFloat":
      return listing.publicFloat ?? 0;
    case "dividend":
      return listing.dividendRate ?? 0;
    default:
      return 0;
  }
}

function compareListings(
  a: ListingComparable,
  b: ListingComparable,
  sort: SortField,
  sortDir: SortDir,
  timeframe: PriceChangeTimeframe
): number {
  let cmp = 0;
  switch (sort) {
    case "name":
      cmp = a.name.localeCompare(b.name);
      break;
    case "tickerSymbol": {
      const at = a.tickerSymbol;
      const bt = b.tickerSymbol;
      if (!at && !bt) return 0;
      if (!at) return 1;
      if (!bt) return -1;
      cmp = at.localeCompare(bt);
      break;
    }
    default: {
      const av = numericSortValue(a, sort, timeframe);
      const bv = numericSortValue(b, sort, timeframe);
      if (av == null || bv == null) return av == null ? (bv == null ? 0 : 1) : -1;
      cmp = av - bv;
      break;
    }
  }
  return sortDir === "desc" ? -cmp : cmp;
}

function isInactiveStateShell(listing: ListingComparable): boolean {
  return (
    listing.isNatcorp === true &&
    listing.marketCap === 0 &&
    (listing.publicFloat ?? 0) === 0 &&
    (listing.totalRevenue ?? 0) === 0 &&
    (listing.income ?? 0) === 0
  );
}

/**
 * Filters, sorts, and slices stock exchange listings for paginated responses.
 * Uses anchor-normalized values so multi-currency rankings stay consistent.
 */
export function queryStockExchangeListings<T extends ListingComparable>(
  listings: readonly T[],
  options: StockExchangeQueryOptions
): {
  listings: T[];
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  nppCount: number;
  hasMore: boolean;
} {
  const activeListings = listings.filter((l) => !isInactiveStateShell(l));
  const searchMatched = options.search
    ? activeListings.filter(
        (l) =>
          l.name.toLowerCase().includes(options.search) ||
          l.typeLabel.toLowerCase().includes(options.search) ||
          (l.exchange?.toLowerCase().includes(options.search) ?? false) ||
          (l.tickerSymbol?.toLowerCase().includes(options.search) ?? false)
      )
    : listings;

  let nppCount = 0;
  for (const listing of searchMatched) {
    if (listing.isNpp) nppCount += 1;
  }

  const effectiveOwner: StockOwnerFilter = options.owner ?? (options.includeNpp ? "all" : "player");
  const filtered =
    effectiveOwner === "all"
      ? [...searchMatched]
      : effectiveOwner === "npp"
        ? searchMatched.filter((l) => Boolean(l.isNpp))
        : searchMatched.filter((l) => !l.isNpp);

  filtered.sort((a, b) => compareListings(a, b, options.sort, options.sortDir, options.timeframe));

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / options.pageSize));
  const safePage = Math.min(options.page, totalPages);
  const start = (safePage - 1) * options.pageSize;

  return {
    listings: filtered.slice(start, start + options.pageSize),
    page: safePage,
    pageSize: options.pageSize,
    totalCount,
    totalPages,
    nppCount,
    hasMore: safePage < totalPages,
  };
}
