import type { Db } from "mongodb";
import { getAllCountryAccess } from "@/lib/countryAccess";
import type { CountryId } from "@/lib/constants/countries";
import { statesCollection } from "@/lib/db/repositories/states";

/** War targets must belong to this world and have a front on the regional map. */
export async function listWarDeclarationTargets(db: Db) {
  const [access, mappedCountries] = await Promise.all([
    getAllCountryAccess(db),
    statesCollection(db).distinct("countryId"),
  ]);
  const mapped = new Set(mappedCountries);
  return (Object.entries(access) as [CountryId, (typeof access)[CountryId]][])
    .filter(([countryId, status]) => status.registered && mapped.has(countryId))
    .map(([countryId, status]) => ({ countryId, economyOnly: status.econOnly }));
}
