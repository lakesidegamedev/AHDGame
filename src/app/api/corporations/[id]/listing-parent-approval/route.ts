import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getGameState } from "@/lib/gameState";
import { setListingParentApproval } from "@/lib/corporations/commands/capitalOperations/setListingParentApproval";

const bodySchema = z.object({ approved: z.boolean() });

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/listing-parent-approval
 * The controlling parent corporation's CEO approves or withdraws approval for a
 * private company's public listing. Only valid while the parent is the sole
 * non-CEO shareholder. Feature-gated.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(`listing-parent-approval:${auth.user.userId}`, 10, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { id } = await params;
    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;

    const gameState = await getGameState();
    const turn = gameState?.currentTurn ?? 0;
    const result = await setListingParentApproval({
      db,
      sub: resolved.corporation,
      callerUserId: new ObjectId(auth.user.userId),
      callerCharacterId: auth.user.activeCharacterId,
      approved: parsed.data.approved,
      turn,
      now: new Date(),
    });
    if (!result.ok) return errorResponse(result.status, result.error);

    return NextResponse.json({ success: true, approved: result.approved });
  } catch (error) {
    return handleRouteError(error);
  }
}
