import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Build the SE governmentFormations doc for 2027-default (parliamentary
 * constitutional monarchy). Links the seated Prime Minister and Riksdag seat
 * counts so the NPP governing brain operates from turn 1.
 */
export async function buildSeGovernmentFormation(
  db: Db,
  now: Date
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const [regions, primeMinister, memberRows] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "SE" }, { projection: { houseDistricts: 1 } })
      .toArray(),
    electedOfficialsCollection(db).findOne({ countryId: "SE", officeType: "primeMinister" }),
    electedOfficialsCollection(db).find({ countryId: "SE", officeType: "member" }).toArray(),
  ]);

  const regionSeatTotal = regions.reduce((sum, r) => sum + (r.houseDistricts ?? 0), 0);
  const totalSeats =
    regionSeatTotal > 0 ? regionSeatTotal : COUNTRY_CONFIGS.SE.legislature.lowerChamber.seats;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;

  const seatsByParty: Record<string, number> = {};
  for (const row of memberRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const formed = primeMinister?.nppId != null;
  const governingPartyId = formed ? (primeMinister?.party ?? null) : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "SE",
    countryId: "SE",
    cycle: 1,
    status: formed ? "formed" : "pending",
    formationType: formed
      ? totalSeatsSupporting >= majorityThreshold
        ? "majority"
        : "minority"
      : null,
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: primeMinister?.nppId ?? null,
    pmName: primeMinister?.characterName ?? null,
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
  };
}
