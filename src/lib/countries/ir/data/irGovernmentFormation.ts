import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getCountryConfig } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Build the IR governmentFormations doc for 2027-default (Islamic Republic
 * mapped onto `presidential`). Links the elected President and 290-seat Majlis.
 */
export async function buildIrGovernmentFormation(
  db: Db,
  now: Date
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const [regions, supremeLeader, president, majlisRows] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "IR" }, { projection: { houseDistricts: 1 } })
      .toArray(),
    electedOfficialsCollection(db).findOne({ countryId: "IR", officeType: "supremeLeader" }),
    electedOfficialsCollection(db).findOne({ countryId: "IR", officeType: "president" }),
    electedOfficialsCollection(db).find({ countryId: "IR", officeType: "majlisMp" }).toArray(),
  ]);

  const regionSeatTotal = regions.reduce((sum, r) => sum + (r.houseDistricts ?? 0), 0);
  const totalSeats =
    regionSeatTotal > 0
      ? regionSeatTotal
      : getCountryConfig("IR", "2027-default").legislature.lowerChamber.seats;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;

  const seatsByParty: Record<string, number> = {};
  for (const row of majlisRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const formed = president?.nppId != null;
  const governingPartyId = formed ? president?.party || null : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "IR",
    countryId: "IR",
    cycle: 1,
    status: formed ? "formed" : "pending",
    formationType: formed
      ? totalSeatsSupporting >= majorityThreshold
        ? "majority"
        : "minority"
      : null,
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: president?.nppId ?? null,
    pmName: president?.characterName ?? null,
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
    hosNppId: supremeLeader?.nppId ?? president?.nppId ?? null,
    hosName: supremeLeader?.characterName ?? president?.characterName ?? null,
  };
}
