import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Build the FR governmentFormations doc for 2027-default (semi-presidential
 * Fifth Republic). Links the seated President, Prime Minister, and National
 * Assembly seat counts so the NPP governing brain operates from turn 1.
 */
export async function buildFrGovernmentFormation(
  db: Db,
  now: Date
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const [regions, president, primeMinister, deputyRows] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "FR" }, { projection: { houseDistricts: 1 } })
      .toArray(),
    electedOfficialsCollection(db).findOne({ countryId: "FR", officeType: "president" }),
    electedOfficialsCollection(db).findOne({ countryId: "FR", officeType: "primeMinister" }),
    electedOfficialsCollection(db).find({ countryId: "FR", officeType: "deputy" }).toArray(),
  ]);

  const regionSeatTotal = regions.reduce((sum, r) => sum + (r.houseDistricts ?? 0), 0);
  const totalSeats =
    regionSeatTotal > 0 ? regionSeatTotal : COUNTRY_CONFIGS.FR.legislature.lowerChamber.seats;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;

  const seatsByParty: Record<string, number> = {};
  for (const row of deputyRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const hasPresident = president?.nppId != null;
  const hasPm = primeMinister?.nppId != null;
  const formed = hasPresident || hasPm;
  const governingPartyId = formed ? (primeMinister?.party ?? president?.party) || null : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "FR",
    countryId: "FR",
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
    pmName: primeMinister?.characterName ?? president?.characterName ?? null,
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
