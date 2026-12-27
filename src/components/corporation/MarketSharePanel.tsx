"use client";

import { useEffect, useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import type {
  CommodityHistoryBasisChange,
  CommodityHistoryCountryScope,
  CommodityHistoryResponse,
  CommodityHistorySeries,
} from "@/lib/corporations/types";
import { DenseSection, Segmented, TableScroll, Td, Th } from "./dense/DenseKit";
import { DenseLineChart, type LineSeries } from "./dense/DenseLineChart";

type ChartMode = "share" | "output" | "stockpile";
type SupplyPool = "companies" | "all";

const MODE_LABELS: Record<ChartMode, string> = {
  share: "Share %",
  output: "Output",
  stockpile: "Stockpile",
};

function fmtUnits(n: number): string {
  const abs = Math.abs(n);
  const decimals = abs > 0 && abs < 10 ? 1 : 0;
  return n.toLocaleString("en-US", { maximumFractionDigits: decimals });
}

function formatSharePercent(pct: number): string {
  if (pct > 0 && pct < 0.01) return "<0.01%";
  if (pct > 0 && pct < 1) return `${pct.toFixed(2)}%`;
  return `${pct.toFixed(1)}%`;
}

/**
 * Charts > Market share: time series of this corporation's share of commodity
 * output globally or in a country, against corporate producers or total supply.
 */
export function MarketSharePanel({
  corpId,
  modViewEnabled = false,
}: {
  corpId: string;
  modViewEnabled?: boolean;
}) {
  const countryName = useCountryDisplayName();
  const [scopeChoice, setScopeChoice] = useState<string>("auto");
  const [supplyPool, setSupplyPool] = useState<SupplyPool>("companies");
  const [activeCommodity, setActiveCommodity] = useState<string | null>(null);
  const [chartMode, setChartMode] = useState<ChartMode>("share");

  const requestKey = `${corpId}|${modViewEnabled ? "mod" : "player"}|${scopeChoice}`;
  const [loaded, setLoaded] = useState<{
    key: string;
    corpKey: string;
    data: CommodityHistoryResponse | null;
    countries: CommodityHistoryCountryScope[];
    homeCountryId: CountryId | null;
  } | null>(null);

  const corpKey = `${corpId}|${modViewEnabled ? "mod" : "player"}`;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      let nextData: CommodityHistoryResponse | null = null;
      try {
        const params = new URLSearchParams();
        if (modViewEnabled) params.set("modView", "1");
        params.set("scope", scopeChoice);
        const res = await fetch(
          `/api/corporations/${corpId}/commodity-history?${params.toString()}`
        );
        if (res.ok) {
          nextData = (await res.json()) as CommodityHistoryResponse;
        }
      } catch {
        // render empty state
      }
      if (!cancelled) {
        const nextSeries = nextData?.series ?? [];
        setLoaded((prev) => {
          const sameCorp = prev?.corpKey === corpKey;
          const countries = nextData?.availableCountries ?? (sameCorp ? prev.countries : []);
          const homeCountryId = nextData?.homeCountryId ?? (sameCorp ? prev.homeCountryId : null);
          return {
            key: requestKey,
            corpKey,
            data: nextData,
            countries,
            homeCountryId,
          };
        });
        setActiveCommodity((prev) => {
          if (prev && nextSeries.some((s) => s.commodity === prev)) return prev;
          return nextSeries[0]?.commodity ?? null;
        });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [corpId, corpKey, modViewEnabled, requestKey, scopeChoice]);

  const initialLoading = loaded === null || loaded.corpKey !== corpKey;
  const switchingScope = !initialLoading && loaded.key !== requestKey;
  const data = loaded?.corpKey === corpKey ? loaded.data : null;
  const series: CommodityHistorySeries[] = useMemo(() => data?.series ?? [], [data]);
  const basisChange: CommodityHistoryBasisChange | null = data?.basisChange ?? null;
  const scopeCountries = loaded?.corpKey === corpKey ? loaded.countries : [];
  const homeCountryId = loaded?.corpKey === corpKey ? loaded.homeCountryId : null;
  const selectedScope =
    scopeChoice === "auto" ? (data?.scope ?? homeCountryId ?? "global") : scopeChoice;

  const selectedCommodity =
    activeCommodity && series.some((s) => s.commodity === activeCommodity)
      ? activeCommodity
      : (series[0]?.commodity ?? null);

  const active = useMemo(
    () => series.find((s) => s.commodity === selectedCommodity) ?? null,
    [series, selectedCommodity]
  );

  if (initialLoading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  const anyCorporateShare = series.some((s) =>
    s.points.some((p) => p.corporateSharePercent != null)
  );
  const points = active?.points ?? [];
  const hasCorporateShare = points.some((p) => p.corporateSharePercent != null);
  const effectivePool: SupplyPool =
    supplyPool === "companies" && (hasCorporateShare || anyCorporateShare) ? "companies" : "all";

  const hasShare =
    effectivePool === "companies" ? hasCorporateShare : points.some((p) => p.sharePercent != null);
  const hasStock = points.some((p) => p.stockUnits != null);
  const modes = (
    [
      ["share", hasShare],
      ["output", true],
      ["stockpile", hasStock],
    ] as const
  )
    .filter(([, enabled]) => enabled)
    .map(([m]) => ({ value: m as ChartMode, label: MODE_LABELS[m] }));
  const mode: ChartMode = modes.some((m) => m.value === chartMode) ? chartMode : "output";

  const scopeTitle =
    selectedScope === "global" ? "Global" : countryName(selectedScope as CountryId);

  const filterBar = (series.length > 0 || scopeCountries.length > 0) && (
    <div className="flex flex-wrap items-center gap-2 pb-2 pt-1.5">
      {series.length > 0 && (
        <label className="flex min-w-0 items-center gap-1.5 text-body-sm text-muted">
          <span>Commodity</span>
          <select
            aria-label="Commodity"
            value={selectedCommodity ?? ""}
            onChange={(e) => setActiveCommodity(e.target.value)}
            className="h-8 max-w-48 rounded-md border border-card-border bg-background px-2 text-body-sm font-medium text-foreground"
          >
            {series.map((s) => (
              <option key={s.commodity} value={s.commodity}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {scopeCountries.length > 0 && (
        <label className="flex min-w-0 items-center gap-1.5 text-body-sm text-muted">
          <span>Market</span>
          <select
            aria-label="Market scope"
            value={selectedScope}
            onChange={(e) => setScopeChoice(e.target.value)}
            className="h-8 max-w-52 rounded-md border border-card-border bg-background px-2 text-body-sm font-medium text-foreground"
          >
            <option value="global">Global</option>
            {scopeCountries.map((c) => (
              <option key={c.countryId} value={c.countryId}>
                {c.isHome ? `Home: ${countryName(c.countryId)}` : countryName(c.countryId)}
              </option>
            ))}
          </select>
        </label>
      )}
      {anyCorporateShare && mode !== "stockpile" && (
        <Segmented
          ariaLabel="Supply basis"
          options={[
            {
              value: "companies" as SupplyPool,
              label: "Companies",
              title: "Compare your output against corporate producers (player and NPP companies)",
            },
            {
              value: "all" as SupplyPool,
              label: "Total supply",
              title: "Compare your output against all supply, including background economy",
            },
          ]}
          value={effectivePool}
          onChange={setSupplyPool}
        />
      )}
      {switchingScope && <span className="text-body-sm text-muted">Updating...</span>}
    </div>
  );

  if (series.length === 0) {
    return (
      <DenseSection title="Market share">
        {filterBar}
        <p className="py-2 text-body-sm text-muted">
          {selectedScope !== "global" && scopeCountries.length > 0
            ? `No historical output recorded in ${scopeTitle}. Choose Global or another country under Market above.`
            : "No historical output data yet. Your share of commodity supply will appear here after a few turns of activity. Check the Commodities tab for current flows."}
        </p>
      </DenseSection>
    );
  }

  // When viewing Companies-only share/output, restrict the chart to turns that
  // have corporate supply attribution when at least two exist so unattributed
  // history does not plot a misleading flat zero line.
  const attributedPoints =
    effectivePool === "companies" && mode !== "stockpile"
      ? points.filter((p) =>
          mode === "share" ? p.corporateSharePercent != null : p.corporateSupplyUnits != null
        )
      : points;
  const chartPoints = attributedPoints.length >= 2 ? attributedPoints : points;
  const omittedEarlierForCompanies =
    effectivePool === "companies" &&
    mode !== "stockpile" &&
    attributedPoints.length >= 2 &&
    attributedPoints.length < points.length;

  const getShareValue = (p: (typeof chartPoints)[number]) =>
    effectivePool === "companies" ? (p.corporateSharePercent ?? 0) : (p.sharePercent ?? 0);
  const getSupplyValue = (p: (typeof chartPoints)[number]) =>
    effectivePool === "companies" ? (p.corporateSupplyUnits ?? 0) : (p.globalSupplyUnits ?? 0);

  const getPrimary = (p: (typeof chartPoints)[number]) => {
    if (mode === "share") return getShareValue(p);
    if (mode === "stockpile") return p.stockUnits ?? 0;
    return p.outputUnits;
  };
  const unit = active ? ` ${active.unit}` : "";
  const formatVal = (v: number) =>
    mode === "share" ? formatSharePercent(v) : `${fmtUnits(v)}${unit}`;

  const supplyLineLabel =
    effectivePool === "companies"
      ? `${scopeTitle} corporate supply per turn`
      : `${scopeTitle} supply per turn`;

  const lines: LineSeries[] = [
    {
      label:
        mode === "share"
          ? "Your share"
          : mode === "stockpile"
            ? "Global stockpile"
            : "Your output per turn",
      values: chartPoints.map(getPrimary),
      tone: "text-foreground",
    },
  ];
  if (mode === "output") {
    lines.push({
      label: supplyLineLabel,
      values: chartPoints.map(getSupplyValue),
      tone: "text-muted",
      dashed: true,
    });
  }

  // Shares are often fractions of a percent; whole-percent ticks would repeat.
  const shareSpan = Math.max(...lines[0].values, 0) - Math.min(...lines[0].values, 0);
  const shareTickDecimals = shareSpan < 1 ? 2 : shareSpan < 10 ? 1 : 0;

  const basisPointIndex = basisChange
    ? chartPoints.findIndex((point) => point.turn >= basisChange.turn)
    : -1;
  const hasEstimatedCountrySplit = chartPoints.some((p) => p.outputEstimated);
  const supplyHeaderLabel =
    effectivePool === "companies"
      ? `${scopeTitle} corporate supply per turn`
      : `${scopeTitle} supply per turn`;

  return (
    <DenseSection
      title="Market share"
      meta={active ? `${active.label}, ${scopeTitle}` : undefined}
      actions={
        <Segmented
          ariaLabel="Market share measure"
          options={modes}
          value={mode}
          onChange={setChartMode}
        />
      }
    >
      {filterBar}
      <p className="py-1 text-body-sm text-muted">
        {mode === "stockpile"
          ? "Global shadow inventory from the market ledger over time, by physical units."
          : effectivePool === "companies"
            ? `Your corporation's share of ${scopeTitle === "Global" ? "global" : scopeTitle} corporate commodity output over time (player and NPP companies, excluding background economy), by physical units offered per turn.`
            : `Your corporation's share of ${scopeTitle === "Global" ? "global" : scopeTitle} commodity supply over time (including background economy), by physical units produced per turn.`}
      </p>

      {basisChange && (
        <p className="py-1 text-body-sm text-foreground">
          <span className="font-semibold text-warning">
            Reporting basis changed at turn {basisChange.turn}.
          </span>{" "}
          {basisChange.to === "market-receipts-per-turn-v1"
            ? "Earlier points were model estimates on their own scale, so they show no share. From this turn onward, output is what you offered on the market, per turn, the same unit as market supply."
            : "Earlier points estimated output from revenue. From this turn onward, the chart uses measured plant output."}{" "}
          A step at this marker is a reporting correction, not production disappearing.
        </p>
      )}

      {omittedEarlierForCompanies && (
        <p className="py-1 text-body-sm text-muted">
          Corporate producer split starts at turn {chartPoints[0]?.turn}. Switch to Total supply
          above to inspect earlier turns.
        </p>
      )}

      {hasEstimatedCountrySplit && selectedScope !== "global" && (
        <p className="py-1 text-body-sm text-muted">
          Earlier turns with multi-country operations split company output across countries by
          sector revenue.
        </p>
      )}

      <div className="pb-3 pt-1">
        {active && chartPoints.length >= 2 ? (
          <DenseLineChart
            turns={chartPoints.map((p) => p.turn)}
            series={lines}
            formatTick={(v) =>
              mode === "share" ? `${v.toFixed(shareTickDecimals)}%` : fmtUnits(v)
            }
            marker={basisPointIndex > 0 ? { index: basisPointIndex, label: "Basis changed" } : null}
            ariaLabel={`${active.label} ${MODE_LABELS[mode]} by turn`}
            tooltip={(i) => {
              const p = chartPoints[i];
              const denom = getSupplyValue(p);
              const hasDenom =
                effectivePool === "companies"
                  ? p.corporateSupplyUnits != null
                  : p.globalSupplyUnits != null;
              return (
                <table className="border-collapse">
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.label}>
                        <td className={`pr-3 ${l.tone}`}>{l.label}</td>
                        <td className="text-right font-mono tabular-nums text-foreground">
                          {formatVal(l.values[i])}
                        </td>
                      </tr>
                    ))}
                    {mode === "share" && p.outputUnits > 0 && (
                      <tr className="text-muted">
                        <td className="pr-3">Output</td>
                        <td className="text-right font-mono tabular-nums">
                          {fmtUnits(p.outputUnits)} of {hasDenom ? fmtUnits(denom) : "?"}
                          {unit}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              );
            }}
          />
        ) : (
          <p className="py-2 text-body-sm text-muted">
            Need at least two turns of data for {active?.label ?? "this commodity"}.
          </p>
        )}
      </div>
      <TableScroll>
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <Th>Commodity</Th>
              <Th align="right">Share</Th>
              <Th align="right">Your output per turn</Th>
              <Th align="right">{supplyHeaderLabel}</Th>
            </tr>
          </thead>
          <tbody>
            {series.map((s) => {
              const selected = s.commodity === selectedCommodity;
              const last = s.points[s.points.length - 1];
              const rowShare =
                effectivePool === "companies" ? last?.corporateSharePercent : last?.sharePercent;
              const rowSupply =
                effectivePool === "companies"
                  ? last?.corporateSupplyUnits
                  : last?.globalSupplyUnits;
              return (
                <tr key={s.commodity} className={selected ? "bg-card-elevated" : undefined}>
                  <Td numeric={false}>
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setActiveCommodity(s.commodity)}
                      className={`text-left text-foreground hover:underline ${selected ? "font-semibold" : ""}`}
                    >
                      {s.label}
                    </button>
                  </Td>
                  <Td align="right">{rowShare != null ? formatSharePercent(rowShare) : ""}</Td>
                  <Td align="right">{last ? `${fmtUnits(last.outputUnits)} ${s.unit}` : ""}</Td>
                  <Td align="right">
                    {rowSupply != null ? `${fmtUnits(rowSupply)} ${s.unit}` : ""}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableScroll>
    </DenseSection>
  );
}
