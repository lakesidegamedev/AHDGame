"use client";

import { formatPercentDelta, formatScore } from "@/lib/ui/numbers";
import {
  BENEFITS_TIERS,
  DEFAULT_BENEFITS_TIER,
  DEFAULT_SEVERANCE_WEEKS,
  DEFAULT_WORKWEEK_HOURS,
  SEVERANCE_WEEKS_MAX,
  SEVERANCE_WEEKS_MIN,
  WORKWEEK_HOURS_MAX,
  WORKWEEK_HOURS_MIN,
  benefitsTierLabel,
  evaluateBargainingPackage,
  type BenefitsTier,
  type NonWageBargainingLevers,
} from "@/lib/unions/rules/bargainingPackage";

export interface BargainingPackageControlsProps {
  wageLevel: number;
  pensionContributionRate?: number;
  value: NonWageBargainingLevers;
  onChange: (next: NonWageBargainingLevers) => void;
  compact?: boolean;
}

function signedPct(value: number): string {
  return formatPercentDelta(value, 1);
}

function signedScore(value: number): string {
  if (value === 0) return "0.0";
  return `${value > 0 ? "+" : ""}${formatScore(value, 1)}`;
}

/**
 * Multi-lever workplace package controls (healthcare/PTO tier, workweek cap,
 * severance weeks) paired with a live labor-cost, morale, and productivity
 * trade-off preview.
 */
export function BargainingPackageControls({
  wageLevel,
  pensionContributionRate = 0,
  value,
  onChange,
  compact = false,
}: BargainingPackageControlsProps) {
  const benefitsTier = value.benefitsTier ?? DEFAULT_BENEFITS_TIER;
  const workweekHours = value.workweekHours ?? DEFAULT_WORKWEEK_HOURS;
  const severanceWeeks = value.severanceWeeks ?? DEFAULT_SEVERANCE_WEEKS;

  const evalResult = evaluateBargainingPackage({
    wageLevel,
    pensionContributionRate,
    benefitsTier,
    workweekHours,
    severanceWeeks,
  });

  return (
    <div className="space-y-2.5 rounded-lg border border-card-border/80 bg-background/50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-body-sm font-medium text-foreground">Non-wage workplace package</span>
        <span className="font-mono text-body-sm tabular-nums text-muted">
          Total package index: {formatScore(evalResult.totalPackageValueIndex, 2)}x
        </span>
      </div>

      <div className={`grid gap-2.5 ${compact ? "sm:grid-cols-3" : "sm:grid-cols-3"}`}>
        <div className="block text-body-sm text-muted">
          <span>Healthcare &amp; PTO</span>
          <div
            role="group"
            aria-label="Healthcare and PTO tier"
            className="mt-1 flex overflow-hidden rounded-lg border border-card-border bg-card"
          >
            {BENEFITS_TIERS.map((tier) => {
              const selected = benefitsTier === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={selected}
                  title={benefitsTierLabel(tier)}
                  onClick={() =>
                    onChange({
                      benefitsTier: tier as BenefitsTier,
                      workweekHours,
                      severanceWeeks,
                    })
                  }
                  className={`flex-1 px-2 py-1.5 text-body-sm font-medium capitalize transition-colors ${
                    selected
                      ? "bg-primary text-primary-foreground"
                      : "text-muted hover:bg-card-elevated hover:text-foreground"
                  }`}
                >
                  {tier}
                </button>
              );
            })}
          </div>
        </div>

        <label className="block text-body-sm text-muted">
          Workweek cap ({WORKWEEK_HOURS_MIN}–{WORKWEEK_HOURS_MAX}h)
          <input
            type="number"
            min={WORKWEEK_HOURS_MIN}
            max={WORKWEEK_HOURS_MAX}
            step={1}
            value={workweekHours}
            onChange={(event) =>
              onChange({
                benefitsTier,
                workweekHours: Number(event.target.value) || DEFAULT_WORKWEEK_HOURS,
                severanceWeeks,
              })
            }
            className="mt-1 w-full rounded-lg border border-card-border bg-card px-2.5 py-1.5 font-mono text-body-sm tabular-nums text-foreground"
          />
        </label>

        <label className="block text-body-sm text-muted">
          Severance ({SEVERANCE_WEEKS_MIN}–{SEVERANCE_WEEKS_MAX} wks)
          <input
            type="number"
            min={SEVERANCE_WEEKS_MIN}
            max={SEVERANCE_WEEKS_MAX}
            step={1}
            value={severanceWeeks}
            onChange={(event) =>
              onChange({
                benefitsTier,
                workweekHours,
                severanceWeeks: Math.max(
                  SEVERANCE_WEEKS_MIN,
                  Math.min(SEVERANCE_WEEKS_MAX, Number(event.target.value) || 0)
                ),
              })
            }
            className="mt-1 w-full rounded-lg border border-card-border bg-card px-2.5 py-1.5 font-mono text-body-sm tabular-nums text-foreground"
          />
        </label>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-card-border/60 pt-2 text-body-sm">
        <span className="text-muted">
          Labor cost:{" "}
          <strong className="font-mono tabular-nums text-foreground">
            {signedPct(evalResult.laborCostDeltaPct)}
          </strong>
        </span>
        <span className="text-muted">
          Worker morale:{" "}
          <strong
            className={`font-mono tabular-nums ${
              evalResult.moraleDelta > 0
                ? "text-success"
                : evalResult.moraleDelta < 0
                  ? "text-warning"
                  : "text-foreground"
            }`}
          >
            {signedScore(evalResult.moraleDelta)}
          </strong>
        </span>
        <span className="text-muted">
          Productivity:{" "}
          <strong
            className={`font-mono tabular-nums ${
              evalResult.productivityDeltaPct > 0
                ? "text-success"
                : evalResult.productivityDeltaPct < 0
                  ? "text-warning"
                  : "text-foreground"
            }`}
          >
            {signedPct(evalResult.productivityDeltaPct)}
          </strong>
        </span>
      </div>
    </div>
  );
}

/** Compact summary chips for non-wage package levers on offers and mediation proposals. */
export function BargainingPackageBadges({
  benefitsTier,
  workweekHours,
  severanceWeeks,
}: NonWageBargainingLevers) {
  const hasCustom =
    (benefitsTier && benefitsTier !== DEFAULT_BENEFITS_TIER) ||
    (workweekHours !== undefined && workweekHours !== DEFAULT_WORKWEEK_HOURS) ||
    (severanceWeeks !== undefined && severanceWeeks !== DEFAULT_SEVERANCE_WEEKS);
  if (!hasCustom) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1.5 text-body-sm text-muted">
      {benefitsTier && (
        <span className="rounded border border-card-border bg-background/70 px-1.5 py-0.5">
          {benefitsTierLabel(benefitsTier)}
        </span>
      )}
      {workweekHours !== undefined && (
        <span className="rounded border border-card-border bg-background/70 px-1.5 py-0.5 font-mono tabular-nums">
          {workweekHours}h/wk
        </span>
      )}
      {severanceWeeks !== undefined && (
        <span className="rounded border border-card-border bg-background/70 px-1.5 py-0.5 font-mono tabular-nums">
          {severanceWeeks}w severance
        </span>
      )}
    </div>
  );
}
