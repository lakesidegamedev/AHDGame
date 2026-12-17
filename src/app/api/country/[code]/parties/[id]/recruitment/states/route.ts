// src/app/api/parties/[id]/recruitment/states/route.ts
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { calculateRecruitmentSlots } from "@/lib/npp/recruitment";
import { getPartyFrontier, isInFrontier } from "@/lib/parties/partyFrontier";
import {
  NPP_RECRUITMENT_AP_COST,
  nppActionPointCap,
  nppActionPointRegen,
  nppRecruitmentFundCost,
  nppTreasuryCurrency,
} from "@/lib/npp/actionPoints";
import { resolvePartyTier } from "@/lib/parties/partyTier";
import type { NPP } from "@/lib/db/types/npp";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getPartyNppCapacity, partyNppCapacityError } from "@/lib/npp/partyCapacity";
import { activePartyNppFilter } from "@/lib/npp/recruitmentScope";
import { statesCollection } from "@/lib/db/repositories/states";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

// GET /api/country/[code]/parties/[id]/recruitment/states — Return eligible states with NPP slot and cost info for recruitment
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404
/**
 * GET /api/parties/[id]/recruitment/states
 * Returns eligible states with slot/cost info for recruitment.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    const auth = authResult.user;

    const db = await getDb();
    const party = await findPartyBySequentialId(db, id, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const partyIdStr = String(party.sequentialId);
    const charId = auth.character._id.toString();
    const isChair = party.chairId?.toString() === charId;
    const isViceChair = party.viceChairId?.toString() === charId;

    if (!isChair && !isViceChair && !auth.isAdmin) {
      return errorResponse(403, "Not authorized");
    }

    // Get all states in country
    const states = await statesCollection(db)
      .find({ countryId: countryId })
      .project<State>({ _id: 1, name: 1 })
      .toArray();

    // Get state party org for this party
    const statePartyOrgs = await statePartyOrgCollection(db)
      .find({ partyId: partyIdStr, countryId: countryId })
      .toArray();
    const orgByState = new Map(statePartyOrgs.map((o) => [o.stateId, o]));

    // Count NPPs per state
    const nppAgg = await nppsCollection(db)
      .aggregate<{ _id: string; count: number }>([
        { $match: activePartyNppFilter(countryId, partyIdStr) },
        { $group: { _id: "$homeState", count: { $sum: 1 } } },
      ])
      .toArray();
    const nppByState = new Map(nppAgg.map((a) => [a._id, a.count]));

    // Total party NPPs
    const partyNPPCount = nppAgg.reduce((sum, a) => sum + a.count, 0);
    const partyNppCapacity = await getPartyNppCapacity(db, countryId, partyIdStr);
    const capacityError = partyNppCapacityError(partyNppCapacity, partyNPPCount);

    // NPP Recruitment spends a flat 5 Action Points from the national pool plus
    // a per-currency treasury cost.
    const apTier = resolvePartyTier(party);
    const recruitCost = NPP_RECRUITMENT_AP_COST;
    const recruitFund = nppRecruitmentFundCost(nppTreasuryCurrency(countryId));
    const partyActionPoints = party.nppActionPoints ?? nppActionPointCap("national", apTier);
    const partyTreasury = party.treasury ?? 0;

    // Informational flag only: national leadership can recruit in states that
    // already have a Chair or Vice Chair, so do not filter them out.
    const statesWithLeadership = new Set(
      statePartyOrgs.filter((o) => o.chairId || o.viceChairId).map((o) => o.stateId)
    );

    // Growth frontier: reuse the already-loaded region list as `regionIds` so
    // this does not re-read `states`. Reported per row so the picker can grey
    // out unreachable regions instead of failing the player on submit.
    const { presence, frontier } = await getPartyFrontier(
      db,
      countryId,
      partyIdStr,
      states.map((s) => s._id)
    );

    const result = states.map((state) => {
      const org = orgByState.get(state._id);
      const stateOrg = org?.organization ?? 0;
      const currentNPPs = nppByState.get(state._id) ?? 0;
      const maxSlots = calculateRecruitmentSlots(stateOrg);
      const availableSlots = Math.max(0, maxSlots - currentNPPs);
      const inFrontier = isInFrontier(presence, frontier, state._id);

      const hasStateLeadership = statesWithLeadership.has(state._id);
      const canRecruit =
        inFrontier &&
        !capacityError &&
        availableSlots > 0 &&
        partyActionPoints >= recruitCost &&
        partyTreasury >= recruitFund;

      return {
        stateId: state._id,
        stateName: state.name,
        stateOrg,
        currentNPPs,
        maxSlots,
        availableSlots,
        actionCost: recruitCost,
        inFrontier,
        canRecruit,
        hasStateLeadership,
      };
    });

    return NextResponse.json({
      states: result,
      nppActionPoints: partyActionPoints,
      nppActionPointCap: nppActionPointCap("national", apTier),
      nppActionPointRegen: nppActionPointRegen("national", apTier),
      recruitFundCost: recruitFund,
      partyTreasury,
      partyNPPCount,
      partyNPPMax: partyNppCapacity.maxNpps,
      activeMemberCount: partyNppCapacity.activeMemberCount,
      availablePartyNppSlots: Math.max(0, partyNppCapacity.maxNpps - partyNPPCount),
      blockedReason: capacityError,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
