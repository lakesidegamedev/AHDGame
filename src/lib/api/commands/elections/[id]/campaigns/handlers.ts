import {
  loadCampaignCurrencyRates,
  loadCampaignPriceLevel,
  type CampaignCurrencyRates,
} from "@/lib/campaigns/campaignCurrency";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter, type AuthUserWithCharacter } from "@/lib/auth"; // Optional auth — intentionally uses getAuthUserWithCharacter()
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { ObjectId } from "mongodb";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Character } from "@/lib/db/types/character";
import type { NPP } from "@/lib/db/types/npp";
import type { PoliticalParty } from "@/lib/db/types/party";
import { resolveElectionRouteParam } from "@/lib/elections/electionParamResolution";
import { getEffectiveUpgradeCost } from "@/lib/campaigns/upgradeCosts";
import { buildCampaignBudgetPreview } from "@/lib/campaigns/rules/budgetPreview";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { campaignAnchorToLocal, getCampaignCurrency } from "@/lib/campaigns/campaignCurrency";
import { isCampaignUpgradeGeneralPhase } from "@/lib/elections/phases";
import { getGameTime } from "@/lib/time/gameTime";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { campaignFieldOfficesCollection } from "@/lib/db/repositories/campaignFieldOffices";
import { logger } from "@/lib/observability/logger";
import { handleGetRallyQuote, handlePostRaceRally } from "./rallyHandler";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// GET /api/elections/[id]/campaigns — Returns all campaigns for an election, with fog-of-war filtering based on viewer role.
// Auth: public
// Errors: 400, 404
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id: electionId } = await params;

    const url = new URL(request.url);
    if (url.searchParams.get("rallyQuote") === "1") {
      const db = await getDb();
      return handleGetRallyQuote(db, electionId);
    }

    // Auth is optional - public can view with fog of war
    let user: AuthUserWithCharacter | null = null;
    try {
      user = await getAuthUserWithCharacter();
    } catch {
      // User not authenticated or no character - that's okay, they'll see fog of war
    }

    const db = await getDb();

    const resolved = await resolveElectionRouteParam(db, electionId);
    if (!resolved.ok) {
      if (resolved.reason === "invalid_id") {
        return errorResponse(400, "Invalid election ID");
      }
      return errorResponse(404, "Election not found");
    }

    const electionOid = resolved.election._id;
    // Exclude archived campaigns (primary losers / withdrawn) from this active
    // list; the direct /campaign/[id] page still renders them for the owner.
    const allCampaigns = await campaignsCollection(db)
      // activityHistory is not returned by this endpoint (see the privileged
      // payload below), so it must not be read either: this is a list query
      // over every campaign in the election, and a campaign now keeps 200
      // entries rather than 10.
      .find(
        { electionId: electionOid, status: { $ne: "archived" } },
        { projection: { activityHistory: 0 } }
      )
      .toArray();

    // Most races have no campaigns at all — Campaign Manager is US-only — and
    // both election-page components call this endpoint on every load, so skip
    // the candidacy read rather than pay for it on every non-US election view.
    if (allCampaigns.length === 0) {
      return NextResponse.json({ campaigns: [] });
    }

    // Gate on an active candidacy row, not status: "archived", which withdrawal paths must remember to set and have historically missed, leaving withdrawn candidates with live campaigns. Self-heal guarantees campaigns exist for active candidates.
    const activeCandidacies = await electionCandidatesCollection(db)
      .find({ electionId: electionOid, status: "active" })
      .project<{
        characterId: ObjectId | null;
        nppId: ObjectId | null;
        campaignSuspended?: boolean;
      }>({
        characterId: 1,
        nppId: 1,
        campaignSuspended: 1,
      })
      .toArray();
    // Campaigns key `candidateId` by character id for players and by NPP id for
    // NPPs, so both identities go into the set.
    const standingCandidateIds = new Set<string>();
    const suspendedCandidateIds = new Set<string>();
    for (const c of activeCandidacies) {
      if (c.characterId) {
        standingCandidateIds.add(c.characterId.toString());
        if (c.campaignSuspended) suspendedCandidateIds.add(c.characterId.toString());
      }
      if (c.nppId) standingCandidateIds.add(c.nppId.toString());
    }
    const campaigns = allCampaigns.filter((c) =>
      standingCandidateIds.has(c.candidateId?.toString() ?? "")
    );

    // Fix C1: Batch fetch all candidates and managers to avoid N+1 queries
    const characterIds: ObjectId[] = [];
    const nppIds: ObjectId[] = [];
    const managerIds: ObjectId[] = [];
    const partyIds = new Set<number>();
    const electionCountryId = resolved.election.countryId ?? "US";
    // Campaign treasuries are stored in local currency; the budget / upgrade-cost
    // constants are anchor. Campaign funds are decoupled from live forex — the
    // preview localizes at the frozen world-seeded currency basis (campaignAnchorToLocal,
    // inside formatCampaignForViewer) so it matches what campaignTurn and
    // upgradeCampaign actually credit/charge (never the live exchangeRates).
    const [campaignRates, preset, priceLevel] = await Promise.all([
      loadCampaignCurrencyRates(db),
      getGameStatePresetOrDefault(db),
      loadCampaignPriceLevel(db),
    ]);
    const campaignCurrencyCode = getCampaignCurrency(electionCountryId, preset);

    // The general-phase upgrade surcharge is computed once for the whole list
    // (one election → one phase). The cost preview must match the upgrade gate
    // so the "Upgrade" button only enables when it will pass.
    const gameTime = await getGameTime();
    const isGeneralPhase = isCampaignUpgradeGeneralPhase(
      resolved.election,
      gameTime.currentTurn,
      gameTime
    );

    for (const campaign of campaigns) {
      if (campaign.candidateIsNPP) {
        nppIds.push(campaign.candidateId);
      } else {
        characterIds.push(campaign.candidateId);
      }
      if (campaign.managerCharacterId) {
        managerIds.push(campaign.managerCharacterId);
      }
      const partyId = Number(campaign.party);
      if (Number.isInteger(partyId) && partyId > 0) {
        partyIds.add(partyId);
      }
    }

    // Batch fetch all required data in parallel
    const [offices, characters, npps, managers, parties] = await Promise.all([
      campaignFieldOfficesCollection(db)
        .find(
          { campaignId: { $in: campaigns.map((c) => c._id) }, electionId: electionOid },
          { projection: { campaignId: 1 } }
        )
        .toArray(),
      characterIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: characterIds } })
            .toArray()
        : Promise.resolve([]),
      nppIds.length > 0
        ? nppsCollection(db)
            .find({ _id: { $in: nppIds } })
            .toArray()
        : Promise.resolve([]),
      managerIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: managerIds } })
            .toArray()
        : Promise.resolve([]),
      partyIds.size > 0
        ? politicalPartiesCollection(db)
            .find(
              { countryId: electionCountryId, sequentialId: { $in: Array.from(partyIds) } },
              { projection: { sequentialId: 1, name: 1, abbreviation: 1, color: 1 } }
            )
            .toArray()
        : Promise.resolve([]),
    ]);

    const officeCounts = new Map<string, number>();
    for (const office of offices) {
      const key = office.campaignId.toString();
      officeCounts.set(key, (officeCounts.get(key) ?? 0) + 1);
    }

    // Create lookup maps for O(1) access
    const candidateMap = new Map<string, Character | NPP>();
    characters.forEach((c) => candidateMap.set(c._id.toString(), c));
    npps.forEach((n) => candidateMap.set(n._id.toString(), n));

    const managerMap = new Map<string, Character>();
    managers.forEach((m) => managerMap.set(m._id.toString(), m));

    const partyMap = new Map<string, PoliticalParty>();
    parties.forEach((p) => partyMap.set(p.sequentialId.toString(), p));

    // Format campaigns using lookup maps
    const formatted = campaigns
      .map((campaign) =>
        formatCampaignForViewer(
          campaign,
          user,
          candidateMap,
          managerMap,
          partyMap,
          electionCountryId,
          campaignCurrencyCode,
          isGeneralPhase,
          campaignRates,
          preset,
          priceLevel,
          resolved.election.status,
          suspendedCandidateIds.has(campaign.candidateId.toString()) && !campaign.candidateIsNPP,
          officeCounts.get(campaign._id.toString()) ?? 0
        )
      )
      .filter((c) => c !== null); // Filter out campaigns with missing candidates

    return NextResponse.json({ campaigns: formatted });
  } catch (error) {
    return handleRouteError(error);
  }
}

function formatCampaignForViewer(
  campaign: Campaign,
  user: AuthUserWithCharacter | null,
  candidateMap: Map<string, Character | NPP>,
  managerMap: Map<string, Character>,
  partyMap: Map<string, PoliticalParty>,
  electionCountryId: string,
  campaignCurrencyCode: string,
  isGeneralPhase: boolean,
  campaignRates: CampaignCurrencyRates,
  preset: string,
  priceLevel: number,
  electionStatus: string,
  suspended: boolean,
  officeCount: number
): Record<string, unknown> | null {
  // Look up candidate from map with null safety
  if (!campaign.candidateId) {
    logger.error("elections/campaigns", "Campaign has no candidateId", undefined, {
      campaignId: String(campaign._id),
    });
    return null;
  }

  const candidate = candidateMap.get(campaign.candidateId.toString());
  if (!candidate) {
    // Candidate has been deleted - skip this campaign
    logger.warn("elections/campaigns", "Campaign candidate missing", {
      campaignId: String(campaign._id),
      candidateId: campaign.candidateId.toString(),
    });
    return null;
  }

  // Look up manager info from map if assigned
  let managerName: string | null = null;
  if (campaign.managerCharacterId) {
    const manager = managerMap.get(campaign.managerCharacterId.toString());
    managerName = manager?.name || null;
  }

  // Determine viewer access level
  const isManager = user && campaign.managerId?.equals(new ObjectId(user.userId));
  // `isNominee` means the viewer's ACTIVE character is this campaign's candidate.
  // The "Your Campaign" panel uses this to pick the correct row — not isExact,
  // because admins get isExact=true on every row.
  const isNominee =
    user?.hasCharacter && user.character && campaign.candidateId.equals(user.character._id);
  const isAdmin = user?.isAdmin || false;
  const canSeeExact = isManager || isNominee || isAdmin;
  // isMine separates "I am the candidate" from "I can see full details" (admin).
  const isMine = Boolean(isManager || isNominee);

  // Determine fog level - must match both party AND country to avoid cross-country collisions
  const isSameParty =
    user?.character?.party === campaign.party &&
    (user?.character?.countryId ?? "US") === electionCountryId;
  const fogData = isSameParty ? campaign.partyFogOfWar : campaign.publicFogOfWar;

  // Use sequentialId for candidate URL (falls back to ObjectId if not set)
  const candidateSeqId = candidate.sequentialId?.toString() ?? campaign.candidateId.toString();
  const partyDoc = partyMap.get(campaign.party);

  const base = {
    id: campaign._id.toString(),
    candidateId: candidateSeqId,
    candidateName: candidate?.name || "Unknown",
    candidateIsNPP: campaign.candidateIsNPP,
    party: campaign.party,
    partyName: partyDoc?.name ?? formatPartyLabel(campaign.party),
    partyColor: partyDoc?.color ?? null,

    currencyCode: campaignCurrencyCode,
    funds: campaign.funds ?? 0,
    actions: campaign.actions ?? 0,

    levels: canSeeExact
      ? {
          fundraising: campaign.fundraisingLevel ?? 0,
          oppositionResearch: campaign.oppositionResearchLevel ?? 0,
          groundGame: campaign.groundGameLevel ?? 0,
          mediaSpending: campaign.mediaSpendingLevel ?? 0,
        }
      : {
          fundraising: fogData?.fundraisingLevel ?? 0,
          oppositionResearch: fogData?.oppositionResearchLevel ?? 0,
          groundGame: fogData?.groundGameLevel ?? 0,
          mediaSpending: fogData?.mediaSpendingLevel ?? 0,
        },
    isExact: canSeeExact,
    isMine,
    fogLastUpdated:
      !canSeeExact && fogData?.lastUpdated ? fogData.lastUpdated.toISOString() : undefined,

    managerId: campaign.managerId?.toString() || null,
    managerName,

    oppositionTargetId: campaign.oppositionTargetId?.toString() || null,
    oppositionTargetName: campaign.oppositionTargetName,
  };

  // Add privileged data for manager/nominee/admin
  if (canSeeExact) {
    const toLocal = (anchor: number) =>
      campaignAnchorToLocal(anchor * priceLevel, electionCountryId, campaignRates, preset);
    const preview = buildCampaignBudgetPreview(
      campaign,
      { countryId: electionCountryId, status: electionStatus },
      suspended,
      officeCount,
      toLocal
    );
    // activityHistory is deliberately NOT returned here. This is a list
    // endpoint that serves every campaign in the election at once, and no
    // consumer (the presidential tickets and field tables) reads the field. Once a
    // campaign keeps 200 entries instead of 10 it would carry twenty times the
    // weight for nothing. The ledger reads its history from the per-campaign
    // detail endpoint, which is the only surface that renders it.
    const privilegedData = {
      ...base,
      budget: {
        ...preview,
        cumulative: {
          totalGenerated: campaign.totalFundsGenerated,
          totalSpent: campaign.totalFundsSpent,
          actionsGenerated: campaign.totalActionsGenerated,
          actionsSpent: campaign.totalActionsSpent,
        },
      },
      nextUpgradeCosts: {
        fundraising: localizeCostFunds(
          getEffectiveUpgradeCost("fundraising", campaign.fundraisingLevel + 1, isGeneralPhase),
          toLocal
        ),
        oppositionResearch: localizeCostFunds(
          getEffectiveUpgradeCost(
            "oppositionResearch",
            campaign.oppositionResearchLevel + 1,
            isGeneralPhase
          ),
          toLocal
        ),
        groundGame: localizeCostFunds(
          getEffectiveUpgradeCost("groundGame", campaign.groundGameLevel + 1, isGeneralPhase),
          toLocal
        ),
        mediaSpending: localizeCostFunds(
          getEffectiveUpgradeCost("mediaSpending", campaign.mediaSpendingLevel + 1, isGeneralPhase),
          toLocal
        ),
      },
    };
    return privilegedData;
  }

  return base;
}

/** Convert an anchor upgrade-cost entry's funds/maintenance to local currency. */
function localizeCostFunds(
  cost: {
    level: number;
    funds: number;
    actions: number;
    effect: string;
    maintenance?: number;
  } | null,
  toLocal: (anchor: number) => number
): { level: number; funds: number; actions: number; effect: string; maintenance?: number } | null {
  if (!cost) return null;
  return {
    ...cost,
    funds: toLocal(cost.funds),
    ...(cost.maintenance != null ? { maintenance: toLocal(cost.maintenance) } : {}),
  };
}

function formatPartyLabel(party: string): string {
  const trimmed = party.trim();
  if (!trimmed) return "Unknown party";
  if (/^\d+$/.test(trimmed)) return `Party ${trimmed}`;
  return trimmed
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

// POST /api/elections/[id]/campaigns — Direct race campaign actions (e.g. { action: "rally" }).
// Auth: requireAuthWithCharacter (active non-suspended candidate in this race)
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request, { params }: RouteParams) {
  const { id: electionId } = await params;
  const db = await getDb();
  return handlePostRaceRally(request, db, electionId);
}
