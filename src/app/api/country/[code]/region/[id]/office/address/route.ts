import { NextResponse } from "next/server";
import { z } from "zod";
import { isTargetValidForCountry } from "@/lib/demographics/turnoutTargets";
import { requireHumanSessionWithCharacter, requireAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { getDb } from "@/lib/mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getOfficeHolderRow } from "@/lib/governorOffice/queries";
import { deliverAddress } from "@/lib/governorOffice/address/deliverAddress";
import {
  ADDRESS_COOLDOWN_TURNS,
  ADDRESS_EMPHASIS_MIN,
  ADDRESS_EMPHASIS_MAX,
  ADDRESS_TITLE_MIN_LENGTH,
  ADDRESS_TITLE_MAX_LENGTH,
  ADDRESS_BODY_MAX_LENGTH,
} from "@/lib/constants/governorOffice";
import type { GameState } from "@/lib/db/types/gameState";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governorAddressesCollection } from "@/lib/db/repositories/governorAddresses";
import type { Document } from "mongodb";

// POST /api/country/[code]/region/[id]/office/address — Deliver a State of the State address.
// Auth: requireHumanSessionWithCharacter; must be the office-holder.
// Errors: 400, 401, 403
export async function POST(
  request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }

    const auth = await requireHumanSessionWithCharacter(request);
    if (!auth.ok) return auth.response;

    const stateId = id.toUpperCase();
    const db = await getDb();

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

    // Target must be a bucket this country's electorate has. Valid set
    // depends on game preset, so checked here not in the schema. Otherwise
    // a stale bucket is accepted, charged, and applied to no voters.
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
    if (!adminOverride) {
      const holder = await getOfficeHolderRow(db, countryId, stateId, auth.user.character._id);
      if (!holder) return errorResponse(403, "Not the office-holder");
    }

    const result = await deliverAddress(db, {
      countryId,
      stateId,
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

// GET /api/country/[code]/region/[id]/office/address — cooldown + most recent.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ code: string; id: string }> }
) {
  try {
    const { code, id } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country");
    }
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;

    const stateId = id.toUpperCase();
    const db = await getDb();
    const recent = await governorAddressesCollection<Document>(db)
      .find({ countryId, stateId })
      .sort({ deliveredAtTurn: -1 })
      .limit(1)
      .toArray();
    const gameState = await gameStateCollection(db).findOne({ _id: "current" });
    const currentTurn = gameState?.currentTurn ?? 0;
    const last = recent[0] ?? null;
    return NextResponse.json({
      mostRecent: last,
      lastDeliveredAtTurn: last?.deliveredAtTurn ?? null,
      availableAtTurn: last ? last.deliveredAtTurn + ADDRESS_COOLDOWN_TURNS : currentTurn,
      currentTurn,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
