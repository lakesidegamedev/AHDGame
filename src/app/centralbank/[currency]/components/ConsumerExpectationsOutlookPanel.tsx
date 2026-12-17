"use client";

import type {
  BaselineInflationOutlook,
  MacroOutlookRisk,
} from "@/lib/budget/rules/inflationOutlook";
import type { InflationExpectationStatus } from "@/lib/budget/rules/inflationExpectations";
import { formatPercent, formatPercentagePoints } from "@/lib/ui/numbers";
import { CentralBankFigure, CentralBankSection } from "./CentralBankSection";

const STATUS_LABEL: Record<InflationExpectationStatus, string> = {
  unanchored_deflation: "Unanchored deflation",
  drifting_low: "Drifting below target",
  anchored: "Anchored near target",
  drifting_high: "Drifting above target",
  unanchored_inflation: "Unanchored inflation",
};

const STATUS_TONE: Record<InflationExpectationStatus, string> = {
  unanchored_deflation: "text-error",
  drifting_low: "text-warning",
  anchored: "text-foreground",
  drifting_high: "text-warning",
  unanchored_inflation: "text-error",
};

const RISK_LABEL: Record<MacroOutlookRisk, string> = {
  deflation_trap: "Deflation trap risk",
  deflation_risk: "Deflation risk",
  on_track: "On track near target",
  overheating_risk: "Overheating risk",
  inflation_spiral: "Inflation spiral risk",
};

const RISK_BADGE_STYLE: Record<MacroOutlookRisk, string> = {
  deflation_trap: "border-error/40 bg-error/10 text-error",
  deflation_risk: "border-warning/40 bg-warning/10 text-warning",
  on_track: "border-success/40 bg-success/10 text-success",
  overheating_risk: "border-warning/40 bg-warning/10 text-warning",
  inflation_spiral: "border-error/40 bg-error/10 text-error",
};

function formatDurableShift(shiftPct: number): { value: string; tone: string } {
  if (shiftPct <= -5) return { value: `${shiftPct}% deferred`, tone: "text-error" };
  if (shiftPct < 0) return { value: `${shiftPct}% deferred`, tone: "text-warning" };
  if (shiftPct >= 10) return { value: `+${shiftPct}% front-loaded`, tone: "text-error" };
  if (shiftPct > 0) return { value: `+${shiftPct}% front-loaded`, tone: "text-warning" };
  return { value: "Normal (0%)", tone: "text-foreground" };
}

function formatStreakHint(streak: number, status: InflationExpectationStatus): string {
  const statusText = STATUS_LABEL[status];
  if (streak <= -2) return `${statusText} · ${Math.abs(streak)} turns in deflation`;
  if (streak >= 2) return `${statusText} · ${streak} turns above band`;
  return statusText;
}

/** Centered bipolar bar from -45% deferred to +30% front-loaded. */
function DurableDemandGauge({ shiftPct }: { shiftPct: number }) {
  const minShift = -45;
  const maxShift = 30;
  const span = maxShift - minShift;
  const zeroPct = ((0 - minShift) / span) * 100;
  const clamped = Math.max(minShift, Math.min(maxShift, shiftPct));
  const markerPct = ((clamped - minShift) / span) * 100;
  const fillLeft = Math.min(zeroPct, markerPct);
  const fillWidth = Math.abs(markerPct - zeroPct);
  const fillColor =
    clamped < 0
      ? "bg-info"
      : clamped >= 10
        ? "bg-error"
        : clamped > 0
          ? "bg-warning"
          : "bg-success";

  return (
    <div className="mt-1.5">
      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-card-muted">
        <div
          aria-hidden
          className="absolute top-0 bottom-0 w-px bg-muted/60"
          style={{ left: `${zeroPct}%` }}
        />
        {fillWidth > 0 && (
          <div
            aria-hidden
            className={`absolute top-0 bottom-0 rounded-full ${fillColor}`}
            style={{ left: `${fillLeft}%`, width: `${fillWidth}%` }}
          />
        )}
      </div>
      <div className="relative mt-1 h-4 text-body-sm text-muted">
        <span className="absolute left-0">-45%</span>
        <span className="absolute -translate-x-1/2" style={{ left: `${zeroPct}%` }}>
          0%
        </span>
        <span className="absolute right-0">+30%</span>
      </div>
    </div>
  );
}

export function ConsumerExpectationsOutlookPanel({
  outlook,
  enabled,
}: {
  outlook: BaselineInflationOutlook;
  enabled: boolean;
}) {
  const durable = formatDurableShift(outlook.durableDemandShiftPct);
  const next = outlook.trajectory[0];
  const projectedDelta = outlook.projectedInflation - outlook.currentInflation;
  const projectedHint =
    Math.abs(projectedDelta) < 0.15
      ? "Flat if current policy holds"
      : `${formatPercentagePoints(projectedDelta, 2)} if policy holds`;

  return (
    <CentralBankSection
      title="Consumer expectations & macro outlook"
      meta={
        enabled
          ? `This ${outlook.horizonTurns}-turn projection holds policy and the latest money balance steady. Older readings roll out each turn. New spending, shortages or currency moves can change the path.`
          : "Preview readouts based on current policy (projected path shown on the Inflation chart above). Enable Consumer Expectations in Admin to activate."
      }
      action={
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-md border px-2 py-0.5 text-body-sm font-medium ${RISK_BADGE_STYLE[outlook.risk]}`}
          >
            {RISK_LABEL[outlook.risk]}
          </span>
          {!enabled && (
            <span className="rounded-md border border-card-border bg-card-elevated px-2 py-0.5 font-mono text-body-sm text-muted">
              PREVIEW
            </span>
          )}
        </div>
      }
    >
      {next && (
        <p className="mb-3 text-body-sm">
          <strong>Next turn</strong> {formatPercent(next.cpi, 2)} inflation (
          {formatPercentagePoints(next.cpi - outlook.currentInflation, 2)} from now). Raising rates
          cools demand. Cutting rates supports it. A change starts working immediately and can take
          up to 12 turns to take full effect.
        </p>
      )}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <CentralBankFigure
          label="Expected CPI"
          value={formatPercent(outlook.expectedInflation, 2)}
          hint={formatStreakHint(outlook.offTargetInflationStreak, outlook.status)}
          valueClassName={STATUS_TONE[outlook.status]}
        />
        <div>
          <CentralBankFigure
            label="Durable demand shift"
            value={durable.value}
            valueClassName={durable.tone}
          />
          <DurableDemandGauge shiftPct={outlook.durableDemandShiftPct} />
        </div>
        <CentralBankFigure
          label="Real rate (vs. expected)"
          value={formatPercentagePoints(outlook.realPolicyRatePct, 2)}
          hint={`Neutral real ${formatPercentagePoints(outlook.neutralRealRatePct, 2)}`}
          valueClassName={
            outlook.realPolicyRatePct < -0.5
              ? "text-error"
              : outlook.realPolicyRatePct > outlook.neutralRealRatePct + 2
                ? "text-warning"
                : "text-foreground"
          }
        />
        <CentralBankFigure
          label={`${outlook.horizonTurns}-turn CPI projection`}
          value={formatPercent(outlook.projectedInflation, 2)}
          hint={projectedHint}
          valueClassName={
            outlook.risk === "deflation_trap" || outlook.risk === "inflation_spiral"
              ? "text-error"
              : outlook.risk === "deflation_risk" || outlook.risk === "overheating_risk"
                ? "text-warning"
                : "text-foreground"
          }
        />
      </div>
    </CentralBankSection>
  );
}
