/**
 * Lifecycle commands for in-progress subsidiary group mergers:
 * - cancelGroupMerge: aborts an active merge, clears margin penalties, and refunds
 *   unspent future financial-services advisory turns back to the parent (keeping the
 *   20% regulatory filing fee, elapsed advisory turns, and any settled buyout intact).
 * - expediteGroupMerge: accelerates an active merge down to the 12-turn floor by
 *   charging the convex incremental financial-services surcharge and repacking
 *   remaining advisory spend over the shortened window.
 */
import { ObjectId, type Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { withSessionDb } from "@/lib/db/sessionDb";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import {
  atomicallyDebitCorpLiquidCapital,
  creditCorpLiquidCapital,
  refundCorpLiquidCapital,
} from "@/lib/financialTxLog/atomicCashGuard";
import { emitTx } from "@/lib/financialTxLog/emit";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import { isEligibleAsSubsidiaryParent } from "../helpers";
import {
  GROUP_TRANSFER_COOLDOWN_TURNS,
  computeAdvisoryCancellation,
  groupMergeBaseTurns,
  quoteGroupMergeExpedite,
} from "../rules/restructuring";

type Actor = { userId: string; activeCharacterId?: string | null };

export interface CancelGroupMergeInput {
  parent: Corporation;
  transitionId: string;
  actor: Actor;
  turn: number;
  now: Date;
}

export async function cancelGroupSectorTransfer(
  db: Db,
  input: CancelGroupMergeInput
): Promise<SubsidiaryCommandResult<{ cooldownUntilTurn: number }>> {
  const { parent, actor, transitionId, turn, now } = input;
  if (!isCeoActor(parent, actor) || !isEligibleAsSubsidiaryParent(parent)) {
    return fail("Only the parent corporation CEO can cancel a sector transfer.", 403);
  }
  const transfer = parent.pendingGroupTransitions?.find((t) => t.id === transitionId);
  if (transfer?.kind !== "transfer") return fail("Active transfer not found.", 404);
  if (turn >= transfer.endsTurn) return fail("This transfer is already due to settle.", 409);
  return withSessionDb(db, async (tx) => {
    const corps = corporationsCollection(tx);
    // The full advisory schedule was funded up front and remains payable.
    const claimed = await corps.updateOne(
      { _id: parent._id, "pendingGroupTransitions.id": transitionId },
      { $pull: { pendingGroupTransitions: { id: transitionId } }, $set: { updatedAt: now } }
    );
    if (!claimed.modifiedCount) return fail("This transfer is no longer active.", 409);
    await corps.updateMany(
      { _id: { $in: [new ObjectId(transfer.fromCorpId), new ObjectId(transfer.toCorpId)] } },
      {
        $set: { lastGroupTransferTurn: turn, updatedAt: now },
        $unset: { "groupRestructuringPenalty.transferUntilTurn": "" },
      }
    );
    return { ok: true as const, cooldownUntilTurn: turn + GROUP_TRANSFER_COOLDOWN_TURNS };
  });
}

export interface CancelGroupMergeResult {
  refundAnchor: number;
  refundLocal: number;
  unspentTurns: number;
  elapsedTurns: number;
  buyoutRetained: boolean;
}

export async function cancelGroupMerge(
  db: Db,
  input: CancelGroupMergeInput
): Promise<SubsidiaryCommandResult<CancelGroupMergeResult>> {
  const { parent, transitionId, actor, turn, now } = input;
  if (!isCeoActor(parent, actor) || !isEligibleAsSubsidiaryParent(parent)) {
    return fail("Only the parent corporation CEO can cancel a group merger.", 403);
  }
  const tr = (parent.pendingGroupTransitions ?? []).find(
    (
      t
    ): t is Extract<
      NonNullable<Corporation["pendingGroupTransitions"]>[number],
      { kind: "merge" }
    > => t.id === transitionId && t.kind === "merge"
  );
  if (!tr) {
    return fail("Active merger not found.", 404);
  }
  if (turn >= tr.endsTurn) {
    return fail("This merger is already due to settle and can no longer be cancelled.", 409);
  }

  const matchingSchedules = (parent.groupAdvisorySchedules ?? []).filter(
    (s) => s.id === transitionId
  );
  const cancellation = computeAdvisoryCancellation(matchingSchedules, tr.startedTurn, turn);

  const corps = corporationsCollection(db);
  // Atomically claim the transition removal before issuing any refund so
  // concurrent cancel requests or turn settlement can never double-refund.
  const pullRes = await corps.updateOne(
    { _id: parent._id, "pendingGroupTransitions.id": transitionId },
    {
      $pull: {
        pendingGroupTransitions: { id: transitionId },
        groupAdvisorySchedules: { id: transitionId },
      },
      $set: { updatedAt: now },
    }
  );
  if (pullRes.modifiedCount === 0) {
    return fail("This merger has already been cancelled or settled.", 409);
  }

  const penaltyIds = [tr.fromCorpId, tr.toCorpId]
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));
  if (penaltyIds.length > 0) {
    await corps.updateMany(
      { _id: { $in: penaltyIds } },
      { $unset: { "groupRestructuringPenalty.mergeUntilTurn": "" }, $set: { updatedAt: now } }
    );
  }

  let refundLocal = 0;
  if (cancellation.refundAnchor > 0) {
    const fxRate = await getCorpFxRate(db, parent);
    const currency = resolveCorpLiquidCurrencyCode(parent) ?? "USD";
    refundLocal = Math.round(anchorToCorpLiquidCapital(cancellation.refundAnchor, parent, fxRate));
    if (Number.isSafeInteger(refundLocal) && refundLocal > 0) {
      const balanceAfter = await creditCorpLiquidCapital(db, parent._id, refundLocal);
      await emitTx(db, {
        type: "corp_capital_seed",
        turn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: parent._id,
        subjectName: parent.name,
        amount: refundLocal,
        ...(balanceAfter != null ? { balanceAfter } : {}),
        currencyCode: currency,
        counterpartyType: "government",
        counterpartyName: `${parent.countryId} restructuring & advisory`,
        meta: {
          kind: "group_merge_cancel_refund",
          transitionId,
          fromCorpId: tr.fromCorpId,
          toCorpId: tr.toCorpId,
          refundAnchor: cancellation.refundAnchor,
          unspentTurns: cancellation.unspentTurns,
          elapsedTurns: cancellation.elapsedTurns,
        },
      });
    } else {
      refundLocal = 0;
    }
  }

  return {
    ok: true,
    refundAnchor: cancellation.refundAnchor,
    refundLocal,
    unspentTurns: cancellation.unspentTurns,
    elapsedTurns: cancellation.elapsedTurns,
    buyoutRetained: tr.buyoutPaidAnchor > 0,
  };
}

export interface ExpediteGroupMergeInput {
  parent: Corporation;
  transitionId: string;
  /** Desired total merger duration from `startedTurn` (must be >= 12 and < current totalTurns). */
  targetTotalTurns: number;
  actor: Actor;
  turn: number;
  now: Date;
}

export interface ExpediteGroupMergeResult {
  endsTurn: number;
  totalTurns: number;
  turnsSaved: number;
  extraAdvisoryAnchor: number;
  extraLocal: number;
  advisoryPerTurnAnchor: number;
}

export async function expediteGroupMerge(
  db: Db,
  input: ExpediteGroupMergeInput
): Promise<SubsidiaryCommandResult<ExpediteGroupMergeResult>> {
  const { parent, transitionId, targetTotalTurns, actor, turn, now } = input;
  if (!isCeoActor(parent, actor) || !isEligibleAsSubsidiaryParent(parent)) {
    return fail("Only the parent corporation CEO can speed up a group merger.", 403);
  }
  const tr = (parent.pendingGroupTransitions ?? []).find(
    (
      t
    ): t is Extract<
      NonNullable<Corporation["pendingGroupTransitions"]>[number],
      { kind: "merge" }
    > => t.id === transitionId && t.kind === "merge"
  );
  if (!tr) {
    return fail("Active merger not found.", 404);
  }

  const baseTurns = tr.baseTurns ?? groupMergeBaseTurns(tr.twoBanks);
  const baseIntegrationFeeAnchor = tr.baseIntegrationFeeAnchor ?? tr.upfrontFeeAnchor;
  const matchingSchedules = (parent.groupAdvisorySchedules ?? []).filter(
    (s) => s.id === transitionId
  );
  const requestedEndsTurn = tr.startedTurn + Math.trunc(targetTotalTurns);
  const quote = quoteGroupMergeExpedite({
    startedTurn: tr.startedTurn,
    currentEndsTurn: tr.endsTurn,
    baseTurns,
    baseIntegrationFeeAnchor,
    currentTurn: turn,
    existingSchedules: matchingSchedules,
    requestedEndsTurn,
  });

  if (!quote.canExpedite) {
    return fail(quote.blockReason ?? "This merger cannot be sped up further.", 409);
  }
  if (quote.turnsSaved <= 0 || !(quote.extraAdvisoryAnchor > 0)) {
    return fail("Choose a shorter duration to speed up this merger.");
  }

  const fxRate = await getCorpFxRate(db, parent);
  const currency = resolveCorpLiquidCurrencyCode(parent) ?? "USD";
  const extraLocal = Math.round(
    anchorToCorpLiquidCapital(quote.extraAdvisoryAnchor, parent, fxRate)
  );
  if (!Number.isSafeInteger(extraLocal) || extraLocal <= 0) {
    return fail("Fee conversion unavailable.", 409);
  }

  const debit = await atomicallyDebitCorpLiquidCapital(db, parent._id, extraLocal);
  if (!debit.ok) {
    return fail("The parent lacks funds to pay the extra financial services fee.");
  }

  // Reconcile the funded advisory schedule to the exact local cash debited so
  // FX rounding never leaves funded advisory spend above or below cash paid.
  const fundedExtraAnchor = corpLiquidCapitalToAnchor(extraLocal, parent, fxRate);
  const fundedRemainingAdvisoryAnchor = quote.unspentAdvisoryAnchor + fundedExtraAnchor;
  const fundedPerTurnAnchor = fundedRemainingAdvisoryAnchor / quote.remainingTurnsAfter;

  const corps = corporationsCollection(db);
  const nextSpeedupFeeAnchor = (tr.speedupFeeAnchor ?? 0) + fundedExtraAnchor;
  const nextUpfrontFeeAnchor = tr.upfrontFeeAnchor + fundedExtraAnchor;

  // Guard on `endsTurn` so concurrent expedite or cancel requests cannot double-charge.
  const updateRes = await corps.updateOne(
    {
      _id: parent._id,
      pendingGroupTransitions: {
        $elemMatch: { id: transitionId, endsTurn: tr.endsTurn },
      },
    },
    {
      $set: {
        "pendingGroupTransitions.$.endsTurn": quote.nextEndsTurn,
        "pendingGroupTransitions.$.totalTurns": quote.nextTotalTurns,
        "pendingGroupTransitions.$.baseTurns": baseTurns,
        "pendingGroupTransitions.$.baseIntegrationFeeAnchor": baseIntegrationFeeAnchor,
        "pendingGroupTransitions.$.speedupFeeAnchor": nextSpeedupFeeAnchor,
        "pendingGroupTransitions.$.upfrontFeeAnchor": nextUpfrontFeeAnchor,
        "pendingGroupTransitions.$.advisoryPerTurnAnchor": fundedPerTurnAnchor,
        updatedAt: now,
      },
    }
  );

  if (updateRes.matchedCount === 0) {
    await refundCorpLiquidCapital(db, parent._id, extraLocal);
    return fail("This merger changed while processing. Refresh and try again.", 409);
  }

  // Replace this transition's advisory schedule with the repacked remaining spend.
  await corps.updateOne(
    { _id: parent._id },
    { $pull: { groupAdvisorySchedules: { id: transitionId } }, $set: { updatedAt: now } }
  );
  if (fundedPerTurnAnchor > 0) {
    await corps.updateOne(
      { _id: parent._id },
      {
        $push: {
          groupAdvisorySchedules: {
            id: transitionId,
            countryId: parent.countryId,
            startTurn: turn + 1,
            endTurn: quote.nextEndsTurn,
            perTurnAnchor: fundedPerTurnAnchor,
            source: "merge",
          },
        },
        $set: { updatedAt: now },
      }
    );
  }

  const penaltyIds = [tr.fromCorpId, tr.toCorpId]
    .filter((id) => ObjectId.isValid(id))
    .map((id) => new ObjectId(id));
  if (penaltyIds.length > 0) {
    await corps.updateMany(
      { _id: { $in: penaltyIds } },
      { $set: { "groupRestructuringPenalty.mergeUntilTurn": quote.nextEndsTurn, updatedAt: now } }
    );
  }

  await emitTx(db, {
    type: "corp_capital_seed",
    turn,
    createdAt: now,
    subjectType: "corporation",
    subjectId: parent._id,
    subjectName: parent.name,
    amount: -extraLocal,
    balanceAfter: debit.newBalance,
    currencyCode: currency,
    counterpartyType: "government",
    counterpartyName: `${parent.countryId} restructuring & advisory`,
    meta: {
      kind: "group_merge_expedite_fee",
      transitionId,
      fromCorpId: tr.fromCorpId,
      toCorpId: tr.toCorpId,
      previousEndsTurn: tr.endsTurn,
      newEndsTurn: quote.nextEndsTurn,
      turnsSaved: quote.turnsSaved,
      advisoryAnchor: fundedExtraAnchor,
      regulatoryAnchor: 0,
    },
  });

  return {
    ok: true,
    endsTurn: quote.nextEndsTurn,
    totalTurns: quote.nextTotalTurns,
    turnsSaved: quote.turnsSaved,
    extraAdvisoryAnchor: fundedExtraAnchor,
    extraLocal,
    advisoryPerTurnAnchor: fundedPerTurnAnchor,
  };
}
