import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { requireUserApiKey } from "@/lib/api/userApiAuth";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getHomeCurrency, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import {
  executeCharacterTransfer,
  handleCharacterTransferError,
} from "@/lib/character/executeCharacterTransfer";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";

const apiTransferSchema = z.object({
  targetCharacterId: schemas.objectId,
  amount: z.coerce.number().int().min(1000, "Minimum transfer is 1,000"),
  idempotencyKey: z.string().min(1).max(128).optional(),
});

// POST /api/v1/transfer - Transfer campaign funds from the API key owner's active character
// Auth: X-API-Key with "private" scope.
export async function POST(request: Request) {
  try {
    const apiAuth = await requireUserApiKey(request, "private");
    if (!apiAuth.ok) {
      const status =
        apiAuth.reason === "missing"
          ? 401
          : apiAuth.reason === "invalid"
            ? 401
            : apiAuth.reason === "insufficient_scope"
              ? 403
              : 401;
      return errorResponse(status, `API key ${apiAuth.reason.replace("_", " ")}`);
    }

    const rateLimit = checkRateLimit(`api/v1/transfer:${apiAuth.ownerUserId}`, 20, 60000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, apiTransferSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { targetCharacterId: targetIdStr, amount: transferAmount } = parsed.data;
    const targetObjectId = new ObjectId(targetIdStr);

    const db = await getDb();
    const [transferGuard, forexEnabled] = await Promise.all([
      requirePlayerTransfersEnabled(db),
      isForexEnabled(),
    ]);
    if (transferGuard) return transferGuard;

    const userDoc = await usersCollection<Document>(db).findOne({
      _id: new ObjectId(apiAuth.ownerUserId),
    });
    if (!userDoc) {
      return errorResponse(404, "User not found");
    }

    const characterQuery = userDoc.activeCharacterId
      ? { _id: userDoc.activeCharacterId, userId: new ObjectId(apiAuth.ownerUserId) }
      : { userId: new ObjectId(apiAuth.ownerUserId) };
    const sender = await charactersCollection(db).findOne(characterQuery, {
      projection: {
        _id: 1,
        name: 1,
        countryId: 1,
        createdTurn: 1,
        createdAt: 1,
        funds: 1,
        "currencyBalances.campaign": 1,
      },
    });
    if (!sender) {
      return errorResponse(400, "You need a character to transfer funds");
    }

    const worldPreset = await getGameStatePresetOrDefault(db);
    const senderCurrency = getHomeCurrency(sender, worldPreset);
    const { rate: homeFxRate } = forexEnabled
      ? await loadCharacterFxRate(db, senderCurrency)
      : { rate: 1 };

    return await executeCharacterTransfer({
      db,
      senderUserId: apiAuth.ownerUserId,
      sender,
      senderCurrency,
      homeFxRate,
      forexEnabled,
      targetObjectId,
      transferAmount,
      idempotencyKey: parsed.data.idempotencyKey,
      txSource: "api",
    });
  } catch (error) {
    return handleCharacterTransferError(error);
  }
}
