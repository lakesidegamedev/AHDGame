import { DEFAULT_DURATIONS } from "@/lib/constants/electionDurations";
import { US_PRESIDENT_DURATIONS } from "@/lib/countries/us/rules/presidentialElectionDurations";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

export function electionDurationsForCountry(electionType: string, countryId?: string) {
  return electionType === "president" && countryHasFeature("usElections", countryId)
    ? US_PRESIDENT_DURATIONS
    : DEFAULT_DURATIONS[electionType];
}
