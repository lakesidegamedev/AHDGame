import {
  INCOME_TIERS,
  incomeTaxRate,
  type IncomeTaxRates,
  type IncomeTier,
} from "./incomeTaxTiers";

export const CAPITAL_GAINS_TAX_KEYS = {
  low: "capitalGainsTaxLow",
  middle: "capitalGainsTaxMiddle",
  high: "capitalGainsTaxHigh",
} as const;
export type CapitalGainsTaxKey = (typeof CAPITAL_GAINS_TAX_KEYS)[IncomeTier];
export interface CapitalGainsTaxRates extends IncomeTaxRates {
  capitalGainsTaxLow?: number;
  capitalGainsTaxMiddle?: number;
  capitalGainsTaxHigh?: number;
}
export function capitalGainsTierForTaxKey(key: string): IncomeTier | undefined {
  return INCOME_TIERS.find((tier) => CAPITAL_GAINS_TAX_KEYS[tier] === key);
}
export function capitalGainsTaxRate(rates: CapitalGainsTaxRates, tier: IncomeTier): number {
  const rate = rates[CAPITAL_GAINS_TAX_KEYS[tier]] ?? incomeTaxRate(rates, tier);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100)
    throw new Error("Invalid capital-gains tax rate");
  return rate;
}
export function initializeCapitalGainsTaxRates<T extends CapitalGainsTaxRates>(
  rates: T
): T & Record<CapitalGainsTaxKey, number> {
  return {
    ...rates,
    capitalGainsTaxLow: capitalGainsTaxRate(rates, "low"),
    capitalGainsTaxMiddle: capitalGainsTaxRate(rates, "middle"),
    capitalGainsTaxHigh: capitalGainsTaxRate(rates, "high"),
  };
}
