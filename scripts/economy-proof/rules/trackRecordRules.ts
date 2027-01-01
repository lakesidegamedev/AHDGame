/**
 * The tool's memory of its own predictions, and what it learns from them. Pure.
 *
 * Every projection is written down before its turn happens and marked afterwards.
 * The marks widen or narrow later ranges and decide which figures can be trusted.
 */
import { quantile } from "@/lib/econometrics/rules/statistics";

export interface Prediction {
  metric: string;
  /** Turn the prediction was made from, and the turn it is about. */
  from: number;
  turn: number;
  expected: number;
  low: number;
  high: number;
  /** The figure when the prediction was made: the "nothing changes" guess to beat. */
  still: number;
}

export interface MarkedPrediction extends Prediction {
  actual: number;
}

export interface TrackRecord {
  metric: string;
  marked: number;
  /** Share of real turns that landed in range. The aim is 0.9. */
  inRange: number;
  /** Average miss over the miss of guessing no change. Below 1 is useful. */
  skill: number;
  /** Multiplier for the next ranges. */
  widen: number;
  trust: "trusted" | "too early to say" | "do not use";
}

/** Fewer marks than this say little about a range meant to hold nine times in ten. */
export const ENOUGH_MARKS = 20;

/** Levels miss in proportion, shares in points. */
export const distance = (metric: string, a: number, b: number) =>
  metric.startsWith("level.") ? Math.abs(Math.log(a / b)) : Math.abs(a - b);

export function markPredictions(
  open: readonly Prediction[],
  actual: ReadonlyMap<string, number>
): { marked: MarkedPrediction[]; open: Prediction[] } {
  const marked: MarkedPrediction[] = [];
  const waiting: Prediction[] = [];
  for (const row of open) {
    const value = actual.get(`${row.metric}@${row.turn}`);
    if (value === undefined || !Number.isFinite(value)) waiting.push(row);
    else marked.push({ ...row, actual: value });
  }
  return { marked, open: waiting };
}

export function trackRecord(metric: string, marks: readonly MarkedPrediction[]): TrackRecord {
  const rows = marks.filter((row) => row.metric === metric).slice(-400);
  if (rows.length === 0)
    return { metric, marked: 0, inRange: 0, skill: 1, widen: 1, trust: "too early to say" };
  const inRange = rows.filter((row) => row.actual >= row.low && row.actual <= row.high).length;
  let miss = 0;
  let still = 0;
  const reach: number[] = [];
  for (const row of rows) {
    const off = distance(metric, row.actual, row.expected);
    miss += off;
    still += distance(metric, row.actual, row.still);
    const half = distance(metric, row.high, row.expected);
    if (half > 0) reach.push(off / half);
  }
  const share = inRange / rows.length;
  const skill = still > 0 ? miss / still : 1;
  const enough = rows.length >= ENOUGH_MARKS;
  // One odd stretch must not swing the ranges wildly.
  const widen = enough && reach.length > 0 ? Math.max(0.5, Math.min(4, quantile(reach, 0.9))) : 1;
  const trust = !enough
    ? "too early to say"
    : skill > 1.1 || share < 0.75
      ? "do not use"
      : "trusted";
  return { metric, marked: rows.length, inRange: share, skill, widen, trust };
}
