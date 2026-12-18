"use client";
import { MARKET_TIMEFRAMES } from "@/lib/stockExchange/rules/calendar";
import { aggregateExchangeTotals } from "@/lib/stockExchange/aggregate";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Tooltip } from "@/components/ui";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import { type CountryId } from "@/lib/constants/countriesCore";

import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { StockListing, SortField, SortDir } from "../types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { finitePriceChange, isTradableListing } from "@/lib/stockExchange/listingEligibility";
import { dividendYieldPerTurn } from "@/lib/stockExchange/rules/dividendYield";
import { sortableColumnClass } from "@/lib/ui/tableColumns";

export type PriceChangeTimeframe = "1h" | "24h" | "48h";

const SORT_OPTIONS: { field: SortField; label: string }[] = [
  { field: "marketCap", label: "Market cap" },
  { field: "sharePrice", label: "Price" },
  { field: "priceChange", label: "Change %" },
  { field: "income", label: "Income" },
  { field: "revenue", label: "Revenue" },
  { field: "publicFloat", label: "Float" },
  { field: "tickerSymbol", label: "Ticker" },
  { field: "name", label: "Name" },
  { field: "dividend", label: "Dividend" },
];

const PAGE_SIZE = 10;

/**
 * A nation's state-owned enterprises collapsed into one summary row.
 * Only built when a country owns 2+ SoEs — a lone SoE stays a normal row
 * (grouping a single item doesn't reduce clutter and just adds a click).
 */
interface SoEGroup {
  kind: "soeGroup";
  countryId: string;
  countryName: string;
  logoUrl?: string;
  members: StockListing[];
  marketCap: number;
  marketCapAnchor: number;
  totalRevenue: number | null;
  totalRevenueAnchor: number | null;
  income: number | null;
  incomeAnchor: number | null;
  publicFloat: number;
  totalShares: number;
  priceChange1h: number;
  priceChange24h: number;
  priceChange48h: number;
  /** Tradable members in the group; 0 means the whole group is non-tradable. */
  tradableCount: number;
}

/**
 * Persisted tradability flag wins; legacy rows fall back to the
 * canonical predicate, never a local re-derivation.
 */
function listingTradable(listing: StockListing): boolean {
  return listing.isTradable ?? isTradableListing(listing);
}

type Row = { kind: "listing"; listing: StockListing } | SoEGroup;

function isSoEGroup(row: Row): row is SoEGroup {
  return row.kind === "soeGroup";
}

/** Market-cap-weighted average of a per-listing field, using anchor mirrors. */
function weightedAverage(members: StockListing[], pick: (l: StockListing) => number): number {
  const totalWeight = members.reduce((s, m) => s + (m.marketCapAnchor ?? m.marketCap), 0);
  if (totalWeight <= 0) return 0;
  const sum = members.reduce((s, m) => s + pick(m) * (m.marketCapAnchor ?? m.marketCap), 0);
  return sum / totalWeight;
}

function buildRows(
  listings: StockListing[],
  /**
   * How to name the owning country of a state-enterprise group. Passed in
   * rather than read from `COUNTRY_CLIENT_CONFIGS` here, so a country renamed at
   * runtime does not head its own group with the name it no longer uses.
   */
  countryName: (id: CountryId) => string
): Row[] {
  const byCountry = new Map<string, StockListing[]>();
  const ungrouped: StockListing[] = [];

  for (const listing of listings) {
    if (listing.isNatcorp && listing.countryOwnerId) {
      const bucket = byCountry.get(listing.countryOwnerId);
      if (bucket) bucket.push(listing);
      else byCountry.set(listing.countryOwnerId, [listing]);
    } else {
      ungrouped.push(listing);
    }
  }

  const rows: Row[] = ungrouped.map((listing) => ({ kind: "listing", listing }));

  for (const [countryId, members] of byCountry) {
    if (members.length < 2) {
      rows.push({ kind: "listing", listing: members[0] });
      continue;
    }
    // Group return aggregates cover tradable members only: non-tradable
    // firms have no measured return and must not dilute the basket.
    const tradableMembers = members.filter(listingTradable);
    const returns = aggregateExchangeTotals(tradableMembers);
    const money = aggregateExchangeTotals(members);
    rows.push({
      kind: "soeGroup",
      countryId,
      countryName: countryName(countryId as CountryId),
      logoUrl: members[0].logoUrl,
      members,
      marketCap: members.reduce((s, m) => s + m.marketCap, 0),
      marketCapAnchor: members.reduce((s, m) => s + (m.marketCapAnchor ?? m.marketCap), 0),
      totalRevenue: money.revenue,
      totalRevenueAnchor: money.revenue,
      income: money.income,
      incomeAnchor: money.income,
      publicFloat: members.reduce((s, m) => s + (m.publicFloat ?? 0), 0),
      totalShares: members.reduce((s, m) => s + m.totalShares, 0),
      priceChange1h: returns.weightedChange1h,
      priceChange24h: returns.weightedChange24h,
      priceChange48h: returns.weightedChange48h,
      tradableCount: tradableMembers.length,
    });
  }

  return rows;
}

function getPriceChangeForTimeframe(
  getter: { priceChange1h?: number; priceChange24h?: number; priceChange48h?: number },
  tf: PriceChangeTimeframe
): number {
  switch (tf) {
    case "1h":
      return getter.priceChange1h ?? 0;
    case "24h":
      return getter.priceChange24h ?? 0;
    case "48h":
      return getter.priceChange48h ?? 0;
  }
}

/**
 * Sort key extraction shared by individual listings and SoE group summary
 * rows, for fields where a group aggregate is well-defined (unlike share
 * price or ticker, which have no meaningful group-level value — those are
 * handled as explicit cases in the comparator below).
 */
function getSortValue(row: Row, field: SortField, timeframe: PriceChangeTimeframe): number | null {
  if (isSoEGroup(row)) {
    switch (field) {
      case "marketCap":
        return row.marketCapAnchor;
      case "income":
        return row.incomeAnchor;
      case "revenue":
        return row.totalRevenueAnchor;
      case "priceChange":
        return finitePriceChange(getPriceChangeForTimeframe(row, timeframe));
      case "publicFloat":
        return row.publicFloat;
      case "dividend":
        return weightedAverage(row.members, (m) => m.dividendRate ?? 0);
      default:
        return 0;
    }
  }
  const l = row.listing;
  switch (field) {
    case "marketCap":
      return l.marketCapAnchor ?? l.marketCap;
    case "income":
      return l.incomeAnchor ?? l.income;
    case "revenue":
      return l.totalRevenueAnchor ?? l.totalRevenue;
    case "priceChange":
      return finitePriceChange(getPriceChangeForTimeframe(l, timeframe));
    case "publicFloat":
      return l.publicFloat ?? 0;
    case "dividend":
      return l.dividendRate ?? 0;
    default:
      return 0;
  }
}

function getSortName(row: Row): string {
  return isSoEGroup(row) ? row.countryName : row.listing.name;
}

function getSortTicker(row: Row): string | undefined {
  return isSoEGroup(row) ? undefined : row.listing.tickerSymbol;
}

export interface ServerStockListPagination {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  loading?: boolean;
  sortField: SortField;
  sortDir: SortDir;
  search: string;
  onPageChange: (page: number) => void;
  onSortChange: (field: SortField, dir: SortDir) => void;
  onSearchChange: (search: string) => void;
}

export function StockList({
  listings,
  timeframe = "48h",
  owned,
  serverPagination,
}: {
  listings: StockListing[];
  timeframe?: PriceChangeTimeframe;
  /** Viewer share positions by corporation id (and sequential id). */
  owned?: Map<string, { shares: number; pnl: number | null }>;
  serverPagination?: ServerStockListPagination;
}) {
  const { formatAmount, formatListingPrice } = useCurrency();
  const countryName = useCountryDisplayName();
  const [sortFieldState, setSortFieldState] = useState<SortField>("marketCap");
  const [sortDirState, setSortDirState] = useState<SortDir>("desc");
  const [filterState, setFilterState] = useState("");
  const [pageState, setPageState] = useState(1);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const serverManaged = !!serverPagination;
  const sortField = serverPagination ? serverPagination.sortField : sortFieldState;
  const sortDir = serverPagination ? serverPagination.sortDir : sortDirState;
  const filter = serverPagination ? serverPagination.search : filterState;

  const toggleGroup = (countryId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(countryId)) next.delete(countryId);
      else next.add(countryId);
      return next;
    });
  };

  const sortedRows = useMemo(() => {
    let filtered = listings;

    if (!serverManaged && filter) {
      const lower = filter.toLowerCase();
      filtered = filtered.filter(
        (l) =>
          l.name.toLowerCase().includes(lower) ||
          l.typeLabel.toLowerCase().includes(lower) ||
          (l.exchange?.toLowerCase().includes(lower) ?? false) ||
          (l.tickerSymbol?.toLowerCase().includes(lower) ?? false)
      );
    }

    const rows = buildRows(filtered, countryName);

    rows.sort((a, b) => {
      let cmp = 0;
      // Post-v0.2.6: listings in one exchange can carry different liquidCurrencyCodes
      // (e.g. a TSX listing where the corp was relocated). Sort on anchor mirrors
      // so the ranking is currency-comparable; raw per-listing magnitudes would
      // mix currencies. SoE group rows use combined-nation aggregates so they
      // slot into the same ranking as individual corps.
      switch (sortField) {
        case "name":
          cmp = getSortName(a).localeCompare(getSortName(b));
          break;
        case "sharePrice": {
          // A nation's SoE basket has no single share price — sort group
          // rows last regardless of direction, same treatment as tickerless
          // legacy corps below.
          const aGroup = isSoEGroup(a);
          const bGroup = isSoEGroup(b);
          if (aGroup && bGroup) cmp = 0;
          else if (aGroup) cmp = sortDir === "desc" ? -1 : 1;
          else if (bGroup) cmp = sortDir === "desc" ? 1 : -1;
          else {
            const av = a.listing.sharePriceAnchor ?? a.listing.sharePrice;
            const bv = b.listing.sharePriceAnchor ?? b.listing.sharePrice;
            cmp = av - bv;
          }
          break;
        }
        case "tickerSymbol": {
          // Legacy corps (and SoE group rows) without a ticker always sort last,
          // regardless of direction. The final inversion below (`sortDir === "desc"
          // ? -cmp : cmp`) would otherwise float them to the top in one direction,
          // which would feel like garbage data.
          const at = getSortTicker(a);
          const bt = getSortTicker(b);
          if (!at && !bt) cmp = 0;
          else if (!at) cmp = sortDir === "desc" ? -1 : 1;
          else if (!bt) cmp = sortDir === "desc" ? 1 : -1;
          else cmp = at.localeCompare(bt);
          break;
        }
        default:
          const av = getSortValue(a, sortField, timeframe),
            bv = getSortValue(b, sortField, timeframe);
          if (av == null || bv == null) return av == null ? (bv == null ? 0 : 1) : -1;
          cmp = av - bv;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });

    return rows;
  }, [listings, serverManaged, sortField, sortDir, filter, timeframe, countryName]);

  const activePageSize = serverPagination ? serverPagination.pageSize : PAGE_SIZE;
  const totalCount = serverPagination ? serverPagination.totalCount : sortedRows.length;
  const totalPages = serverPagination
    ? Math.max(1, serverPagination.totalPages)
    : Math.max(1, Math.ceil(totalCount / activePageSize));
  // Clamp page to valid range (handles implicit reset when filter/sort changes shrink results)
  const safePage = Math.min(serverPagination ? serverPagination.page : pageState, totalPages);
  const paginatedRows = serverPagination
    ? sortedRows
    : sortedRows.slice((safePage - 1) * activePageSize, safePage * activePageSize);

  const handleSort = (field: SortField) => {
    const nextDir: SortDir = field === sortField ? (sortDir === "desc" ? "asc" : "desc") : "desc";
    if (serverPagination) {
      serverPagination.onSortChange(field, nextDir);
      return;
    }
    setSortFieldState(field);
    setSortDirState(nextDir);
  };

  const handlePageChange = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages, nextPage));
    if (serverPagination) {
      serverPagination.onPageChange(clamped);
    } else {
      setPageState(clamped);
    }
  };

  const getPriceChangeValue = (listing: StockListing, tf: PriceChangeTimeframe): number =>
    finitePriceChange(getPriceChangeForTimeframe(listing, tf));

  const renderNonTradableBadge = () => (
    <div
      className="inline-flex items-center px-2 py-0.5 rounded-md text-body-sm font-bold bg-muted/10 text-muted"
      title="State enterprise with no tradable shares"
    >
      Non-tradable
    </div>
  );

  const renderPriceChangeBadge = (value: number, tradable: boolean) => {
    if (!tradable) return renderNonTradableBadge();
    const safe = finitePriceChange(value);
    return (
      <div
        className={`inline-flex items-center px-2 py-0.5 rounded-md text-body-sm font-bold ${
          safe > 0
            ? "bg-success/10 text-success"
            : safe < 0
              ? "bg-error/10 text-error"
              : "bg-muted/10 text-muted"
        }`}
      >
        {safe > 0 ? "+" : ""}
        {safe.toFixed(2)}%
      </div>
    );
  };

  const renderListingRow = (listing: StockListing, nested: boolean) => (
    <tr
      key={listing._id}
      className={`group hover:bg-card-elevated/50 transition-colors cursor-pointer ${
        nested ? "bg-card-elevated/20" : ""
      }`}
    >
      <td className={`px-4 py-3 ${nested ? "pl-10" : ""}`}>
        {listing.tickerSymbol ? (
          <Link
            href={`/corporation/${listing.sequentialId ?? listing._id}`}
            className="font-mono font-bold text-primary tabular-nums"
          >
            {listing.tickerSymbol}
          </Link>
        ) : (
          <span className="text-body-sm text-muted">—</span>
        )}
      </td>
      <td className="px-4 py-3">
        <Link
          href={`/corporation/${listing.sequentialId ?? listing._id}`}
          className="flex items-center gap-3"
        >
          <div className="h-10 w-10 rounded-lg bg-card-elevated flex items-center justify-center border border-card-border shrink-0 shadow-sm group-hover:border-primary/30 transition-colors overflow-hidden">
            <CorporationLogo
              logoUrl={listing.logoUrl}
              name={listing.name}
              size="h-10 w-10"
              className="rounded-lg"
            />
          </div>
          <div className="flex flex-col min-w-0">
            <span className="font-bold text-foreground truncate group-hover:text-primary transition-colors">
              {listing.name}
            </span>
            <div className="flex items-center gap-2 text-body-sm text-muted">
              {listing.exchange && (
                <span className="px-1.5 py-0.5 rounded-md bg-card-elevated border border-card-border uppercase text-body-sm tracking-wide font-semibold">
                  {listing.exchange}
                </span>
              )}
              {listing.isNatcorp && !nested && (
                <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-400 uppercase text-body-sm tracking-wide font-semibold">
                  State-Owned
                </span>
              )}
              {listing.isSubsidiary && (
                <span
                  className="px-1.5 py-0.5 rounded-md bg-muted/40 border border-card-border text-muted-foreground uppercase text-body-sm tracking-wide font-semibold"
                  title={
                    listing.subsidiaryParentName
                      ? `Subsidiary — ${listing.subsidiaryParentName}`
                      : "Subsidiary"
                  }
                >
                  Sub
                </span>
              )}
              {listing.ceoType === "character" && (
                <span className="px-1.5 py-0.5 rounded-md bg-blue-500/15 border border-blue-500/30 text-blue-400 uppercase text-body-sm tracking-wide font-semibold whitespace-nowrap">
                  Player-run
                </span>
              )}
              {listing.ceoType === "npp" && (
                <span className="px-1.5 py-0.5 rounded-md bg-card-elevated border border-card-border text-muted uppercase text-body-sm tracking-wide font-semibold whitespace-nowrap">
                  NPP-run
                </span>
              )}
              <span className="truncate">{listing.typeLabel}</span>
              {(() => {
                const own =
                  owned?.get(listing._id) ??
                  (listing.sequentialId != null
                    ? owned?.get(String(listing.sequentialId))
                    : undefined);
                if (!own) return null;
                const pnlText =
                  own.pnl != null
                    ? `Your unrealized P&L: ${own.pnl >= 0 ? "+" : ""}${formatAmount(own.pnl)}`
                    : "Shares you own";
                return (
                  <span
                    className="px-1.5 py-0.5 rounded-md bg-primary/15 border border-primary/30 text-primary uppercase text-body-sm tracking-wide font-semibold whitespace-nowrap"
                    title={`${pnlText}. See Portfolio for the full position.`}
                  >
                    You: {own.shares.toLocaleString("en-US")}
                  </span>
                );
              })()}
            </div>
            {/* Diligence line: CEO, HQ, sector growth. Plain text (not a link)
                because this cell already sits inside the corporation link. */}
            <div className="truncate text-body-sm text-muted/80">
              {listing.ceo ? `CEO ${listing.ceo.name}` : "No CEO"}
              {listing.headquartersStateName ? ` · ${listing.headquartersStateName}` : ""}
              {listing.avgSectorGrowth !== 0 &&
                ` · ${listing.avgSectorGrowth > 0 ? "+" : ""}${listing.avgSectorGrowth.toFixed(1)}% growth`}
            </div>
          </div>
        </Link>
      </td>
      <td className="px-4 py-3 text-right">
        <div className="font-mono font-bold tabular-nums text-foreground">
          {/* The listing-currency quote, the same figure the corporation
              header and status bar print. Sorting still uses the anchor. */}
          {listing.liquidCurrencyCode
            ? formatListingPrice(listing.sharePrice, listing.liquidCurrencyCode as CurrencyCode)
            : formatListingPrice(listing.sharePriceAnchor ?? listing.sharePrice)}
        </div>
        {(() => {
          if (!listing.dividendRate) {
            return <div className="text-body-sm text-muted">No dividend</div>;
          }
          const yieldPct = dividendYieldPerTurn({
            incomePerDay: listing.income,
            dividendRate: listing.dividendRate,
            totalShares: listing.totalShares,
            sharePrice: listing.sharePrice,
          });
          if (yieldPct == null) return null;
          return (
            <div
              className="text-body-sm text-muted"
              title="Dividend paid per turn as a share of the price"
            >
              {(yieldPct * 100).toFixed(2)}% yield
            </div>
          );
        })()}
      </td>
      <td className="px-4 py-3 text-right">
        {renderPriceChangeBadge(getPriceChangeValue(listing, timeframe), listingTradable(listing))}
      </td>
      <td
        className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "marketCap", "sm")}`}
      >
        <div className="font-medium tabular-nums text-foreground">
          {formatAmount(
            listing.marketCapAnchor ?? listing.marketCap,
            (listing.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined
          )}
        </div>
      </td>
      <td className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "revenue", "md")}`}>
        <div className="font-medium tabular-nums text-muted">
          {listing.totalRevenue == null
            ? "Unavailable"
            : formatAmount(
                listing.totalRevenueAnchor ?? listing.totalRevenue,
                (listing.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined
              )}
        </div>
      </td>
      <td className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "income", "md")}`}>
        <div
          title={
            listing.incomeBasis === "settled"
              ? `Recorded retained income from turn ${listing.incomeTurn}`
              : listing.income == null
                ? "Settlement evidence is incomplete"
                : "Estimated retained income from current operations"
          }
          className={`font-medium tabular-nums ${listing.income == null ? "text-muted" : listing.income >= 0 ? "text-success" : "text-error"}`}
        >
          {listing.income != null && listing.income >= 0 ? "+" : ""}
          {listing.income == null
            ? "Unavailable"
            : formatAmount(
                listing.incomeAnchor ?? listing.income,
                (listing.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined
              )}
          {listing.income != null && (
            <div className="text-caption text-muted">
              {listing.incomeBasis === "settled" ? `Turn ${listing.incomeTurn}` : "Estimate"}
            </div>
          )}
        </div>
      </td>
      <td className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "dividend", "md")}`}>
        <div className="font-medium tabular-nums text-foreground">
          {listing.dividendRate != null ? `${listing.dividendRate.toFixed(1)}%` : "—"}
        </div>
      </td>
      <td
        className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "publicFloat", "lg")}`}
      >
        {(listing.publicFloat ?? 0) > 0 && listing.totalShares > 0 ? (
          <div className="inline-flex items-center gap-1.5">
            <span className="font-medium tabular-nums text-foreground">
              {(listing.publicFloat ?? 0).toLocaleString("en-US")}
            </span>
            <span className="text-body-sm text-muted">
              ({Math.round(((listing.publicFloat ?? 0) / listing.totalShares) * 100)}%)
            </span>
          </div>
        ) : (
          <span className="text-body-sm text-muted">—</span>
        )}
      </td>
      <td className="px-4 py-3 text-right">
        {listingTradable(listing) && (listing.publicFloat ?? 0) > 0 ? (
          <Link
            href={`/corporation/${listing.sequentialId ?? listing._id}?tab=shares&trade=1`}
            className="inline-flex items-center rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1 text-body-sm font-semibold text-primary hover:bg-primary/20 transition-colors"
            aria-label={`Trade ${listing.tickerSymbol ?? listing.name}`}
          >
            Trade
          </Link>
        ) : (
          <span className="text-body-sm text-muted">—</span>
        )}
      </td>
    </tr>
  );

  const renderGroupRow = (group: SoEGroup) => {
    const isExpanded = expandedGroups.has(group.countryId);
    return (
      <Fragment key={`soe-${group.countryId}`}>
        <tr
          className="group cursor-pointer bg-amber-500/[0.03] hover:bg-amber-500/[0.07] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2"
          role="button"
          tabIndex={0}
          aria-expanded={isExpanded}
          aria-label={`${isExpanded ? "Collapse" : "Expand"} ${group.countryName} state-owned enterprises (${group.members.length})`}
          onClick={() => toggleGroup(group.countryId)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggleGroup(group.countryId);
            }
          }}
        >
          <td className="px-4 py-3">
            <span className="text-body-sm text-muted">—</span>
          </td>
          <td className="px-4 py-3">
            <div className="flex items-center gap-3">
              <svg
                className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-200 ${
                  isExpanded ? "rotate-90" : ""
                }`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
              <div className="h-10 w-10 rounded-lg bg-card-elevated flex items-center justify-center border border-card-border shrink-0 shadow-sm overflow-hidden">
                <CorporationLogo
                  logoUrl={group.logoUrl}
                  name={group.countryName}
                  size="h-10 w-10"
                  className="rounded-lg"
                />
              </div>
              <div className="flex flex-col min-w-0">
                <span className="font-bold text-foreground truncate">{group.countryName}</span>
                <div className="flex items-center gap-2 text-body-sm text-muted">
                  <span className="px-1.5 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-400 uppercase text-body-sm tracking-wide font-semibold">
                    State-Owned
                  </span>
                  <span>{group.members.length} enterprises</span>
                </div>
              </div>
            </div>
          </td>
          <td className="px-4 py-3 text-right">
            <span className="text-body-sm text-muted">—</span>
          </td>
          <td className="px-4 py-3 text-right">
            {renderPriceChangeBadge(
              finitePriceChange(getPriceChangeForTimeframe(group, timeframe)),
              group.tradableCount > 0
            )}
          </td>
          <td
            className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "marketCap", "sm")}`}
          >
            <div className="font-medium tabular-nums text-foreground">
              {formatAmount(group.marketCapAnchor)}
            </div>
          </td>
          <td
            className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "revenue", "md")}`}
          >
            <div className="font-medium tabular-nums text-muted">
              {group.totalRevenueAnchor == null
                ? "Unavailable"
                : formatAmount(group.totalRevenueAnchor)}
            </div>
          </td>
          <td
            className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "income", "md")}`}
          >
            <div
              className={`font-medium tabular-nums ${group.income == null ? "text-muted" : group.income >= 0 ? "text-success" : "text-error"}`}
            >
              {group.income != null && group.income >= 0 ? "+" : ""}
              {group.incomeAnchor == null ? "Unavailable" : formatAmount(group.incomeAnchor)}
            </div>
          </td>
          <td
            className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "dividend", "md")}`}
          >
            <div className="font-medium tabular-nums text-foreground">
              {weightedAverage(group.members, (m) => m.dividendRate ?? 0).toFixed(1)}%
            </div>
          </td>
          <td
            className={`px-4 py-3 text-right ${sortableColumnClass(sortField === "publicFloat", "lg")}`}
          >
            {group.publicFloat > 0 && group.totalShares > 0 ? (
              <div className="inline-flex items-center gap-1.5">
                <span className="font-medium tabular-nums text-foreground">
                  {group.publicFloat.toLocaleString("en-US")}
                </span>
                <span className="text-body-sm text-muted">
                  ({Math.round((group.publicFloat / group.totalShares) * 100)}%)
                </span>
              </div>
            ) : (
              <span className="text-body-sm text-muted">—</span>
            )}
          </td>
          <td className="px-4 py-3" />
        </tr>
        {isExpanded &&
          [...group.members]
            .sort((a, b) => (b.marketCapAnchor ?? b.marketCap) - (a.marketCapAnchor ?? a.marketCap))
            .map((member) => renderListingRow(member, true))}
      </Fragment>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="relative w-full sm:w-64">
          <input
            type="text"
            placeholder="Search corporations..."
            value={filter}
            onChange={(e) =>
              serverPagination
                ? serverPagination.onSearchChange(e.target.value)
                : setFilterState(e.target.value)
            }
            className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body pl-9 focus:border-primary/60 focus:outline-none focus:ring-1 focus:ring-primary/20 transition-all"
          />
          <svg
            className="absolute left-3 top-2.5 h-4 w-4 text-muted"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-2 sm:pb-0 w-full sm:w-auto">
          <span className="text-body-sm font-medium text-muted shrink-0">Sort by:</span>
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.field}
              onClick={() => handleSort(opt.field)}
              className={`px-3 py-1.5 rounded-md text-body-sm font-medium transition-colors whitespace-nowrap ${
                sortField === opt.field
                  ? "border bg-primary text-primary-foreground border-transparent"
                  : "bg-card border border-card-border text-muted hover:text-foreground hover:bg-card-elevated"
              }`}
            >
              {opt.label} {sortField === opt.field && (sortDir === "desc" ? "↓" : "↑")}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-card-border bg-card overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-body">
            <thead className="bg-card-elevated border-b border-card-border">
              <tr>
                <th className="px-4 py-3 text-muted text-body-sm font-medium w-[80px]">Ticker</th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium w-[40%]">
                  Corporation
                </th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right">
                  Share price
                  <Tooltip content="Price per share in the listing's own currency, as of the snapshot time shown under the market summary. The corporation page shows the live quote." />
                </th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right">
                  {MARKET_TIMEFRAMES[timeframe].label} Change
                  <Tooltip content="Percentage change in share price over the selected period" />
                </th>
                <th
                  className={`px-4 py-3 text-muted text-body-sm font-medium text-right ${sortableColumnClass(sortField === "marketCap", "sm")}`}
                >
                  Market cap
                  <Tooltip content="Total market value — share price × total shares issued" />
                </th>
                <th
                  className={`px-4 py-3 text-muted text-body-sm font-medium text-right ${sortableColumnClass(sortField === "revenue", "md")}`}
                >
                  Revenue
                  <Tooltip content="Gross revenue earned per game day (24 turns)" />
                </th>
                <th
                  className={`px-4 py-3 text-muted text-body-sm font-medium text-right ${sortableColumnClass(sortField === "income", "md")}`}
                >
                  Income
                  <Tooltip content="Net income per game day (24 turns) after mandatory dividend distributions: operating income − corporate tax + bond coupon income − bond interest expense − dividends paid to shareholders. Matches the corporation page Income/Hr × 24." />
                </th>
                <th
                  className={`px-4 py-3 text-muted text-body-sm font-medium text-right ${sortableColumnClass(sortField === "dividend", "md")}`}
                >
                  Dividend
                  <Tooltip content="Dividend payout rate: percent of income the CEO distributes to shareholders each turn" />
                </th>
                <th
                  className={`px-4 py-3 text-muted text-body-sm font-medium text-right ${sortableColumnClass(sortField === "publicFloat", "lg")}`}
                >
                  Float
                  <Tooltip content="Shares available for immediate purchase. Zero means no shares are on the open market." />
                </th>
                <th className="relative px-4 py-3 text-muted text-body-sm font-medium text-right">
                  <span className="sr-only">Trade</span>
                </th>
              </tr>
            </thead>
            <tbody
              aria-busy={serverPagination?.loading || undefined}
              className={`divide-y divide-card-border ${serverPagination?.loading ? "opacity-60 transition-opacity" : ""}`}
            >
              {sortedRows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-muted">
                    No corporations found matching your criteria.
                  </td>
                </tr>
              ) : (
                paginatedRows.map((row) =>
                  isSoEGroup(row) ? renderGroupRow(row) : renderListingRow(row.listing, false)
                )
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="flex flex-col gap-3 border-t border-card-border bg-card-elevated/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-body-sm text-muted tabular-nums">
              Showing {(safePage - 1) * activePageSize + 1}–
              {Math.min(safePage * activePageSize, totalCount)} of {totalCount}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handlePageChange(safePage - 1)}
                disabled={safePage <= 1 || serverPagination?.loading}
                className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-semibold text-foreground transition-colors hover:bg-card-elevated disabled:pointer-events-none disabled:opacity-40"
              >
                Previous
              </button>
              <span className="text-body-sm font-medium text-muted tabular-nums px-1">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => handlePageChange(safePage + 1)}
                disabled={safePage >= totalPages || serverPagination?.loading}
                className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-semibold text-foreground transition-colors hover:bg-card-elevated disabled:pointer-events-none disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
