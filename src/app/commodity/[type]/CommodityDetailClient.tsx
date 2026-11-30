"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Skeleton } from "@/components/ui";
import { type CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CommodityDetail } from "./types";
import type { MapMode } from "./components/CommodityMapModeToggle";
import HeroPanel from "./components/HeroPanel";
import PriceBreakdownPanel from "./components/PriceBreakdownPanel";
import DemandDriverBanner from "./components/DemandDriverBanner";
import HouseholdChannelPanel from "./components/HouseholdChannelPanel";
import FreightMarketExplainer from "./components/FreightMarketExplainer";
import SupplyDemandBar from "./components/SupplyDemandBar";
import FlowLedgerStrip from "./components/FlowLedgerStrip";
import CommodityChart from "./components/charts/CommodityChart";
import TopProducersConsumers from "./components/TopProducersConsumers";
import {
  getStateDisplayName,
  groupStatesByCountry,
} from "@/lib/commodity-map/commodityRegionMappings";
import { countryUrl } from "@/lib/urls";
import {
  convertCommodityPrice,
  formatCommodityPrice,
  getCommodityDisplayCurrency,
} from "@/lib/commodity-map/commodityPriceDisplay";
import { formatCurrencyPrecise } from "@/lib/utils/formatters";
import { buildCommodityMarketScope } from "./lib/marketScope";

const FreightNetworkPanel = dynamic(() => import("./components/FreightNetworkPanel"), {
  ssr: false,
  loading: () => <Skeleton className="h-[320px] w-full rounded-xl" />,
});

const CommodityWorldMapView = dynamic(() => import("./components/CommodityWorldMapView"), {
  ssr: false,
  loading: () => <Skeleton className="h-[520px] w-full rounded-xl" />,
});

const CommodityCountryDrilldownView = dynamic(
  () => import("./components/CommodityCountryDrilldownView"),
  {
    ssr: false,
    loading: () => <Skeleton className="h-[520px] w-full rounded-xl" />,
  }
);

const DislocationPanel = dynamic(() => import("./components/DislocationPanel"), {
  loading: () => null,
});
const RegionalBreakdown = dynamic(() => import("./components/RegionalBreakdown"), {
  ssr: false,
  loading: () => <Skeleton className="h-[320px] w-full rounded-xl" />,
});

const ResourceAvailabilityPanel = dynamic(() => import("./components/ResourceAvailabilityPanel"), {
  ssr: false,
  loading: () => <Skeleton className="h-[260px] w-full rounded-xl" />,
});

const ProductionFlow = dynamic(() => import("./components/ProductionFlow"), {
  ssr: false,
  loading: () => <Skeleton className="h-[220px] w-full rounded-xl" />,
});

interface CommodityDetailClientProps {
  initialData: CommodityDetail;
}

export default function CommodityDetailClient({ initialData }: CommodityDetailClientProps) {
  const router = useRouter();
  const [data, setData] = useState(initialData);
  const [mapMode, setMapMode] = useState<MapMode>("supply");
  const [drillDownCountry, setDrillDownCountry] = useState<CountryId | null>(null);
  const [drillDownState, setDrillDownState] = useState<string | null>(null);
  const [showAdvancedSections, setShowAdvancedSections] = useState(false);
  const [heavyLoaded, setHeavyLoaded] = useState(false);
  const [forexEnabled, setForexEnabled] = useState<boolean | null>(null);
  const [exchangeRates, setExchangeRates] = useState<Partial<Record<CurrencyCode, number>>>({});

  useEffect(() => {
    const id = window.setTimeout(() => setShowAdvancedSections(true), 0);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setData(initialData);
    setHeavyLoaded(false);

    async function loadHeavyData() {
      try {
        const res = await fetch(`/api/commodities/${initialData.commodity}`);
        const json = (await res.json()) as CommodityDetail;
        if (!cancelled && res.ok) {
          setData(json);
        }
      } catch {
        // Keep the light payload if the background refresh fails.
      } finally {
        if (!cancelled) {
          setHeavyLoaded(true);
        }
      }
    }

    void loadHeavyData();

    return () => {
      cancelled = true;
    };
  }, [initialData]);

  useEffect(() => {
    let cancelled = false;

    async function loadForex() {
      try {
        const statusRes = await fetch("/api/game/turn/status");
        const status = (await statusRes.json()) as { forexEnabled?: boolean };
        if (cancelled) return;

        if (!statusRes.ok || typeof status.forexEnabled !== "boolean")
          throw new Error("Exchange status unavailable");
        const enabled = status.forexEnabled;
        setForexEnabled(enabled);
        if (!enabled) return;

        const ratesRes = await fetch("/api/forex/rates");
        if (!ratesRes.ok) return;
        const ratesJson = (await ratesRes.json()) as {
          rates?: Partial<Record<CurrencyCode, number>>;
        };
        if (!cancelled) {
          setExchangeRates(ratesJson.rates ?? {});
        }
      } catch {
        if (!cancelled) {
          setForexEnabled(null);
          setExchangeRates({});
        }
      }
    }

    void loadForex();

    return () => {
      cancelled = true;
    };
  }, []);

  const marketScope = useMemo(
    () => buildCommodityMarketScope(data, drillDownCountry, drillDownState),
    [data, drillDownCountry, drillDownState]
  );

  // Same currency as the header price and base, so the chart's base line equals it.
  const chartCurrency = marketScope.activeCountry
    ? getCommodityDisplayCurrency(marketScope.activeCountry)
    : null;

  function handleSelectCountry(countryId: CountryId | null) {
    setDrillDownCountry(countryId);
    setDrillDownState(null);
  }

  const stateOptions = drillDownCountry
    ? (groupStatesByCountry(Object.keys(data.stateCountryMap ?? {}), data.stateCountryMap ?? {})[
        drillDownCountry
      ] ?? [])
    : [];

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <nav
          className="mb-4 flex items-center gap-1.5 text-body text-muted"
          aria-label="Breadcrumb"
        >
          <Link
            href="/country/us/stockmarket?tab=commodities"
            className="hover:text-foreground transition-colors"
          >
            Commodities
          </Link>
          <span aria-hidden>/</span>
          <span className="text-foreground font-medium">{data.label}</span>
          <span className="ml-auto flex items-center gap-4">
            <Link
              href="/world/trade"
              className="text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
            >
              World trade ledger
            </Link>
            <Link
              href={`/commodity/${data.commodity}/offers`}
              className="text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
            >
              Supply offers
            </Link>
          </span>
        </nav>

        <HeroPanel
          data={data}
          marketScope={marketScope}
          activeCountry={marketScope.activeCountry}
          forexEnabled={forexEnabled}
          exchangeRates={exchangeRates}
          onSelectExchange={handleSelectCountry}
        />
        <PriceBreakdownPanel
          breakdown={data.scarcityBreakdown}
          formatPrice={formatCurrencyPrecise}
        />
        {drillDownCountry && stateOptions.length > 0 && (
          <div className="mb-4 flex items-center gap-2">
            <label
              htmlFor="commodity-state-select"
              className="text-body-sm font-semibold text-muted"
            >
              State
            </label>
            <select
              id="commodity-state-select"
              value={drillDownState ?? ""}
              onChange={(event) => setDrillDownState(event.target.value || null)}
              className="rounded-lg border border-card-border bg-card px-3 py-1 text-body-sm font-bold text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <option value="">Whole country</option>
              {stateOptions.map((stateId) => (
                <option key={stateId} value={stateId}>
                  {getStateDisplayName(drillDownCountry, stateId)}
                </option>
              ))}
            </select>
          </div>
        )}
        <DemandDriverBanner demandDriver={data.demandDriver} unit={data.unit} />
        <HouseholdChannelPanel channel={data.householdChannel} unit={data.unit} />
        {data.commodity === "freight" && <FreightMarketExplainer />}
        {data.commodity === "freight" && heavyLoaded && <FreightNetworkPanel data={data} />}
        <div className="grid gap-x-6 lg:grid-cols-3">
          <div className="min-w-0 lg:col-span-2">
            <CommodityChart
              history={data.history}
              basePrice={data.basePrice}
              unit={data.unit}
              priceScale={
                chartCurrency
                  ? convertCommodityPrice(1, chartCurrency, forexEnabled, exchangeRates)
                  : 1
              }
              formatValue={(value) =>
                chartCurrency
                  ? formatCommodityPrice(value, chartCurrency, false, exchangeRates)
                  : formatCurrencyPrecise(value)
              }
              scopeLabel={marketScope.activeCountry ? "Global history" : marketScope.marketLabel}
            />
          </div>
          <div className="min-w-0">
            <SupplyDemandBar
              supply={marketScope.supply}
              demand={marketScope.demand}
              unit={data.unit}
              marketLabel={marketScope.marketLabel}
              imports={marketScope.imports}
              market={marketScope.fundedMarket}
              world={!marketScope.activeCountry}
            />
            {data.politicalAdvertising
              ?.filter((row) => !marketScope.activeCountry || row._id === marketScope.activeCountry)
              .map((row) => (
                <div key={row._id} className="mt-3 rounded-lg border p-3 text-sm">
                  <strong>
                    {row._id} political advertising · Turn {data.turn}
                  </strong>
                  <p>
                    {row.orders.toLocaleString()} settled orders requested{" "}
                    {row.requested.toLocaleString(undefined, { maximumFractionDigits: 0 })} AHD.{" "}
                    {row.spent.toLocaleString(undefined, { maximumFractionDigits: 0 })} AHD bought
                    airtime and{" "}
                    {row.refunded.toLocaleString(undefined, { maximumFractionDigits: 0 })} AHD
                    returned to buyers.
                  </p>
                </div>
              ))}
            {data.flows && <FlowLedgerStrip flows={data.flows} unit={data.unit} />}
            {heavyLoaded && (
              <DislocationPanel
                statePrices={marketScope.statePrices}
                stateSupply={marketScope.stateSupply}
                stateDemand={marketScope.stateDemand}
                stateCountryMap={marketScope.stateCountryMap}
                basePrice={data.basePrice}
                capacityByState={marketScope.capacityByState}
                stateImports={marketScope.stateImports}
                unit={data.unit}
                forexEnabled={forexEnabled}
                exchangeRates={exchangeRates}
              />
            )}
          </div>
        </div>
        {data.capacityByState !== undefined && heavyLoaded && (
          <ResourceAvailabilityPanel
            unit={data.unit}
            capacityByState={marketScope.capacityByState ?? {}}
            totalCapacity={marketScope.totalCapacity ?? 0}
            currentSupply={marketScope.supply}
            capacityLabel={
              marketScope.activeCountry ? `${marketScope.marketLabel} Capacity` : "Global Capacity"
            }
            stateCountryMap={marketScope.stateCountryMap}
            stateNames={Object.fromEntries(
              Object.entries(marketScope.stateCountryMap).map(([id, countryId]) => [
                id,
                getStateDisplayName(countryId as CountryId, id),
              ])
            )}
          />
        )}
        {heavyLoaded && showAdvancedSections && (
          <div className="mb-6">
            {drillDownCountry ? (
              <CommodityCountryDrilldownView
                countryId={drillDownCountry}
                commodityLabel={data.label}
                unit={data.unit}
                basePrice={data.basePrice}
                mode={mapMode}
                onModeChange={setMapMode}
                stateSupply={marketScope.stateSupply}
                stateDemand={marketScope.stateDemand}
                statePrices={marketScope.statePrices}
                stateCountryMap={marketScope.stateCountryMap}
                capacityByState={marketScope.capacityByState}
                stateImports={marketScope.stateImports}
                forexEnabled={forexEnabled}
                exchangeRates={exchangeRates}
                onBack={() => handleSelectCountry(null)}
              />
            ) : (
              <CommodityWorldMapView
                commodityLabel={data.label}
                unit={data.unit}
                basePrice={data.basePrice}
                globalPrice={data.globalPrice}
                forexEnabled={forexEnabled}
                exchangeRates={exchangeRates}
                stateSupply={marketScope.stateSupply}
                stateDemand={marketScope.stateDemand}
                statePrices={marketScope.statePrices}
                nationalSupply={data.nationalSupply}
                nationalDemand={data.nationalDemand}
                nationalPrices={data.nationalPrices}
                reachableBooks={data.reachableBooks}
                fundedCountryBooks={
                  data.nationalBalanceSource === "funded_book" ? data.fundedCountryBooks : undefined
                }
                stateCountryMap={marketScope.stateCountryMap}
                capacityByState={marketScope.capacityByState}
                mode={mapMode}
                onModeChange={setMapMode}
                onDrillDown={(countryId) => handleSelectCountry(countryId)}
                onViewCountryPage={(countryId) => {
                  router.push(countryUrl(countryId));
                }}
              />
            )}
          </div>
        )}
        {(!heavyLoaded || !showAdvancedSections) && (
          <div className="mb-6">
            <Skeleton className="h-[520px] w-full rounded-xl" />
          </div>
        )}

        {/* The light first payload has no company figures; lists wait for them. */}
        {heavyLoaded ? (
          <TopProducersConsumers
            topProducers={marketScope.topProducers}
            topConsumers={marketScope.topConsumers}
            marketingBudgets={marketScope.marketingBudgets}
            syntheticDemandSources={marketScope.syntheticDemandSources}
            unit={data.unit}
            commodity={data.commodity}
            consumerNote={data.demandDriver?.consumerNote}
            marketSupply={marketScope.supply}
            marketDemand={marketScope.demand}
            marketLabel={marketScope.marketLabel}
            market={marketScope.fundedMarket}
            settled={data.volumeSource === "settled"}
          />
        ) : (
          <Skeleton className="mb-6 h-[320px] w-full rounded-xl" />
        )}

        {heavyLoaded && showAdvancedSections ? (
          <RegionalBreakdown
            stateSupply={marketScope.stateSupply}
            stateDemand={marketScope.stateDemand}
            statePrices={marketScope.statePrices}
            stateCountryMap={marketScope.stateCountryMap}
            showGovernmentPurchases={data.commodity === "healthcare_services"}
            governmentPurchases={data.regionalGovernmentPurchases}
            worldView={!marketScope.activeCountry}
            globalPrice={data.globalPrice}
            forexEnabled={forexEnabled}
            exchangeRates={exchangeRates}
            unit={data.unit}
            nationalSupply={
              marketScope.activeCountry
                ? {
                    [marketScope.activeCountry]:
                      data.nationalSupply?.[marketScope.activeCountry] ?? 0,
                  }
                : data.nationalSupply
            }
            nationalDemand={
              marketScope.activeCountry
                ? {
                    [marketScope.activeCountry]:
                      data.nationalDemand?.[marketScope.activeCountry] ?? 0,
                  }
                : data.nationalDemand
            }
            nationalPrices={data.nationalPrices}
            countryTotals={
              data.fundedCountryBooks
                ? Object.fromEntries(
                    Object.entries(data.fundedCountryBooks).map(([c, m]) => [
                      c,
                      { supply: m.supply, demand: m.demand },
                    ])
                  )
                : undefined
            }
          />
        ) : (
          <Skeleton className="mb-6 h-[320px] w-full rounded-xl" />
        )}

        {heavyLoaded && showAdvancedSections ? (
          <ProductionFlow suppliers={data.suppliers} consumers={data.consumers} />
        ) : (
          <Skeleton className="mb-6 h-[220px] w-full rounded-xl" />
        )}
      </main>
    </div>
  );
}
