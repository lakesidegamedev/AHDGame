/**
 * POST /api/corporations/[id]/antitrust-case/comply
 *
 * Allows a corporation's CEO to respond directly to a standing antitrust
 * divestiture order (`pendingDivestiture`) by listing excess plants for sale,
 * abandoning excess plants, or spinning them off into an independent local
 * corporation with a 20% local government stake.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import {
  antitrustComplySchema,
  complyWithAntitrustOrder,
} from "@/lib/corporations/commands/antitrustComply";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: Request, { params }: RouteParams): Promise<NextResponse> {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const rateLimit = checkRateLimit(
      `api/corporations/[id]/antitrust-case/comply:${auth.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const db = await getDb();
    const resolved = await resolveCorporation(db, (await params).id);
    if (!resolved.ok) return resolved.response;

    const parsed = await parseJsonBody(request, antitrustComplySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const turn = await getCurrentTurn(db);
    const result = await complyWithAntitrustOrder(
      db,
      resolved.corporation,
      new ObjectId(auth.user.userId),
      auth.user.activeCharacterId,
      parsed.data.mode,
      turn,
      new Date()
    );
    if (!result.ok) return errorResponse(result.status, result.error);
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
