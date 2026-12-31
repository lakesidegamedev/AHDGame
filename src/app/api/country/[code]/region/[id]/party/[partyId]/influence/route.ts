import { z } from "zod";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { crossCountryActionGuard } from "@/lib/api/crossCountryGuard";
import { parseJsonBody } from "@/lib/api/validate";
import { partyInfluenceSchema, partyInfluenceQueueSchema } from "@/lib/api/schemas/influence";
import type { InfluenceType } from "@/lib/db/types/nppInfluence";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import {
  NPP_MANAGEMENT_AP_COST,
  nppActionPointCap,
  nppActionPointRegen,
  nppManagementFundCost,
  nppTreasuryCurrency,
} from "@/lib/npp/actionPoints";
import { resolvePartyTier } from "@/lib/parties/partyTier";
import {
  executeStatePartyInfluence,
  getStatePartyInfluenceOptions,
} from "@/lib/influence/partyExecutor";
import { INFLUENCE_ACTIONS } from "@/lib/influence/constants";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { NPP_MANAGEMENT_LIMITS, checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import { isElectionEnded } from "@/lib/elections/phases";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { isRpMode, isSingleRegionRpRegionId } from "@/lib/world/rp/rpModeManifest";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

const STATE_PARTY_MANAGEMENT_ACTIONS: InfluenceType[] = [
  "boost_favorability",
  "boost_influence",
  "boost_loyalty",
  "reduce_stubbornness",
];

// GET /api/country/[code]/region/[id]/party/[partyId]/influence - Return state-party NPP management options.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id: stateId, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    // Party sequentialId is unique per country, so a foreign actor's party id can collide onto the same-id local party. Block cross-country actors (admins included).
    const crossCountry = crossCountryActionGuard(authResult.user.character, countryId);
    if (crossCountry) return crossCountry;

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const statePartyOrg = await statePartyOrgCollection(db).findOne({
      _id: `${stateId.toUpperCase()}_${partyId}`,
    });
    if (!statePartyOrg) {
      return errorResponse(404, "State party not found");
    }

    const characterId = authResult.user.character._id;
    const isSingleRegionRp =
      isSingleRegionRpRegionId(countryId, stateId) &&
      isRpMode(
        (
          await gameStateCollection<{ _id: string; regionMode?: string }>(db).findOne(
            { _id: "current" },
            { projection: { regionMode: 1 } }
          )
        )?.regionMode
      );
    const isChair =
      statePartyOrg.chairId?.equals(characterId) ||
      (isSingleRegionRp && party.chairId?.equals(characterId));
    const isViceChair =
      statePartyOrg.viceChairId?.equals(characterId) ||
      (isSingleRegionRp && party.viceChairId?.equals(characterId));
    const isAdmin = authResult.user.isAdmin;

    if (!isChair && !isViceChair && !isAdmin) {
      return errorResponse(403, "Only the State Party Chair or Vice Chair can use NPP management");
    }

    const options = await getStatePartyInfluenceOptions(
      statePartyOrg,
      party,
      isChair || isViceChair
    );
    // NPP work spends a flat 1 AP per management action from the state pool.
    const apTier = resolvePartyTier(party);
    const apCap = nppActionPointCap("state", apTier);
    const availableAp = statePartyOrg.nppActionPoints ?? apCap;

    const currency = nppTreasuryCurrency(countryId);
    const actions = STATE_PARTY_MANAGEMENT_ACTIONS.map((type) => {
      const config = INFLUENCE_ACTIONS[type];
      const fundCost = nppManagementFundCost(type, currency);
      let available = true;
      let unavailableReason: string | undefined;

      if (availableAp < NPP_MANAGEMENT_AP_COST) {
        available = false;
        unavailableReason = "Not enough Action Points";
      } else if ((statePartyOrg.treasury ?? 0) < fundCost) {
        available = false;
        unavailableReason = "Not enough party treasury funds";
      }

      return {
        type: config.type,
        name: config.name,
        description: config.description,
        actionCost: NPP_MANAGEMENT_AP_COST,
        baseFundCost: fundCost,
        baseChance: config.baseChance,
        available,
        unavailableReason,
      };
    });

    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, pausedAt: 1, lastTurnProcessed: 1 } }
    );
    const turn = gameState?.currentTurn ?? 0;
    const effectiveNow = gameState?.pausedAt ?? gameState?.lastTurnProcessed ?? new Date();
    const races = await electionsCollection(db)
      .find({
        countryId,
        state: { $in: [statePartyOrg.stateId, countryId] },
        status: "active",
        resolving: { $ne: true },
      })
      .limit(100)
      .toArray();
    const open = races.filter((race) => !isElectionEnded(race, turn, { effectiveNow }));
    const candidates = open.length
      ? await electionCandidatesCollection(db)
          .find({ electionId: { $in: open.map((race) => race._id) }, status: "active" })
          .project({ _id: 1, electionId: 1, characterName: 1 })
          .toArray()
      : [];
    const electionRaces = open
      .map((race) => ({
        id: race._id.toString(),
        name: [
          formatElectionTypeLabel(race.electionType, countryId),
          race.senateClass ? `Class ${race.senateClass}` : null,
          race.chamberClass ? `Class ${race.chamberClass}` : null,
          race.electionYear ? String(race.electionYear) : null,
        ]
          .filter(Boolean)
          .join(" · "),
        candidates: candidates
          .filter((candidate) => candidate.electionId.equals(race._id))
          .map((candidate) => ({ id: candidate._id.toString(), name: candidate.characterName })),
      }))
      .filter((race) => race.candidates.length);
    return NextResponse.json({
      electionRaces,
      canRequestElectionPositions: !!(isChair || isViceChair),
      partyId,
      partyName: party.name,
      stateId: statePartyOrg.stateId,
      politicalStrength: statePartyOrg.politicalStrength || 0,
      treasury: statePartyOrg.treasury,
      nppActionPoints: availableAp,
      nppActionPointCap: apCap,
      nppActionPointRegen: nppActionPointRegen("state", apTier),
      actions,
      npps: options.nppsInState,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST /api/country/[code]/region/[id]/party/[partyId]/influence - Execute state-party NPP management actions.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id: stateId, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    // Party sequentialId is unique per country, so a foreign actor's party id can collide onto the same-id local party. Block cross-country actors (admins included).
    const crossCountry = crossCountryActionGuard(authResult.user.character, countryId);
    if (crossCountry) return crossCountry;

    const rateLimit = checkRateLimit(
      `party-influence:${authResult.user.userId}`,
      NPP_MANAGEMENT_LIMITS.maxRequests,
      NPP_MANAGEMENT_LIMITS.windowMs
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(
      request,
      z.union([partyInfluenceQueueSchema, partyInfluenceSchema])
    );
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const queue = "queue" in parsed.data ? parsed.data.queue : [parsed.data];
    const unsupported = queue.find(
      (item) =>
        !STATE_PARTY_MANAGEMENT_ACTIONS.includes(item.influenceType) &&
        item.influenceType !== "endorse_candidate" &&
        item.influenceType !== "oppose_candidate"
    );
    if (unsupported) {
      return errorResponse(
        400,
        `${INFLUENCE_ACTIONS[unsupported.influenceType].name} is not available in State NPP Management.`
      );
    }

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const results = [];
    for (const item of queue) {
      const result = await executeStatePartyInfluence({
        partyId,
        partyObjectId: party._id,
        countryId: party.countryId,
        stateId: stateId.toUpperCase(),
        nppId: new ObjectId(item.nppId),
        influenceType: item.influenceType,
        fundAmount: Math.max(0, Math.floor(item.fundAmount || 0)),
        actorCharacterId: authResult.user.character._id,
        context: item.context || {},
      });
      results.push({
        success: result.success && !result.error,
        outcome: result.error ? "error" : result.outcome,
        message: result.error || result.message,
      });
      if (result.error) break;
    }
    const result = results[0];

    const updatedStateParty = await statePartyOrgCollection(db).findOne({
      _id: `${stateId.toUpperCase()}_${partyId}`,
    });

    return NextResponse.json({
      success: result.success,
      outcome: result.outcome,
      message: result.message,
      ...("queue" in parsed.data ? { results } : {}),
      party: updatedStateParty
        ? {
            politicalStrength: updatedStateParty.politicalStrength || 0,
            treasury: updatedStateParty.treasury,
          }
        : null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
