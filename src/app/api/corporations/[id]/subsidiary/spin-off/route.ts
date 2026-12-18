import { proposeSubsidiarySectorTransfer } from "@/lib/corporations/subsidiaries/commands/transferToSubsidiary";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { handleRouteError, errorResponse, isDuplicateKeyError } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { isOperatingSectorType } from "@/lib/constants/corporations";
import { spinOff } from "@/lib/corporations/subsidiaries/commands/spinOff";

const bodySchema = z.object({
  destinationCorporationId: schemas.objectId.optional(),
  sectorType: z.string(),
  sectorTypes: z.array(z.string()).min(1).optional(),
  sectorIds: z.array(schemas.objectId).min(1).optional(),
  name: z.string().max(80).optional(),
  tickerSymbol: z.string().max(5).optional(),
  appointedCeoType: z.enum(["character", "npp"]),
  appointedCeoCharacterId: schemas.objectId.optional(),
  forcedNppId: schemas.objectId.optional(),
  startingCashLocal: z.number().finite().min(0).optional(),
  transferTechNodeIds: z.array(z.string().min(1)).max(500).optional(),
  techTransferPremiumLocal: z.number().finite().min(0).optional(),
});

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/subsidiary/spin-off
 * Parent CEO spins off one of the parent's sector types into a new, wholly
 * parent-owned private corporation. Feature-gated.
 */
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rl = checkRateLimit(`subsidiary-spin-off:${auth.user.userId}`, 5, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      const corpGuard = await requireCorporationActionsEnabled(db);
      if (corpGuard) return corpGuard;

      const parsed = await parseJsonBody(request, bodySchema);
      if (!parsed.success) return errorResponse(parsed.status, parsed.error);

      if (
        !isOperatingSectorType(parsed.data.sectorType) ||
        (parsed.data.sectorTypes && !parsed.data.sectorTypes.every(isOperatingSectorType))
      ) {
        return errorResponse(400, "Invalid sector type.");
      }

      if (!parsed.data.destinationCorporationId && !parsed.data.name?.trim())
        return errorResponse(400, "A corporation name is required.");
      const { id } = await params;
      const parentResolved = await resolveCorporation(db, id);
      if (!parentResolved.ok) return parentResolved.response;

      const turn = await getCurrentTurn(db);
      if (parsed.data.destinationCorporationId) {
        const result = await proposeSubsidiarySectorTransfer(db, {
          parent: parentResolved.corporation,
          targetId: new ObjectId(parsed.data.destinationCorporationId),
          actor: { userId: auth.user.userId, activeCharacterId: auth.user.activeCharacterId },
          selection: {
            sectorType: parsed.data.sectorType,
            sectorTypes: parsed.data.sectorTypes?.filter(isOperatingSectorType),
            sectorIds: parsed.data.sectorIds,
          },
          turn,
          now: new Date(),
        });
        if (!result.ok) return errorResponse(result.status, result.error);
        return NextResponse.json({
          success: true,
          newCorporationId: result.corporationId,
          pending: result.pending,
        });
      }
      const result = await spinOff(db, {
        parent: parentResolved.corporation,
        callerUserId: new ObjectId(auth.user.userId),
        callerCharacterId: auth.user.activeCharacterId,
        sectorType: parsed.data.sectorType,
        sectorTypes: parsed.data.sectorTypes?.filter(isOperatingSectorType),
        sectorIds: parsed.data.sectorIds,
        name: parsed.data.name ?? "",
        tickerSymbol: parsed.data.tickerSymbol,
        appointedCeoType: parsed.data.appointedCeoType,
        appointedCeoCharacterId: parsed.data.appointedCeoCharacterId
          ? new ObjectId(parsed.data.appointedCeoCharacterId)
          : undefined,
        forcedNppId: parsed.data.forcedNppId,
        startingCashLocal: parsed.data.startingCashLocal,
        transferTechNodeIds: parsed.data.transferTechNodeIds,
        techTransferPremiumLocal: parsed.data.techTransferPremiumLocal,
        turn,
        now: new Date(),
      });
      if (!result.ok) return errorResponse(result.status, result.error);

      return NextResponse.json({ success: true, newCorporationId: result.newCorporationId });
    });
  } catch (error) {
    if (
      isDuplicateKeyError(error) &&
      error instanceof Error &&
      error.message.includes("tickerSymbol")
    ) {
      return errorResponse(409, "That ticker symbol is already in use. Please choose another.");
    }
    return handleRouteError(error);
  }
}
