/** How often calls like this one came true, learned from changes that were forecast and then played. */
import { WORTH_A_LINE, type ChangeEffect } from "./changeRules";

/** One forecast move and what the same figure really did. */
export interface PastCall {
  metric: string;
  /** Forecast turns since the last turn that was really played. */
  after: number;
  said: number;
  real: number;
}
export interface Trust {
  right: number;
  calls: number;
  /** Separate changes those calls come from. */
  changes: number;
}

const SIZES = [WORTH_A_LINE, 0.01, 0.03, 0.1];
/** Forecasts hold up clearly better over the first turns than after them. */
const SOON = 4;
/** Fewer calls than this say nothing yet. */
const ENOUGH = 10;

/** Prices, sales and so on are called with different success, and so are totals. */
const kindOf = (metric: string) => {
  const colon = metric.indexOf(":");
  return colon < 0 ? "total" : metric.slice(0, colon);
};
const sizeOf = (value: number) => SIZES.filter((size) => Math.abs(value) >= size).length;

export function pastCalls(
  forecast: readonly ChangeEffect[],
  played: readonly ChangeEffect[],
  realTurns: number
): PastCall[] {
  const truth = new Map(played.map((one) => [one.metric, one.byTurn]));
  return forecast.flatMap(({ metric, byTurn }) =>
    byTurn.flatMap((said, turn) => {
      const real = truth.get(metric)?.[turn];
      return turn < realTurns || real === undefined || Math.abs(said) < WORTH_A_LINE
        ? []
        : [{ metric, after: turn - realTurns + 1, said, real }];
    })
  );
}

/**
 * Looks for calls of the same kind, size and distance first, and drops the kind when there
 * are too few. Null when nothing like it has been marked.
 */
export function trustIn(
  call: { metric: string; after: number; said: number },
  history: readonly (readonly PastCall[])[]
): Trust | null {
  if (Math.abs(call.said) < WORTH_A_LINE || call.after < 1) return null;
  const alike = (past: PastCall, sameKind: boolean) =>
    sizeOf(past.said) === sizeOf(call.said) &&
    past.after <= SOON === call.after <= SOON &&
    (!sameKind || kindOf(past.metric) === kindOf(call.metric));
  for (const sameKind of [true, false]) {
    const found = history.map((change) => change.filter((past) => alike(past, sameKind)));
    const calls = found.flat();
    if (calls.length >= ENOUGH)
      return {
        right: calls.filter((past) => past.said * past.real > 0).length / calls.length,
        calls: calls.length,
        changes: found.filter((change) => change.length > 0).length,
      };
  }
  return null;
}
