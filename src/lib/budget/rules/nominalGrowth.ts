/**
 * Nominal growth for tax bases and revenue projections.
 *
 * Tax bases and the revenue they produce are nominal: they grow with real output
 * plus the price level, so projecting revenue by real growth alone understates
 * every inflationary year. Deflation floors at zero here, matching the tax-base
 * ceiling. The debt identity keeps it signed instead, because falling prices do
 * shrink nominal GDP. See `nominalGrowthFromReal` in
 * `sovereignDebtSustainability`.
 */

const finiteOr = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** Capped deflation pass-through to nominal tax bases under consumer expectations mode. */
export const DEFLATION_TAX_BASE_FLOOR_PCT = -4.0;

/** Real growth plus inflation (floored at 0 by default, or deflationFloorPct when enabled). */
export function nominalTaxBaseGrowthPct(
  realGrowthPct: number | null | undefined,
  inflationPct: number | null | undefined,
  options?: { deflationFloorPct?: number }
): number {
  const floor =
    typeof options?.deflationFloorPct === "number" && Number.isFinite(options.deflationFloorPct)
      ? options.deflationFloorPct
      : 0;
  return finiteOr(realGrowthPct, 0) + Math.max(floor, finiteOr(inflationPct, 0));
}
