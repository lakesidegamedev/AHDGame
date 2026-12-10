"use client";

import { TURNS_PER_YEAR } from "@/lib/constants/calendar";

interface TickChipProps {
  /** Active per-turn policy effect; falsy / |tick|<0.0001 renders nothing. */
  tick?: number;
  /** Whether a higher value is better (decides good/bad coloring). */
  isHigherBetter: boolean;
  /** Metric unit suffix (e.g. "%"). */
  suffix?: string;
}

/**
 * Express the current policy effect over a game year. The tooltip keeps the
 * estimate useful for changes below the label's display precision.
 */
export function TickChip({ tick, isHigherBetter, suffix = "" }: TickChipProps) {
  if (!tick || !Number.isFinite(tick) || Math.abs(tick) < 0.0001) return null;
  const good = isHigherBetter ? tick > 0 : tick < 0;
  const inMonths = suffix.trim() === "years";
  const annualChange = Math.abs(tick) * TURNS_PER_YEAR * (inMonths ? 12 : 1);
  const annualAmount =
    annualChange < 0.1
      ? "<0.1"
      : annualChange.toLocaleString("en-US", { maximumFractionDigits: 1 });
  const detail =
    annualChange < 0.01
      ? "less than 0.01"
      : annualChange.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const unit = inMonths ? " mo" : suffix === "%" ? " pp" : suffix;
  const detailUnit = inMonths ? " months" : suffix === "%" ? " percentage points" : suffix;
  const tooltip = `At the current policy rate this would ${tick > 0 ? "rise" : "fall"} by ${detail}${detailUnit} over one game year.`;
  return (
    <span
      title={tooltip}
      className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded border px-1 text-body-sm font-semibold tabular-nums ${
        good ? "border-success/40 text-success" : "border-error/40 text-error"
      }`}
    >
      {tick > 0 ? "↑" : "↓"} {annualAmount}
      {unit}/yr
    </span>
  );
}

export default TickChip;
