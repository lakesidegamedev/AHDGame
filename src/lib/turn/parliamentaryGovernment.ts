/**
 * Parliamentary government vote processing. processParliamentaryGovernmentVotes
 * closes appointment and no-confidence votes for one country at a time.
 * processParliamentaryNPPAutoAye records NPP votes every four turns.
 */
import type { Db } from "mongodb";
import {
  getNoConfidenceVotesCollection,
  getPMAppointmentVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import type { CountryId } from "@/lib/constants/countries";
import { resolveGoverningPartyIdsFromDocuments } from "@/lib/government/governingPartyIds";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import {
  autoAyeNPPsForParliamentaryAppointment,
  autoVoteNPPsForNoConfidence,
  processParliamentaryGovernmentVotes,
  resolveParliamentaryAppointmentVote,
  resolveParliamentaryNoConfidenceVote,
} from "@/lib/parliament/governmentVotes";

export { resolveGoverningPartyIdsFromDocuments };
export { getLargestParty } from "./parliamentary/rules/seats";
export { isVoteClosed, noConfidenceMotionCarries } from "./parliamentary/rules/votes";
export { tallySeatsByParty, tallySeatsByPartyForCountries } from "./parliamentary/seats";
export { resolveOppositionLeader } from "@/lib/parliament/oppositionLeader";
export {
  ensureParliamentaryGovernmentFormation,
  getParliamentaryCountryIds,
  updateParliamentaryGovernmentSeats,
  syncRulingPartyIdFromFormedGovernment,
} from "./parliamentary/governmentFormation";
export {
  resetParliamentaryGovernmentAfterElection,
  updateSeatCountsOnly,
  openConfidenceMotionForIncumbent,
} from "./parliamentary/postElection";
export { appointPrimeMinister } from "./parliamentary/primeMinisterAppointment";
export {
  unformGovernmentAndVacatePM,
  cancelActiveNoConfidenceVotes,
} from "./parliamentary/primeMinisterVacancy";
export {
  checkAppointmentEligibility,
  type AppointmentEligibility,
} from "@/lib/parliament/appointmentEligibility";
export { LOWER_CHAMBER_FAIL_STATUSES, failInProgressBills } from "./parliamentary/dissolutionBills";
export {
  autoAyeNPPsForParliamentaryAppointment,
  autoVoteNPPsForNoConfidence,
  processParliamentaryGovernmentVotes,
  resolveParliamentaryAppointmentVote,
  resolveParliamentaryNoConfidenceVote,
};

/**
 * Every-4-turn NPP auto-vote pass for all active PM appointment votes, plus
 * the country's active no-confidence motion (party-line default).
 * Multiple appointment votes may be active concurrently.
 * CRITICAL: filters by countryId.
 */
export async function processParliamentaryNPPAutoAye(
  db: Db,
  countryId: CountryId,
  _now: Date,
  currentTurn: number
): Promise<void> {
  if (currentTurn % 4 !== 0) return;

  const activeVotes = await getPMAppointmentVotesCollection(db)
    .find({ countryId, status: "active" })
    .toArray();

  const activeNoConfidence = await getNoConfidenceVotesCollection(db).findOne({
    countryId,
    status: "active",
  });
  if (activeVotes.length === 0 && !activeNoConfidence) return;
  const offices = await loadRuntimeCountryOffices(db, countryId);

  for (const vote of activeVotes) {
    await autoAyeNPPsForParliamentaryAppointment(db, countryId, vote._id, offices);
  }

  // Same cadence for an active confidence motion, so the live tally shows the
  // benches as they stand instead of an empty chamber until resolution.
  if (activeNoConfidence) {
    await autoVoteNPPsForNoConfidence(db, countryId, activeNoConfidence._id, offices);
  }
}
