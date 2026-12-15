import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";

/** Only paid purchases from this turn can affect approval, inflation or crises. */
export function settledRetailAffordability(
  reading: MacroMetricsDoc["retailAffordability"],
  turn: number
) {
  if (reading?.source !== "settled" || reading.turn !== turn) return undefined;
  const { stockoutRate, shortageKeptShare, retailCostOfLivingIndex } = reading;
  if (
    ![stockoutRate, shortageKeptShare].every(
      (value) => Number.isFinite(value) && value >= 0 && value <= 1
    ) ||
    !Number.isFinite(retailCostOfLivingIndex) ||
    retailCostOfLivingIndex <= 0
  )
    return undefined;
  return reading;
}
