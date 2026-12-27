import {
  COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS,
  type CountryId,
} from "@/lib/constants/countriesCoreTables";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

/**
 * Only the US electoral-college race and bespoke presidential engines (NG)
 * use legacy US-style delegate, electoral-college accumulation, and tally
 * initialization. All other direct national presidential races use the
 * generic national ballot pipeline.
 */
export function usesLegacyPresidentialCampaign(election: {
  electionType: string;
  countryId?: string | null;
}): boolean {
  const countryId = election.countryId ?? "US";
  return (
    election.electionType === "president" &&
    (countryHasFeature("usLib", countryId) ||
      COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS.has(countryId as CountryId))
  );
}
