/**
 * Turns a NOMINAL revenue-trend growth reading into a REAL growth rate by
 * stripping lagged inflation. Pure: plain numbers in, plain numbers out.
 *
 * Sector revenue is priced in nominal terms, so without deflating it,
 * double-digit inflation would pass straight into real GDP growth. Extreme
 * growth readings (whether from a founding-window startup base or a real
 * industrial capex boom) stay strictly monotone here: callers clamp the owned
 * signal to [SECTOR_SIGNAL_MIN, SECTOR_SIGNAL_MAX], and `shareWeightedGrowth`
 * weights owned companies by their share of regional revenue so tiny
 * newly-founded bases stay gentle without creating a discontinuous cliff on
 * booming industrial regions.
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
