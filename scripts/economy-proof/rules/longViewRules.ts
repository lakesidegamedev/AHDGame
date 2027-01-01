/**
 * Projects a figure many turns ahead from its own history. Pure.
 *
 * Three simple models compete: no change, drifting back to its usual level, and
 * a trend that fades. The first part of the history picks the winner. The rest,
 * which the winner never saw, sets the width of the range, so a figure that is
 * hard to predict gets a wide range instead of a confident wrong answer.
 */
import { quantile } from "@/lib/econometrics/rules/statistics";

export interface Point {
  turn: number;
  value: number;
}

export type Model = "no change" | "returns to normal" | "fading trend";

export interface Projection {
  turnsAhead: number;
  expected: number;
  /** Nine in ten past projections of this kind landed inside a range this wide. */
  low: number;
  high: number;
}

export interface LongView {
  metric: string;
  model: Model;
  from: Point;
  projections: Projection[];
  /** Share of a shock still there one turn later. */
  persistence: number;
  /** Average miss on unseen turns over the miss of assuming no change. Below 1 is useful. */
  skill: number;
  /** Unseen projections that landed in range. Should be near 0.9. */
  covered: number;
  tested: number;
}

/** Levels move in proportion, shares move in points. */
const isLevel = (metric: string) => metric.startsWith("level.");
const inward = (metric: string, value: number) => (isLevel(metric) ? Math.log(value) : value);
/** A share of something cannot leave 0 to 1, however wide the range is. */
const outward = (metric: string, value: number) =>
  isLevel(metric) ? Math.exp(value) : Math.max(0, Math.min(1, value));

/** Enough turns to measure what is normal lately without mixing in an older economy. */
const LOOKBACK = 48;
const TREND = 12;
const FADE = 0.9;

function persistenceOf(series: readonly number[]): number {
  const level = series.reduce((sum, value) => sum + value, 0) / series.length;
  let up = 0;
  let down = 0;
  for (let i = 1; i < series.length; i++) {
    up += (series[i] - level) * (series[i - 1] - level);
    down += (series[i - 1] - level) ** 2;
  }
  return down > 0 ? Math.max(0, Math.min(1, up / down)) : 0;
}

/** Stands at position `now` and projects forward, seeing nothing after it. */
export function projectFrom(
  series: readonly number[],
  ahead: number,
  model: Model,
  now = series.length - 1
): number {
  const last = series[now];
  if (model === "no change") return last;
  const recent = series.slice(Math.max(0, now + 1 - LOOKBACK), now + 1);
  if (model === "returns to normal") {
    const level = recent.reduce((sum, value) => sum + value, 0) / recent.length;
    return level + (last - level) * persistenceOf(recent) ** ahead;
  }
  const start = series[Math.max(0, now - TREND)];
  const slope = (last - start) / Math.min(TREND, now);
  return last + (slope * FADE * (1 - FADE ** ahead)) / (1 - FADE);
}

const MODELS: readonly Model[] = ["no change", "returns to normal", "fading trend"];

/** Misses made by standing at past turns and projecting forward, oldest first. */
function pastMisses(
  series: readonly number[],
  ahead: number,
  model: Model,
  from: number,
  to: number
): number[] {
  const misses: number[] = [];
  for (let now = Math.max(LOOKBACK, from); now + ahead < to; now++)
    misses.push(series[now + ahead] - projectFrom(series, ahead, model, now));
  return misses;
}

const size = (misses: readonly number[]) =>
  misses.length === 0 ? Infinity : misses.reduce((sum, m) => sum + Math.abs(m), 0) / misses.length;

const halfWidth = (misses: readonly number[]) => quantile(misses.map(Math.abs), 0.9);

/**
 * `widen` comes from the scored track record: 1 until real turns show that the
 * ranges have been too narrow or too wide.
 */
export function longView(
  metric: string,
  history: readonly Point[],
  horizons: readonly number[],
  widen = 1
): LongView | null {
  const rows = history
    .filter((row) => Number.isFinite(row.value) && (!isLevel(metric) || row.value > 0))
    .sort((a, b) => a.turn - b.turn);
  const longest = Math.max(...horizons);
  // Each part needs the lookback plus enough separate stretches to learn from.
  if (rows.length < 2 * LOOKBACK + 3 * longest) return null;
  const series = rows.map((row) => inward(metric, row.value));
  const end = series.length;
  const learnt = Math.floor(end * 0.6);
  const scored = MODELS.map((model) => ({
    model,
    miss: horizons.reduce(
      (sum, ahead) =>
        sum +
        size(pastMisses(series, ahead, model, 0, learnt)) /
          Math.max(1e-12, size(pastMisses(series, ahead, "no change", 0, learnt))),
      0
    ),
  })).sort((a, b) => a.miss - b.miss);
  const { model } = scored[0];

  let inside = 0;
  let tested = 0;
  let own = 0;
  let still = 0;
  const projections = horizons.map((ahead): Projection => {
    const early = pastMisses(series, ahead, model, 0, learnt);
    const unseen = pastMisses(series, ahead, model, learnt, end);
    const width = halfWidth(early);
    inside += unseen.filter((miss) => Math.abs(miss) <= width).length;
    tested += unseen.length;
    own += size(unseen);
    still += size(pastMisses(series, ahead, "no change", learnt, end));
    const centre = projectFrom(series, ahead, model);
    // The range uses every past miss, including the recent ones that only tested it.
    const reach = Math.max(width, halfWidth(unseen)) * widen;
    return {
      turnsAhead: ahead,
      expected: outward(metric, centre),
      low: outward(metric, centre - reach),
      high: outward(metric, centre + reach),
    };
  });
  return {
    metric,
    model,
    from: rows[rows.length - 1],
    projections,
    persistence: persistenceOf(series.slice(-3 * LOOKBACK)),
    skill: still > 0 ? own / still : 1,
    covered: tested > 0 ? inside / tested : 0,
    tested,
  };
}

/**
 * What a permanent change that moves a figure by `first` in its first turn adds
 * up to later, if the figure lets go of past shocks as it has done before.
 */
export function builtUp(first: number, persistence: number, ahead: number): number {
  const keep = Math.max(0, Math.min(1, persistence));
  return keep >= 1 ? first * ahead : (first * (1 - keep ** ahead)) / (1 - keep);
}
