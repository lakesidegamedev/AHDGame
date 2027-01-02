import type { CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";

/** Half a game year: the low a wave of layoffs is measured from. */
export const LAYOFF_WINDOW_TURNS = TURNS_PER_DAY;
/** A rise in unemployment up to this size, in points, is an ordinary slowdown. */
export const NORMAL_UNEMPLOYMENT_RISE = 2;

/** Goods a household cannot go without. */
export const ESSENTIAL_GOODS: readonly CommodityType[] = ["food", "energy", "pharmaceuticals"];
/** Share of essential orders, in percent, that goes unfilled in an ordinary turn. */
export const NORMAL_UNFILLED_PCT = 10;

/**
 * Points unemployment has risen above its recent low, past an ordinary slowdown.
 * Null without at least two readings.
 */
export function layoffGap(points: readonly { turn: number; value: number }[]): number | null {
  const usable = points.filter((p) => Number.isFinite(p.value));
  if (usable.length < 2) return null;
  const latest = usable.reduce((a, b) => (b.turn > a.turn ? b : a));
  const low = Math.min(...usable.map((p) => p.value));
  return Math.max(0, latest.value - low - NORMAL_UNEMPLOYMENT_RISE);
}

export interface EssentialOrders {
  /** Units households asked for, substitution orders included. */
  requested: number;
  /** The part of `requested` that only replaces a sold-out first choice. */
  spillover: number;
  filled: number;
}

/**
 * Percent of the worst-supplied essential good that households could not get,
 * past an ordinary turn. Null when no essential was ordered.
 */
export function shortageGap(orders: readonly EssentialOrders[]): number | null {
  let worst: number | null = null;
  for (const { requested, spillover, filled } of orders) {
    const firstChoice = requested - Math.max(0, spillover);
    if (!(firstChoice > 0)) continue;
    const unfilled = 100 * (1 - Math.min(1, Math.max(0, filled) / firstChoice));
    worst = Math.max(worst ?? 0, unfilled);
  }
  return worst === null ? null : Math.max(0, worst - NORMAL_UNFILLED_PCT);
}
