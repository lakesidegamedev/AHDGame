/**
 * Parliamentary government vote processing. processParliamentaryGovernmentVotes
 * closes appointment and no-confidence votes for one country at a time.
 * processParliamentaryNPPAutoAye records NPP votes every four turns.
 */
import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  loadRuntimeCountryOffices,
  type RuntimeCountryOffices,
} from "@/lib/countries/runtimeOffices";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import {
  getGovernmentFormationsCollection,
  getNoConfidenceVotesCollection,
  getPMAppointmentVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { withSessionDb } from "@/lib/db/sessionDb";
import { resolveGoverningPartyIdsFromDocuments } from "@/lib/government/governingPartyIds";
import { resolveParliamentaryAppointmentVoteInTransaction } from "@/lib/turn/parliamentary/appointmentResolution";
import { resolveParliamentaryNoConfidenceVoteInTransaction } from "@/lib/turn/parliamentary/noConfidenceResolution";
import { loadNppWhipsForGovernmentVote } from "@/lib/turn/parliamentary/nppVoting";
import {
  chooseNppAppointmentVote,
  chooseNppNoConfidenceVote,
} from "@/lib/turn/parliamentary/rules/nppVoting";
import { isVoteClosed } from "@/lib/turn/parliamentary/rules/votes";

/**
 * Process expired votes for the given country.
 * Multiple appointment votes may be active concurrently; resolve all expired ones.
 * If one passes mid-loop, resolveParliamentaryAppointmentVote cancels the rest.
 * CRITICAL: filters by countryId to prevent cross-country vote processing.
 */
export async function processParliamentaryGovernmentVotes(
  db: Db,
  countryId: CountryId,
  now: Date,
  currentTurnOverride?: number
): Promise<void> {
  let currentTurn = currentTurnOverride;
  if (currentTurn == null) {
    const gsForTurn = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
      _id: "current",
    });
    currentTurn = gsForTurn?.currentTurn ?? 0;
  }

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
    if (vote.office === "headOfState") {
      // Dynamic import avoids a static cycle (hosAppointment imports auto-aye).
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

/** Resolve an expired PM appointment vote for the given country. */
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

/** Resolve an expired no-confidence vote for the given country. */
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
 * Parameterized by countryId; queries officials from the country's lower chamber.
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
      })),
      { ordered: false }
    );
  };
  await applyPendingBatch(vote.votes ?? {}, false);
}

/**
 * Auto-cast no-confidence votes along party lines unless a whip overrides them.
 * Governing NPPs oppose the motion, opposition NPPs back it, and unaffiliated NPPs abstain.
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
    })),
    { ordered: false }
  );
}
