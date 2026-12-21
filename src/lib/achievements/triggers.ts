/**
 * Trigger-based achievement checks. Called from various API/turn handlers.
 * All are non-blocking; errors are logged and swallowed.
 *
 * Each trigger accepts userId + characterId. The userId is used as the
 * primary FK for the achievement record; characterId provides historical context.
 */
import { logger } from "@/lib/observability/logger";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { ActionType } from "@/lib/db/types/gameState";
import { awardAchievement, awardAchievements } from "./index";
import { isHeadOfGovernmentOfficeType } from "@/lib/character/headOfGovernmentKeys";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { countActionHistory, readActionHistory } from "@/lib/db/repositories/actionHistory";
import { newsPostsCollection } from "@/lib/db/repositories/newsPosts";
import { userSubscriptionsCollection } from "@/lib/db/repositories/userSubscriptions";

export async function checkActionAchievements(
  userId: ObjectId,
  characterId: ObjectId,
  actionType: ActionType,
  currentTurn?: number
): Promise<void> {
  try {
    const db = await getDb();

    const [actionCounts, totalActionCount] = await Promise.all([
      readActionHistory<{ _id: string; count: number }>(db, { characterId, actionType }, [
        { $group: { _id: "$actionType", count: { $sum: 1 } } },
      ]),
      countActionHistory(db, { characterId }),
    ]);

    const countForType = actionCounts.find((a) => a._id === actionType)?.count ?? 0;

    const checks: string[] = [];
    if (actionType === "fundraise") {
      if (countForType >= 1) checks.push("first_fundraise");
      if (countForType >= 10) checks.push("fundraiser");
      if (countForType >= 50) checks.push("big_fundraiser");
    } else if (actionType === "campaign") {
      if (countForType >= 10) checks.push("campaigner");
      if (countForType >= 50) checks.push("campaign_veteran");
    } else if (actionType === "buildDonorBase") {
      if (countForType >= 5) checks.push("grassroots");
    } else if (actionType === "advertise") {
      if (countForType >= 3) checks.push("advertiser");
      if (countForType >= 15) checks.push("ad_blitz");
    } else if (actionType === "rest") {
      if (countForType >= 1) checks.push("rested");
    } else if (actionType === "poll" || actionType === "pollLarge") {
      const pollCount = await countActionHistory(db, {
        characterId,
        actionType: { $in: ["poll", "pollLarge"] },
      });
      if (pollCount >= 5) checks.push("pollster");
      if (pollCount >= 25) checks.push("poll_addict");
    }
    if (totalActionCount >= 100) checks.push("century_club");
    if (totalActionCount >= 500) checks.push("action_legend");
    if (currentTurn !== undefined && currentTurn <= 1) {
      checks.push("turn_one");
    }
    if (new Date().getUTCHours() === 0) checks.push("night_shift");

    await awardAchievements(userId, checks, characterId);
  } catch (error) {
    logger.error("achievements", "checkActionAchievements error:", error);
  }
}

export async function checkPassiveProfileAchievements(
  userId: ObjectId,
  characterId: ObjectId,
  facts: {
    iteration?: { type: string; number: number } | null;
    hasCeoCorp: boolean;
    hasCabinetSeat: boolean;
    hasCentralBankChair: boolean;
    isPartyChair: boolean;
    hasElectedOffice: boolean;
    bondIncomePerTurn: number;
    dividendIncomePerTurn: number;
    characterCreatedAt: Date;
    statsAllocated: boolean;
    onboardingComplete: boolean;
    hallOfFameTop10: boolean;
    officeType?: string | null;
    hasChamberLeadership?: boolean;
    campaignFundsAnchor?: number;
    playedIterationsCount?: number;
  }
): Promise<void> {
  try {
    const slugs: string[] = [];
    if (facts.iteration?.type === "Iteration") {
      if (facts.iteration.number === 1) slugs.push("iteration4_founder");
      else if (facts.iteration.number === 2) slugs.push("iteration2_veteran");
      else if (facts.iteration.number === 3) slugs.push("iteration3_pioneer");
    }
    if ((facts.playedIterationsCount ?? 0) >= 2) {
      slugs.push("multi_iteration_veteran");
    }
    if (facts.hasCeoCorp) slugs.push("corner_office");
    if (facts.hasCabinetSeat) slugs.push("cabinet_seat");
    if (facts.hasCentralBankChair) slugs.push("central_banker");
    if (facts.bondIncomePerTurn > 0) slugs.push("bondholder");
    if (facts.dividendIncomePerTurn > 0) slugs.push("dividend_day");
    if (Date.now() - facts.characterCreatedAt.getTime() >= 30 * 24 * 60 * 60 * 1000) {
      slugs.push("elder_statesman");
    }
    if (facts.statsAllocated) slugs.push("built_different");
    if (facts.onboardingComplete) slugs.push("onboarded");
    if (facts.hallOfFameTop10) slugs.push("hall_of_famer");
    if (facts.hasElectedOffice && facts.hasCabinetSeat && facts.isPartyChair) {
      slugs.push("iron_triangle");
    }
    if (facts.hasChamberLeadership) slugs.push("chamber_leader");
    if (isHeadOfGovernmentOfficeType(facts.officeType)) {
      slugs.push("head_of_government");
    }
    if (typeof facts.campaignFundsAnchor === "number") {
      if (facts.campaignFundsAnchor >= 1_000_000) slugs.push("millionaire");
      if (facts.campaignFundsAnchor >= 10_000_000) slugs.push("decamillionaire");
      if (facts.campaignFundsAnchor >= 100_000_000) slugs.push("centimillionaire");
    }
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkPassiveProfileAchievements error:", error);
  }
}

export async function checkElectionEntryAchievements(
  userId: ObjectId,
  characterId: ObjectId,
  election: { electionType: string }
): Promise<void> {
  try {
    const db = await getDb();
    const slugs: string[] = [];

    const totalCandidacies = await electionCandidatesCollection<Document>(db).countDocuments({
      characterId,
    });
    if (totalCandidacies >= 1) slugs.push("first_candidate");

    const typeSlugs: Record<string, string> = {
      house: "house_candidate",
      senate: "senate_candidate",
      governor: "governor_candidate",
      president: "president_candidate",
    };
    const slug = typeSlugs[election.electionType];
    if (slug) slugs.push(slug);

    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkElectionEntryAchievements error:", error);
  }
}

async function countCareerEventsByType(characterId: ObjectId, eventType: string): Promise<number> {
  const db = await getDb();
  const [row] = await charactersCollection(db)
    .aggregate<{ count?: number; wins?: number }>([
      { $match: { _id: characterId } },
      {
        $project: {
          count: {
            $size: {
              $filter: {
                input: { $ifNull: ["$careerHistory", []] },
                cond: { $eq: ["$$this.type", eventType] },
              },
            },
          },
        },
      },
    ])
    .toArray();
  return row?.count ?? row?.wins ?? 0;
}

/** Elections this character has won, from their career log. */
export async function countElectionWins(characterId: ObjectId): Promise<number> {
  return countCareerEventsByType(characterId, "elected");
}

export async function checkElectionWinAchievements(
  userId: ObjectId,
  characterId: ObjectId,
  electionType: string,
  details?: { marginPct?: number; voteSharePct?: number }
): Promise<void> {
  try {
    const slugs: string[] = [];

    const typeSlugs: Record<string, string> = {
      house: "house_member",
      senate: "senator",
      governor: "governor",
      stateSenate: "state_senator",
    };
    const slug = typeSlugs[electionType];
    if (slug) slugs.push(slug);

    // Wins are counted from the career log, not from seats held now: a
    // re-elected single-seat winner holds one row and an ex-holder none.
    const wins = await countElectionWins(characterId);
    if (wins >= 3) slugs.push("three_terms");
    if (wins >= 10) slugs.push("ten_elections");

    if (details?.marginPct !== undefined && details.marginPct > 0 && details.marginPct < 1) {
      slugs.push("razors_edge");
    }
    if (details?.voteSharePct !== undefined && details.voteSharePct >= 65) {
      slugs.push("landslide_victory");
    }

    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkElectionWinAchievements error:", error);
  }
}

export async function checkElectionLossAchievements(
  userId: ObjectId,
  characterId: ObjectId
): Promise<void> {
  try {
    const losses = await countCareerEventsByType(characterId, "lost_election");
    if (losses >= 3) {
      await awardAchievement(userId, "perennial_candidate", characterId);
    }
  } catch (error) {
    logger.error("achievements", "checkElectionLossAchievements error:", error);
  }
}

export async function checkOfficeHeldAchievements(
  userId: ObjectId,
  characterId: ObjectId,
  officeType: string
): Promise<void> {
  try {
    const slugs: string[] = [];
    if (officeType === "president") slugs.push("president");
    else if (officeType === "vicePresident") slugs.push("vice_president");
    else if (isHeadOfGovernmentOfficeType(officeType)) slugs.push("head_of_government");
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkOfficeHeldAchievements error:", error);
  }
}

export async function checkInfluenceAchievements(
  userId: ObjectId,
  characterId: ObjectId
): Promise<void> {
  try {
    const db = await getDb();
    const [influenceCount, barnstormCount] = await Promise.all([
      countActionHistory(db, {
        characterId,
        actionType: { $in: ["supportPlayer", "attackPlayer", "barnstorm"] },
      }),
      countActionHistory(db, { characterId, actionType: "barnstorm" }),
    ]);

    const slugs: string[] = [];
    if (influenceCount >= 5) slugs.push("influencer");
    if (influenceCount >= 25) slugs.push("power_broker");
    if (barnstormCount >= 1) slugs.push("barnstormer");
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkInfluenceAchievements error:", error);
  }
}

export async function checkSubscriberAchievements(
  userId: ObjectId,
  characterId: ObjectId
): Promise<void> {
  try {
    const db = await getDb();
    const count = await userSubscriptionsCollection<Document>(db).countDocuments({
      subscribedToCharacterId: characterId,
    });
    const slugs: string[] = [];
    if (count >= 5) slugs.push("popular");
    if (count >= 20) slugs.push("celebrity");
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkSubscriberAchievements error:", error);
  }
}

export async function checkFundsAchievements(
  userId: ObjectId,
  characterId: ObjectId,
  funds: number
): Promise<void> {
  try {
    const slugs: string[] = [];
    if (funds >= 1_000_000) slugs.push("millionaire");
    if (funds >= 10_000_000) slugs.push("decamillionaire");
    if (funds >= 100_000_000) slugs.push("centimillionaire");
    if (slugs.length > 0) await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkFundsAchievements error:", error);
  }
}

export async function checkBillSponsoredAchievements(
  userId: ObjectId,
  characterId: ObjectId
): Promise<void> {
  try {
    const db = await getDb();
    const count = await billsCollection<Document>(db).countDocuments({ sponsorId: characterId });
    const slugs: string[] = [];
    if (count >= 1) slugs.push("first_bill");
    if (count >= 10) slugs.push("prolific_lawmaker");
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkBillSponsoredAchievements error:", error);
  }
}

export async function checkBillEnactedAchievements(
  userId: ObjectId,
  characterId: ObjectId
): Promise<void> {
  try {
    const db = await getDb();
    const [nationalCount, stateCount] = await Promise.all([
      billsCollection<Document>(db).countDocuments({
        sponsorId: characterId,
        status: "signed",
        enactedAt: { $exists: true },
        adminProposed: { $ne: true },
      }),
      stateBillsCollection<Document>(db).countDocuments({
        sponsorId: characterId,
        enactedAt: { $exists: true },
        adminProposed: { $ne: true },
      }),
    ]);
    const slugs = ["lawmaker"];
    if (nationalCount + stateCount >= 5) slugs.push("veteran_legislator");
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkBillEnactedAchievements error:", error);
  }
}

export async function checkNewsPostAchievements(
  userId: ObjectId,
  characterId: ObjectId
): Promise<void> {
  try {
    const db = await getDb();
    const count = await newsPostsCollection<Document>(db).countDocuments({
      authorId: characterId,
      parentId: null,
    });
    const slugs: string[] = [];
    if (count >= 1) slugs.push("first_post");
    if (count >= 10) slugs.push("wire_regular");
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkNewsPostAchievements error:", error);
  }
}

export async function checkNewsReplyAchievements(
  userId: ObjectId,
  characterId: ObjectId
): Promise<void> {
  try {
    const db = await getDb();
    const count = await newsPostsCollection<Document>(db).countDocuments({
      authorId: characterId,
      parentId: { $ne: null },
    });
    const slugs: string[] = [];
    if (count >= 5) slugs.push("commenter");
    if (count >= 25) slugs.push("pundit_pro");
    await awardAchievements(userId, slugs, characterId);
  } catch (error) {
    logger.error("achievements", "checkNewsReplyAchievements error:", error);
  }
}
