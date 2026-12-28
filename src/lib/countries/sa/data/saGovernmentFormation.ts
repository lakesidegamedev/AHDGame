import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getCountryConfig } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Build the SA governmentFormations doc for 2027-default (absolute monarchy
 * mapped onto `onePartyState`). Links the King, Crown Prince, and Majlis
 * al-Shura seat distribution.
 */
export async function buildSaGovernmentFormation(
  db: Db,
  now: Date
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const [regions, king, crownPrince, shuraRows] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "SA" }, { projection: { houseDistricts: 1 } })
      .toArray(),
    electedOfficialsCollection(db).findOne({ countryId: "SA", officeType: "king" }),
    electedOfficialsCollection(db).findOne({ countryId: "SA", officeType: "primeMinister" }),
    electedOfficialsCollection(db)
      .find({ countryId: "SA", officeType: "majlisAlShuraMember" })
      .toArray(),
  ]);

  const regionSeatTotal = regions.reduce((sum, r) => sum + (r.houseDistricts ?? 0), 0);
  const totalSeats =
    regionSeatTotal > 0
      ? regionSeatTotal
      : getCountryConfig("SA", "2027-default").legislature.lowerChamber.seats;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;

  const seatsByParty: Record<string, number> = {};
  for (const row of shuraRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const hasKing = king?.nppId != null;
  const hasCp = crownPrince?.nppId != null;
  const formed = hasKing || hasCp;
  const governingPartyId = formed ? (crownPrince?.party ?? king?.party) || null : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "SA",
    countryId: "SA",
    cycle: 1,
    status: formed ? "formed" : "pending",
    formationType: formed
      ? totalSeatsSupporting >= majorityThreshold
        ? "majority"
        : "minority"
      : null,
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: crownPrince?.nppId ?? null,
    pmName: crownPrince?.characterName ?? king?.characterName ?? null,
    presidentCharacterId: null,
    presidentNppId: king?.nppId ?? null,
    presidentName: king?.characterName ?? null,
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
    hosNppId: king?.nppId ?? null,
    hosName: king?.characterName ?? null,
  };
}
