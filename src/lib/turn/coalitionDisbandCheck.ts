import { getDb } from "@/lib/mongodb";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { getGameStateCore } from "@/lib/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";

export async function resolveExpiredDisbandVotes(referenceNow = new Date()): Promise<{
  resolved: number;
  disbanded: number;
}> {
  const db = await getDb();
  const now = new Date(referenceNow);
  const gameState = await getGameStateCore(db);
  const currentTurn = gameState?.currentTurn ?? 0;

  // Find coalitions with expired disband votes. Prefer the game-clock turn
  // deadline; fall back to date for legacy coalitions pre-dating the turn migration.
  const expiredCoalitions = await coalitionsCollection(db)
    .find({
      disbandVote: { $ne: null },
      $or: [
        { "disbandVote.expiresOnTurn": { $lte: currentTurn } },
        {
          "disbandVote.expiresOnTurn": { $exists: false },
          "disbandVote.expiresAt": { $lte: now },
        },
      ],
    })
    .toArray();

  const toDisband: Array<{
    coalition: (typeof expiredCoalitions)[number];
    yesVotes: number;
    totalMembers: number;
    memberPartyIds: (typeof expiredCoalitions)[number]["members"][number]["partyId"][];
  }> = [];
  const toKeepIds: (typeof expiredCoalitions)[number]["_id"][] = [];

  for (const coalition of expiredCoalitions) {
    if (!coalition.disbandVote) continue;

    const yesVotes = coalition.disbandVote.votes.filter((v) => v.vote === "yes").length;
    const totalMembers = coalition.members.length;
    const majorityThreshold = Math.floor(totalMembers / 2) + 1;

    if (yesVotes >= majorityThreshold) {
      toDisband.push({
        coalition,
        yesVotes,
        totalMembers,
        memberPartyIds: coalition.members.map((m) => m.partyId),
      });
    } else {
      toKeepIds.push(coalition._id);
    }
  }

  const resolved = toDisband.length + toKeepIds.length;
  const disbanded = toDisband.length;
  const notifications: NotificationInput[] = [];

  if (toDisband.length > 0) {
    const allMemberPartyIds = [
      ...new Map(
        toDisband.flatMap((entry) => entry.memberPartyIds.map((id) => [String(id), id] as const))
      ).values(),
    ];
    const memberParties = allMemberPartyIds.length
      ? await politicalPartiesCollection(db)
          .find({ _id: { $in: allMemberPartyIds } })
          .project({ _id: 1, chairId: 1 })
          .toArray()
      : [];
    const partyById = new Map(memberParties.map((party) => [String(party._id), party]));
    const allChairIds = [
      ...new Map(
        memberParties
          .map((party) => party.chairId)
          .filter((id): id is NonNullable<typeof id> => Boolean(id))
          .map((id) => [String(id), id] as const)
      ).values(),
    ];
    const chairChars = allChairIds.length
      ? await charactersCollection(db)
          .find({ _id: { $in: allChairIds } })
          .project({ _id: 1, userId: 1 })
          .toArray()
      : [];
    const charById = new Map(chairChars.map((char) => [String(char._id), char]));

    for (const { coalition, yesVotes, totalMembers, memberPartyIds } of toDisband) {
      const seenChairs = new Set<string>();
      for (const partyId of memberPartyIds) {
        const chairId = partyById.get(String(partyId))?.chairId;
        if (!chairId) continue;
        const chairKey = String(chairId);
        if (seenChairs.has(chairKey)) continue;
        seenChairs.add(chairKey);
        const chairChar = charById.get(chairKey);
        if (!chairChar) continue;
        notifications.push({
          userId: chairChar.userId,
          type: "coalition_disbanded",
          title: `${coalition.name} Disbanded`,
          message: `The coalition "${coalition.name}" has been disbanded by majority vote (${yesVotes}/${totalMembers}).`,
          metadata: {
            coalitionId: coalition._id,
            coalitionSequentialId: coalition.sequentialId,
            coalitionName: coalition.name,
            countryId: coalition.countryId,
          },
        });
      }
    }

    // Clear coalitionId only on parties whose coalitionId still points at the
    // coalition being disbanded so pre-fix mismatched links are never cleared.
    const partyClearOps = toDisband
      .filter((entry) => entry.memberPartyIds.length > 0)
      .map((entry) => ({
        updateMany: {
          filter: { _id: { $in: entry.memberPartyIds }, coalitionId: entry.coalition._id },
          update: { $set: { coalitionId: null } },
        },
      }));
    if (partyClearOps.length > 0) {
      await politicalPartiesCollection(db).bulkWrite(partyClearOps, { ordered: false });
    }

    await coalitionsCollection(db).deleteMany({
      _id: { $in: toDisband.map((entry) => entry.coalition._id) },
    });
  }

  if (toKeepIds.length > 0) {
    await coalitionsCollection(db).updateMany(
      { _id: { $in: toKeepIds } },
      { $set: { disbandVote: null, updatedAt: now } }
    );
  }

  await createNotifications(notifications);
  return { resolved, disbanded };
}
