/** Checks the proof against reality: what the live world did on turns a run had predicted. Pure. */
import { mean } from "@/lib/econometrics/rules/statistics";
import { summarizeTurn, type OutcomeDoc } from "./readingRules";
import type { TurnReading } from "./types";

/** Figures the live world keeps for past turns, so they can be compared afterwards. */
const CHECKED = ["level.price", "level.householdBasket", "share.householdFill"] as const;

export interface ForecastRow {
  metric: string;
  turn: number;
  predicted: number;
  actual: number;
  /** Fraction of the actual value for a level, points for a share. */
  miss: number;
}

export function checkForecast(
  runs: readonly TurnReading[][],
  outcomes: readonly OutcomeDoc[]
): ForecastRow[] {
  return outcomes.flatMap((outcome) => {
    const actual = summarizeTurn(outcome.turn, outcome, [], []).metrics;
    const readings = runs.flatMap((run) => run.filter((reading) => reading.turn === outcome.turn));
    if (readings.length === 0) return [];
    return CHECKED.flatMap((metric): ForecastRow[] => {
      const real = actual[metric];
      const predicted = mean(readings.map((reading) => reading.metrics[metric] ?? NaN));
      if (!Number.isFinite(real) || !Number.isFinite(predicted)) return [];
      const miss = metric.startsWith("level.") ? predicted / real - 1 : predicted - real;
      return [{ metric, turn: outcome.turn, predicted, actual: real, miss }];
    });
  });
}
