"use client";

import { useGameEvents } from "@/hooks/useGameEvents";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import BackButton from "@/components/BackButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { useCurrency } from "@/contexts/CurrencyContext";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_REGION_LABELS } from "@/lib/country/countryRegionLabels";
import { getEraAwareCurrencySymbol } from "@/lib/constants/currencyCodes";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import type { EconomyIdentity } from "@/lib/constants/economyIdentity";
import { deriveEconomicOutlook } from "@/lib/economy/outlook";
import type { CountryEconomyOutlook } from "@/lib/economy/queries/countryEconomyOutlook";
import { formatCurrencyCompactChip } from "@/lib/utils/formattersCore";
import { EconomyMasthead } from "@/components/economy/EconomyMasthead";
import { PulseStrip } from "@/components/economy/PulseStrip";
const NationalSectorBoard = dynamic(
  () => import("@/components/economy/NationalSectorBoard").then((m) => m.NationalSectorBoard),
  { loading: () => <Skeleton className="h-64 w-full rounded-xl" /> }
);

const RealEconomyPanel = dynamic(
  () => import("@/components/economy/RealEconomyPanel").then((m) => m.RealEconomyPanel),
  { loading: () => <Skeleton className="h-52 w-full rounded-xl" /> }
);

const MarketsStrip = dynamic(
  () => import("@/components/economy/MarketsStrip").then((m) => m.MarketsStrip),
  { loading: () => <Skeleton className="h-32 w-full rounded-xl" /> }
);

// Planned-economy metrics render only for command economies and sit below the
// fold, so the panel (and its commodity and SOE tables) loads with its section.
const PlannedEconomyPanel = dynamic(
  () => import("@/components/economy/PlannedEconomyPanel").then((m) => m.PlannedEconomyPanel),
  { ssr: false }
);
// The multi-turn history chart fetches its own series and sits below the fold,
// so it loads after the masthead and pulse strip rather than with first paint.
const NationalHistoryPanel = dynamic(
  () => import("@/components/economy/NationalHistoryPanel").then((m) => m.NationalHistoryPanel),
  { ssr: false }
);

const ECONOMY_FETCH_TIMEOUT_MS = 20_000;

export function EconomyOutlookClient({
  countryId,
  identity,
}: {
  countryId: CountryId;
  identity: EconomyIdentity;
}) {
  const [fetchState, setFetchState] = useState<{
    status: "loading" | "error" | "ready";
    data: CountryEconomyOutlook | null;
  }>({ status: "loading", data: null });

  const [refreshKey, setRefreshKey] = useState(0);
  useGameEvents(() => setRefreshKey((key) => key + 1), ["turn_complete", "market_tick"]);

  useEffect(() => {
    let cancelled = false;
    // Retry a stalled request once and keep the last figures if a refresh fails.
    const load = (attempt: number): Promise<void> =>
      fetch(`/api/country/${countryId.toLowerCase()}/economy`, {
        signal: AbortSignal.timeout(ECONOMY_FETCH_TIMEOUT_MS),
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))
        .then((d: CountryEconomyOutlook) => {
          if (!cancelled) setFetchState({ status: "ready", data: d });
        })
        .catch(() => {
          if (cancelled) return;
          if (attempt < 1) return load(attempt + 1);
          setFetchState((prev) => (prev.data ? prev : { status: "error", data: null }));
        });
    void load(0);
    return () => {
      cancelled = true;
    };
  }, [countryId, refreshKey]);

  const { status, data } = fetchState;
  const loading = status === "loading";
  const error = status === "error";

  const worldFlags = useWorldFlags();
  const { formatAmountChipIn } = useCurrency();
  const homeCurrency = getSeedCurrencyCode(countryId, worldFlags.preset);
  const prefix = getEraAwareCurrencySymbol(
    homeCurrency,
    worldFlags.preset,
    worldFlags.eurozoneEnabled,
    countryId
  );
  const regionLabelPlural = COUNTRY_REGION_LABELS[countryId].plural;
  const outlook = data
    ? deriveEconomicOutlook({
        gdpGrowth: data.pulse.gdpGrowth.value,
        inflation: data.pulse.inflation.value,
        inflationTarget: data.pulse.inflation.target,
        unemploymentTrend: data.realEconomy.unemployment.trend,
      })
    : null;

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl min-w-0 space-y-6 px-4 py-6 sm:px-6 lg:px-8">
        <BackButton />

        {loading ? (
          <div className="space-y-4">
            <Skeleton className="h-48 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
        ) : error || !data ? (
          <div className="rounded-xl border border-card-border bg-card p-8 text-center text-body text-muted">
            <p>The economic outlook did not load. The server may be busy processing a turn.</p>
            <button
              type="button"
              className="mt-3 rounded-md border border-card-border px-3 py-1.5 text-foreground hover:bg-background"
              onClick={() => {
                setFetchState({ status: "loading", data: null });
                setRefreshKey((key) => key + 1);
              }}
            >
              Try again
            </button>
          </div>
        ) : (
          <>
            <EconomyMasthead
              countryId={countryId}
              identity={identity}
              currentTurn={data.currentTurn}
              verdict={outlook?.verdict ?? null}
              reasoning={outlook?.reasoning ?? null}
              strip={<PulseStrip countryId={countryId} pulse={data.pulse} />}
            />

            {/* Section heading for the outline; the panels below carry their own titles. */}
            <h2 className="sr-only">Economic indicators</h2>
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              <div className="flex flex-col gap-4 lg:col-span-5">
                <RealEconomyPanel
                  countryId={countryId}
                  realEconomy={data.realEconomy}
                  gdpPerCapita={data.pulse.gdpPerCapita}
                  formatIncome={(v) => formatCurrencyCompactChip(v, prefix)}
                />
                {data.plannedEconomy && (
                  <PlannedEconomyPanel
                    countryId={countryId}
                    currentYear={data.currentYear}
                    commandEconomyEnabled={data.commandEconomyEnabled}
                    factors={{
                      monetaryOverhang: data.plannedEconomy.monetaryOverhang,
                      shortageIndex: data.plannedEconomy.shortageIndex,
                      blackMarketPremium: data.plannedEconomy.blackMarketPremium,
                      secondEconomyShare: data.plannedEconomy.secondEconomyShare,
                    }}
                  />
                )}
                <MarketsStrip countryId={countryId} markets={data.markets} />
                {data.stateOwnership.status.tier !== "none" && (
                  <div className="rounded-xl border border-card-border bg-card px-5 py-4">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="text-body-lg font-bold text-foreground">
                        State ownership concentration
                      </h3>
                      <span
                        className={`text-heading font-bold tabular-nums ${
                          data.stateOwnership.status.tier === "high"
                            ? "text-error"
                            : data.stateOwnership.status.tier === "elevated"
                              ? "text-warning"
                              : "text-foreground"
                        }`}
                      >
                        {Math.round(data.stateOwnership.concentration)}%
                      </span>
                    </div>
                    <div className="mt-1 text-body-sm font-semibold text-muted">
                      {data.stateOwnership.status.label} concentration of corporate revenue
                    </div>
                    <p className="mt-2 text-body-sm leading-snug text-muted">
                      {data.stateOwnership.status.note}
                    </p>
                    <details className="mt-2 text-body-sm text-muted">
                      <summary className="cursor-pointer font-medium hover:text-foreground">
                        How this differs from sector tiles
                      </summary>
                      <p className="mt-1 leading-snug">
                        This is the share of corporate revenue earned by state-owned companies. The
                        sector tiles show the corporate-owned share of each market, which is a
                        different measure.
                      </p>
                    </details>
                  </div>
                )}
              </div>
              <div className="rounded-xl border border-card-border bg-card px-5 py-4 lg:col-span-7">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-body-lg font-bold text-foreground">
                    Sector mix <span className="font-normal text-muted">· national</span>
                  </h3>
                  <span className="text-body-sm text-muted">
                    aggregated across {regionLabelPlural.toLowerCase()} · tile links to largest
                    market
                  </span>
                </div>
                <div className="mt-3">
                  <NationalSectorBoard
                    countryId={countryId}
                    sectorMix={data.sectorMix}
                    formatMarket={(v) => formatAmountChipIn(v, homeCurrency)}
                  />
                </div>
              </div>
            </div>

            <NationalHistoryPanel countryId={countryId} />
          </>
        )}
      </div>
    </div>
  );
}
