import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseObjectId } from "@/lib/utils/objectId";
import { parseJsonBody } from "@/lib/api/validate";
import { characterTransferSchema } from "@/lib/api/schemas/settings";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getHomeCurrency, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import {
  executeCharacterTransfer,
  handleCharacterTransferError,
} from "@/lib/character/executeCharacterTransfer";

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/characters/[id]/transfer - Transfers campaign funds from the authenticated character to another character
// Auth: requireBasicAuth
// Errors: 400, 401, 404, 429
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const user = auth.user;

    const rateLimit = checkRateLimit(`api/characters/[id]/transfer:${user.userId}`, 20, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, characterTransferSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { id: targetId } = await params;
    const targetObjectId = parseObjectId(targetId);
    if (!targetObjectId) {
      return errorResponse(400, "Invalid character id");
    }

    const db = await getDb();
    const [transferGuard, forexEnabled, preset] = await Promise.all([
      requirePlayerTransfersEnabled(db),
      isForexEnabled(),
      getGameStatePreset(db),
    ]);
    if (transferGuard) return transferGuard;

    const sender = await getCharacterByUserId(db, user.userId);
    if (!sender) {
      return errorResponse(400, "You need a character to transfer funds");
    }

    const senderCurrency = getHomeCurrency(sender, preset);
    const { rate: homeFxRate } = forexEnabled
      ? await loadCharacterFxRate(db, senderCurrency)
      : { rate: 1 };

    return await executeCharacterTransfer({
      db,
      senderUserId: user.userId,
      sender,
      senderCurrency,
      homeFxRate,
      forexEnabled,
      targetObjectId,
      transferAmount: parsed.data.amount,
      idempotencyKey: parsed.data.idempotencyKey,
    });
  } catch (error) {
    return handleCharacterTransferError(error);
  }
}
