import type { CountryId } from "@/lib/constants/countriesCore";
import type { CountryIdentity } from "./contract";
import { RU_IDENTITY_2027 } from "./ru/identity";
import { UKR_IDENTITY_2027 } from "./ukr/identity";

/**
 * Era-scoped identity overrides keyed by preset then country code, keeping
 * country-specific rules inside src/lib/countries/ without branching in
 * shared identity registries.
 */
export const ERA_COUNTRY_IDENTITIES: Readonly<
  Record<string, Partial<Record<CountryId, CountryIdentity>>>
> = {
  "2027-default": {
    RU: RU_IDENTITY_2027,
    UKR: UKR_IDENTITY_2027,
  },
};

export function getEraCountryIdentity(
  countryId: CountryId,
  preset?: string
): CountryIdentity | undefined {
  return preset ? ERA_COUNTRY_IDENTITIES[preset]?.[countryId] : undefined;
}
