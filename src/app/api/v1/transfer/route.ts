import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { requireUserApiKey } from "@/lib/api/userApiAuth";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { localCampaignBalance } from "@/lib/currency/campaignBalance";
import { getHomeCurrency, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import { getGameTime } from "@/lib/time/gameTime";
import { emitTx } from "@/lib/financialTxLog/emit";
import { transferCharacterCampaignFunds } from "@/lib/character/campaignTransfer";
import { MoneyFlowKeyConflictError, MoneyFlowTerminalError } from "@/lib/db/nonAtomicMoneyFlow";
import { isSameCountry } from "@/lib/api/sameCountry";
import {
  getNewCharacterTransferBarrier,
  NEW_CHARACTER_TRANSFER_BARRIER_TURNS,
} from "@/lib/character/rules/newCharacterTransferBarrier";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";

const apiTransferSchema = z.object({
  targetCharacterId: schemas.objectId,
  // `amount` is in the sender's local home currency (same unit as their balance).
  amount: z.coerce.number().int().min(1000, "Minimum transfer is 1,000"),
  // Optional client idempotency key: same key + same transfer replays the
  // stored outcome instead of moving money again (issue #1672).
  idempotencyKey: z.string().min(1).max(128).optional(),
});

// POST /api/v1/transfer — Transfer campaign funds from the API key owner's active character
// to another character. Auth: X-API-Key with "private" scope.
// Mirrors all restrictions from the session-based /api/characters/[id]/transfer.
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

    // Resolve the API key owner's active character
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

    const senderCurrency = getHomeCurrency(sender);
    const { rate: homeFxRate } = forexEnabled
      ? await loadCharacterFxRate(db, senderCurrency)
      : { rate: 1 };

    // `amount` is denominated in the sender's LOCAL home currency (¥, £, etc.) —
    // the same unit stored in `currencyBalances.campaign`. Transfers are always
    // same-country (asserted below), so sender and recipient share a currency and
    // no FX conversion is involved. (homeFxRate is retained only to express the
    // post-transfer balance in anchor units for the achievement check.)
    const transferAmountLocal = transferAmount;

    if (sender._id.equals(targetObjectId)) {
      return errorResponse(400, "You cannot transfer funds to yourself");
    }

    const target = await charactersCollection(db).findOne(
      { _id: targetObjectId },
      { projection: { _id: 1, name: 1, countryId: 1 } }
    );
    if (!target) {
      return errorResponse(404, "Target character not found");
    }

    if (!isSameCountry(sender, target)) {
      return errorResponse(400, "You cannot transfer funds to politicians from other countries");
    }

    // New characters cannot send money for their first 48 turns (anti-abuse).
    const gameTime = await getGameTime();
    const barrier = getNewCharacterTransferBarrier(
      sender,
      gameTime.currentTurn,
      gameTime.effectiveNow.getTime()
    );
    if (barrier.blocked) {
      return errorResponse(
        403,
        `New characters cannot send funds for their first ${NEW_CHARACTER_TRANSFER_BARRIER_TURNS} turns. You can send funds in ${barrier.remainingTurns} turn(s).`,
        { extra: { remainingTurns: barrier.remainingTurns } }
      );
    }

    const campaignFundsField = forexEnabled ? "currencyBalances.campaign" : "funds";

    // Exactly-once across every topology: keyed idempotent legs reconcile a
    // crash between debit and credit rather than destroying or duplicating
    // money. Do not precheck funds here: a replay after the first attempt
    // debited the sender but before it credited the target would be rejected.
    const { duplicate: transferDuplicate } = await transferCharacterCampaignFunds(db, {
      senderId: sender._id,
      targetId: targetObjectId,
      amountLocal: transferAmountLocal,
      fundsField: campaignFundsField,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    if (transferDuplicate) {
      const freshSender = await charactersCollection(db).findOne(
        { _id: sender._id },
        { projection: { funds: 1, "currencyBalances.campaign": 1 } }
      );
      if (freshSender) {
        Object.assign(sender, freshSender);
      }
    }

    // A replayed idempotency key moved no money, so it must not re-emit
    // ledger entries or re-award achievements.
    if (!transferDuplicate) {
      // Achievement checks
      try {
        const { awardAchievement, resolveUserIdFromCharacter } = await import("@/lib/achievements");
        const { checkFundsAchievements } = await import("@/lib/achievements/triggers");
        const senderUserId = new ObjectId(apiAuth.ownerUserId);
        await awardAchievement(senderUserId, "donor", sender._id);
        const targetUserId = await resolveUserIdFromCharacter(targetObjectId);
        if (targetUserId) {
          await awardAchievement(targetUserId, "big_spender", targetObjectId);
        }
        const newSenderBalanceLocal =
          localCampaignBalance(sender, forexEnabled) - transferAmountLocal;
        const newSenderBalanceAnchor = forexEnabled
          ? newSenderBalanceLocal / homeFxRate
          : newSenderBalanceLocal;
        await checkFundsAchievements(senderUserId, sender._id, newSenderBalanceAnchor);
      } catch (e) {
        console.error("Achievement check failed:", e);
      }

      const turn = gameTime.currentTurn;
      const now = new Date();
      const currency = senderCurrency;

      void emitTx(db, {
        type: "campaign_donation",
        turn,
        createdAt: now,
        subjectType: "character",
        subjectId: sender._id,
        subjectName: sender.name,
        amount: -transferAmount,
        currencyCode: currency,
        counterpartyType: "character",
        counterpartyId: target._id,
        counterpartyName: target.name,
        meta: { side: "donor", source: "api" },
      });
      void emitTx(db, {
        type: "campaign_donation",
        turn,
        createdAt: now,
        subjectType: "character",
        subjectId: target._id,
        subjectName: target.name,
        amount: transferAmount,
        currencyCode: currency,
        counterpartyType: "character",
        counterpartyId: sender._id,
        counterpartyName: sender.name,
        meta: { side: "recipient", source: "api" },
      });
    }

    // Response is in the sender's local home currency, matching the `amount` input.
    const senderRemainingFunds = transferDuplicate
      ? localCampaignBalance(sender, forexEnabled)
      : localCampaignBalance(sender, forexEnabled) - transferAmountLocal;

    return NextResponse.json({
      success: true,
      amount: transferAmount,
      currency: senderCurrency,
      senderRemainingFunds,
      targetName: target.name,
      duplicate: transferDuplicate,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_FUNDS") {
      return errorResponse(400, "Insufficient funds");
    }
    if (error instanceof Error && error.message === "TARGET_NOT_FOUND") {
      return errorResponse(404, "Target character not found");
    }
    if (error instanceof MoneyFlowTerminalError || error instanceof MoneyFlowKeyConflictError) {
      return errorResponse(409, error.message);
    }
    return handleRouteError(error);
  }
}
