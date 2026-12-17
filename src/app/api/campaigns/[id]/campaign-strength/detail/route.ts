import { withNoStore } from "@/lib/api/withNoStore";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import {
  calculateCampaignStrengthLeaderPullbacks,
  CAMPAIGN_STRENGTH_LEADER_PULLBACK_MAX_PER_TURN,
} from "@/lib/campaigns/campaignStrength";
import type { GameState } from "@/lib/db/types/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { Document } from "mongodb";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { activityLogCollection } from "@/lib/db/repositories/activityLog";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// GET /api/campaigns/[id]/campaign-strength/detail — Contributors, decay, and change data for the CS tooltip on the Pres screen.
// Auth: requireBasicAuth
// Errors: 400, 401, 404
async function handleGET(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const { id: campaignId } = await params;
    if (!ObjectId.isValid(campaignId)) {
      return errorResponse(400, "Invalid campaign ID");
    }

    const db = await getDb();
    const oid = new ObjectId(campaignId);
    const campaign = await campaignsCollection<Document>(db).findOne({ _id: oid });
    if (!campaign) {
      return errorResponse(404, "Campaign not found");
    }

    const currentCS = campaign.campaignStrength ?? 0;
    const electionId = campaign.electionId?.toString();

    // Compute current pullback for this campaign if we have an election context
    let pullbackPerTurn = 0;
    if (electionId) {
      const electionCampaigns = await campaignsCollection<Document>(db)
        .find({ electionId: campaign.electionId, status: { $ne: "archived" } })
        .project({ _id: 1, campaignStrength: 1, status: 1, electionId: 1 })
        .toArray();
      const pullbacks = calculateCampaignStrengthLeaderPullbacks(
        electionCampaigns.map((c) => ({
          id: c._id.toString(),
          electionId: c.electionId.toString(),
          campaignStrength: c.campaignStrength,
          status: c.status,
        }))
      );
      pullbackPerTurn = pullbacks.get(campaignId) ?? 0;
    }

    // Aggregate contributions from activityLog
    const contributions = await activityLogCollection<Document>(db)
      .aggregate<{
        _id: { characterId?: string; characterName?: string };
        totalAdded: number;
        totalCost: number;
        count: number;
        firstTurn: number;
        lastTurn: number;
      }>([
        { $match: { actionType: "campaign_strength", "details.campaignId": campaignId } },
        {
          $group: {
            _id: { characterId: "$characterId", characterName: "$characterName" },
            totalAdded: { $sum: { $ifNull: ["$details.strengthAdded", 0] } },
            totalCost: { $sum: { $ifNull: ["$details.costFunds", 0] } },
            count: { $sum: 1 },
            firstTurn: { $min: "$turn" },
            lastTurn: { $max: "$turn" },
          },
        },
        { $sort: { totalAdded: -1 } },
        { $limit: 5 },
      ])
      .toArray();

    // Enrich with party info and latest turn data
    const characterIds = contributions
      .map((c) => c._id.characterId)
      .filter((id): id is string => Boolean(id));
    const charDocs =
      characterIds.length > 0
        ? await charactersCollection(db)
            .find({ _id: { $in: characterIds.map((id: string) => new ObjectId(id)) } })
            .project({ _id: 1, name: 1, party: 1 })
            .toArray()
        : [];
    const charPartyMap = new Map(charDocs.map((c) => [c._id.toString(), c.party ?? ""]));

    // Resolve party names/colors
    const allPartyIds = [...new Set([...charPartyMap.values()].filter(Boolean))];
    const parties =
      allPartyIds.length > 0
        ? await politicalPartiesCollection<Document>(db)
            .find({
              countryId: "US",
              sequentialId: { $in: allPartyIds.map((id: string) => Number(id)) },
            })
            .project<{
              sequentialId: number;
              name: string;
              abbreviation: string;
              color: string;
            }>({ sequentialId: 1, name: 1, abbreviation: 1, color: 1 })
            .toArray()
        : [];
    const partyInfoMap = new Map(
      parties.map(
        (p: { sequentialId: number; name: string; abbreviation: string; color: string }) => [
          String(p.sequentialId),
          { name: p.name, abbr: p.abbreviation, color: p.color },
        ]
      )
    );

    const topContributors = contributions.map(
      (c: {
        _id: { characterId?: string; characterName?: string };
        totalAdded: number;
        totalCost: number;
        count: number;
        firstTurn: number;
        lastTurn: number;
      }) => {
        const charId = c._id.characterId?.toString() ?? "";
        const partyId = charPartyMap.get(charId) ?? "";
        const partyInfo = partyInfoMap.get(partyId);
        return {
          characterName: c._id.characterName ?? "Unknown",
          characterId: charId,
          totalAdded: Math.round(c.totalAdded * 100) / 100,
          totalCost: Math.round(c.totalCost * 100) / 100,
          contributionCount: c.count,
          firstTurn: c.firstTurn,
          lastTurn: c.lastTurn,
          party: {
            id: partyId,
            name: partyInfo?.name ?? partyId,
            abbr: partyInfo?.abbr ?? partyId,
            color: partyInfo?.color ?? "#888",
          },
        };
      }
    );

    // Compute change vs last turn from activityLog
    const gameStateDoc =
      (await gameStateCollection(db).findOne({ _id: "current" as GameState["_id"] })) ??
      (await gameStateCollection(db).findOne({ _id: "main" as GameState["_id"] }));
    const currentTurn = (gameStateDoc?.currentTurn as number) ?? 0;

    // Sum contributions this turn
    const thisTurnContribAgg = await activityLogCollection<Document>(db)
      .aggregate([
        {
          $match: {
            actionType: "campaign_strength",
            "details.campaignId": campaignId,
            turn: currentTurn,
          },
        },
        { $group: { _id: null, totalAdded: { $sum: { $ifNull: ["$details.strengthAdded", 0] } } } },
      ])
      .toArray();
    const contributionsThisTurn = thisTurnContribAgg[0]?.totalAdded ?? 0;
    const changeThisTurn = contributionsThisTurn - pullbackPerTurn;

    return NextResponse.json({
      currentCS,
      pullbackPerTurn: Math.round(pullbackPerTurn * 100) / 100,
      pullbackMaxPerTurn: CAMPAIGN_STRENGTH_LEADER_PULLBACK_MAX_PER_TURN,
      contributionsThisTurn: Math.round(contributionsThisTurn * 100) / 100,
      changeThisTurn: Math.round(changeThisTurn * 100) / 100,
      topContributors,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(async (request: Request, context: RouteParams) => {
  const response = await handleGET(request, context);
  response.headers.set("Cache-Control", "private, no-store, no-transform");
  return response;
});
