export const CORPORATION_PORTFOLIO_CHART_ROWS = 500;
export const WEALTH_LIST_CHANGE_LOOKBACK_TURNS = 24;
export const TURN_LOG_MIN_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export function wealthListComparisonTurn(snapshotTurn: number): number {
  return Math.max(1, snapshotTurn - WEALTH_LIST_CHANGE_LOOKBACK_TURNS);
}
