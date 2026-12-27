/**
 * Parliamentary government vote processing. processParliamentaryGovernmentVotes
 * closes appointment and no-confidence votes for one country at a time.
 * processParliamentaryNPPAutoAye records NPP votes every four turns.
 */
import { withSessionDb } from "@/lib/db/sessionDb";
import type { Db, ObjectId } from "mongodb";
import {
  getGovernmentFormationsCollection,
  getPMAppointmentVotesCollection,
  getNoConfidenceVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import type { CountryId } from "@/lib/constants/countries";
import { resolveGoverningPartyIdsFromDocuments } from "@/lib/government/governingPartyIds";
import {
  loadRuntimeCountryOffices,
  type RuntimeCountryOffices,
} from "@/lib/countries/runtimeOffices";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { resolveParliamentaryAppointmentVoteInTransaction } from "./parliamentary/appointmentResolution";
import { resolveParliamentaryNoConfidenceVoteInTransaction } from "./parliamentary/noConfidenceResolution";
import { loadNppWhipsForGovernmentVote } from "./parliamentary/nppVoting";
import {
  chooseNppAppointmentVote,
  chooseNppNoConfidenceVote,
} from "./parliamentary/rules/nppVoting";
import { isVoteClosed } from "./parliamentary/rules/votes";

export { resolveGoverningPartyIdsFromDocuments };
export { getLargestParty } from "./parliamentary/rules/seats";
export { isVoteClosed, noConfidenceMotionCarries } from "./parliamentary/rules/votes";
export { tallySeatsByParty, tallySeatsByPartyForCountries } from "./parliamentary/seats";
export { resolveOppositionLeader } from "./parliamentary/oppositionLeader";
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
} from "./parliamentary/appointmentEligibility";
export { LOWER_CHAMBER_FAIL_STATUSES, failInProgressBills } from "./parliamentary/dissolutionBills";

/**
 * Process expired votes for the given country.
 * Multiple appointment votes may be active concurrently — resolve all expired ones.
 * If one passes mid-loop, resolveParliamentaryAppointmentVote cancels the rest.
 * CRITICAL: filters by countryId to prevent cross-country vote processing.
 */
export async function processParliamentaryGovernmentVotes(
  db: Db,
  countryId: CountryId,
  now: Date,
  // The turn being processed. Turn-phase callers MUST pass the in-flight turn
  // (gameState.currentTurn is not bumped to newTurn until the turn finishes, so
  // reading it mid-turn is stale by one and resolves votes a turn late).
  // Render-path callers may omit it — at render time gameState.currentTurn is
  // already the last completed turn.
  currentTurnOverride?: number
): Promise<void> {
  let currentTurn = currentTurnOverride;
  if (currentTurn == null) {
    const gsForTurn = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
      _id: "current",
    });
    currentTurn = gsForTurn?.currentTurn ?? 0;
  }

  // Filter the (tiny) active-vote set in memory with isVoteClosed — the same
  // null-safe close decision used by the command and whippable paths
  // (turn-based when closesOnTurn is set, closesAt fallback otherwise). Avoids
  // a $or query and the Mongo type friction of matching missing/null turns.

  // Resolve all expired appointment votes (multiple may be active concurrently)
  const activeAppointments = await getPMAppointmentVotesCollection(db)
    .find({ countryId, status: "active" })
    .toArray();
  const expiredAppointments = activeAppointments.filter((v) => isVoteClosed(v, currentTurn, now));
  const activeNoConfidence = await getNoConfidenceVotesCollection(db).findOne({
    countryId,
    status: "active",
  });
  const confidenceExpired =
    activeNoConfidence && isVoteClosed(activeNoConfidence, currentTurn, now);
  if (expiredAppointments.length === 0 && !confidenceExpired) return;
  const offices = await loadRuntimeCountryOffices(db, countryId);

  for (const vote of expiredAppointments) {
    // If a prior vote in this loop passed and cancelled the rest, this vote's
    // status will have been set to "cancelled" — the resolvers re-read status
    // and skip cancelled votes.
    if (vote.office === "headOfState") {
      // Head-of-state appointment (RU Chairman of the Presidium) resolves
      // through its own path — joint-sitting tally, ceremonial seating,
      // no cabinet/confidence side effects. Dynamic import avoids a static
      // cycle (hosAppointment imports this module's auto-aye).
      const { resolveHeadOfStateAppointmentVote } = await import("@/lib/turn/hosAppointment");
      await resolveHeadOfStateAppointmentVote(db, countryId, vote._id, now, offices);
    } else {
      await resolveParliamentaryAppointmentVote(db, countryId, vote._id, now, offices);
    }
  }

  if (activeNoConfidence && isVoteClosed(activeNoConfidence, currentTurn, now)) {
    await resolveParliamentaryNoConfidenceVote(db, countryId, activeNoConfidence._id, now, offices);
  }
}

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

/**
 * Resolve an expired PM appointment vote for the given country.
 */
export async function resolveParliamentaryAppointmentVote(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  return withSessionDb(db, (tx) =>
    resolveParliamentaryAppointmentVoteInTransaction(
      tx,
      countryId,
      voteId,
      now,
      autoAyeNPPsForParliamentaryAppointment,
      officeLayout
    )
  );
}

/**
 * Resolve an expired no-confidence vote for the given country.
 */
export async function resolveParliamentaryNoConfidenceVote(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  return withSessionDb(db, (tx) =>
    resolveParliamentaryNoConfidenceVoteInTransaction(
      tx,
      countryId,
      voteId,
      now,
      autoVoteNPPsForNoConfidence,
      officeLayout
    )
  );
}

/**
 * Auto-cast NPP votes on PM appointment votes for qualifying party members.
 * Parameterized by countryId — queries officials from the country's lower chamber.
 */
export async function autoAyeNPPsForParliamentaryAppointment(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getPMAppointmentVotesCollection(db);
  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));
  if (
    vote.office === "headOfState" &&
    offices.config.headOfStateSelection !== "legislatureAppointment"
  )
    return;

  // Head-of-state appointment votes are a JOINT sitting — NPP deputies of
  // both chambers auto-aye, not just the lower chamber (RU Chairman of the
  // Presidium; spec §2.3).
  const voterOfficeTypes =
    vote.office === "headOfState" ? offices.jointSittingOfficeTypes : [offices.lowerOfficeType];

  const qualifyingPartyIds: Set<string> = vote.coalitionPartyIds?.length
    ? new Set(vote.coalitionPartyIds)
    : new Set([vote.nomineePartyId]);

  const whipByParty = await loadNppWhipsForGovernmentVote(db, voteId, "pmAppointmentVote");

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    .find({ officeType: { $in: voterOfficeTypes }, countryId, isNPP: true })
    .toArray();

  const applyPendingBatch = async (
    existingVotes: Record<string, string>,
    requireUniqueNppId: boolean
  ): Promise<void> => {
    const seenNppIds = new Set<string>();
    const pending: Array<{ nppKey: string; voteChoice: "aye" | "nay"; weight: number }> = [];
    for (const mp of officials) {
      if (!mp.nppId) continue;
      const nppIdStr = mp.nppId.toString();
      if (requireUniqueNppId) {
        if (seenNppIds.has(nppIdStr)) continue;
        seenNppIds.add(nppIdStr);
      }
      const nppKey = `npp_${nppIdStr}`;
      if (existingVotes[nppKey]) continue;

      const voteChoice = chooseNppAppointmentVote(
        mp.party,
        mp.party ? whipByParty.get(mp.party) : undefined,
        qualifyingPartyIds,
        vote.isConfidenceMotion,
        vote.confidenceAbstentionPartyIds
      );
      if (voteChoice === null) continue;
      pending.push({ nppKey, voteChoice, weight: mp.seatsHeld ?? 1 });
    }
    if (pending.length === 0) return;

    const filter: Record<string, unknown> = { _id: voteId, status: "active" };
    const setFields: Record<string, unknown> = { updatedAt: new Date() };
    let votesFor = 0;
    let votesAgainst = 0;
    for (const entry of pending) {
      filter[`votes.${entry.nppKey}`] = { $exists: false };
      setFields[`votes.${entry.nppKey}`] = entry.voteChoice;
      if (entry.voteChoice === "aye") votesFor += entry.weight;
      else votesAgainst += entry.weight;
    }
    const incFields: Record<string, number> = {};
    if (votesFor > 0) incFields.votesFor = votesFor;
    if (votesAgainst > 0) incFields.votesAgainst = votesAgainst;

    const batchResult = await votesColl.updateOne(filter, {
      $set: setFields,
      ...(Object.keys(incFields).length > 0 ? { $inc: incFields } : {}),
    });
    if (batchResult.matchedCount === 1) return;

    // Concurrent vote/whip touched one of the keys: re-read once and apply remaining safely.
    const refreshed = await votesColl.findOne({ _id: voteId });
    if (!refreshed || refreshed.status !== "active") return;
    const latestVotes = refreshed.votes ?? {};
    const remaining = pending.filter((entry) => !latestVotes[entry.nppKey]);
    if (remaining.length === 0) return;
    await votesColl.bulkWrite(
      remaining.map((entry) => ({
        updateOne: {
          filter: { _id: voteId, [`votes.${entry.nppKey}`]: { $exists: false } },
          update: {
            $set: { [`votes.${entry.nppKey}`]: entry.voteChoice, updatedAt: new Date() },
            $inc: { [entry.voteChoice === "aye" ? "votesFor" : "votesAgainst"]: entry.weight },
          },
        },
      }))
    );
  };
  await applyPendingBatch(vote.votes ?? {}, false);
}

/**
 * Auto-cast no-confidence votes along party lines unless a whip overrides them.
 * Governing NPPs oppose the motion, opposition NPPs back it, and unaffiliated NPPs abstain.
 * A guarded increment leaves any recorded vote intact and prevents double-counting.
 * A later whip can replace the default through applyWhipVotesToGovernmentVote.
 */
export async function autoVoteNPPsForNoConfidence(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getNoConfidenceVotesCollection(db);
  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;

  const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  const governingPartyIds = await resolveGoverningPartyIdsFromDocuments(
    db,
    countryId,
    govFormation,
    null
  );
  // No resolvable government means there is no party line to follow.
  if (governingPartyIds.size === 0) return;
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));

  const whipByParty = await loadNppWhipsForGovernmentVote(db, voteId, "noConfidenceVote");

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    .find({ officeType: offices.lowerOfficeType, countryId, isNPP: true })
    .toArray();

  const existingVotes = vote.votes ?? {};
  const seenNppIds = new Set<string>();
  const pending: Array<{ nppKey: string; voteChoice: "aye" | "nay"; weight: number }> = [];

  for (const mp of officials) {
    if (!mp.nppId) continue;
    const nppIdStr = mp.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);

    const nppKey = `npp_${nppIdStr}`;
    // A vote already on the record (player whip, earlier pass) is never touched.
    if (existingVotes[nppKey]) continue;

    const voteChoice = chooseNppNoConfidenceVote(
      mp.party,
      mp.party ? whipByParty.get(mp.party) : undefined,
      governingPartyIds
    );
    if (voteChoice === null) continue;

    pending.push({ nppKey, voteChoice, weight: mp.seatsHeld ?? 1 });
  }
  if (pending.length === 0) return;

  const filter: Record<string, unknown> = { _id: voteId, status: "active" };
  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  let votesFor = 0;
  let votesAgainst = 0;
  for (const entry of pending) {
    filter[`votes.${entry.nppKey}`] = { $exists: false };
    setFields[`votes.${entry.nppKey}`] = entry.voteChoice;
    if (entry.voteChoice === "aye") votesFor += entry.weight;
    else votesAgainst += entry.weight;
  }
  const incFields: Record<string, number> = {};
  if (votesFor > 0) incFields.votesFor = votesFor;
  if (votesAgainst > 0) incFields.votesAgainst = votesAgainst;

  const batchResult = await votesColl.updateOne(filter, {
    $set: setFields,
    ...(Object.keys(incFields).length > 0 ? { $inc: incFields } : {}),
  });
  if (batchResult.matchedCount === 1) return;

  const refreshed = await votesColl.findOne({ _id: voteId });
  if (!refreshed || refreshed.status !== "active") return;
  const latestVotes = refreshed.votes ?? {};
  const remaining = pending.filter((entry) => !latestVotes[entry.nppKey]);
  if (remaining.length === 0) return;
  await votesColl.bulkWrite(
    remaining.map((entry) => ({
      updateOne: {
        filter: { _id: voteId, [`votes.${entry.nppKey}`]: { $exists: false } },
        update: {
          $set: { [`votes.${entry.nppKey}`]: entry.voteChoice, updatedAt: new Date() },
          $inc: { [entry.voteChoice === "aye" ? "votesFor" : "votesAgainst"]: entry.weight },
        },
      },
    }))
  );
}
