/**
 * Deflates an annualized nominal revenue-trend growth reading into a real growth
 * rate. Pure: plain numbers in, plain numbers out. Callers clamp the owned
 * signal to sector bounds and share-weight it against the background economy.
 */

/** Same band the shared nominal commodity price index uses for its inflation input. */
const DEFLATOR_INFLATION_BOUND: readonly [number, number] = [-2, 25];

/** Strip lagged inflation from an annualized nominal growth reading (%). */
export function realRevenueGrowth(nominalPct: number, inflationPct: number | undefined): number {
  const infl =
    typeof inflationPct === "number" && Number.isFinite(inflationPct)
      ? Math.max(DEFLATOR_INFLATION_BOUND[0], Math.min(DEFLATOR_INFLATION_BOUND[1], inflationPct))
      : 0;
  return ((1 + nominalPct / 100) / (1 + infl / 100) - 1) * 100;
}
