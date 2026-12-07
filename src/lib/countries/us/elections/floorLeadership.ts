import { COUNTRY_CONFIGS } from "@/lib/constants/countries";

/** Ordinary national legislation in this jurisdiction uses the US floor gate. */
export function isUsFloorLeadershipCountry(countryId: string | null | undefined): boolean {
  return countryId === COUNTRY_CONFIGS.US.id;
}
