import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { rejectDuringTurn } from "@/lib/api/rejectDuringTurn";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { formalizeSubsidiary } from "@/lib/corporations/subsidiaries/commands/formalizeSubsidiary";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const bodySchema = z.object({ parentCorporationId: schemas.objectId });

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/subsidiary/formalize
 * Formalize the corp at `[id]` (target) as a managed subsidiary of the corp in
 * `parentCorporationId`. Auth: parent CEO. Feature-gated.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(`subsidiary-formalize:${auth.user.userId}`, 10, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const db = await getDb();
    const turnBlocked = await rejectDuringTurn(db);
    if (turnBlocked) return turnBlocked;

    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const { id } = await params;

    return await withAtomicEconomicCommand(db, async (txDb) => {
      const targetResolved = await resolveCorporation(txDb, id);
      if (!targetResolved.ok) return targetResolved.response;

      const parent = await corporationsCollection(txDb).findOne(
        { _id: new ObjectId(parsed.data.parentCorporationId) },
        {
          projection: {
            _id: 1,
            userId: 1,
            ceoId: 1,
            ceoType: 1,
            ceoVacant: 1,
            caretakerCeo: 1,
            countryOwnerId: 1,
            subsidiaryFormalizedAtTurn: 1,
            countryId: 1,
            shareholders: 1,
            totalShares: 1,
            superShareMultiplier: 1,
            publicFloat: 1,
            pendingShareIssuance: 1,
            pendingIpoShares: 1,
          },
        }
      );
      if (!parent) return errorResponse(404, "Parent corporation not found.");

      const turn = await getCurrentTurn(txDb).catch(() => 0);
      const result = await formalizeSubsidiary(txDb, {
        parent,
        target: targetResolved.corporation,
        callerUserId: new ObjectId(auth.user.userId),
        callerCharacterId: auth.user.activeCharacterId,
        turn,
        now: new Date(),
      });
      if (!result.ok) return errorResponse(result.status, result.error);

      return NextResponse.json({
        success: true,
        subsidiaryFormalizedAtTurn: result.subsidiaryFormalizedAtTurn,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
