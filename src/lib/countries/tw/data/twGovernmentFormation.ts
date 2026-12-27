import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getCountryConfig } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Build the TW governmentFormations doc for 2027-default (semi-presidential republic).
 * Links the seated President, Premier, and Legislative Yuan seat counts.
 */
export async function buildTwGovernmentFormation(
  db: Db,
  now: Date
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const [regions, president, premier, mpRows] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "TW" }, { projection: { houseDistricts: 1 } })
      .toArray(),
    electedOfficialsCollection(db).findOne({ countryId: "TW", officeType: "president" }),
    electedOfficialsCollection(db).findOne({ countryId: "TW", officeType: "premier" }),
    electedOfficialsCollection(db)
      .find({ countryId: "TW", officeType: "legislativeYuanMp" })
      .toArray(),
  ]);

  const regionSeatTotal = regions.reduce((sum, r) => sum + (r.houseDistricts ?? 0), 0);
  const totalSeats =
    regionSeatTotal > 0
      ? regionSeatTotal
      : getCountryConfig("TW", "2027-default").legislature.lowerChamber.seats;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;

  const seatsByParty: Record<string, number> = {};
  for (const row of mpRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const hasPresident = president?.nppId != null;
  const hasPremier = premier?.nppId != null;
  const formed = hasPresident || hasPremier;
  const governingPartyId = formed ? (president?.party ?? premier?.party) || null : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "TW",
    countryId: "TW",
    cycle: 1,
    status: formed ? "formed" : "pending",
    formationType: formed
      ? totalSeatsSupporting >= majorityThreshold
        ? "majority"
        : "minority"
      : null,
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: premier?.nppId ?? null,
    pmName: premier?.characterName ?? president?.characterName ?? null,
    presidentCharacterId: null,
    presidentNppId: president?.nppId ?? null,
    presidentName: president?.characterName ?? null,
    governingPartyId,
    coalitionId: null,
    coalitionPartyIds: null,
    totalSeatsSupporting,
    majorityThreshold,
    seatsByParty,
    totalSeats,
    activeVoteId: null,
    formedAt: formed ? now : null,
    formedTurn: formed ? 1 : null,
    collapsedAt: null,
    hosCharacterId: null,
    hosNppId: president?.nppId ?? null,
    hosName: president?.characterName ?? null,
  };
}
