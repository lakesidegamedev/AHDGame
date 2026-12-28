"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { StockList } from "@/app/country/[code]/stockmarket/components/StockList";
import { BondTable } from "@/app/country/[code]/stockmarket/components/BondTable";
import { WealthList } from "@/app/country/[code]/stockmarket/components/WealthList";
import { FundTable } from "@/app/country/[code]/stockmarket/components/FundTable";
import type {
  ExchangeData,
  SortDir,
  SortField,
  WealthEntry,
} from "@/app/country/[code]/stockmarket/types";
import { PanelState, pctText, toneClass } from "./marketUi";
import { useMarketJson } from "./useMarketJson";
import {
  FUNDS_URL,
  STOCKS_PAGE_SIZE,
  bondsUrl,
  sectorsUrl,
  stocksUrl,
  type BondsResponse,
  type FundsResponse,
  type SectorsForSaleResponse,
} from "./marketEndpoints";
import {
  BOND_PAGE_SIZE,
  type BondListingTypeFilter,
  type BondSortDir,
  type BondSortField,
} from "@/lib/bonds/listing";

export { BONDS_URL, FUNDS_URL, STOCKS_URL, stocksUrl } from "./marketEndpoints";
export type {
  BondsResponse,
  FundsResponse,
  SectorForSale,
  SectorsForSaleResponse,
} from "./marketEndpoints";
import { formatCount } from "@/lib/ui/numbers";

export function StocksPanel({
  exchange = "global",
  initialData,
}: {
  exchange?: string;
  initialData?: ExchangeData | null;
}) {
  const [prevExchange, setPrevExchange] = useState(exchange);
  const [page, setPage] = useState(1);
  const [sortField, setSortField] = useState<SortField>("marketCap");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [ownerFilter, setOwnerFilter] = useState<"all" | "npp" | "player">("all");

  if (prevExchange !== exchange) {
    setPrevExchange(exchange);
    setPage(1);
    setSearchInput("");
    setDebouncedSearch("");
  }

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  const canUseInitial =
    initialData != null &&
    page === 1 &&
    sortField === "marketCap" &&
    sortDir === "desc" &&
    debouncedSearch === "" &&
    ownerFilter === "all" &&
    (!initialData.exchange || initialData.exchange.toLowerCase() === exchange.toLowerCase());

  const {
    data: fetchedData,
    error,
    loading,
  } = useMarketJson<ExchangeData>(
    canUseInitial
      ? null
      : stocksUrl(exchange, {
          page,
          pageSize: STOCKS_PAGE_SIZE,
          sort: sortField,
          sortDir,
          timeframe: "24h",
          search: debouncedSearch,
          owner: ownerFilter,
        }),
    { keepPreviousData: true }
  );

  const data = canUseInitial ? initialData : fetchedData;

  const matchingData =
    data && (!data.exchange || data.exchange.toLowerCase() === exchange.toLowerCase())
      ? data
      : null;
  const initialLoading = loading && !matchingData;
  const all = matchingData?.listings ?? [];
  const nppCount = matchingData?.nppCount ?? all.filter((l) => l.isNpp).length;
  const visible =
    ownerFilter === "all"
      ? all
      : ownerFilter === "npp"
        ? all.filter((l) => l.isNpp)
        : all.filter((l) => !l.isNpp);
  const totalCount = matchingData?.totalCount ?? visible.length;
  const totalPages =
    matchingData?.totalPages ?? Math.max(1, Math.ceil(totalCount / STOCKS_PAGE_SIZE));
  const currentPage = matchingData?.page ?? page;
  const trulyEmpty = !debouncedSearch && totalCount === 0 && nppCount === 0;

  return (
    <PanelState
      loading={initialLoading}
      error={error}
      empty={trulyEmpty}
      emptyText="No listed corporations yet."
    >
      {nppCount > 0 && (
        <div className="mb-3 flex justify-end">
          <div
            role="group"
            aria-label="Corporation ownership filter"
            className="inline-flex rounded-lg border border-card-border bg-card-muted p-0.5 text-body-sm"
          >
            {(
              [
                { id: "all", label: "All" },
                { id: "npp", label: `NPP only (${nppCount})` },
                { id: "player", label: "Player only" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={ownerFilter === opt.id}
                onClick={() => {
                  setOwnerFilter(opt.id);
                  setPage(1);
                }}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  ownerFilter === opt.id
                    ? "bg-primary text-primary-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}
      <StockList
        listings={visible}
        timeframe="24h"
        serverPagination={{
          page: currentPage,
          pageSize: matchingData?.pageSize ?? STOCKS_PAGE_SIZE,
          totalCount,
          totalPages,
          loading: loading && !initialLoading,
          sortField,
          sortDir,
          search: searchInput,
          onPageChange: setPage,
          onSortChange: (field, dir) => {
            setSortField(field);
            setSortDir(dir);
            setPage(1);
          },
          onSearchChange: (nextSearch) => {
            setSearchInput(nextSearch);
            setPage(1);
          },
        }}
      />
    </PanelState>
  );
}

export interface WealthResponse {
  entries?: WealthEntry[];
}

export const wealthUrl = (exchange: string) =>
  `/api/stock-exchange/wealth-list?exchange=${encodeURIComponent(exchange)}`;

export function WealthPanel({ exchange = "global" }: { exchange?: string }) {
  const { data, error, loading } = useMarketJson<WealthResponse>(wealthUrl(exchange));
  const entries = data?.entries ?? [];
  return (
    <PanelState
      loading={loading}
      error={error}
      empty={entries.length === 0}
      emptyText="No wealth rankings yet."
    >
      <WealthList entries={entries} />
    </PanelState>
  );
}

export function BondsPanel() {
  const [type, setType] = useState<BondListingTypeFilter>("corporate");
  const [showDefaulted, setShowDefaulted] = useState(false);
  const [availableOnly, setAvailableOnly] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sortField, setSortField] = useState<BondSortField>("yield");
  const [sortDir, setSortDir] = useState<BondSortDir>("desc");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const handle = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 200);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  const { data, error, loading, reload } = useMarketJson<BondsResponse>(
    bondsUrl({
      type,
      showDefaulted,
      availableOnly,
      search: debouncedSearch,
      sort: sortField,
      sortDir,
      page,
    }),
    { keepPreviousData: true }
  );

  return (
    <PanelState loading={loading && !data} error={error}>
      <BondTable
        bonds={data?.bonds ?? []}
        totalOutstanding={data?.totalOutstanding}
        counts={data?.counts}
        pagination={{
          page: data?.page ?? page,
          pageSize: data?.pageSize ?? BOND_PAGE_SIZE,
          totalCount: data?.totalCount ?? 0,
          totalPages: data?.totalPages ?? 1,
          loading: loading && Boolean(data),
          sortField,
          sortDir,
          search: searchInput,
          type,
          showDefaulted,
          availableOnly,
          onPageChange: setPage,
          onSortChange: (field, dir) => {
            setSortField(field);
            setSortDir(dir);
            setPage(1);
          },
          onSearchChange: setSearchInput,
          onTypeChange: (next) => {
            setType(next);
            setPage(1);
          },
          onShowDefaultedChange: (next) => {
            setShowDefaulted(next);
            setPage(1);
          },
          onAvailableOnlyChange: (next) => {
            setAvailableOnly(next);
            setPage(1);
          },
        }}
        onTradeSuccess={reload}
      />
    </PanelState>
  );
}

export function FundsPanel() {
  const { data, error, loading } = useMarketJson<FundsResponse>(FUNDS_URL);
  return (
    <FundTable
      countryCode="global"
      exchangeFilter="global"
      externalFunds={data?.funds ?? []}
      externalLoading={loading}
      externalError={error}
    />
  );
}

export function SectorsPanel() {
  const [page, setPage] = useState(1);
  const [country, setCountry] = useState("");
  const [type, setType] = useState("");
  const { data, error, loading, reload } = useMarketJson<SectorsForSaleResponse>(
    sectorsUrl(page, { country, type }),
    { keepPreviousData: true }
  );
  const { formatAmount } = useCurrency();
  const rows = data?.sectors ?? [];
  const currentPage = data?.page ?? page;
  const totalPages = data?.totalPages ?? 1;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 sm:max-w-lg">
        <label className="flex flex-col gap-1 text-body-sm font-medium text-foreground">
          Country
          <select
            value={country}
            onChange={(event) => {
              setCountry(event.target.value);
              setPage(1);
            }}
            className="min-w-0 rounded-lg border border-card-border bg-card px-3 py-2 text-body"
          >
            <option value="">All countries</option>
            {data?.filters?.countries.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-body-sm font-medium text-foreground">
          Industry
          <select
            value={type}
            onChange={(event) => {
              setType(event.target.value);
              setPage(1);
            }}
            className="min-w-0 rounded-lg border border-card-border bg-card px-3 py-2 text-body"
          >
            <option value="">All industries</option>
            {data?.filters?.sectorTypes.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <PanelState
        loading={loading}
        error={error}
        onRetry={reload}
        empty={rows.length === 0}
        emptyText={country || type ? "No sectors match these filters." : "No sectors are for sale."}
      >
        <section className="rounded-xl border border-card-border bg-card shadow-card">
          <p className="px-4 pt-3 text-body text-muted">
            {formatCount(data?.totalItems ?? 0)} for sale. Open a sector to review it and buy with a
            corporation you run.
          </p>
          <ul className="mt-2">
            {rows.map((s) => {
              const href = s.corporationId
                ? `/corporation/${s.corporationSequentialId ?? s.corporationId}/sector/${s.id}`
                : "/sectors";
              return (
                <li
                  key={s.id}
                  className="ahd-cv-row flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-card-border/50 px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <Link
                      href={href}
                      className="text-body font-medium text-foreground hover:underline"
                    >
                      {s.sectorTypeLabel}
                    </Link>
                    <p className="truncate text-body-sm text-muted">
                      {s.stateName} · {s.countryFlag} {s.countryName}
                      {s.corporationName && s.corporationId ? (
                        <>
                          {" "}
                          ·{" "}
                          <Link
                            href={`/corporation/${s.corporationSequentialId ?? s.corporationId}`}
                            className="text-primary hover:underline"
                          >
                            {s.corporationName}
                          </Link>
                        </>
                      ) : s.corporationName ? (
                        ` · ${s.corporationName}`
                      ) : null}
                    </p>
                  </div>
                  <div className="flex items-center gap-4 text-body-sm tabular-nums">
                    <span className="text-muted">{formatAmount(s.revenueAnchor)} /day</span>
                    {s.growthRate != null && (
                      <span className={toneClass(s.growthRate)}>{pctText(s.growthRate)} /yr</span>
                    )}
                    {s.forSalePrice != null && (
                      <span className="text-body font-semibold text-foreground">
                        {formatAmount(s.forSalePrice)}
                      </span>
                    )}
                    <Link
                      href={href}
                      className="inline-flex h-7 items-center rounded-md border border-primary bg-primary px-2.5 font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      Review and buy
                    </Link>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between border-t border-card-border/50 px-4 py-2 text-body-sm text-muted">
            <button
              type="button"
              disabled={currentPage <= 1}
              onClick={() => setPage(currentPage - 1)}
              className="h-7 rounded-md border border-card-border px-2.5 text-foreground disabled:opacity-40"
            >
              Previous
            </button>
            <span>
              Page {currentPage} of {totalPages}
            </span>
            <button
              type="button"
              disabled={currentPage >= totalPages}
              onClick={() => setPage(currentPage + 1)}
              className="h-7 rounded-md border border-card-border px-2.5 text-foreground disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </section>
      </PanelState>
    </div>
  );
}

export function CurrenciesPanel() {
  return (
    <section className="rounded-xl border border-card-border bg-card p-5 shadow-card">
      <h2 className="text-heading font-bold text-foreground">Currency exchange</h2>
      <p className="mt-1 text-body text-muted">
        Swap between national currencies at the current rates and see how each one has moved.
      </p>
      <Link
        href="/forex/global"
        className="mt-3 inline-flex h-8 items-center rounded-md border border-primary bg-primary px-3 text-body font-medium text-primary-foreground hover:bg-primary/90"
      >
        Open the exchange
      </Link>
    </section>
  );
}
