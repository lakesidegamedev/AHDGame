import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { controlGroupRootByCorpId } from "@/lib/corporations/groups/controlGroups";
import { fetchCorporationNationalSectorSharesByCountry } from "@/lib/corporations/marketShare";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * sectorId -> the control group's combined national share of that site's
 * (country, sectorType), percent. Same measure the turn charges on.
 */
export async function loadGroupNationalShares(
  db: Db,
  corporationId: Corporation["_id"],
  sectors: readonly CorporateSector[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (sectors.length === 0) return result;

  const [corps, states] = await Promise.all([
    corporationsCollection(db)
      .find({}, { projection: { shareholders: 1, totalShares: 1, superShareMultiplier: 1 } })
      .toArray(),
    statesCollection(db)
      .find(
        { _id: { $in: [...new Set(sectors.map((s) => s.stateId))] } },
        { projection: { countryId: 1 } }
      )
      .toArray(),
  ]);
  const rootByCorpId = controlGroupRootByCorpId(corps);
  const own = corporationId.toString();
  const root = rootByCorpId.get(own) ?? own;
  const others = corps.filter((c) => {
    const id = c._id.toString();
    return id !== own && (rootByCorpId.get(id) ?? id) === root;
  });
  const memberIds = [corporationId, ...others.map((c) => c._id)];
  const countryByState = new Map(states.map((s) => [s._id, s.countryId as CountryId]));
  const countryOf = (s: CorporateSector) =>
    (s.countryId as CountryId | undefined) ?? countryByState.get(s.stateId);

  for (const sectorType of new Set(sectors.map((s) => s.sectorType))) {
    const ofType = sectors.filter((s) => s.sectorType === sectorType);
    const countryIds = ofType.flatMap((s) => countryOf(s) ?? []);
    const perMember = await Promise.all(
      memberIds.map((id) =>
        fetchCorporationNationalSectorSharesByCountry(db, {
          corporationId: id,
          sectorType,
          countryIds,
        })
      )
    );
    for (const sector of ofType) {
      const countryId = countryOf(sector);
      if (!countryId) continue;
      const total = perMember.reduce((sum, shares) => sum + (shares.get(countryId) ?? 0), 0);
      result.set(String(sector._id), Math.min(100, total));
    }
  }
  return result;
}
