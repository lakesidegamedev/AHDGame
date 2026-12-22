import { ObjectId, type AnyBulkWriteOperation } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { CareerEvent, Character, OfficeType } from "@/lib/db/types/character";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { sendCountryGameEvent, DISCORD_COLORS, type DiscordEmbed } from "@/lib/discordWebhooks";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { getGameStateCollection } from "@/lib/db/collections";
import { isNppContingentId } from "@/lib/elections/resolution/contingentPersonIds";
import type { ContingentElectionResult } from "@/lib/elections/contingentElection";
import { logger } from "@/lib/observability/logger";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";

export type PresidentialResolutionMode = "majority" | "contingent" | "contingent_deadlock";

export interface PresidentMessagingContext {
  election: Election;
  ranked: [string, number][];
  candidateMap: Map<string, ElectionCandidate>;
  winnerId: string;
  winnerCandidate: ElectionCandidate;
  winnerEV: number;
  resolutionMode: PresidentialResolutionMode;
  tiedEv: number;
  contingentResult?: ContingentElectionResult;
  vpCharId?: ObjectId;
  now: Date;
  /** Majority of the ACTUAL college (era-aware); falls back to 270 if absent. */
  evNeeded?: number;
}

export async function sendPresidentResolutionMessaging(
  db: Db,
  ctx: PresidentMessagingContext
): Promise<void> {
  const {
    election,
    ranked,
    candidateMap,
    winnerId,
    winnerCandidate,
    winnerEV,
    resolutionMode,
    tiedEv,
    contingentResult,
    vpCharId,
    now,
  } = ctx;
  const evNeeded = ctx.evNeeded ?? 270;

  await recordPresidentLeaderChange(db, ctx).catch((err) =>
    logger.error("countryHistory", "president leader_change failed", err)
  );

  if (!winnerCandidate.isNPP && winnerCandidate.characterId) {
    const char = await charactersCollection(db).findOne(
      { _id: winnerCandidate.characterId },
      { projection: { userId: 1 } }
    );
    if (char) {
      const houseDelegationVotes = contingentResult?.houseVoteTotals[winnerId] ?? 0;
      const isContingent =
        resolutionMode === "contingent" || resolutionMode === "contingent_deadlock";
      const winMessage = isContingent
        ? tiedEv > 0
          ? `Congratulations! The Electoral College tied ${tiedEv}–${tiedEv} with no majority. The House of Representatives chose you as President with ${houseDelegationVotes} state delegation vote(s).`
          : `Congratulations! No candidate reached ${evNeeded} electoral votes. The House of Representatives chose you as President with ${houseDelegationVotes} state delegation vote(s) (${winnerEV} EV).`
        : `Congratulations! You won the presidential election with ${winnerEV} electoral votes.`;
      await createNotifications([
        {
          userId: char.userId,
          type: "general_win",
          title: "Elected — President of the United States",
          message: winMessage,
          metadata: {
            electionId: election._id.toString(),
            electionType: "president",
            resolutionMode,
            ...(isContingent && {
              tiedEv: tiedEv || undefined,
              houseDelegationVotes: contingentResult?.houseVoteTotals[winnerId],
            }),
          },
        },
      ]);
      try {
        const { resolveUserIdFromCharacter } = await import("@/lib/achievements");
        const { checkElectionWinAchievements, checkOfficeHeldAchievements } =
          await import("@/lib/achievements/triggers");
        const winnerUserId = await resolveUserIdFromCharacter(winnerCandidate.characterId);
        if (winnerUserId) {
          await checkElectionWinAchievements(
            winnerUserId,
            winnerCandidate.characterId,
            "president"
          );
          await checkOfficeHeldAchievements(winnerUserId, winnerCandidate.characterId, "president");
          const { awardAchievement } = await import("@/lib/achievements");
          if (typeof awardAchievement === "function") {
            await awardAchievement(winnerUserId, "head_of_government", winnerCandidate.characterId);
          }
        }
      } catch (e) {
        logger.error("Turn", "President achievement check failed", e);
      }
    }
  }

  if (vpCharId) {
    const vpCharForNotify = await charactersCollection(db).findOne(
      { _id: vpCharId },
      { projection: { userId: 1 } }
    );
    if (vpCharForNotify?.userId) {
      const isContingentVp =
        resolutionMode === "contingent" || resolutionMode === "contingent_deadlock";
      await createNotifications([
        {
          userId: vpCharForNotify.userId,
          type: "general_win",
          title: "Elected — Vice President of the United States",
          message: isContingentVp
            ? "Congratulations! The Senate chose you as Vice President in the contingent election."
            : "Congratulations! You were elected Vice President of the United States.",
          metadata: {
            electionId: election._id.toString(),
            electionType: "president",
            officeType: "vicePresident",
            resolutionMode,
          },
        },
      ]);
      try {
        const { resolveUserIdFromCharacter } = await import("@/lib/achievements");
        const { checkOfficeHeldAchievements } = await import("@/lib/achievements/triggers");
        const vpUserId = await resolveUserIdFromCharacter(vpCharId);
        if (vpUserId) {
          await checkOfficeHeldAchievements(vpUserId, vpCharId, "vicePresident");
        }
      } catch (e) {
        logger.error("Turn", "VP achievement check failed", e);
      }
    }
  }

  const lostPresidentOffice: OfficeType = { type: "president" };
  const lostPresidentLabel = getOfficeLabel(lostPresidentOffice, election.countryId);
  const loserNotifInputs: NotificationInput[] = [];
  const losingEntries: Array<{
    candidateId: string;
    candidateEv: number;
    candidate: ElectionCandidate & { characterId: ObjectId };
  }> = [];
  const loserCareerOps: AnyBulkWriteOperation<Character>[] = [];

  for (const [candidateId, candidateEv] of ranked.filter(([id]) => id !== winnerId)) {
    const candidate = candidateMap.get(candidateId);
    if (candidate && !candidate.isNPP && candidate.characterId) {
      const charId = candidate.characterId;
      losingEntries.push({
        candidateId,
        candidateEv,
        candidate: { ...candidate, characterId: charId },
      });
      loserCareerOps.push({
        updateOne: {
          filter: { _id: charId },
          update: {
            $push: {
              careerHistory: {
                type: "lost_election",
                office: lostPresidentOffice,
                officeLabel: lostPresidentLabel,
                party: candidate.party,
                partyCountryId: election.countryId,
                electionId: election._id.toString(),
                date: now,
              } satisfies CareerEvent,
            },
          },
        },
      });
    }
  }

  if (losingEntries.length > 0) {
    await charactersCollection(db).bulkWrite(loserCareerOps);

    const loserCharIds = Array.from(
      new Set(losingEntries.map(({ candidate }) => candidate.characterId.toString()))
    ).map((id) => new ObjectId(id));
    const loserChars = await charactersCollection(db)
      .find({ _id: { $in: loserCharIds } }, { projection: { userId: 1 } })
      .toArray();
    const userIdByCharId = new Map(loserChars.map((c) => [c._id.toString(), c.userId]));

    for (const { candidateId, candidateEv, candidate } of losingEntries) {
      const charUserId = userIdByCharId.get(candidate.characterId.toString());
      if (charUserId) {
        const isContingentRace =
          resolutionMode === "contingent" || resolutionMode === "contingent_deadlock";
        const lostHouseBallot =
          isContingentRace &&
          contingentResult?.eligiblePresidentCandidateIds.includes(candidateId) &&
          candidateId !== winnerId;
        const lossMessage = lostHouseBallot
          ? tiedEv > 0 && candidateEv === tiedEv
            ? `The Electoral College tied ${tiedEv}–${tiedEv}. The state-delegation ballot in the House chose another candidate.`
            : `No candidate reached ${evNeeded} electoral votes. You finished with ${candidateEv} EV but lost the House state-delegation ballot.`
          : "You did not win the presidential election. Better luck next cycle!";
        loserNotifInputs.push({
          userId: charUserId,
          type: "general_loss",
          title: lostHouseBallot
            ? "Election Lost — House Delegation Ballot"
            : "Election Lost — President",
          message: lossMessage,
          metadata: {
            electionId: election._id.toString(),
            electionType: "president",
            resolutionMode,
            candidateEv,
            ...(lostHouseBallot && tiedEv > 0 && { tiedEv }),
          },
        });
        try {
          const { checkElectionLossAchievements } = await import("@/lib/achievements/triggers");
          if (typeof checkElectionLossAchievements === "function") {
            await checkElectionLossAchievements(charUserId, candidate.characterId);
          }
        } catch {
          // Best-effort achievement hook.
        }
      }
    }
  }

  await createNotifications(loserNotifInputs);

  await sendPresidentialElectionWebhook(db, ctx).catch((err) =>
    logger.error("Turn", "Failed to send presidential election webhook", err)
  );
}

async function recordPresidentLeaderChange(db: Db, ctx: PresidentMessagingContext): Promise<void> {
  const {
    election,
    winnerCandidate,
    winnerId,
    winnerEV,
    resolutionMode,
    tiedEv,
    contingentResult,
    now,
  } = ctx;

  const gameState = await (await getGameStateCollection(db)).findOne({ _id: "current" });
  const turn = gameState?.currentTurn ?? 0;
  const isContingentResolution =
    resolutionMode === "contingent" || resolutionMode === "contingent_deadlock";
  const houseDelegationVotes = contingentResult?.houseVoteTotals[winnerId];
  const historyTitle = isContingentResolution
    ? tiedEv > 0
      ? `${winnerCandidate.characterName} sworn in as President (House ballot after ${tiedEv}–${tiedEv} EV tie)`
      : `${winnerCandidate.characterName} sworn in as President (House contingent ballot)`
    : `${winnerCandidate.characterName} sworn in as President`;

  await recordCountryEvent(
    db,
    {
      countryId: election.countryId,
      turn,
      eventType: "leader_change",
      title: historyTitle,
      officeType: "president",
      characterId: winnerCandidate.isNPP ? undefined : winnerCandidate.characterId,
      characterName: winnerCandidate.characterName,
      party: winnerCandidate.party,
      details: {
        electionId: election._id.toString(),
        isNPP: winnerCandidate.isNPP ?? false,
        resolutionMode,
        electoralVotes: winnerEV,
        ...(isContingentResolution &&
          contingentResult && {
            houseDelegationVotes,
            houseVoteTotals: contingentResult.houseVoteTotals,
            houseBallots: contingentResult.houseBallots,
            senateVoteTotals: contingentResult.senateVoteTotals,
            contingentPresidentWinnerId: contingentResult.presidentWinnerId,
            contingentVicePresidentWinnerId: contingentResult.vicePresidentWinnerId,
            deadlockBreakerUsed: contingentResult.deadlockBreakerUsed,
          }),
      },
    },
    now
  );
}

async function sendPresidentialElectionWebhook(
  db: Db,
  ctx: PresidentMessagingContext
): Promise<void> {
  const evNeeded = ctx.evNeeded ?? 270;
  const {
    ranked,
    candidateMap,
    winnerId,
    winnerCandidate,
    winnerEV,
    resolutionMode,
    tiedEv,
    contingentResult,
    now,
  } = ctx;

  const parties = await politicalPartiesCollection(db)
    .find({})
    .project<Pick<PoliticalParty, "_id" | "countryId" | "sequentialId" | "name" | "color">>({
      countryId: 1,
      sequentialId: 1,
      name: 1,
      color: 1,
    })
    .toArray();
  const partyMap = new Map(parties.map((p) => [`${p.countryId}:${p.sequentialId}`, p]));
  const winnerParty = partyMap.get(`US:${winnerCandidate.party}`);
  const winnerPerson = winnerCandidate.isNPP
    ? winnerCandidate.nppId
      ? await nppsCollection(db).findOne(
          { _id: winnerCandidate.nppId },
          { projection: { avatarUrl: 1 } }
        )
      : null
    : await charactersCollection(db).findOne(
        { _id: winnerCandidate.characterId },
        { projection: { avatarUrl: 1 } }
      );

  const resultsLines: string[] = [];
  for (const [candidateId, evCount] of ranked) {
    const candidate = candidateMap.get(candidateId);
    if (!candidate) continue;
    const isWinner = candidateId === winnerId;
    const playerMark = !candidate.isNPP ? " :star:" : "";
    const winnerMark = isWinner ? " :trophy:" : "";
    const party = partyMap.get(`US:${candidate.party}`);
    const partyName = party?.name ?? candidate.party ?? "Independent";
    resultsLines.push(
      `${winnerMark}**${candidate.characterName}** (${partyName})${playerMark} — ${evCount} EV`
    );
  }

  const isContingent = resolutionMode === "contingent" || resolutionMode === "contingent_deadlock";
  const houseVotes = contingentResult?.houseVoteTotals[winnerId] ?? 0;
  const title = isContingent
    ? tiedEv > 0
      ? `Presidential Election — ${tiedEv}–${tiedEv} EV Tie (Delegation Ballot)`
      : "Presidential Election — No EV Majority (Delegation Ballot)"
    : "Presidential Election Results";
  const winnerField = isContingent
    ? `**${winnerCandidate.characterName}** — ${houseVotes} state delegation vote(s) (${winnerEV} EV)`
    : `**${winnerCandidate.characterName}** with ${winnerEV} electoral votes`;
  const footerText = isContingent
    ? contingentResult?.deadlockBreakerUsed
      ? `House/Senate contingent ballot. Deadlock breaker applied. ${evNeeded} EV needed for outright victory.`
      : `Resolved by House state-delegation ballot (majority ${contingentResult?.houseThreshold ?? 26} state delegations). ${evNeeded} EV needed for outright victory.`
    : `${evNeeded} electoral votes needed to win`;

  const vpNameById = new Map<string, string>();
  const runningMateIds = Array.from(
    new Set(
      Array.from(candidateMap.values())
        .map((c) => c.runningMateId)
        .filter((id): id is ObjectId => Boolean(id))
        .map((id) => id.toString())
    )
  ).map((id) => new ObjectId(id));
  if (runningMateIds.length > 0) {
    const rmChars = await charactersCollection(db)
      .find({ _id: { $in: runningMateIds } }, { projection: { _id: 1, name: 1 } })
      .toArray();
    for (const rmChar of rmChars) {
      vpNameById.set(rmChar._id.toString(), rmChar.name);
    }
  }
  const contingentVpIds = contingentResult
    ? Object.keys(contingentResult.senateVoteTotals).filter((id) => !vpNameById.has(id))
    : [];
  if (contingentVpIds.length > 0) {
    const charVpIds = contingentVpIds.filter((id) => !isNppContingentId(id));
    const nppVpIds = contingentVpIds.filter(isNppContingentId).map((id) => id.slice(4));
    const [vpChars, vpNpps] = await Promise.all([
      charVpIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: charVpIds.map((id) => new ObjectId(id)) } })
            .project({ _id: 1, name: 1 })
            .toArray()
        : [],
      nppVpIds.length > 0
        ? nppsCollection(db)
            .find({ _id: { $in: nppVpIds.map((id) => new ObjectId(id)) } })
            .project({ _id: 1, name: 1 })
            .toArray()
        : [],
    ]);
    for (const c of vpChars) vpNameById.set(c._id.toString(), c.name);
    for (const n of vpNpps) vpNameById.set(`npp_${n._id.toString()}`, n.name);
  }

  const embed: DiscordEmbed = {
    title,
    description: resultsLines.join("\n"),
    color: winnerParty?.color
      ? parseInt(winnerParty.color.replace("#", ""), 16)
      : DISCORD_COLORS.electionResult,
    fields: [
      { name: "Winner", value: winnerField, inline: false },
      ...(isContingent && contingentResult
        ? [
            {
              name: "House delegation votes",
              value: Object.entries(contingentResult.houseVoteTotals)
                .sort((a, b) => b[1] - a[1])
                .map(([id, votes]) => {
                  const name = candidateMap.get(id)?.characterName ?? id;
                  return `**${name}** — ${votes} state(s)`;
                })
                .join("\n"),
              inline: true,
            },
            ...(Object.keys(contingentResult.senateVoteTotals).length > 0
              ? [
                  {
                    name: "Senate VP votes",
                    value: Object.entries(contingentResult.senateVoteTotals)
                      .sort((a, b) => b[1] - a[1])
                      .map(([vpId, votes]) => {
                        const name = vpNameById.get(vpId) ?? vpId;
                        return `**${name}** — ${votes} senator(s)`;
                      })
                      .join("\n"),
                    inline: true,
                  },
                ]
              : []),
          ]
        : []),
    ],
    footer: { text: footerText },
    timestamp: now.toISOString(),
    ...(winnerPerson?.avatarUrl ? { thumbnail: { url: winnerPerson.avatarUrl } } : {}),
  };

  await sendCountryGameEvent("US", embed);
}
