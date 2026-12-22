"use client";

import { useState } from "react";
import Link from "next/link";
import { InfoTooltip } from "@/components/InfoTooltip";
import { pillClass, PILL_TRACK } from "@/components/ui/selectedState";
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, Pickaxe } from "lucide-react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { THROUGHPUT_MIN } from "@/lib/market/throughput";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import {
  MONEY_PERIOD_FACTOR,
  MONEY_PERIOD_PER_LABEL,
  MONEY_PERIOD_SUFFIX,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import { CURRENCY_SYMBOLS } from "@/lib/constants/currencyCodes";
import { currencySymbolSep } from "@/lib/currency/symbolSep";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  getCommodityDisplayCurrency,
  convertCommodityPrice,
} from "@/lib/commodity-map/commodityPriceDisplay";
import ShortageBadge from "../components/ShortageBadge";
import InputOffersHint from "../components/InputOffersHint";
import PeriodToggle from "../components/PeriodToggle";
import { costliestInput } from "../lib/costliestInput";
import { perProductSalePrices } from "../lib/perProductSalePrice";
import DetailsDisclosure from "../components/DetailsDisclosure";
import UnsoldNote from "../components/UnsoldNote";
import { formatPercent, formatScore } from "@/lib/ui/numbers";
import type { CommoditiesData, CommodityFlow, ExtractionCapacityRow, PlantsData } from "../types";
import { fmtUnits, fmtPct } from "../lib/plants";
import { inputBoughtScale } from "@/lib/corporations/rules/inputBoughtUnits";
import { inputBlockerText } from "@/lib/corporations/rules/inputShortageReading";
import { ownSiteLabel } from "@/lib/corporations/ownSiteDeliveries";

interface InputsOutputsPanelProps {
  commodities: CommoditiesData;
  plants: PlantsData;
  countryId: CountryId;
  /** Extraction only: what is left in the ground in this region. */
  capacityRows?: ExtractionCapacityRow[] | null;
  isExtraction: boolean;
  forexEnabled: boolean;
  exchangeRates: Partial<Record<CurrencyCode, number>>;
  stateId?: string;
  stateName?: string;
  isCeo?: boolean;
}

type InputFilter = "all" | "own" | "short";

function fmtPrice(v: number | null): string {
  if (v == null) return "Unavailable";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
    Math.round(v * 100) / 100
  );
}

function fmtCompactCurrency(v: number, symbol: string): string {
  const abs = Math.abs(v);
  const sep = currencySymbolSep(symbol);
  if (abs >= 1_000_000_000) return `${symbol}${sep}${formatScore(abs / 1_000_000_000, 1)}B`;
  if (abs >= 1_000_000) return `${symbol}${sep}${formatScore(abs / 1_000_000, 1)}M`;
  if (abs >= 1_000) return `${symbol}${sep}${formatScore(abs / 1_000, 1)}K`;
  return `${symbol}${sep}${fmtPrice(abs)}`;
}

function signedPrice(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  const formatted = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
    Math.abs(rounded)
  );
  if (rounded === 0) return "0";
  return `${rounded > 0 ? "+" : "-"}${formatted}`;
}

/**
 * Visual supply chain panel: 3-stage Inputs -> Plants -> Outputs flow banner,
 * corp-first input cards with reconciled Own + Bought + Short = Needed bars,
 * unified output placement cards, and a reconciled Supply Chain Totals summary.
 */
export default function InputsOutputsPanel({
  commodities,
  plants,
  countryId,
  capacityRows,
  isExtraction,
  forexEnabled,
  exchangeRates,
  stateId,
  stateName,
}: InputsOutputsPanelProps) {
  const [period, setPeriod] = useState<MoneyPeriod>("turn");
  const [inputFilter, setInputFilter] = useState<InputFilter>("all");

  const factor = MONEY_PERIOD_FACTOR[period];
  const turnMult = factor * TURNS_PER_DAY;
  const suffix = MONEY_PERIOD_SUFFIX[period];
  const perLabel = MONEY_PERIOD_PER_LABEL[period];

  const costliest = costliestInput(commodities.demands);
  const currencyCode = getCommodityDisplayCurrency(countryId);
  const convert = (v: number) =>
    convertCommodityPrice(v, currencyCode, forexEnabled, exchangeRates);
  const price = (v: number) => fmtPrice(convert(v));
  const symbol = CURRENCY_SYMBOLS[currencyCode];
  const flowPrice = (v: number) => {
    if (convert(v) == null) return "Price unavailable";
    return `${symbol}${currencySymbolSep(symbol)}${price(v)}`;
  };
  const moneyFlow = (v: number) => {
    const converted = convert(v);
    if (converted == null) return "Unavailable";
    return fmtCompactCurrency(converted, symbol);
  };

  const soldShareFor = (f: CommodityFlow) =>
    f.soldFraction ?? (f.settledSales ? null : plants.fillRate);
  const throttleApplied = commodities.throughput?.applied ?? null;
  const throttleFloor = commodities.throughput?.floor ?? THROUGHPUT_MIN;
  const inputIdleShare =
    plants.capacityUnits != null && plants.capacityUnits > 0
      ? Math.min(
          1,
          Math.max(
            0,
            (plants.idleCauses?.find((c) => c.cause === "inputs")?.units ?? 0) /
              plants.capacityUnits
          )
        )
      : null;
  const showsInputShortfall =
    commodities.throughput?.bindingInput != null &&
    ((inputIdleShare ?? 0) > 0.005 || (throttleApplied != null && throttleApplied < 0.999));
  const bindingCommodity = commodities.throughput?.bindingInput ?? null;

  const shortInputs = new Set(
    commodities.demands
      .filter((f) =>
        f.inputReceipt
          ? f.inputReceipt.missingPerDay > 0
          : (f.inputAvailability != null && f.inputAvailability < 0.999) ||
            (showsInputShortfall && f.commodity === bindingCommodity)
      )
      .map((f) => f.commodity)
  );
  const unmarkedInputStop = shortInputs.size === 0 && (inputIdleShare ?? 0) > 0.005;
  const inputBillSharePct =
    plants.pnl && plants.pnl.revenueAnchor > 0
      ? (plants.pnl.inputsAnchor / plants.pnl.revenueAnchor) * 100
      : null;

  const inputUnitScale = inputBoughtScale(
    plants.pnl?.inputsAnchor,
    commodities.demands.map((d) => ({ units: d.units, price: d.billedUnitPrice ?? d.marketPrice }))
  );
  const nameplateOutputUnits = commodities.supplies.reduce(
    (sum, f) => sum + Math.max(0, f.units),
    0
  );
  const outputUnitScale =
    !isExtraction && plants.producedUnits != null && nameplateOutputUnits > 0
      ? plants.producedUnits / nameplateOutputUnits
      : 1;
  const realizedOutputPrice =
    commodities.supplies.length === 1 ? (plants.pnl?.avgSalePriceAnchor ?? null) : null;
  const perProductPrice = perProductSalePrices({
    supplies: commodities.supplies.map((f) => ({
      commodity: f.commodity,
      units: f.units,
      soldFraction: f.soldFraction,
      revenueShare: f.revenueShare,
      settledUnitPrice: f.settledUnitPrice,
    })),
    revenue: plants.pnl?.revenueAnchor,
    soldUnits: plants.soldUnits,
    fallbackSoldFraction: plants.fillRate,
    settled: plants.truth?.salesBasis === "settlement",
  });

  // Build reconciled physical input rows so Own + Group + Bought + Missing === Needed.
  const inputRows = commodities.demands.map((f) => {
    const unitPrice = f.billedUnitPrice ?? f.marketPrice;
    const receipt = f.inputReceipt;
    let needed: number;
    let own: number;
    let group: number;
    let bought: number;
    let missing: number;
    let groupGross = 0;
    let groupRebate = 0;
    if (receipt) {
      needed = Math.max(0, receipt.neededPerDay) * factor;
      const arrived = Math.max(0, receipt.arrivedPerDay) * factor;
      missing = Math.max(0, receipt.missingPerDay) * factor;
      own = Math.min(arrived, Math.max(0, receipt.ownSitePerDay ?? 0) * factor);
      group = Math.min(
        Math.max(0, arrived - own),
        Math.max(0, receipt.groupSupplyPerDay ?? 0) * factor
      );
      bought = Math.max(0, arrived - own - group);
      if (group > 0) {
        const rawGross =
          receipt.groupGrossAnchorPerDay != null && receipt.groupGrossAnchorPerDay > 0
            ? receipt.groupGrossAnchorPerDay * factor
            : group * unitPrice;
        groupGross = rawGross;
        groupRebate = Math.min(
          rawGross,
          Math.max(0, (receipt.groupRebateAnchorPerDay ?? 0) * factor)
        );
      }
    } else {
      needed = Math.max(0, f.units * inputUnitScale) * factor;
      own = 0;
      group = 0;
      bought = needed;
      missing = 0;
    }
    const short = shortInputs.has(f.commodity);
    const fillPct = needed > 0 ? Math.min(100, ((own + group + bought) / needed) * 100) : 100;
    const marketSpend = bought * unitPrice;
    const groupNetSpend = Math.max(0, groupGross - groupRebate);
    const cashSpend = marketSpend + groupNetSpend;
    const ownSaved = own * unitPrice;
    return {
      flow: f,
      unitPrice,
      needed,
      own,
      group,
      bought,
      missing,
      short,
      fillPct,
      marketSpend,
      groupGross,
      groupRebate,
      groupNetSpend,
      cashSpend,
      ownSaved,
    };
  });

  const hasGroupInputs = inputRows.some((row) => row.group > 0);
  const filteredInputs = inputRows.filter((row) => {
    if (inputFilter === "own") return row.own > 0 || row.group > 0;
    if (inputFilter === "short") return row.short;
    return true;
  });

  // Build unified output rows (replaces separate Last settled sales wall).
  const outputRows = commodities.supplies.map((f) => {
    const settled = f.settledSales;
    const unitPrice = settled
      ? settled.sold > 0
        ? settled.revenue / settled.sold
        : f.marketPrice
      : (realizedOutputPrice ?? perProductPrice.get(f.commodity) ?? f.marketPrice);
    const produced = settled
      ? Math.max(0, settled.produced) * turnMult
      : Math.max(0, f.units * outputUnitScale) * factor;
    const offered = settled ? Math.max(0, settled.offered) * turnMult : produced;
    const sold = settled
      ? Math.max(0, settled.sold) * turnMult
      : offered * Math.max(0, Math.min(1, soldShareFor(f) ?? 0));
    const ownSites = settled
      ? Math.max(0, settled.ownSites) * turnMult
      : (f.ownSite?.units ?? 0) * turnMult;
    const unsold = settled
      ? Math.max(0, settled.unsold) * turnMult
      : Math.max(0, offered - sold - ownSites);
    const cashRev = settled ? Math.max(0, settled.revenue) * turnMult : sold * unitPrice;
    const ownValue =
      f.ownSite != null ? Math.max(0, f.ownSite.valueAnchor) * turnMult : ownSites * unitPrice;
    const marketReference = settled
      ? settled.sold === 0
      : realizedOutputPrice == null && !perProductPrice.has(f.commodity);
    return {
      flow: f,
      unitPrice,
      produced,
      offered,
      sold,
      ownSites,
      unsold,
      cashRev,
      ownValue,
      marketReference,
    };
  });

  const totalInputGrossCash =
    plants.pnl?.inputsAnchor != null
      ? plants.pnl.inputsAnchor * factor
      : inputRows.reduce((s, r) => s + r.marketSpend + r.groupGross, 0);
  const totalGroupRebate =
    plants.pnl?.groupSupplyRebateReceivedAnchor != null
      ? plants.pnl.groupSupplyRebateReceivedAnchor * factor
      : inputRows.reduce((s, r) => s + r.groupRebate, 0);
  const totalInputCash = Math.max(0, totalInputGrossCash - totalGroupRebate);
  const totalInputOwnSaved = inputRows.reduce((s, r) => s + r.ownSaved, 0);
  const totalInternalOrGroupSaved = totalInputOwnSaved + totalGroupRebate;
  const totalInputValue = totalInputCash + totalInternalOrGroupSaved;
  const selfSuppliedValuePct =
    totalInputValue > 0 ? Math.round((totalInternalOrGroupSaved / totalInputValue) * 100) : 0;

  const sumOutputCardSales = outputRows.reduce((s, r) => s + r.cashRev, 0);
  const totalOutputCash =
    plants.pnl?.revenueAnchor != null ? plants.pnl.revenueAnchor * factor : sumOutputCardSales;
  const outputRevenueAdjustments =
    plants.pnl?.revenueAnchor != null &&
    outputRows.some((r) => r.flow.settledSales != null) &&
    Math.abs(totalOutputCash - sumOutputCardSales) >= 0.5
      ? totalOutputCash - sumOutputCardSales
      : null;
  const sumOutputCardOwnValue = outputRows.reduce((s, r) => s + r.ownValue, 0);
  const totalOutputOwnValue =
    sumOutputCardOwnValue > 0
      ? sumOutputCardOwnValue
      : plants.pnl?.ownSiteMemoAnchor != null
        ? plants.pnl.ownSiteMemoAnchor * factor
        : 0;
  const grossValueAdded = totalOutputCash - totalInputCash;

  const fullInputsCount = inputRows.filter((r) => !r.short).length;
  const totalOfferedAll = outputRows.reduce((s, r) => s + r.offered, 0);
  const totalPlacedAll = outputRows.reduce((s, r) => s + r.sold + r.ownSites, 0);
  const placedPct =
    totalOfferedAll > 0 ? Math.min(100, Math.round((totalPlacedAll / totalOfferedAll) * 100)) : 100;

  const runPct =
    plants.capacityUnits && plants.capacityUnits > 0 && plants.producedUnits != null
      ? Math.round((plants.producedUnits / plants.capacityUnits) * 100)
      : null;
  const settledTurn =
    plants.settledOffer?.turn ??
    commodities.demands.find((d) => d.inputReceipt)?.inputReceipt?.turn ??
    null;

  return (
    <div className="space-y-5 rounded-xl border border-card-border bg-card p-6 shadow-card">
      {/* Header: title, compact period toggle, and quick input filter */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-heading font-bold text-foreground">What goes in, what comes out</h2>
            {settledTurn != null && (
              <span className="rounded-md border border-card-border bg-background px-2 py-0.5 text-body-sm tabular-nums text-muted">
                Turn {settledTurn} settled
              </span>
            )}
          </div>
          <p className="mt-1 text-body-sm text-muted">
            Physical inputs and outputs ({perLabel}), priced in {currencyCode} and reconciled with
            your own-site transfers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PeriodToggle period={period} onChange={setPeriod} />
          {commodities.demands.length > 0 && (
            <div
              className={`${PILL_TRACK} border border-card-border`}
              role="group"
              aria-label="Filter inputs"
            >
              {(
                [
                  { id: "all", label: "All inputs" },
                  { id: "own", label: "Own-supplied" },
                  { id: "short", label: "Short only" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInputFilter(tab.id)}
                  aria-pressed={inputFilter === tab.id}
                  className={`px-2 py-0.5 text-body-sm ${pillClass(inputFilter === tab.id)}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3-stage visual flow banner */}
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-[1fr_auto_1fr_auto_1fr] md:items-stretch">
        <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 p-3">
          <div className="flex items-center justify-between gap-2 text-body-sm">
            <span className="whitespace-nowrap font-semibold uppercase tracking-wide text-muted">
              Inputs in
            </span>
            {inputRows.length > 0 && (
              <span
                className={`whitespace-nowrap font-medium tabular-nums ${
                  fullInputsCount === inputRows.length ? "text-muted" : "text-warning"
                }`}
              >
                {fullInputsCount}/{inputRows.length} at 100%
              </span>
            )}
          </div>
          <p className="text-body font-bold tabular-nums text-foreground">
            {moneyFlow(totalInputCash)}
            {suffix} paid
          </p>
          {totalInputOwnSaved > 0 || totalGroupRebate > 0 ? (
            <p className="text-body-sm tabular-nums text-muted">
              {totalInputOwnSaved > 0 && (
                <span>
                  +{moneyFlow(totalInputOwnSaved)}
                  {suffix} saved via own sites
                </span>
              )}
              {totalInputOwnSaved > 0 && totalGroupRebate > 0 && " · "}
              {totalGroupRebate > 0 && (
                <span className="text-success">
                  +{moneyFlow(totalGroupRebate)}
                  {suffix} rebated by group
                </span>
              )}
            </p>
          ) : (
            <p className="text-body-sm text-muted">All bought on market</p>
          )}
        </div>

        <div className="hidden items-center justify-center text-muted md:flex" aria-hidden>
          <ArrowRight className="h-4 w-4" />
        </div>

        <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 p-3">
          <div className="flex items-center justify-between gap-2 text-body-sm">
            <span className="whitespace-nowrap font-semibold uppercase tracking-wide text-muted">
              Your plants
            </span>
            {runPct != null && (
              <span
                className={`whitespace-nowrap font-medium tabular-nums ${
                  runPct >= 95 ? "text-muted" : runPct >= 70 ? "text-warning" : "text-error"
                }`}
              >
                {runPct}% run
              </span>
            )}
          </div>
          <p className="text-body font-bold tabular-nums text-foreground">
            {plants.producedUnits != null
              ? `${fmtUnits(plants.producedUnits * factor)} units${suffix}`
              : "Awaiting run"}
          </p>
          <p className="text-body-sm text-muted">
            {showsInputShortfall && bindingCommodity
              ? `Binding input: ${COMMODITY_LABELS[bindingCommodity as CommodityType] ?? bindingCommodity}`
              : "No input bottleneck"}
          </p>
        </div>

        <div className="hidden items-center justify-center text-muted md:flex" aria-hidden>
          <ArrowRight className="h-4 w-4" />
        </div>

        <div className="space-y-0.5 rounded-lg border border-card-border bg-background/50 p-3">
          <div className="flex items-center justify-between gap-2 text-body-sm">
            <span className="whitespace-nowrap font-semibold uppercase tracking-wide text-muted">
              Outputs out
            </span>
            <span
              className={`whitespace-nowrap font-medium tabular-nums ${
                placedPct >= 98 ? "text-muted" : "text-warning"
              }`}
            >
              {placedPct}% placed
            </span>
          </div>
          <p className="text-body font-bold tabular-nums text-foreground">
            {moneyFlow(totalOutputCash)}
            {suffix} sales
          </p>
          {totalOutputOwnValue > 0 ? (
            <p className="text-body-sm tabular-nums text-muted">
              +{moneyFlow(totalOutputOwnValue)}
              {suffix} to own sites
            </p>
          ) : (
            <p className="text-body-sm text-muted">Sold to outside buyers</p>
          )}
        </div>
      </div>

      {/* Color legend */}
      <div className="flex flex-wrap items-center gap-4 text-body-sm text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-info/85" aria-hidden />
          Own sites (free internal supply)
        </span>
        {hasGroupInputs && (
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-primary/85" aria-hidden />
            Group supply (free or rebated)
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-success/80" aria-hidden />
          Bought / Sold on market (cash)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-error/80" aria-hidden />
          Input shortfall
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-warning/85" aria-hidden />
          Unsold output
        </span>
      </div>

      {/* 2-Column Supply Chain Grid */}
      <div data-io-grid className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-2">
        {/* LEFT: INPUTS */}
        <section aria-labelledby="io-inputs" className="min-w-0 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3
              id="io-inputs"
              className="flex items-center gap-1.5 text-body-lg font-medium text-muted"
            >
              <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden /> Things you buy
            </h3>
            {selfSuppliedValuePct > 0 && (
              <span className="text-body-sm font-medium tabular-nums text-muted">
                {selfSuppliedValuePct}% self-supplied by value
              </span>
            )}
          </div>

          {commodities.demands.length === 0 ? (
            <p className="rounded-lg border border-dashed border-card-border px-3 py-4 text-center text-body-sm text-muted">
              This sector buys nothing on the commodity market.
            </p>
          ) : filteredInputs.length === 0 ? (
            <p className="rounded-lg border border-dashed border-card-border px-3 py-4 text-center text-body-sm text-muted">
              No inputs match this filter.
            </p>
          ) : (
            <ul className="space-y-2">
              {filteredInputs.map((row) => {
                const {
                  flow: f,
                  needed,
                  own,
                  group,
                  bought,
                  missing,
                  short,
                  fillPct,
                  marketSpend,
                  groupGross,
                  groupRebate,
                  groupNetSpend,
                  cashSpend,
                  ownSaved,
                } = row;
                const ownPct = needed > 0 ? (own / needed) * 100 : 0;
                const groupPct = needed > 0 ? (group / needed) * 100 : 0;
                const boughtPct = needed > 0 ? (bought / needed) * 100 : 0;
                const missPct = needed > 0 ? (missing / needed) * 100 : 0;
                const allOwn = own > 0 && group <= 1e-6 && bought <= 1e-6 && !short;
                const allGroup = group > 0 && own <= 1e-6 && bought <= 1e-6 && !short;
                const allGroupFree = allGroup && groupRebate > 0 && groupNetSpend <= 0.005;
                const allOwnAndGroup = own > 0 && group > 0 && bought <= 1e-6 && !short;
                const unitLabel = f.unit ? `${f.unit}${suffix}` : suffix;

                return (
                  <li
                    key={f.commodity}
                    data-short-input={short ? f.commodity : undefined}
                    className={`min-w-0 space-y-2 rounded-lg border border-card-border bg-background/40 px-3.5 py-2.5 ${
                      short ? "border-l-2 border-l-warning" : ""
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Link
                          href={`/commodity/${f.commodity}`}
                          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border text-body-sm font-bold transition-opacity hover:opacity-80 ${f.colors}`}
                          aria-label={`Open the ${f.label} market`}
                        >
                          {f.icon}
                        </Link>
                        <div className="min-w-0">
                          <CommodityLabel flow={f} flowPrice={flowPrice} />
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {short ? (
                          <span className="text-body-sm font-medium tabular-nums text-warning">
                            {f.inputReceipt ? `${Math.round(fillPct)}% filled · ` : ""}Ran short
                          </span>
                        ) : allOwn ? (
                          <span className="rounded border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-muted">
                            100% own supply
                          </span>
                        ) : allGroupFree ? (
                          <span className="rounded border border-primary/35 bg-primary/10 px-2 py-0.5 text-body-sm font-medium text-foreground">
                            100% group supply (free)
                          </span>
                        ) : allGroup ? (
                          <span className="rounded border border-primary/35 bg-primary/10 px-2 py-0.5 text-body-sm font-medium text-foreground">
                            100% group supply
                          </span>
                        ) : allOwnAndGroup ? (
                          <span className="rounded border border-card-border bg-card-muted/60 px-2 py-0.5 text-body-sm font-medium text-muted">
                            100% own &amp; group supply
                          </span>
                        ) : (
                          <span className="text-body-sm text-muted">100% filled</span>
                        )}
                      </div>
                    </div>

                    {/* Reconciled stacked source bar */}
                    {needed > 0 && (
                      <div className="space-y-1">
                        <div className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-track">
                          {ownPct > 0 && (
                            <div className="h-full bg-info/85" style={{ width: `${ownPct}%` }} />
                          )}
                          {groupPct > 0 && (
                            <div
                              className="h-full bg-primary/85"
                              style={{ width: `${groupPct}%` }}
                            />
                          )}
                          {boughtPct > 0 && (
                            <div
                              className="h-full bg-success/80"
                              style={{ width: `${boughtPct}%` }}
                            />
                          )}
                          {missPct > 0 && (
                            <div className="h-full bg-error/80" style={{ width: `${missPct}%` }} />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm tabular-nums">
                          <span className="text-foreground">
                            <span className="font-semibold">{fmtUnits(needed, 1)}</span>{" "}
                            <span className="text-muted">{unitLabel}</span>
                          </span>
                          <span className="text-muted">
                            {f.billedUnitPrice == null ? "Market " : ""}
                            <span className="font-medium text-foreground">
                              {flowPrice(row.unitPrice)}
                            </span>
                            /{f.unit || "unit"}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Own-site vs group vs market split */}
                    {(own > 0 || group > 0) && (
                      <div
                        data-own-site-split={own > 0 ? f.commodity : undefined}
                        data-group-supply-split={group > 0 ? f.commodity : undefined}
                        className="flex flex-wrap items-center justify-between gap-2 text-body-sm tabular-nums text-muted"
                      >
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                          {own > 0 && (
                            <span>
                              From your own sites: {fmtUnits(own, 1)} (no charge, worth{" "}
                              <span className="font-medium text-foreground">
                                {moneyFlow(ownSaved)}
                              </span>{" "}
                              at market)
                            </span>
                          )}
                          {group > 0 && (
                            <span>
                              From group: {fmtUnits(group, 1)} (
                              {groupRebate > 0 && groupNetSpend <= 0.005 ? (
                                <>
                                  free via 100% rebate, worth{" "}
                                  <span className="font-medium text-foreground">
                                    {moneyFlow(groupGross)}
                                  </span>{" "}
                                  at market
                                </>
                              ) : groupRebate > 0 ? (
                                <>
                                  <span className="font-medium text-foreground">
                                    {moneyFlow(groupNetSpend)}
                                  </span>{" "}
                                  net after {moneyFlow(groupRebate)} rebate
                                </>
                              ) : (
                                <>{moneyFlow(groupGross)}, group priority</>
                              )}
                              )
                            </span>
                          )}
                        </div>
                        {bought > 1e-6 && (
                          <span>
                            Bought: {fmtUnits(bought, 1)} ({moneyFlow(marketSpend)})
                          </span>
                        )}
                      </div>
                    )}

                    {short && f.inputReceipt && f.inputReceipt.missingPerDay > 0 && (
                      <ShortageDetail flow={f} reading={f.inputReceipt} />
                    )}

                    {/* Quiet world-market context + sellers link only when short */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-card-border/50 pt-1.5 text-body-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        {f.inputAvailability != null && f.inputAvailability < 0.999 ? (
                          <InfoTooltip
                            width={270}
                            trigger={
                              <span className="cursor-help border-b border-dotted border-muted/40 tabular-nums text-muted">
                                World market: {fmtPct(f.inputAvailability)} covered
                              </span>
                            }
                          >
                            <p className="mb-1 font-semibold text-foreground">
                              {fmtPct(f.inputAvailability)} of {f.label} demand is covered
                            </p>
                            <p className="text-muted">
                              Global market coverage across every buyer and producer, separate from
                              your own plant&apos;s delivery above.
                            </p>
                          </InfoTooltip>
                        ) : (
                          <span className="text-muted">World market: 100% covered</span>
                        )}
                        {short && f.shortageRatio != null && f.shortageRatio > 1.2 && (
                          <ShortageBadge ratio={f.shortageRatio} />
                        )}
                      </div>
                      {own <= 0 && (
                        <span className="tabular-nums font-medium text-foreground">
                          {moneyFlow(cashSpend)}
                          {suffix}
                        </span>
                      )}
                    </div>

                    {short && (
                      <InputOffersHint
                        flow={f}
                        variant="short"
                        stateId={stateId}
                        stateName={stateName}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {unmarkedInputStop && (
            <p
              data-unmarked-input-stop
              className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-foreground"
            >
              Part of your run stopped for lack of inputs, but no input above is short on the world
              market. The gap is in what this plant could actually buy where it stands, so check the
              sellers offering each input before you pick a contract.
            </p>
          )}
          {costliest && !shortInputs.has(costliest.commodity) && (
            <InputOffersHint flow={costliest} />
          )}
          {showsInputShortfall && commodities.throughput?.bindingInput && (
            <p className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-foreground">
              Last turn, short supply of{" "}
              <span className="font-semibold">
                {COMMODITY_LABELS[commodities.throughput.bindingInput as CommodityType] ??
                  commodities.throughput.bindingInput}
              </span>{" "}
              was the binding input.{" "}
              {inputIdleShare != null && inputIdleShare > 0.005 ? (
                <>
                  It held{" "}
                  <span className="font-semibold tabular-nums">{fmtPct(inputIdleShare)}</span> of
                  your capacity idle, which is the &quot;waiting on inputs&quot; slice in the run
                  meter above.
                </>
              ) : (
                <>It is the &quot;waiting on inputs&quot; slice in the run meter above.</>
              )}{" "}
              The availability limit the game put on these plants was{" "}
              {throttleApplied != null && throttleApplied < 0.999 ? (
                <>
                  <span className="font-semibold tabular-nums">{fmtPct(throttleApplied)}</span>, and
                  a shortage never takes that limit below {fmtPct(throttleFloor)}
                </>
              ) : (
                <>never lower than {fmtPct(throttleFloor)}</>
              )}
              . That floor sits under the limit, not under the run: when the input you can actually
              buy falls short, the run can still be cut below it.
            </p>
          )}
          <OwnSupplyNotes demands={commodities.demands} />
        </section>

        {/* RIGHT: OUTPUTS + SUPPLY CHAIN TOTALS */}
        <section aria-labelledby="io-outputs" className="min-w-0 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3
              id="io-outputs"
              className="flex items-center gap-1.5 text-body-lg font-medium text-muted"
            >
              <ArrowUpFromLine className="h-3.5 w-3.5" aria-hidden /> Things you make
            </h3>
            {outputRows.length > 0 && (
              <span
                className={`text-body-sm font-medium tabular-nums ${
                  placedPct >= 98 ? "text-muted" : "text-warning"
                }`}
              >
                {placedPct}% of offers placed
              </span>
            )}
          </div>

          {commodities.supplies.length === 0 ? (
            <p className="rounded-lg border border-dashed border-card-border px-3 py-4 text-center text-body-sm text-muted">
              This sector makes nothing the commodity market tracks.
            </p>
          ) : (
            <ul className="space-y-2">
              {outputRows.map((row) => {
                const {
                  flow: f,
                  unitPrice,
                  produced,
                  offered,
                  sold,
                  ownSites,
                  unsold,
                  cashRev,
                  ownValue,
                  marketReference,
                } = row;
                const barBase = Math.max(offered, sold + ownSites + unsold, 1e-6);
                const soldPct = (sold / barBase) * 100;
                const ownPct = (ownSites / barBase) * 100;
                const unsoldPct = (unsold / barBase) * 100;
                const share = soldShareFor(f);
                const unitLabel = f.unit ? `${f.unit}${suffix}` : suffix;
                const settled = f.settledSales;

                const statusText = settled
                  ? !(settled.offered > 0)
                    ? "No units offered"
                    : settled.ownSites >= settled.offered - 1e-6
                      ? "Supplied your own sites"
                      : `${fmtPct(settled.sold / settled.offered)} of offers sold`
                  : share != null
                    ? `${fmtPct(share)} of units offered sold${f.soldFractionBasis === "estimate" ? " (estimate)" : ""}`
                    : f.ownSite
                      ? ownSiteLabel(f.ownSite.share)
                      : null;

                return (
                  <li
                    key={f.commodity}
                    className="min-w-0 space-y-2 rounded-lg border border-card-border bg-background/40 px-3.5 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Link
                          href={`/commodity/${f.commodity}`}
                          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border text-body-sm font-bold transition-opacity hover:opacity-80 ${f.colors}`}
                          aria-label={`Open the ${f.label} market`}
                        >
                          {f.icon}
                        </Link>
                        <div className="min-w-0">
                          <CommodityLabel flow={f} flowPrice={flowPrice} />
                        </div>
                      </div>

                      {statusText && (
                        <InfoTooltip
                          width={300}
                          trigger={
                            <span
                              className={`cursor-help border-b border-dotted border-muted/40 text-body-sm font-medium tabular-nums ${
                                unsold > 0.5 ? "text-warning" : "text-muted"
                              }`}
                            >
                              {statusText}
                            </span>
                          }
                        >
                          {settled ? (
                            <div className="space-y-1 text-body-sm">
                              <p className="font-semibold text-foreground">
                                Last settled ({perLabel})
                              </p>
                              <p>
                                {fmtUnits(produced, 1)} made · {fmtUnits(offered, 1)} offered
                              </p>
                              <p>
                                {fmtUnits(sold, 1)} sold outside · {flowPrice(cashRev)} sales
                              </p>
                              <p>{fmtUnits(ownSites, 1)} sent to your sites</p>
                              <p>{fmtUnits(unsold, 1)} unsold</p>
                              {f.outsideBuyers && (
                                <OutsideBuyers
                                  reading={f.outsideBuyers}
                                  label={f.label}
                                  flowPrice={flowPrice}
                                />
                              )}
                            </div>
                          ) : (
                            <p className="text-body-sm text-muted">
                              Each product clears at its own rate.
                              {f.ownSite
                                ? ` ${fmtUnits(f.ownSite.units * turnMult, 1)} used by your sites (worth ${moneyFlow(f.ownSite.valueAnchor * turnMult)}${suffix}).`
                                : ""}
                            </p>
                          )}
                        </InfoTooltip>
                      )}
                    </div>

                    {/* Stacked destination bar */}
                    <div className="space-y-1">
                      <div className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-track">
                        {soldPct > 0 && (
                          <div className="h-full bg-success/80" style={{ width: `${soldPct}%` }} />
                        )}
                        {ownPct > 0 && (
                          <div className="h-full bg-info/85" style={{ width: `${ownPct}%` }} />
                        )}
                        {unsoldPct > 0 && (
                          <div
                            className="h-full bg-warning/85"
                            style={{ width: `${unsoldPct}%` }}
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm tabular-nums">
                        <span className="text-foreground">
                          <span className="font-semibold">{fmtUnits(produced, 1)}</span>{" "}
                          <span className="text-muted">{unitLabel}</span>
                          {ownSites > 0.05 && (
                            <span className="ml-2 text-muted">
                              · {fmtUnits(ownSites, 1)} own sites
                            </span>
                          )}
                          {unsold > 0.05 && (
                            <span className="ml-2 text-warning">
                              · {fmtUnits(unsold, 1)} unsold
                            </span>
                          )}
                        </span>
                        <span className="text-muted">
                          {marketReference ? "Market " : ""}
                          <span className="font-semibold text-foreground">
                            {flowPrice(unitPrice)}
                          </span>
                          /{f.unit || "unit"}
                        </span>
                      </div>
                    </div>

                    {/* Revenue + own-site value + clearing lane prices */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-card-border/50 pt-1.5 text-body-sm tabular-nums">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted">
                        <span className="font-semibold text-foreground">
                          {moneyFlow(cashRev)}
                          {suffix} sales
                        </span>
                        {ownValue > 0 && (
                          <span className="text-muted">
                            +{moneyFlow(ownValue)}
                            {suffix} to your sites
                          </span>
                        )}
                      </div>
                      {f.settledLanePrices && f.settledLanePrices.length > 0 && (
                        <span className="text-muted">
                          Clearing: {flowPrice(f.settledLanePrices[0].price)}/{f.unit || "unit"}
                        </span>
                      )}
                    </div>

                    {f.unsold && (
                      <UnsoldNote
                        unsold={f.unsold}
                        label={f.label}
                        share={fmtPct(f.unsold.unsoldShare)}
                        money={(v) => `${price(v)} ${currencyCode}`}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* Supply Chain Totals reconciliation box */}
          {(commodities.demands.length > 0 || commodities.supplies.length > 0) && (
            <div
              className="space-y-2 rounded-lg border border-card-border bg-background/50 p-3.5 text-body-sm"
              data-testid="supply-chain-totals"
            >
              <div className="flex items-center justify-between font-semibold text-foreground">
                <span>Supply chain totals</span>
                <span className="font-normal text-muted">{perLabel}</span>
              </div>
              <div className="space-y-1 tabular-nums">
                {outputRevenueAdjustments != null ? (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">External sales (gross)</span>
                      <span className="font-medium text-foreground">
                        +{moneyFlow(sumOutputCardSales)}
                        {suffix}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">Revenue adjustments</span>
                      <span
                        className={`font-medium ${
                          outputRevenueAdjustments >= 0 ? "text-foreground" : "text-error"
                        }`}
                      >
                        {outputRevenueAdjustments >= 0 ? "+" : "-"}
                        {moneyFlow(Math.abs(outputRevenueAdjustments))}
                        {suffix}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">External sales revenue (net)</span>
                      <span className="font-semibold text-foreground">
                        +{moneyFlow(totalOutputCash)}
                        {suffix}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between">
                    <span className="text-muted">External sales revenue</span>
                    <span className="font-semibold text-foreground">
                      +{moneyFlow(totalOutputCash)}
                      {suffix}
                    </span>
                  </div>
                )}
                {totalGroupRebate > 0 ? (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">Gross input bill</span>
                      <span className="font-medium text-muted">
                        -{moneyFlow(totalInputGrossCash)}
                        {suffix}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">Group supply rebate</span>
                      <span className="font-medium text-success">
                        +{moneyFlow(totalGroupRebate)}
                        {suffix}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted">Cash input bill (net)</span>
                      <span className="font-medium text-foreground">
                        -{moneyFlow(totalInputCash)}
                        {suffix}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between">
                    <span className="text-muted">Cash input bill (bought on market)</span>
                    <span className="font-medium text-muted">
                      -{moneyFlow(totalInputCash)}
                      {suffix}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between border-t border-card-border pt-1.5">
                  <span className="font-semibold text-foreground">Gross value added (cash)</span>
                  <span
                    className={`font-bold ${grossValueAdded >= 0 ? "text-success" : "text-error"}`}
                  >
                    {grossValueAdded >= 0 ? "+" : "-"}
                    {moneyFlow(Math.abs(grossValueAdded))}
                    {suffix}
                  </span>
                </div>
                {totalInputOwnSaved > 0 && (
                  <div className="flex items-center justify-between pt-1 text-muted">
                    <span>Own-site input savings (free inputs received)</span>
                    <span className="font-medium text-foreground">
                      +{moneyFlow(totalInputOwnSaved)}
                      {suffix}
                    </span>
                  </div>
                )}
                {totalOutputOwnValue > 0 && (
                  <div className="flex items-center justify-between text-muted">
                    <span>Own-site output value (free supply sent)</span>
                    <span className="font-medium text-foreground">
                      +{moneyFlow(totalOutputOwnValue)}
                      {suffix}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Deposits (extraction only) */}
      {isExtraction && capacityRows && capacityRows.length > 0 && (
        <div className="border-t border-card-border pt-4">
          <h3 className="mb-2 flex items-center gap-1.5 text-body-lg font-medium text-muted">
            <Pickaxe className="h-3.5 w-3.5" aria-hidden /> What is left in the ground here
          </h3>
          <ul className="space-y-1.5">
            {capacityRows.map((row) => {
              const used = row.capacity > 0 ? Math.min(1, row.desired / row.capacity) : 1;
              return (
                <li
                  key={row.resource}
                  className="rounded-lg border border-card-border bg-background/40 p-3"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate text-body-sm text-foreground">{row.resource}</span>
                    <span className="shrink-0 text-body-sm tabular-nums text-muted">
                      {fmtUnits(row.desired)} wanted / {fmtUnits(row.capacity)} available
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track">
                    <div
                      className={`h-full ${row.headroom < 0 ? "bg-error" : "bg-success"}`}
                      style={{ width: `${used * 100}%` }}
                    />
                  </div>
                  {row.headroom < 0 && (
                    <p className="mt-1.5 text-body-sm text-error">
                      Everyone here wants more than the ground holds. Your output is cut to fit.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <DetailsDisclosure>
        <dl className="space-y-1.5 text-body-sm">
          {inputBillSharePct != null && (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted">Your input bill, as a share of sales revenue</dt>
              <dd className="tabular-nums text-foreground">
                {formatPercent(inputBillSharePct, 1)}
              </dd>
            </div>
          )}
          {commodities.throughput && (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted">Share of your planned run the inputs allowed last turn</dt>
              <dd className="tabular-nums text-foreground">
                {fmtPct(commodities.throughput.applied)}
              </dd>
            </div>
          )}
          {commodities.commoditySupplyDemandBlendPct && (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted">Price blend (world / country / region)</dt>
              <dd className="tabular-nums text-foreground">
                {commodities.commoditySupplyDemandBlendPct.global}% /{" "}
                {commodities.commoditySupplyDemandBlendPct.national}% /{" "}
                {commodities.commoditySupplyDemandBlendPct.local}%
              </dd>
            </div>
          )}
        </dl>
      </DetailsDisclosure>
    </div>
  );
}

function CommodityLabel({
  flow,
  flowPrice,
}: {
  flow: CommodityFlow;
  flowPrice: (v: number) => string;
}) {
  if (!flow.priceAttribution) {
    return <span className="truncate text-body font-semibold text-foreground">{flow.label}</span>;
  }
  const attr = flow.priceAttribution;
  return (
    <InfoTooltip
      width={300}
      trigger={
        <span className="cursor-help truncate border-b border-dotted border-muted/40 text-body font-semibold text-foreground">
          {flow.label}
        </span>
      }
    >
      <p className="mb-1 font-semibold text-foreground">
        {flow.label} ({flowPrice(flow.marketPrice)})
      </p>
      <p className="text-body-sm text-muted">
        Global price drivers: inflation {signedPrice(attr.nominalInflation)}, market balance{" "}
        {signedPrice(attr.marketBalance)}, scarcity memory {signedPrice(attr.scarcityMemory)}, input
        pass-through {signedPrice(attr.producerInputCostPassThrough)}, lag{" "}
        {signedPrice(attr.adjustmentLag)}. Local country and regional conditions set the local price
        from this base.
      </p>
    </InfoTooltip>
  );
}

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function OwnSupplyNotes({ demands }: { demands: readonly CommodityFlow[] }) {
  const rows = demands.filter(
    (f): f is CommodityFlow & { ownSupply: NonNullable<CommodityFlow["ownSupply"]> } =>
      !!f.ownSupply && f.inputAvailability != null && f.inputAvailability < 0.999
  );
  if (rows.length === 0) return null;
  return (
    <details
      data-own-supply-notes
      className="rounded-lg border border-card-border bg-background/40 px-3 py-2 text-body-sm text-foreground"
    >
      <summary className="cursor-pointer">
        Your company makes {listNames(rows.map((f) => f.label))} too. Why it did not cover this
        plant
      </summary>
      {rows.map((f) => (
        <OwnSupplyNote key={f.commodity} label={f.label} ownSupply={f.ownSupply} />
      ))}
    </details>
  );
}

function OwnSupplyNote({
  label,
  ownSupply,
}: {
  label: string;
  ownSupply: NonNullable<CommodityFlow["ownSupply"]>;
}) {
  const where = listNames(ownSupply.sourceStateNames);
  const reasons = new Set(ownSupply.reasons);
  return (
    <div data-own-supply-note={ownSupply.reasons.join(" ")} className="mt-2">
      <p>
        <span className="font-semibold">{label}</span>, made in {where}:
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
        {reasons.has("local_only") && (
          <li>
            It is a local good. It stays in the region where it is made, so it cannot reach this
            plant.
          </li>
        )}
        {reasons.has("sold_first") && (
          <li>
            You chose to sell on the open market first, so outside buyers took{" "}
            {fmtUnits(ownSupply.output?.soldOutside ?? 0, 1)} a day before your sites got any.
            Choose own sites first in the CEO office to change that.
          </li>
        )}
        {reasons.has("used_by_own_sites") && (
          <li>Your own output of {label} was fully used by your other sites.</li>
        )}
        {reasons.has("made_only") && (
          <li>
            Your sites made only {fmtUnits(ownSupply.output?.made ?? 0, 1)} a day. This plant bought
            the rest on the market, and the market could not cover all of it.
          </li>
        )}
        {reasons.has("market_priority") && (
          <li>
            Your supply policy sells it on the market first. Choose own plants first in the CEO
            office to send it to your own plants before anyone else.
          </li>
        )}
        {reasons.has("no_route") && (
          <li>
            None of it was hauled to this region. Your own output only reaches another region along
            freight that actually ran for your company, so this plant bought from the world market
            instead.
          </li>
        )}
        {reasons.has("agreement_reserved") && (
          <li>
            A supply agreement covers part of what this plant needs. Your own plants do not fill
            that part, so when the contract delivers short, the gap is bought on the market.
          </li>
        )}
        {reasons.has("not_enough") && (
          <li>Some of your own output reached this region, but not enough to cover this plant.</li>
        )}
      </ul>
    </div>
  );
}

function ShortageDetail({
  flow,
  reading,
}: {
  flow: CommodityFlow;
  reading: NonNullable<CommodityFlow["inputReceipt"]>;
}) {
  const unit = flow.unit ? `${flow.unit}/day` : "per day";
  return (
    <p data-short-detail={flow.commodity} className="w-full text-body-sm text-muted">
      Last settled turn (turn {reading.turn}): needed {fmtUnits(reading.neededPerDay, 1)}, arrived{" "}
      {fmtUnits(reading.arrivedPerDay, 1)}, missing {fmtUnits(reading.missingPerDay, 1)} {unit}.
      {reading.blocker ? ` ${inputBlockerText(reading.blocker)}` : ""}
    </p>
  );
}

const BELOW_REGIONAL_TEXT: Record<
  NonNullable<NonNullable<NonNullable<CommodityFlow["outsideBuyers"]>["price"]>["belowRegional"]>,
  string
> = {
  ask_below_regional: "Your ask was under the regional price, so sales settled near your ask.",
  book_below_regional:
    "Buyers in your market paid less than the regional price, and sales settled at what they paid.",
  mixed_lanes:
    "Part of your sales went through markets priced under the regional price, which pulls the average down.",
};

function OutsideBuyers({
  reading,
  label,
  flowPrice,
}: {
  reading: NonNullable<CommodityFlow["outsideBuyers"]>;
  label: string;
  flowPrice: (v: number) => string;
}) {
  const { buyers, price } = reading;
  return (
    <div data-outside-buyers className="mt-2 border-t border-card-border pt-2">
      {price && (
        <>
          <p className="font-semibold text-foreground">Price paid</p>
          <p className="text-muted">
            Buyers paid {flowPrice(price.paidUnitPrice)} on average. Your ask was{" "}
            {flowPrice(price.askUnitPrice)}
            {price.bookUnitPrice != null && (
              <>, your market cleared at {flowPrice(price.bookUnitPrice)}</>
            )}
            , and the regional price is {flowPrice(price.regionalUnitPrice)} (
            {price.gapShare >= 0 ? "+" : ""}
            {fmtPct(price.gapShare, 1)} against it).
          </p>
          {price.belowRegional && (
            <p className="text-muted">{BELOW_REGIONAL_TEXT[price.belowRegional]}</p>
          )}
        </>
      )}
      <p className="mt-1 font-semibold text-foreground">Who bought {label}</p>
      {buyers.length === 0 ? (
        <p className="text-muted">No buyer breakdown was recorded for last turn.</p>
      ) : (
        <>
          {buyers.map((b) => (
            <p key={b.kind}>
              {b.name}: {fmtUnits(b.delivered, 1)} a day
            </p>
          ))}
          <p className="text-muted">
            {reading.basis === "plant"
              ? "Your plant's own sales last turn, by who bought them."
              : "Market-wide, from last turn's settlement, not only your plant."}
          </p>
        </>
      )}
    </div>
  );
}
