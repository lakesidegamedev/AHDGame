/**
 * GET  /api/corporations/[id]/subsidiary/minority-buyout  quote statutory buyout cost
 * POST /api/corporations/[id]/subsidiary/minority-buyout  execute 100% minority squeeze-out
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import {
  executeSubsidiaryMinorityBuyout,
  quoteSubsidiaryMinorityBuyout,
} from "@/lib/corporations/subsidiaries/commands/minorityBuyout";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const db = await getDb();
    const { id } = await params;
    const subResolved = await resolveCorporation(db, id);
    if (!subResolved.ok) return subResolved.response;

    const result = await quoteSubsidiaryMinorityBuyout(db, {
      sub: subResolved.corporation,
      callerUserId: new ObjectId(auth.user.userId),
      callerCharacterId: auth.user.activeCharacterId,
    });
    if (!result.ok) return errorResponse(result.status, result.error);
    return NextResponse.json({ ok: true, quote: result.quote });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(`subsidiary-minority-buyout:${auth.user.userId}`, 5, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (txDb) => {
      const turnGuard = await rejectDuringTurn(txDb);
      if (turnGuard) return turnGuard;

      const corpGuard = await requireCorporationActionsEnabled(txDb);
      if (corpGuard) return corpGuard;

      const { id } = await params;
      const subResolved = await resolveCorporation(txDb, id);
      if (!subResolved.ok) return subResolved.response;

      const turn = await getCurrentTurn(txDb);
      const result = await executeSubsidiaryMinorityBuyout(txDb, {
        sub: subResolved.corporation,
        callerUserId: new ObjectId(auth.user.userId),
        callerCharacterId: auth.user.activeCharacterId,
        turn,
        now: new Date(),
      });
      if (!result.ok) return errorResponse(result.status, result.error);
      return NextResponse.json(result);
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
