import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

/**
 * Build the BR governmentFormations doc.
 *
 * When a president is already seated, start FORMED with `presidentNppId`
 * linked. Without that link, `appointNppPresident` early-returns on the seated
 * official and never stamps `presidentNppId`, leaving the NPP governing brain
 * without a head.
 *
 * Otherwise status stays `pending` so turn-time seating can form the
 * government.
 *
 * majorityThreshold and totalSeats come from COUNTRY_CONFIGS.BR (257 of 513
 * Chamber of Deputies seats). Brazil is presidential: the President is both
 * head of state and head of government.
 */
export async function buildBrGovernmentFormation(
  db: Db,
  now: Date,
  preset?: string
): Promise<Omit<GovernmentFormation, "createdAt" | "updatedAt">> {
  const config = COUNTRY_CONFIGS.BR;
  const totalSeats = config.legislature.lowerChamber.seats;
  const majorityThreshold = config.coalitionThreshold;

  const [president, chamberRows] = await Promise.all([
    electedOfficialsCollection(db).findOne({
      countryId: "BR",
      officeType: "president",
    }),
    preset === "2027-default"
      ? electedOfficialsCollection(db).find({ countryId: "BR", officeType: "chamber" }).toArray()
      : Promise.resolve([]),
  ]);

  const seatsByParty: Record<string, number> = {};
  for (const row of chamberRows) {
    if (!row.party) continue;
    seatsByParty[row.party] = (seatsByParty[row.party] ?? 0) + (row.seatsHeld ?? 1);
  }

  const hasPresident = Boolean(president?.nppId || president?.characterId);
  const governingPartyId = hasPresident ? (president?.party ?? null) : null;
  const totalSeatsSupporting = governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0;

  return {
    _id: "BR",
    countryId: "BR",
    cycle: 1,
    status: hasPresident ? "formed" : "pending",
    formationType: hasPresident
      ? preset === "2027-default" && totalSeatsSupporting < majorityThreshold
        ? "minority"
        : "majority"
      : null,
    lostMajority: false,
    pmCharacterId: null,
    pmNppId: null,
    pmName: hasPresident ? (president?.characterName ?? null) : null,
    presidentCharacterId: null,
    presidentNppId: president?.nppId ?? null,
    presidentName: hasPresident ? (president?.characterName ?? null) : null,
    governingPartyId,
    coalitionId: null,
    coalitionPartyIds: null,
    totalSeatsSupporting,
    majorityThreshold,
    seatsByParty,
    totalSeats,
    activeVoteId: null,
    formedAt: hasPresident ? now : null,
    formedTurn: hasPresident ? 1 : null,
    collapsedAt: null,
    ...(preset === "2027-default"
      ? {
          hosCharacterId: null,
          hosNppId: president?.nppId ?? null,
          hosName: hasPresident ? (president?.characterName ?? null) : null,
        }
      : {}),
  };
}
