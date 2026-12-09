import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { parseObjectId } from "@/lib/utils/objectId";
import { parseJsonBody } from "@/lib/api/validate";
import { sendFundsSchema } from "@/lib/api/schemas/send";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { getPartyBudgetCollection } from "@/lib/db/collections";
import { findPartyBudgetForScope } from "@/lib/partyBudgetGuards";
import { wouldTriggerTreasuryReserveOverride } from "@/lib/partyTreasuryPlan";
import { isSameCountry } from "@/lib/api/sameCountry";
import { executeSendToMember } from "@/lib/treasury/executeSendToMember";
import { exceedsRequestFundsThreshold } from "@/lib/parties/rules/requestFundsThreshold";
import {
  canUseFundsPolicy,
  createPendingTransaction,
  getProposerSlot,
  resolveTransactionApprovalMode,
} from "@/lib/parties/pendingTreasuryTransactions";
import {
  isLeadershipElectionFreezeActive,
  LEADERSHIP_FREEZE_MESSAGE,
} from "@/lib/parties/leadershipElectionFreeze";
import { getGameTime } from "@/lib/time/gameTime";
import {
  countDistinctOfficers,
  formatPayoutCap,
  getEffectivePlayerPayoutCap,
} from "@/lib/treasury/payoutCapValues";
import { charactersCollection } from "@/lib/db/repositories/characters";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// POST /api/country/[code]/parties/[id]/send — Send funds from the national party treasury to a member character
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 429
//
// When the party's `transactionApprovalMode === "double"`, this endpoint writes
// a `pendingTreasuryTransactions` row with the proposer's slot pre-filled and
// returns `{ pending: true }`. Another approver fills the missing slot via the
// `/treasury/pending/[txnId]/approve` endpoint, which then executes the
// underlying transfer. Admin actions always bypass the workflow (immediate
// execute).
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
      `api/country/[code]/parties/[id]/send:${authResult.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);
    const authUser = authResult.user;

    const parsed = await parseJsonBody(request, sendFundsSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { characterId, amount: sendAmount } = parsed.data;
    const targetCharacterOid = parseObjectId(characterId);
    if (!targetCharacterOid) {
      return errorResponse(400, "Invalid character ID");
    }

    const db = await getDb();

    const transferGuard = await requirePlayerTransfersEnabled(db);
    if (transferGuard) return transferGuard;

    // Verify party exists
    const party = await findPartyBySequentialId(db, partyId, countryId);
    await vacateBannedOfficerSeats(db, party);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    const partyIdStr = String(party.sequentialId);

    // Check authorization: admin, chair, vice chair, or treasurer
    // Explicit null/undefined guard on chairId prevents null from ever satisfying the check
    const isAdmin = authUser.isAdmin;
    const isChair =
      !!party.chairId &&
      !!authUser.character &&
      party.chairId.toString() === authUser.character._id.toString();
    const isViceChair =
      !!party.viceChairId &&
      !!authUser.character &&
      party.viceChairId.toString() === authUser.character._id.toString();
    const isTreasurer =
      !!party.treasurerId &&
      !!authUser.character &&
      party.treasurerId.toString() === authUser.character._id.toString();

    if (!isAdmin && !isChair && !isViceChair && !isTreasurer) {
      return errorResponse(403, "Not authorized");
    }

    // Verify target character exists and is a party member in the same country
    const targetCharacter = await charactersCollection(db).findOne(
      {
        _id: targetCharacterOid,
      },
      { projection: { _id: 1, party: 1, countryId: 1, name: 1 } }
    );

    if (!targetCharacter) {
      return errorResponse(404, "Character not found");
    }

    if (targetCharacter.party !== partyIdStr || !isSameCountry(targetCharacter, { countryId })) {
      return errorResponse(400, "Character is not a member of this party");
    }

    // Check treasury balance (pre-check; the executor / pending row use
    // the same value at execute time via the `$gte` filter).
    // No party money moves in the closing turns of a leadership election.
    // Checked at propose time so a row cannot even be queued during the
    // handover window.
    if (!isAdmin) {
      const { currentTurn: freezeTurn } = await getGameTime();
      if (await isLeadershipElectionFreezeActive(db, party, freezeTurn)) {
        return errorResponse(400, LEADERSHIP_FREEZE_MESSAGE);
      }
    }

    const treasury = party.treasury ?? 0;
    if (treasury < sendAmount) {
      return errorResponse(400, "Insufficient treasury funds");
    }
    // Same ceiling the request route applies, for the same reason: a
    // send above the recipient's per-turn cap is refused by
    // `executeSendToMember` on every turn, and in double mode it would
    // first sit as a pending row collecting signatures that can never
    // pay out.
    //
    // Gated on `!isAdmin` like the freeze check above. Admins are
    // exempt from the cap itself (`skipPayoutCap` on the execute below),
    // so refusing them here would make that exemption unreachable for
    // any amount big enough to need it.
    if (!isAdmin) {
      const sendPayoutCap = getEffectivePlayerPayoutCap(
        countryId,
        countDistinctOfficers([
          party.chairId?.toString(),
          party.viceChairId?.toString(),
          party.treasurerId?.toString(),
        ])
      );
      if (sendAmount > sendPayoutCap) {
        return errorResponse(
          400,
          `A single payment cannot exceed the per-turn limit of ${formatPayoutCap(countryId, sendPayoutCap)} per member.`
        );
      }
    }

    const budgetCollection = await getPartyBudgetCollection();
    const treasuryPlan = await findPartyBudgetForScope(budgetCollection, {
      countryId,
      partyId: partyIdStr,
      scope: "national",
    });
    // When the Treasurer seat is vacant the Chair / VC act as Treasurer
    // (see resolveTransactionApprovalMode), so they own the reserve target
    // and shouldn't be flagged for an "emergency override".
    const actsAsTreasurer = isTreasurer || (!party.treasurerId && (isChair || isViceChair));
    const reserveBreach = wouldTriggerTreasuryReserveOverride(treasury, sendAmount, treasuryPlan);
    const reserveWarning =
      reserveBreach && !actsAsTreasurer
        ? "Emergency override: send pierced the Treasurer reserve target."
        : null;

    // 2026-05-22 treasury-two-person-approval: branch on the party's
    // approval mode. Admin actions ALWAYS bypass the pending workflow
    // (admin already has bypass on most party actions). Non-admin
    // actions follow the party's configured mode; absent value (legacy
    // rows) is treated as "double". With no seated Treasurer, double
    // collapses to single (the Chair/VC act alone) so the action isn't
    // permanently locked.
    const mode = resolveTransactionApprovalMode(party);
    const isPlayerAction = !isAdmin;
    const policy = party.fundsApprovalPolicies?.send;
    const method =
      policy && exceedsRequestFundsThreshold(sendAmount, policy.threshold)
        ? policy.method
        : undefined;
    if (isPlayerAction && (mode === "double" || method)) {
      const eligibility = canUseFundsPolicy(party, mode, "send", authUser.character._id, method);
      if (!eligibility.ok) {
        return errorResponse(400, eligibility.reason);
      }
      // Proposer slot is decided by role. If the caller holds none of
      // the three approver roles the prior auth check would already have
      // rejected — getProposerSlot returning null here is defensive.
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
          type: "send",
          mode,
          amount: sendAmount,
          targetCharacterId: targetCharacterOid,
        },
        currentTurn
      );
      return NextResponse.json({
        success: true,
        pending: true,
        transactionId: row._id.toString(),
        message: `Proposed ${sendAmount.toLocaleString()} to ${targetCharacter.name}. Awaiting required approvals.`,
        warning: reserveWarning,
      });
    }

    // Immediate execution path (single mode or admin bypass).
    const { currentTurn: executeTurn } = await getGameTime();
    const result = await executeSendToMember({
      db,
      countryId,
      party,
      targetCharacter,
      amount: sendAmount,
      reserveWarning,
      initiator: { _id: authUser.character._id, name: authUser.character.name },
      initiatorUsername: authUser.username,
      initiatorUserId: authUser.userId,
      currentTurn: executeTurn,
      skipPayoutCap: !!isAdmin,
    });
    return result.response;
  } catch (error) {
    return handleRouteError(error);
  }
}
