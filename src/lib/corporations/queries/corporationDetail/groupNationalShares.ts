import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { fetchCorporationNationalSectorSharesByCountry } from "@/lib/corporations/marketShare";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";

const OWNERSHIP = { shareholders: 1, totalShares: 1, superShareMultiplier: 1 } as const;

/**
 * Everyone in the company's control group, itself included. Walks up to the
 * ultimate owner, then down through holdings on the shareholder index, so a
 * page view never reads the whole corporations collection.
 */
async function loadControlGroupMembers(
  db: Db,
  corporationId: Corporation["_id"]
): Promise<Corporation["_id"][]> {
  const corps = corporationsCollection(db);
  let root = corporationId;
  const climbed = new Set<string>();
  while (!climbed.has(root.toString())) {
    climbed.add(root.toString());
    const corp = await corps.findOne({ _id: root }, { projection: OWNERSHIP });
    const parent = corp ? getControllingCorporateParent(corp) : null;
    if (!parent) break;
    root = parent.corporationId;
  }
  const members = new Map([[root.toString(), root]]);
  let owners = [root];
  while (owners.length > 0) {
    const held = await corps
      .find({ "shareholders.corporationId": { $in: owners } }, { projection: OWNERSHIP })
      .toArray();
    const ownerIds = new Set(owners.map(String));
    owners = [];
    for (const corp of held) {
      const id = corp._id.toString();
      const parentId = getControllingCorporateParent(corp)?.corporationId.toString();
      if (members.has(id) || !parentId || !ownerIds.has(parentId)) continue;
      members.set(id, corp._id);
      owners.push(corp._id);
    }
  }
  members.set(corporationId.toString(), corporationId);
  return [...members.values()];
}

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

  const [memberIds, states] = await Promise.all([
    loadControlGroupMembers(db, corporationId),
    statesCollection(db)
      .find(
        { _id: { $in: [...new Set(sectors.map((s) => s.stateId))] } },
        { projection: { countryId: 1 } }
      )
      .toArray(),
  ]);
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
