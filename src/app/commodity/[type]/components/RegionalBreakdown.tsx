"use client";

import { useState } from "react";

import { CountryFlag } from "@/components/CountryFlag";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatUnits } from "../lib/helpers";
import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import {
  formatCommodityPrice,
  getCommodityDisplayCurrency,
} from "@/lib/commodity-map/commodityPriceDisplay";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";

/** Regions shown per country before the list folds. */
const REGION_PREVIEW_ROWS = 8;

interface RegionalBreakdownProps {
  stateSupply: Record<string, number>;
  stateDemand: Record<string, number>;
  statePrices: Record<string, number>;
  stateCountryMap: Record<string, string>;
  globalPrice: number;
  forexEnabled: boolean | null;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
  unit: string;
  /** National totals; countries with no regions on the map are listed from these. */
  nationalSupply?: Record<string, number>;
  nationalDemand?: Record<string, number>;
  /** Each country's market total (its funded book), so the regions add up to it. */
  countryTotals?: Record<string, { supply: number; demand: number }>;
  nationalPrices?: Record<string, number>;
  governmentPurchases?: {
    turn: number;
    byState: Record<string, number>;
    unlocated: number;
    otherRegional: number;
  } | null;
  showGovernmentPurchases?: boolean;
  worldView?: boolean;
}

export default function RegionalBreakdown({
  stateSupply,
  stateDemand,
  statePrices,
  stateCountryMap,
  globalPrice,
  forexEnabled,
  exchangeRates,
  unit,
  nationalSupply = {},
  nationalDemand = {},
  nationalPrices = {},
  countryTotals,
  governmentPurchases,
  showGovernmentPurchases = false,
  worldView = true,
}: RegionalBreakdownProps) {
  const resolveCountryName = useCountryDisplayName();
  const [isOpen, setIsOpen] = useState(true);

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const stateIds = Object.keys(stateCountryMap);
  const byCountry = new Map<string, string[]>();
  for (const stateId of stateIds) {
    const country = stateCountryMap[stateId];
    const list = byCountry.get(country) ?? [];
    list.push(stateId);
    byCountry.set(country, list);
  }
  // Largest market first, and the biggest regions first inside each one.
  const volume = (id: string) => (stateSupply[id] ?? 0) + (stateDemand[id] ?? 0);
  const groups = [...byCountry.entries()]
    .map(([country, ids]) => ({
      country,
      ids: ids.sort((a, b) => volume(b) - volume(a)),
      total: ids.reduce((sum, id) => sum + volume(id), 0),
    }))
    .sort((a, b) => b.total - a.total);
  // Countries with no regions on the map (economy-only countries, and plant
  // countries without regional data) get one row each from the national totals.
  const nationalVolume = (c: string) => (nationalSupply[c] ?? 0) + (nationalDemand[c] ?? 0);
  const economyOnly = [...new Set([...Object.keys(nationalSupply), ...Object.keys(nationalDemand)])]
    .filter((c) => !byCountry.has(c) && nationalVolume(c) > 0)
    .sort((a, b) => nationalVolume(b) - nationalVolume(a));
  const economyOnlyExpanded = expanded["__economyOnly"] ?? false;
  const economyOnlyVisible = economyOnlyExpanded
    ? economyOnly
    : economyOnly.slice(0, REGION_PREVIEW_ROWS);

  const balanceCells = (supply: number, demand: number) => {
    const balance = supply - demand;
    const total = supply + demand;
    const supplyPct = total > 0 ? (supply / total) * 100 : 50;
    return (
      <>
        <td className="py-1.5 text-right tabular-nums text-success">{formatUnits(supply, unit)}</td>
        <td className="py-1.5 text-right tabular-nums text-error">{formatUnits(demand, unit)}</td>
        <td
          className={`py-1.5 text-right tabular-nums font-medium ${
            balance > 0 ? "text-success" : balance < 0 ? "text-error" : "text-muted"
          }`}
        >
          {balance > 0 ? "+" : ""}
          {formatUnits(balance, unit)}
        </td>
        <td className="py-1.5 pl-4">
          {total > 0 && (
            <div
              className="flex h-1.5 w-full overflow-hidden rounded-full bg-card-elevated"
              title={`${Math.round(supplyPct)}% of local volume is supply`}
            >
              <div className="h-full bg-success/60" style={{ width: `${supplyPct}%` }} />
              <div className="h-full flex-1 bg-error/60" />
            </div>
          )}
        </td>
      </>
    );
  };

  return (
    <div className="rounded-xl border border-card-border bg-card mb-6 overflow-hidden">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between px-6 py-4 hover:bg-card-elevated/50 transition-colors"
      >
        <div className="flex items-center gap-2">
          <h2 className="text-heading font-bold text-foreground">Regional breakdown</h2>
          <span className="text-body-sm text-muted px-2 py-0.5 rounded-full bg-card-elevated">
            {stateIds.length} regions
            {economyOnly.length > 0 ? ` + ${economyOnly.length} countries` : ""}
          </span>
        </div>
        <svg
          className={`w-5 h-5 text-muted transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`}
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth="2"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {isOpen && (
        <div className="relative overflow-x-auto border-t border-card-border/50 px-6 pb-4">
          {showGovernmentPurchases && (
            <div className="pt-4 text-body-sm text-muted">
              {governmentPurchases ? (
                <>
                  Government purchases by regional market, turn {governmentPurchases.turn} (units
                  per turn). These are settled purchases, separate from modelled demand.
                </>
              ) : (
                <>Government purchases by regional market: unavailable for this turn.</>
              )}
            </div>
          )}
          <table className="w-full min-w-[640px] text-body">
            <thead>
              <tr className="border-b border-card-border text-left text-body-sm font-semibold text-muted">
                <th className="py-2 font-semibold">Region</th>
                <th className="py-2 text-right font-semibold">Price</th>
                <th className="py-2 text-right font-semibold">Supply</th>
                <th className="py-2 text-right font-semibold">Demand</th>
                <th className="py-2 text-right font-semibold">Balance</th>
                <th className="w-[18%] py-2 pl-4 font-semibold">
                  <span className="sr-only">Supply share</span>
                </th>
              </tr>
            </thead>
            {groups.map(({ country, ids }) => {
              const currencyCode = getCommodityDisplayCurrency(country as CountryId);
              const isExpanded = expanded[country] ?? false;
              const visible = isExpanded ? ids : ids.slice(0, REGION_PREVIEW_ROWS);
              const hidden = ids.length - visible.length;

              return (
                <tbody key={country}>
                  <tr>
                    <td colSpan={6} className="pb-1 pt-4">
                      <span className="flex items-center gap-1.5 text-body-sm font-bold uppercase tracking-wider text-muted-foreground">
                        <CountryFlag country={country as CountryId} size="sm" />
                        {resolveCountryName(country as CountryId)}
                        <span className="font-normal normal-case tracking-normal text-muted">
                          {ids.length} regions
                        </span>
                      </span>
                    </td>
                  </tr>
                  {visible.map((stateId) => {
                    const supply = stateSupply[stateId] ?? 0;
                    const demand = stateDemand[stateId] ?? 0;
                    const stateBalance = supply - demand;
                    const stateTotal = supply + demand;
                    const stateSupplyPct = stateTotal > 0 ? (supply / stateTotal) * 100 : 50;
                    const name = getStateDisplayName(country as CountryId, stateId);

                    return (
                      <tr key={stateId} className="border-b border-card-border/30">
                        <td
                          className="max-w-[12rem] truncate py-1.5 pr-3 font-medium text-foreground"
                          title={name}
                        >
                          {name}
                          {showGovernmentPurchases && governmentPurchases && (
                            <span className="block text-body-sm text-muted">
                              Government bought{" "}
                              {formatUnits(governmentPurchases.byState[stateId] ?? 0, unit)}
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums text-foreground">
                          {formatCommodityPrice(
                            statePrices[stateId] ?? globalPrice,
                            currencyCode,
                            forexEnabled,
                            exchangeRates
                          )}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-success">
                          {formatUnits(supply, unit)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-error">
                          {formatUnits(demand, unit)}
                        </td>
                        <td
                          className={`py-1.5 text-right tabular-nums font-medium ${
                            stateBalance > 0
                              ? "text-success"
                              : stateBalance < 0
                                ? "text-error"
                                : "text-muted"
                          }`}
                        >
                          {stateBalance > 0 ? "+" : ""}
                          {formatUnits(stateBalance, unit)}
                        </td>
                        <td className="py-1.5 pl-4">
                          {stateTotal > 0 && (
                            <div
                              className="flex h-1.5 w-full overflow-hidden rounded-full bg-card-elevated"
                              title={`${Math.round(stateSupplyPct)}% of local volume is supply`}
                            >
                              <div
                                className="h-full bg-success/60"
                                style={{ width: `${stateSupplyPct}%` }}
                              />
                              <div className="h-full flex-1 bg-error/60" />
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {regionFooterRows({
                    ids,
                    visible,
                    stateSupply,
                    stateDemand,
                    total: countryTotals?.[country],
                  }).map((row) => (
                    <tr
                      key={row.key}
                      className={`border-b border-card-border/30 ${row.key === "total" ? "font-semibold" : "text-muted"}`}
                    >
                      <td className="py-1.5 pr-3">{row.label}</td>
                      <td />
                      {balanceCells(row.supply, row.demand)}
                    </tr>
                  ))}
                  {(hidden > 0 || isExpanded) && ids.length > REGION_PREVIEW_ROWS && (
                    <tr>
                      <td colSpan={6} className="pt-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setExpanded((prev) => ({ ...prev, [country]: !isExpanded }))
                          }
                          className="text-body-sm font-medium text-primary hover:underline"
                        >
                          {isExpanded ? "Show fewer" : `Show all ${ids.length} regions`}
                        </button>
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })}
            {economyOnly.length > 0 && (
              <tbody>
                <tr>
                  <td colSpan={6} className="pb-1 pt-4">
                    <span className="flex items-center gap-1.5 text-body-sm font-bold uppercase tracking-wider text-muted-foreground">
                      Other countries
                      <span className="font-normal normal-case tracking-normal text-muted">
                        national totals, no regional data
                      </span>
                    </span>
                  </td>
                </tr>
                {economyOnlyVisible.map((country) => (
                  <tr key={country} className="border-b border-card-border/30">
                    <td className="max-w-[12rem] truncate py-1.5 pr-3 font-medium text-foreground">
                      <span className="flex items-center gap-1.5">
                        <CountryFlag country={country as CountryId} size="sm" />
                        {resolveCountryName(country as CountryId)}
                      </span>
                    </td>
                    <td className="py-1.5 text-right font-mono tabular-nums text-foreground">
                      {formatCommodityPrice(
                        nationalPrices[country] ?? globalPrice,
                        getCommodityDisplayCurrency(country as CountryId),
                        forexEnabled,
                        exchangeRates
                      )}
                    </td>
                    {balanceCells(nationalSupply[country] ?? 0, nationalDemand[country] ?? 0)}
                  </tr>
                ))}
                {economyOnly.length > REGION_PREVIEW_ROWS && (
                  <tr>
                    <td colSpan={6} className="pt-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpanded((prev) => ({ ...prev, __economyOnly: !economyOnlyExpanded }))
                        }
                        className="text-body-sm font-medium text-primary hover:underline"
                      >
                        {economyOnlyExpanded
                          ? "Show fewer"
                          : `Show all ${economyOnly.length} countries`}
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            )}
          </table>
          {showGovernmentPurchases &&
            governmentPurchases &&
            worldView &&
            (() => {
              const other = governmentPurchases.otherRegional;
              return (
                <>
                  {governmentPurchases.unlocated > 0 && (
                    <p className="mt-2 text-body-sm text-muted">
                      National or unlocated markets:{" "}
                      {formatUnits(governmentPurchases.unlocated, unit)} bought by government
                    </p>
                  )}
                  {other > 0 && (
                    <p className="mt-2 text-body-sm text-muted">
                      Other regional markets: {formatUnits(other, unit)} bought by government
                    </p>
                  )}
                </>
              );
            })()}
        </div>
      )}
    </div>
  );
}

/**
 * Rows under a country's listed regions so the column adds up to the
 * country's market total: regions not shown yet, the difference from the country total, then the total. The difference can
 * also reflect different market bases, so it is not attributed to a region. Without a total only the hidden regions row.
 */
export function regionFooterRows(input: {
  ids: readonly string[];
  visible: readonly string[];
  stateSupply: Readonly<Record<string, number>>;
  stateDemand: Readonly<Record<string, number>>;
  total?: { supply: number; demand: number };
}): { key: string; label: string; supply: number; demand: number }[] {
  const shown = new Set(input.visible);
  const hidden = input.ids.filter((id) => !shown.has(id));
  const sumOf = (ids: readonly string[], map: Readonly<Record<string, number>>) =>
    ids.reduce((n, id) => n + (map[id] ?? 0), 0);
  const rows: { key: string; label: string; supply: number; demand: number }[] = [];
  if (hidden.length > 0)
    rows.push({
      key: "hidden",
      label: `${hidden.length} more regions`,
      supply: sumOf(hidden, input.stateSupply),
      demand: sumOf(hidden, input.stateDemand),
    });
  if (!input.total) return rows;
  const regionSupply = sumOf(input.ids, input.stateSupply);
  const regionDemand = sumOf(input.ids, input.stateDemand);
  const wideSupply = input.total.supply - regionSupply;
  const wideDemand = input.total.demand - regionDemand;
  if (Math.abs(wideSupply) > 0.005 || Math.abs(wideDemand) > 0.005)
    rows.push({
      key: "countryWide",
      label: "Difference from country total (includes different market bases)",
      supply: wideSupply,
      demand: wideDemand,
    });
  rows.push({ key: "total", label: "Country total", ...input.total });
  return rows;
}
