/**
 * No-confidence votes. resolveParliamentaryNoConfidenceVoteInTransaction
 * applies the chamber-majority threshold and vacates the PM if the motion carries.
 */
import { afterCommit } from "@/lib/db/sessionDb";
import { noConfidenceTargetStillInOffice } from "@/lib/government/rules/noConfidenceTarget";
import type { Db, ObjectId } from "mongodb";
import {
  getGovernmentFormationsCollection,
  getPMAppointmentVotesCollection,
  getNoConfidenceVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import type { CountryId } from "@/lib/constants/countries";
import { computeParliamentaryGovernmentTally } from "@/lib/congress/governmentVoteBreakdown";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import {
  loadRuntimeCountryOffices,
  type RuntimeCountryOffices,
} from "@/lib/countries/runtimeOffices";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { tallySeatsByParty } from "./seats";
import { getLargestParty } from "./rules/seats";
import {
  noConfidenceMotionCarries,
  noConfidenceQuorum,
  noConfidenceThreshold,
} from "./rules/votes";
import { unformGovernmentAndVacatePM } from "./primeMinisterVacancy";
import type { AutoVoteNpps } from "./nppVoting";

export async function resolveParliamentaryNoConfidenceVoteInTransaction(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  autoVote: AutoVoteNpps,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getNoConfidenceVotesCollection(db);
  const govColl = getGovernmentFormationsCollection(db);
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));

  // The final party-line pass lets unwhipped NPP benches vote before the count.
  await autoVote(db, countryId, voteId, offices);

  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;

  // Decide from the seat-weighted recompute (single source of truth) and
  // reassign the in-memory counters so downstream notifications quote the
  // reconciled totals.
  const tally = await computeParliamentaryGovernmentTally(
    db,
    countryId,
    offices.lowerOfficeType,
    vote.votes
  );
  vote.votesFor = tally.votesFor;
  vote.votesAgainst = tally.votesAgainst;
  const govFormationForTally = await govColl.findOne({ _id: countryId });

  // A no-confidence motion names one PM. If that seat is empty (or holds
  // someone else) by the time the motion closes, the motion has no subject:
  // cancel it rather than adjudicating a departed incumbent. Otherwise the
  // failed branch below cancels appointment votes filed during the vacancy and
  // blocks the formation of a replacement government.
  const targetStillInOffice = noConfidenceTargetStillInOffice(
    govFormationForTally
      ? {
          status: govFormationForTally.status,
          pmCharacterId: govFormationForTally.pmCharacterId?.toString(),
          pmNppId: govFormationForTally.pmNppId?.toString(),
        }
      : null,
    {
      targetPmCharacterId: vote.targetPmCharacterId?.toString(),
      targetPmNppId: vote.targetPmNppId?.toString(),
    }
  );
  if (!targetStillInOffice) {
    await votesColl.updateOne(
      { _id: voteId, status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );
    return;
  }

  const passed = noConfidenceMotionCarries({
    countryId,
    votesFor: vote.votesFor,
    votesAgainst: vote.votesAgainst,
    majorityThreshold: govFormationForTally?.majorityThreshold,
    totalSeats: govFormationForTally?.totalSeats,
  });
  const notificationInputs: NotificationInput[] = [];

  // Atomic claim: only the caller that flips status "active" → final runs the
  // side effects. Inline-resolve paths (executive hub/API) and the turn
  // processor can race; the loser returns early. Persist reconciled totals.
  const claimed = await votesColl.findOneAndUpdate(
    { _id: voteId, status: "active" },
    {
      $set: {
        status: passed ? "passed" : "failed",
        closedAt: now,
        updatedAt: now,
        votesFor: tally.votesFor,
        votesAgainst: tally.votesAgainst,
      },
    }
  );
  if (!claimed) return;

  if (passed) {
    // Helper handles status, pm fields, cabinet clear, currentOffice clear,
    // and re-arms the 96-turn vacancy clock. collapsedAt: now (from reason).
    await unformGovernmentAndVacatePM(db, countryId, now, { reason: "no-confidence" });

    // NC-specific recalcs: re-derive seat tally and governing party after the
    // vote. Not owned by the vacate helper (cycle-specific data).
    const seatsByParty = await tallySeatsByParty(db, countryId);
    const governingPartyId = getLargestParty(seatsByParty);
    await govColl.updateOne(
      { _id: countryId },
      { $set: { seatsByParty, governingPartyId, updatedAt: now } }
    );

    const pmChar = vote.targetPmCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.targetPmCharacterId })
      : null;
    if (pmChar?.userId) {
      notificationInputs.push({
        userId: pmChar.userId,
        title: "Removed from Office",
        message: `You have been removed as ${offices.config.executiveTitle} by a vote of no confidence (${vote.votesFor} for, ${vote.votesAgainst} against).`,
        type: "system",
        metadata: { recipientCharacterId: vote.targetPmCharacterId!.toString() },
      });
    }

    afterCommit(db, () =>
      sendCountryGameEvent(countryId, {
        title: "Government Collapses — No Confidence Vote Passed",
        description: `A vote of no confidence has passed (${vote.votesFor} - ${vote.votesAgainst}). The ${offices.config.executiveTitle} has been removed from office.`,
        color: DISCORD_COLORS.govCollapsed,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        cardVoteSplit: [
          {
            label: offices.config.legislature.lowerChamber.name,
            votesFor: vote.votesFor,
            votesAgainst: vote.votesAgainst,
            votesAbstain: 0,
            seats: govFormationForTally?.totalSeats ?? undefined,
          },
        ],
        ...(pmChar?.avatarUrl ? { thumbnail: { url: pmChar.avatarUrl } } : {}),
      })
    ).catch(() => {});
  } else {
    await govColl.updateOne({ _id: countryId }, { $set: { activeVoteId: null, updatedAt: now } });

    // The PM remains in office, so parallel appointment votes are moot.
    // Cancel them and notify each nominee.
    const activeAppointments = await getPMAppointmentVotesCollection(db)
      .find({ countryId, status: "active" })
      .toArray();
    if (activeAppointments.length > 0) {
      await getPMAppointmentVotesCollection(db).updateMany(
        { countryId, status: "active" },
        { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
      );
      const nomineeIds = activeAppointments.flatMap((appointment) =>
        appointment.nomineeCharacterId ? [appointment.nomineeCharacterId] : []
      );
      const nominees =
        nomineeIds.length > 0
          ? await charactersCollection(db)
              .find({ _id: { $in: nomineeIds } }, { projection: { _id: 1, userId: 1 } })
              .toArray()
          : [];
      const nomineeById = new Map(nominees.map((nominee) => [nominee._id.toString(), nominee]));
      for (const appt of activeAppointments) {
        const nominee = appt.nomineeCharacterId
          ? nomineeById.get(appt.nomineeCharacterId.toString())
          : null;
        if (nominee?.userId) {
          notificationInputs.push({
            userId: nominee.userId,
            title: "PM Appointment Vote Cancelled",
            message:
              "Your PM appointment vote was cancelled because the vote of no confidence it was filed during failed.",
            type: "system",
          });
        }
      }
    }

    const pmChar = vote.targetPmCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.targetPmCharacterId })
      : null;
    if (pmChar?.userId) {
      const quorum = noConfidenceQuorum(countryId);
      const threshold = noConfidenceThreshold(govFormationForTally ?? {});
      const requirement =
        quorum !== null
          ? `A motion needs more Aye than Nay, with at least ${quorum} seats voting.`
          : `A motion needs ${threshold === null ? "a majority of the chamber" : `${threshold} seats`} to carry.`;
      notificationInputs.push({
        userId: pmChar.userId,
        title: "Survived No-Confidence Vote",
        message: `You survived the vote of no confidence (${vote.votesAgainst} confidence, ${vote.votesFor} no confidence). ${requirement}`,
        type: "system",
        metadata: { recipientCharacterId: vote.targetPmCharacterId!.toString() },
      });
    }
  }

  await afterCommit(db, () => createNotifications(notificationInputs));
}
