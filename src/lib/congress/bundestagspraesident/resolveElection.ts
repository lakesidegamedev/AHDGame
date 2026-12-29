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
import { claimStatusTransition } from "@/lib/turn/atomicClaim";
import type { PoliticalParty } from "@/lib/db/types/party";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { bundestagspraesidentNominationsCollection } from "@/lib/db/repositories/bundestagspraesidentNominations";
import { bundestagspraesidentElectionsCollection } from "@/lib/db/repositories/bundestagspraesidentElections";
import { logger } from "@/lib/observability/logger";

/**
 * Resolve the open Bundestagspräsident election. Mirrors
 * {@link resolveSpeakerElection} (src/lib/congress/speaker/resolveSpeakerElection.ts)
 * exactly: top-vote-getter wins, all other open nominations fail, the
 * winner is written to `congressLeaders` under role `speaker_of_the_bundestag`,
 * and the election singleton transitions to `closed`.
 *
 * @returns true if the election was resolved (or closed empty), false if no
 *   open election exists or the deadline hasn't fired yet (when `force` is
 *   not set).
 */
export async function resolveBundestagspraesidentElection(
  db: Db,
  _partyMap: Map<string, PoliticalParty>,
  force = false
): Promise<boolean> {
  return withSessionDb(db, (tx) =>
    resolveBundestagspraesidentElectionInTransaction(tx, _partyMap, force)
  );
}

async function resolveBundestagspraesidentElectionInTransaction(
  db: Db,
  _partyMap: Map<string, PoliticalParty>,
  force = false
): Promise<boolean> {
  const election = await bundestagspraesidentElectionsCollection(db).findOne({ _id: "current" });
  if (!election || election.status !== "voting") return false;
  if (!force) {
    const gameTime = await getGameTime();
    if (!isLeadershipElectionClosed(election, gameTime.currentTurn, gameTime.effectiveNow))
      return false;
  }

  const now = new Date();
  const candidacies = await bundestagspraesidentNominationsCollection(db)
    .find({ status: { $in: ["open", "voting"] } })
    .sort({ votesFor: -1 })
    .toArray();

  if (candidacies.length === 0) {
    await vacateCongressLeadershipRole(db, "speaker_of_the_bundestag", now);
    await bundestagspraesidentElectionsCollection(db).updateOne(
      { _id: "current" },
      { $set: { status: "closed", updatedAt: now } }
    );
    return true;
  }

  const winner = candidacies[0];
  await bundestagspraesidentNominationsCollection(db).updateOne(
    { _id: winner._id },
    { $set: { status: "confirmed", updatedAt: now } }
  );
  await bundestagspraesidentNominationsCollection(db).updateMany(
    { _id: { $ne: winner._id }, status: { $in: ["open", "voting"] } },
    { $set: { status: "failed", updatedAt: now } }
  );
  await congressLeadersCollection(db).updateOne(
    { role: "speaker_of_the_bundestag" },
    {
      $set: {
        role: "speaker_of_the_bundestag",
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
      logger.warn("Bundestagspräsident", "Failed to mark congress leadership", { error: err })
    )
  );
  // Atomically claim the close so a concurrent resolver cannot also announce.
  const claimed = await claimStatusTransition(
    db,
    "bundestagspraesidentElections",
    { _id: "current", status: "voting" },
    { $set: { status: "closed", updatedAt: now } }
  );

  if (claimed) {
    const roleLabel = leadershipRoleLabel("speaker_of_the_bundestag");
    const nomineeAvatarUrl = (
      await charactersCollection(db).findOne(
        { _id: winner.nomineeId },
        { projection: { avatarUrl: 1 } }
      )
    )?.avatarUrl;
    await afterCommit(db, () =>
      sendCountryGameEvent("DE", {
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
