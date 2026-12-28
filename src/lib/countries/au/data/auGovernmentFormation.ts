import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getCountryConfig } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Build the AU governmentFormations doc for 2027-default (parliamentary monarchy).
 * Links the seated Governor-General, Prime Minister, and House seat counts.
 */
export async function buildAuGovernmentFormation(
  db: Db,
  now: Date
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const [regions, governorGeneral, primeMinister, mpRows] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "AU" }, { projection: { houseDistricts: 1 } })
      .toArray(),
    electedOfficialsCollection(db).findOne({ countryId: "AU", officeType: "governorGeneral" }),
    electedOfficialsCollection(db).findOne({ countryId: "AU", officeType: "primeMinister" }),
    electedOfficialsCollection(db).find({ countryId: "AU", officeType: "mp" }).toArray(),
  ]);

  const regionSeatTotal = regions.reduce((sum, r) => sum + (r.houseDistricts ?? 0), 0);
  const totalSeats =
    regionSeatTotal > 0
      ? regionSeatTotal
      : getCountryConfig("AU", "2027-default").legislature.lowerChamber.seats;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;

  const seatsByParty: Record<string, number> = {};
  for (const row of mpRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const hasHos = governorGeneral?.nppId != null;
  const hasPm = primeMinister?.nppId != null;
  const formed = hasHos || hasPm;
  const governingPartyId = formed ? (primeMinister?.party ?? governorGeneral?.party) || null : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "AU",
    countryId: "AU",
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
    pmName: primeMinister?.characterName ?? governorGeneral?.characterName ?? null,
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
    hosNppId: governorGeneral?.nppId ?? null,
    hosName: governorGeneral?.characterName ?? null,
  };
}
