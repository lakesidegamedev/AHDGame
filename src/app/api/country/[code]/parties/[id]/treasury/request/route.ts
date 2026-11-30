import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { requestFundsSchema } from "@/lib/api/schemas/requestFunds";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { isSameCountry } from "@/lib/api/sameCountry";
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
import { exceedsRequestFundsThreshold } from "@/lib/parties/rules/requestFundsThreshold";
import {
  canUseFundsPolicy,
  createPendingTransaction,
  resolveTransactionApprovalMode,
} from "@/lib/parties/pendingTreasuryTransactions";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// POST /api/country/[code]/parties/[id]/treasury/request
// Auth: requireAuthWithCharacter; must be a member of THIS party
// Errors: 400, 401, 403, 404, 429
//
// Member-initiated Request Funds. Always writes a pendingTreasuryTransactions
// row (no immediate-execute path); completion count depends on
// `transactionApprovalMode`:
//   - "single": one approver from {Treasurer, Chair, VC}
//   - "double": Treasurer + (Chair OR VC)
//
// The requester NEVER auto-fills any slot, even holding an officer seat.
// `approvalModeAtPropose` records the mode so the row finishes under the rules
// in force at propose time even if the mode changes mid-flight.
export async function POST(request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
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
      `api/country/[code]/parties/[id]/treasury/request:${user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, requestFundsSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { amount, note } = parsed.data;

    const db = await getDb();

    const transferGuard = await requirePlayerTransfersEnabled(db);
    if (transferGuard) return transferGuard;

    const party = await findPartyBySequentialId(db, partyId, countryId);
    await vacateBannedOfficerSeats(db, party);
    if (!party) {
      return errorResponse(404, "Party not found");
    }

    // Membership check — the requester must be in this party.
    const partyIdStr = String(party.sequentialId);
    if (user.character.party !== partyIdStr || !isSameCountry(user.character, { countryId })) {
      return errorResponse(403, "Only members of this party can request funds.");
    }

    // Sends cannot even be queued during the leadership handover window,
    // so requests should not be either. The approve route refuses them
    // anyway; blocking here avoids queueing a row nobody can action.
    const { currentTurn: freezeTurn } = await getGameTime();
    if (await isLeadershipElectionFreezeActive(db, party, freezeTurn)) {
      return errorResponse(400, LEADERSHIP_FREEZE_MESSAGE);
    }

    // Pre-check treasury balance at propose time so members don't queue
    // a request the party clearly can't honor. Final balance check still
    // happens atomically at approve time.
    const treasury = party.treasury ?? 0;
    if (treasury < amount) {
      return errorResponse(
        400,
        `Insufficient party treasury. Available: $${treasury.toLocaleString()}.`
      );
    }

    // A request larger than the recipient's per-turn payout ceiling can
    // never be paid. `checkPlayerPayoutCap` refuses when `amount >
    // remaining`, and `remaining` is at most `cap`, so such a row is
    // refused on every turn no matter how many officers sign it. It was
    // still accepted here, and the refusal only surfaced at the end of
    // the approve flow, after that route had already claimed an
    // approver's slot. Refuse it at the door instead.
    const payoutCap = getEffectivePlayerPayoutCap(
      countryId,
      countDistinctOfficers([
        party.chairId?.toString(),
        party.viceChairId?.toString(),
        party.treasurerId?.toString(),
      ])
    );
    if (amount > payoutCap) {
      return errorResponse(
        400,
        `A single request cannot exceed the per-turn limit of ${formatPayoutCap(countryId, payoutCap)} per member.`
      );
    }

    // With too few officers seated, double collapses to single so a single
    // officer (Chair/VC acting Treasurer) can approve the request.
    const mode = resolveTransactionApprovalMode(party);
    const policy = party.fundsApprovalPolicies?.request;
    const method =
      policy && exceedsRequestFundsThreshold(amount, policy.threshold) ? policy.method : undefined;
    const eligibility = canUseFundsPolicy(party, mode, "request", user.character._id, method);
    if (!eligibility.ok) {
      return errorResponse(400, eligibility.reason);
    }

    const { currentTurn } = await getGameTime();
    const row = await createPendingTransaction(
      db,
      {
        party,
        proposerCharacterId: user.character._id,
        type: "request",
        mode,
        amount,
        targetCharacterId: user.character._id, // recipient = requester
        note,
      },
      currentTurn
    );

    return NextResponse.json({
      success: true,
      pending: true,
      transactionId: row._id.toString(),
      message: method
        ? `Requested ${amount.toLocaleString()}. Awaiting the configured approvals.`
        : mode === "single"
          ? `Requested $${amount.toLocaleString()}. Awaiting one officer approval.`
          : `Requested $${amount.toLocaleString()}. Awaiting Treasurer + Chair/VC approvals.`,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
