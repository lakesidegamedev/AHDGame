"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import BackButton from "@/components/BackButton";
import {
  DenseSection,
  KVList,
  KVRow,
  Skeleton,
  WhyThisMoved,
  type DeltaReason,
} from "@/components/ui";
import { useGameEvents } from "@/hooks/useGameEvents";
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
// fold, so the panel loads with its section.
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

function buildEconomyDrivers(data: CountryEconomyOutlook): DeltaReason[] {
  const reasons: DeltaReason[] = [];

  let weightedGrowth = 0;
  let totalWeight = 0;
  for (const sector of data.sectorMix) {
    if (
      typeof sector.avgGrowth === "number" &&
      Number.isFinite(sector.avgGrowth) &&
      sector.totalMarketAnchor > 0
    ) {
      weightedGrowth += sector.avgGrowth * sector.totalMarketAnchor;
      totalWeight += sector.totalMarketAnchor;
    }
  }
  if (totalWeight > 0) {
    const avgSectorGrowth = weightedGrowth / totalWeight;
    reasons.push({
      label: "Business output",
      delta: avgSectorGrowth,
      detail: "Market-weighted annual growth across active corporate sectors.",
    });
  }

  if (data.realEconomy.tradeGrowth != null) {
    reasons.push({
      label: "Trade flows",
      delta: data.realEconomy.tradeGrowth,
      detail: "Annual pace of national imports and exports.",
    });
  }

  if (data.realEconomy.wageGrowth != null) {
    reasons.push({
      label: "Wage growth",
      delta: data.realEconomy.wageGrowth,
      detail: "Annual household wage trend feeding consumer spending.",
    });
  }

  if (data.pulse.inflation.value != null) {
    const inflationGap = data.pulse.inflation.value - data.pulse.inflation.target;
    if (Math.abs(inflationGap) >= 0.5) {
      reasons.push({
        label: inflationGap > 0 ? "Above-target inflation" : "Below-target inflation",
        delta: -inflationGap,
        detail: `Consumer prices are at ${data.pulse.inflation.value.toFixed(1)}% vs a ${data.pulse.inflation.target.toFixed(1)}% target.`,
      });
    }
  }

  if (data.pulse.primeRate.value != null) {
    const rateStance = data.pulse.primeRate.neutral - data.pulse.primeRate.value;
    if (Math.abs(rateStance) >= 0.25) {
      reasons.push({
        label: rateStance > 0 ? "Stimulative borrowing rates" : "Tight borrowing rates",
        delta: rateStance,
        detail: `Central bank rate is ${data.pulse.primeRate.value.toFixed(1)}% vs a ${data.pulse.primeRate.neutral.toFixed(1)}% neutral rate.`,
      });
    }
  }

  return reasons;
}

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
  const economyDrivers = data ? buildEconomyDrivers(data) : [];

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

            {data.pulse.gdpGrowth.value != null && economyDrivers.length > 0 && (
              <WhyThisMoved
                title="Why the economy moved"
                summary={outlook?.reasoning ?? "Key drivers behind current national GDP growth."}
                totalDelta={data.pulse.gdpGrowth.value}
                unit="%"
                reasons={economyDrivers}
              />
            )}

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
                    <DenseSection
                      title="State ownership concentration"
                      help="This is the share of corporate revenue earned by state-owned companies. The sector tiles show the corporate-owned share of each market, which is a different measure."
                    >
                      <KVList>
                        <KVRow
                          label="State-owned corporate revenue"
                          lead
                          value={`${Math.round(data.stateOwnership.concentration)}%`}
                          hint={data.stateOwnership.status.label}
                          accent={
                            data.stateOwnership.status.tier === "high"
                              ? "error"
                              : data.stateOwnership.status.tier === "elevated"
                                ? "warning"
                                : undefined
                          }
                        />
                      </KVList>
                      <p className="mt-2 text-body-sm leading-snug text-muted">
                        {data.stateOwnership.status.note}
                      </p>
                    </DenseSection>
                  </div>
                )}
              </div>
              <div className="rounded-xl border border-card-border bg-card px-5 py-4 lg:col-span-7">
                <DenseSection
                  title="Sector mix"
                  meta={`national · aggregated across ${regionLabelPlural.toLowerCase()}`}
                  help="Each tile shows the daily national market size and corporate-owned share. Select a tile to open its largest regional market."
                >
                  <div className="mt-2">
                    <NationalSectorBoard
                      countryId={countryId}
                      sectorMix={data.sectorMix}
                      formatMarket={(v) => formatAmountChipIn(v, homeCurrency)}
                    />
                  </div>
                </DenseSection>
              </div>
            </div>

            <NationalHistoryPanel countryId={countryId} />
          </>
        )}
      </div>
    </div>
  );
}
