import { getBankId } from "@/lib/centralBank/helpers";
import { getCountryIdForCurrency, type CurrencyCode } from "@/lib/constants/currencies";

export function locInterestCredits(amounts: Partial<Record<CurrencyCode, number>>) {
  return Object.entries(amounts)
    .filter(([, amount]) => (amount ?? 0) > 0)
    .map(([currency, amount]) => ({
      bankId: getBankId(getCountryIdForCurrency(currency as CurrencyCode)),
      increments: { reserveBalance: amount! },
    }));
}
