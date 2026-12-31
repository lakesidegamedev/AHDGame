"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_IDS } from "@/lib/country/countryIds";
import { CountryFlag } from "@/components/CountryFlag";
import { Skeleton } from "@/components/ui/Skeleton";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import { useAuthMe } from "@/contexts/AuthDataContext";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { formatCount, formatPercent, formatPercentDelta } from "@/lib/ui/numbers";
import { countryUrl, regionUrl } from "@/lib/urls";
import { AnchorAmount, AnchorUnitNote } from "@/components/currency/AnchorUnit";

type SectorView = "owned" | "forSale";
type SectorSort = "revenue" | "type" | "state" | "country" | "margin" | "growth";

type SectorRow = {
  id: string;
  sectorType: OperatingSectorType;
  sectorTypeLabel: string;
  stateId: string;
  stateName: string;
  countryId: CountryId;
  countryName: string;
  countryFlag: string;
  owned: boolean;
  corporationId: string | null;
  corporationName: string | null;
  corporationSequentialId: number | null;
  corporationLogoUrl: string | null;
  revenue: number;
  revenueAnchor: number;
  margin: number | null;
  growthRate: number | null;
  workers: number | null;
  forSale: boolean;
  forSalePrice: number | null;
  mothballed?: boolean;
};

type SectorsResponse = {
  view: SectorView;
  sort: SectorSort;
  dir: "asc" | "desc";
  page: number;
  totalPages: number;
  totalItems: number;
  sectors: SectorRow[];
  counts: { owned: number; forSale: number };
  filters: {
    sectorTypes: { value: OperatingSectorType; label: string }[];
    countries: { value: CountryId; label: string; flag: string }[];
  };
};

const VIEW_TABS: { key: SectorView; label: string }[] = [
  { key: "owned", label: "Owned" },
  { key: "forSale", label: "For sale" },
];

const SORT_OPTIONS: { value: SectorSort; label: string }[] = [
  { value: "revenue", label: "Revenue" },
  { value: "type", label: "Sector type" },
  { value: "state", label: "State" },
  { value: "country", label: "Country" },
  { value: "margin", label: "Margin" },
  { value: "growth", label: "Growth" },
];

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString("en-US");
}

export default function SectorsClient() {
  const { navData, loading: authLoading } = useAuthMe();
  const [data, setData] = useState<SectorsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [view, setView] = useState<SectorView>("owned");
  const [sort, setSort] = useState<SectorSort>("revenue");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [countryFilter, setCountryFilter] = useState<string>("");
  const [page, setPage] = useState(1);

  // Wait for auth bootstrap once before the initial fetch so user defaults
  // apply on the first request instead of triggering mount double/triple fetches.
  const [defaultsApplied, setDefaultsApplied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (defaultsApplied || authLoading) return;
    if (navData) {
      const corpType = navData.myCorporationType;
      const corpCountry = navData.myCorporationCountryId;
      const charCountry = navData.characterCountryId;
      if (corpType && OPERATING_SECTOR_TYPES.includes(corpType as OperatingSectorType)) {
        setTypeFilter(corpType);
      }
      const country = corpCountry || charCountry;
      if (country && COUNTRY_IDS.has(country)) {
        setCountryFilter(country);
      }
    }
    setDefaultsApplied(true);
  }, [navData, authLoading, defaultsApplied]);

  // Clear a default filter when its country is absent from the returned options.
  const availableCountries = data?.filters.countries;
  useEffect(() => {
    if (!availableCountries || !countryFilter) return;
    if (!availableCountries.some((c) => c.value === countryFilter)) {
      setCountryFilter("");
      setPage(1);
    }
  }, [availableCountries, countryFilter]);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      params.set("view", view);
      params.set("sort", sort);
      params.set("dir", dir);
      params.set("page", String(page));
      if (typeFilter) params.set("type", typeFilter);
      if (countryFilter) params.set("country", countryFilter);

      const res = await fetch(`/api/sectors?${params.toString()}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!res.ok) {
        setError("Failed to load sectors");
        return;
      }
      const json = (await res.json()) as SectorsResponse;
      if (controller.signal.aborted) return;
      setData(json);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
      setError("Network error");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [view, sort, dir, page, typeFilter, countryFilter]);

  useEffect(() => {
    if (!defaultsApplied) return;
    void load();
    return () => {
      abortRef.current?.abort();
    };
  }, [defaultsApplied, load]);

  const handleViewChange = (v: SectorView) => {
    setView(v);
    setSort("revenue");
    setDir("desc");
    setPage(1);
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="mb-6">
        <h1 className="text-heading font-bold text-foreground">Sectors</h1>
        <p className="mt-1 text-body text-muted">
          Browse all economic sectors across every nation.
        </p>
        <AnchorUnitNote className="mt-1" />
      </div>

      {/* Summary KPI strip */}
      {data && (
        <section
          aria-label="Sectors summary"
          className="mb-6 grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border shadow-card sm:grid-cols-3"
        >
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">Owned sectors</div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
              {formatCount(data.counts.owned)}
            </div>
          </div>
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">Listed for sale</div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
              {formatCount(data.counts.forSale)}
            </div>
          </div>
          <div className="bg-card px-4 py-3">
            <div className="text-body-sm text-muted">Matching results</div>
            <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
              {formatCount(data.totalItems)}
            </div>
          </div>
        </section>
      )}

      {/* View tabs + counts */}
      <div
        role="tablist"
        aria-label="Sector listings"
        className="mb-6 flex flex-wrap gap-6 border-b border-card-border"
      >
        {VIEW_TABS.map((tab) => {
          const isActive = view === tab.key;
          const count = data?.counts[tab.key];
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => handleViewChange(tab.key)}
              className={`-mb-px inline-flex items-center gap-2 border-b-2 pb-2.5 text-body font-medium transition-colors ${
                isActive
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted hover:text-foreground"
              }`}
            >
              {tab.label}
              {count !== undefined && (
                <span className="font-mono text-body-sm tabular-nums text-muted">
                  {formatCount(count)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Filters bar */}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <select
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-card-border bg-card px-3 py-2 text-body text-foreground"
        >
          <option value="">All sector types</option>
          {data?.filters.sectorTypes.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>

        <select
          value={countryFilter}
          onChange={(e) => {
            setCountryFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-card-border bg-card px-3 py-2 text-body text-foreground"
        >
          <option value="">All countries</option>
          {data?.filters.countries.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>

        <div className="ml-auto flex items-center gap-2">
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as SectorSort);
              setPage(1);
            }}
            className="rounded-lg border border-card-border bg-card px-3 py-2 text-body text-foreground"
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                Sort: {o.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => {
              setDir(dir === "asc" ? "desc" : "asc");
              setPage(1);
            }}
            className="rounded-lg border border-card-border bg-card px-3 py-2 text-body text-muted transition-colors hover:text-foreground"
            title={dir === "asc" ? "Ascending" : "Descending"}
          >
            {dir === "asc" ? "↑" : "↓"}
          </button>
        </div>
      </div>

      {/* Content */}
      {error && (
        <div className="rounded-lg border border-error/30 bg-error/10 p-4 text-body text-error">
          {error}
        </div>
      )}

      {loading && !data && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-48 w-full rounded-xl" />
          ))}
        </div>
      )}

      {data && data.sectors.length === 0 && (
        <div className="rounded-xl border border-card-border bg-card p-8 text-center text-body text-muted">
          No sectors found with the current filters.
        </div>
      )}

      {data && data.sectors.length > 0 && (
        <>
          {/* Sector cards grid */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {data.sectors.map((s) => (
              <SectorCard key={s.id} sector={s} view={view} />
            ))}
          </div>

          {/* Pagination */}
          {data.totalPages > 1 && (
            <div className="mt-6 flex items-center justify-between">
              <p className="text-body-sm text-muted">
                Showing {(data.page - 1) * 50 + 1} to {Math.min(data.page * 50, data.totalItems)} of{" "}
                {formatCount(data.totalItems)} sectors
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={data.page <= 1}
                  className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body disabled:opacity-40"
                >
                  ← Prev
                </button>
                <span className="flex items-center px-2 text-body-sm text-muted">
                  {data.page} / {data.totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                  disabled={data.page >= data.totalPages}
                  className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body disabled:opacity-40"
                >
                  Next →
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SectorCard({ sector, view }: { sector: SectorRow; view: SectorView }) {
  const sectorHref = sector.corporationId
    ? `/corporation/${sector.corporationSequentialId ?? sector.corporationId}/sector/${sector.id}`
    : regionUrl(sector.countryId, sector.stateId);

  return (
    <div className="ahd-cv-auto rounded-xl border border-card-border bg-card overflow-hidden shadow-card transition-colors hover:bg-card-elevated/30">
      <div className="px-4 pt-4 pb-3">
        <div className="flex items-start justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                href={sectorHref}
                className="font-semibold text-foreground text-body leading-tight transition-colors hover:text-primary"
              >
                {sector.sectorTypeLabel}
              </Link>
              {sector.mothballed && (
                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-body-sm font-medium text-warning">
                  Mothballed
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-body-sm text-muted">
              <Link
                href={regionUrl(sector.countryId, sector.stateId)}
                className="transition-colors hover:text-foreground"
              >
                {sector.stateName}
              </Link>
              <span>·</span>
              <Link
                href={countryUrl(sector.countryId)}
                className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
              >
                <CountryFlag country={sector.countryId} size="sm" />
                <span>{sector.countryName}</span>
              </Link>
            </div>
          </div>
          <div className="text-right shrink-0 ml-3">
            <div className="font-mono text-heading font-bold tabular-nums leading-none text-foreground">
              <AnchorAmount>₳{formatNumber(sector.revenueAnchor)}</AnchorAmount>
            </div>
            <div className="text-body-sm font-medium text-muted mt-0.5">/day</div>
          </div>
        </div>
      </div>

      {/* Stats row */}
      <div className="flex border-t border-card-border/40 divide-x divide-card-border/40">
        {sector.corporationId && (
          <div className="flex flex-col px-4 py-2.5 min-w-0">
            <span className="text-body-sm font-medium text-muted mb-1">Corporation</span>
            <div className="flex items-center gap-2.5">
              <CorporationLogo
                logoUrl={sector.corporationLogoUrl}
                name={sector.corporationName ?? ""}
                size="h-8 w-8"
              />
              <Link
                href={`/corporation/${sector.corporationSequentialId ?? sector.corporationId}`}
                className="text-body-sm text-primary hover:underline leading-tight truncate"
              >
                {sector.corporationName}
              </Link>
            </div>
          </div>
        )}
        {sector.margin != null && (
          <div className="flex flex-col px-4 py-2.5">
            <span className="text-body-sm font-medium text-muted mb-1">Margin</span>
            <span
              className={`font-mono text-body-sm font-semibold tabular-nums leading-tight ${
                sector.margin >= 0 ? "text-success" : "text-error"
              }`}
            >
              {formatPercent(sector.margin)}
            </span>
          </div>
        )}
        {sector.growthRate != null && (
          <div className="flex flex-col px-4 py-2.5">
            <span className="text-body-sm font-medium text-muted mb-1">Growth</span>
            <span className="font-mono text-body-sm font-medium tabular-nums leading-tight">
              <span className={sector.growthRate >= 0 ? "text-success" : "text-error"}>
                {formatPercentDelta(sector.growthRate)}
              </span>
              <span className="text-muted"> /yr</span>
            </span>
          </div>
        )}
        {view === "forSale" && sector.forSalePrice != null && (
          <div className="flex flex-col px-4 py-2.5">
            <span className="text-body-sm font-medium text-muted mb-1">Price</span>
            <span className="font-mono text-body-sm font-semibold text-success tabular-nums leading-tight">
              <AnchorAmount>₳{formatNumber(sector.forSalePrice)}</AnchorAmount>
            </span>
          </div>
        )}
      </div>

      {/* Footer link */}
      {sector.corporationId && (
        <div className="border-t border-card-border/50 px-4 py-2">
          <Link
            href={`/corporation/${sector.corporationSequentialId ?? sector.corporationId}/sector/${sector.id}`}
            className="text-body-sm text-muted hover:text-primary transition-colors"
          >
            View sector →
          </Link>
        </div>
      )}
    </div>
  );
}
