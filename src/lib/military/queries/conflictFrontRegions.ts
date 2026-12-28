import type { Db } from "mongodb";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { statesCollection } from "@/lib/db/repositories/states";
import { hostEntitiesOf } from "@/lib/military/hostEntities";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";

export interface FrontRegion {
  id: string;
  name: string;
}

/**
 * The places a war can be divided into: the regions of every host country, or
 * the host itself where the host has no regions of its own (a proxy theatre).
 */
export async function loadConflictFrontRegions(
  db: Db,
  conflict: Pick<ConflictDoc, "hostCountry" | "hostEntities">
): Promise<FrontRegion[]> {
  const hosts = hostEntitiesOf(conflict);
  const rows = await statesCollection(db)
    .find({ countryId: { $in: hosts as CountryId[] } })
    .project<{ _id: string; name?: string; countryId: string }>({ name: 1, countryId: 1 })
    .sort({ _id: 1 })
    .toArray();
  const covered = new Set(rows.map((row) => row.countryId));
  return [
    ...rows.map((row) => ({ id: String(row._id), name: row.name ?? String(row._id) })),
    ...hosts
      .filter((host) => !covered.has(host))
      .map((host) => ({
        id: String(host),
        name: COUNTRY_CONFIGS[host as CountryId]?.name ?? String(host),
      })),
  ];
}
