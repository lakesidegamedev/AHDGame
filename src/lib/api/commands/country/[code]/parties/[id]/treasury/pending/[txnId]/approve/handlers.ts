import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import {
  isLeadershipElectionFreezeActive,
  LEADERSHIP_FREEZE_MESSAGE,
} from "@/lib/parties/leadershipElectionFreeze";
import { getGameTime } from "@/lib/time/gameTime";
import { settlePendingTreasuryTransaction } from "@/lib/parties/settlePendingTreasuryTransaction";
import {
  approvalFieldForSlot,
  getApproverSlotForRow,
  isPendingTransactionComplete,
  qualifiesFundsPolicyApproval,
} from "@/lib/parties/pendingTreasuryTransactions";

import { pendingTreasuryTransactionsCollection } from "@/lib/db/repositories/pendingTreasuryTransactions";

interface RouteParams {
  params: Promise<{ code: string; id: string; txnId: string }>;
}

// POST /api/country/[code]/parties/[id]/treasury/pending/[txnId]/approve
// Fills the missing approval slot on a pending treasury transaction
// and executes the underlying transfer in one flow.
//
// Auth: any officer of the party (Chair, Vice-Chair or Treasurer) who
// has not already signed this row, and who is not the requester of a
// Request Funds row. Slots are filled in order and are not tied to a
// seat. The atomic update guards on `status: "open"` AND on the slot
// being empty, so double-clicks and races are no-ops, not
// double-executes.
export async function POST(_request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId, txnId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;
    if (authResult.user.isBanned) {
      return errorResponse(403, "Account is banned");
    }
    const { user } = authResult;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/treasury/pending/[txnId]/approve:${user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    let txnOid: ObjectId;
    try {
      txnOid = new ObjectId(txnId);
    } catch {
      return errorResponse(400, "Invalid transaction ID");
    }

    const db = await getDb();

    const transferGuard = await requirePlayerTransfersEnabled(db);
    if (transferGuard) return transferGuard;

    const party = await findPartyBySequentialId(db, partyId, countryId);
    await vacateBannedOfficerSeats(db, party);
    if (!party) return errorResponse(404, "Party not found");

    const pending = await pendingTreasuryTransactionsCollection(db).findOne({ _id: txnOid });
    if (!pending) {
      return errorResponse(404, "Pending transaction not found");
    }
    if (!pending.partyId.equals(party._id) || pending.countryId !== countryId) {
      return errorResponse(403, "Transaction does not belong to this party");
    }
    if (pending.status !== "open") {
      return errorResponse(400, `Transaction is ${pending.status}, not open.`);
    }

    // A row queued before the leadership handover window must not pay out
    // during it. Checked before the slot claim so a refusal does not
    // leave the row carrying an approval that never executed.
    const { currentTurn: freezeTurn } = await getGameTime();
    if (await isLeadershipElectionFreezeActive(db, party, freezeTurn)) {
      return errorResponse(400, LEADERSHIP_FREEZE_MESSAGE);
    }

    if (
      pending.fundsVoteProposalId &&
      pending.expiresAtTurn <= freezeTurn &&
      (!pending.fundsVoteExpiresAt || pending.fundsVoteExpiresAt.getTime() <= Date.now())
    ) {
      return errorResponse(400, "This transaction has expired.");
    }

    // Resolve which slot this character would fill on this row.
    // Self-approval exclusion for Request Funds is enforced inside the
    // helper — requester returns null even if they hold a seat.
    const characterId = user.character._id;
    const slot = getApproverSlotForRow(party, pending, characterId);
    if (slot == null) {
      const isSelfRequest = pending.type === "request" && pending.proposedBy.equals(characterId);
      return errorResponse(
        403,
        isSelfRequest
          ? "You can't approve your own Request Funds."
          : "You are not eligible to provide another approval for this transaction."
      );
    }

    const slotField = approvalFieldForSlot(slot);
    const alreadyFilled = !!pending[slotField];
    if (alreadyFilled) {
      return errorResponse(400, "That approval slot is already filled.");
    }

    // ─── Fill the matching slot atomically ───────────────────────────────
    const now = new Date();
    const fillsPolicy =
      slot !== "policy" &&
      !pending.fundsPolicyApproval &&
      qualifiesFundsPolicyApproval(party, pending, characterId);
    const claim = await pendingTreasuryTransactionsCollection(db).updateOne(
      // Guard: status still open, slot still empty. If another approver
      // beat us here (or a cancel landed), the update is a no-op.
      //
      // Slot "empty" means either the field is missing OR explicitly null.
      // Legacy rows written before the conditional-spread fix in
      // createPendingTransaction stored `treasurerApproval: undefined`,
      // which the mongodb driver serializes as BSON null
      // (ignoreUndefined defaults to false). Accept both shapes so
      // those rows remain approvable without a migration.
      {
        _id: txnOid,
        status: "open",
        ...(pending.fundsVoteProposalId || fillsPolicy
          ? {
              $and: [
                ...(pending.fundsVoteProposalId
                  ? [
                      {
                        $or: [
                          { expiresAtTurn: { $gt: freezeTurn } },
                          { fundsVoteExpiresAt: { $gt: now } },
                        ],
                      },
                    ]
                  : []),
                ...(fillsPolicy ? [{ "fundsPolicyApproval.characterId": { $exists: false } }] : []),
              ],
            }
          : {}),
        "treasurerApproval.characterId": { $ne: characterId },
        "leadershipApproval.characterId": { $ne: characterId },
        "fundsPolicyApproval.characterId": { $ne: characterId },
        $or: [{ [slotField]: { $exists: false } }, { [slotField]: null }],
      },
      {
        $set: {
          [slotField]: { characterId, approvedAt: now },
          ...(fillsPolicy ? { fundsPolicyApproval: { characterId, approvedAt: now } } : {}),
        },
      }
    );
    if (claim.matchedCount === 0) {
      return errorResponse(409, "Transaction is no longer available to approve.");
    }

    /**
     * Hand the slot back on ANY failure exit below.
     *
     * The claim is written BEFORE the execute so two approvers racing cannot
     * both execute. Without release, a refusal further down leaves the
     * signature behind on a still-open row: the panel shows a transaction that
     * looks approved, every further Approve click burns the other slot the same
     * way, and the row sits until the expiry sweep takes it. Releasing restores
     * the state the approver clicked from, so a refusal is a refusal and not a
     * corrupted row.
     */
    const releaseClaimedSlot = async (): Promise<void> => {
      await pendingTreasuryTransactionsCollection(db).updateOne(
        // Guarded on "executing", the state this request put the row
        // into. A row that is no longer executing is not ours to
        // reopen.
        { _id: txnOid, status: "executing" },
        {
          $unset: {
            [slotField]: "",
            executingAt: "",
            ...(fillsPolicy ? { fundsPolicyApproval: "" } : {}),
          },
          $set: { status: "open" },
        }
      );
    };

    // Re-fetch and check completion (mode-aware: request+single may
    // complete on a single slot fill; send/transfer always require both).
    const ready = await pendingTreasuryTransactionsCollection(db).findOne({ _id: txnOid });
    if (!ready || ready.status !== "open") {
      return errorResponse(409, "Transaction state changed unexpectedly.");
    }

    // For double-mode Request when only one slot is filled, the row is
    // accepted but not yet executable. Stop here — the other approver
    // closes it on their click.
    if (!isPendingTransactionComplete(ready)) {
      return NextResponse.json({
        success: true,
        pending: true,
        status: "open",
        message: "Approval recorded. Waiting for the remaining approvals.",
      });
    }

    return await settlePendingTreasuryTransaction({
      db,
      party,
      countryId,
      ready,
      user,
      releaseClaimedSlot,
      now,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
