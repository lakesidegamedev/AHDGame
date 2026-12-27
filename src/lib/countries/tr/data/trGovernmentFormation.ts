import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { getCountryConfig } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { statesCollection } from "@/lib/db/repositories/states";

/**
 * Build the TR governmentFormations doc. In 2027-default (post-2018
 * presidential system), Turkey has no Prime Minister: the President heads the
 * government and the President's party is `governingPartyId`. Earlier presets
 * retain pre-2018 parliamentary Prime Minister handling.
 */
export async function buildTrGovernmentFormation(
  db: Db,
  now: Date,
  preset: string
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const isPresidential2027 = preset === "2027-default";
  const [regions, president, primeMinister, deputyRows] = await Promise.all([
    statesCollection(db)
      .find({ countryId: "TR" }, { projection: { houseDistricts: 1 } })
      .toArray(),
    electedOfficialsCollection(db).findOne({ countryId: "TR", officeType: "president" }),
    isPresidential2027
      ? Promise.resolve(null)
      : electedOfficialsCollection(db).findOne({ countryId: "TR", officeType: "primeMinister" }),
    electedOfficialsCollection(db).find({ countryId: "TR", officeType: "deputy" }).toArray(),
  ]);

  const regionSeatTotal = regions.reduce((sum, r) => sum + (r.houseDistricts ?? 0), 0);
  const totalSeats =
    regionSeatTotal > 0
      ? regionSeatTotal
      : getCountryConfig("TR", preset).legislature.lowerChamber.seats;
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;

  const seatsByParty: Record<string, number> = {};
  for (const row of deputyRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const hasPresident = president?.nppId != null;
  const hasPm = !isPresidential2027 && primeMinister?.nppId != null;
  const formed = isPresidential2027 ? hasPresident : hasPresident || hasPm;
  const governingPartyId = formed
    ? (isPresidential2027 ? president?.party : (primeMinister?.party ?? president?.party)) || null
    : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "TR",
    countryId: "TR",
    cycle: 1,
    status: formed ? "formed" : "pending",
    formationType: formed
      ? totalSeatsSupporting >= majorityThreshold
        ? "majority"
        : "minority"
      : null,
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: isPresidential2027 ? null : (primeMinister?.nppId ?? null),
    pmName: isPresidential2027
      ? (president?.characterName ?? null)
      : (primeMinister?.characterName ?? president?.characterName ?? null),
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
