/**
 * Query, filter and page helpers for the bonds listing. The tab ships one page
 * of rows, because the whole book (thousands of issues) serialises to megabytes
 * and leaves the origin unencoded.
 */

export type BondListingTypeFilter = "all" | "corporate" | "sovereign";
export type BondSortField = "yield" | "coupon" | "maturity" | "available" | "holders";
export type BondSortDir = "asc" | "desc";

export const BOND_PAGE_SIZE = 25;
export const BOND_PAGE_SIZE_MAX = 100;

export interface BondListingQuery {
  type: BondListingTypeFilter;
  /** Defaulted issues are listed only when this is set. */
  showDefaulted: boolean;
  availableOnly: boolean;
  search: string;
  sort: BondSortField;
  sortDir: BondSortDir;
  page: number;
  pageSize: number;
}

export interface BondCounts {
  corpActive: number;
  corpDefaulted: number;
  sovActive: number;
  sovDefaulted: number;
}

export interface BondListingRow {
  issuerType?: string;
  corporationName: string;
  maturityLabel: string;
  defaulted?: boolean;
  publicFloat?: number;
  couponRate: number;
  turnsRemaining: number;
  holders: number;
  yieldToMaturity: number;
}

export interface BondListingPage<T> {
  bonds: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const SORT_FIELDS: readonly BondSortField[] = [
  "yield",
  "coupon",
  "maturity",
  "available",
  "holders",
];

function positiveInt(raw: string | null, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseBondListingQuery(params: URLSearchParams): BondListingQuery {
  const type = params.get("type");
  const sort = params.get("sort") as BondSortField | null;
  return {
    type: type === "corporate" || type === "sovereign" ? type : "all",
    showDefaulted: params.get("defaulted") === "1",
    availableOnly: params.get("available") === "1",
    search: (params.get("search") ?? "").trim().toLowerCase(),
    sort: sort && SORT_FIELDS.includes(sort) ? sort : "yield",
    sortDir: params.get("sortDir") === "asc" ? "asc" : "desc",
    page: positiveInt(params.get("page"), 1),
    pageSize: Math.min(positiveInt(params.get("pageSize"), BOND_PAGE_SIZE), BOND_PAGE_SIZE_MAX),
  };
}

/** Per-tab counts, taken before the tab and defaulted filters are applied. */
export function countBonds(
  bonds: readonly { issuerType?: string; defaulted?: boolean }[]
): BondCounts {
  const counts: BondCounts = { corpActive: 0, corpDefaulted: 0, sovActive: 0, sovDefaulted: 0 };
  for (const bond of bonds) {
    const sovereign = bond.issuerType === "sovereign";
    if (bond.defaulted) {
      if (sovereign) counts.sovDefaulted += 1;
      else counts.corpDefaulted += 1;
    } else if (sovereign) counts.sovActive += 1;
    else counts.corpActive += 1;
  }
  return counts;
}

function compareBonds<T extends BondListingRow>(a: T, b: T, field: BondSortField): number {
  switch (field) {
    case "coupon":
      return a.couponRate - b.couponRate;
    case "maturity":
      return a.turnsRemaining - b.turnsRemaining;
    case "available":
      return (a.publicFloat ?? 0) - (b.publicFloat ?? 0);
    case "holders":
      return a.holders - b.holders;
    default:
      return a.yieldToMaturity - b.yieldToMaturity;
  }
}

export function selectBondPage<T extends BondListingRow>(
  bonds: readonly T[],
  query: BondListingQuery
): BondListingPage<T> {
  const filtered = bonds.filter((bond) => {
    if (query.type !== "all") {
      const sovereign = bond.issuerType === "sovereign";
      if (query.type === "sovereign" ? !sovereign : sovereign) return false;
    }
    if (!query.showDefaulted && bond.defaulted) return false;
    if (query.availableOnly && (bond.publicFloat ?? 0) <= 0) return false;
    if (query.search) {
      const name = bond.corporationName.toLowerCase();
      const label = bond.maturityLabel.toLowerCase();
      if (!name.includes(query.search) && !label.includes(query.search)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const cmp = compareBonds(a, b, query.sort);
    return query.sortDir === "desc" ? -cmp : cmp;
  });

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / query.pageSize));
  const page = Math.min(query.page, totalPages);
  const start = (page - 1) * query.pageSize;
  return {
    bonds: filtered.slice(start, start + query.pageSize),
    totalCount,
    page,
    pageSize: query.pageSize,
    totalPages,
  };
}
