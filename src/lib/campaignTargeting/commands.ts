import { currentAdPayerActions } from "./adPayer";
import { withSessionDb } from "@/lib/db/sessionDb";
/**
 * Campaign managers buy standing ads for a player or campaign-bound ads for an
 * NPP. Player purchases share the character revision with the Actions page,
 * and authorized managers spend their own personal resources.
 */

import { ObjectId, type Db, type ClientSession } from "mongodb";
import { randomUUID } from "node:crypto";
import { COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS } from "@/lib/constants/countries";
import type { AuthUserWithCharacter } from "@/lib/auth";
import type { Character } from "@/lib/db/types/character";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import { isCampaignManagerUser, isCampaignNomineeUser } from "@/lib/campaigns/access";
import { runWithDbSession } from "@/lib/db/sessionDb";
import { getGameTime } from "@/lib/time/gameTime";
import { getCampaignCurrency } from "@/lib/campaigns/campaignCurrency";
import { fundPoliticalMediaOrder } from "@/lib/politicalMedia/journal";
import { quoteAdAudience } from "./adQuote";
import { quoteStandingAds, purchaseStandingAds } from "./standingCommands";
import {
  AD_ACTION_COST,
  AD_BOOST_PER_ACTION,
  planAdPurchase,
  usesCampaignRules,
  type CampaignTarget,
} from "./rules";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

type Actor = AuthUserWithCharacter & { hasCharacter: true; character: Character };

export async function loadTargetedAdContext(db: Db, campaignId: ObjectId, user: Actor) {
  const campaign = await campaignsCollection(db).findOne({ _id: campaignId });
  if (!campaign) throw notFound("Campaign not found");
  if (
    !isCampaignManagerUser(campaign, user.userId) &&
    !(await isCampaignNomineeUser(db, campaign, user.userId, user.character._id))
  )
    throw forbidden("Not authorized");
  const [election, candidate, time] = await Promise.all([
    electionsCollection(db).findOne({ _id: campaign.electionId }),
    electionCandidatesCollection(db).findOne({
      electionId: campaign.electionId,
      characterId: campaign.candidateId,
      status: "active",
    }),
    getGameTime(),
  ]);
  if (!election || !candidate) throw notFound("Active candidate not found");
  if (election.countryId !== user.character.countryId)
    throw forbidden("Campaign is in another country");
  if (
    campaign.status === "archived" ||
    candidate.campaignSuspended ||
    election.status !== "active" ||
    (election.endTurn != null && time.currentTurn >= election.endTurn) ||
    (election.startTurn != null && time.currentTurn < election.startTurn)
  )
    throw badRequest("Campaign is not accepting actions");
  return { campaign, election, candidate, time };
}

export async function quoteTargetedAds(
  db: Db,
  context: Awaited<ReturnType<typeof loadTargetedAdContext>>,
  stateId: string,
  count = 1
) {
  const { election, candidate, time } = context;
  if (!candidate.isNPP) {
    const owner = await charactersCollection(db).findOne({ _id: candidate.characterId });
    if (!owner) throw notFound("Candidate not found");
    const standing = await quoteStandingAds(db, owner, stateId, count);
    const isPresidential = ["president", "uachtaran", "special_president"].includes(
      election.electionType
    );
    return {
      ...standing,
      candidateProfile: {
        ...standing.candidateProfile,
        isPresidential,
        ...(isPresidential ? { campaignStrength: context.campaign.campaignStrength ?? 0 } : {}),
      },
    };
  }

  if (!usesCampaignRules(election))
    return {
      enabled: false as const,
      targets: [],
      message: "This race keeps its original campaign rules. Targeted ads open with new races.",
    };
  if (
    election.electionType === "president" &&
    COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS.has(election.countryId)
  )
    return {
      enabled: false as const,
      targets: [],
      message:
        "This presidential contest uses party organization rather than demographic vote allocation. Targeted ads are unavailable.",
    };
  if (election.state !== stateId && election.state !== election.countryId)
    throw forbidden("That region is outside this election");
  const owner =
    candidate.isNPP && candidate.nppId
      ? await nppsCollection(db).findOne(
          { _id: candidate.nppId },
          {
            projection: {
              "policies.economic": 1,
              "policies.social": 1,
              homeState: 1,
              favorability: 1,
              politicalInfluence: 1,
            },
          }
        )
      : await charactersCollection(db).findOne(
          { _id: candidate.characterId },
          {
            projection: {
              policies: 1,
              homeState: 1,
              favorability: 1,
              politicalInfluence: 1,
            },
          }
        );
  if (!owner) throw notFound("Candidate not found");
  const isPresidential = ["president", "uachtaran", "special_president"].includes(
    election.electionType
  );
  if (!isPresidential && stateId !== owner.homeState)
    throw forbidden("Target the candidate’s home state. Other states require a presidential race.");
  const quote = await quoteAdAudience(
    db,
    election.countryId,
    stateId,
    owner.policies,
    candidate.targetedAds ?? [],
    candidate.targetedAdsRevision ?? 0,
    time.currentTurn,
    count
  );
  return {
    ...quote,
    candidateProfile: {
      favorability: owner.favorability ?? 50,
      influence:
        stateId === owner.homeState
          ? (owner.politicalInfluence ?? 0)
          : "nationalInfluence" in owner && typeof owner.nationalInfluence === "number"
            ? owner.nationalInfluence
            : (owner.politicalInfluence ?? 0),
      isPresidential,
      ...(isPresidential ? { campaignStrength: context.campaign.campaignStrength ?? 0 } : {}),
    },
  };
}

async function purchaseTargetedAdsInTransaction(
  db: Db,
  campaignId: ObjectId,
  user: Actor,
  request: CampaignTarget & {
    stateId: string;
    count: number;
    quote: { turn: number; cost: number; revision: number };
  }
) {
  const context = await loadTargetedAdContext(db, campaignId, user);
  if (!context.candidate.isNPP) {
    const owner = await charactersCollection(db).findOne({ _id: context.candidate.characterId });
    if (!owner) throw notFound("Candidate not found");
    return purchaseStandingAds(db, owner, user.character, request);
  }

  const quote = await quoteTargetedAds(db, context, request.stateId, request.count);
  if (!quote.enabled) throw badRequest(quote.message);
  const target = quote.targets.find(
    (t) => t.dimension === request.dimension && t.bucket === request.bucket
  );
  if (!target || request.count > target.maxCount || request.count > quote.maxCount)
    throw badRequest("Invalid target or action count");
  const ads = planAdPurchase(
    context.candidate.targetedAds ?? [],
    request,
    context.time.currentTurn,
    request.count
  );
  if (!ads) throw conflict("This target is already at the ad bonus cap");
  const funds = target.cost * request.count;
  if (
    request.quote.turn !== quote.currentTurn ||
    request.quote.cost !== funds ||
    request.quote.revision !== quote.revision
  )
    throw conflict("The ad quote changed. Refresh before buying.");
  const actions = AD_ACTION_COST * request.count;
  const fundsField = quote.forex ? "currencyBalances.campaign" : "funds";
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { politicalMediaMarketEnabled: 1 } }
  );
  if (config?.politicalMediaMarketEnabled === true) {
    const currentActions = await currentAdPayerActions(
      db,
      user.character._id,
      actions,
      funds,
      quote.forex
    );
    const orderId = randomUUID();
    const funding = await fundPoliticalMediaOrder(db, {
      orderId,
      source: "targeted_ad",
      createdTurn: quote.currentTurn,
      countryId: context.candidate.countryId ?? "US",
      targetStateId: request.stateId,
      payer: {
        collection: "characters",
        documentId: user.character._id,
        path: fundsField,
        currencyCode: quote.forex
          ? getCampaignCurrency(context.candidate.countryId ?? "US")
          : "AHD",
        localPerAnchor: quote.rate,
        amountLocal: funds,
        currentActions,
        actionCost: actions,
      },
      details: {
        effect: {
          kind: "targeted_ad",
          targetCollection: "electionCandidates",
          targetDocumentId: context.candidate._id.toString(),
          targetDocumentIdIsObjectId: context.candidate._id instanceof ObjectId,
          ad: {
            stateId: request.stateId,
            dimension: request.dimension,
            bucket: request.bucket,
            bonus: AD_BOOST_PER_ACTION * request.count,
            lastPurchaseTurn: quote.currentTurn,
          },
        },
        targetDimension: request.dimension,
        targetBucket: request.bucket,
        requestedCount: request.count,
        candidateId: context.candidate._id.toString(),
      },
    });
    if (funding.status !== "applied")
      throw conflict("Resources changed before the funded ad order could be placed");
    return { success: true, pending: true, orderId, cost: funds, actions };
  }
  const candidateFilter = {
    _id: context.candidate._id,
    status: "active" as const,
    campaignSuspended: { $ne: true },
    targetedAdsRevision: context.candidate.targetedAdsRevision ?? { $exists: false },
  };
  const debit = async (session?: ClientSession) => {
    const result = await charactersCollection(db).updateOne(
      { _id: user.character._id, actions: { $gte: actions }, [fundsField]: { $gte: funds } },
      { $inc: { actions: -actions, [fundsField]: -funds } },
      { session }
    );
    if (!result.modifiedCount) throw conflict("Insufficient personal actions or campaign funds");
  };
  const write = async (session?: ClientSession) => {
    const result = await electionCandidatesCollection(db).updateOne(
      candidateFilter,
      { $set: { targetedAds: ads }, $inc: { targetedAdsRevision: 1 } },
      { session }
    );
    if (!result.modifiedCount) throw conflict("Campaign changed. Refresh before buying ads");
  };
  await runWithDbSession(db, async (session) => {
    await debit(session);
    await write(session);
  });
  return {
    success: true,
    cost: funds,
    actions,
    bonus: ads.find(
      (ad) =>
        ad.stateId === request.stateId &&
        ad.dimension === request.dimension &&
        ad.bucket === request.bucket
    )?.bonus,
  };
}

export async function purchaseTargetedAds(
  ...args: Parameters<typeof purchaseTargetedAdsInTransaction>
): Promise<Awaited<ReturnType<typeof purchaseTargetedAdsInTransaction>>> {
  const [db, ...rest] = args;
  return withSessionDb(db, (tx) => purchaseTargetedAdsInTransaction(tx, ...rest));
}
