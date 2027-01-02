import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { taxRateSchema } from "@/lib/api/schemas/settings";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import {
  findPartyBySequentialId,
  findStatePartyOrgRow,
  getPartyIdString,
  getStatePartyOrgDocumentId,
} from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { statesCollection } from "@/lib/db/repositories/states";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import { resolveStatePartyLeadershipRoles } from "@/lib/parties/statePartyLeadershipAccess";
import type { Document } from "mongodb";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

// POST /api/country/[code]/region/[id]/party/[partyId]/tax — Set the state party tax rate on member fund generation
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id, partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const stateId = id;

    // Verify authentication
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/region/[id]/party/[partyId]/tax:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const authUser = auth.user;

    const parsed = await parseJsonBody(request, taxRateSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const rate = parsed.data.taxRate;

    const db = await getDb();

    // Verify state exists
    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: { _id: 1, name: 1 } }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }

    // Verify party exists
    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const partyKey = getPartyIdString(party);
    // An existing chapter can sit under an older key, so write to the row we found.
    const stateParty = await findStatePartyOrgRow(db, countryId, stateId, party);
    const statePartyKey = stateParty?._id ?? getStatePartyOrgDocumentId(stateId, party);

    // Check authorization: admin, national chair, or effective state chair/vice chair/treasurer
    // (on single-region RP `*_ALL` chapters, national vice chair/treasurer inherit).
    const isAdmin = authUser.isAdmin;
    const isNationalChair = party.chairId?.equals(authUser.character._id);
    const roles = await resolveStatePartyLeadershipRoles({
      db,
      countryId,
      stateId,
      party,
      stateParty,
      characterId: authUser.character._id,
    });

    if (
      !isAdmin &&
      !isNationalChair &&
      !roles.isChair &&
      !roles.isViceChair &&
      !roles.isTreasurer
    ) {
      return errorResponse(
        403,
        "Only the state chair, vice chair, treasurer, national chair, or an admin can set the tax rate"
      );
    }

    const now = new Date();

    // Update or create the state party org
    await statePartyOrgCollection(db).updateOne(
      { _id: statePartyKey },
      {
        $set: {
          stateTaxRate: rate,
          updatedAt: now,
        },
        $setOnInsert: {
          _id: statePartyKey,
          countryId,
          stateId,
          partyId: partyKey,
          organization: 0,
          chairId: null,
          viceChairId: null,
          treasurerId: null,
          treasury: 0,
          politicalStrength: 0,
          hasPresence: false,
          createdAt: now,
        },
      },
      { upsert: true }
    );

    // Log the action
    await adminLogsCollection<Document>(db).insertOne({
      category: "system",
      action: "tax_rate_changed",
      username: authUser.username,
      characterName: authUser.character.name,
      adminUsername: isAdmin ? authUser.username : undefined,
      details: `State tax rate for ${state.name} ${party.name} changed to ${rate}%`,
      createdAt: now,
    });

    return NextResponse.json({
      success: true,
      message: `State tax rate set to ${rate}%`,
      taxRate: rate,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
