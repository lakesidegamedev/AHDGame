import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getDb } from "@/lib/mongodb";
import {
  applyNppDirectAction,
  DirectActionBalanceConflictError,
} from "@/lib/npps/commands/directAction";
import { getNppDirectActionView } from "@/lib/npps/queries/directAction";
import { fulfillNppDeal, getNppDealsView, proposeNppDeal } from "@/lib/npps/commands/deals";

const directActionSchema = z.object({
  action: z.enum([
    "request_endorsement",
    "private_meeting",
    "boost_favorability",
    "boost_influence",
    "reduce_favorability",
    "reduce_influence",
  ]),
  candidacyId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
});

const proposeDealSchema = z.object({
  action: z.literal("propose_deal"),
  askKind: z.enum(["bill_vote", "endorsement", "primary_withdraw"]),
  askTargetId: z.string().min(1).max(64),
  askDirection: z.enum(["for", "against"]).optional(),
  offerKind: z.enum([
    "future_bill_support",
    "regional_support",
    "sector_policy",
    "cabinet_consideration",
  ]),
  offerLabel: z.string().min(3).max(120),
});

const fulfillDealSchema = z.object({
  action: z.literal("fulfill_deal"),
});

const bodySchema = z.union([directActionSchema, proposeDealSchema, fulfillDealSchema]);

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/npps/[id]/direct-action - Execute the shared player-to-NPP direct-action workflow.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 404, 409, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid NPP ID");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/npps/[id]/direct-action:${auth.user.userId}`, 60, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const db = await getDb();
    const nppObjectId = new ObjectId(id);

    if (parsed.data.action === "fulfill_deal") {
      const result = await fulfillNppDeal(db, {
        characterId: auth.user.character._id,
        nppId: nppObjectId,
      });
      if ("error" in result && result.error !== undefined) {
        return errorResponse(result.status, result.error);
      }
      return NextResponse.json(result);
    }

    if (parsed.data.action === "propose_deal") {
      const result = await proposeNppDeal(db, {
        characterId: auth.user.character._id,
        nppId: nppObjectId,
        askKind: parsed.data.askKind,
        askTargetId: parsed.data.askTargetId,
        askDirection: parsed.data.askDirection,
        offerKind: parsed.data.offerKind,
        offerLabel: parsed.data.offerLabel,
      });
      if ("error" in result && result.error !== undefined) {
        return errorResponse(result.status, result.error);
      }
      return NextResponse.json(result);
    }

    const result = await applyNppDirectAction(db, {
      nppId: nppObjectId,
      characterId: auth.user.character._id,
      actorParty: auth.user.character.party,
      action: parsed.data.action,
      candidacyId: parsed.data.candidacyId,
    });

    if (result.error !== undefined) {
      return errorResponse(result.status, result.error, {
        extra: { ...(result.failure ? { failure: result.failure } : {}) },
      });
    }

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof DirectActionBalanceConflictError) {
      return errorResponse(409, error.message);
    }
    return handleRouteError(error);
  }
}

// GET /api/npps/[id]/direct-action - Return the shared NPP interaction menu or deals view.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 404
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid NPP ID");
    }

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const nppObjectId = new ObjectId(id);
    const viewParam = new URL(request.url).searchParams.get("view");
    if (viewParam === "deals") {
      const result = await getNppDealsView(db, {
        characterId: auth.user.character._id,
        nppId: nppObjectId,
      });
      if ("error" in result && result.error !== undefined) {
        return errorResponse(result.status, result.error);
      }
      return NextResponse.json(result, {
        headers: { "Cache-Control": "no-store" },
      });
    }

    const result = await getNppDirectActionView(db, {
      characterId: auth.user.character._id,
      nppId: nppObjectId,
    });
    if (result.error !== undefined) {
      return errorResponse(result.status, result.error);
    }

    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
