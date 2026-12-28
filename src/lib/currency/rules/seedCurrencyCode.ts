import type { CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencyCodes";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { isEuroAdopted } from "@/lib/currency/rules/euroAdoption";
import { isRubleAdopted } from "@/lib/currency/rules/rubleTransition";
import { isHryvniaAdopted } from "@/lib/currency/rules/hryvniaTransition";

/**
 * Pure preset-aware home currency lookup for client and server callers.
 * Kept separate from currencyRates so client providers do not pull the
 * full seed rate and country-economy tables into the eager root bundle.
 */
export function getSeedCurrencyCode(countryId: CountryId, preset: string): CurrencyCode {
  if (isEuroAdopted(countryId, preset)) return "EUR";
  if (isRubleAdopted(countryId, preset)) return "RUB";
  if (isHryvniaAdopted(countryId, preset)) return "UAH";
  if (
    (preset === "2019-default" || preset === "2027-default") &&
    countryHasFeature("plLib", countryId)
  )
    return "PLN";
  if (
    (preset === "2019-default" || preset === "2027-default") &&
    countryHasFeature("roLib", countryId)
  )
    return "RON";
  if (preset === "2027-default" && countryHasFeature("trLib", countryId)) return "TRY";
  if (preset === "2019-default" && countryHasFeature("bgLib", countryId)) return "BGN";
  return COUNTRY_CURRENCY_MAP[countryId];
}
