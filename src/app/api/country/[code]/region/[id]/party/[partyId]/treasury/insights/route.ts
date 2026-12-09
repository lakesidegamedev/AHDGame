import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { findPartyBySequentialId, getStatePartyOrgDocumentId } from "@/lib/db/partyLookup";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { buildStateTreasuryInsights } from "@/lib/treasury/partyTreasuryInsights";
import { statesCollection } from "@/lib/db/repositories/states";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

// GET /api/country/[code]/region/[id]/party/[partyId]/treasury/insights â€” Leadership-only override history for a state party treasury
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string; id: string; partyId: string }> }
) {
  try {
    const { code, id, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const state = await statesCollection(db).findOne(
      { _id: id, countryId },
      { projection: { _id: 1, name: 1 } }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }

    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const stateParty = await statePartyOrgCollection(db).findOne({
      _id: getStatePartyOrgDocumentId(id, party),
    });
    if (!stateParty) {
      return errorResponse(404, "State party not found");
    }

    const actorId = auth.user.character._id;
    const isAdmin = auth.user.isAdmin;
    const isNationalChair = party.chairId?.equals(actorId);
    const isStateChair = stateParty.chairId?.equals(actorId);
    const isStateViceChair = stateParty.viceChairId?.equals(actorId);
    const isStateTreasurer = stateParty.treasurerId?.equals(actorId);
    if (!isAdmin && !isNationalChair && !isStateChair && !isStateViceChair && !isStateTreasurer) {
      return errorResponse(403, "Only party leadership can view treasury insights");
    }

    const insights = await buildStateTreasuryInsights(db, party.name, state.name);
    return NextResponse.json(insights);
  } catch (error) {
    return handleRouteError(error);
  }
}
