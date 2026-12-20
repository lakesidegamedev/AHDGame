import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";

/** Resolve the federalBudget document id for a country ("federal" for US, else countryId). */
export function getNationalBudgetId(countryId: CountryId): string {
  return countryId === COUNTRY_CONFIGS.US.id ? "federal" : countryId;
}
