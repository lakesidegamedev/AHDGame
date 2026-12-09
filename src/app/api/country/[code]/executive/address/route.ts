import { NextResponse } from "next/server";
import { z } from "zod";
import { isTargetValidForCountry } from "@/lib/demographics/turnoutTargets";
import { requireHumanSessionWithCharacter, requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { deliverAddress } from "@/lib/governorOffice/address/deliverAddress";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import {
  ADDRESS_COOLDOWN_TURNS,
  ADDRESS_EMPHASIS_MIN,
  ADDRESS_EMPHASIS_MAX,
  ADDRESS_TITLE_MIN_LENGTH,
  ADDRESS_TITLE_MAX_LENGTH,
  ADDRESS_BODY_MAX_LENGTH,
} from "@/lib/constants/governorOffice";
import type { GameState } from "@/lib/db/types/gameState";
import type { GovernorAddress } from "@/lib/db/types/governorAddress";
import type { GovernorOfficeState } from "@/lib/db/types/governorOfficeState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governorAddressesCollection } from "@/lib/db/repositories/governorAddresses";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";

/**
 * National (head-of-government) addresses — country leader's equivalent of
 * a Governor's State of the State. Operates on the same `governorAddresses`
 * collection with `stateId = getNationalStateId(countryId)`.
 */

// POST /api/country/[code]/executive/address — deliver a national address.
// Auth: requireHumanSessionWithCharacter; must be the sitting leader or admin.
// Errors: 400, 401, 403
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }

    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(
      request,
      z.object({
        title: z.string().min(ADDRESS_TITLE_MIN_LENGTH).max(ADDRESS_TITLE_MAX_LENGTH),
        body: z.string().max(ADDRESS_BODY_MAX_LENGTH).optional(),
        emphasizedCategories: z
          .array(z.string().min(1))
          .min(ADDRESS_EMPHASIS_MIN)
          .max(ADDRESS_EMPHASIS_MAX),
        targetDemographicGroupId: z.string().min(1).optional(),
        adminOverride: z.boolean().optional(),
      })
    );
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();

    // The target must be a bucket THIS country's electorate has. Validated
    // here, not in the schema, because the valid set depends on the preset.
    const targetId = parsed.data.targetDemographicGroupId;
    if (targetId) {
      const gs = await gameStateCollection<{ _id: string; preset?: string }>(db).findOne(
        { _id: "current" },
        { projection: { preset: 1 } }
      );
      if (!isTargetValidForCountry(targetId, countryId, gs?.preset ?? null)) {
        return errorResponse(400, "Unknown demographic target");
      }
    }
    const isAdmin = auth.user.isAdmin === true;
    const adminOverride = parsed.data.adminOverride === true && isAdmin;
    const leader = await isSittingLeader(db, countryId, auth.user.character._id);
    if (!leader && !adminOverride) {
      return errorResponse(403, "Only the sitting leader can deliver a national address");
    }

    const result = await deliverAddress(db, {
      countryId,
      stateId: getNationalStateId(countryId),
      character: auth.user.character,
      title: parsed.data.title,
      body: parsed.data.body,
      emphasizedCategories: parsed.data.emphasizedCategories,
      targetDemographicGroupId: parsed.data.targetDemographicGroupId,
      adminOverride,
    });
    return statusResponse(result.status, result.body);
  } catch (error) {
    return handleRouteError(error);
  }
}

// GET /api/country/[code]/executive/address — page-load payload for the
// Address tab. Returns most-recent address, cooldown, AP / NPI balances,
// balances. Targets come from the turnout-targets endpoint.
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const stateId = getNationalStateId(countryId);
    const characterId = auth.user.character?._id;
    const isAdmin = auth.user.isAdmin === true;
    const viewerIsLeader = characterId ? await isSittingLeader(db, countryId, characterId) : false;

    const [office, recentArr, gameStateDoc, charDoc] = await Promise.all([
      governorOfficeStateCollection(db).findOne({ countryId, stateId }),
      governorAddressesCollection(db)
        .find({ countryId, stateId })
        .sort({ deliveredAtTurn: -1 })
        .limit(1)
        .toArray(),
      gameStateCollection(db).findOne({ _id: "current" }),
      characterId
        ? charactersCollection(db).findOne(
            { _id: characterId },
            { projection: { nationalInfluence: 1 } }
          )
        : Promise.resolve(null),
    ]);

    const currentTurn = gameStateDoc?.currentTurn ?? 0;
    const last = recentArr[0] ?? null;
    const addressAvailableAtTurn = last
      ? last.deliveredAtTurn + ADDRESS_COOLDOWN_TURNS
      : currentTurn;

    const mostRecentAddress = last
      ? {
          deliveredAtTurn: last.deliveredAtTurn,
          deliveredByName: last.deliveredByName,
          title: last.title ?? null,
          body: last.body ?? null,
          emphasizedCategories: last.emphasizedCategories ?? [],
          targetDemographicGroupId: last.targetDemographicGroupId ?? null,
          approvalEffect: last.approvalEffect,
          agendaEffect: last.agendaEffect ?? null,
          demographicEffect: last.demographicEffect ?? null,
        }
      : null;

    return NextResponse.json({
      countryId,
      stateId,
      currentTurn,
      gubernatorialActions: office?.gubernatorialActions ?? 0,
      lastActionGrantedTurn: office?.lastActionGrantedTurn ?? 0,
      nationalInfluence: charDoc?.nationalInfluence ?? 0,
      viewerIsLeader,
      viewerIsAdmin: isAdmin,
      mostRecentAddress,
      addressAvailableAtTurn,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
