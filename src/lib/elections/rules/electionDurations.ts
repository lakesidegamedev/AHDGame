import { DEFAULT_DURATIONS, US_PRESIDENT_DURATIONS } from "@/lib/constants/electionDurations";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

export function electionDurationsForCountry(electionType: string, countryId?: string) {
  return electionType === "president" && countryHasFeature("usElections", countryId)
    ? US_PRESIDENT_DURATIONS
    : DEFAULT_DURATIONS[electionType];
}
