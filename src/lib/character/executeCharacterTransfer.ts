import { NextResponse } from "next/server";
import { ObjectId, type Db } from "mongodb";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { isSameCountry } from "@/lib/api/sameCountry";
import { transferCharacterCampaignFunds } from "@/lib/character/campaignTransfer";
import {
  getNewCharacterTransferBarrier,
  NEW_CHARACTER_TRANSFER_BARRIER_TURNS,
} from "@/lib/character/rules/newCharacterTransferBarrier";
import { localCampaignBalance } from "@/lib/currency/campaignBalance";
import { MoneyFlowKeyConflictError, MoneyFlowTerminalError } from "@/lib/db/nonAtomicMoneyFlow";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { emitTx } from "@/lib/financialTxLog/emit";
import { logger } from "@/lib/observability/logger";
import { getGameTime } from "@/lib/time/gameTime";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";

export interface TransferSenderLike {
  _id: ObjectId;
  name: string;
  countryId?: string;
  createdTurn?: number;
  createdAt?: Date;
  funds?: number;
  currencyBalances?: { campaign?: number };
}

export interface ExecuteCharacterTransferInput {
  db: Db;
  senderUserId: string;
  sender: TransferSenderLike;
  senderCurrency: CurrencyCode;
  homeFxRate: number;
  forexEnabled: boolean;
  targetObjectId: ObjectId;
  transferAmount: number;
  idempotencyKey?: string;
  txSource?: string;
}

/**
 * Shared execution path for session and API-key character campaign fund transfers.
 */
export async function executeCharacterTransfer(
  input: ExecuteCharacterTransferInput
): Promise<NextResponse> {
  const {
    db,
    senderUserId,
    sender,
    senderCurrency,
    homeFxRate,
    forexEnabled,
    targetObjectId,
    transferAmount,
    idempotencyKey,
    txSource,
  } = input;

  // Input amount is denominated in the sender's local home currency (same unit
  // stored in currencyBalances.campaign). Transfers are same-country only.
  const transferAmountLocal = transferAmount;

  if (sender._id.equals(targetObjectId)) {
    return errorResponse(400, "You cannot transfer funds to yourself");
  }

  const target = await charactersCollection(db).findOne(
    { _id: targetObjectId },
    { projection: { _id: 1, name: 1, countryId: 1, userId: 1 } }
  );
  if (!target) {
    return errorResponse(404, "Target character not found");
  }

  if (target.userId && target.userId.toString() === senderUserId) {
    return errorResponse(400, "You cannot transfer funds between your own characters");
  }

  if (!isSameCountry(sender, target)) {
    return errorResponse(400, "You cannot transfer funds to politicians from other countries");
  }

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

  // Keyed idempotent legs make transfers exactly-once without a funds precheck,
  // so an interrupted transfer can reconcile on replay.
  const { duplicate: transferDuplicate } = await transferCharacterCampaignFunds(db, {
    senderId: sender._id,
    targetId: targetObjectId,
    amountLocal: transferAmountLocal,
    fundsField: campaignFundsField,
    idempotencyKey,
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

  if (!transferDuplicate) {
    try {
      const { awardAchievement, resolveUserIdFromCharacter } = await import("@/lib/achievements");
      const { checkFundsAchievements } = await import("@/lib/achievements/triggers");
      const senderUserOid = new ObjectId(senderUserId);
      await awardAchievement(senderUserOid, "donor", sender._id);
      const targetUserId = await resolveUserIdFromCharacter(targetObjectId);
      if (targetUserId) {
        await awardAchievement(targetUserId, "big_spender", targetObjectId);
        const updatedTarget = await charactersCollection(db).findOne(
          { _id: targetObjectId },
          { projection: { funds: 1, "currencyBalances.campaign": 1, countryId: 1 } }
        );
        if (updatedTarget) {
          const targetLocal = localCampaignBalance(updatedTarget, forexEnabled);
          const targetAnchor =
            forexEnabled && homeFxRate > 0 ? targetLocal / homeFxRate : targetLocal;
          await checkFundsAchievements(targetUserId, targetObjectId, targetAnchor);
        }
      }
      const newSenderBalanceLocal =
        localCampaignBalance(sender, forexEnabled) - transferAmountLocal;
      const newSenderBalanceAnchor = forexEnabled
        ? newSenderBalanceLocal / homeFxRate
        : newSenderBalanceLocal;
      await checkFundsAchievements(senderUserOid, sender._id, newSenderBalanceAnchor);
    } catch (e) {
      logger.error("character-transfer", "Achievement check failed", e);
    }

    const turn = gameTime.currentTurn;
    const now = new Date();
    const donorMeta = txSource ? { side: "donor", source: txSource } : { side: "donor" };
    const recipientMeta = txSource
      ? { side: "recipient", source: txSource }
      : { side: "recipient" };

    void emitTx(db, {
      type: "campaign_donation",
      turn,
      createdAt: now,
      subjectType: "character",
      subjectId: sender._id,
      subjectName: sender.name,
      amount: -transferAmount,
      currencyCode: senderCurrency,
      counterpartyType: "character",
      counterpartyId: target._id,
      counterpartyName: target.name,
      meta: donorMeta,
    });
    void emitTx(db, {
      type: "campaign_donation",
      turn,
      createdAt: now,
      subjectType: "character",
      subjectId: target._id,
      subjectName: target.name,
      amount: transferAmount,
      currencyCode: senderCurrency,
      counterpartyType: "character",
      counterpartyId: sender._id,
      counterpartyName: sender.name,
      meta: recipientMeta,
    });
  }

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
}

/**
 * Shared error mapper for character campaign fund transfer routes.
 */
export function handleCharacterTransferError(error: unknown): NextResponse {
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
