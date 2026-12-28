import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { livingConflictsCollection } from "@/lib/db/repositories/livingConflicts";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";

export interface ForeignNationalizationTarget {
  sectorId: ObjectId;
  sectorType: CorporateSector["sectorType"];
  donorId: ObjectId;
  donorName: string;
  ownerCountryId: CountryId;
}

export type ForeignNationalizationResolution =
  { ok: true; target: ForeignNationalizationTarget } | { ok: false; error: string };

export interface NationalizeForeignAssetInput {
  sectorId?: string;
  targetSectorId?: string;
  targetCorporationId?: string;
  corporationId?: string;
  targetCountryId?: string;
}

type ForeignDonorPick = Pick<
  Corporation,
  "_id" | "name" | "countryId" | "countryOwnerId" | "ownershipState"
>;

function isForeignPrivateDonor(donor: ForeignDonorPick, countryId: CountryId): boolean {
  return (
    typeof donor.countryId === "string" && donor.countryId !== countryId && !isStateOwned(donor)
  );
}

function selectedSectorId(action: NationalizeForeignAssetInput): string | undefined {
  return action.sectorId ?? action.targetSectorId;
}

function selectedCorporationId(action: NationalizeForeignAssetInput): string | undefined {
  return action.targetCorporationId ?? action.corporationId;
}

export async function resolveForeignNationalizationTarget(
  db: Db,
  countryId: CountryId,
  action: NationalizeForeignAssetInput
): Promise<ForeignNationalizationResolution> {
  const sectors = corporateSectorsCollection(db);
  const corps = corporationsCollection(db);
  const ownerProjection = { _id: 1, name: 1, countryId: 1, countryOwnerId: 1, ownershipState: 1 };

  const sectorId = selectedSectorId(action);
  if (sectorId) {
    if (!ObjectId.isValid(sectorId)) {
      return { ok: false, error: "Invalid nationalization sector id." };
    }
    const sector = await sectors.findOne({ _id: new ObjectId(sectorId) });
    if (!sector) return { ok: false, error: "Target sector not found." };
    if (sector.countryId !== countryId) {
      return { ok: false, error: "Target sector does not operate in this country." };
    }
    const donor = await corps.findOne<ForeignDonorPick>(
      { _id: sector.corporationId },
      { projection: ownerProjection }
    );
    if (!donor) return { ok: false, error: "Target corporation not found." };
    if (!isForeignPrivateDonor(donor, countryId)) {
      return { ok: false, error: "Target sector is not owned by a foreign private corporation." };
    }
    if (action.targetCountryId && donor.countryId !== action.targetCountryId) {
      return { ok: false, error: "Target sector owner does not match the requested country." };
    }
    return {
      ok: true,
      target: {
        sectorId: sector._id,
        sectorType: sector.sectorType,
        donorId: donor._id,
        donorName: donor.name,
        ownerCountryId: donor.countryId as CountryId,
      },
    };
  }

  const corporationId = selectedCorporationId(action);
  if (corporationId) {
    if (!ObjectId.isValid(corporationId)) {
      return { ok: false, error: "Invalid nationalization corporation id." };
    }
    const donor = await corps.findOne<ForeignDonorPick>(
      { _id: new ObjectId(corporationId) },
      { projection: ownerProjection }
    );
    if (!donor) return { ok: false, error: "Target corporation not found." };
    if (!isForeignPrivateDonor(donor, countryId)) {
      return { ok: false, error: "Target corporation is not a foreign private owner." };
    }
    if (action.targetCountryId && donor.countryId !== action.targetCountryId) {
      return { ok: false, error: "Target corporation does not match the requested country." };
    }
    const sector = await sectors.findOne(
      { corporationId: donor._id, countryId },
      { sort: { revenue: -1, _id: 1 } }
    );
    if (!sector) return { ok: false, error: "Corporation has no sector in this country." };
    return {
      ok: true,
      target: {
        sectorId: sector._id,
        sectorType: sector.sectorType,
        donorId: donor._id,
        donorName: donor.name,
        ownerCountryId: donor.countryId as CountryId,
      },
    };
  }

  const candidates = await sectors.find({ countryId }).limit(200).toArray();
  if (candidates.length === 0) {
    return { ok: false, error: "No foreign-owned sectors are available in this country." };
  }
  const donorIds = [
    ...new Map(
      candidates.map((sector) => [sector.corporationId.toString(), sector.corporationId])
    ).values(),
  ];
  const donors = await corps
    .find<ForeignDonorPick>({ _id: { $in: donorIds } }, { projection: ownerProjection })
    .toArray();
  const donorsById = new Map(donors.map((donor) => [donor._id.toString(), donor]));
  const eligible = candidates
    .map((sector) => ({
      sector,
      donor: donorsById.get(sector.corporationId.toString()),
    }))
    .filter(
      (entry): entry is { sector: CorporateSector; donor: ForeignDonorPick } =>
        entry.donor !== undefined &&
        isForeignPrivateDonor(entry.donor, countryId) &&
        (!action.targetCountryId || entry.donor.countryId === action.targetCountryId)
    )
    .sort(
      (a, b) =>
        (b.sector.revenue ?? 0) - (a.sector.revenue ?? 0) ||
        a.sector._id.toString().localeCompare(b.sector._id.toString())
    );
  const pick = eligible[0];
  if (!pick) {
    return { ok: false, error: "No foreign-owned sectors are available in this country." };
  }
  return {
    ok: true,
    target: {
      sectorId: pick.sector._id,
      sectorType: pick.sector.sectorType,
      donorId: pick.donor._id,
      donorName: pick.donor.name,
      ownerCountryId: pick.donor.countryId as CountryId,
    },
  };
}

/** Conflict family whose active state reflects home-country tension pressure. */
const HOME_CONFLICT_DEF_KEY: Readonly<Record<string, string>> = Object.freeze({
  RU: "russia_ukraine_security",
  CN: "pacific_strait_crisis",
});

/** True when an active embargo or living-conflict tension pressures the country. */
export async function hasAntagonistPressure(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<boolean> {
  const homeConflictDefKey = HOME_CONFLICT_DEF_KEY[countryId];
  const [embargo, conflict] = await Promise.all([
    tradeEmbargoesCollection<TradeEmbargo>(db).findOne(
      {
        $and: [
          { $or: [{ sourceCountry: countryId }, { targetCountry: countryId }] },
          { mode: "block" },
          { $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }] },
        ],
      },
      { projection: { _id: 1 } }
    ),
    livingConflictsCollection<{ _id: unknown }>(db).findOne(
      {
        status: { $in: ["active", "negotiating"] },
        $or: [
          { [`tracks.member:${countryId}`]: { $gte: 1 } },
          ...(homeConflictDefKey ? [{ defKey: homeConflictDefKey }] : []),
        ],
      },
      { projection: { _id: 1 } }
    ),
  ]);
  return embargo != null || conflict != null;
}
