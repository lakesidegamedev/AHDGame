import type { CurrencyCode } from "@/lib/constants/currencyCodes";

/** Named currencies require a finite, positive quote before money can move. */
export function requireCurrencyRate(code: string, rate: number | undefined): number {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0)
    throw new Error(`Exchange rate unavailable for ${code}`);
  return rate;
}

/**
 * Convert an amount expressed in anchor units into the corporation's
 * `liquidCapital` denomination. Pre-forex corporations (no `liquidCurrencyCode`)
 * keep the anchor value unchanged.
 */
export function anchorToCorpCapital(
  amountAnchor: number,
  liquidCurrencyCode: CurrencyCode | string | null | undefined,
  fxRate: number
): number {
  if (!liquidCurrencyCode) return amountAnchor;
  requireCurrencyRate(liquidCurrencyCode, fxRate);
  return amountAnchor * fxRate;
}

/**
 * Inverse of {@link anchorToCorpCapital}: convert a home-currency amount back
 * into anchor units.
 */
export function corpCapitalToAnchor(
  amountLocal: number,
  liquidCurrencyCode: CurrencyCode | string | null | undefined,
  fxRate: number
): number {
  if (!liquidCurrencyCode) return amountLocal;
  requireCurrencyRate(liquidCurrencyCode, fxRate);
  return amountLocal / fxRate;
}
