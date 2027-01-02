/**
 * Scores every way of forecasting against the plainest guess: nothing changes. Pure.
 *
 * Each forecast is made standing at a past turn and seeing nothing after it. A method
 * that cannot beat the plain guess at some distance is not shown at that distance.
 */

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
}

/** Overlapping windows mostly repeat each other, so only separate ones count as evidence. */
export const ENOUGH_SEPARATE = 5;
/**
 * On made-up figures, forecasts with real skill scored 0.61 to 0.88 and forecasts of pure
 * chance 0.98 or more. Even a good forecast of one figure loses to a lucky guess four times
 * in ten, so the share won only has to be over half.
 */
export const MOST_RATIO = 0.9;
export const LEAST_WON = 0.5;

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
      return { ahead, starts: starts.size, separate, miss, still, ratio, won, grade };
    });
}
