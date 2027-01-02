/**
 * Opening 2027 governments of Hungary, Romania and Bulgaria. Runs after the
 * officials are seated, so the formation links the seated Prime Minister and
 * President and carries the real chamber.
 */
import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { getLargestParty } from "@/lib/turn/parliamentary/rules/seats";

const LOWER_OFFICE = {
  HU: "assemblyDelegate",
  RO: "deputy",
  BG: "assemblyDeputy",
} as const;

export type SeatedParliamentCountry = keyof typeof LOWER_OFFICE;
export const SEATED_PARLIAMENT_COUNTRIES = ["HU", "RO", "BG"] as const;

export async function seedSeatedParliamentFormation2027(
  db: Db,
  log: (msg: string) => void,
  preset: string,
  countryId: SeatedParliamentCountry
): Promise<void> {
  if (preset !== "2027-default") return;
  const officials = electedOfficialsCollection(db);
  const [president, primeMinister, deputies] = await Promise.all([
    officials.findOne({ countryId, officeType: "president" }),
    officials.findOne({ countryId, officeType: "primeMinister" }),
    officials.find({ countryId, officeType: LOWER_OFFICE[countryId] }).toArray(),
  ]);
  if (!primeMinister?.nppId || deputies.length === 0) return;

  const seatsByParty: Record<string, number> = {};
  for (const row of deputies) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }
  const totalSeats = Object.values(seatsByParty).reduce((sum, seats) => sum + seats, 0);
  const majorityThreshold = Math.floor(totalSeats / 2) + 1;
  // A non-party Prime Minister governs through the largest party.
  const governingPartyId =
    primeMinister.party && primeMinister.party !== "independent"
      ? primeMinister.party
      : getLargestParty(seatsByParty);
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;
  const now = new Date();
  const formation: Omit<GovernmentFormation, "_id" | "createdAt" | "updatedAt"> = {
    countryId,
    cycle: 1,
    status: "formed",
    formationType: totalSeatsSupporting >= majorityThreshold ? "majority" : "minority",
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: primeMinister.nppId,
    pmName: primeMinister.characterName ?? null,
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
    formedAt: now,
    formedTurn: 1,
    collapsedAt: null,
    hosCharacterId: null,
    hosNppId: president?.nppId ?? null,
    hosName: president?.characterName ?? null,
  };
  await governmentFormationsCollection(db).updateOne(
    { _id: countryId },
    { $set: { ...formation, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );
  log(`Seeded ${countryId} government formation (${formation.formationType}, ${totalSeats} seats)`);
}
