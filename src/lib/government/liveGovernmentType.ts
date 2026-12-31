import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId, type GovernmentType } from "@/lib/constants/countries";
import { getCountryState } from "@/lib/countryState";

/**
 * The country's live government type. A mid-game constitutional reform can
 * replace the seed system, so rules that only apply to parliamentary countries
 * must read the runtime countryState and fall back to the seed config only when
 * no runtime row exists or cannot be read.
 */
export async function getLiveGovernmentType(
  db: Db,
  countryId: CountryId
): Promise<GovernmentType | null> {
  const config = COUNTRY_CONFIGS[countryId];
  if (!config) return null;
  try {
    const state = await getCountryState(db, countryId);
    return state.governmentType ?? config.governmentType;
  } catch {
    return config.governmentType;
  }
}
