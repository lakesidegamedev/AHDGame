import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { partyTransferSchema } from "@/lib/api/schemas/settings";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import type { State } from "@/lib/db/types/state";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { getPartyBudgetCollection } from "@/lib/db/collections";
import { findPartyBudgetForScope } from "@/lib/partyBudgetGuards";
import { wouldTriggerTreasuryReserveOverride } from "@/lib/partyTreasuryPlan";
import { executeTransferToStateParty } from "@/lib/treasury/executeTransferToStateParty";
import {
  canProposePendingTransaction,
  createPendingTransaction,
  getProposerSlot,
  resolveTransactionApprovalMode,
} from "@/lib/parties/pendingTreasuryTransactions";
import {
  isLeadershipElectionFreezeActive,
  LEADERSHIP_FREEZE_MESSAGE,
} from "@/lib/parties/leadershipElectionFreeze";
import { getGameTime } from "@/lib/time/gameTime";
import { statesCollection } from "@/lib/db/repositories/states";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// POST /api/country/[code]/parties/[id]/transfer — Transfer funds from the national party treasury to a state party
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
//
// Same approval-mode branching as `/send`: writes a pending row in
// "double" mode, executes immediately in "single" mode or for admin
// callers. See 2026-05-22 treasury-two-person-approval scope doc.
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/transfer:${authResult.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const authUser = authResult.user;

    const parsed = await parseJsonBody(request, partyTransferSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { stateId, amount } = parsed.data;
    const upperStateId = stateId.toUpperCase();

    const db = await getDb();

    const party = await findPartyBySequentialId(db, partyId, countryId);
    await vacateBannedOfficerSeats(db, party);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const partyIdStr = String(party.sequentialId);

    // Verify user is the national chair, vice chair, treasurer, or admin
    const isAdmin = authUser.isAdmin;
    const isChair = party.chairId?.equals(authUser.character._id);
    const isViceChair = party.viceChairId?.equals(authUser.character._id);
    const isTreasurer = party.treasurerId?.equals(authUser.character._id);

    if (!isAdmin && !isChair && !isViceChair && !isTreasurer) {
      return errorResponse(
        403,
        "Only the party chair, vice chair, treasurer, or an admin can transfer funds"
      );
    }

    // Verify state exists and belongs to this country (prevents cross-country IDs).
    const state = await statesCollection(db).findOne(
      {
        _id: upperStateId,
        countryId,
      },
      { projection: { _id: 1, name: 1 } }
    );
    if (!state) {
      return errorResponse(404, "Region not found");
    }

    const transferGuard = await requirePlayerTransfersEnabled(db);
    if (transferGuard) return transferGuard;

    // Check treasury balance (pre-check).
    // No party money moves in the closing turns of a leadership election.
    if (!isAdmin) {
      const { currentTurn: freezeTurn } = await getGameTime();
      if (await isLeadershipElectionFreezeActive(db, party, freezeTurn)) {
        return errorResponse(400, LEADERSHIP_FREEZE_MESSAGE);
      }
    }

    const treasury = party.treasury ?? 0;
    if (amount > treasury) {
      return errorResponse(
        400,
        `Insufficient treasury balance. Available: $${treasury.toLocaleString()}`
      );
    }
    const budgetCollection = await getPartyBudgetCollection();
    const treasuryPlan = await findPartyBudgetForScope(budgetCollection, {
      countryId,
      partyId: partyIdStr,
      scope: "national",
    });
    // With no seated Treasurer the Chair / VC act as Treasurer and own the
    // reserve target, so they aren't flagged for an "emergency override".
    const actsAsTreasurer = isTreasurer || (!party.treasurerId && (isChair || isViceChair));
    const reserveBreach = wouldTriggerTreasuryReserveOverride(treasury, amount, treasuryPlan);
    const reserveWarning =
      reserveBreach && !actsAsTreasurer
        ? "Emergency override: transfer pierced the Treasurer reserve target."
        : null;

    // 2026-05-22 treasury-two-person-approval branch. With no seated
    // Treasurer, double collapses to single so the Chair/VC act alone.
    const mode = resolveTransactionApprovalMode(party);
    const isPlayerAction = !isAdmin;
    if (isPlayerAction && mode === "double") {
      const eligibility = canProposePendingTransaction(party);
      if (!eligibility.ok) {
        return errorResponse(400, eligibility.reason);
      }
      const slot = getProposerSlot(party, authUser.character._id);
      if (slot == null) {
        return errorResponse(403, "Not authorized");
      }
      const { currentTurn } = await getGameTime();
      const row = await createPendingTransaction(
        db,
        {
          party,
          proposerCharacterId: authUser.character._id,
          type: "transfer",
          mode: "double",
          amount,
          targetStateId: upperStateId,
        },
        currentTurn
      );
      return NextResponse.json({
        success: true,
        pending: true,
        transactionId: row._id.toString(),
        message: `Proposed $${amount.toLocaleString()} to ${state.name} ${party.name}. Awaiting second approver.`,
        warning: reserveWarning,
      });
    }

    const result = await executeTransferToStateParty({
      db,
      countryId,
      party,
      state,
      amount,
      reserveWarning,
      initiator: { _id: authUser.character._id, name: authUser.character.name },
      initiatorUsername: authUser.username,
      initiatorUserId: authUser.userId,
      isAdmin: !!isAdmin,
    });
    return result.response;
  } catch (error) {
    return handleRouteError(error);
  }
}
