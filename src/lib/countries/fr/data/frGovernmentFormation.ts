import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getCountryConfig } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

/**
 * Build France's 2027-default governmentFormation document.
 *
 * Semi-presidential continuity calibration: the directly elected President is
 * head of state; the Prime Minister is the head of government. The game models
 * France as a presidential executive (`governmentType: "presidential"`), so the
 * formation tracks the seated President first and links the Prime Minister
 * where the authored 2027 roster supplies one. Seats come from the 577-seat
 * National Assembly, threshold 289.
 */
export async function buildFrGovernmentFormation(
  db: Db,
  now: Date,
  preset: string
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const config = getCountryConfig("FR", preset);
  const totalSeats = config.legislature.lowerChamber?.seats ?? 577;
  const majorityThreshold = config.coalitionThreshold ?? Math.floor(totalSeats / 2) + 1;

  const [president, primeMinister, deputyRows] = await Promise.all([
    electedOfficialsCollection(db).findOne({ countryId: "FR", officeType: "president" }),
    electedOfficialsCollection(db).findOne({ countryId: "FR", officeType: "primeMinister" }),
    electedOfficialsCollection(db).find({ countryId: "FR", officeType: "deputy" }).toArray(),
  ]);

  const seatsByParty: Record<string, number> = {};
  for (const row of deputyRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }
  const hasPresident = president?.nppId != null;
  const hasPm = primeMinister?.nppId != null;
  const formed = hasPresident || hasPm;
  const governingPartyId = formed ? (president?.party ?? primeMinister?.party) || null : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "FR",
    countryId: "FR",
    cycle: 1,
    status: formed ? "formed" : "pending",
    formationType: formed ? "majority" : null,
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
