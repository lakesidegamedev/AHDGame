"use client";

import { HeroImage } from "@/components/HeroImage";
import { COMMODITY_HERO_SLUGS, COMMODITY_HERO_ALTS } from "@/lib/constants/commoditiesCore";
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import { formatCurrencyPrecise } from "@/lib/utils/formattersCore";
import BackButton from "@/components/BackButton";
import { formatWholeUnits } from "../lib/marketRows";
import type { CommodityDetail } from "../types";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryDisplayLabel } from "@/lib/countries/rules/countryDisplayLabels";
import { useActivePreset, useRegisteredCountries } from "@/contexts/RegisteredCountriesContext";
import { isStateRegister } from "@/lib/stockExchange/rules/exchangeRegistry";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  formatCommodityPrice,
  getCommodityDisplayCurrency,
} from "@/lib/commodity-map/commodityPriceDisplay";
import { postImportBalance } from "@/lib/trade/postImportGap";
import { PER_TURN } from "@/lib/commodities/perTurnUnits";
import { fundedCountryDisplay, type CommodityMarketScope } from "../lib/marketScope";
import { useMemo } from "react";
import { atPriceCap } from "@/lib/market/overviewPreview";
import { priceCapBasisText } from "@/lib/market/priceCapBasis";
import { cappedGoodNote, cappedGoodTarget } from "@/lib/market/cappedGoodTarget";
import { useTranslations } from "next-intl";
import { WatchButton } from "@/components/sidebarWidgets/WatchButton";

interface HeroPanelProps {
  data: CommodityDetail;
  marketScope: CommodityMarketScope;
  activeCountry: CountryId | null;
  forexEnabled: boolean | null;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
  onSelectExchange: (countryId: CountryId | null) => void;
}

export default function HeroPanel({
  data,
  marketScope,
  activeCountry,
  forexEnabled,
  exchangeRates,
  onSelectExchange,
}: HeroPanelProps) {
  const t = useTranslations("corporations.commodityMarket");
  const registered = useRegisteredCountries();
  const activePreset = useActivePreset();
  // Exchange tabs follow the runtime registered set, filtered to countries that
  // actually run a market (exchangeName). Command economies are excluded.
  const exchangeTabs = useMemo<{ countryId: CountryId; label: string }[]>(
    () =>
      registered
        .filter(
          (id) =>
            !!getCountryDisplayLabel(id, activePreset)?.exchangeName &&
            !isStateRegister(id, activePreset)
        )
        .map((id) => ({
          countryId: id,
          label: (getCountryDisplayLabel(id, activePreset)?.exchangeName ?? id).toUpperCase(),
        })),
    [registered, activePreset]
  );
  const capBasis = data.priceCapBasis;
  const atCap =
    !!capBasis &&
    atPriceCap({
      globalPrice: marketScope.marketPrice,
      priceCeiling: data.basePrice * capBasis.multiplier * capBasis.nominalIndex,
    });
  const capNote = atCap ? priceCapBasisText(capBasis) : null;
  const capTarget =
    atCap && !activeCountry
      ? cappedGoodTarget({
          basePrice: data.basePrice,
          globalPrice: data.globalPrice,
          // What it takes to come off the cap is a question for the price's own input.
          globalSupply: data.pricingSupply ?? data.globalSupply,
          globalDemand: data.pricingDemand ?? data.globalDemand,
          priceAttribution: data.priceAttribution,
        })
      : null;
  const heroSlug = COMMODITY_HERO_SLUGS[data.commodity as CommodityType];
  const heroAlt = COMMODITY_HERO_ALTS[data.commodity as CommodityType] ?? data.label;
  const selectedCurrency = activeCountry ? getCommodityDisplayCurrency(activeCountry) : null;
  const priceDisplay = selectedCurrency
    ? formatCommodityPrice(marketScope.marketPrice, selectedCurrency, forexEnabled, exchangeRates)
    : formatCurrencyPrecise(marketScope.marketPrice);
  const basePriceDisplay = selectedCurrency
    ? formatCommodityPrice(data.basePrice, selectedCurrency, forexEnabled, exchangeRates)
    : formatCurrencyPrecise(data.basePrice);

  const priceBasisLabel = selectedCurrency
    ? t("priceBasisMarket", { market: marketScope.marketLabel, currency: selectedCurrency })
    : t("priceBasisWorld");

  const funded = marketScope.fundedMarket;
  const countryTrade = activeCountry && funded ? fundedCountryDisplay(funded) : null;
  const supply = countryTrade?.domestic.supply ?? Math.round(marketScope.supply);
  const demand = countryTrade?.domestic.demand ?? Math.round(marketScope.demand);
  const modeledImports = Math.round(marketScope.imports ?? 0);
  const gap = countryTrade?.balance ?? postImportBalance(supply, demand, modeledImports).balance;
  const amount = (units: number) => formatWholeUnits(units, data.unit);
  const carriedStock = countryTrade?.carriedStock ?? Math.min(funded?.carriedStock ?? 0, supply);
  const supplyTooltip = funded
    ? [
        !activeCountry && t("supplyWorldIncludes"),
        t("supplyIncludesStock"),
        t("supplyOfferedExplanation"),
      ]
        .filter(Boolean)
        .join(". ")
    : undefined;

  return (
    <header className="relative overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg mb-4">
      <div className="relative h-[160px] w-full sm:h-[200px]">
        <HeroImage
          src={`/api/images/hero/${heroSlug}`}
          alt={heroAlt}
          fill
          className="object-cover"
          style={{ objectPosition: "center 40%" }}
          priority
        />
        <div
          className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent"
          aria-hidden
        />

        <div className="absolute inset-0 flex flex-col justify-between px-5 sm:px-6 py-4 sm:py-5">
          {/* Top row */}
          <div className="flex items-center justify-between gap-2">
            <BackButton
              iconOnly
              fallbackLabel="Back"
              fallbackHref="/country/us/stockmarket?tab=commodities"
            />
            <div className="flex items-center gap-2 flex-wrap justify-end">
              <button
                onClick={() => onSelectExchange(null)}
                className={`rounded-lg border px-3 py-1 text-body-sm font-bold transition-colors ${
                  activeCountry === null
                    ? "bg-white/20 border-white/40 text-white"
                    : "bg-black/50 border-white/10 text-white/80 hover:text-white"
                }`}
              >
                GLOBAL
              </button>
              {exchangeTabs.map(({ countryId, label }) => (
                <button
                  key={countryId}
                  onClick={() => onSelectExchange(countryId)}
                  className={`rounded-lg border px-3 py-1 text-body-sm font-bold transition-colors ${
                    activeCountry === countryId
                      ? "bg-white/20 border-white/40 text-white"
                      : "bg-black/50 border-white/10 text-white/80 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Bottom row */}
          <div className="flex items-end gap-3">
            <span
              className={`inline-flex items-center justify-center w-11 h-11 rounded-xl border text-body-lg font-bold shadow-md ${data.colors}`}
            >
              {data.icon}
            </span>
            <div className="min-w-0">
              <p className="text-body-sm text-white/70 drop-shadow italic mb-0.5">
                Base: {basePriceDisplay}/
                {data.unit.endsWith("s") ? data.unit.slice(0, -1) : data.unit}
              </p>
              <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-display">
                {data.label}
              </h1>
            </div>
            <div className="ml-auto">
              <WatchButton kind="commodity" id={data.commodity} tone="image" />
            </div>
          </div>
        </div>
      </div>

      {/* Stats strip */}
      <div className="grid grid-cols-2 divide-y divide-card-border border-t border-card-border sm:grid-cols-5 sm:divide-x sm:divide-y-0">
        <div className="flex flex-col px-5 py-3" title={marketScope.marketCaption}>
          <span className="text-body-sm font-medium text-muted">{priceBasisLabel}</span>
          <span className="text-body-lg font-bold tabular-nums">{priceDisplay}</span>
          <span
            className={`text-body-sm tabular-nums ${
              marketScope.priceChange > 0
                ? "text-error"
                : marketScope.priceChange < 0
                  ? "text-success"
                  : "text-muted"
            }`}
          >
            {marketScope.priceChange > 0 ? "+" : ""}
            {marketScope.priceChange}% vs base
          </span>
          {(capNote || capTarget) && (
            <span
              className="text-body-sm text-muted"
              title={[capNote, capTarget ? cappedGoodNote(capTarget) : null]
                .filter(Boolean)
                .join(". ")}
            >
              At price cap
            </span>
          )}
        </div>

        <div className="flex flex-col px-5 py-3">
          <span className="text-body-sm font-medium text-muted">
            {activeCountry ? "Regions" : "Rolling 1Y"}
          </span>
          {activeCountry ? (
            <>
              <span className="text-body-lg font-bold tabular-nums text-foreground">
                {marketScope.regionCount}
              </span>
              <span className="text-body-sm text-muted">
                {getCountryDisplayLabel(activeCountry, activePreset)?.regionLabelPlural ??
                  "Regions"}
              </span>
            </>
          ) : (
            <>
              <span
                className={`text-body-lg font-bold tabular-nums ${
                  data.annualPriceChange > 0
                    ? "text-success"
                    : data.annualPriceChange < 0
                      ? "text-error"
                      : "text-muted"
                }`}
              >
                {data.annualPriceChange > 0 ? "+" : ""}
                {data.annualPriceChange.toFixed(2)}%
              </span>
              <span className="text-body-sm text-muted">48-turn annualized</span>
            </>
          )}
        </div>

        <div className="flex flex-col px-5 py-3" title={supplyTooltip}>
          <span className="text-body-sm font-medium text-muted">
            {countryTrade
              ? "Local offers"
              : activeCountry
                ? marketScope.activeState
                  ? "Estimated regional supply"
                  : "Estimated domestic supply"
                : funded
                  ? "World offers"
                  : "Estimated world supply"}
          </span>
          <span className="text-body-lg font-bold tabular-nums text-success">{amount(supply)}</span>
          <span className="text-body-sm text-muted tabular-nums">
            {carriedStock >= 0.5
              ? `${PER_TURN}, incl. ${amount(carriedStock)} old stock`
              : funded
                ? t("supplyOfferedPerDay")
                : PER_TURN}
          </span>
          {countryTrade && <TradeSummary volume={countryTrade.supply} unit={data.unit} />}
          {!countryTrade && modeledImports > 0 && (
            <span className="text-body-sm text-muted">
              Imports {amount(modeledImports)} {PER_TURN}
            </span>
          )}
        </div>

        <div
          className="flex flex-col px-5 py-3"
          title={
            marketScope.spilloverRequested > 0 ? t("substitutionOrdersExplanation") : undefined
          }
        >
          <span className="text-body-sm font-medium text-muted">
            {countryTrade
              ? "Domestic first-choice orders"
              : activeCountry
                ? marketScope.activeState
                  ? "Estimated regional demand"
                  : "Estimated domestic demand"
                : funded
                  ? "World first-choice orders"
                  : "Estimated world demand"}
          </span>
          <span className="text-body-lg font-bold tabular-nums text-error">{amount(demand)}</span>
          <span className="text-body-sm text-muted tabular-nums">
            {marketScope.filled !== null
              ? `${amount(marketScope.filled)} received ${PER_TURN}`
              : PER_TURN}
          </span>
          {countryTrade && <TradeSummary volume={countryTrade.demand} unit={data.unit} />}
        </div>

        {countryTrade?.sold != null && countryTrade.soldShare != null ? (
          <div className="flex flex-col px-5 py-3" data-testid="hero-sold">
            <span className="text-body-sm font-medium text-muted">Local producers sold</span>
            <span className="text-body-lg font-bold tabular-nums text-foreground">
              {amount(countryTrade.sold)} {PER_TURN}
            </span>
            <span className="text-body-sm text-muted">
              {Math.round(countryTrade.soldShare * 100)}% of offers
            </span>
          </div>
        ) : (
          <div className="flex flex-col px-5 py-3" data-testid="hero-gap">
            <span className="text-body-sm font-medium text-muted">
              {countryTrade
                ? "Trade-inclusive balance"
                : modeledImports > 0
                  ? "Balance with imports"
                  : "Balance"}
            </span>
            <span
              className={`text-body-lg font-bold tabular-nums ${
                gap < 0 ? "text-error" : gap > 0 ? "text-success" : "text-foreground"
              }`}
            >
              {gap === 0 ? "Even" : `${gap > 0 ? "+" : "-"}${amount(Math.abs(gap))} ${PER_TURN}`}
            </span>
            <span className="text-body-sm text-muted">
              {gap > 0
                ? modeledImports > 0 && !countryTrade
                  ? "more offered, counting imports"
                  : "more offered than ordered"
                : gap < 0
                  ? modeledImports > 0 && !countryTrade
                    ? "more ordered, counting imports"
                    : "more ordered than offered"
                  : "offers matched orders"}
            </span>
          </div>
        )}
      </div>
    </header>
  );
}

function TradeSummary({
  volume,
  unit,
}: {
  volume: ReturnType<typeof fundedCountryDisplay>["supply"];
  unit: string;
}) {
  return (
    <dl className="mt-1 border-t border-card-border pt-1 text-body-sm tabular-nums">
      {volume.trade.map((part) => (
        <div key={part.label} className="flex flex-wrap justify-between gap-x-1 text-muted">
          <dt>{part.label}</dt>
          <dd>{formatWholeUnits(part.units, unit)}</dd>
        </div>
      ))}
      <div>
        <dt>{volume.label}</dt>
        <dd className="font-semibold">
          {formatWholeUnits(volume.total, unit)} {PER_TURN}
        </dd>
      </div>
    </dl>
  );
}
