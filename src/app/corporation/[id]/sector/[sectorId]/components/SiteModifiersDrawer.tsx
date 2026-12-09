"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { formatPercentagePoints, formatPercentDelta } from "@/lib/ui/numbers";
import {
  MONEY_PERIOD_FACTOR,
  MONEY_PERIOD_SUFFIX,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import { buildSiteModifiersSummary } from "@/lib/corporations/rules/sectorMoneySummary";
import type { Margins, PlantsData } from "../types";

interface SiteModifiersDrawerProps {
  margins: Margins;
  pnl: PlantsData["pnl"];
  period: MoneyPeriod;
  formatAnchor: (anchor: number) => string;
  stateName?: string;
}

function fmtSignedPp(pp: number): string {
  return formatPercentDelta(pp, 1);
}

function fmtMultiplier(mult: number, digits: number): string {
  return `${mult.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}×`;
}

/**
 * Compact, collapsed-by-default 3-channel funded site modifiers drawer docked
 * inside Overview -> Market & money (productivity, revenue effects, cost surcharges).
 */
export default function SiteModifiersDrawer({
  margins,
  pnl,
  period,
  formatAnchor,
  stateName,
}: SiteModifiersDrawerProps) {
  const [open, setOpen] = useState(false);
  const factor = MONEY_PERIOD_FACTOR[period];
  const suffix = MONEY_PERIOD_SUFFIX[period];

  const stateConditionsPp =
    (margins.stateMetricsModifier ??
      margins.unemploymentModifier +
        margins.gridReliabilityModifier +
        margins.corruptionModifier +
        (margins.workforceSkillModifier ?? 0) +
        (margins.crimeRateModifier ?? 0) +
        (margins.broadbandModifier ?? 0) +
        (margins.roadConditionModifier ?? 0) +
        (margins.carbonEmissionsModifier ?? 0) +
        (margins.costOfLivingModifier ?? 0)) + margins.stateSectorSpecializationModifier;

  const stateMetrics = (margins.stateMetricContributions ?? []).map((item) => ({
    label: item.label,
    pp: item.modifier,
  }));

  const summary = buildSiteModifiersSummary({
    stateConditionsPp,
    sectorTypeMatchPp: margins.sectorTypeMatchModifier,
    soeEfficiencyPp: margins.soeEfficiencyModifier,
    stateMetrics,
    salesRevenuePerDay: pnl.salesRevenueAnchor ?? pnl.revenueAnchor,
    revenueEffects: pnl.revenueEffects,
    subsidyReceivedPerDay: pnl.subsidyReceivedAnchor,
    subsidyPp: margins.subsidyModifier,
    dominanceCostPerDay: pnl.otherBreakdown?.dominanceCostAnchor,
    managementOverheadPerDay: pnl.otherBreakdown?.managementOverheadAnchor,
    compliancePerDay: pnl.complianceAnchor,
  });

  const hasContent =
    summary.productivityItems.length > 0 ||
    summary.revenueItems.length > 0 ||
    summary.costItems.length > 0 ||
    summary.stateMetrics.length > 0;

  if (!hasContent) return null;

  const fmtMoney = (dailyAnchor: number) => `${formatAnchor(dailyAnchor * factor)}${suffix}`;

  const sortedStateMetrics = [...summary.stateMetrics].sort(
    (a, b) => Math.abs(b.pp) - Math.abs(a.pp)
  );

  return (
    <div className="rounded-lg border border-card-border bg-background/40">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-card-elevated/40"
      >
        <span className="inline-flex items-center gap-1.5 text-body-sm font-semibold text-foreground">
          <ChevronRight
            className={`h-4 w-4 text-muted transition-transform ${open ? "rotate-90" : ""}`}
            aria-hidden
          />
          Site modifiers &amp; local conditions
        </span>
        <span className="flex flex-wrap items-center gap-1.5 text-body-sm tabular-nums">
          <span
            className={`rounded-md border px-2 py-0.5 font-medium ${
              summary.productivityMultiplier >= 1
                ? "border-success/30 bg-success/10 text-success"
                : "border-warning/30 bg-warning/10 text-warning"
            }`}
          >
            Output {fmtMultiplier(summary.productivityMultiplier, 2)}
          </span>
          {summary.revenueItems.length > 0 && (
            <span
              className={`rounded-md border px-2 py-0.5 font-medium ${
                summary.revenueEffectsNetPp >= 0
                  ? "border-success/30 bg-success/10 text-success"
                  : "border-error/30 bg-error/10 text-error"
              }`}
            >
              Rev {fmtSignedPp(summary.revenueEffectsNetPp)}
            </span>
          )}
          {summary.costSurchargesTotalPerDay > 0 && (
            <span className="rounded-md border border-error/30 bg-error/10 px-2 py-0.5 font-medium text-error">
              Surcharges {fmtMoney(summary.costSurchargesTotalPerDay)}
            </span>
          )}
        </span>
      </button>

      {open && (
        <div className="space-y-2.5 border-t border-card-border p-3.5">
          {/* Channel 1: Output productivity */}
          <div className="space-y-2 rounded-lg border border-card-border bg-card/60 p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                Output productivity
              </span>
              <span
                className={`shrink-0 text-body-sm font-bold tabular-nums ${
                  summary.productivityMultiplier >= 1 ? "text-success" : "text-warning"
                }`}
              >
                {fmtMultiplier(summary.productivityMultiplier, 3)}
              </span>
            </div>
            {summary.productivityItems.length === 0 ? (
              <p className="text-body-sm text-muted">Neutral site conditions (1.000×).</p>
            ) : (
              <ul className="space-y-1 text-body-sm">
                {summary.productivityItems.map((item) => (
                  <li key={item.label} className="flex items-center justify-between gap-3">
                    <span className="text-muted">
                      {item.label === "State conditions" && stateName
                        ? `${item.label} (${stateName})`
                        : item.label}
                    </span>
                    <span
                      className={`shrink-0 font-semibold tabular-nums ${
                        item.pp >= 0 ? "text-success" : "text-error"
                      }`}
                    >
                      {fmtSignedPp(item.pp)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {sortedStateMetrics.length > 0 && (
              <details className="border-t border-card-border/70 pt-2 text-body-sm">
                <summary className="cursor-pointer font-medium text-muted hover:text-foreground">
                  State metrics ({sortedStateMetrics.length})
                </summary>
                <ul className="mt-1.5 max-h-56 space-y-1 overflow-y-auto pr-1">
                  {sortedStateMetrics.map((m) => (
                    <li key={m.label} className="flex items-center justify-between gap-3">
                      <span className="truncate text-muted">{m.label}</span>
                      <span
                        className={`shrink-0 tabular-nums font-medium ${
                          m.pp >= 0 ? "text-success" : "text-error"
                        }`}
                      >
                        {formatPercentagePoints(m.pp, 2)}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          {/* Channel 2: Revenue adjustments */}
          <div className="space-y-2 rounded-lg border border-card-border bg-card/60 p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                Revenue adjustments
              </span>
              <span
                className={`shrink-0 text-body-sm font-bold tabular-nums ${
                  summary.revenueEffectsTotalPerDay >= 0 ? "text-success" : "text-error"
                }`}
              >
                {summary.revenueEffectsTotalPerDay >= 0 ? "+" : "-"}
                {fmtMoney(Math.abs(summary.revenueEffectsTotalPerDay))}
              </span>
            </div>
            {summary.revenueItems.length === 0 ? (
              <p className="text-body-sm text-muted">No revenue adjustments applied.</p>
            ) : (
              <ul className="space-y-1 text-body-sm">
                {summary.revenueItems.map((item) => (
                  <li
                    key={item.label}
                    className={`flex items-center justify-between gap-3 ${
                      item.separate ? "border-t border-dashed border-card-border pt-1.5" : ""
                    }`}
                  >
                    <span className="min-w-0 text-muted">{item.label}</span>
                    <span
                      className={`shrink-0 whitespace-nowrap font-semibold tabular-nums ${
                        (item.amountPerDay ?? 0) >= 0 ? "text-success" : "text-error"
                      }`}
                    >
                      {item.pp != null ? `${fmtSignedPp(item.pp)} · ` : ""}
                      {(item.amountPerDay ?? 0) >= 0 ? "+" : "-"}
                      {fmtMoney(Math.abs(item.amountPerDay ?? 0))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Channel 3: Cost surcharges */}
          <div className="space-y-2 rounded-lg border border-card-border bg-card/60 p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-body-sm font-semibold uppercase tracking-wide text-muted">
                Cost surcharges
              </span>
              <span className="shrink-0 text-body-sm font-bold tabular-nums text-error">
                {summary.costSurchargesTotalPerDay > 0
                  ? `-${fmtMoney(summary.costSurchargesTotalPerDay)}`
                  : fmtMoney(0)}
              </span>
            </div>
            {summary.costItems.length === 0 ? (
              <p className="text-body-sm text-muted">No dominance or overhead surcharges.</p>
            ) : (
              <ul className="space-y-1 text-body-sm">
                {summary.costItems.map((item) => (
                  <li key={item.label} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 text-muted">{item.label}</span>
                    <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums text-error">
                      -{fmtMoney(item.amountPerDay)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
