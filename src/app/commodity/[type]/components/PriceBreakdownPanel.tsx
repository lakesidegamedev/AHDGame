"use client";

import { premiumTrendSentence } from "@/lib/market/priceBreakdownRules";
import type { ScarcityBreakdown } from "@/lib/market/priceBreakdownRules";
import { formatUnits } from "../lib/helpers";
import type { CommodityDetail } from "../types";

const mult = (n: number) => `${n.toFixed(2)}x`;
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

function changePill(b: ScarcityBreakdown): { text: string; className: string } | null {
  if (b.scarcityChange == null) return null;
  if (b.direction === "steady") {
    return { text: "Steady", className: "bg-card-elevated text-muted" };
  }
  const rising = b.direction === "rising";
  return {
    text: `${rising ? "+" : "-"}${pct(Math.abs(b.scarcityChange))}`,
    className: rising ? "bg-error/15 text-error" : "bg-success/15 text-success",
  };
}

function coverTone(coverTurns: number | null): string {
  if (coverTurns == null) return "bg-card-elevated text-muted";
  if (coverTurns < 6) return "bg-error/15 text-error";
  if (coverTurns > 60) return "bg-warning/15 text-warning";
  return "bg-card-elevated text-foreground";
}

/**
 * Compact horizontal KPI strip for price drivers and global stock.
 * Explanations stay in hover tooltips instead of stacked prose blocks.
 */
export default function PriceBreakdownPanel({
  breakdown,
  formatPrice,
  flows,
  unit,
}: {
  breakdown: ScarcityBreakdown | null | undefined;
  formatPrice: (n: number) => string;
  flows?: CommodityDetail["flows"];
  unit?: string;
}) {
  const hasStock = flows?.stockUnits != null && !!unit;
  if (!breakdown && !hasStock) return null;

  const pill = breakdown ? changePill(breakdown) : null;
  const trendTip = breakdown
    ? `Scarcity builds while a good is short and eases back at a set pace after supply catches up. ${premiumTrendSentence(
        breakdown.pressure,
        breakdown.maxMovePerTurn,
        breakdown.pricingLeavesOutBackground
      )}`
    : undefined;
  const colsClass = breakdown && hasStock ? "sm:grid-cols-4" : breakdown ? "sm:grid-cols-3" : "";

  return (
    <section
      aria-label="Price drivers and global stock"
      className={`mb-6 grid grid-cols-2 divide-y divide-card-border overflow-hidden rounded-xl border border-card-border bg-card sm:divide-x sm:divide-y-0 ${colsClass}`}
    >
      {breakdown && (
        <>
          <div
            className="flex flex-col justify-between gap-0.5 px-4 py-3"
            title="Original base price adjusted for cumulative inflation."
          >
            <span className="text-body-sm font-medium text-muted">Adjusted base</span>
            <span className="text-body-lg font-bold tabular-nums text-foreground">
              {formatPrice(breakdown.nominalBase)}
            </span>
            <span className="text-body-sm text-muted">Inflation-adjusted</span>
          </div>

          <div className="flex flex-col justify-between gap-0.5 px-4 py-3" title={trendTip}>
            <span className="text-body-sm font-medium text-muted">Scarcity premium</span>
            <span className="flex flex-wrap items-center gap-1.5 text-body-lg font-bold tabular-nums text-foreground">
              <span>{mult(breakdown.scarcityMult)}</span>
              {pill && (
                <span
                  className={`rounded-full px-2 py-0.5 text-body-sm font-medium ${pill.className}`}
                >
                  {pill.text}
                </span>
              )}
            </span>
            <span className="text-body-sm text-muted">
              {breakdown.direction === "rising"
                ? "Rising last turn"
                : breakdown.direction === "easing"
                  ? "Easing last turn"
                  : breakdown.direction === "steady"
                    ? "Unchanged last turn"
                    : "No prior turn"}
            </span>
          </div>

          <div
            className="flex flex-col justify-between gap-0.5 px-4 py-3"
            title="Producer input cost multiplier passed into the market price."
          >
            <span className="text-body-sm font-medium text-muted">Input cost pass-through</span>
            <span className="text-body-lg font-bold tabular-nums text-foreground">
              {mult(breakdown.costPassThrough)}
            </span>
            <span className="text-body-sm text-muted tabular-nums">
              {breakdown.priceMultiple != null
                ? `${mult(breakdown.priceMultiple)} vs adj. base`
                : "Input multiplier"}
            </span>
          </div>
        </>
      )}

      {hasStock && flows && unit && (
        <div
          className="flex flex-col justify-between gap-0.5 px-4 py-3"
          title="Global stockpile after the latest turn's flows and spoilage. Cover is how many turns the stockpile could satisfy demand with zero production."
        >
          <span className="text-body-sm font-medium text-muted">Global stock</span>
          <span className="flex flex-wrap items-center gap-1.5 text-body-lg font-bold tabular-nums text-foreground">
            <span>{formatUnits(flows.stockUnits!, unit)}</span>
            {flows.coverTurns != null && (
              <span
                className={`rounded-full px-2 py-0.5 text-body-sm font-medium ${coverTone(flows.coverTurns)}`}
              >
                {flows.coverTurns}t cover
              </span>
            )}
          </span>
          <span className="text-body-sm text-muted tabular-nums">Turn {flows.turn} stockpile</span>
        </div>
      )}
    </section>
  );
}
