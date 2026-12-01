import { COUNTRY_CONFIGS } from "@/lib/constants/countries";

export function supportsPresidentialSponsorship(countryId: string) {
  return countryId === COUNTRY_CONFIGS.US.id;
}

/** Officials created before country IDs were introduced hold US seats. */
export function usOfficialCountryFilter() {
  return { $or: [{ countryId: COUNTRY_CONFIGS.US.id }, { countryId: { $exists: false } }] };
}
