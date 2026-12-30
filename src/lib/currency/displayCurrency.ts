import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { parseCountryParam } from "@/lib/country/parseCountryParam";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";

/**
 * Resolve the currency a country's domestic amounts display in.
 * With a world `preset`, use the preset-aware home currency (e.g. EUR for Italy
 * in a euro-adopted 2027 world); without one, fall back to the legacy map.
 * Accepts URL-style codes (`uk`), API `countryId` (`UK`), or other casing.
 *
 * Kept in its own leaf module so small callers (the currency prefix helper, the
 * client currency hooks) do not pull the full formatter module into their chunk.
 */
export function resolveCountryDisplayCurrency(
  countryId: string,
  preset?: string | null
): CurrencyCode {
  const trimmed = countryId?.trim() ?? "";
  // Resolve against COUNTRY_CURRENCY_MAP directly so runtime-activated countries
  // (seceded SCO/WAL) resolve too — a static CountryId allowlist would wrongly
  // fall back to USD for them.
  const upper = trimmed.toUpperCase() as CountryId;
  const parsed: CountryId | null =
    upper in COUNTRY_CURRENCY_MAP ? upper : parseCountryParam(trimmed.toLowerCase() || null);
  if (!parsed) return "USD";
  return preset ? getSeedCurrencyCode(parsed, preset) : COUNTRY_CURRENCY_MAP[parsed];
}
