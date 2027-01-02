"use client";

import { MAX_PRODUCTION_WEAR } from "@/lib/market/producerMarket/rules/overproductionMaintenance";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { InfoTooltip } from "@/components/InfoTooltip";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Coins } from "lucide-react";
import Link from "next/link";
import {
  MONEY_PERIOD_FACTOR,
  MONEY_PERIOD_PER_LABEL,
  MONEY_PERIOD_SUFFIX,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import {
  listOutputs,
  outputSalesSplit,
  type OutputSale,
} from "@/lib/corporations/rules/outputSalesSplit";
import { outputPlacement } from "@/lib/corporations/rules/outputPlacement";
import { buildSectorProfitBridge } from "@/lib/corporations/rules/sectorMoneySummary";
import { unitsSoldShare } from "@/lib/corporations/fundedClearingReading";
import { DELIVERY_LIMITED_MIN_SHARE } from "@/components/corporation/plantsPresentation";
import {
  FREIGHT_CLASS_LABELS,
  freightClassAction,
  freightClassExplanation,
} from "@/lib/logistics/freightClass";
import { facilityPlural } from "@/lib/constants/facilityVocabulary";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type { CurrencyCode } from "@/lib/constants/currencies";
import DetailsDisclosure from "../components/DetailsDisclosure";
import UnsoldNote from "../components/UnsoldNote";
import type { UnsoldReading } from "@/lib/corporations/rules/unsoldReason";
import PeriodToggle from "../components/PeriodToggle";
import SiteModifiersDrawer from "../components/SiteModifiersDrawer";
import { fmtUnits, fmtPct } from "../lib/plants";
import type { PlantsData, Financials, CorporationRef, Margins } from "../types";

interface MarketMoneyPanelProps {
  plants: PlantsData;
  /** Drives the facility noun in the cost lines. */
  sectorType: OperatingSectorType;
  financials: Financials | null;
  corporation: CorporationRef;
  /** Site margin/modifier data for the docked Site Modifiers drawer. */
  margins?: Margins | null;
  stateName?: string;
  /**
   * Number of distinct outputs. Above one, the average sale price blends
   * products that can be priced far apart and is labelled as covering all.
   */
  outputCount?: number;
  /** Each product this site makes, with its own sold share and unsold reading. */
  outputs?: readonly (OutputSale & { unsold?: UnsoldReading })[];
  /** CEO only: jump to the Operations tab's Pricing panel. */
  onOpenPricing?: () => void;
}

/**
 * Market and money panel: compact Per turn | Daily | Annual toggle, unit
 * economics + build payback strip, grouped Revenue / Operating costs /
 * Operating profit + Subsidy & Internal Supply bridge, and docked Site Modifiers.
 */
export default function MarketMoneyPanel({
  plants,
  sectorType,
  financials,
  corporation,
  margins,
  stateName,
  outputCount,
  outputs,
  onOpenPricing,
}: MarketMoneyPanelProps) {
  const t = useTranslations("corporations.sectorInvestment");
  const supplyText = useTranslations("corporations.internalSupply");
  const [period, setPeriod] = useState<MoneyPeriod>("turn");

  const sites = facilityPlural(sectorType);
  const { formatAmount, formatPrice, toInternalFrom } = useCurrency();
  const liquidCode = (corporation.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const money = (anchor: number) => formatAmount(anchor, liquidCode);
  const unitMoney = (anchor: number) => formatPrice(anchor, liquidCode);
  const corpMoney = (val: number) =>
    formatAmount(liquidCode ? toInternalFrom(val, liquidCode) : val, liquidCode);

  const factor = MONEY_PERIOD_FACTOR[period];
  const suffix = MONEY_PERIOD_SUFFIX[period];
  const perLabel = MONEY_PERIOD_PER_LABEL[period];
  const periodMoney = (dailyAnchor: number) => `${money(dailyAnchor * factor)}${suffix}`;

  const pnl = plants.pnl;
  const truth = plants.truth ?? null;
  const settlement = plants.settledOffer;
  const offered = settlement?.offered ?? plants.producedUnits ?? 0;
  const sold = settlement?.sold ?? plants.soldUnits ?? 0;
  const unsold = settlement?.unsold ?? plants.unsoldUnits ?? 0;
  const ownSite = settlement?.ownSites ?? plants.ownSiteUnits ?? 0;
  const sellingShare = settlement ? unitsSoldShare(offered, sold) : (truth?.soldFraction ?? null);
  const split = outputSalesSplit(outputs);
  // The strongest per-product reason a player can act on ("you asked X, buyers
  // paid Y"), so the Overview alert says why and where to fix it, not just
  // that output went unsold.
  const unsoldReading = (() => {
    let worst: { label: string; unsold: UnsoldReading } | null = null;
    for (const o of outputs ?? []) {
      if (!o.unsold || !(o.unsold.unsoldShare > 0)) continue;
      if (!worst || o.unsold.unsoldShare > worst.unsold.unsoldShare) {
        worst = { label: o.label, unsold: o.unsold };
      }
    }
    return worst;
  })();
  const hasUnfilledOrders = plants.buildDemand?.some((row) => (row.unmet ?? 0) > 0) ?? false;
  const placement = outputPlacement({
    sold: sellingShare,
    ownSites: offered > 0 ? ownSite / offered : 0,
  });

  const deliveryLimited = truth?.deliveryLimitedFraction ?? 0;
  const deliveryLimitedShown = deliveryLimited > DELIVERY_LIMITED_MIN_SHARE;
  const deliveryLimitedUnits = Math.round(offered * deliveryLimited);
  const deliveryClass = truth?.deliveryLimitedFreightClass ?? null;
  const deliveryLabel = deliveryClass ? FREIGHT_CLASS_LABELS[deliveryClass] : "Delivery";
  const deliveryExplanation = deliveryClass
    ? freightClassExplanation(deliveryClass)
    : "The delivery network could not carry it to buyers outside this state.";
  const deliveryAction = deliveryClass
    ? freightClassAction(deliveryClass)
    : "Add logistics capacity in this state, or site production nearer buyers.";

  const policyAnchor = pnl.policyAnchor ?? 0;
  const policyStack = plants.policyStack ?? [];
  const hasPolicy = policyAnchor !== 0;
  const statement = pnl.statement;
  const otherSplit = pnl.otherBreakdown ?? null;

  const costLines: { key: string; label: string; value: number; help: string }[] = [
    ...(statement
      ? [
          {
            key: "stockCredit",
            label: "Stock credit for unsold output",
            value: -statement.inventoryCredit,
            help: "Production cost retained as stock, separate from sales income.",
          },
          {
            key: "supportCredit",
            label: "Transition support",
            value: -statement.supportCredit,
            help: "Support received by this site, separate from sales income.",
          },
        ].filter((line) => line.value !== 0)
      : []),
    ...(pnl.internalSupplyChargeAnchor
      ? [
          {
            key: "internal-transfer-charge",
            label: supplyText("transferCharge"),
            value: pnl.internalSupplyChargeAnchor,
            help: supplyText("transferChargeNote"),
          },
        ]
      : []),
    {
      key: "inputs",
      label: "Inputs used",
      value: pnl.inputsAnchor,
      help: `What the materials and services your ${sites} used cost when they were bought. Goods your own sites sent here cost nothing in this line: they are transfers inside the company.`,
    },
    ...(pnl.groupSupplyRebateReceivedAnchor
      ? [
          {
            key: "group-supply-rebate",
            label: supplyText("groupRebateReceived"),
            value: -pnl.groupSupplyRebateReceivedAnchor,
            help: supplyText("groupRebateReceivedNote"),
          },
        ]
      : []),
    {
      key: "labour",
      label: "Wages",
      value: pnl.labourAnchor,
      help: "Pay for the workers staffing this capacity.",
    },
    {
      key: "upkeep",
      label: `Upkeep on idle ${sites}`,
      value: pnl.upkeepAnchor,
      help: "Capacity you own but did not run still costs money to hold. Mothballing cuts this further.",
    },
    {
      key: "compliance",
      label: "Regulation",
      value: pnl.complianceAnchor,
      help: "Extra cost the regulator puts on a sector that dominates its market.",
    },
    ...(hasPolicy
      ? [
          {
            key: "policy",
            label: "Policy, tax and support",
            value: -policyAnchor,
            help: "Everything that helps or hurts this sector without being a thing it buys: subsidies, tariffs, tech, the condition of the state it sits in, and any live crisis.",
          },
        ]
      : []),
    ...(pnl.freightCostAnchor
      ? [
          {
            key: "freight",
            label: "Freight charges",
            value: pnl.freightCostAnchor,
            help: "Shipping paid for inbound commodities, billed separately from plant operating costs.",
          },
        ]
      : []),
    ...(pnl.internalSupplyDiscountAnchor
      ? [
          {
            key: "internal-supply",
            label: supplyText(pnl.internalSupplyDiscountAnchor < 0 ? "plantCredit" : "plantCharge"),
            value: pnl.internalSupplyDiscountAnchor,
            help: supplyText("plantDiscountNote"),
          },
        ]
      : []),
    ...(otherSplit
      ? [
          {
            key: "overhead",
            label: otherSplit.overheadAnchor < 0 ? "Overhead credit" : "Overheads and distribution",
            value: otherSplit.overheadAnchor,
            help:
              otherSplit.overheadAnchor < 0
                ? "The sector's own overhead came out below the named costs this turn, so the difference is a credit."
                : "Overheads, distribution, insurance and rent.",
          },
          {
            key: "stock-carry",
            label: "Stock carrying cost",
            value: otherSplit.inventoryCarryAnchor,
            help: "The cost of holding unsold output in stock.",
          },
          {
            key: "events",
            label:
              otherSplit.eventsAnchor < 0
                ? "Crisis and disaster credit"
                : "Crisis and disaster losses",
            value: otherSplit.eventsAnchor,
            help: "Losses from disasters and live crises, net of any own-site transfer credit.",
          },
          {
            key: "site-running",
            label: "Site running costs",
            value: otherSplit.siteRunningAnchor ?? 0,
            help: "The running bill for the sites themselves (rent, maintenance, upkeep on the running part), excluding idle upkeep above.",
          },
          ...(otherSplit.productionWear != null
            ? [
                {
                  key: "overproduction-maintenance",
                  label: "Overproduction maintenance",
                  value: otherSplit.overproductionMaintenanceAnchor ?? 0,
                  help: `Wear is ${otherSplit.productionWear.toFixed(1)} of ${MAX_PRODUCTION_WEAR}. Actual output above the normal plan adds wear. Normal or idle turns reduce it.`,
                },
              ]
            : []),
          {
            key: "minor-input-premium",
            label: "Premium for missing minor inputs",
            value: otherSplit.minorInputPremiumAnchor ?? 0,
            help: "Extra paid for small inputs the plant had to run without.",
          },
          {
            key: "inventory-write-off",
            label: "Unused inputs written off",
            value: otherSplit.inventoryWriteOffAnchor ?? 0,
            help: "Bought inputs that went unused and lost their value this turn.",
          },
          {
            key: "management-overhead",
            label: "Management overhead (company size cost)",
            value: otherSplit.managementOverheadAnchor ?? 0,
            help: "A share of this site's sales charged for the size of the whole company. Part of it buys software, consulting and other services from other companies.",
          },
          {
            key: "dominance-cost",
            label: "Dominance cost",
            value: otherSplit.dominanceCostAnchor ?? 0,
            help: "Extra running cost because your company holds more than half of this sector in the state. It goes to the national Treasury.",
          },
        ].filter(
          (line) => line.key === "overproduction-maintenance" || Math.round(line.value) !== 0
        )
      : []),
    ...(!otherSplit || Math.round(otherSplit.remainderAnchor) !== 0
      ? [
          {
            key: "other",
            label: otherSplit
              ? otherSplit.managementOverheadRecorded === false
                ? "Management overhead and growth spend difference"
                : "Rounding and other small items"
              : "Other running costs",
            value: otherSplit ? otherSplit.remainderAnchor : pnl.otherOperatingAnchor,
            help: otherSplit
              ? otherSplit.managementOverheadRecorded === false
                ? "This turn was recorded before management overhead was stored separately. The next turn itemises it."
                : "What the lines above leave over, so they add up to the profit the turn booked. A positive amount here is a credit."
              : "Overheads, distribution, insurance and rent, plus any disaster losses not itemised above.",
          },
        ]
      : []),
    {
      key: "growth",
      label: "Growth and building (excludes construction paid when ordered)",
      value: pnl.growthAndBuildAnchor,
      help: "What you spend expanding this sector. New facilities are paid in full when ordered, so that cash shows under construction in progress.",
    },
  ].filter((line) => Math.abs(line.value) >= 0.005);

  const grossCosts = costLines.reduce((sum, line) => sum + Math.max(0, line.value), 0);
  const credits = costLines.reduce((sum, line) => sum + Math.min(0, line.value), 0);
  const totalCosts = grossCosts + credits;
  const signedCost = (dailyValue: number) =>
    dailyValue < 0 ? `+ ${money(-dailyValue * factor)}` : `− ${money(dailyValue * factor)}`;

  const bridge = buildSectorProfitBridge({
    operatingProfit: pnl.profitAnchor,
    subsidyReceived: pnl.subsidyReceivedAnchor ?? 0,
    rivalPayout: pnl.rivalPayoutAnchor ?? 0,
    ownSiteOutputMemo: pnl.ownSiteMemoAnchor ?? 0,
  });
  const opMarginPct =
    pnl.revenueAnchor > 0
      ? Math.round((bridge.operatingProfit / pnl.revenueAnchor) * 1000) / 10
      : null;

  const runUnitPrice = plants.runReport?.unitPrice ?? null;
  const directMat = plants.runReport?.unitMaterials ?? 0;
  const directWages = plants.runReport?.unitWages ?? 0;
  const directSite = plants.runReport?.unitSite ?? 0;
  const directOwnSite = plants.runReport?.unitOwnSiteCharge ?? 0;
  const directUnitCost = directMat + directWages + directSite + directOwnSite;
  const hasDirectBar = runUnitPrice != null && runUnitPrice > 0 && directUnitCost > 0;
  const directScale = Math.max(runUnitPrice ?? 0, directUnitCost) || 1;
  const directMargin = runUnitPrice != null ? runUnitPrice - directUnitCost : null;

  const paybackTurns = truth?.breakEven.status === "turns" ? truth.breakEven.turns : null;
  const cipRemaining = plants.constructionInProgressAnchor ?? 0;

  return (
    <div className="space-y-5 rounded-xl border border-card-border bg-card p-4 shadow-card sm:p-6">
      {/* Header with compact timescale toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex items-center gap-2 text-heading font-bold text-foreground">
            <Coins className="h-4 w-4 text-muted" aria-hidden />
            Market and money
          </h2>
          {settlement && (
            <span className="rounded-md border border-card-border bg-background px-2 py-0.5 text-body-sm tabular-nums text-muted">
              Turn {settlement.turn}
            </span>
          )}
        </div>
        <PeriodToggle period={period} onChange={setPeriod} />
      </div>

      {/* Unsold / delivery-limited alert when relevant */}
      {unsold > 0 && (
        <div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-foreground">
          <p>
            {fmtUnits(unsold)} units went unsold.{" "}
            {deliveryLimitedShown ? (
              <>
                <strong>{deliveryLabel} limited:</strong> About{" "}
                {fmtUnits(Math.min(deliveryLimitedUnits, unsold))} of them had buyers in other
                states but could not reach them. {deliveryExplanation} Cutting production does not
                fix that. {deliveryAction}
              </>
            ) : split ? (
              <>
                {`Most of it was ${listOutputs(split.stuck)}. ${listOutputs(split.selling)} ${split.selling.some((o) => o.ownSites) ? "found buyers or fed your sites" : "found buyers"}. Check Market & supply for each product.`}
              </>
            ) : hasUnfilledOrders ? (
              <>
                Paid orders went unfilled. Check Market &amp; supply for the orders and sales by
                product.
              </>
            ) : (plants.demandGapUnits ?? 0) >= 1 ? (
              <>{t("mixedOutputAppetite")}</>
            ) : (
              <>
                The market for what you make is oversupplied right now, so buyers took all they
                needed and no more. Lower your price to win share from rivals, and hold off building
                until more of your output sells.
              </>
            )}
          </p>
          {!deliveryLimitedShown && unsoldReading && (
            <UnsoldNote
              unsold={unsoldReading.unsold}
              label={unsoldReading.label}
              share={fmtPct(unsoldReading.unsold.unsoldShare)}
              money={(v) => formatPrice(v)}
            />
          )}
          {onOpenPricing && (
            <button
              type="button"
              onClick={onOpenPricing}
              className="mt-2 text-body-sm font-semibold text-primary hover:underline"
            >
              Adjust your pricing
            </button>
          )}
        </div>
      )}
      {placement != null && placement.unsold > 0.5 && !split && !hasUnfilledOrders && (
        <p className="text-body-sm text-muted">
          {deliveryLimitedShown
            ? "The rest of the shortfall is demand. Output beyond what buyers need goes unsold, and extra sales have to be won from rivals on price."
            : "This market is oversupplied. Output beyond what buyers need goes unsold, and extra sales have to be won from rivals on price."}
        </p>
      )}

      {/* Part A: Unit economics + Build payback */}
      {(truth || hasDirectBar || pnl.avgSalePriceAnchor != null) && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-2.5 rounded-lg border border-card-border bg-background/50 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <InfoTooltip
                width={270}
                trigger={
                  <span className="cursor-help border-b border-dotted border-muted/40 text-body-sm font-semibold text-foreground">
                    Average per unit produced
                  </span>
                }
              >
                <p className="text-body-sm text-muted">
                  Totals below divided across every unit produced. Unsold and own-site units carry
                  their share of materials, wages, upkeep and overheads.
                </p>
              </InfoTooltip>
              {directMargin != null && (
                <span
                  className={`shrink-0 whitespace-nowrap text-body-sm font-bold tabular-nums ${
                    directMargin >= 0 ? "text-success" : "text-error"
                  }`}
                >
                  {directMargin >= 0 ? "+" : "-"}
                  {unitMoney(Math.abs(directMargin))}/sold
                </span>
              )}
            </div>

            {hasDirectBar ? (
              <div className="space-y-1.5 text-body-sm">
                <div className="flex items-center gap-2">
                  <span className="w-20 shrink-0 whitespace-nowrap text-muted">Sale price</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-track">
                    <div
                      className="h-full rounded-full bg-success"
                      style={{ width: `${Math.min(100, (runUnitPrice / directScale) * 100)}%` }}
                    />
                  </div>
                  <span className="shrink-0 whitespace-nowrap text-right font-semibold tabular-nums text-foreground">
                    {unitMoney(runUnitPrice)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-20 shrink-0 whitespace-nowrap text-muted">Direct cost</span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-track">
                    <div
                      className="h-full rounded-full bg-error/80"
                      style={{ width: `${Math.min(100, (directUnitCost / directScale) * 100)}%` }}
                    />
                  </div>
                  <span className="shrink-0 whitespace-nowrap text-right font-semibold tabular-nums text-error">
                    {unitMoney(directUnitCost)}
                  </span>
                </div>
              </div>
            ) : (
              <p
                className={`text-body-lg font-bold tabular-nums ${
                  truth?.receivedPerUnitAnchor != null &&
                  truth?.costPerUnitAnchor != null &&
                  truth.receivedPerUnitAnchor < truth.costPerUnitAnchor
                    ? "text-warning"
                    : "text-foreground"
                }`}
              >
                {truth?.receivedPerUnitAnchor != null && truth?.costPerUnitAnchor != null
                  ? `revenue ${unitMoney(truth.receivedPerUnitAnchor)}, cost ${unitMoney(truth.costPerUnitAnchor)}`
                  : pnl.avgSalePriceAnchor != null
                    ? `${unitMoney(pnl.avgSalePriceAnchor)} avg sale`
                    : "n/a"}
              </p>
            )}

            {hasDirectBar &&
              truth?.receivedPerUnitAnchor != null &&
              truth?.costPerUnitAnchor != null && (
                <p className="border-t border-card-border/70 pt-2 text-body-sm tabular-nums text-muted">
                  All-in per unit produced: revenue {unitMoney(truth.receivedPerUnitAnchor)}, cost{" "}
                  {unitMoney(truth.costPerUnitAnchor)}
                </p>
              )}
            {!hasDirectBar && pnl.avgSalePriceAnchor != null && (
              <p className="text-body-sm text-muted">
                {outputCount != null && outputCount > 1
                  ? "Blended avg sale price: "
                  : "Avg sale price: "}
                <span className="font-semibold tabular-nums text-foreground">
                  {unitMoney(pnl.avgSalePriceAnchor)}
                </span>
              </p>
            )}
          </div>

          {truth && (
            <div className="space-y-2.5 rounded-lg border border-card-border bg-background/50 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <InfoTooltip
                  width={270}
                  trigger={
                    <span className="cursor-help border-b border-dotted border-muted/40 text-body-sm font-semibold text-foreground">
                      Break even on builds under way
                    </span>
                  }
                >
                  <p className="text-body-sm text-muted">
                    Remaining money spent on unfinished builds divided by current operating profit
                    per turn.
                  </p>
                </InfoTooltip>
              </div>
              <div className="space-y-1">
                <p
                  className={`text-body-lg font-bold tabular-nums ${
                    truth.breakEven.status === "profitable_now"
                      ? "text-success"
                      : truth.breakEven.status === "turns"
                        ? "text-foreground"
                        : "text-warning"
                  }`}
                >
                  {truth.breakEven.status === "profitable_now"
                    ? "Profitable now"
                    : paybackTurns != null
                      ? `${fmtUnits(paybackTurns)} ${paybackTurns === 1 ? "turn" : "turns"}`
                      : "Not at current fills"}
                </p>
                <p className="text-body-sm tabular-nums text-muted">
                  {paybackTurns != null && cipRemaining > 0 && pnl.profitAnchor > 0
                    ? `${money(cipRemaining)} remaining / ${money(pnl.profitAnchor * MONEY_PERIOD_FACTOR.turn)} per turn`
                    : truth.breakEven.status === "profitable_now"
                      ? cipRemaining > 0
                        ? "Operating profit covers active build spend"
                        : "No unfinished build costs waiting to pay back"
                      : "Current operating profit does not cover build spend"}
                </p>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-track">
                <div
                  className={`h-full rounded-full ${
                    truth.breakEven.status === "profitable_now"
                      ? "bg-success"
                      : truth.breakEven.status === "turns"
                        ? "bg-primary"
                        : "bg-warning"
                  }`}
                  style={{
                    width:
                      truth.breakEven.status === "profitable_now"
                        ? "100%"
                        : paybackTurns != null
                          ? `${Math.max(12, Math.min(95, Math.round(100 / Math.max(1, paybackTurns / 6))))}%`
                          : "15%",
                  }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Part B: Reconciled accounting statement */}
      <div className="space-y-4">
        {/* Revenue band */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between border-b border-card-border pb-1 text-body-sm font-semibold uppercase tracking-wider text-muted">
            <span>Revenue</span>
            <span>{perLabel}</span>
          </div>
          {(pnl.revenueEffects || !!pnl.groupSupplyRebatePaidAnchor) && (
            <>
              <Row
                label="Sales to buyers"
                value={money(
                  ((pnl.revenueEffects
                    ? (pnl.salesRevenueAnchor ?? 0)
                    : pnl.revenueAnchor - (pnl.internalSupplyIncomeAnchor ?? 0)) +
                    (pnl.groupSupplyRebatePaidAnchor ?? 0)) *
                    factor
                )}
                tone="success"
                help="What buyers paid for what you sold, before the adjustments below."
              />
              {!!pnl.groupSupplyRebatePaidAnchor && (
                <Row
                  label={supplyText("groupRebatePaid")}
                  value={`− ${money(pnl.groupSupplyRebatePaidAnchor * factor)}`}
                  tone="error"
                  indent
                  help={supplyText("groupRebatePaidNote")}
                />
              )}
              {(pnl.revenueEffects ?? []).map((effect) => (
                <Row
                  key={effect.key}
                  label={effect.label}
                  value={`${effect.anchor >= 0 ? "+ " : "− "}${money(Math.abs(effect.anchor * factor))}`}
                  tone={effect.anchor >= 0 ? "success" : "error"}
                  indent
                  help="Applied to the revenue you sold this turn. Sales plus these lines is your total revenue."
                />
              ))}
            </>
          )}
          {!!pnl.internalSupplyIncomeAnchor && (
            <Row
              label={supplyText("transferIncome")}
              value={money(pnl.internalSupplyIncomeAnchor * factor)}
              tone="success"
              indent
              help={supplyText("transferIncomeNote")}
            />
          )}
          <div className="border-t border-card-border/70 pt-1.5">
            <Row
              label={`Total revenue (${perLabel})`}
              value={money(pnl.revenueAnchor * factor)}
              tone="success"
              bold
              help="Income from outside buyers after revenue adjustments, plus any internal supply income allocated by your own sites."
            />
          </div>
        </div>

        {/* Operating costs band */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between border-b border-card-border pb-1 text-body-sm font-semibold uppercase tracking-wider text-muted">
            <span>Operating costs</span>
            <span>{perLabel}</span>
          </div>
          {costLines.map((l) => (
            <Row
              key={l.key}
              label={l.label}
              value={signedCost(l.value)}
              tone={l.value < 0 ? "success" : "error"}
              help={l.help}
            />
          ))}
          {hasPolicy && policyStack.length > 0 && (
            <details className="ml-4 rounded-lg border border-card-border bg-card-muted/30 px-3 py-2">
              <summary className="cursor-pointer text-body-sm text-muted">
                What is in policy, tax and support
              </summary>
              <div className="mt-2 space-y-1">
                {policyStack.map((r) => (
                  <div key={r.key} className="flex items-center justify-between text-body-sm">
                    <span className="text-muted">
                      {r.label}{" "}
                      <span className="tabular-nums opacity-70">
                        {r.pp > 0 ? "+" : ""}
                        {r.pp.toFixed(1)}pp
                      </span>
                    </span>
                    <span
                      className={`tabular-nums ${r.anchor >= 0 ? "text-success" : "text-error"}`}
                    >
                      {r.anchor >= 0 ? "+ " : "− "}
                      {money(Math.abs(r.anchor * factor))}
                    </span>
                  </div>
                ))}
                <div className="flex items-center justify-between border-t border-card-border pt-1.5 text-body-sm font-semibold">
                  <span className="text-foreground">Total</span>
                  <span
                    className={`tabular-nums ${policyAnchor >= 0 ? "text-success" : "text-error"}`}
                  >
                    {policyAnchor >= 0 ? "+ " : "− "}
                    {money(Math.abs(policyAnchor * factor))}
                  </span>
                </div>
              </div>
            </details>
          )}
          {credits < 0 && (
            <div className="space-y-1 border-t border-card-border/70 pt-1.5">
              <Row
                label="Gross costs"
                value={signedCost(grossCosts)}
                tone="error"
                help="All expenses before credits are applied."
              />
              <Row
                label="Credits against costs"
                value={signedCost(credits)}
                tone="success"
                help="Amounts that offset the expenses above."
              />
            </div>
          )}
          <div className="flex items-center justify-between border-t border-card-border/70 pt-1.5">
            <span className="text-body-sm font-medium text-muted">
              {credits < 0 ? "Net costs after credits" : "Total costs"}
            </span>
            <span className="text-body-sm font-semibold tabular-nums text-muted">
              {signedCost(totalCosts)}
            </span>
          </div>
        </div>

        {/* Operating profit & Subsidy bridge */}
        <div
          className="space-y-2 rounded-lg border border-card-border bg-background/60 p-4"
          data-testid="profit-bridge"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <InfoTooltip
                width={280}
                trigger={
                  <span className="cursor-help border-b border-dotted border-muted/40 text-body font-bold text-foreground">
                    Operating profit (from sales)
                  </span>
                }
              >
                <p className="text-body-sm text-muted">
                  Total revenue minus total operating costs above. Corporation-level costs and tax
                  are settled on the corporation page.
                </p>
              </InfoTooltip>
              {opMarginPct != null && (
                <span className="text-body-sm font-semibold tabular-nums text-muted">
                  {opMarginPct.toFixed(1)}% margin
                </span>
              )}
            </div>
            <span
              className={`text-body font-bold tabular-nums ${
                bridge.operatingProfit >= 0 ? "text-success" : "text-error"
              }`}
              data-testid="operating-profit-value"
            >
              {periodMoney(bridge.operatingProfit)}
            </span>
          </div>

          {(bridge.subsidyReceived > 0 || bridge.rivalPayout > 0) && (
            <div className="space-y-2 border-t border-card-border/70 pt-2">
              {bridge.subsidyReceived > 0 && (
                <div className="flex items-center justify-between gap-2 text-body-sm">
                  <InfoTooltip
                    width={270}
                    trigger={
                      <span className="cursor-help border-b border-dotted border-muted/40 text-muted">
                        + Government subsidy received
                      </span>
                    }
                  >
                    <p className="text-body-sm text-muted">
                      Paid by the government from its sector subsidy budget on top of sales profit.
                    </p>
                  </InfoTooltip>
                  <span
                    className="font-semibold tabular-nums text-success"
                    data-testid="subsidy-received-value"
                  >
                    + {periodMoney(bridge.subsidyReceived)}
                  </span>
                </div>
              )}
              {bridge.rivalPayout > 0 && (
                <div className="flex items-center justify-between gap-2 text-body-sm">
                  <InfoTooltip
                    width={270}
                    trigger={
                      <span className="cursor-help border-b border-dotted border-muted/40 text-muted">
                        + Share of monopoly charges
                      </span>
                    }
                  >
                    <p className="text-body-sm text-muted">
                      Dominant companies pay a monopoly charge. Part of it goes to smaller companies
                      in the same country, with the most for those in the same sector.
                    </p>
                  </InfoTooltip>
                  <span
                    className="font-semibold tabular-nums text-success"
                    data-testid="rival-payout-value"
                  >
                    + {periodMoney(bridge.rivalPayout)}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 border-t border-card-border pt-2">
                <span className="text-body font-bold text-foreground">
                  Total sector cash profit
                </span>
                <span
                  className={`text-body-lg font-bold tabular-nums ${
                    bridge.totalSectorCashProfit >= 0 ? "text-success" : "text-error"
                  }`}
                  data-testid="total-cash-profit-value"
                >
                  {periodMoney(bridge.totalSectorCashProfit)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Own-site internal supply memo bridge */}
        {bridge.ownSiteOutputMemo > 0 && (
          <div
            className="space-y-1.5 rounded-lg border border-dashed border-card-border bg-background/30 px-4 py-3 text-body-sm"
            data-testid="internal-supply-bridge"
          >
            <div className="flex items-center justify-between gap-2">
              <InfoTooltip
                width={280}
                trigger={
                  <span className="cursor-help border-b border-dotted border-muted/40 text-muted">
                    + {supplyText("ownSiteMemo")}
                  </span>
                }
              >
                <p className="text-muted">{supplyText("ownSiteMemoNote")}</p>
              </InfoTooltip>
              <span
                className="font-semibold tabular-nums text-foreground"
                data-testid="own-site-memo-value"
              >
                + {periodMoney(bridge.ownSiteOutputMemo)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-dashed border-card-border pt-1.5 font-semibold">
              <span className="text-foreground">Total value incl. internal supply (memo)</span>
              <span className="tabular-nums text-foreground" data-testid="total-value-memo">
                {periodMoney(bridge.totalValueInclInternalMemo)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Part C: Docked 3-channel Site Modifiers drawer */}
      {margins && (
        <SiteModifiersDrawer
          margins={margins}
          pnl={pnl}
          period={period}
          formatAnchor={money}
          stateName={stateName}
        />
      )}

      {corporation.isStateOwned && (
        <div className="rounded-lg border border-gold/30 bg-gold/5 px-3 py-2.5 text-body-sm">
          <p className="font-semibold text-foreground">From sector profit to the national budget</p>
          <p className="mt-1 text-muted">
            This is one sector&apos;s operating result, not the treasury payment. The National
            Corporation combines all sectors, applies corporation-wide costs and its retention
            share, then remits what remains.
          </p>
          <Link
            href={`/corporation/${corporation._id}?tab=overview`}
            className="mt-1.5 inline-flex font-medium text-primary hover:underline"
          >
            See corporation budget flow
          </Link>
        </div>
      )}

      <DetailsDisclosure>
        <dl className="space-y-1.5 text-body-sm">
          <DetailRow
            label="Total revenue / turn (1 hour)"
            value={money(pnl.revenueAnchor * MONEY_PERIOD_FACTOR.turn)}
          />
          <DetailRow
            label="Total revenue / financial day (24 turns)"
            value={money(pnl.revenueAnchor * MONEY_PERIOD_FACTOR.daily)}
          />
          <DetailRow
            label="Total revenue / game year (48 turns)"
            value={money(pnl.revenueAnchor * MONEY_PERIOD_FACTOR.annual)}
          />
          <DetailRow
            label="Operating profit per unit made (all costs, all units made)"
            value={pnl.profitPerUnitAnchor == null ? "n/a" : unitMoney(pnl.profitPerUnitAnchor)}
          />
          <DetailRow
            label="Of which disasters and one-off events"
            value={money(pnl.financialEventsAnchor * factor)}
          />
          {financials && (
            <>
              <DetailRow
                label="Income tax assessment turn"
                value={
                  financials.taxAssessmentTurn == null
                    ? "n/a"
                    : String(financials.taxAssessmentTurn)
                }
              />
              <DetailRow
                label="Corporation overhead charged here"
                value={
                  financials.corpOverheadShare == null
                    ? "n/a"
                    : corpMoney(financials.corpOverheadShare)
                }
              />
              <DetailRow
                label="Taxable income"
                value={
                  financials.taxableIncome == null ? "n/a" : corpMoney(financials.taxableIncome)
                }
              />
              <DetailRow
                label={`Federal tax assessed (${financials.federalTaxRate}%)`}
                value={
                  financials.federalTaxApprox == null
                    ? "n/a"
                    : corpMoney(financials.federalTaxApprox)
                }
              />
              <DetailRow
                label={`Regional tax assessed (${financials.stateTaxRate}%)`}
                value={
                  financials.stateTaxApprox == null ? "n/a" : corpMoney(financials.stateTaxApprox)
                }
              />
            </>
          )}
        </dl>
        <p className="mt-2 text-body-sm text-muted">
          A plus sign marks a credit. Operating cost lines reconcile to booked operating profit.
          Company overhead and income tax assessments are shown separately.
        </p>
      </DetailsDisclosure>
    </div>
  );
}

function Row({
  label,
  value,
  help,
  tone,
  bold = false,
  indent = false,
}: {
  label: string;
  value: string;
  help: string;
  tone: "success" | "error";
  bold?: boolean;
  indent?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-3 ${indent ? "pl-3 text-body-sm" : "text-body"}`}
    >
      <InfoTooltip
        width={280}
        trigger={
          <span
            className={`cursor-help border-b border-dotted border-muted/40 ${
              bold ? "font-semibold text-foreground" : "text-muted"
            }`}
          >
            {label}
          </span>
        }
      >
        <p className="mb-1 font-semibold text-foreground">{label}</p>
        <p className="text-muted">{help}</p>
      </InfoTooltip>
      <span
        className={`shrink-0 tabular-nums ${bold ? "font-bold" : "font-medium"} ${
          tone === "success" ? "text-success" : "text-error"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className="tabular-nums text-foreground">{value}</dd>
    </div>
  );
}
