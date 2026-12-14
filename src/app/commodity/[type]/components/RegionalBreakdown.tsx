"use client";

import { useState } from "react";

import { CountryFlag } from "@/components/CountryFlag";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatUnits } from "../lib/helpers";
import { roundFreightBalance } from "@/lib/logistics/rules/stateFreightView";
import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import {
  formatCommodityPrice,
  getCommodityDisplayCurrency,
} from "@/lib/commodity-map/commodityPriceDisplay";
import { useCountryDisplayName, useEnabledCountries } from "@/contexts/RegisteredCountriesContext";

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
  reconcileFreight?: boolean;
  /** National totals; countries with no regions on the map are listed from these. */
  nationalSupply?: Record<string, number>;
  nationalDemand?: Record<string, number>;
  /** Each country's market total (its funded book), so the regions add up to it. */
  countryTotals?: Record<string, { supply: number; demand: number }>;
  nationalPrices?: Record<string, number>;
  /** Override player-enabled countries (defaults to runtime RegisteredCountriesContext). */
  enabledCountries?: readonly string[];
  governmentPurchases?: {
    turn: number;
    byState: Record<string, number>;
    unlocated: number;
    otherRegional: number;
  } | null;
  showGovernmentPurchases?: boolean;
  worldView?: boolean;
}

interface CountryGroup {
  country: string;
  ids: string[];
  supply: number;
  demand: number;
  volume: number;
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
  reconcileFreight = false,
  nationalSupply = {},
  nationalDemand = {},
  nationalPrices = {},
  countryTotals,
  enabledCountries,
  governmentPurchases,
  showGovernmentPurchases = false,
  worldView = true,
}: RegionalBreakdownProps) {
  const resolveCountryName = useCountryDisplayName();
  const contextEnabled = useEnabledCountries();
  const enabledSet = new Set<string>(enabledCountries ?? contextEnabled);
  const [isOpen, setIsOpen] = useState(true);
  // Tracks expanded "Show all N regions" lists for active countries and open econ-only countries.
  const [expandedRegions, setExpandedRegions] = useState<Record<string, boolean>>({});
  // Tracks which individual economy-only countries have been toggled open.
  const [openEconCountries, setOpenEconCountries] = useState<Record<string, boolean>>({});

  const stateIds = Object.keys(stateCountryMap);
  const byCountry = new Map<string, string[]>();
  for (const stateId of stateIds) {
    const country = stateCountryMap[stateId];
    const list = byCountry.get(country) ?? [];
    list.push(stateId);
    byCountry.set(country, list);
  }

  const volume = (id: string) => (stateSupply[id] ?? 0) + (stateDemand[id] ?? 0);
  const allCountries = new Set<string>([
    ...byCountry.keys(),
    ...Object.keys(nationalSupply),
    ...Object.keys(nationalDemand),
  ]);

  const activeGroups: CountryGroup[] = [];
  const econGroups: CountryGroup[] = [];

  for (const country of allCountries) {
    const ids = (byCountry.get(country) ?? []).sort((a, b) => volume(b) - volume(a));
    const regionSupply = ids.reduce((sum, id) => sum + (stateSupply[id] ?? 0), 0);
    const regionDemand = ids.reduce((sum, id) => sum + (stateDemand[id] ?? 0), 0);
    const supply = countryTotals?.[country]?.supply ?? nationalSupply[country] ?? regionSupply;
    const demand = countryTotals?.[country]?.demand ?? nationalDemand[country] ?? regionDemand;
    const totalVol = supply + demand;
    if (ids.length === 0 && !(totalVol > 0)) continue;

    const entry: CountryGroup = { country, ids, supply, demand, volume: totalVol };
    // In single-country drilldown show the selected country expanded; in world view
    // keep player-enabled countries with regions expanded and collapse economy-only countries.
    const isActive = (!worldView && ids.length > 0) || (enabledSet.has(country) && ids.length > 0);
    if (isActive) activeGroups.push(entry);
    else econGroups.push(entry);
  }

  activeGroups.sort((a, b) => b.volume - a.volume);
  econGroups.sort((a, b) => b.volume - a.volume);

  const balanceCells = (supply: number, demand: number, rounded = false) => {
    const displayed =
      reconcileFreight && !rounded
        ? roundFreightBalance(supply, demand)
        : { supply, demand, balance: supply - demand };
    const balance = reconcileFreight ? Number(displayed.balance.toFixed(3)) : displayed.balance;
    const format = (value: number) =>
      reconcileFreight
        ? `${value.toLocaleString(undefined, { maximumFractionDigits: 3 })} ${unit}`
        : formatUnits(value, unit);
    const total = supply + demand;
    const supplyPct = total > 0 ? (supply / total) * 100 : 50;
    return (
      <>
        <td className="py-1.5 text-right tabular-nums text-success">{format(displayed.supply)}</td>
        <td className="py-1.5 text-right tabular-nums text-error">{format(displayed.demand)}</td>
        <td
          className={`py-1.5 text-right font-medium tabular-nums ${
            balance > 0 ? "text-success" : balance < 0 ? "text-error" : "text-muted"
          }`}
        >
          {balance > 0 ? "+" : ""}
          {format(balance)}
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

  const renderRegionRows = (group: CountryGroup, indented: boolean) => {
    const { country, ids } = group;
    const currencyCode = getCommodityDisplayCurrency(country as CountryId);
    const isExpanded = expandedRegions[country] ?? false;
    const visible = isExpanded ? ids : ids.slice(0, REGION_PREVIEW_ROWS);
    const hidden = ids.length - visible.length;

    return (
      <>
        {visible.map((stateId) => {
          const supply = stateSupply[stateId] ?? 0;
          const demand = stateDemand[stateId] ?? 0;
          const name = getStateDisplayName(country as CountryId, stateId);
          return (
            <tr
              key={stateId}
              className={`border-b border-card-border/30 ${indented ? "bg-card-elevated/35" : ""}`}
            >
              <td
                className={`max-w-[12rem] truncate py-1.5 pr-3 font-medium text-foreground ${indented ? "pl-7 text-muted" : ""}`}
                title={name}
              >
                {name}
                {showGovernmentPurchases && governmentPurchases && (
                  <span className="block text-body-sm text-muted">
                    Government bought {formatUnits(governmentPurchases.byState[stateId] ?? 0, unit)}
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
              {balanceCells(supply, demand)}
            </tr>
          );
        })}
        {regionFooterRows({
          ids,
          visible,
          stateSupply,
          stateDemand,
          total: reconcileFreight ? group : countryTotals?.[country],
          reconcileFreight,
        })
          // For collapsed-then-opened econ countries, the header row already shows the country total.
          .filter((row) => !(indented && row.key === "total"))
          .map((row) => (
            <tr
              key={row.key}
              className={`border-b border-card-border/30 ${
                row.key === "total" ? "font-semibold" : "text-muted"
              } ${indented ? "bg-card-elevated/35" : ""}`}
            >
              <td
                className={`py-1.5 pr-3 ${indented ? "pl-7" : ""}`}
                title={
                  row.key === "countryWide"
                    ? "Difference between regional rows and country total (includes national-level orders and market basis differences)."
                    : undefined
                }
              >
                {row.label}
              </td>
              <td />
              {balanceCells(row.supply, row.demand, reconcileFreight)}
            </tr>
          ))}
        {(hidden > 0 || isExpanded) && ids.length > REGION_PREVIEW_ROWS && (
          <tr className={indented ? "bg-card-elevated/35" : ""}>
            <td colSpan={6} className={`pt-1.5 pb-1 ${indented ? "pl-7" : ""}`}>
              <button
                type="button"
                onClick={() => setExpandedRegions((prev) => ({ ...prev, [country]: !isExpanded }))}
                className="text-body-sm font-medium text-primary hover:underline"
              >
                {isExpanded ? "Show fewer" : `Show all ${ids.length} regions`}
              </button>
            </td>
          </tr>
        )}
      </>
    );
  };

  const badgeText =
    worldView && econGroups.length > 0
      ? `${activeGroups.length} active · ${econGroups.length} other`
      : `${stateIds.length} regions`;

  return (
    <div className="mb-6 overflow-hidden rounded-xl border border-card-border bg-card">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex w-full items-center justify-between px-6 py-4 transition-colors hover:bg-card-elevated/50"
      >
        <div className="flex items-center gap-2">
          <h2 className="text-heading font-bold text-foreground">Regional breakdown</h2>
          <span className="rounded-full bg-card-elevated px-2 py-0.5 text-body-sm text-muted">
            {badgeText}
          </span>
        </div>
        <svg
          className={`h-5 w-5 text-muted transition-transform duration-200 ${isOpen ? "rotate-180" : ""}`}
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
                  per turn).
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
                <th className="relative w-[18%] py-2 pl-4 font-semibold">
                  <span className="sr-only">Supply share</span>
                </th>
              </tr>
            </thead>
            {activeGroups.map((group) => (
              <tbody key={group.country}>
                <tr>
                  <td colSpan={6} className="pb-1 pt-4">
                    <span className="flex items-center gap-1.5 text-body-sm font-bold uppercase tracking-wider text-muted-foreground">
                      <CountryFlag country={group.country as CountryId} size="sm" />
                      {resolveCountryName(group.country as CountryId)}
                      <span className="font-normal normal-case tracking-normal text-muted">
                        {group.ids.length} regions
                      </span>
                    </span>
                  </td>
                </tr>
                {renderRegionRows(group, false)}
              </tbody>
            ))}
            {econGroups.length > 0 && (
              <tbody>
                <tr className="border-b border-card-border">
                  <td colSpan={6} className="pb-1.5 pt-5">
                    <span className="flex items-center gap-2 text-body-sm font-bold uppercase tracking-wider text-muted">
                      Other countries ({econGroups.length})
                      <span className="font-normal normal-case tracking-normal">
                        click a country to view regions
                      </span>
                    </span>
                  </td>
                </tr>
                {econGroups.map((group) => {
                  const { country, ids } = group;
                  const hasRegions = ids.length > 0;
                  const isCountryOpen = openEconCountries[country] ?? false;
                  const price =
                    nationalPrices[country] ??
                    (ids[0] != null ? statePrices[ids[0]] : undefined) ??
                    globalPrice;
                  const countryName = resolveCountryName(country as CountryId);

                  return (
                    <EconCountryRows
                      key={country}
                      country={country}
                      countryName={countryName}
                      regionCount={ids.length}
                      hasRegions={hasRegions}
                      isOpen={isCountryOpen}
                      onToggle={() =>
                        setOpenEconCountries((prev) => ({ ...prev, [country]: !isCountryOpen }))
                      }
                      priceCell={formatCommodityPrice(
                        price,
                        getCommodityDisplayCurrency(country as CountryId),
                        forexEnabled,
                        exchangeRates
                      )}
                      balanceCells={balanceCells(group.supply, group.demand)}
                    >
                      {hasRegions && isCountryOpen ? renderRegionRows(group, true) : null}
                    </EconCountryRows>
                  );
                })}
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

function EconCountryRows({
  country,
  countryName,
  regionCount,
  hasRegions,
  isOpen,
  onToggle,
  priceCell,
  balanceCells,
  children,
}: {
  country: string;
  countryName: string;
  regionCount: number;
  hasRegions: boolean;
  isOpen: boolean;
  onToggle: () => void;
  priceCell: string;
  balanceCells: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <>
      <tr className="border-b border-card-border/40 hover:bg-card-elevated/40">
        <td className="max-w-[14rem] py-2 pr-3 font-medium text-foreground">
          {hasRegions ? (
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={onToggle}
              className="flex w-full items-center gap-1.5 text-left"
            >
              <span
                className={`inline-block w-3.5 text-body-sm ${isOpen ? "text-primary" : "text-muted"}`}
                aria-hidden
              >
                {isOpen ? "▾" : "▸"}
              </span>
              <CountryFlag country={country as CountryId} size="sm" />
              <span className="truncate">{countryName}</span>
              <span className="shrink-0 text-body-sm font-normal text-muted">
                {regionCount} regions
              </span>
            </button>
          ) : (
            <span className="flex items-center gap-1.5 pl-5">
              <CountryFlag country={country as CountryId} size="sm" />
              <span className="truncate">{countryName}</span>
            </span>
          )}
        </td>
        <td className="py-2 text-right font-mono tabular-nums text-foreground">{priceCell}</td>
        {balanceCells}
      </tr>
      {children}
    </>
  );
}

/**
 * Rows under a country's listed regions so the column adds up to the
 * country's market total: hidden regions, national-level difference, then total.
 */
export function regionFooterRows(input: {
  ids: readonly string[];
  visible: readonly string[];
  stateSupply: Readonly<Record<string, number>>;
  stateDemand: Readonly<Record<string, number>>;
  total?: { supply: number; demand: number };
  reconcileFreight?: boolean;
}): { key: string; label: string; supply: number; demand: number }[] {
  const shown = new Set(input.visible);
  const hidden = input.ids.filter((id) => !shown.has(id));
  const sumOf = (ids: readonly string[], round: boolean) => {
    const totals = { supply: 0, demand: 0 };
    for (const id of ids) {
      const supply = input.stateSupply[id] ?? 0;
      const demand = input.stateDemand[id] ?? 0;
      const row = round ? roundFreightBalance(supply, demand) : { supply, demand };
      totals.supply += row.supply;
      totals.demand += row.demand;
    }
    return totals;
  };
  const rounded = input.reconcileFreight === true;
  const rows: { key: string; label: string; supply: number; demand: number }[] = [];
  if (hidden.length > 0)
    rows.push({
      key: "hidden",
      label: `${hidden.length} more regions`,
      ...sumOf(hidden, rounded),
    });
  if (!input.total) return rows;

  const total = rounded ? roundFreightBalance(input.total.supply, input.total.demand) : input.total;
  const regional = sumOf(input.ids, rounded);
  const wideSupply = rounded
    ? Number((total.supply - regional.supply).toFixed(3))
    : total.supply - regional.supply;
  const wideDemand = rounded
    ? Number((total.demand - regional.demand).toFixed(3))
    : total.demand - regional.demand;
  const tolerance = rounded ? 0 : 0.005;
  if (Math.abs(wideSupply) > tolerance || Math.abs(wideDemand) > tolerance) {
    const raw = rounded ? sumOf(input.ids, false) : regional;
    const roundingOnly =
      rounded &&
      Math.abs(input.total.supply - raw.supply) <= 0.005 &&
      Math.abs(input.total.demand - raw.demand) <= 0.005;
    rows.push({
      key: "countryWide",
      label: roundingOnly ? "Rounding adjustment" : "Other national volume",
      supply: wideSupply,
      demand: wideDemand,
    });
  }
  rows.push({ key: "total", label: "Country total", supply: total.supply, demand: total.demand });
  return rows;
}
