import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { getGameStateCore } from "@/lib/gameState";
import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import {
  isLeadershipElectionFreezeActive,
  LEADERSHIP_FREEZE_MESSAGE,
} from "@/lib/parties/leadershipElectionFreeze";
import {
  createPendingTransaction,
  isPartyOfficer,
  resolveTransactionApprovalMode,
} from "@/lib/parties/pendingTreasuryTransactions";
import { findPoliticalGroup } from "@/lib/pacs/access";
import {
  checkSponsorGift,
  givePartyFundsToPac,
  giveUnionFundsToPac,
} from "@/lib/pacs/commands/sponsorGift";

const giftSchema = z.object({ amount: z.number().int().positive() });

// POST /api/pacs/[id]/sponsor-gift - a party or union funds its own PAC.
// Party gifts follow the party's own treasury sign-off setting.
// Auth: requireAuthWithCharacter
// Errors: 400, 401, 403, 404, 409, 429
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid political group id");
    const auth = await requireAuthWithCharacter();
    if (!auth.ok) return auth.response;
    const limited = checkRateLimit(`api/pacs/sponsor-gift:${auth.user.userId}`, 20, 60_000);
    if (!limited.ok) return rateLimitResponse(limited.retryAfter);
    const parsed = await parseJsonBody(request, giftSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const { amount } = parsed.data;
    const actor = auth.user.character;

    const database = await getDb();
    const transferGuard = await requirePlayerTransfersEnabled(database);
    if (transferGuard) return transferGuard;

    return await withAtomicEconomicCommand(database, async (db) => {
      const [group, state] = await Promise.all([findPoliticalGroup(db, id), getGameStateCore(db)]);
      const turn = state?.currentTurn ?? 0;
      if (group.kind === "union") {
        await giveUnionFundsToPac(db, { group, amount, actor, turn });
        return NextResponse.json({ success: true, pending: false });
      }
      if (group.kind !== "party" || !group.sponsorPartyId) {
        return errorResponse(403, "Only a party or union PAC has a sponsor to fund it.");
      }
      const party = await findPartyBySequentialId(db, group.sponsorPartyId, group.countryId);
      await vacateBannedOfficerSeats(db, party);
      if (!party || party.isDefunct) return errorResponse(404, "Party not found");
      if (!isPartyOfficer(party, actor._id)) {
        return errorResponse(403, "Only the party chair, vice chair or treasurer can do this.");
      }
      if (await isLeadershipElectionFreezeActive(db, party, turn)) {
        return errorResponse(400, LEADERSHIP_FREEZE_MESSAGE);
      }
      if (resolveTransactionApprovalMode(party) === "double") {
        await checkSponsorGift(db, group, party._id, amount, turn);
        if ((party.treasury ?? 0) < amount) {
          return errorResponse(400, "The party treasury cannot cover that gift.");
        }
        await createPendingTransaction(
          db,
          {
            party,
            proposerCharacterId: actor._id,
            type: "pac",
            mode: "double",
            amount,
            targetGroupId: group._id,
          },
          turn
        );
        return NextResponse.json({ success: true, pending: true });
      }
      await givePartyFundsToPac(db, {
        party,
        groupId: group._id,
        amount,
        actor,
        turn,
        preset: state?.preset,
      });
      return NextResponse.json({ success: true, pending: false });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
