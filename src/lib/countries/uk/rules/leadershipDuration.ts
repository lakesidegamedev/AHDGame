export const UK_NATIONAL_LEADERSHIP_MIN_DURATION_TURNS = 96;

export function isUkLeadershipDurationCountry(countryId?: string | null): boolean {
  return countryId?.toUpperCase() === "UK";
}
