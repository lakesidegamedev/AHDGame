import type { CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { NATIONAL_SCOPE } from "@/lib/constants/nationalScope";

/**
 * Infer country from pseudo-state ids used for national-scope bills (federal, uk_national, ca_national, ...).
 * Keeps config in sync with `NATIONAL_SCOPE` plus `{cc}_national` for any configured CountryId.
 */
export function inferCountryIdFromStateId(stateId: string): CountryId | undefined {
  const fromTable = NATIONAL_SCOPE[stateId];
  if (fromTable) return fromTable;

  if (stateId.endsWith("_national")) {
    const prefix = stateId.slice(0, -"_national".length).toUpperCase();
    if (prefix in COUNTRY_CLIENT_CONFIGS) {
      return prefix as CountryId;
    }
  }
  return undefined;
}
