/**
 * PM nomination eligibility. checkAppointmentEligibility tests a chair's live
 * party or coalition seats, including whether the bloc has a player-character MP.
 */
import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getFormationChamberSeats } from "@/lib/legislature/lowerChamberSeats";
import { canFormGovernment } from "@/lib/turn/onePartyConstraints";
import { getCountryState } from "@/lib/countryState";
import {
  classifyFormationSeats,
  minoritySeatThreshold,
} from "@/lib/government/rules/appointmentEligibility";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getPoliticalPartiesCollection } from "@/lib/db/collections/politicalParties";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { tallySeatsByParty } from "./seats";
import { sumPartySeats } from "./rules/seats";

export type AppointmentEligibility =
  | {
      eligible: true;
      formationType: "majority" | "coalition" | "minority";
      coalitionId: number | null;
      coalitionPartyIds: string[] | null;
      qualifyingPartyIds: number[];
    }
  | { eligible: false };

/**
 * A party or coalition chair may nominate a PM when their group meets the
 * seat threshold and includes at least one player-character MP. A qualifying
 * coalition takes precedence over the chair's own party.
 *
 * The executive API and nomination routes use live seats so mid-term
 * transfers take effect before the stored formation is refreshed.
 */
export async function checkAppointmentEligibility(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId,
  majorityThreshold: number
): Promise<AppointmentEligibility> {
  // Runtime governmentType so a post-Stage-4 conversion immediately
  // changes the canFormGovernment ruling-party gate.
  const runtime = await getCountryState(db, countryId);
  const runtimeConfig = { governmentType: runtime.governmentType };
  const { lowerOfficeType } = await loadRuntimeCountryOffices(db, countryId);
  // Always compute live to avoid stale stored seatsByParty when a player
  // switches parties mid-term and their seat moves to a new party.
  const seatsByParty = await tallySeatsByParty(db, countryId);
  const liveLowerSeats = await getFormationChamberSeats(db, countryId, seatsByParty);
  const minorityThreshold = minoritySeatThreshold(liveLowerSeats);

  // --- Check as coalition chair first ---
  // A chair of both a party and a qualifying coalition nominates for the whole
  // coalition, so partner-party MPs are nominable; otherwise fall through to
  // the party-only bid below.
  const chairCoalition = await coalitionsCollection(db).findOne({
    countryId,
    chairCharacterId: characterId,
  });

  if (chairCoalition) {
    // One-party state guard: coalitions are not allowed unless the lead
    // member is the ruling party. Load the lead party so the gate can
    // read its regimeStatus.
    const leadPartySeqId = chairCoalition.members[0]?.partySequentialId;
    const leadParty =
      leadPartySeqId !== undefined
        ? await (
            await getPoliticalPartiesCollection(db)
          ).findOne({ countryId, sequentialId: leadPartySeqId })
        : null;
    const memberPartyIds = chairCoalition.members.map((m) => m.partySequentialId);
    const coalitionPartySeqIds = memberPartyIds.map(String);
    const coalitionSeats = sumPartySeats(seatsByParty, coalitionPartySeqIds);
    const strength = classifyFormationSeats(coalitionSeats, majorityThreshold, minorityThreshold);

    if (canFormGovernment(runtimeConfig, leadParty) && strength) {
      const pcMpCount = await (
        await getElectedOfficialsCollection(db)
      ).countDocuments({
        officeType: lowerOfficeType,
        countryId,
        party: { $in: coalitionPartySeqIds },
        isNPP: { $ne: true },
      });
      if (pcMpCount > 0) {
        return {
          eligible: true,
          formationType: strength === "majority" ? "coalition" : "minority",
          coalitionId: chairCoalition.sequentialId,
          coalitionPartyIds: coalitionPartySeqIds,
          qualifyingPartyIds: memberPartyIds,
        };
      }
    }
  }

  // Check as party chair (or acting vice-chair when chair seat vacant).
  // The vice-chair inherits chair authority, including PM-proposal
  // eligibility, when the chair slot is null. Match either the seated chair
  // OR a VC whose chair seat is vacant.
  const chairParty = await (
    await getPoliticalPartiesCollection(db)
  ).findOne({
    countryId,
    $or: [{ chairId: characterId }, { chairId: null, viceChairId: characterId }],
  });

  // One-party state guard: only the ruling party may form government.
  if (!chairParty || !canFormGovernment(runtimeConfig, chairParty)) {
    return { eligible: false };
  }

  const partySeats = seatsByParty[String(chairParty.sequentialId)] ?? 0;
  const formationType = classifyFormationSeats(partySeats, majorityThreshold, minorityThreshold);
  if (formationType) {
    const pcMpCount = await (
      await getElectedOfficialsCollection(db)
    ).countDocuments({
      officeType: lowerOfficeType,
      countryId,
      party: String(chairParty.sequentialId),
      isNPP: { $ne: true },
    });
    if (pcMpCount > 0) {
      return {
        eligible: true,
        formationType,
        coalitionId: null,
        coalitionPartyIds: null,
        qualifyingPartyIds: [chairParty.sequentialId],
      };
    }
  }

  return { eligible: false };
}
