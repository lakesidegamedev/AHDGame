/**
 * Scores every way of forecasting against the plainest guess: nothing changes. Pure.
 *
 * Each forecast is made standing at a past turn and seeing nothing after it. A method
 * that cannot beat the plain guess at some distance is not shown at that distance.
 */
import { quantile } from "@/lib/econometrics/rules/statistics";
import { longView, type Point } from "./longViewRules";
import { distance } from "./trackRecordRules";

export interface ScoredForecast {
  /** What was forecast, such as "level.price:steel". */
  metric: string;
  from: number;
  ahead: number;
  miss: number;
  /** How far off "nothing changes" was for the same turn. */
  still: number;
}

export type Grade = "beats no change" | "no better than no change" | "too few starts";

export interface Score {
  ahead: number;
  /** Starting turns tried, and how many are far enough apart not to share any turns. */
  starts: number;
  separate: number;
  miss: number;
  still: number;
  /** Average miss over the miss of the plain guess. Below 1 is better. */
  ratio: number;
  /** Share of starting turns where it beat the plain guess. */
  won: number;
  grade: Grade;
  /** Nine in ten plain guesses were within this distance. */
  usualMove: number;
}

/** Overlapping windows mostly repeat each other, so only separate ones count as evidence. */
export const ENOUGH_SEPARATE = 5;
/**
 * On made-up figures, forecasts with real skill scored 0.61 to 0.88 and forecasts of pure
 * chance 0.98 or more. Even a good forecast of one figure loses to a lucky guess four times
 * in ten, so the share won only has to be over half.
 */
const MOST_RATIO = 0.9;
const LEAST_WON = 0.5;

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

export function separateStarts(starts: readonly number[], ahead: number): number {
  let count = 0;
  let free = -Infinity;
  for (const start of [...starts].sort((a, b) => a - b))
    if (start >= free) {
      count++;
      free = start + ahead;
    }
  return count;
}

/** One line for each distance, nearest first. */
export function scoreForecasts(rows: readonly ScoredForecast[]): Score[] {
  return [...new Set(rows.map((row) => row.ahead))]
    .sort((a, b) => a - b)
    .map((ahead): Score => {
      const mine = rows.filter((row) => row.ahead === ahead);
      const starts = new Map<number, ScoredForecast[]>();
      for (const row of mine) starts.set(row.from, [...(starts.get(row.from) ?? []), row]);
      const miss = mean(mine.map((row) => row.miss));
      const still = mean(mine.map((row) => row.still));
      const ratio = still > 0 ? miss / still : 1;
      const wins = [...starts.values()].filter(
        (group) => mean(group.map((row) => row.miss)) < mean(group.map((row) => row.still))
      ).length;
      const won = wins / starts.size;
      const separate = separateStarts([...starts.keys()], ahead);
      const grade: Grade =
        separate < ENOUGH_SEPARATE
          ? "too few starts"
          : ratio <= MOST_RATIO && won > LEAST_WON
            ? "beats no change"
            : "no better than no change";
      const usualMove = quantile(
        mine.map((row) => row.still),
        0.9
      );
      return { ahead, starts: starts.size, separate, miss, still, ratio, won, grade, usualMove };
    });
}

/** Replays the long view from past turns, choosing its model afresh from what was known then. */
export function replayLongView(
  metric: string,
  history: readonly Point[],
  horizons: readonly number[],
  every = 24
): ScoredForecast[] {
  const rows = [...history].sort((a, b) => a.turn - b.turn);
  const at = new Map(rows.map((row) => [row.turn, row.value]));
  const scored: ScoredForecast[] = [];
  for (let end = rows.length - Math.min(...horizons); end > 0; end -= every) {
    const view = longView(metric, rows.slice(0, end), horizons);
    if (!view) break;
    for (const { turnsAhead, expected } of view.projections) {
      const actual = at.get(view.from.turn + turnsAhead);
      if (actual === undefined) continue;
      const miss = distance(metric, actual, expected);
      const still = distance(metric, actual, view.from.value);
      if (Number.isFinite(miss) && Number.isFinite(still))
        scored.push({ metric, from: view.from.turn, ahead: turnsAhead, miss, still });
    }
  }
  return scored;
}

export interface ShownProjection {
  turnsAhead: number;
  /** Null when nothing beats assuming the figure stays where it is. */
  expected: number | null;
  low: number;
  high: number;
  grade: Grade;
}

/** Hides a projection that has not earned its place, and gives the usual size of a move instead. */
export function shownProjection(
  metric: string,
  now: number,
  projection: { turnsAhead: number; expected: number; low: number; high: number },
  score: Score | undefined
): ShownProjection {
  if (score?.grade === "beats no change") return { ...projection, grade: score.grade };
  const grade = score?.grade ?? "too few starts";
  const { turnsAhead } = projection;
  if (!score)
    return { turnsAhead, expected: null, low: projection.low, high: projection.high, grade };
  const level = metric.startsWith("level.");
  const move = score.usualMove;
  return {
    turnsAhead,
    expected: null,
    low: level ? now * Math.exp(-move) : Math.max(0, now - move),
    high: level ? now * Math.exp(move) : Math.min(1, now + move),
    grade,
  };
}
