"use client";

import { formatPercent, formatScore } from "@/lib/ui/numbers";
import { useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import {
  Activity,
  AlertTriangle,
  Crown,
  Gavel,
  GraduationCap,
  Home,
  Landmark,
  Layers,
  MapPin,
  Package,
  Percent,
  Power,
  Receipt,
  RefreshCw,
  Route,
  Scale,
  ShieldAlert,
  Star,
  Truck,
  Users,
  Wind,
  Wifi,
  Zap,
  PackageX,
} from "lucide-react";
import ModifierRow from "../components/ModifierRow";
import type { Margins, PlantsData } from "../types";
import { plantsNetMarginPct } from "@/lib/corporations/rules/netMargin";

interface MarginsPanelProps {
  margins: Margins;
  pnl?: PlantsData["pnl"] | null;
  defaultExpanded?: boolean;
  /** Labels of this sector's input commodities (from the commodities panel),
   *  used to attribute tariff friction to the imported inputs causing it. */
  inputLabels?: string[];
  /**
   * Plants tier: net margin, realized profit over realized revenue after the
   * cost of everything PRODUCED (plants.truth.fillAdjustedMarginPct). When
   * present it leads and the effective margin is demoted to a secondary row,
   * because the effective figure divides by sold revenue only and misleads
   * badly at low fills.
   */
  fillAdjustedMarginPct?: number | null;
  /**
   * Plants tier: the modifiers behind `pnl.policyAnchor`, in money and summing
   * to it exactly (`buildPolicyStackRows`). Rendered as the drilldown of the
   * policy line so the condition list and the cost chain are one calculation.
   */
  policyStack?: PlantsData["policyStack"];
}

/**
 * Every margin modifier the payload carries, flattened to (label, pp) so they
 * can be ranked against each other. Kept in one list rather than reusing the
 * grouped JSX below because the ranking is deliberately group-blind: what the
 * player wants is "what is hitting me hardest", not "what is hitting me hardest
 * within State Conditions".
 */
export function topMarginDrivers(margins: Margins): { label: string; value: number }[] {
  // `stateMetricsModifier` is the TOTAL of the individual state-metric rows
  // below it, and only that total enters the effective margin
  // (`computeAllMarginModifiers` folds `stateMetricTotal`, never the components
  // separately). Ranking both would double-count: the player would see "State
  // metrics −8pp" sitting above "Unemployment −3pp" which is part of that −8.
  // Use whichever level the engine actually applied.
  const useStateMetricTotal = typeof margins.stateMetricsModifier === "number";
  const stateMetricRows: [string, number | null | undefined][] = useStateMetricTotal
    ? [["State conditions", margins.stateMetricsModifier]]
    : [
        ["Unemployment", margins.unemploymentModifier],
        ["Power grid", margins.gridReliabilityModifier],
        ["Corruption", margins.corruptionModifier],
        ["Workforce skill", margins.workforceSkillModifier],
        ["Crime rate", margins.crimeRateModifier],
        ["Broadband access", margins.broadbandModifier],
        ["Road condition", margins.roadConditionModifier],
        ["Carbon emissions", margins.carbonEmissionsModifier],
        ["Cost of living", margins.costOfLivingModifier],
      ];
  const candidates: [string, number | null | undefined][] = [
    ["Commodity markets", margins.commodityModifier],
    ...stateMetricRows,
    ["Home location", margins.homeLocationModifier],
    ["State specialization", margins.stateSectorSpecializationModifier],
    ["Sector type match", margins.sectorTypeMatchModifier],
    ["State enterprise efficiency", margins.soeEfficiencyModifier],
    ["Investor confidence", margins.expropriationRiskModifier],
    ["Economic model fit", margins.economicModelAlignmentModifier],
    ["Logistics sprawl", margins.sprawlModifier],
    ["Inflation (already in prices)", margins.inflationModifier],
    ["National debt (already in prices)", margins.debtToGdpModifier],
    ["Deficit spending (already in prices)", margins.deficitToGdpModifier],
    ["Type switch penalty", margins.typeSwitchModifier],
    ["Strategy transition", margins.strategyTransitionModifier],
    ["Foreign tariff", margins.foreignTariffModifier],
    ["Tariff friction", margins.domesticTariffMalus],
    ["Government subsidy", margins.subsidyModifier],
    ["Dominance cost", margins.dominanceMarginPenalty],
    ["Monopoly charge", margins.dominanceRegulatoryBurdenPp],
    ["Sustained under-production", margins.sustainedNegativeProductionPenalty],
    ["Active crises", margins.crisisMarginPenalty],
  ];
  return candidates
    .filter((c): c is [string, number] => typeof c[1] === "number" && Math.abs(c[1]) >= 0.05)
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, 5);
}

function GroupHeader({ label }: { label: string }) {
  return (
    <div className="mb-2 border-b border-card-border pb-1 text-body font-semibold text-foreground">
      {label}
    </div>
  );
}

export default function MarginsPanel({
  margins,
  pnl = null,
  defaultExpanded = false,
  inputLabels = [],
  fillAdjustedMarginPct = null,
  policyStack = [],
}: MarginsPanelProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [metricEffectsExpanded, setMetricEffectsExpanded] = useState(false);
  // Plants: the condition list is the detail behind one line of the cost
  // chain, not a second margin calculation, so it starts folded (ticket 1448).
  const [conditionsExpanded, setConditionsExpanded] = useState(!pnl);
  const blendStr = margins.commoditySupplyDemandBlendPct
    ? `${margins.commoditySupplyDemandBlendPct.global}/${margins.commoditySupplyDemandBlendPct.national}/${margins.commoditySupplyDemandBlendPct.local}`
    : null;
  const metricContributions = margins.stateMetricContributions ?? [];
  const topPositiveMetricEffects = metricContributions
    .filter((effect) => effect.modifier > 0)
    .slice(0, 3);
  const topNegativeMetricEffects = metricContributions
    .filter((effect) => effect.modifier < 0)
    .slice(0, 3);
  const visibleMetricEffects = [...topPositiveMetricEffects, ...topNegativeMetricEffects];

  // Ranked drivers. The grouped list below shows every modifier at equal visual
  // weight, so a −0.2pp broadband row looks as important as a −14pp commodity
  // squeeze and the player cannot tell what is actually hurting them — "there's
  // a lot of big warnings and it's hard to see which ones are actually affecting
  // me" (#gameplay-advisors, 2026-07-29). Rank by absolute impact and lead with
  // it; the full breakdown stays underneath for anyone who wants it.
  const drivers = pnl ? [] : topMarginDrivers(margins);
  const marginRevenue = pnl?.statement?.revenue ?? pnl?.revenueAnchor ?? 0;
  const internalIncome = pnl?.statement?.income ?? pnl?.internalSupplyIncomeAnchor ?? 0;
  const netMargin = pnl?.statement
    ? pnl.statement.netMarginPct
    : pnl
      ? plantsNetMarginPct({
          revenue: pnl.revenueAnchor,
          profit: pnl.profitAnchor,
          totalCost: pnl.revenueAnchor - pnl.profitAnchor,
        })
      : (fillAdjustedMarginPct ?? margins.effective);
  // Crisis and disaster losses ride inside `otherOperatingAnchor` (the
  // engine's financial legs). Split them out so the "Crisis margin shock" a
  // player sees in the condition list has a line of its own here; the two
  // parts still sum to the original line.
  const crisisLossAnchor = pnl
    ? Math.min(Math.max(0, pnl.financialEventsAnchor ?? 0), Math.max(0, pnl.otherOperatingAnchor))
    : 0;
  const physicalCosts = pnl
    ? ([
        ["Inputs at market prices", pnl.inputsAnchor],
        ["Group supply rebate", -(pnl.groupSupplyRebateReceivedAnchor ?? 0)],
        ["Wages", pnl.labourAnchor],
        ["Freight charges", pnl.freightCostAnchor ?? 0],
        ["Internal supply charges", pnl.internalSupplyChargeAnchor ?? 0],
        ["Internal supply discount", pnl.internalSupplyDiscountAnchor ?? 0],
        ["Output added to stock at cost", -(pnl.statement?.inventoryCredit ?? 0)],
        ["Transition support", -(pnl.statement?.supportCredit ?? 0)],
        ["Upkeep", pnl.upkeepAnchor],
        ["Compliance", pnl.complianceAnchor],
        ["Other operating costs", pnl.otherOperatingAnchor - crisisLossAnchor],
        ["Crisis and disaster losses", crisisLossAnchor],
        ["Growth and construction", pnl.growthAndBuildAnchor],
      ] as const)
    : [];
  // The whole modifier stack as one signed line, stored as a CREDIT (positive lowers cost). When the stack nets negative it is a charge, so the label names what it is rather than promising a credit.
  const policyCost = pnl ? -(pnl.policyAnchor ?? 0) : 0;
  const pctOfRevenue = (value: number) => (marginRevenue > 0 ? (value / marginRevenue) * 100 : 0);

  return (
    <div className="rounded-xl border border-card-border bg-card">
      {/* Collapsed header — always visible */}
      <button
        type="button"
        onClick={() => setIsExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-6 py-4 text-left"
      >
        <div>
          <h2 className="text-heading font-bold text-foreground">Profit margin breakdown</h2>
          <p className="text-body-sm text-muted">
            {pnl
              ? "Revenue less all costs"
              : `Base ${formatPercent(margins.base)} · state, corporate & national modifiers`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span
            className={`text-heading font-bold tabular-nums ${
              (pnl ? (netMargin ?? 0) >= 0 : margins.effective >= margins.base)
                ? "text-success"
                : "text-error"
            }`}
          >
            {pnl && netMargin == null
              ? "n/a"
              : `${pnl && netMargin != null ? formatPercent(netMargin, 1) : formatPercent(margins.effective, 1)}`}
          </span>
          <ChevronRight
            className={`h-4 w-4 shrink-0 text-muted transition-transform duration-150 ${
              isExpanded ? "rotate-90" : ""
            }`}
          />
        </div>
      </button>

      {/* Expanded body */}
      {isExpanded && (
        <div className="border-t border-card-border px-6 pb-6 pt-4">
          {pnl && (
            <div className="mb-4 rounded-xl border border-card-border bg-background/40 p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="text-body-lg font-semibold text-foreground">
                  Revenue less all costs
                </h3>
                <span className="rounded border border-card-border bg-card px-2 py-0.5 text-body-sm font-medium text-muted">
                  Share of sales revenue
                </span>
              </div>
              <p className="mb-3 text-body-sm text-muted">
                Costs are measured as a percentage of sales revenue (excluding internal transfer
                bookkeeping). Positive modifiers can still leave a net loss when operating costs
                exceed sales.
              </p>
              {marginRevenue > 0 ? (
                <div className="divide-y divide-card-border/50 rounded-lg border border-card-border bg-card/60 px-3 py-1 text-body-sm">
                  <div className="flex justify-between py-1.5 font-medium text-foreground">
                    <span>
                      {pnl.freightIncomeAnchor ? "Sales and freight revenue" : "Sales revenue"}
                    </span>
                    <span className="tabular-nums">
                      {formatPercent(pctOfRevenue(marginRevenue - internalIncome), 1)}
                    </span>
                  </div>
                  {internalIncome > 0 && (
                    <div className="flex justify-between py-1.5">
                      <span>Own-site transfer income (management)</span>
                      <span className="tabular-nums">
                        {formatPercent(pctOfRevenue(internalIncome), 1)}
                      </span>
                    </div>
                  )}

                  {physicalCosts
                    .filter(([, value]) => value !== 0)
                    .map(([label, value]) => (
                      <div key={label} className="flex justify-between gap-3 py-1.5">
                        <span className="text-muted">{label}</span>
                        <span
                          className={`font-medium tabular-nums ${
                            value < 0 ? "text-success" : "text-error"
                          }`}
                        >
                          {value < 0 ? "+" : "-"}
                          {formatPercent(Math.abs(pctOfRevenue(value)), 1)}
                        </span>
                      </div>
                    ))}
                  {policyCost !== 0 && (
                    <div className="flex justify-between gap-3 py-1.5">
                      <span className="text-muted">Policy, tax and support</span>
                      <span
                        className={`font-medium tabular-nums ${
                          policyCost < 0 ? "text-success" : "text-error"
                        }`}
                      >
                        {policyCost < 0 ? "+" : "-"}
                        {formatPercent(Math.abs(pctOfRevenue(policyCost)), 1)}
                      </span>
                    </div>
                  )}
                  {policyCost !== 0 && policyStack.length > 0 && (
                    <div className="py-1.5">
                      <details className="rounded border border-card-border bg-background/50 px-2.5 py-1.5">
                        <summary className="cursor-pointer font-medium text-muted hover:text-foreground">
                          What is in policy, tax and support
                        </summary>
                        <div className="mt-2 space-y-1 border-t border-card-border/50 pt-1.5">
                          {policyStack.map((row) => (
                            <div key={row.key} className="flex justify-between gap-3">
                              <span className="text-muted">{row.label}</span>
                              <span
                                className={`tabular-nums ${
                                  row.anchor >= 0 ? "text-success" : "text-error"
                                }`}
                              >
                                {row.anchor >= 0 ? "+" : "-"}
                                {formatPercent(Math.abs(pctOfRevenue(row.anchor)), 1)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </details>
                    </div>
                  )}
                  <div className="flex justify-between py-2 font-semibold text-foreground">
                    <span>Pre-tax margin, this sector</span>
                    <span
                      className={`tabular-nums ${
                        netMargin != null && netMargin >= 0 ? "text-success" : "text-error"
                      }`}
                    >
                      {netMargin == null ? "n/a" : formatPercent(netMargin, 1)}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="text-body-sm text-muted">
                  No sales revenue was recorded, so a percentage margin is unavailable. See the
                  operating profit and loss for cash costs.
                </p>
              )}
            </div>
          )}
          {pnl ? (
            <button
              type="button"
              onClick={() => setConditionsExpanded((v) => !v)}
              className="mb-3 flex w-full items-center justify-between rounded-lg border border-card-border bg-card-elevated/40 px-3.5 py-2.5 text-left text-body font-semibold text-foreground transition-colors hover:bg-card-elevated"
            >
              <span>Condition details</span>
              <ChevronRight
                className={`h-4 w-4 shrink-0 text-muted transition-transform duration-150 ${
                  conditionsExpanded ? "rotate-90" : ""
                }`}
              />
            </button>
          ) : null}
          <p className="mb-4 text-body-sm text-muted">
            {pnl
              ? "The readings behind the policy, tax and support line above (commodity prices act through inputs and sales)."
              : "State conditions affect operating costs. Margin determines what share of revenue becomes profit."}
          </p>

          {(!pnl || conditionsExpanded) && (
            <>
              {/* Base margin (the modifier model only: under plants nothing is a
              percentage of a 35% starting point, so showing one misleads). */}
              {!pnl && (
                <div className="mb-4 flex items-center justify-between border-b border-card-border pb-3 text-body">
                  <span className="text-body-sm font-medium text-muted">Base margin</span>
                  <span className="text-body-lg font-bold tabular-nums text-foreground">
                    {formatPercent(margins.base)}
                  </span>
                </div>
              )}

              {/* Ranked drivers — what is actually moving this margin, biggest first */}
              {drivers.length > 0 && (
                <div className="mb-4 rounded-lg border border-card-border bg-card-elevated/40 p-3">
                  <div className="mb-2 text-body-sm font-medium text-primary">
                    Biggest effects right now
                  </div>
                  <div className="space-y-1.5">
                    {drivers.map((d) => {
                      const share = Math.min(
                        100,
                        (Math.abs(d.value) / Math.abs(drivers[0].value)) * 100
                      );
                      return (
                        <div key={d.label} className="flex items-center gap-2">
                          <span className="w-40 shrink-0 truncate text-body-sm text-muted">
                            {d.label}
                          </span>
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-card-border">
                            <div
                              className={`h-full rounded-full ${d.value > 0 ? "bg-success" : "bg-error"}`}
                              style={{ width: `${share}%` }}
                            />
                          </div>
                          <span
                            className={`w-16 shrink-0 text-right text-body-sm font-semibold tabular-nums ${
                              d.value > 0 ? "text-success" : "text-error"
                            }`}
                          >
                            {d.value > 0 ? "+" : ""}
                            {formatScore(d.value, 1)} pts
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-body-sm leading-snug text-muted">
                    Ranked by size, largest first. Everything else is below and is moving your
                    margin by less than these.
                  </p>
                </div>
              )}

              {/* Group 1: State Conditions */}
              <div className="mb-4 space-y-2">
                <GroupHeader label="State conditions" />
                <ModifierRow
                  label="Unemployment"
                  modifier={margins.unemploymentModifier}
                  rawValue={margins.unemploymentRate}
                  rawUnit="%"
                  tooltip="Below 3%: tight labor squeezes margins (up to -5%). Above 3%: cheap labor boosts margins (up to +5% at 10%+)."
                  icon={Users}
                />
                <ModifierRow
                  label="Power grid"
                  modifier={margins.gridReliabilityModifier}
                  rawValue={margins.gridReliability}
                  rawUnit="% uptime"
                  tooltip="Above 95% uptime: no effect. Below 95%: linear penalty up to -4% at 85% or lower."
                  icon={Zap}
                />
                <ModifierRow
                  label="Corruption"
                  modifier={margins.corruptionModifier}
                  rawValue={margins.corruptionIndex}
                  rawUnit=" index"
                  tooltip="Higher corruption means bribes, regulatory shakedowns, and contract uncertainty. Linear penalty up to -3% at corruption index 100."
                  icon={Scale}
                />
                {margins.workforceSkillModifier != null && (
                  <ModifierRow
                    label="Workforce skill"
                    modifier={margins.workforceSkillModifier}
                    rawValue={margins.workforceSkill}
                    rawUnit=" / 100"
                    tooltip="Skilled workforce (above 50) boosts productivity and reduces errors (+4% max). Low skill (below 50) raises training costs (-4% max)."
                    icon={GraduationCap}
                  />
                )}
                {margins.crimeRateModifier != null && (
                  <ModifierRow
                    label="Crime rate"
                    modifier={margins.crimeRateModifier}
                    rawValue={margins.crimeRate}
                    rawUnit=" / 100k"
                    tooltip="Higher crime increases theft, vandalism, and reduces customer foot traffic. Linear penalty up to -5% at high crime levels."
                    icon={ShieldAlert}
                  />
                )}
                {margins.broadbandModifier != null && (
                  <ModifierRow
                    label="Broadband access"
                    modifier={margins.broadbandModifier}
                    rawValue={margins.broadbandAccess}
                    rawUnit="%"
                    tooltip="Above 70% coverage: no effect. Below 70%: connectivity gaps slow operations. Up to -4% at 40% or lower."
                    icon={Wifi}
                  />
                )}
                {margins.roadConditionModifier != null && (
                  <ModifierRow
                    label="Road condition"
                    modifier={margins.roadConditionModifier}
                    rawValue={margins.roadCondition}
                    rawUnit=" / 100"
                    tooltip="Good roads (above 60) lower logistics costs (+3% max). Poor roads (below 60) raise them (-3% max). Driven by state infrastructure spending AND the region's own freight capacity: a strong local logistics sector lifts this, a thin one drags it."
                    icon={Route}
                  />
                )}
                {margins.carbonEmissionsModifier != null && (
                  <ModifierRow
                    label="Carbon emissions"
                    modifier={margins.carbonEmissionsModifier}
                    rawValue={margins.carbonEmissions}
                    rawUnit=" MT/capita"
                    tooltip="Higher state emissions signal tighter regulatory environments and compliance costs. Linear penalty up to -3% at 25+ MT per capita."
                    icon={Wind}
                  />
                )}
                {margins.costOfLivingModifier != null && (
                  <ModifierRow
                    label="Cost of living"
                    modifier={margins.costOfLivingModifier}
                    rawValue={margins.costOfLiving}
                    rawUnit=" index"
                    tooltip="Below national average (100): lower labor costs boost margins (+3% max at 70). Above 100: higher wages compress margins (-3% max at 130+)."
                    icon={Home}
                  />
                )}
                {margins.stateSectorSpecializationModifier !== 0 && (
                  <ModifierRow
                    label="State specialization"
                    modifier={margins.stateSectorSpecializationModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip="This state favors certain sectors. Primary specialization: +5%. Secondary: +2.5%."
                    icon={Star}
                  />
                )}
                {metricContributions.length > 0 && (
                  <div className="border-t border-card-border pt-2">
                    <button
                      type="button"
                      onClick={() => setMetricEffectsExpanded((v) => !v)}
                      className="flex w-full items-center justify-between py-2 text-left text-body-sm font-semibold text-foreground"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Activity className="h-3.5 w-3.5 shrink-0 text-muted" />
                        <span>Metric effects</span>
                        {margins.stateMetricsModifier != null && (
                          <span
                            className={`tabular-nums ${
                              margins.stateMetricsModifier >= 0 ? "text-success" : "text-error"
                            }`}
                          >
                            {margins.stateMetricsModifier >= 0 ? "+" : ""}
                            {formatScore(margins.stateMetricsModifier, 1)} pts
                          </span>
                        )}
                      </span>
                      <ChevronRight
                        className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-150 ${
                          metricEffectsExpanded ? "rotate-90" : ""
                        }`}
                      />
                    </button>
                    {metricEffectsExpanded && (
                      <div className="space-y-2 pb-1 pt-2">
                        {visibleMetricEffects.map((effect) => (
                          <div
                            key={`${effect.category}.${effect.metricId}.${effect.channel}`}
                            className="grid gap-1 text-body-sm"
                          >
                            <div className="flex items-center justify-between gap-3">
                              <span className="min-w-0 truncate font-medium text-foreground">
                                {effect.label}
                              </span>
                              <span
                                className={`shrink-0 tabular-nums ${
                                  effect.modifier >= 0 ? "text-success" : "text-error"
                                }`}
                              >
                                {effect.modifier >= 0 ? "+" : ""}
                                {formatScore(effect.modifier, 2)} pts
                              </span>
                            </div>
                            <div className="text-body-sm leading-snug text-muted">
                              {effect.rationale}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Group 2: Corporate Factors */}
              <div className="mb-4 space-y-2">
                <GroupHeader label="Corporate factors" />
                {/* Under plants commodity pressure IS the input bill and the sale
                price, so this legacy figure moves no money (ticket 1448). */}
                {!pnl && (
                  <ModifierRow
                    label="Commodity markets"
                    modifier={margins.commodityModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip={`How commodity supply and demand hit your margin. Shortages of the things you buy push your costs up. Selling into a market that is short of your goods pushes your margin up. Big swings matter less and less the further they go.${blendStr ? ` Global, national and regional prices count for ${blendStr}%.` : ""}`}
                    icon={Package}
                  />
                )}
                <ModifierRow
                  label="Home location"
                  modifier={margins.homeLocationModifier}
                  rawValue={null}
                  rawUnit=""
                  tooltip="Sectors in your HQ state get +5% margin. Sectors in the same nation (different state) get +2.5%. International sectors get no bonus."
                  icon={MapPin}
                />
                {margins.sectorTypeMatchModifier !== 0 && (
                  <ModifierRow
                    label="Sector type match"
                    modifier={margins.sectorTypeMatchModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Sectors matching your primary type get +5%. Secondary type match: +2.5%. Mismatched: -15% penalty. The CEO can change the primary and secondary type in Settings at the top of the corporation page."
                    icon={Layers}
                  />
                )}
                {(margins.soeEfficiencyModifier ?? 0) !== 0 && (
                  <ModifierRow
                    label="State enterprise efficiency"
                    modifier={margins.soeEfficiencyModifier ?? 0}
                    rawValue={null}
                    rawUnit=""
                    tooltip="State-owned enterprises run less efficiently than private firms. Worse with corruption, better with transparent government, and worse again with price controls, guaranteed employment, or a state that owns too much of the economy. Between -5% and -25%."
                    icon={Landmark}
                  />
                )}
                {(margins.expropriationRiskModifier ?? 0) !== 0 && (
                  <ModifierRow
                    label="Investor confidence"
                    modifier={margins.expropriationRiskModifier ?? 0}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Low investor confidence in this country makes private operators price in the risk of seizure."
                    icon={Landmark}
                  />
                )}
                {(margins.economicModelAlignmentModifier ?? 0) !== 0 && (
                  <ModifierRow
                    label="Economic model fit"
                    modifier={margins.economicModelAlignmentModifier ?? 0}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Sectors the host country's economic model favors earn more. Sectors outside it earn a little less."
                    icon={Landmark}
                  />
                )}
                {margins.sprawlModifier !== 0 && (
                  <ModifierRow
                    label="Logistical sprawl"
                    modifier={margins.sprawlModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Penalty for operating too many sectors. -0.5% per 2 sectors over 15. Reducible via logistics spending."
                    icon={Truck}
                  />
                )}
                {margins.typeSwitchModifier !== 0 && (
                  <ModifierRow
                    label="Type switch penalty"
                    modifier={margins.typeSwitchModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Temporary -10% penalty for 24 hours after switching primary or secondary corporation type."
                    icon={RefreshCw}
                  />
                )}
                {margins.strategyTransitionModifier !== 0 && (
                  <ModifierRow
                    label="Strategy transition"
                    modifier={margins.strategyTransitionModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Temporary -5% penalty while the sector retools to a new operating strategy. Fades over 12 turns."
                    icon={RefreshCw}
                  />
                )}
                {margins.foreignTariffModifier !== 0 && (
                  <ModifierRow
                    label="Foreign tariff"
                    modifier={margins.foreignTariffModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Tariff penalty applied to foreign corporations operating in this country. Proportional to the effective tariff rate."
                    icon={PackageX}
                  />
                )}
                {margins.domesticTariffMalus !== 0 && (
                  <>
                    <ModifierRow
                      label="Tariff friction"
                      modifier={margins.domesticTariffMalus}
                      rawValue={null}
                      rawUnit=""
                      tooltip={`Supply-chain friction cost for domestic corporations when tariffs are active in this country. Reflects higher input costs from trade barriers${inputLabels.length > 0 ? ` on imported inputs: ${inputLabels.join(", ")}` : ""}.`}
                      icon={PackageX}
                    />
                    <p className="-mt-1 pl-8 text-body-sm leading-snug text-muted">
                      via imported inputs
                      {inputLabels.length > 0 ? `: ${inputLabels.join(", ")}` : ""}. A domestic-only
                      seller still pays tariffs through its imported inputs.
                    </p>
                  </>
                )}
                {margins.dominanceMarginPenalty !== 0 && (
                  <ModifierRow
                    label="Dominance cost"
                    modifier={margins.dominanceMarginPenalty}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Dominance cost: extra running cost on a site in a state where the company holds over 50% of the market. Rises in a straight line to 3.75% of the site's running costs at 100% share. Charged as a cost, shown here as margin points."
                    icon={Crown}
                  />
                )}
                {margins.dominanceRegulatoryBurdenPp !== 0 && (
                  <ModifierRow
                    label="Monopoly charge"
                    modifier={margins.dominanceRegulatoryBurdenPp}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Monopoly charge: a cut of sold revenue for holding over 50% of a state market (up to 3.75% at 100%), plus a country part for holding over 30% of the country market (up to 3.75% at 100%). The two parts add. This row shows the state part."
                    icon={Gavel}
                  />
                )}
                {margins.sustainedNegativeProductionPenalty !== 0 && (
                  <ModifierRow
                    label="Sustained low production"
                    modifier={margins.sustainedNegativeProductionPenalty}
                    rawValue={null}
                    rawUnit=""
                    tooltip="A margin penalty for running below normal production for a long time. You get 48 turns free, then it grows to -15 points after about 22 game days. Going back to normal production winds the penalty back down instead of clearing it at once."
                    icon={Power}
                  />
                )}
              </div>

              {/* Group 3: National Economy */}
              <div className="mb-4 space-y-2">
                <GroupHeader label="National economy" />
                {margins.subsidyModifier !== 0 && (
                  <ModifierRow
                    label="Active subsidies"
                    modifier={margins.subsidyModifier}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Industry subsidies enacted by the legislature. Each qualifying active program adds +15 percentage points to margin for eligible sectors."
                    icon={Receipt}
                  />
                )}
                {margins.inflationModifier !== 0 && (
                  <ModifierRow
                    label="Inflation (already in prices)"
                    modifier={margins.inflationModifier}
                    rawValue={margins.inflationRate}
                    rawUnit="%"
                    tooltip="Below 2% inflation: mild bonus (up to +2%). Above 2%: rising costs compress margins (up to -8% at 10%+)."
                    icon={Percent}
                  />
                )}
                {margins.debtToGdpModifier !== 0 && (
                  <ModifierRow
                    label="National debt (already in prices)"
                    modifier={margins.debtToGdpModifier}
                    rawValue={margins.debtToGdpRatio}
                    rawUnit="% of GDP"
                    tooltip="Heavy government debt makes investors nervous about the whole economy. The penalty starts once national debt passes half the size of the economy, and stops at -15%."
                    icon={Landmark}
                  />
                )}
                {margins.deficitToGdpModifier !== 0 && (
                  <ModifierRow
                    label="Deficit spending (already in prices)"
                    modifier={margins.deficitToGdpModifier}
                    rawValue={margins.deficitToGdpPct}
                    rawUnit="% of GDP"
                    tooltip="Government deficit spending stimulates the economy, boosting corporate margins. Up to +5% bonus at 10% deficit-to-GDP."
                    icon={Receipt}
                  />
                )}
              </div>

              {/* Group 4: Active Crises */}
              {margins.crisisMarginPenalty != null && margins.crisisMarginPenalty !== 0 && (
                <div className="mb-4 space-y-2">
                  <GroupHeader label="Active crises" />
                  <ModifierRow
                    label="Crisis margin shock"
                    modifier={margins.crisisMarginPenalty}
                    rawValue={null}
                    rawUnit=""
                    tooltip="Decaying margin penalty from active disasters or infrastructure crises affecting this state. Ramps down to zero as each crisis expires."
                    icon={AlertTriangle}
                  />
                  {margins.activeCrises && margins.activeCrises.length > 0 && (
                    <div className="flex flex-wrap gap-x-3 gap-y-1 pl-1 text-body-sm">
                      {margins.activeCrises.map((c) => (
                        <Link
                          key={c.id}
                          href={`/world/crises/${c.id}`}
                          className="text-primary hover:underline"
                        >
                          {c.name} →
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* Margin totals. When the plants tier supplies a net margin (profit
              over revenue, after paying for everything PRODUCED), that number
              leads and the effective margin is demoted to a secondary row: the
              effective figure divides by SOLD revenue only, so at a low fill it
              reads healthy while the sector loses money (ticket #1027 family). */}
          {pnl ? null : fillAdjustedMarginPct != null ? (
            <>
              <div className="mt-2 flex items-center justify-between rounded-lg border border-card-border bg-card-elevated px-3 py-2.5">
                <span className="text-body font-semibold text-foreground">Net margin</span>
                <span
                  className={`text-body-lg font-bold tabular-nums ${
                    fillAdjustedMarginPct >= 0 ? "text-success" : "text-error"
                  }`}
                >
                  {formatPercent(fillAdjustedMarginPct, 1)}
                </span>
              </div>
              <div
                className="mt-1.5 flex items-center justify-between px-3"
                title="The engine operating margin excludes upkeep, compliance, growth and inventory carry. Net margin includes all costs."
              >
                <span className="text-body-sm text-muted">
                  Operating margin before upkeep and other costs
                </span>
                <span className="text-body-sm tabular-nums text-muted">
                  {formatPercent(margins.effective)}
                </span>
              </div>
            </>
          ) : (
            <div className="mt-2 flex items-center justify-between rounded-lg border border-card-border bg-card-elevated px-3 py-2.5">
              <span className="text-body font-semibold text-foreground">Effective margin</span>
              <span
                className={`text-body-lg font-bold tabular-nums ${
                  margins.effective >= margins.base ? "text-success" : "text-error"
                }`}
              >
                {formatPercent(margins.effective)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
