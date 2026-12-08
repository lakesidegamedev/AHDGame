import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseObjectId } from "@/lib/utils/objectId";
import { parseJsonBody } from "@/lib/api/validate";
import { characterTransferSchema } from "@/lib/api/schemas/settings";
import { getCharacterByUserId } from "@/lib/db/characterLookup";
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

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST /api/characters/[id]/transfer — Transfers campaign funds from the authenticated character to another character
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
    const transferAmount = parsed.data.amount;
    const { id: targetId } = await params;

    const targetObjectId = parseObjectId(targetId);
    if (!targetObjectId) {
      return errorResponse(400, "Invalid character id");
    }

    const db = await getDb();
    const [transferGuard, forexEnabled] = await Promise.all([
      requirePlayerTransfersEnabled(db),
      isForexEnabled(),
    ]);
    if (transferGuard) return transferGuard;

    const sender = await getCharacterByUserId(db, user.userId);
    if (!sender) {
      return errorResponse(400, "You need a character to transfer funds");
    }

    const senderCurrency = getHomeCurrency(sender);
    const { rate: homeFxRate } = forexEnabled
      ? await loadCharacterFxRate(db, senderCurrency)
      : { rate: 1 };
    // `amount` is denominated in the sender's LOCAL home currency (¥, £, etc.) —
    // the same unit stored in `currencyBalances.campaign`. Transfers are always
    // same-country (assertion below), so sender and recipient share a currency and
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

    // Keyed idempotent legs make transfer exactly-once: a crash between
    // debit and credit reconciles on replay instead of duplicating or losing
    // money. Skip a funds precheck here, since it would reject a replay whose
    // debit already landed.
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
    // ledger entries or re-award achievements. Balances below are read from
    // the refreshed sender instead of derived by subtraction.
    if (!transferDuplicate) {
      try {
        const { awardAchievement, resolveUserIdFromCharacter } = await import("@/lib/achievements");
        const { checkFundsAchievements } = await import("@/lib/achievements/triggers");
        const senderUserId = new ObjectId(user.userId);
        await awardAchievement(senderUserId, "donor", sender._id);
        // Target character's userId must be resolved from the character doc
        const targetUserId = await resolveUserIdFromCharacter(targetObjectId);
        if (targetUserId) {
          await awardAchievement(targetUserId, "big_spender", targetObjectId);
        }
        // Achievement system uses anchor units. Derive from the in-memory sender
        // (pre-debit) by subtracting the transfer; convert to anchor at the
        // boundary so the helper stays unit-explicit.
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

      // Both legs use `campaign_donation` (matches the `party_transfer` two-leg
      // pattern: same type, opposite signs). Pre-fix this emitted the legacy
      // mixed-source fund_debit/fund_credit pair, which made campaign donations
      // indistinguishable from office_income / fundraise_credit in the ledger.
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
        meta: { side: "donor" },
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
        meta: { side: "recipient" },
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
