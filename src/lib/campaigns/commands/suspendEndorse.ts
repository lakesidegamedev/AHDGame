import type { AuthUserWithCharacter } from "@/lib/auth";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import { assertSameCountry } from "@/lib/api/sameCountry";
import { isCampaignNomineeUser } from "@/lib/campaigns/access";
import { getGameTime } from "@/lib/time/gameTime";
import { isCampaignUpgradeGeneralPhase } from "@/lib/elections/phases";
import type { Character } from "@/lib/db/types/character";
import type { ElectionCandidate } from "@/lib/db/types/election";
import { transitionPlayerEndorsement } from "@/lib/elections/campaigns/supportEvents";
import { withSessionDb } from "@/lib/db/sessionDb";
import { claimPlayerEndorsementLock } from "@/lib/elections/playerEndorsementLock";
import { presidentialRulesetFor } from "@/lib/elections/presidentialRuleset";
import {
  computeSuspendTransferFraction,
  type AffinityCandidate,
} from "@/lib/campaigns/suspendEndorseAffinity";
import { loadPartyGroupFavorability } from "@/lib/governorOffice/address/partyGroupFavorabilityLoader";
import type { CountryId } from "@/lib/constants/countries";
import { ObjectId, type Db } from "mongodb";
import { CAMPAIGN_ACTIVITY_HISTORY_CAP } from "@/lib/campaigns/constants/activityHistory";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

async function getCurrentTurn(db: Db): Promise<number> {
  const gameState = await gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne({
    _id: "current",
  });
  return gameState?.currentTurn ?? 0;
}

interface SuspendCampaignInput {
  db: Db;
  campaignId: ObjectId;
  endorsedElectionCandidateId: ObjectId;
  user: AuthUserWithCharacter & { hasCharacter: true; character: Character };
}

export async function suspendCampaignAndEndorse(params: SuspendCampaignInput) {
  const { db, campaignId, user } = params;
  const campaign = await campaignsCollection(db).findOne({ _id: campaignId });
  if (!campaign) throw notFound("Campaign not found");
  if (
    !user.isAdmin &&
    !(await isCampaignNomineeUser(db, campaign, user.userId, user.character._id))
  ) {
    throw forbidden("Only the presidential nominee can suspend the campaign and endorse.");
  }
  const release = await claimPlayerEndorsementLock(db, campaign.candidateId, campaign.electionId);
  if (!release) throw conflict("Your endorsement is already being updated. Try again.");

  try {
    return await withSessionDb(db, (db) => suspendCampaignInTransaction({ ...params, db }));
  } finally {
    await release();
  }
}

async function suspendCampaignInTransaction(params: SuspendCampaignInput) {
  const { db, campaignId, endorsedElectionCandidateId, user } = params;

  const campaign = await campaignsCollection(db).findOne({ _id: campaignId });
  if (!campaign) {
    throw notFound("Campaign not found");
  }
  if (campaign.status === "archived") {
    throw badRequest("This campaign has been eliminated and can no longer be managed.");
  }
  if (campaign.candidateIsNPP) {
    throw badRequest("Only player presidential nominees can suspend and endorse.");
  }

  const isNominee = await isCampaignNomineeUser(db, campaign, user.userId, user.character._id);
  if (!isNominee && !user.isAdmin) {
    throw forbidden("Only the presidential nominee can suspend the campaign and endorse.");
  }

  const election = await electionsCollection(db).findOne({ _id: campaign.electionId });
  if (!election) {
    throw notFound("Election not found");
  }
  if (election.electionType !== "president") {
    throw badRequest("Suspend and endorse is only available for presidential elections.");
  }
  if (election.status !== "active") {
    throw badRequest("This election is no longer active.");
  }
  if (!user.isAdmin) {
    assertSameCountry(user.character, election, {
      message: "You cannot manage a campaign in another country's election",
    });
  }

  const gameTime = await getGameTime();
  if (!isCampaignUpgradeGeneralPhase(election, gameTime.currentTurn, gameTime)) {
    throw badRequest("Suspend and endorse is only available during the general election.");
  }

  const ownCandidate = await electionCandidatesCollection(db).findOne({
    electionId: campaign.electionId,
    characterId: campaign.candidateId,
    status: "active",
  });
  if (!ownCandidate) {
    throw badRequest("You are not an active candidate in this race.");
  }
  if (ownCandidate.campaignSuspended) {
    throw badRequest("Your campaign is already suspended.");
  }

  const endorsedCandidate = await electionCandidatesCollection(db).findOne({
    _id: endorsedElectionCandidateId,
    electionId: campaign.electionId,
    status: "active",
  });
  if (!endorsedCandidate) {
    throw notFound("Endorsed candidate not found in this election.");
  }
  if (endorsedCandidate._id.equals(ownCandidate._id)) {
    throw badRequest("You cannot endorse yourself.");
  }

  const now = new Date();
  const turnNumber = await getCurrentTurn(db);
  const claim = await electionCandidatesCollection(db).updateOne(
    { _id: ownCandidate._id, status: "active", campaignSuspended: { $ne: true } },
    {
      $set: {
        campaignSuspended: true,
        suspendedAt: now,
        endorsedElectionCandidateId: endorsedCandidate._id,
        rallyTourActive: false,
      },
      $unset: { supportAccrual: "", endorsementTargetWithdrawnAt: "" },
    }
  );

  if (claim.modifiedCount !== 1) {
    throw conflict("Your candidacy changed before the campaign could be suspended.");
  }
  await transitionPlayerEndorsement(db, {
    characterId: ownCandidate.characterId,
    characterName: ownCandidate.characterName,
    electionId: campaign.electionId,
    candidate: endorsedCandidate,
    now,
  });

  const endorsedLookupKey =
    endorsedCandidate.isNPP && endorsedCandidate.nppId
      ? endorsedCandidate.nppId.toString()
      : endorsedCandidate.characterId.toString();

  const ruleset = presidentialRulesetFor(election);
  const transferFraction = await resolveSuspendTransferFraction({
    db,
    ruleset,
    countryId: (election.countryId ?? "US") as CountryId,
    currentTurn: turnNumber,
    suspender: ownCandidate,
    endorsed: endorsedCandidate,
    endorsedLookupKey,
  });

  const transfer = Math.floor((campaign.campaignStrength ?? 0) * transferFraction);
  if (transfer > 0) {
    const credited = await campaignsCollection(db).updateOne(
      { electionId: campaign.electionId, candidateId: new ObjectId(endorsedLookupKey) },
      { $inc: { campaignStrength: transfer } }
    );
    if (credited.modifiedCount === 1) {
      await campaignsCollection(db).updateOne(
        { _id: campaign._id },
        { $inc: { campaignStrength: -transfer } }
      );
    }
  }

  await campaignsCollection(db).updateOne(
    { _id: campaignId },
    {
      $push: {
        activityHistory: {
          $each: [
            {
              type: "suspend_endorse",
              targetName: endorsedCandidate.characterName,
              timestamp: now,
              turnNumber,
            },
          ],
          $slice: -CAMPAIGN_ACTIVITY_HISTORY_CAP,
        },
      } as never,
      $set: { updatedAt: now },
    }
  );

  return {
    endorsedCandidateId: endorsedCandidate._id.toString(),
    endorsedCandidateName: endorsedCandidate.characterName,
    suspendedAt: now.toISOString(),
  };
}

/**
 * Resolve the campaign-strength transfer fraction for a suspend-endorse. Under
 * "flat" mode the fraction is the ruleset ceiling and no positions are loaded
 * while "affinity" mode scales the ceiling using the same alignment inputs
 * as the vote engine.
 */
async function resolveSuspendTransferFraction(params: {
  db: Db;
  ruleset: ReturnType<typeof presidentialRulesetFor>;
  countryId: CountryId;
  currentTurn: number;
  suspender: ElectionCandidate;
  endorsed: ElectionCandidate;
  endorsedLookupKey: string;
}): Promise<number> {
  const { db, ruleset, countryId, currentTurn, suspender, endorsed, endorsedLookupKey } = params;
  if (ruleset.suspendTransferMode === "flat") return ruleset.suspendTransferMaxFraction;

  const suspenderPos = await resolveAffinityCandidate(db, {
    isNPP: false,
    positionId: suspender.characterId,
    party: suspender.party,
  });
  const endorsedPos = await resolveAffinityCandidate(db, {
    isNPP: Boolean(endorsed.isNPP),
    positionId: new ObjectId(endorsedLookupKey),
    party: endorsed.party,
  });
  if (!suspenderPos || !endorsedPos) return ruleset.suspendTransferMaxFraction;

  const partyGroupFavorabilityByKey = await loadPartyGroupFavorability(db, countryId, currentTurn);
  return computeSuspendTransferFraction({
    suspender: suspenderPos,
    endorsed: endorsedPos,
    mode: ruleset.suspendTransferMode,
    maxFraction: ruleset.suspendTransferMaxFraction,
    partyGroupFavorabilityByKey,
  });
}

/** Load a candidate's (EP, SP) policy position for the affinity model. */
async function resolveAffinityCandidate(
  db: Db,
  input: { isNPP: boolean; positionId: ObjectId; party: string }
): Promise<AffinityCandidate | null> {
  if (input.isNPP) {
    const npp = await nppsCollection(db).findOne(
      { _id: input.positionId },
      { projection: { policies: 1 } }
    );
    if (!npp) return null;
    return { charEP: npp.policies.economic, charSP: npp.policies.social, party: input.party };
  }
  const character = await charactersCollection(db).findOne(
    { _id: input.positionId },
    { projection: { policies: 1 } }
  );
  if (!character) return null;
  return {
    charEP: character.policies.economic,
    charSP: character.policies.social,
    party: input.party,
  };
}
