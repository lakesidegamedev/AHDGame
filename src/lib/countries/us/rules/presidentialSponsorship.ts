export function supportsPresidentialSponsorship(countryId: string) {
  return countryId === "US";
}

/** Officials created before country IDs were introduced hold US seats. */
export function usOfficialCountryFilter() {
  return { $or: [{ countryId: "US" as const }, { countryId: { $exists: false } }] };
}
