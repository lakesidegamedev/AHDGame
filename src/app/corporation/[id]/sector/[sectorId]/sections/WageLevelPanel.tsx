"use client";

import { useState } from "react";
import Link from "next/link";
import { Slider } from "@/components/ui/Slider";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { InfoTooltip } from "@/components/InfoTooltip";
import { WAGE_LEVEL_MIN, WAGE_LEVEL_MAX } from "@/lib/labour/laborCost";
import { buildPeopleWagePreview } from "@/lib/labour/rules/peoplePreview";
import {
  MONEY_PERIOD_FACTOR,
  MONEY_PERIOD_PER_LABEL,
  MONEY_PERIOD_SUFFIX,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import PeriodToggle from "../components/PeriodToggle";
import { formatCount, formatPercent, formatScore } from "@/lib/ui/numbers";
import type { Financials, Margins, SectorData } from "../types";

const WAGE_PRESETS = [
  { val: 0.8, label: "0.80×" },
  { val: 1.0, label: "1.00× Base" },
  { val: 1.15, label: "1.15×" },
  { val: 1.3, label: "1.30×" },
  { val: 1.5, label: "1.50×" },
  { val: 1.8, label: "1.80×" },
  { val: WAGE_LEVEL_MAX, label: `${WAGE_LEVEL_MAX.toFixed(2)}× Max` },
] as const;

interface WageLevelPanelProps {
  sector: SectorData;
  isCeo: boolean;
  wageDraft: number;
  wageSaving: boolean;
  wageMessage: string;
  /** True when the last save attempt failed. */
  wageError?: boolean;
  onWageChange: (value: number) => void;
  onSave: () => void;
  /** Wage bill per turn at the saved wage level, for the change preview. Null when unknown. */
  labourCostPerTurn?: number | null;
  /** Formats a money amount in the viewer's display currency. */
  formatCost?: (amount: number) => string;
  /** Optional sector financials and margins for live profit and drift previews. */
  financials?: Financials | null;
  margins?: Margins | null;
  sectorProfitPerTurn?: number | null;
  sectorRevenuePerTurn?: number | null;
}

/** Round a wage level to a clean 0.01 slider step matching the API grain. */
function roundWage(value: number): number {
  return Math.round(value * 100) / 100;
}

function pctVsBaseline(level: number): string {
  const pct = Math.round((level - 1) * 100);
  return `${pct >= 0 ? "+" : ""}${pct}%`;
}

export default function WageLevelPanel({
  sector,
  isCeo,
  wageDraft,
  wageSaving,
  wageMessage,
  wageError,
  onWageChange,
  onSave,
  labourCostPerTurn,
  formatCost,
  financials,
  margins,
  sectorProfitPerTurn,
  sectorRevenuePerTurn,
}: WageLevelPanelProps) {
  const [period, setPeriod] = useState<MoneyPeriod>("turn");
  const periodMult = MONEY_PERIOD_FACTOR[period] * TURNS_PER_DAY;
  const suffix = MONEY_PERIOD_SUFFIX[period];
  const perLabel = MONEY_PERIOD_PER_LABEL[period];

  const activeLevel = sector.wageLevel ?? 1;
  const draft = roundWage(wageDraft);
  const aboveBaseline = draft > 1;
  const baselineVsMedian = sector.payVsMedian;
  const workers = sector.workers ?? 0;
  const workersDesired = sector.workersDesired ?? workers;
  const staffingPct =
    sector.labourStaffingFactor != null
      ? Math.round(sector.labourStaffingFactor * 100)
      : workersDesired > 0
        ? Math.min(100, Math.round((workers / workersDesired) * 100))
        : 100;
  const hasWorkers = workers > 0;
  const floorBinds = sector.minWageUplift != null && sector.minWageUplift > 0;

  const resolvedProfitPerTurn =
    sectorProfitPerTurn ?? (financials?.profit != null ? financials.profit / TURNS_PER_DAY : null);
  const resolvedRevenuePerTurn =
    sectorRevenuePerTurn ??
    ((financials?.realizedRevenue ?? financials?.revenue) != null
      ? (financials!.realizedRevenue ?? financials!.revenue) / TURNS_PER_DAY
      : null);

  const preview = buildPeopleWagePreview({
    activeWageLevel: activeLevel,
    draftWageLevel: draft,
    wageFloor: sector.minWageUplift ?? 0,
    labourCostPerTurn: hasWorkers ? (labourCostPerTurn ?? null) : null,
    sectorProfitPerTurn: resolvedProfitPerTurn,
    costOfLivingIndex: margins?.costOfLiving ?? null,
    unemploymentRate: margins?.unemploymentRate ?? null,
    minWageKaitzRatio: sector.minWageKaitzRatio ?? null,
    unionLawBias: sector.unionLawBias ?? null,
    representingUnionApproval: sector.representingUnionApproval ?? null,
    workerExpectationIndex: sector.workerExpectationIndex ?? null,
    unionWageDemand: sector.unionWageDemand ?? null,
    poolTightness: sector.stateLabourMarket?.tightness ?? null,
    stateWageIndex: sector.stateLabourMarket?.stateWageIndex ?? null,
  });

  const poolTightness = sector.stateLabourMarket?.tightness ?? null;
  const poolLabel =
    poolTightness == null
      ? `${sector.stateName} workforce`
      : poolTightness > 1.02
        ? `${sector.stateName} pool: Tight (${Math.round(poolTightness * 100)}% demand)`
        : poolTightness >= 0.92
          ? `${sector.stateName} pool: Balanced`
          : `${sector.stateName} pool: Slack (spare labour)`;

  const wageRevShare =
    labourCostPerTurn != null && resolvedRevenuePerTurn != null && resolvedRevenuePerTurn > 0
      ? (labourCostPerTurn / resolvedRevenuePerTurn) * 100
      : null;

  const perWorkerBill =
    labourCostPerTurn != null && workers > 0 ? (labourCostPerTurn * periodMult) / workers : null;

  const unionCurrent = sector.unionization ?? 0;
  const driftDelta = preview.projectedUnionTarget - unionCurrent;
  const fmtPeriodCost = (perTurnAmount: number) =>
    formatCost ? `${formatCost(perTurnAmount * periodMult)}${suffix}` : "n/a";

  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-6">
      {/* Header with active badge, ? tooltip, and compact timescale pill */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-heading font-bold text-foreground">Workforce &amp; wage policy</h2>
          <span className="rounded-full border border-primary/35 bg-primary/10 px-2.5 py-0.5 text-body-sm font-semibold tabular-nums text-primary">
            {formatScore(activeLevel, 2)}× baseline ({pctVsBaseline(activeLevel)})
          </span>
          <InfoTooltip
            width={280}
            trigger={
              <span className="cursor-help border-b border-dotted border-muted/50 text-body-sm text-muted">
                ?
              </span>
            }
          >
            <p className="text-body-sm text-muted">
              What this sector pays its workers relative to the industry baseline. 1.00× is
              cost-neutral. Paying more eases union pressure and helps win scarce workers; paying
              less saves cash now at the cost of worker goodwill.
            </p>
          </InfoTooltip>
        </div>

        <PeriodToggle period={period} onChange={setPeriod} />
      </div>

      {/* 3 unique Workforce & Pay summary tiles (shown once, never duplicated) */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="space-y-1.5 rounded-lg border border-card-border bg-background/50 p-3">
          <div className="flex items-center justify-between text-body-sm">
            <span className="text-muted">Headcount &amp; staffing</span>
            <span
              className={`font-bold tabular-nums ${
                staffingPct >= 98
                  ? "text-success"
                  : staffingPct >= 80
                    ? "text-warning"
                    : "text-error"
              }`}
            >
              {staffingPct}%
            </span>
          </div>
          <p className="text-body font-bold tabular-nums text-foreground">
            {formatCount(workers)} workers
          </p>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-track">
            <div
              className={`h-full rounded-full ${
                staffingPct >= 98 ? "bg-success" : staffingPct >= 80 ? "bg-warning" : "bg-error"
              }`}
              style={{ width: `${Math.max(4, Math.min(100, staffingPct))}%` }}
            />
          </div>
          <p className="text-body-sm text-muted">{poolLabel}</p>
        </div>

        <div className="space-y-1 rounded-lg border border-card-border bg-background/50 p-3">
          <div className="flex items-center justify-between text-body-sm">
            <span className="text-muted">Current wage bill</span>
            {wageRevShare != null && (
              <span className="tabular-nums text-muted">
                {formatPercent(wageRevShare, 1)} of rev
              </span>
            )}
          </div>
          <p className="text-body font-bold tabular-nums text-foreground">
            {labourCostPerTurn != null && formatCost ? fmtPeriodCost(labourCostPerTurn) : "n/a"}
          </p>
          <p className="text-body-sm tabular-nums text-muted">
            {perWorkerBill != null && formatCost
              ? `${formatCost(perWorkerBill)} / worker ${perLabel}`
              : `${formatScore(activeLevel, 2)}× industry baseline`}
          </p>
        </div>

        <div className="space-y-1 rounded-lg border border-card-border bg-background/50 p-3">
          <span className="block text-body-sm text-muted">Pay vs median industry</span>
          <p className="text-body font-bold tabular-nums text-foreground">
            {baselineVsMedian != null
              ? `Your pay: ${formatScore(activeLevel * baselineVsMedian, 2)}× the median industry`
              : `${formatScore(activeLevel, 2)}× baseline`}
          </p>
          {baselineVsMedian != null && (
            <p className="text-body-sm tabular-nums text-muted">
              Industry baseline: {formatScore(baselineVsMedian, 2)}× the median industry
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {floorBinds ? (
              <span
                className="rounded-md bg-warning/15 px-2 py-0.5 text-body-sm font-medium text-warning"
                title="A national minimum-wage law forces labour costs up by this much here."
              >
                Minimum-wage floor: +{Math.round(sector.minWageUplift! * 100)}% labour cost
              </span>
            ) : (
              <span className="text-body-sm text-muted">No minimum-wage uplift</span>
            )}
          </div>
        </div>
      </div>

      {/* Union wage-demand notice banner when active */}
      {sector.unionWageDemand != null && (
        <div className="rounded-lg border border-info/35 bg-info/10 p-3 text-body-sm">
          <span className="font-medium text-info">
            {sector.unionId ? (
              <Link href={`/unions/${sector.unionId}`} className="hover:underline">
                A union is demanding a {formatScore(sector.unionWageDemand, 2)}× wage level
              </Link>
            ) : (
              <>A union is demanding a {formatScore(sector.unionWageDemand, 2)}× wage level</>
            )}
          </span>{" "}
          <span className="text-muted">
            for this industry
            {activeLevel < sector.unionWageDemand
              ? ". Your wage here does not meet it. The claim binds nothing on its own, but it is what the union will bring to the table if it opens a campaign against you."
              : "."}
          </span>
        </div>
      )}

      {/* CEO interactive controls + live 4-tile impact preview */}
      {isCeo ? (
        <div className="space-y-3.5 rounded-lg border border-card-border bg-background/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body-sm text-muted">Presets:</span>
              <div
                className={`${PILL_TRACK} border border-card-border`}
                role="group"
                aria-label="Wage presets"
              >
                {WAGE_PRESETS.map((p) => {
                  const isSelected = Math.abs(draft - p.val) < 0.005;
                  return (
                    <button
                      key={p.val}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => onWageChange(p.val)}
                      className={`px-2 py-0.5 text-body-sm tabular-nums ${pillClass(isSelected)}`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <span className="text-body-sm text-muted">
              {Math.abs(draft - activeLevel) < 0.005
                ? "Drag slider to preview cash & labour impact"
                : `Unsaved change: ${formatScore(activeLevel, 2)}× → ${formatScore(draft, 2)}×`}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <Slider
              min={WAGE_LEVEL_MIN}
              max={WAGE_LEVEL_MAX}
              step={0.01}
              value={draft}
              onChange={(e) => onWageChange(roundWage(Number(e.target.value)))}
              variant={aboveBaseline ? "error" : "success"}
              className="flex-1"
            />
            <input
              type="number"
              min={WAGE_LEVEL_MIN}
              max={WAGE_LEVEL_MAX}
              step={0.01}
              value={draft}
              onChange={(e) =>
                onWageChange(
                  roundWage(
                    Math.max(WAGE_LEVEL_MIN, Math.min(WAGE_LEVEL_MAX, Number(e.target.value)))
                  )
                )
              }
              className="w-20 rounded-lg border border-card-border bg-card px-2.5 py-1.5 text-body font-semibold tabular-nums focus:border-primary/60 focus:outline-none"
            />
            <span className="text-body text-muted">×</span>
            <button
              type="button"
              onClick={onSave}
              disabled={wageSaving}
              className="rounded-lg bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted"
            >
              {wageSaving ? "Saving..." : "Set wage"}
            </button>
          </div>

          {/* Live 4-tile impact preview */}
          <div
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4"
            data-testid="wage-impact-preview"
          >
            <div className="space-y-0.5 rounded-lg border border-card-border bg-card p-3">
              <span className="block text-body-sm text-muted">Projected wage bill</span>
              <p className="text-body font-bold tabular-nums text-foreground">
                {preview.projectedBillPerTurn != null && formatCost
                  ? fmtPeriodCost(preview.projectedBillPerTurn)
                  : "n/a"}
              </p>
              <p className="text-body-sm tabular-nums text-muted">
                {preview.currentBillPerTurn != null && formatCost
                  ? `Currently ${fmtPeriodCost(preview.currentBillPerTurn)}`
                  : "Wage data unavailable"}
              </p>
            </div>

            <div className="space-y-0.5 rounded-lg border border-card-border bg-card p-3">
              <span className="block text-body-sm text-muted">Cash change (wages)</span>
              <p
                className={`text-body font-bold tabular-nums ${
                  preview.cashDeltaPerTurn == null || Math.abs(preview.cashDeltaPerTurn) < 0.5
                    ? "text-muted"
                    : preview.cashDeltaPerTurn > 0
                      ? "text-error"
                      : "text-success"
                }`}
              >
                {preview.cashDeltaPerTurn != null && formatCost
                  ? Math.abs(preview.cashDeltaPerTurn) < 0.5
                    ? `${formatCost(0)}${suffix}`
                    : `${preview.cashDeltaPerTurn > 0 ? "+" : "-"}${formatCost(Math.abs(preview.cashDeltaPerTurn) * periodMult)}${suffix}`
                  : "n/a"}
              </p>
              <p className="text-body-sm tabular-nums text-muted">
                {preview.projectedProfitPerTurn != null && formatCost
                  ? `Est. profit: ${fmtPeriodCost(preview.projectedProfitPerTurn)}`
                  : "Output held constant"}
              </p>
            </div>

            <div className="space-y-0.5 rounded-lg border border-card-border bg-card p-3">
              <span className="block text-body-sm text-muted">Unionization drift target</span>
              <p
                className={`text-body font-bold tabular-nums ${
                  preview.projectedUnionTarget >= 55
                    ? "text-error"
                    : preview.projectedUnionTarget >= 35
                      ? "text-warning"
                      : "text-success"
                }`}
              >
                {formatPercent(preview.projectedUnionTarget, 1)}
              </p>
              <p className="text-body-sm tabular-nums text-muted">
                {preview.tracksRepresentingUnion
                  ? "Tracks union approval"
                  : Math.abs(driftDelta) < 0.5
                    ? `Steady near ${formatPercent(unionCurrent, 1)}`
                    : `${driftDelta < 0 ? "Drifts down" : "Drifts up"} from ${formatPercent(
                        unionCurrent,
                        1
                      )}`}
              </p>
            </div>

            <div className="space-y-0.5 rounded-lg border border-card-border bg-card p-3">
              <span className="block text-body-sm text-muted">Staffing fill target</span>
              <p
                className={`text-body font-bold tabular-nums ${
                  preview.projectedStaffingTarget >= 0.98
                    ? "text-success"
                    : preview.projectedStaffingTarget >= 0.8
                      ? "text-warning"
                      : "text-error"
                }`}
              >
                {Math.round(preview.projectedStaffingTarget * 100)}%
              </p>
              <p className="text-body-sm text-muted">
                {preview.poolIsTight
                  ? "Higher pay wins share in tight pool"
                  : "State pool has spare labour"}
              </p>
            </div>
          </div>

          {preview.currentBillPerTurn != null &&
            preview.projectedBillPerTurn != null &&
            formatCost && (
              <p className="text-body-sm text-muted" role="status">
                Wage bill at {formatScore(draft, 2)}×: about{" "}
                {formatCost(preview.projectedBillPerTurn)} per turn, now{" "}
                {formatCost(preview.currentBillPerTurn)}. An estimate: output and other costs held
                constant.
              </p>
            )}
          {wageMessage && (
            <p className={`text-body-sm font-medium ${wageError ? "text-error" : "text-success"}`}>
              {wageMessage}
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-card-border bg-background/40 px-3.5 py-2.5 text-body-sm">
          <div>
            <span className="font-semibold text-foreground">
              Employer pays {formatScore(activeLevel, 2)}× baseline
            </span>
            {labourCostPerTurn != null && formatCost && (
              <span className="ml-2 text-muted">
                ({fmtPeriodCost(labourCostPerTurn)} across {formatCount(workers)} workers)
              </span>
            )}
          </div>
          {sector.unionWageDemand != null && (
            <span
              className={`rounded-md border px-2 py-0.5 text-body-sm font-semibold ${
                activeLevel >= sector.unionWageDemand
                  ? "border-success/40 bg-success/10 text-success"
                  : "border-warning/40 bg-warning/10 text-warning"
              }`}
            >
              {activeLevel >= sector.unionWageDemand
                ? "Meets union demand"
                : `Below ${formatScore(sector.unionWageDemand, 2)}× demand`}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
