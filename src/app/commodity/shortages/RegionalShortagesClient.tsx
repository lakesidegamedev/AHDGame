"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { CountryFlag } from "@/components/CountryFlag";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import { getNationalCommodityBalance } from "@/lib/commodity-map/nationalBalances";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
import type { CommodityData } from "@/app/country/[code]/stockmarket/types";

const EMPTY_STATE_COUNTRY_MAP: ReadonlyMap<string, string> = new Map();

interface ScopeMeta {
  countryIds: string[];
  statesByCountry: Record<string, string[]>;
}

interface ShortageRow {
  commodity: string;
  label: string;
  unit: string;
  supply: number;
  demand: number;
  gap: number;
  price: number;
  basePrice: number;
  vsBasePct: number | null;
}

export function computeRegionalShortages(
  commodities: CommodityData[],
  countryId: string,
  stateId: string,
  showAll = false,
  stateCountryMap = EMPTY_STATE_COUNTRY_MAP
): ShortageRow[] {
  const rows: ShortageRow[] = [];
  for (const c of commodities) {
    const useState = stateId !== "all";
    const stateSupply = c.stateSupply ?? {};
    const stateDemand = c.stateDemand ?? {};
    const { supply, demand } = useState
      ? { supply: stateSupply[stateId] ?? 0, demand: stateDemand[stateId] ?? 0 }
      : getNationalCommodityBalance(
          { ...c, stateSupply, stateDemand },
          countryId,
          c.nationalBalanceSource === "funded_book" ? EMPTY_STATE_COUNTRY_MAP : stateCountryMap
        );
    const gap = demand - supply;
    if (!showAll && gap <= 0) continue;

    const price = useState
      ? (c.statePrices?.[stateId] ?? c.nationalPrices?.[countryId] ?? c.globalPrice)
      : (c.nationalPrices?.[countryId] ?? c.globalPrice);
    const vsBasePct = c.basePrice > 0 ? ((price - c.basePrice) / c.basePrice) * 100 : null;

    rows.push({
      commodity: c.commodity,
      label: c.label,
      unit: c.unit,
      supply,
      demand,
      gap,
      price,
      basePrice: c.basePrice,
      vsBasePct,
    });
  }

  return rows.sort((a, b) => (showAll ? a.label.localeCompare(b.label) : b.gap - a.gap));
}

export default function RegionalShortagesClient({
  initialCountry,
  initialShowAll = false,
}: {
  initialCountry?: string;
  initialShowAll?: boolean;
}) {
  const { formatPrice } = useCurrency();
  const countryName = useCountryDisplayName();
  const [commodities, setCommodities] = useState<CommodityData[]>([]);
  const [scopeMeta, setScopeMeta] = useState<ScopeMeta | null>(null);
  const [countryId, setCountryId] = useState<string>("");
  const [stateId, setStateId] = useState<string>("all");
  const [showAll, setShowAll] = useState(initialShowAll);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/commodities?scope=full")
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load regional commodity data");
        return res.json();
      })
      .then((data: { commodities?: CommodityData[]; scopeMeta?: ScopeMeta }) => {
        if (cancelled) return;
        const list = data.commodities ?? [];
        const meta = data.scopeMeta ?? null;
        setCommodities(list);
        setScopeMeta(meta);
        if (meta && meta.countryIds.length > 0) {
          setCountryId(
            initialCountry && meta.countryIds.includes(initialCountry)
              ? initialCountry
              : meta.countryIds[0]
          );
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Failed to load regional commodity data");
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialCountry]);

  const countries = scopeMeta?.countryIds ?? [];
  const states = useMemo(
    () => (countryId ? (scopeMeta?.statesByCountry?.[countryId] ?? []) : []),
    [countryId, scopeMeta]
  );

  const rows = useMemo(() => {
    const stateCountryMap = new Map(states.map((id) => [id, countryId]));
    return countryId
      ? computeRegionalShortages(commodities, countryId, stateId, showAll, stateCountryMap)
      : [];
  }, [commodities, countryId, stateId, showAll, states]);
  const allRows = useMemo(() => {
    const stateCountryMap = new Map(states.map((id) => [id, countryId]));
    return countryId
      ? computeRegionalShortages(commodities, countryId, stateId, true, stateCountryMap)
      : [];
  }, [commodities, countryId, stateId, states]);
  const activeShortageCount = useMemo(
    () => allRows.filter((row) => row.gap > 0).length,
    [allRows]
  );
  const peakVsBasePct = useMemo(() => {
    let peak: number | null = null;
    for (const row of allRows) {
      if (row.vsBasePct != null && (peak == null || row.vsBasePct > peak)) {
        peak = row.vsBasePct;
      }
    }
    return peak;
  }, [allRows]);
  const title = showAll ? "Regional commodity demand" : "Regional commodity shortages";

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <nav
              className="mb-1 flex items-center gap-1.5 text-body text-muted"
              aria-label="Breadcrumb"
            >
              <Link
                href="/market?tab=commodities"
                className="transition-colors hover:text-foreground"
              >
                Commodities
              </Link>
              {countryId && (
                <>
                  <span aria-hidden>/</span>
                  <Link
                    href={countryUrl(countryId)}
                    className="inline-flex items-center gap-1.5 transition-colors hover:text-foreground"
                  >
                    <CountryFlag country={countryId} size="sm" />
                    <span>{countryName(countryId as CountryId)}</span>
                  </Link>
                </>
              )}
              <span aria-hidden>/</span>
              <span className="font-medium text-foreground">
                {showAll ? "Regional demand" : "Regional shortages"}
              </span>
            </nav>
            <div className="flex flex-wrap items-center gap-2.5">
              {countryId && <CountryFlag country={countryId} size="lg" />}
              <h1 className="text-heading font-bold text-foreground">{title}</h1>
            </div>
            <p className="mt-1 text-body text-muted">
              {showAll
                ? "Supply and demand for every commodity in the chosen country or state."
                : "Every commodity where demand exceeds local supply in the chosen country or state."}
            </p>
          </div>
          {countryId && (
            <Link
              href={countryUrl(countryId)}
              className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
            >
              View {countryName(countryId as CountryId)} →
            </Link>
          )}
        </div>

        {/* Summary KPI strip */}
        {!loading && !error && (
          <section
            aria-label="Regional commodity summary"
            className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border shadow-card sm:grid-cols-3"
          >
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Listed goods</div>
              <div className="mt-1 font-mono text-heading font-bold tabular-nums text-foreground">
                {allRows.length}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Active shortages</div>
              <div
                className={`mt-1 font-mono text-heading font-bold tabular-nums ${
                  activeShortageCount > 0 ? "text-error" : "text-success"
                }`}
              >
                {activeShortageCount}
              </div>
            </div>
            <div className="bg-card px-4 py-3">
              <div className="text-body-sm text-muted">Peak price vs base</div>
              <div
                className={`mt-1 font-mono text-heading font-bold tabular-nums ${
                  peakVsBasePct != null && peakVsBasePct > 0
                    ? "text-error"
                    : peakVsBasePct != null && peakVsBasePct < 0
                      ? "text-success"
                      : "text-foreground"
                }`}
              >
                {peakVsBasePct == null
                  ? "—"
                  : `${peakVsBasePct > 0 ? "+" : ""}${peakVsBasePct.toFixed(0)}%`}
              </div>
            </div>
          </section>
        )}

        {/* View tabs */}
        <div
          role="tablist"
          aria-label="Commodity market view"
          className="flex flex-wrap gap-6 border-b border-card-border"
        >
          <button
            type="button"
            role="tab"
            aria-selected={!showAll}
            onClick={() => setShowAll(false)}
            className={`-mb-px inline-flex items-center gap-2 border-b-2 pb-2.5 text-body font-medium transition-colors ${
              !showAll
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            Shortages only
            {!loading && !error && (
              <span className="font-mono text-body-sm tabular-nums text-muted">
                {activeShortageCount}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={showAll}
            onClick={() => setShowAll(true)}
            className={`-mb-px inline-flex items-center gap-2 border-b-2 pb-2.5 text-body font-medium transition-colors ${
              showAll
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            All commodities
            {!loading && !error && (
              <span className="font-mono text-body-sm tabular-nums text-muted">
                {allRows.length}
              </span>
            )}
          </button>
        </div>

        {/* Quick country chips */}
        {countries.length > 0 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Select country">
            {countries.map((code) => {
              const active = countryId === code;
              return (
                <button
                  key={code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setCountryId(code);
                    setStateId("all");
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-body-sm font-medium transition-colors ${
                    active
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-card-border bg-card text-muted hover:bg-card-elevated hover:text-foreground"
                  }`}
                >
                  <CountryFlag country={code} size="sm" />
                  <span>{countryName(code as CountryId)}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-card-border bg-card p-4 shadow-card">
          <label className="flex items-center gap-2 text-body-sm text-muted">
            <span>Country</span>
            <select
              aria-label="Country"
              value={countryId}
              onChange={(e) => {
                setCountryId(e.target.value);
                setStateId("all");
              }}
              className="h-8 rounded-md border border-card-border bg-background px-2 text-body text-foreground focus:border-primary focus:outline-none"
            >
              {countries.map((code) => (
                <option key={code} value={code}>
                  {countryName(code as CountryId)} ({code})
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-body-sm text-muted">
            <span>State / Region</span>
            <select
              aria-label="State or region"
              value={stateId}
              onChange={(e) => setStateId(e.target.value)}
              disabled={states.length === 0}
              className="h-8 rounded-md border border-card-border bg-background px-2 text-body text-foreground focus:border-primary focus:outline-none disabled:opacity-50"
            >
              <option value="all">All states (national)</option>
              {states.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </label>

          {!loading && !error && (
            <span className="ml-auto font-mono text-body-sm tabular-nums text-muted">
              {rows.length} {rows.length === 1 ? "commodity" : "commodities"}
              {!showAll && " short"}
            </span>
          )}
        </div>

        {loading && (
          <div className="rounded-xl border border-card-border bg-card p-8 text-center text-body text-muted">
            Loading regional commodity data…
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-error/30 bg-error/10 p-4 text-body text-error">
            {error}
          </div>
        )}

        {!loading && !error && rows.length === 0 && (
          <div className="rounded-xl border border-card-border bg-card p-8 text-center text-body text-muted">
            {showAll
              ? "Commodity data is unavailable for this market."
              : "No commodities are short in this market right now."}
          </div>
        )}

        {!loading && !error && rows.length > 0 && (
          <div className="overflow-x-auto rounded-xl border border-card-border bg-card shadow-card">
            <table className="w-full min-w-[600px] text-body">
              <thead>
                <tr className="border-b border-card-border text-left text-body-sm text-muted">
                  <th className="px-4 py-2.5 font-medium">Commodity</th>
                  <th className="px-4 py-2.5 text-right font-medium">Supply</th>
                  <th className="px-4 py-2.5 text-right font-medium">Demand</th>
                  <th className="px-4 py-2.5 text-right font-medium">
                    {showAll ? "Balance" : "Shortage gap"}
                  </th>
                  <th className="px-4 py-2.5 text-right font-medium">Price</th>
                  <th className="px-4 py-2.5 text-right font-medium">vs base</th>
                  <th className="px-4 py-2.5 text-right font-medium">Market</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.commodity}
                    className="border-b border-card-border/50 last:border-b-0 hover:bg-card-elevated/40"
                  >
                    <td className="px-4 py-2.5 font-medium text-foreground">{row.label}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-muted">
                      {Math.round(row.supply).toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-muted">
                      {Math.round(row.demand).toLocaleString()} {row.unit}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono font-semibold tabular-nums ${
                        row.gap > 0 ? "text-error" : row.gap < 0 ? "text-success" : "text-muted"
                      }`}
                    >
                      {row.gap < 0 ? "+" : ""}
                      {Math.round(-row.gap).toLocaleString()} {row.unit}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground">
                      {formatPrice(row.price)}
                      <span className="font-sans text-body-sm text-muted"> /{row.unit}</span>
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono tabular-nums ${
                        row.vsBasePct != null && row.vsBasePct > 0
                          ? "text-error"
                          : row.vsBasePct != null && row.vsBasePct < 0
                            ? "text-success"
                            : "text-muted"
                      }`}
                    >
                      {row.vsBasePct == null
                        ? "—"
                        : `${row.vsBasePct > 0 ? "+" : ""}${row.vsBasePct.toFixed(0)}%`}
                    </td>
                    <td className="px-4 py-2.5 text-right text-body-sm">
                      <Link
                        href={`/commodity/${row.commodity}`}
                        className="text-primary hover:underline"
                      >
                        View →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
