/**
 * Pending treasury settlement. Policy-backed claims, payouts, and completion
 * commit together. Legacy uncertain claims stay executing for reconciliation.
 */
import { NextResponse } from "next/server";
import { logger } from "@/lib/observability/logger";
import { boundSession } from "@/lib/db/sessionDb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import type { Db, ObjectId } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PendingTreasuryTransaction } from "@/lib/db/types/pendingTreasuryTransaction";
import type { CountryId } from "@/lib/constants/countries";
import { errorResponse } from "@/lib/api/errors";
import { getPartyBudgetCollection } from "@/lib/db/collections";
import { findPartyBudgetForScope } from "@/lib/partyBudgetGuards";
import { wouldTriggerTreasuryReserveOverride } from "@/lib/partyTreasuryPlan";
import { executeSendToMember } from "@/lib/treasury/executeSendToMember";
import { executeTransferToStateParty } from "@/lib/treasury/executeTransferToStateParty";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { getGameState } from "@/lib/gameState";
import { givePartyFundsToPac } from "@/lib/pacs/commands/sponsorGift";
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
  const { db, countryId, ready, user, releaseClaimedSlot, now } = args;
  if (ready.fundsApprovalMethod && !boundSession(db)) {
    try {
      const result = await withAtomicResult(db, async (tx) => {
        const response = await settlePendingTreasuryTransaction({
          ...args,
          db: tx,
          releaseClaimedSlot: async () => {},
        });
        return { ok: response.ok, response };
      });
      if (!result.ok) await releaseClaimedSlot();
      return result.response;
    } catch (error) {
      if (!isTreasuryExecutionUncertain(error)) await releaseClaimedSlot();
      throw error;
    }
  }
  let party = args.party;
  if (ready.fundsApprovalMethod) {
    const current = await politicalPartiesCollection(db).findOne(
      { _id: party._id, countryId, isDefunct: { $ne: true } },
      {
        projection: {
          _id: 1,
          countryId: 1,
          sequentialId: 1,
          name: 1,
          treasury: 1,
          chairId: 1,
          viceChairId: 1,
          treasurerId: 1,
          isDefunct: 1,
        },
      }
    );
    if (!current) return errorResponse(400, "This party has been dissolved or no longer exists.");
    party = current;
  } else if (party.isDefunct) {
    return errorResponse(400, "This party has been dissolved.");
  }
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
        requireActiveParty: true,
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
        requireActiveParty: true,
        initiator: { _id: user.character._id, name: user.character.name },
        initiatorUsername: user.username,
        initiatorUserId: user.userId,
        isAdmin: !!user.isAdmin,
      });
      if (!result.ok) return releaseSlot(result.response);
    } else if (ready.type === "pac") {
      const { targetGroupId } = ready;
      if (!targetGroupId) {
        return releaseSlot(errorResponse(500, "Pending row missing target group"));
      }
      const result = await withAtomicResult(db, async (tx) => {
        const refusal = await fenceEconomicTurn(tx);
        if (refusal) return { ok: false, response: errorResponse(refusal.status, refusal.error) };
        await givePartyFundsToPac(tx, {
          party,
          groupId: targetGroupId,
          amount: ready.amount,
          actor: user.character,
          turn: currentTurn,
          preset: (await getGameState(tx))?.preset,
        });
        return { ok: true, response: NextResponse.json({ success: true }) };
      });
      if (!result.ok) return releaseSlot(result.response);
    } else {
      return releaseSlot(errorResponse(500, `Unknown pending txn type: ${ready.type}`));
    }
  } catch (executionError) {
    if (!isTreasuryExecutionUncertain(executionError)) {
      try {
        await releaseClaimedSlot();
      } catch (releaseError) {
        logger.error("party-funds", "Could not release a failed settlement claim", releaseError);
      }
    }
    throw executionError;
  }

  const stamped = await pendingTreasuryTransactionsCollection(db).updateOne(
    { _id: txnOid, status: "executing" },
    {
      $set: { status: "approved", resolvedAt: now, resolvedAtTurn: currentTurn },
      $unset: { executingAt: "" },
    }
  );

  if (ready.fundsApprovalMethod && stamped.matchedCount !== 1)
    throw new Error("Pending transaction changed during settlement");
  return NextResponse.json({ success: true, status: "approved" });
}
