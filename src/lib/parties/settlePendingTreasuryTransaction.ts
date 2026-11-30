/**
 * Pending treasury settlement. Exactly one caller claims a ready transaction;
 * uncertain outcomes remain executing so a retry cannot pay it twice.
 */
import { NextResponse } from "next/server";
import type { Db, ObjectId } from "mongodb";
import type { PoliticalParty, PendingTreasuryTransaction } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import { errorResponse } from "@/lib/api/errors";
import { getPartyBudgetCollection } from "@/lib/db/collections";
import { findPartyBudgetForScope } from "@/lib/partyBudgetGuards";
import { wouldTriggerTreasuryReserveOverride } from "@/lib/partyTreasuryPlan";
import { executeSendToMember } from "@/lib/treasury/executeSendToMember";
import { executeTransferToStateParty } from "@/lib/treasury/executeTransferToStateParty";
import { isTreasuryExecutionUncertain } from "@/lib/treasury/executionUncertain";
import { getGameTime } from "@/lib/time/gameTime";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { pendingTreasuryTransactionsCollection } from "@/lib/db/repositories/pendingTreasuryTransactions";

export async function settlePendingTreasuryTransaction(args: {
  db: Db;
  party: PoliticalParty;
  countryId: CountryId;
  ready: PendingTreasuryTransaction;
  user: {
    character: { _id: ObjectId; name: string };
    username: string;
    userId: string;
    isAdmin?: boolean;
  };
  releaseClaimedSlot: () => Promise<void>;
  now: Date;
}): Promise<NextResponse> {
  const { db, party, countryId, ready, user, releaseClaimedSlot, now } = args;
  const txnOid = ready._id;
  const releaseSlot = async (response: NextResponse): Promise<NextResponse> => {
    await releaseClaimedSlot();
    return response;
  };
  const budgetCollection = await getPartyBudgetCollection();
  const treasuryPlan = await findPartyBudgetForScope(budgetCollection, {
    countryId,
    partyId: String(party.sequentialId),
    scope: "national",
  });
  const treasurerSigned =
    !party.treasurerId ||
    [
      ready.treasurerApproval?.characterId,
      ready.leadershipApproval?.characterId,
      ready.fundsPolicyApproval?.characterId,
    ].some((id) => !!id && party.treasurerId!.equals(id));
  const reserveWarning: string | null =
    !treasurerSigned &&
    wouldTriggerTreasuryReserveOverride(party.treasury ?? 0, ready.amount, treasuryPlan)
      ? ready.type === "transfer"
        ? "Emergency override: transfer pierced the Treasurer reserve target."
        : "Emergency override: send pierced the Treasurer reserve target."
      : null;

  const { currentTurn: claimTurn } = await getGameTime();
  const executionClaim = await pendingTreasuryTransactionsCollection(db).updateOne(
    {
      _id: txnOid,
      status: "open",
      ...(ready.fundsApprovalMethod
        ? {
            partyId: ready.partyId,
            countryId: ready.countryId,
            amount: ready.amount,
            proposedBy: ready.proposedBy,
            ...(ready.targetCharacterId ? { targetCharacterId: ready.targetCharacterId } : {}),
          }
        : {}),
      ...(ready.fundsApprovalMethod
        ? {
            fundsApprovalMethod: ready.fundsApprovalMethod,
            ...(ready.fundsVoteApproved ? { fundsVoteApproved: true } : {}),
            ...(ready.treasurerApproval
              ? { "treasurerApproval.characterId": ready.treasurerApproval.characterId }
              : {}),
            ...(ready.leadershipApproval
              ? { "leadershipApproval.characterId": ready.leadershipApproval.characterId }
              : {}),
            ...(ready.fundsPolicyApproval
              ? { "fundsPolicyApproval.characterId": ready.fundsPolicyApproval.characterId }
              : {}),
          }
        : {}),
      ...(ready.fundsVoteProposalId
        ? {
            $or: [
              { expiresAtTurn: { $gt: claimTurn } },
              { fundsVoteExpiresAt: { $gt: new Date() } },
            ],
          }
        : {}),
    },
    { $set: { status: "executing", executingAt: now } }
  );
  if (executionClaim.matchedCount === 0) {
    const current = await pendingTreasuryTransactionsCollection(db).findOne({ _id: txnOid });
    if (current?.status === "cancelled" || current?.status === "expired") {
      return errorResponse(400, `Transaction is ${current.status}, not open.`);
    }
    return NextResponse.json({
      success: true,
      pending: current?.status === "open",
      message:
        current?.status === "open"
          ? "The transaction changed. It is still awaiting approval."
          : "Approval recorded. Another approver is completing this transaction.",
    });
  }

  const { currentTurn } = await getGameTime();

  try {
    if (ready.type === "send" || ready.type === "request") {
      if (!ready.targetCharacterId) {
        return releaseSlot(errorResponse(500, "Pending row missing target character"));
      }
      const targetCharacter = await charactersCollection(db).findOne({
        _id: ready.targetCharacterId,
      });
      if (!targetCharacter) {
        return releaseSlot(errorResponse(404, "Recipient character no longer exists."));
      }
      const result = await executeSendToMember({
        db,
        countryId,
        party,
        targetCharacter,
        amount: ready.amount,
        reserveWarning,
        initiator: { _id: user.character._id, name: user.character.name },
        initiatorUsername: user.username,
        initiatorUserId: user.userId,
        currentTurn,
      });
      if (!result.ok) return releaseSlot(result.response);
    } else if (ready.type === "transfer") {
      if (!ready.targetStateId) {
        return releaseSlot(errorResponse(500, "Pending row missing target state"));
      }
      const state = await statesCollection(db).findOne({ _id: ready.targetStateId, countryId });
      if (!state) {
        return releaseSlot(errorResponse(404, "Region no longer exists."));
      }
      const result = await executeTransferToStateParty({
        db,
        countryId,
        party,
        state,
        amount: ready.amount,
        reserveWarning,
        initiator: { _id: user.character._id, name: user.character.name },
        initiatorUsername: user.username,
        initiatorUserId: user.userId,
        isAdmin: !!user.isAdmin,
      });
      if (!result.ok) return releaseSlot(result.response);
    } else {
      return releaseSlot(errorResponse(500, `Unknown pending txn type: ${ready.type}`));
    }
  } catch (executionError) {
    if (!isTreasuryExecutionUncertain(executionError)) {
      try {
        await releaseClaimedSlot();
      } catch {}
    }
    throw executionError;
  }

  await pendingTreasuryTransactionsCollection(db).updateOne(
    { _id: txnOid, status: "executing" },
    {
      $set: { status: "approved", resolvedAt: now, resolvedAtTurn: currentTurn },
      $unset: { executingAt: "" },
    }
  );

  return NextResponse.json({ success: true, status: "approved" });
}
