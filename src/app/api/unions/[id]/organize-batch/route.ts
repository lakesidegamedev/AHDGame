/**
 * POST /api/unions/[id]/organize-batch — run several rank-and-file organize
 * drives in one request (1-10). Each drive is the same command as the single
 * drive route, re-read against fresh character and union state; the batch stops
 * at the first refusal and reports how many drives landed.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { organizeUnion } from "@/lib/unions/commands/organizeUnion";
import { unionsCollection } from "@/lib/db/repositories/unions";

const bodySchema = z.object({ times: z.number().int().min(1).max(10) });

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rateLimit = checkRateLimit(
      `api/unions/[id]/organize-batch:${auth.user.userId}`,
      10,
      60_000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid union ID");
    const db = await getDb();
    const unionId = new ObjectId(id);
    const union = await unionsCollection(db).findOne({ _id: unionId });
    if (!union) return errorResponse(404, "Union not found");

    let completed = 0;
    let actionsSpent = 0;
    let strength = union.strength;
    let myStrength: number | undefined;
    let electionOpen = false;
    let refusal: { status: number; error: string } | null = null;
    for (let i = 0; i < parsed.data.times; i++) {
      const character = await getCharacterByUserId(db, auth.user.userId);
      const freshUnion = await unionsCollection(db).findOne({ _id: unionId });
      if (!character || !freshUnion) break;
      const result = await organizeUnion(db, character, freshUnion);
      if (!result.ok) {
        refusal = { status: result.status, error: result.error };
        break;
      }
      completed += 1;
      actionsSpent += result.actionsSpent;
      strength = result.strength;
      myStrength = result.myStrength;
      electionOpen = result.electionOpen;
    }
    if (completed === 0 && refusal) return errorResponse(refusal.status, refusal.error);
    return NextResponse.json({
      success: true,
      completed,
      actionsSpent,
      strength,
      myStrength,
      electionOpen,
      stoppedBy: refusal?.error ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
