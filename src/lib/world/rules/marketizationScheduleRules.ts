import type { CountryId } from "@/lib/constants/countries";
import { MARKETIZATION_SCHEDULE } from "@/lib/constants/marketizationSchedule";

/** True when a country's marketization schedule still treats `startingYear` as planned. */
export function isPlannedInStartingYear(
  countryId: CountryId,
  startingYear: number | null | undefined
): boolean {
  const schedule = MARKETIZATION_SCHEDULE[countryId];
  if (!schedule || schedule.length === 0) return false;
  if (startingYear == null) return true;
  return schedule.some((step) => startingYear <= step.throughYear);
}

/**
 * Reclassify legacy post-transition `"planned"` manifest entries as `"market"`
 * once the starting year is past the country's marketization schedule (1992+).
 */
export function adjustEconomyForStartingYear<T extends string>(
  countryId: CountryId,
  startingYear: number | null | undefined,
  declared: T
): T | "market" {
  if (
    !isPlannedInStartingYear(countryId, startingYear) &&
    declared === "planned" &&
    startingYear != null &&
    startingYear >= 1992
  ) {
    return "market";
  }
  return declared;
}
