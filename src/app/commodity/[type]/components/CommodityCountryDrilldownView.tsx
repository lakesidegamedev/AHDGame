"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { CountryFlag } from "@/components/CountryFlag";
import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  formatCommodityPrice,
  getCommodityDisplayCurrency,
} from "@/lib/commodity-map/commodityPriceDisplay";
import CommodityMapModeToggle, { type MapMode } from "./CommodityMapModeToggle";
import CommodityMapLegend from "./CommodityMapLegend";
import { formatUnits } from "../lib/helpers";
import { postImportBalance } from "@/lib/trade/postImportGap";

const CommodityRegionMap = dynamic(() => import("./CommodityRegionMap"), { ssr: false });

interface CommodityCountryDrilldownViewProps {
  countryId: CountryId;
  commodityLabel: string;
  unit: string;
  basePrice: number;
  mode: MapMode;
  onModeChange: (mode: MapMode) => void;
  stateSupply: Record<string, number>;
  stateDemand: Record<string, number>;
  statePrices: Record<string, number>;
  stateCountryMap: Record<string, string>;
  capacityByState?: Record<string, number>;
  /** Imports attributed to each state; empty when imports are unknown. */
  stateImports?: Record<string, number>;
  forexEnabled: boolean | null;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
  onBack: () => void;
}

export default function CommodityCountryDrilldownView({
  countryId,
  commodityLabel,
  unit,
  basePrice,
  mode,
  onModeChange,
  stateSupply,
  stateDemand,
  statePrices,
  stateCountryMap,
  capacityByState,
  stateImports,
  forexEnabled,
  exchangeRates,
  onBack,
}: CommodityCountryDrilldownViewProps) {
  const config = COUNTRY_CLIENT_CONFIGS[countryId];
  const router = useRouter();
  const currencyCode = getCommodityDisplayCurrency(countryId);

  const countryStateIds = Object.keys(stateCountryMap).filter(
    (id) => stateCountryMap[id] === countryId
  );

  // Sort regions by the active mode value (desc)
  const sortedRegions = [...countryStateIds].sort((a, b) => {
    const aVal =
      mode === "price"
        ? (statePrices[a] ?? basePrice)
        : mode === "capacity"
          ? (capacityByState?.[a] ?? 0)
          : mode === "supply"
            ? (stateSupply[a] ?? 0)
            : (stateDemand[a] ?? 0);
    const bVal =
      mode === "price"
        ? (statePrices[b] ?? basePrice)
        : mode === "capacity"
          ? (capacityByState?.[b] ?? 0)
          : mode === "supply"
            ? (stateSupply[b] ?? 0)
            : (stateDemand[b] ?? 0);
    return bVal - aVal;
  });

  return (
    <div className="rounded-xl border border-card-border bg-card shadow-lg overflow-hidden">
      {/* Header with back button */}
      <div className="flex items-center justify-between px-4 py-3 bg-card-elevated/50 border-b border-card-border">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="flex items-center gap-1.5 text-body text-muted hover:text-foreground transition-colors"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
            <span className="hidden sm:inline">World map</span>
          </button>
          <div className="h-4 w-px bg-card-border" />
          <div className="flex items-center gap-2">
            <CountryFlag country={countryId} size="md" />
            <div>
              <h3 className="text-body-lg font-bold text-foreground">{config.name} National map</h3>
              <p className="text-body-sm text-muted">
                {commodityLabel} by {config.regionLabelPlural.toLowerCase()} or regional price
              </p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <CommodityMapModeToggle
            mode={mode}
            onModeChange={onModeChange}
            showCapacity={!!capacityByState}
          />
        </div>
      </div>

      <div className="border-b border-card-border px-4 py-2">
        <Link
          href={`/commodity/shortages?country=${countryId}&view=all`}
          className="text-body font-medium text-primary hover:underline"
        >
          View demand for all commodities
        </Link>
      </div>

      {/* Map and legend */}
      <div className="relative">
        <CommodityRegionMap
          countryId={countryId}
          mode={mode}
          basePrice={basePrice}
          stateSupply={stateSupply}
          stateDemand={stateDemand}
          statePrices={statePrices}
          stateCountryMap={stateCountryMap}
          capacityByState={capacityByState}
          unit={unit}
          forexEnabled={forexEnabled}
          exchangeRates={exchangeRates}
          onStateClick={(stateId) => router.push(`/state/${stateId}`)}
        />
        <div className="absolute bottom-3 left-3">
          <CommodityMapLegend
            mode={mode}
            label={commodityLabel}
            unit={unit}
            priceLabel="Regional Price"
          />
        </div>
      </div>

      {/* Regional data table */}
      <div className="border-t border-card-border">
        <div className="px-4 py-2 bg-card-elevated/30">
          <h4 className="text-body-sm font-medium text-muted">{config.regionLabel} Breakdown</h4>
        </div>
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-body">
            <thead className="sticky top-0 bg-card">
              <tr className="border-b border-card-border text-body font-semibold text-foreground">
                <th className="px-4 py-2 text-left">{config.regionLabel}</th>
                {capacityByState && <th className="px-4 py-2 text-right">Deposits</th>}
                <th className="px-4 py-2 text-right">
                  {mode === "price" ? "Regional price" : "Price"}
                </th>
                <th className="px-4 py-2 text-right">Supply</th>
                <th className="px-4 py-2 text-right">Demand</th>
                <th className="px-4 py-2 text-right">
                  {stateImports && Object.keys(stateImports).length > 0
                    ? "Balance after imports"
                    : "Balance"}
                </th>
              </tr>
            </thead>
            <tbody>
              {sortedRegions.map((stateId) => {
                const supply = stateSupply[stateId] ?? 0;
                const demand = stateDemand[stateId] ?? 0;
                const stateImportUnits = stateImports?.[stateId];
                const balance =
                  stateImportUnits === undefined
                    ? supply - demand
                    : postImportBalance(supply, demand, stateImportUnits).balance;
                const stateTotal = supply + demand;
                const supplyPct = stateTotal > 0 ? (supply / stateTotal) * 100 : 50;
                const deposits = capacityByState?.[stateId] ?? 0;
                return (
                  <tr
                    key={stateId}
                    className="border-b border-card-border/30 last:border-b-0 hover:bg-card-elevated/30 transition-colors cursor-pointer"
                    onClick={() => router.push(`/state/${stateId}`)}
                  >
                    <td className="px-4 py-2 font-medium text-foreground">
                      {getStateDisplayName(countryId, stateId)}
                    </td>
                    {capacityByState && (
                      <td className="px-4 py-2 text-right tabular-nums text-warning text-body-sm">
                        {deposits > 0 ? (
                          formatUnits(deposits, unit)
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                    )}
                    <td className="px-4 py-2 text-right font-mono tabular-nums text-foreground">
                      {formatCommodityPrice(
                        statePrices[stateId] ?? basePrice,
                        currencyCode,
                        forexEnabled,
                        exchangeRates
                      )}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-success">
                      {formatUnits(supply, unit)}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-error">
                      {formatUnits(demand, unit)}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <span
                        className={`tabular-nums text-body-sm font-medium ${balance > 0 ? "text-success" : balance < 0 ? "text-error" : "text-muted"}`}
                      >
                        {balance > 0 ? "+" : ""}
                        {formatUnits(Math.abs(balance), unit)}
                      </span>
                      {stateTotal > 0 && (
                        <div className="flex h-1 w-full rounded-full overflow-hidden bg-card-elevated mt-1">
                          <div
                            className="h-full bg-success/60"
                            style={{ width: `${supplyPct}%` }}
                          />
                          <div
                            className="h-full bg-error/60"
                            style={{ width: `${100 - supplyPct}%` }}
                          />
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
