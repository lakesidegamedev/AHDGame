"use client";

import { largestRemainderAllocate } from "@/lib/redistricting/budget";

import { outputPlacement } from "@/lib/corporations/rules/outputPlacement";
import {
  listOutputs,
  outputSalesSplit,
  type OutputSale,
} from "@/lib/corporations/rules/outputSalesSplit";
import { useTranslations } from "next-intl";
import { InfoTooltip } from "@/components/InfoTooltip";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Coins } from "lucide-react";
import Link from "next/link";
import { MONEY_PERIOD_FACTOR } from "@/lib/constants/moneyTimescale";
import type { PlantsData, Financials, CorporationRef } from "../types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import DetailsDisclosure from "../components/DetailsDisclosure";
import { fmtUnits, fmtPct, PLANTS_CLOCK_NOTE } from "../lib/plants";
import { TURNS_PER_DAY, type OperatingSectorType } from "@/lib/constants/corporationsClient";
import { facilityPlural } from "@/lib/constants/facilityVocabulary";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import { unitsSoldShare } from "@/lib/corporations/fundedClearingReading";
import { SOLD_SHARE_POOL_NOTE } from "@/lib/corporations/rules/soldShareReading";
import { DELIVERY_LIMITED_MIN_SHARE } from "@/components/corporation/plantsPresentation";
import {
  FREIGHT_CLASS_LABELS,
  freightClassAction,
  freightClassExplanation,
} from "@/lib/logistics/freightClass";

interface MarketMoneyPanelProps {
  plants: PlantsData;
  /** Drives the facility noun in the cost lines. */
  sectorType: OperatingSectorType;
  financials: Financials | null;
  corporation: CorporationRef;
  /**
   * Number of distinct outputs. Above one, the average sale price blends
   * products that can be priced far apart and is labelled as covering all.
   */
  outputCount?: number;
  /** Each product this site makes, with its own sold share. */
  outputs?: readonly OutputSale[];
}

/**
 * Market and money panel.
 *
 * Chain: offered -> sold -> unsold -> revenue -> each physical cost -> profit.
 * Every cost line comes from the SAME operating bill the turn engine charged,
 * so `revenue - sum(lines) = profit` holds exactly. "Other running costs" is
 * the residual by construction.
 *
 * The residual is SIGNED: subsidies and negative calibration can push the
 * operating bill below named costs, so it renders as a credit with "+".
 */
export default function MarketMoneyPanel({
  plants,
  sectorType,
  financials,
  corporation,
  outputCount,
  outputs,
}: MarketMoneyPanelProps) {
  const t = useTranslations("corporations.sectorInvestment");
  const supplyText = useTranslations("corporations.internalSupply");
  const sites = facilityPlural(sectorType);
  const { formatAmount, formatPrice, toInternalFrom } = useCurrency();
  const liquidCode = (corporation.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const money = (anchor: number) => formatAmount(anchor, liquidCode);
  // Per-unit figures are often well under $1 (plants mixPrice). formatAmount
  // rounds to whole currency units and painted "$0" on a real ~$0.05 sale
  // (ticket #1026). formatPrice keeps cent / sub-cent precision.
  const unitMoney = (anchor: number) => formatPrice(anchor, liquidCode);
  const pnl = plants.pnl;
  const truth = plants.truth ?? null;

  const corpMoney = (val: number) =>
    formatAmount(liquidCode ? toInternalFrom(val, liquidCode) : val, liquidCode);

  const settlement = plants.settledOffer;
  const offered = settlement?.offered ?? plants.producedUnits ?? 0;
  const sold = settlement?.sold ?? plants.soldUnits ?? 0;
  const unsold = settlement?.unsold ?? plants.unsoldUnits ?? 0;
  const sellingShare = settlement ? unitsSoldShare(offered, sold) : (truth?.soldFraction ?? null);
  const split = outputSalesSplit(outputs);
  const hasUnfilledOrders = plants.buildDemand?.some((row) => (row.unmet ?? 0) > 0) ?? false;
  const ownSite = settlement?.ownSites ?? plants.ownSiteUnits ?? 0;
  const reconciledSplit = settlement && Math.abs(offered - sold - ownSite - unsold) < 1e-6;
  const [shownSold, shownOwnSite, shownUnsold] = reconciledSplit
    ? largestRemainderAllocate(Math.round(offered), [sold, ownSite, unsold])
    : [sold, ownSite, unsold];
  // Internal deliveries are never counted as unsold.
  const placement = outputPlacement({
    sold: sellingShare,
    ownSites: offered > 0 ? ownSite / offered : 0,
  });
  const saleBasis = settlement ? "units offered, including stock" : "units made";
  // Delivery-limited share: made, offered, and no freight network could carry
  // it. Without naming it this reads as a demand failure on every surface, and
  // the two failures call for opposite responses: cut output, versus move more
  // of it. Absent until the freight pass writes the field, so it reads 0 and
  // nothing extra renders.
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

  // The whole policy/tech modifier stack as ONE signed money line, with the
  // itemized drilldown below it. Under plants every modifier a player can
  // influence (subsidies, tariffs, tech, state metrics, regional conditions,
  // a live crisis) reaches profit through this single credit and nothing else.
  // Absent (0) on sectors whose row predates the persisted P&L, where the
  // credit genuinely cannot be separated out.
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
      help: `What the materials and services your ${sites} used cost when they were bought. Goods your own sites sent here cost nothing in this line: they are transfers inside the company. Before this sector has a settled run, the figure is an estimate at market prices.`,
    },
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
      help: "Capacity you own but did not run still costs money to hold: the site, the maintenance, a skeleton crew. Mothballing cuts this further.",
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
            // Stored as a CREDIT (positive lowers cost); the cost chain wants a
            // cost, so it flips sign here and `signedCost` renders it back as
            // "+ money" in the profit tone.
            label: "Policy, tax and support",
            value: -policyAnchor,
            help: "Everything that helps or hurts this sector without being a thing it buys: subsidies, tariffs, tech, the condition of the state it sits in, and any live crisis. It is the only route those effects take to your profit, so the number below is the whole of it.",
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
                ? "The sector's own overhead came out below the named costs this turn, so it paid nothing for overheads and the difference is a credit."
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
            help: "The running bill for the sites themselves (rent, maintenance, upkeep on the running part), excluding the idle upkeep shown above.",
          },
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
            help: "A share of this site's sales charged for the size of the whole company. It is separate from the corporation overhead row in the details below, which is head office cost used for the tax estimate.",
          },
          {
            key: "dominance-cost",
            label: "Dominance cost",
            value: otherSplit.dominanceCostAnchor ?? 0,
            help: "Extra running cost because your company holds more than half of this sector in the state. It grows with your share and applies to sites in that state only.",
          },
        ].filter((line) => Math.round(line.value) !== 0)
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
                ? "This turn was recorded before management overhead was stored separately. This line is that overhead plus any gap in growth spend. The next turn itemises it."
                : "What the lines above leave over, so they add up to the profit the turn booked. A positive amount here is a credit."
              : hasPolicy
                ? "Overheads, distribution, insurance and rent, plus any disaster losses. Everything the lines above do not name. It shows as a credit when the sector's own calibrated overhead sits below its named physical costs."
                : "Overheads, distribution, insurance and rent, less anything policy or subsidy hands back. Everything the lines above do not name. It shows as a credit when the money coming back outweighs those overheads.",
          },
        ]
      : []),
    {
      key: "growth",
      label: "Growth and building (excludes construction paid when ordered)",
      value: pnl.growthAndBuildAnchor,
      help: "What you spend each day expanding this sector. A new plant is paid in full when you order it, so that cash is not in this line. It shows under construction in progress.",
    },
  ];

  const grossCosts = costLines.reduce((sum, line) => sum + Math.max(0, line.value), 0);
  const credits = costLines.reduce((sum, line) => sum + Math.min(0, line.value), 0);
  const totalCosts = grossCosts + credits;
  // A cost line is only ever shown as a subtraction when it IS one. A negative
  // line is a credit, so it renders "+ $X" in the profit tone. Printing
  // "− −$34K" (or clamping the value away) is what broke the on-screen sum.
  const signedCost = (value: number) => (value < 0 ? `+ ${money(-value)}` : `− ${money(value)}`);

  return (
    <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
      <h2 className="flex items-center gap-2 text-heading font-bold text-foreground">
        <Coins className="h-4 w-4 text-muted" aria-hidden />
        Market and money
      </h2>
      <p className="mb-4 mt-1 text-body-sm text-muted">{PLANTS_CLOCK_NOTE}</p>

      {/* Truth headline ─────────────────────────────────────────────────────
          Three numbers, before anything else: how much of the output sells,
          what a produced unit brings in against what it costs, and whether the
          money already sunk into construction ever comes back at this rate.
          These come from the query layer (SectorPlantsSection.truth), computed
          off the same telemetry as the money chain below, so they cannot
          disagree with it. */}
      {truth && (
        <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <UnitTile
            label="Selling"
            value={
              sellingShare != null
                ? `${fmtPct(sellingShare)} sold${
                    placement && placement.ownSites > 0
                      ? `, ${fmtPct(placement.ownSites)} to own sites`
                      : ""
                  }`
                : "n/a"
            }
            tone={placement == null ? "muted" : placement.unsold > 0.5 ? "warning" : "success"}
            help={
              (truth.soldByCommodity.length > 0
                ? `Units buyers took divided by ${saleBasis}, the same numbers as Sold and Offered below. Output sent to your own sites is not a sale and is shown separately. Share of offers sold by product: ${truth.soldByCommodity
                    .map(
                      (s) =>
                        `${COMMODITY_LABELS[s.commodity as CommodityType] ?? s.commodity} ${fmtPct(s.fraction)}`
                    )
                    .join(", ")}.`
                : `Units buyers took divided by ${saleBasis}. Output sent to your own sites is listed separately.`) +
              (deliveryLimitedShown
                ? ` ${deliveryLabel} limited ${fmtPct(deliveryLimited)} of your output from reaching buyers outside this state. ${deliveryExplanation} ${deliveryAction}`
                : "") +
              (truth.salesBasis === "estimate"
                ? " This plant has no settled sales record yet, so the sales figures here are the market's estimate."
                : "")
            }
          />
          <UnitTile
            label="Average per unit produced"
            value={
              truth.receivedPerUnitAnchor != null && truth.costPerUnitAnchor != null
                ? `revenue ${unitMoney(truth.receivedPerUnitAnchor)}, cost ${unitMoney(truth.costPerUnitAnchor)}`
                : "n/a"
            }
            tone={
              truth.receivedPerUnitAnchor != null &&
              truth.costPerUnitAnchor != null &&
              truth.receivedPerUnitAnchor < truth.costPerUnitAnchor
                ? "warning"
                : "default"
            }
            help="The daily totals below divided across every unit produced. Unsold units count as zero revenue but still carry their share of materials, wages, idle-capacity upkeep and overheads."
          />
          <UnitTile
            label="Break even on builds under way"
            value={
              truth.breakEven.status === "profitable_now"
                ? "Profitable now"
                : truth.breakEven.status === "turns"
                  ? `${fmtUnits(truth.breakEven.turns)} ${truth.breakEven.turns === 1 ? "turn" : "turns"}`
                  : "Not at current fills"
            }
            tone={
              truth.breakEven.status === "profitable_now"
                ? "success"
                : truth.breakEven.status === "turns"
                  ? "default"
                  : "warning"
            }
            help="This is not the payback shown when you expand. Turns = money already spent on capacity that is not finished yet, divided by this sector's profit per turn at last turn's sales. It moves when either part moves: new builds raise the first, a change in sales or costs moves the second. Not at current fills means the sector does not clear a profit at those sales."
          />
        </div>
      )}

      {/* Units chain ────────────────────────────────────────────────────────*/}
      {settlement && (
        <p className="mb-2 text-body-sm text-muted">
          Settled turn {settlement.turn} · quantities per financial day
        </p>
      )}
      <div
        className={settlement ? "grid grid-cols-2 gap-2 sm:grid-cols-4" : "grid grid-cols-3 gap-2"}
      >
        <UnitTile
          label="Offered"
          value={fmtUnits(offered)}
          help={
            settlement
              ? "Units offered from new production and existing stock. This split is rounded together to whole units."
              : `Units your ${sites} made and put on the market today.`
          }
        />
        <UnitTile
          label={settlement ? "Sold outside" : "Sold"}
          value={fmtUnits(shownSold)}
          tone="success"
          chip={
            !settlement && plants.fillRate != null ? `${fmtPct(plants.fillRate)} sold` : undefined
          }
          help={`Units buyers actually took. ${SOLD_SHARE_POOL_NOTE}`}
        />
        {settlement && (
          <UnitTile
            label="Sent to own sites"
            value={fmtUnits(shownOwnSite)}
            help="Units delivered within your company. These do not count as outside sales."
          />
        )}
        <UnitTile
          label="Unsold"
          value={fmtUnits(shownUnsold)}
          tone={unsold > 0 ? "warning" : "muted"}
          help={
            unsold > 0 && deliveryLimitedShown
              ? `Units you made that earned nothing back. ${deliveryLabel} limited about ${fmtUnits(Math.min(deliveryLimitedUnits, unsold))} of them from reaching buyers in other states. ${deliveryExplanation}`
              : settlement
                ? "Offered units left after outside sales and own-site deliveries."
                : "Units you made that nobody bought. You paid to make them and earned nothing back."
          }
        />
      </div>
      {ownSite >= 0.5 && (
        <p className="mt-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-body-sm text-foreground">
          {pnl.internalSupplyIncomeAnchor && pnl.internalSupplyIncomeAnchor > 0 ? (
            <>
              {fmtUnits(ownSite)} units went to your company&apos;s own sites that use them. They
              are not sales, but those sites were charged {money(pnl.internalSupplyIncomeAnchor)}{" "}
              for them, booked as income here.
            </>
          ) : (
            <>
              {fmtUnits(ownSite)} units went free to your company&apos;s own sites that use them.
              They are not sales, so they earn nothing here, but those sites did not have to buy
              them
              {pnl.ownSiteMemoAnchor && pnl.ownSiteMemoAnchor > 0
                ? ` (worth about ${money(pnl.ownSiteMemoAnchor)} at your asking price)`
                : ""}
              .
            </>
          )}
        </p>
      )}
      {unsold > 0 && (
        <p className="mt-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-body-sm text-foreground">
          {fmtUnits(unsold)} units went unsold.{" "}
          {deliveryLimitedShown ? (
            <>
              <strong>{deliveryLabel} limited:</strong> About{" "}
              {fmtUnits(Math.min(deliveryLimitedUnits, unsold))} of them had buyers in other states
              but could not reach them. {deliveryExplanation} Cutting production does not fix that.{" "}
              {deliveryAction}
            </>
          ) : split ? (
            <>
              {`Most of it was ${listOutputs(split.stuck)}. ${listOutputs(split.selling)} ${split.selling.some((o) => o.ownSites) ? "found buyers or fed your sites" : "found buyers"}. Each product has its own row under "What goes in, what comes out" below.`}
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
              The market for what you make is oversupplied right now, so buyers took all they needed
              and no more. Lower your price to win share from rivals, and hold off building until
              more of your output sells.
            </>
          )}
        </p>
      )}
      {/* Glut explainer: below half fill the missing sales are not a pricing
          tweak away, the market simply does not want the output. Say so plainly
          (same tone as the demand-gap copy above, ticket #1027 follow-up). */}
      {placement != null && placement.unsold > 0.5 && !split && !hasUnfilledOrders && (
        <p className="mt-2 text-body-sm text-muted">
          {deliveryLimitedShown
            ? "The rest of the shortfall is demand. Output beyond what buyers need goes unsold, and extra sales have to be won from rivals on price."
            : "This market is oversupplied. Output beyond what buyers need goes unsold, and extra sales have to be won from rivals on price."}
        </p>
      )}
      {pnl.avgSalePriceAnchor != null && (
        <p className="mt-2 text-body-sm text-muted">
          {outputCount != null && outputCount > 1
            ? "Across everything you make, each unit sold for "
            : "Each unit sold for "}
          <span className="font-semibold tabular-nums text-foreground">
            {unitMoney(pnl.avgSalePriceAnchor)}
          </span>{" "}
          on average.
          {outputCount != null && outputCount > 1
            ? " Your products sell at different prices, so this blends them. What each one sold for is listed next to it under things you make."
            : ""}
        </p>
      )}

      {/* Money chain ────────────────────────────────────────────────────────*/}
      <div className="mt-5 space-y-1.5">
        <Row
          label="Total revenue / financial day"
          value={money(pnl.revenueAnchor)}
          tone="success"
          bold
          help="Income from outside buyers, plus any internal supply income allocated by your own sites. Internal allocations do not change the company's total cash."
        />
        {pnl.revenueEffects && (
          <>
            <Row
              label="Sales to buyers"
              value={money(pnl.salesRevenueAnchor ?? 0)}
              tone="success"
              indent
              help="What buyers paid for what you sold, before the effects below."
            />
            {pnl.revenueEffects.map((effect) => (
              <Row
                key={effect.key}
                label={effect.label}
                value={`${effect.anchor >= 0 ? "+ " : "− "}${money(Math.abs(effect.anchor))}`}
                tone={effect.anchor >= 0 ? "success" : "error"}
                indent
                help="Applied to the revenue you sold this turn. Sales plus these lines is your total revenue. All the effects together are capped at 30% of sales, up or down."
              />
            ))}
            {(pnl.subsidyReceivedAnchor ?? 0) > 0 && (
              <Row
                label="Subsidy received"
                value={`+ ${money(pnl.subsidyReceivedAnchor ?? 0)}`}
                tone="success"
                indent
                help="Paid by the government from its sector subsidy budget. It is not sales revenue and is not part of the revenue total above."
              />
            )}
          </>
        )}
        {!!pnl.internalSupplyIncomeAnchor && (
          <Row
            label={supplyText("transferIncome")}
            value={money(pnl.internalSupplyIncomeAnchor)}
            tone="success"
            indent
            help={supplyText("transferIncomeNote")}
          />
        )}
        {costLines.map((l) => (
          <Row
            key={l.key}
            label={l.label}
            value={signedCost(l.value)}
            tone={l.value < 0 ? "success" : "error"}
            indent
            help={l.help}
          />
        ))}
        {/* What is inside the policy line ───────────────────────────────────
            Money, not percentage points, so it reads in the same units as
            every other line on the panel. The rows sum to the line exactly:
            each modifier's share is its percentage points scaled so the parts
            make the whole (see buildPolicyStackRows). The same row set the
            corporation page's margin drilldown lists, so the two agree. */}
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
                    <span className="text-body-sm tabular-nums opacity-70">
                      {r.pp > 0 ? "+" : ""}
                      {r.pp.toFixed(1)}pp
                    </span>
                  </span>
                  <span className={`tabular-nums ${r.anchor >= 0 ? "text-success" : "text-error"}`}>
                    {r.anchor >= 0 ? "+ " : "− "}
                    {money(Math.abs(r.anchor))}
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between border-t border-card-border pt-1.5 text-body-sm font-semibold">
                <span className="text-foreground">Total</span>
                <span
                  className={`tabular-nums ${policyAnchor >= 0 ? "text-success" : "text-error"}`}
                >
                  {policyAnchor >= 0 ? "+ " : "− "}
                  {money(Math.abs(policyAnchor))}
                </span>
              </div>
            </div>
          </details>
        )}
        {credits < 0 && (
          <div className="space-y-1 border-t border-card-border pt-2">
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
        <div className="flex items-center justify-between border-t border-card-border pt-2">
          <span className="text-body-sm text-muted">
            {credits < 0 ? "Net costs after credits" : "Total costs"}
          </span>
          <span className="text-body-sm tabular-nums text-muted">{signedCost(totalCosts)}</span>
        </div>
        <div className="border-t border-card-border pt-2">
          <Row
            label="Sector operating profit / financial day"
            value={money(pnl.profitAnchor)}
            tone={pnl.profitAnchor >= 0 ? "success" : "error"}
            bold
            help="Revenue minus every cost line above, exactly. A line shown with a + is a credit, so it adds back instead of taking away. Corporation-level costs and tax are settled on the corporation page."
          />
        </div>
        <p className="text-body-sm text-muted">
          Per turn ({TURNS_PER_DAY} per financial day) · {money(pnl.revenueAnchor / TURNS_PER_DAY)}{" "}
          revenue · {money(pnl.profitAnchor / TURNS_PER_DAY)} operating profit
        </p>
        {!!pnl.ownSiteMemoAnchor && (
          <div className="flex items-center justify-between text-body-sm">
            <InfoTooltip
              width={280}
              trigger={
                <span className="cursor-help border-b border-dotted border-muted/40 text-muted">
                  {supplyText("ownSiteMemo")}
                </span>
              }
            >
              <p className="text-muted">{supplyText("ownSiteMemoNote")}</p>
            </InfoTooltip>
            <span className="tabular-nums text-muted">{money(pnl.ownSiteMemoAnchor)}</span>
          </div>
        )}
      </div>

      {corporation.isStateOwned && (
        <div className="mt-4 rounded-lg border border-gold/30 bg-gold/5 px-3 py-2.5 text-body-sm">
          <p className="font-semibold text-foreground">From sector profit to the national budget</p>
          <p className="mt-1 text-muted">
            This is one sector&apos;s daily operating result, not the treasury payment. The National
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

      <DetailsDisclosure className="mt-4">
        <dl className="space-y-1.5 text-body-sm">
          <DetailRow
            label="Total revenue / turn (1 hour)"
            value={money(pnl.revenueAnchor * MONEY_PERIOD_FACTOR.turn)}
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
            value={money(pnl.financialEventsAnchor)}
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

function UnitTile({
  label,
  value,
  help,
  chip,
  tone = "default",
}: {
  label: string;
  value: string;
  help: string;
  chip?: string;
  tone?: "default" | "success" | "warning" | "muted";
}) {
  const toneClass =
    tone === "success"
      ? "text-success"
      : tone === "warning"
        ? "text-warning"
        : tone === "muted"
          ? "text-muted"
          : "text-foreground";
  return (
    <div className="rounded-lg border border-card-border bg-background/40 p-3">
      <InfoTooltip
        width={260}
        trigger={
          <span className="cursor-help border-b border-dotted border-muted/40 text-body font-semibold text-foreground">
            {label}
          </span>
        }
      >
        <p className="mb-1 font-semibold text-foreground">{label}</p>
        <p className="text-muted">{help}</p>
      </InfoTooltip>
      <p className={`mt-1 text-body-lg font-bold tabular-nums ${toneClass}`}>{value}</p>
      {chip && (
        <span className="mt-1 inline-flex rounded-full border border-success/30 bg-success/10 px-1.5 py-0 text-body-sm font-semibold text-success">
          {chip}
        </span>
      )}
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
    <div className="flex items-center justify-between gap-3">
      <InfoTooltip
        width={280}
        trigger={
          <span
            className={`cursor-help border-b border-dotted border-muted/40 text-body-sm ${
              indent
                ? "pl-4 text-muted"
                : bold
                  ? "font-semibold text-foreground"
                  : "text-foreground"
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
        className={`shrink-0 tabular-nums ${bold ? "text-body-lg font-bold" : "text-body-sm font-medium"} ${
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
