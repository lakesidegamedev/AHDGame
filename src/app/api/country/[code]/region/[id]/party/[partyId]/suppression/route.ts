import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { crossCountryActionGuard } from "@/lib/api/crossCountryGuard";
import { parseJsonBody } from "@/lib/api/validate";
import { suppressionBudgetSchema } from "@/lib/api/schemas/settings";
import { getPartyBudgetCollection } from "@/lib/db/collections";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import {
  findPartyBySequentialId,
  getPartyIdString,
  getStatePartyOrgDocumentId,
} from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  isPartyTreasuryNegative,
  resetPartyBudgetSpending,
  savePartyBudgetForScope,
} from "@/lib/partyBudgetGuards";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { isValidPartyTurnoutTarget } from "@/lib/demographics/partyTurnoutTargetResolver";
import { statesCollection } from "@/lib/db/repositories/states";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { adminLogsCollection } from "@/lib/db/repositories/adminLogs";
import type { Document } from "mongodb";

interface RouteParams {
  params: Promise<{ code: string; id: string; partyId: string }>;
}

// POST /api/country/[code]/region/[id]/party/[partyId]/suppression — Set the state voter suppression budget percentage and targeting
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

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const authUser = auth.user;

    // Party sequentialId is unique per country, so a foreign character's party id collides onto the same-id party in this country. Block cross-country actors (admins included).
    const crossCountry = crossCountryActionGuard(authUser.character, countryId);
    if (crossCountry) return crossCountry;

    const rateLimit = checkRateLimit(
      `api/country/[code]/region/[id]/party/[partyId]/suppression:${authUser.userId}`,
      60,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, suppressionBudgetSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const {
      suppressionBudgetPercent: percent,
      suppressionTargetCategory,
      suppressionTargetGroup,
    } = parsed.data;

    if (Boolean(suppressionTargetCategory) !== Boolean(suppressionTargetGroup)) {
      return errorResponse(400, "Target category and group must be provided together");
    }

    const db = await getDb();

    if (suppressionTargetCategory && suppressionTargetGroup) {
      const preset = await getGameStatePresetOrDefault(db);
      if (
        !isValidPartyTurnoutTarget(
          countryId,
          suppressionTargetCategory,
          suppressionTargetGroup,
          preset
        )
      ) {
        return errorResponse(400, "Select a demographic target available in this country");
      }
    }

    const state = await statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: { name: 1 } }
    );
    if (!state) {
      return errorResponse(404, "State not found");
    }

    const party = await findPartyBySequentialId(db, partyId, countryId);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const partyKey = getPartyIdString(party);
    const statePartyKey = getStatePartyOrgDocumentId(stateId, party);
    const stateParty = await statePartyOrgCollection(db).findOne({ _id: statePartyKey });

    // Authorization: admin, national chair, state chair, vice chair, or state treasurer
    const isAdmin = authUser.isAdmin;
    const isNationalChair = party.chairId?.equals(authUser.character._id);
    const isStateChair = stateParty?.chairId?.equals(authUser.character._id);
    const isStateViceChair = stateParty?.viceChairId?.equals(authUser.character._id);
    const isStateTreasurer = stateParty?.treasurerId?.equals(authUser.character._id);

    if (!isAdmin && !isNationalChair && !isStateChair && !isStateViceChair && !isStateTreasurer) {
      return errorResponse(
        403,
        "Only the state chair, vice chair, treasurer, national chair, or an admin can set the suppression budget"
      );
    }

    if (isPartyTreasuryNegative(stateParty?.treasury)) {
      await resetPartyBudgetSpending(db, {
        countryId,
        partyId: partyKey,
        scope: "state",
        stateId,
      });
      if (percent > 0) {
        return errorResponse(
          400,
          "Party spending is disabled while the state party treasury is negative. All party budgets were reset to 0%."
        );
      }
    }

    const now = new Date();
    const collection = await getPartyBudgetCollection();

    await savePartyBudgetForScope(
      collection,
      { countryId, partyId: partyKey, scope: "state", stateId },
      {
        suppressionBudgetPercent: percent,
        suppressionTargetCategory: suppressionTargetCategory ?? undefined,
        suppressionTargetGroup: suppressionTargetGroup ?? undefined,
      },
      now
    );

    await adminLogsCollection<Document>(db).insertOne({
      category: "system",
      action: "suppression_budget_changed",
      username: authUser.username,
      characterName: authUser.character.name,
      adminUsername: isAdmin ? authUser.username : undefined,
      details: `State suppression budget for ${state.name} ${party.name} set to ${percent}%${suppressionTargetGroup ? ` targeting ${suppressionTargetGroup}` : ""}`,
      createdAt: now,
    });

    return NextResponse.json({
      success: true,
      message: `Suppression budget set to ${percent}% of revenue`,
      suppressionBudgetPercent: percent,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
