import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import type { Db } from "@/lib/mongodb";
import { markCongressLeadershipHeld } from "@/lib/wiki/markCongressLeadership";
import {
  vacateCongressLeadershipRole,
  isLeadershipElectionClosed,
} from "@/lib/congress/leadershipElections";
import { getGameTime } from "@/lib/time/gameTime";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { leadershipRoleLabel } from "@/lib/congress/leadership/electionRoleMap";
import { computeCongressLeadershipTally } from "@/lib/congress/governmentVoteBreakdown";
import { claimStatusTransition } from "@/lib/turn/atomicClaim";
import type { PoliticalParty } from "@/lib/db/types/party";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { speakerElectionsCollection } from "@/lib/db/repositories/speakerElections";
import { speakerNominationsCollection } from "@/lib/db/repositories/speakerNominations";
import { logger } from "@/lib/observability/logger";

export async function resolveSpeakerElection(
  db: Db,
  _partyMap: Map<string, PoliticalParty>,
  force = false
): Promise<boolean> {
  return withSessionDb(db, (tx) => resolveSpeakerElectionInTransaction(tx, _partyMap, force));
}

async function resolveSpeakerElectionInTransaction(
  db: Db,
  _partyMap: Map<string, PoliticalParty>,
  force = false
): Promise<boolean> {
  const election = await speakerElectionsCollection(db).findOne({ _id: "current" });
  if (!election || election.status !== "voting") return false;
  if (!force) {
    const gameTime = await getGameTime();
    if (!isLeadershipElectionClosed(election, gameTime.currentTurn, gameTime.effectiveNow))
      return false;
  }

  const now = new Date();
  const candidacies = await speakerNominationsCollection(db)
    .find({ status: { $in: ["open", "voting"] } })
    .sort({ votesFor: -1 })
    .toArray();

  const rejectionCount = election.rejectionVotes
    ? (await computeCongressLeadershipTally(db, "house", election.rejectionVotes)).votesFor
    : 0;
  const countedCandidacies = await Promise.all(
    candidacies.map(async (c) => ({
      nom: c,
      count: (await computeCongressLeadershipTally(db, "house", c.votes)).votesFor,
    }))
  );
  countedCandidacies.sort(
    (a, b) => b.count - a.count || a.nom.createdAt.getTime() - b.nom.createdAt.getTime()
  );
  if (
    candidacies.length === 0 ||
    (rejectionCount > 0 && rejectionCount >= countedCandidacies[0]!.count)
  ) {
    await speakerNominationsCollection(db).updateMany(
      { status: { $in: ["open", "voting"] } },
      { $set: { status: "failed", updatedAt: now } }
    );
    await vacateCongressLeadershipRole(db, "speaker_of_the_house", now);
    await speakerElectionsCollection(db).updateOne(
      { _id: "current" },
      {
        $set: { status: "closed", outcome: rejectionCount > 0 ? "rejected" : null, updatedAt: now },
      }
    );
    return true;
  }

  // Declare the winner by the seat-scoped seat-weighted count (not the
  // cached `votesFor`, which can include de-seated voters) so the resolved
  // Speaker matches what the leadership page displays.
  const winner = countedCandidacies[0]!.nom;
  await speakerNominationsCollection(db).updateOne(
    { _id: winner._id },
    { $set: { status: "confirmed", updatedAt: now } }
  );
  await speakerNominationsCollection(db).updateMany(
    { _id: { $ne: winner._id }, status: { $in: ["open", "voting"] } },
    { $set: { status: "failed", updatedAt: now } }
  );
  await congressLeadersCollection(db).updateOne(
    { role: "speaker_of_the_house" },
    {
      $set: {
        role: "speaker_of_the_house",
        characterId: winner.nomineeId,
        characterName: winner.nomineeName,
        party: winner.nomineeParty,
        nominatedBy: winner.nominatedById,
        electedAt: now,
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );
  await afterCommit(db, () =>
    markCongressLeadershipHeld(unboundDb(db), winner.nomineeId.toString(), now).catch((err) =>
      logger.warn("Speaker", "Failed to mark congress leadership", { error: err })
    )
  );
  // Atomically claim the close so a concurrent resolver (turn phase racing a
  // real-time action, or two containers overlapping on redeploy) cannot also
  // announce this result. Only the caller that flips voting→closed posts.
  const claimed = await claimStatusTransition(
    db,
    "speakerElections",
    { _id: "current", status: "voting" },
    { $set: { status: "closed", updatedAt: now } }
  );

  if (claimed) {
    const roleLabel = leadershipRoleLabel("speaker_of_the_house");
    const nomineeAvatarUrl = (
      await charactersCollection(db).findOne(
        { _id: winner.nomineeId },
        { projection: { avatarUrl: 1 } }
      )
    )?.avatarUrl;
    await afterCommit(db, () =>
      sendCountryGameEvent("US", {
        title: `Leadership Election Result: ${roleLabel}`,
        description: `**${winner.nomineeName}** has been elected as **${roleLabel}**.`,
        color: DISCORD_COLORS.leadership,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        ...(nomineeAvatarUrl ? { thumbnail: { url: nomineeAvatarUrl } } : {}),
      }).catch(() => {})
    );
  }

  return true;
}
