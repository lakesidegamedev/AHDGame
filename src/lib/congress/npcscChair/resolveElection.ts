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
import { npcscChairNominationsCollection } from "@/lib/db/repositories/npcscChairNominations";
import { npcscChairElectionsCollection } from "@/lib/db/repositories/npcscChairElections";
import { logger } from "@/lib/observability/logger";

/**
 * Resolve the open NPC Standing Committee Chairman election. Mirrors
 * {@link resolveBundestagspraesidentElection}: top-vote-getter wins, all other
 * open nominations fail, the winner is written to `congressLeaders` under role
 * `chair_npcsc`, and the election singleton transitions to `closed`.
 *
 * @returns true if the election was resolved (or closed empty), false if no
 *   open election exists or the deadline hasn't fired yet (when `force` is
 *   not set).
 */
export async function resolveNpcscChairElection(
  db: Db,
  _partyMap: Map<string, PoliticalParty>,
  force = false
): Promise<boolean> {
  return withSessionDb(db, (tx) => resolveNpcscChairElectionInTransaction(tx, _partyMap, force));
}

async function resolveNpcscChairElectionInTransaction(
  db: Db,
  _partyMap: Map<string, PoliticalParty>,
  force = false
): Promise<boolean> {
  const election = await npcscChairElectionsCollection(db).findOne({ _id: "current" });
  if (!election || election.status !== "voting") return false;
  if (!force) {
    const gameTime = await getGameTime();
    if (!isLeadershipElectionClosed(election, gameTime.currentTurn, gameTime.effectiveNow))
      return false;
  }

  const now = new Date();
  const candidacies = await npcscChairNominationsCollection(db)
    .find({ status: { $in: ["open", "voting"] } })
    .sort({ votesFor: -1 })
    .toArray();

  if (candidacies.length === 0) {
    await vacateCongressLeadershipRole(db, "chair_npcsc", now);
    await npcscChairElectionsCollection(db).updateOne(
      { _id: "current" },
      { $set: { status: "closed", updatedAt: now } }
    );
    return true;
  }

  const winner = candidacies[0];
  await npcscChairNominationsCollection(db).updateOne(
    { _id: winner._id },
    { $set: { status: "confirmed", updatedAt: now } }
  );
  await npcscChairNominationsCollection(db).updateMany(
    { _id: { $ne: winner._id }, status: { $in: ["open", "voting"] } },
    { $set: { status: "failed", updatedAt: now } }
  );
  await congressLeadersCollection(db).updateOne(
    { role: "chair_npcsc" },
    {
      $set: {
        role: "chair_npcsc",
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
      logger.warn("NPCSC Chair", "Failed to mark congress leadership", { error: err })
    )
  );
  // Atomically claim the close so a concurrent resolver cannot also announce.
  const claimed = await claimStatusTransition(
    db,
    "npcscChairElections",
    { _id: "current", status: "voting" },
    { $set: { status: "closed", updatedAt: now } }
  );

  if (claimed) {
    const roleLabel = leadershipRoleLabel("chair_npcsc");
    const nomineeAvatarUrl = (
      await charactersCollection(db).findOne(
        { _id: winner.nomineeId },
        { projection: { avatarUrl: 1 } }
      )
    )?.avatarUrl;
    await afterCommit(db, () =>
      sendCountryGameEvent("CN", {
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
