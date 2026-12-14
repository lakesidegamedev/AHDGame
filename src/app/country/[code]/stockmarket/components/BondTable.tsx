"use client";

import { useState, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import Image from "next/image";
import { SovereignBondRisk } from "@/components/SovereignBondRisk";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Tooltip } from "@/components/ui";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import type { BondListing } from "../types";
import type { BondDetail, BondUserContext } from "@/app/bond/[id]/components/bondTypes";
import { getCountryFlagUrlForEra } from "@/lib/constants/flags";
import { useActivePreset } from "@/contexts/RegisteredCountriesContext";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { apiErrorText } from "@/lib/errors/catalog";
import type {
  BondListingCounts,
  BondSortDir,
  BondSortField,
  BondTypeFilter,
} from "@/lib/market/bondListingQuery";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import type { CurrencyCode } from "@/lib/constants/currencies";

const BondTradeModal = dynamic(
  () => import("@/app/bond/[id]/components/BondTradeModal").then((m) => m.BondTradeModal),
  { ssr: false }
);

type SortDir = BondSortDir;

interface ActiveTradeState {
  bond: BondDetail;
  bondId: string;
  userContext: BondUserContext;
  side: "buy" | "sell";
}

const PAGE_SIZE = 10;

const BOND_SORT_OPTIONS: { field: BondSortField; label: string }[] = [
  { field: "yield", label: "Yield" },
  { field: "coupon", label: "Coupon" },
  { field: "maturity", label: "Maturity" },
  { field: "available", label: "Available" },
  { field: "holders", label: "Holders" },
];

/** Server-driven paging: the caller owns the query and supplies one page. */
export interface ServerBondListPagination {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  counts: BondListingCounts;
  typeFilter: BondTypeFilter;
  includeDefaulted: boolean;
  availableOnly: boolean;
  search: string;
  sortField: BondSortField;
  sortDir: SortDir;
  onPageChange: (page: number) => void;
  onTypeChange: (type: BondTypeFilter) => void;
  onToggleAvailableOnly: () => void;
  onToggleDefaulted: () => void;
  onSearchChange: (search: string) => void;
  onSortChange: (field: BondSortField, dir: SortDir) => void;
}

export function BondTable({
  bonds,
  totalOutstanding,
  ownedUnits,
  onTradeSuccess,
  serverPagination,
}: {
  bonds: BondListing[];
  /** Board-wide outstanding notional in anchor units (from /api/bonds). */
  totalOutstanding?: number;
  /** Viewer bond units by bond id. */
  ownedUnits?: Map<string, number>;
  /** Called after an inline buy or sell succeeds so the listing refreshes in place. */
  onTradeSuccess?: () => void;
  /** Present when the caller pages, filters and sorts through the API. */
  serverPagination?: ServerBondListPagination;
}) {
  const preset = useActivePreset();
  const { formatAmount, formatPrice, toInternalFrom } = useCurrency();
  const [filterState, setFilterState] = useState("");
  const [typeFilterState, setTypeFilterState] = useState<BondTypeFilter>("corporate");
  const [availableOnlyState, setAvailableOnlyState] = useState(false);
  const [showDefaultedState, setShowDefaultedState] = useState(false);
  const [sortFieldState, setSortFieldState] = useState<BondSortField>("yield");
  const [sortDirState, setSortDirState] = useState<SortDir>("desc");
  const [pageState, setPageState] = useState(1);

  const filter = serverPagination ? serverPagination.search : filterState;
  const typeFilter = serverPagination ? serverPagination.typeFilter : typeFilterState;
  const availableOnly = serverPagination ? serverPagination.availableOnly : availableOnlyState;
  const showDefaulted = serverPagination ? serverPagination.includeDefaulted : showDefaultedState;
  const sortField = serverPagination ? serverPagination.sortField : sortFieldState;
  const sortDir = serverPagination ? serverPagination.sortDir : sortDirState;
  const page = serverPagination ? serverPagination.page : pageState;

  const [loadingBondId, setLoadingBondId] = useState<string | null>(null);
  const [activeTrade, setActiveTrade] = useState<ActiveTradeState | null>(null);
  const [autoConvertEnabled, setAutoConvertEnabled] = useState(true);
  const [tradeNotice, setTradeNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const localCounts = useMemo(() => {
    let corpActive = 0;
    let corpDefaulted = 0;
    let sovActive = 0;
    let sovDefaulted = 0;
    for (const b of bonds) {
      const isSov = b.issuerType === "sovereign";
      if (isSov) {
        if (b.defaulted) sovDefaulted += 1;
        else sovActive += 1;
      } else {
        if (b.defaulted) corpDefaulted += 1;
        else corpActive += 1;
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
  }, [bonds]);

  const counts = serverPagination ? serverPagination.counts : localCounts;
  const issueCount = serverPagination
    ? counts.corpActive + counts.corpDefaulted + counts.sovActive + counts.sovDefaulted
    : bonds.length;

  const filteredBonds = useMemo(() => {
    // A server-managed caller already received exactly the page it asked for.
    if (serverPagination) return [...bonds];
    let list = bonds.filter((b) =>
      typeFilter === "sovereign" ? b.issuerType === "sovereign" : b.issuerType !== "sovereign"
    );
    if (!showDefaulted) {
      list = list.filter((b) => !b.defaulted);
    }
    if (availableOnly) {
      list = list.filter((b) => (b.publicFloat ?? 0) > 0);
    }
    if (filter) {
      const lower = filter.toLowerCase();
      list = list.filter(
        (b) =>
          b.corporationName.toLowerCase().includes(lower) ||
          b.maturityLabel.toLowerCase().includes(lower)
      );
    }
    list.sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "yield":
          cmp = a.yieldToMaturity - b.yieldToMaturity;
          break;
        case "coupon":
          cmp = a.couponRate - b.couponRate;
          break;
        case "maturity":
          cmp = a.turnsRemaining - b.turnsRemaining;
          break;
        case "available":
          cmp = (a.publicFloat ?? 0) - (b.publicFloat ?? 0);
          break;
        case "holders":
          cmp = a.holders - b.holders;
          break;
      }
      return sortDir === "desc" ? -cmp : cmp;
    });
    return list;
  }, [
    bonds,
    serverPagination,
    filter,
    typeFilter,
    availableOnly,
    showDefaulted,
    sortField,
    sortDir,
  ]);

  const activePageSize = serverPagination ? serverPagination.pageSize : PAGE_SIZE;
  const totalCount = serverPagination ? serverPagination.totalCount : filteredBonds.length;
  const totalPages = serverPagination
    ? Math.max(1, serverPagination.totalPages)
    : Math.max(1, Math.ceil(totalCount / activePageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedBonds = serverPagination
    ? filteredBonds
    : filteredBonds.slice((safePage - 1) * activePageSize, safePage * activePageSize);

  const changePage = (next: number) => {
    const clamped = Math.max(1, Math.min(totalPages, next));
    if (serverPagination) {
      serverPagination.onPageChange(clamped);
      return;
    }
    setPageState(clamped);
  };

  const changeType = (next: BondTypeFilter) => {
    if (serverPagination) {
      serverPagination.onTypeChange(next);
      return;
    }
    setTypeFilterState(next);
    setPageState(1);
  };

  const toggleAvailableOnly = () => {
    if (serverPagination) {
      serverPagination.onToggleAvailableOnly();
      return;
    }
    setAvailableOnlyState((v) => !v);
    setPageState(1);
  };

  const toggleDefaulted = () => {
    if (serverPagination) {
      serverPagination.onToggleDefaulted();
      return;
    }
    setShowDefaultedState((v) => !v);
    setPageState(1);
  };

  const changeSearch = (next: string) => {
    if (serverPagination) {
      serverPagination.onSearchChange(next);
      return;
    }
    setFilterState(next);
    setPageState(1);
  };

  const handleSort = (field: BondSortField) => {
    const nextDir: SortDir = field === sortField ? (sortDir === "desc" ? "asc" : "desc") : "desc";
    if (serverPagination) {
      serverPagination.onSortChange(field, nextDir);
      return;
    }
    setPageState(1);
    setSortFieldState(field);
    setSortDirState(nextDir);
  };

  const openInlineTrade = useCallback(async (bond: BondListing, side: "buy" | "sell") => {
    setTradeNotice(null);
    setLoadingBondId(bond._id);
    try {
      const res = await fetch(`/api/bonds/${bond._id}`, { cache: "no-store" });
      const json = (await res.json().catch(() => null)) as {
        bond?: BondDetail;
        user?: BondUserContext | null;
        error?: string;
      } | null;
      if (!res.ok || !json?.bond) {
        setTradeNotice({
          tone: "error",
          text: apiErrorText(json, "Could not load this bond for trading."),
        });
        return;
      }
      if (!json.user?.myCharacterId) {
        setTradeNotice({
          tone: "error",
          text: "Sign in with a character to buy or sell bonds.",
        });
        return;
      }
      if (json.user.autoConvertEnabled !== undefined) {
        setAutoConvertEnabled(json.user.autoConvertEnabled);
      }
      setActiveTrade({
        bond: json.bond,
        bondId: bond._id,
        userContext: json.user,
        side,
      });
    } catch {
      setTradeNotice({
        tone: "error",
        text: "Network error while loading this bond.",
      });
    } finally {
      setLoadingBondId(null);
    }
  }, []);

  const corporateShownCount = showDefaulted
    ? counts.corpActive + counts.corpDefaulted
    : counts.corpActive;
  const sovereignShownCount = showDefaulted
    ? counts.sovActive + counts.sovDefaulted
    : counts.sovActive;
  const defaultedInTab = typeFilter === "sovereign" ? counts.sovDefaulted : counts.corpDefaulted;

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div className={PILL_TRACK}>
          <button
            type="button"
            onClick={() => changeType("corporate")}
            className={`${pillClass(typeFilter === "corporate")} px-3 py-1.5 text-body-sm font-semibold`}
          >
            Corporate ({formatCount(corporateShownCount)})
          </button>
          <button
            type="button"
            onClick={() => changeType("sovereign")}
            className={`${pillClass(typeFilter === "sovereign")} px-3 py-1.5 text-body-sm font-semibold`}
          >
            Sovereign ({formatCount(sovereignShownCount)})
          </button>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <button
            type="button"
            onClick={toggleAvailableOnly}
            aria-pressed={availableOnly}
            title="Show only bonds with units currently available to buy"
            className={`shrink-0 px-3 py-1.5 text-body-sm font-semibold rounded-md border transition-colors ${
              availableOnly
                ? "bg-primary text-primary-foreground border-transparent"
                : "text-muted hover:text-foreground border-card-border"
            }`}
          >
            Available only
          </button>
          {defaultedInTab > 0 && (
            <button
              type="button"
              onClick={toggleDefaulted}
              aria-pressed={showDefaulted}
              title="Defaulted bonds are hidden by default. Toggle to include defaulted issues."
              className={`shrink-0 px-3 py-1.5 text-body-sm font-semibold rounded-md border transition-colors ${
                showDefaulted
                  ? "bg-primary text-primary-foreground border-transparent"
                  : "text-muted hover:text-foreground border-card-border"
              }`}
            >
              Show defaulted ({formatCount(defaultedInTab)})
            </button>
          )}
          <div className="relative w-full sm:w-64">
            <input
              type="text"
              placeholder="Search bonds..."
              value={filter}
              onChange={(e) => changeSearch(e.target.value)}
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
        </div>
      </div>

      {tradeNotice && (
        <div
          role={tradeNotice.tone === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2 text-body-sm ${
            tradeNotice.tone === "success"
              ? "border-success/30 bg-success/10 text-success"
              : "border-error/30 bg-error/10 text-error"
          }`}
        >
          <span>{tradeNotice.text}</span>
          <button
            type="button"
            onClick={() => setTradeNotice(null)}
            className="text-body-sm font-semibold opacity-80 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <p className="text-body-sm text-muted tabular-nums">
          {!showDefaulted && counts.totalDefaulted > 0
            ? `${formatCount(counts.totalActive)} active ${counts.totalActive === 1 ? "issue" : "issues"} · ${formatCount(counts.totalDefaulted)} defaulted hidden`
            : `${formatCount(issueCount)} ${issueCount === 1 ? "issue" : "issues"}${
                counts.totalDefaulted > 0
                  ? ` (${formatCount(counts.totalActive)} active, ${formatCount(counts.totalDefaulted)} defaulted)`
                  : ""
              }`}
          {totalOutstanding != null && totalOutstanding > 0
            ? ` · ${formatAmount(totalOutstanding)} total issued`
            : ""}
        </p>
        <div className="flex items-center gap-2 overflow-x-auto pb-2 sm:pb-0 w-full sm:w-auto">
          <span className="text-body-sm font-medium text-muted shrink-0">Sort by:</span>
          {BOND_SORT_OPTIONS.map((opt) => (
            <button
              key={opt.field}
              type="button"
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
                <th className="px-4 py-3 text-muted text-body-sm font-medium w-[34%]">Issuer</th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right">
                  Yield
                  <Tooltip content="Annualised return if held to maturity, based on current market price" />
                </th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right">
                  Coupon
                  <Tooltip content="Fixed annual interest rate paid on the bond's face value each turn" />
                </th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right hidden sm:table-cell">
                  Maturity
                  <Tooltip content="Turns remaining until the bond matures and principal is repaid" />
                </th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right hidden md:table-cell">
                  Price
                  <Tooltip content="Current market price per bond unit" />
                </th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right hidden md:table-cell">
                  Available
                  <Tooltip content="Bond units currently on offer for purchase" />
                </th>
                <th className="px-4 py-3 text-muted text-body-sm font-medium text-right hidden lg:table-cell">
                  Holders
                  <Tooltip content="Players and corporations currently holding this bond" />
                </th>
                <th className="relative px-4 py-3 text-muted text-body-sm font-medium text-right">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border">
              {filteredBonds.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-muted">
                    {!showDefaulted && defaultedInTab > 0 && !filter && !availableOnly
                      ? `All ${formatCount(defaultedInTab)} issues in this tab are defaulted. Toggle "Show defaulted" to inspect them.`
                      : "No bonds found matching your criteria."}
                  </td>
                </tr>
              ) : (
                paginatedBonds.map((bond) => {
                  const owned = ownedUnits?.get(bond._id) ?? 0;
                  const canBuy = !bond.defaulted && (bond.publicFloat ?? 0) > 0;
                  const canSell = !bond.defaulted && !canBuy && owned > 0;
                  const isLoadingRow = loadingBondId === bond._id;
                  const rawPrice = bond.pricePerUnit ?? bond.marketPrice;
                  const bondCode = (bond.currencyCode ?? undefined) as CurrencyCode | undefined;
                  const anchorPrice = bondCode ? toInternalFrom(rawPrice, bondCode) : rawPrice;
                  return (
                    <tr
                      key={bond._id}
                      className="group hover:bg-card-elevated/50 transition-colors"
                    >
                      <td className="px-4 py-3">
                        <Link href={`/bond/${bond._id}`} className="flex items-center gap-3">
                          <div className="h-10 w-10 rounded-lg bg-card-elevated flex items-center justify-center border border-card-border shrink-0 shadow-sm group-hover:border-primary/30 transition-colors text-muted overflow-hidden">
                            {bond.issuerType === "sovereign" && bond.countryId ? (
                              <Image
                                src={getCountryFlagUrlForEra(bond.countryId, preset)}
                                alt={bond.corporationName}
                                width={40}
                                height={40}
                                className="h-full w-full object-cover"
                                unoptimized={bypassNextImageOptimization(
                                  getCountryFlagUrlForEra(bond.countryId, preset)
                                )}
                              />
                            ) : (
                              <CorporationLogo
                                logoUrl={bond.logoUrl}
                                name={bond.corporationName}
                                size="h-10 w-10"
                                className="rounded-lg"
                              />
                            )}
                          </div>
                          <div className="flex flex-col min-w-0">
                            <span className="font-bold text-foreground truncate group-hover:text-primary transition-colors">
                              {bond.corporationName}
                            </span>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
                              {bond.defaulted && (
                                <span className="px-1.5 py-0.5 rounded-md bg-error/10 border border-error/20 text-error uppercase text-body-sm tracking-wide font-bold leading-none">
                                  Defaulted
                                </span>
                              )}
                              <span className="truncate">Series {bond.maturityLabel}</span>
                              {bond.issuerType === "sovereign" && (
                                <SovereignBondRisk risk={bond.sovereignRisk} compact />
                              )}
                              {owned > 0 && (
                                <span
                                  className="shrink-0 px-1.5 py-0.5 rounded-md bg-primary/15 border border-primary/30 text-primary uppercase text-body-sm tracking-wide font-semibold whitespace-nowrap leading-none"
                                  title="Units you hold. See Portfolio for the full position."
                                >
                                  You: {formatCount(owned)}
                                </span>
                              )}
                              <span className="md:hidden text-muted/70">
                                · {formatCount(bond.publicFloat ?? 0)} units avail
                              </span>
                            </div>
                          </div>
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="font-mono font-bold tabular-nums text-success">
                          {formatPercent(bond.yieldToMaturity, 2)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="font-medium tabular-nums text-foreground">
                          {formatPercent(bond.couponRate, 2)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right hidden sm:table-cell">
                        <div className="font-medium tabular-nums text-muted whitespace-nowrap">
                          {bond.turnsRemaining} {bond.turnsRemaining === 1 ? "turn" : "turns"}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right hidden md:table-cell">
                        <div className="font-medium tabular-nums text-foreground whitespace-nowrap">
                          {formatPrice(anchorPrice, bondCode)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right hidden md:table-cell">
                        <div className="font-medium tabular-nums text-muted whitespace-nowrap">
                          {formatCount(bond.publicFloat ?? 0)} units
                        </div>
                        {bond.totalUnits > 0 && (
                          <div
                            className="mt-1 h-1 w-20 ml-auto overflow-hidden rounded-full bg-card-elevated"
                            title={`${formatCount(bond.totalUnitsHeld)} of ${formatCount(bond.totalUnits)} units absorbed`}
                          >
                            <div
                              className="h-full rounded-full bg-primary/70"
                              style={{
                                width: `${Math.min(100, (bond.totalUnitsHeld / bond.totalUnits) * 100)}%`,
                              }}
                            />
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right hidden lg:table-cell">
                        <div className="font-medium tabular-nums text-muted">
                          {formatCount(bond.holders)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {canBuy ? (
                          <button
                            type="button"
                            disabled={loadingBondId !== null}
                            onClick={() => void openInlineTrade(bond, "buy")}
                            className="inline-flex h-8 items-center justify-center rounded-md border border-primary bg-primary px-3 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                          >
                            {isLoadingRow ? "Loading..." : "Buy"}
                          </button>
                        ) : canSell ? (
                          <button
                            type="button"
                            disabled={loadingBondId !== null}
                            onClick={() => void openInlineTrade(bond, "sell")}
                            className="inline-flex h-8 items-center justify-center rounded-md border border-card-border bg-card-elevated px-3 text-body-sm font-semibold text-foreground transition-colors hover:border-primary/50 hover:text-primary disabled:opacity-50"
                          >
                            {isLoadingRow ? "Loading..." : "Sell"}
                          </button>
                        ) : (
                          <Link
                            href={`/bond/${bond._id}`}
                            className="text-body-sm font-medium text-muted hover:text-primary transition-colors"
                          >
                            {bond.defaulted ? "Details" : "Sold out"}
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="flex flex-col gap-3 border-t border-card-border bg-card-elevated/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-body-sm text-muted tabular-nums">
              Showing {(safePage - 1) * activePageSize + 1}-
              {Math.min(safePage * activePageSize, totalCount)} of {formatCount(totalCount)}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => changePage(safePage - 1)}
                disabled={safePage <= 1}
                className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-semibold text-foreground transition-colors hover:bg-card-elevated disabled:pointer-events-none disabled:opacity-40"
              >
                Previous
              </button>
              <span className="text-body-sm font-medium text-muted tabular-nums px-1">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => changePage(safePage + 1)}
                disabled={safePage >= totalPages}
                className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-semibold text-foreground transition-colors hover:bg-card-elevated disabled:pointer-events-none disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {activeTrade && (
        <BondTradeModal
          bond={activeTrade.bond}
          bondId={activeTrade.bondId}
          userContext={activeTrade.userContext}
          initialSide={activeTrade.side}
          autoConvertEnabled={autoConvertEnabled}
          onAutoConvertChange={setAutoConvertEnabled}
          onClose={() => setActiveTrade(null)}
          onSuccess={() => {
            const label = `${activeTrade.bond.corporationName} (Series ${activeTrade.bond.maturityLabel})`;
            setActiveTrade(null);
            setTradeNotice({
              tone: "success",
              text: `Order completed for ${label}.`,
            });
            onTradeSuccess?.();
          }}
        />
      )}
    </div>
  );
}
