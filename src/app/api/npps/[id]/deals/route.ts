import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getDb } from "@/lib/mongodb";
import { fulfillNppDeal, getNppDealsView, proposeNppDeal } from "@/lib/npps/commands/deals";

const proposeSchema = z.object({
  mode: z.literal("propose"),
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

const fulfillSchema = z.object({
  mode: z.literal("fulfill"),
});

const postBodySchema = z.union([proposeSchema, fulfillSchema]);

interface RouteParams {
  params: Promise<{ id: string }>;
}

// GET /api/npps/[id]/deals - Read active political deal and player reliability for this NPP.
// Auth: requireAuthWithCharacter
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid NPP ID");

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const result = await getNppDealsView(db, {
      characterId: auth.user.character._id,
      nppId: new ObjectId(id),
    });
    if ("error" in result && result.error !== undefined) {
      return errorResponse(result.status, result.error);
    }
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST /api/npps/[id]/deals - Propose or fulfill a reciprocal political deal with an NPP.
// Auth: requireAuthWithCharacter
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid NPP ID");

    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`api/npps/[id]/deals:${auth.user.userId}`, 30, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, postBodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const nppId = new ObjectId(id);

    if (parsed.data.mode === "fulfill") {
      const result = await fulfillNppDeal(db, {
        characterId: auth.user.character._id,
        nppId,
      });
      if ("error" in result && result.error !== undefined) {
        return errorResponse(result.status, result.error);
      }
      return NextResponse.json(result);
    }

    const result = await proposeNppDeal(db, {
      characterId: auth.user.character._id,
      nppId,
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
  } catch (error) {
    return handleRouteError(error);
  }
}
