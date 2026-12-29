/**
 * PM appointment and post-election confidence votes.
 * resolveParliamentaryAppointmentVoteInTransaction applies the seat-weighted
 * result and seats a nominee or settles the incumbent's confidence motion.
 */
import { afterCommit } from "@/lib/db/sessionDb";
import type { Db, Document, ObjectId } from "mongodb";
import {
  getGovernmentFormationsCollection,
  getPMAppointmentVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import type { CountryId } from "@/lib/constants/countries";
import { computeParliamentaryGovernmentTally } from "@/lib/congress/governmentVoteBreakdown";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { getGameStateCore } from "@/lib/gameState";
import { createNotifications } from "@/lib/notifications";
import {
  loadRuntimeCountryOffices,
  type RuntimeCountryOffices,
} from "@/lib/countries/runtimeOffices";
import { resetConfidenceGauge } from "@/lib/countries/uk/confidence/confidenceGaugeStore";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { ukCabinetCooldownsCollection } from "@/lib/db/repositories/ukCabinetCooldowns";
import { appointPrimeMinister } from "./primeMinisterAppointment";
import { unformGovernmentAndVacatePM } from "./primeMinisterVacancy";
import type { AutoVoteNpps } from "./nppVoting";
import { countGoverningPartySeats } from "./rules/seats";
import { appointmentVoteHasMajority } from "./rules/votes";
import { primeMinisterSuccessionUpdate } from "@/lib/legislature/primeMinisterSuccessionLaw";

export async function resolveParliamentaryAppointmentVoteInTransaction(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  autoVote: AutoVoteNpps,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getPMAppointmentVotesCollection(db);
  const govColl = getGovernmentFormationsCollection(db);
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));

  // Final auto-aye pass
  await autoVote(db, countryId, voteId, offices);

  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;
  // Head-of-state votes resolve via resolveHeadOfStateAppointmentVote —
  // guard against direct callers routing one through the PM path.
  if (vote.office === "headOfState") return;

  // Decide from the seat-weighted recompute (single source of truth), not the
  // cached running counters — those drift as seats change and can include
  // de-seated voters. Reassign the in-memory fields so every downstream
  // notification / Discord line below quotes the reconciled totals.
  const tally = await computeParliamentaryGovernmentTally(
    db,
    countryId,
    offices.lowerOfficeType,
    vote.votes
  );
  vote.votesFor = tally.votesFor;
  vote.votesAgainst = tally.votesAgainst;
  const hasMajority = appointmentVoteHasMajority(
    vote.votesFor,
    vote.votesAgainst,
    vote.isConfidenceMotion
  );
  // A member-filed ballot reflects the nominee's party when it opened.
  // Fence the nominee's live seat before applying the result.
  const nomineeSeat =
    hasMajority && vote.nominationMode === "member" && vote.nomineeCharacterId
      ? await (
          await getElectedOfficialsCollection(db)
        ).findOneAndUpdate(
          {
            countryId,
            officeType: offices.lowerOfficeType,
            characterId: vote.nomineeCharacterId,
            isNPP: { $ne: true },
          },
          { $inc: { pmNominationFence: 1 } },
          { returnDocument: "after" }
        )
      : null;
  const passed =
    hasMajority &&
    (vote.nominationMode !== "member" ||
      (nomineeSeat != null && (nomineeSeat.party ?? "") === vote.nomineePartyId));

  // Atomic claim: only the caller that flips status "active" → final runs the
  // side effects. Inline-resolve paths (see processParliamentaryGovernmentVotes
  // callers) and the turn processor can race; the loser returns early. Persist
  // the reconciled totals so the closed record matches the breakdown.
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
    // A passed confidence motion's nominee is always the sitting PM (see
    // openConfidenceMotionForIncumbent) — nothing about the office actually
    // changed. Routing it through appointPrimeMinister clears the cabinet,
    // pushes a duplicate "appointed" career event, and fires a spurious
    // "New {Title} Appointed" Discord notice on top of the correct "Survives
    // Confidence Motion" one below, for a PM who never left office.
    if (!vote.isConfidenceMotion) {
      await appointPrimeMinister(
        db,
        countryId,
        vote.nomineeCharacterId,
        vote.nomineeNppId ?? null,
        vote.nomineeName,
        now
      );
    }

    const gameState = await getGameStateCore();

    // Recalculate totalSeatsSupporting from the coalition/party that won the vote
    const existing = await govColl.findOne({ _id: countryId });
    const succession = await primeMinisterSuccessionUpdate(
      db,
      countryId,
      existing,
      vote.nomineeCharacterId,
      vote.nomineeNppId,
      vote.isConfidenceMotion
    );
    const currentSeats = existing?.seatsByParty ?? {};
    const totalSeatsSupporting = countGoverningPartySeats(
      currentSeats,
      vote.nomineePartyId,
      vote.coalitionPartyIds
    );

    await govColl.updateOne(
      { _id: countryId },
      {
        $set: {
          status: "formed",
          pmCharacterId: vote.nomineeCharacterId,
          pmNppId: vote.nomineeNppId ?? null,
          pmName: vote.nomineeName,
          governingPartyId: vote.nomineePartyId,
          formationType: vote.formationType,
          coalitionId: vote.coalitionId,
          coalitionPartyIds: vote.coalitionPartyIds,
          confidenceAbstentionPartyIds: vote.confidenceAbstentionPartyIds ?? [],
          totalSeatsSupporting,
          lostMajority: false,
          activeVoteId: null,
          updatedAt: now,
          ...succession,
          // A confidence-motion survival is the same PM/government continuing,
          // not a new formation — don't restart the formation clock or reset
          // the snap-election allowance/vacancy watcher for an office that
          // never actually vacated.
          ...(vote.isConfidenceMotion
            ? {}
            : {
                formedAt: now,
                formedTurn: gameState?.currentTurn ?? null,
                snapElectionsUsed: 0,
                lastSnapElectionTurn: null,
                pmVacancyDeadlineTurn: null,
              }),
        },
      }
    );

    if (!vote.isConfidenceMotion) {
      await resetConfidenceGauge(db, now, gameState?.currentTurn, countryId);
    }

    // Cancel all other active appointment votes — this country now has a government
    await votesColl.updateMany(
      { countryId, status: "active", _id: { $ne: voteId } },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );

    await ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId });

    // PM appointment votes are character-only; the null arm is defensive.
    const nomineeChar = vote.nomineeCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.nomineeCharacterId })
      : null;
    if (nomineeChar?.userId) {
      const config = offices.config;
      const isCoalition =
        vote.formationType === "coalition" || (vote.coalitionPartyIds?.length ?? 0) > 1;
      await afterCommit(db, async () => {
        await createNotifications([
          {
            userId: nomineeChar.userId,
            title: `Appointed ${config.executiveTitle}`,
            message: `Your appointment as ${config.executiveTitle} has been confirmed (${vote.votesFor} ayes, ${vote.votesAgainst} nays).`,
            type: "system",
            metadata: { recipientCharacterId: vote.nomineeCharacterId!.toString() },
          },
        ]);
        try {
          const { awardAchievements } = await import("@/lib/achievements");
          const slugs = ["head_of_government"];
          if (isCoalition) slugs.push("coalition_builder");
          await awardAchievements(nomineeChar.userId, slugs, vote.nomineeCharacterId!);
        } catch {
          // Best-effort achievement hook.
        }
      });
    }

    const config = offices.config;
    afterCommit(db, () =>
      sendCountryGameEvent(countryId, {
        title: vote.isConfidenceMotion
          ? `${config.executiveTitle} Survives Confidence Motion`
          : "Government Formed",
        description: vote.isConfidenceMotion
          ? `**${vote.nomineeName}** has won the post-election confidence motion (${vote.votesFor} ayes, ${vote.votesAgainst} nays) and remains as ${config.executiveTitle}.`
          : `**${vote.nomineeName}** has been confirmed as ${config.executiveTitle} (${vote.votesFor}–${vote.votesAgainst}).`,
        color: DISCORD_COLORS.govFormed,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        cardVoteSplit: [
          {
            label: config.legislature.lowerChamber.name,
            votesFor: vote.votesFor,
            votesAgainst: vote.votesAgainst,
            votesAbstain: 0,
            seats: existing?.totalSeats,
          },
        ],
        ...(nomineeChar?.avatarUrl ? { thumbnail: { url: nomineeChar.avatarUrl } } : {}),
      })
    ).catch(() => {});
  } else {
    await govColl.updateOne({ _id: countryId }, { $set: { activeVoteId: null, updatedAt: now } });
    // PM appointment votes are character-only; the null arm is defensive.
    const nomineeChar = vote.nomineeCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.nomineeCharacterId })
      : null;

    // A failed confidence motion vacates the incumbent if no alternative
    // candidate has won an appointment vote since the motion opened.
    if (vote.isConfidenceMotion) {
      const alternativePassed = await votesColl.findOne({
        countryId,
        status: "passed",
        isConfidenceMotion: { $ne: true },
        closedAt: { $gte: vote.openedAt },
        _id: { $ne: voteId },
      });
      if (!alternativePassed) {
        await unformGovernmentAndVacatePM(db, countryId, now, {
          reason: "confidence-motion-failed",
        });
        const config = offices.config;
        afterCommit(db, () =>
          sendCountryGameEvent(countryId, {
            title: `${config.executiveTitle} Loses Confidence Motion`,
            description: `**${vote.nomineeName}** lost the post-election confidence motion (${vote.votesFor} ayes, ${vote.votesAgainst} nays) and has been removed from office.`,
            color: DISCORD_COLORS.govCollapsed,
            footer: { text: "A House Divided" },
            timestamp: now.toISOString(),
            cardVoteSplit: [
              {
                label: config.legislature.lowerChamber.name,
                votesFor: vote.votesFor,
                votesAgainst: vote.votesAgainst,
                votesAbstain: 0,
              },
            ],
            ...(nomineeChar?.avatarUrl ? { thumbnail: { url: nomineeChar.avatarUrl } } : {}),
          })
        ).catch(() => {});
      }
    }

    if (nomineeChar?.userId) {
      const config = offices.config;
      const title = vote.isConfidenceMotion
        ? `${config.executiveTitle} Confidence Motion Failed`
        : `${config.executiveTitle} Appointment Vote Failed`;
      const message = vote.isConfidenceMotion
        ? `You lost the confidence motion (${vote.votesFor} confidence, ${vote.votesAgainst} no confidence).`
        : `Your appointment as ${config.executiveTitle} was rejected (${vote.votesFor} ayes, ${vote.votesAgainst} nays).`;
      await afterCommit(db, () =>
        createNotifications([
          {
            userId: nomineeChar.userId,
            title,
            message,
            type: "system",
          },
        ])
      );
    }
  }
}
