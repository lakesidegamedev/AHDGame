import { CAPITAL_GAINS_TAX_KEYS } from "@/lib/budget/rules/capitalGainsTaxRates";
import { INCOME_TAX_KEYS } from "@/lib/budget/rules/incomeTaxTiers";

/** A rate hike focused on the low-income tier shifts the burden downward. */
export function taxIncreaseEconomicDirection(taxType?: string): -1 | 1 {
  return taxType === INCOME_TAX_KEYS.low || taxType === CAPITAL_GAINS_TAX_KEYS.low ? 1 : -1;
}

/** Score the change in tax burden on the economic axis, scaled to the legal rate range. */
export function taxSliderNpcEconomic(
  taxSlider: { minRate: number; maxRate: number; taxType?: string },
  currentRate: number,
  proposedRate: number
): number {
  const scale = (taxSlider.maxRate - taxSlider.minRate) / 10;
  if (scale <= 0) return 0;
  const force =
    ((proposedRate - currentRate) * taxIncreaseEconomicDirection(taxSlider.taxType)) / scale;
  return Math.max(-5, Math.min(5, force));
}
