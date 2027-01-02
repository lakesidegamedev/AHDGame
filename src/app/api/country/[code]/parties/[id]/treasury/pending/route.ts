import { vacateBannedOfficerSeats } from "@/lib/parties/bannedOfficers";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId } from "@/lib/db/partyLookup";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  approvalFieldForSlot,
  getApproverSlotForRow,
  isPendingTransactionComplete,
  listOpenPendingTransactions,
} from "@/lib/parties/pendingTreasuryTransactions";
import { isLeadershipElectionFreezeActive } from "@/lib/parties/leadershipElectionFreeze";
import { getGameTime } from "@/lib/time/gameTime";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getSeedCurrencyCode } from "@/lib/constants/currencies";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";

interface RouteParams {
  params: Promise<{ code: string; id: string }>;
}

// GET /api/country/[code]/parties/[id]/treasury/pending
// Returns the party's open pending treasury transactions. Used by the
// Treasury tab's "Pending Transactions" section.
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { code, id: partyId } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }
    const authResult = await requireAuthWithCharacter();
    if (!authResult.ok) return authResult.response;

    const rateLimit = checkRateLimit(
      `api/country/[code]/parties/[id]/treasury/pending:${authResult.user.userId}`,
      30,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const db = await getDb();
    const party = await findPartyBySequentialId(db, partyId, countryId);
    await vacateBannedOfficerSeats(db, party);
    if (!party) return errorResponse(404, "Party not found");

    const rows = await listOpenPendingTransactions(db, party._id, countryId);

    // Gather character + state names referenced across the rows in two
    // round-trips total (one per kind).
    const characterIds = new Set<string>();
    const stateIds = new Set<string>();
    for (const r of rows) {
      characterIds.add(r.proposedBy.toString());
      if (r.targetCharacterId) characterIds.add(r.targetCharacterId.toString());
      if (r.treasurerApproval) characterIds.add(r.treasurerApproval.characterId.toString());
      if (r.leadershipApproval) characterIds.add(r.leadershipApproval.characterId.toString());
      if (r.fundsPolicyApproval) characterIds.add(r.fundsPolicyApproval.characterId.toString());
      if (r.targetStateId) stateIds.add(r.targetStateId);
    }

    const [characterDocs, stateDocs] = await Promise.all([
      characterIds.size === 0
        ? Promise.resolve([] as Array<{ _id: ObjectId; name: string }>)
        : charactersCollection(db)
            .find({ _id: { $in: Array.from(characterIds).map((id) => new ObjectId(id)) } })
            .project<{ _id: ObjectId; name: string }>({ name: 1 })
            .toArray(),
      stateIds.size === 0
        ? Promise.resolve([] as Array<{ _id: string; name: string }>)
        : statesCollection(db)
            .find({ _id: { $in: Array.from(stateIds) }, countryId })
            .project<{ _id: string; name: string }>({ name: 1 })
            .toArray(),
    ]);

    const charNameById = new Map<string, string>(
      characterDocs.map((c) => [c._id.toString(), c.name])
    );
    const stateNameById = new Map<string, string>(stateDocs.map((s) => [s._id, s.name]));

    const myCharOid = authResult.user.character._id;
    const myChar = myCharOid.toString();

    // The approve route refuses during the leadership handover freeze, so the
    // buttons should not be offered either.
    const { currentTurn } = await getGameTime();
    const freezeActive = await isLeadershipElectionFreezeActive(db, party, currentTurn);

    const items = rows.map((r) => {
      // The viewer's slot for THIS row — null if they can't approve at
      // all (not an officer, or a Request Funds row they themselves
      // requested). Helper bakes in self-exclusion for request type.
      const viewerSlot = getApproverSlotForRow(party, r, myCharOid);
      // `getApproverSlotForRow` only ever returns an EMPTY slot, so this
      // is really just "did it find one"; kept explicit so the flag
      // still reads as a guard rather than a restatement.
      const slotAlreadyFilled = viewerSlot == null ? true : !!r[approvalFieldForSlot(viewerSlot)];
      const rowComplete = isPendingTransactionComplete(r);
      const canApprove = viewerSlot != null && !slotAlreadyFilled && !rowComplete && !freezeActive;
      const canCancel = r.proposedBy.toString() === myChar;

      const mode = r.approvalModeAtPropose ?? "double";

      return {
        id: r._id.toString(),
        type: r.type,
        amount: r.amount,
        approvalMode: mode,
        proposedBy: r.proposedBy.toString(),
        proposedByName: charNameById.get(r.proposedBy.toString()) ?? "Unknown",
        proposedAtTurn: r.proposedAtTurn,
        proposedAt: r.proposedAt.toISOString(),
        expiresAtTurn: r.expiresAtTurn,
        note: r.note ?? null,
        recipient: r.targetCharacterId
          ? {
              kind: "character" as const,
              id: r.targetCharacterId.toString(),
              name: charNameById.get(r.targetCharacterId.toString()) ?? "Unknown",
            }
          : r.targetStateId
            ? {
                kind: "state" as const,
                id: r.targetStateId,
                name: stateNameById.get(r.targetStateId) ?? r.targetStateId,
              }
            : r.targetGroupId
              ? {
                  kind: "pac" as const,
                  id: r.targetGroupId.toString(),
                  name: `${party.name} PAC`,
                }
              : null,
        treasurerApproval: r.treasurerApproval
          ? {
              characterId: r.treasurerApproval.characterId.toString(),
              characterName:
                charNameById.get(r.treasurerApproval.characterId.toString()) ?? "Unknown",
              approvedAt: r.treasurerApproval.approvedAt.toISOString(),
            }
          : null,
        leadershipApproval: r.leadershipApproval
          ? {
              characterId: r.leadershipApproval.characterId.toString(),
              characterName:
                charNameById.get(r.leadershipApproval.characterId.toString()) ?? "Unknown",
              approvedAt: r.leadershipApproval.approvedAt.toISOString(),
            }
          : null,
        fundsApprovalMethod: r.fundsApprovalMethod ?? null,
        fundsApprovalThreshold: r.fundsApprovalThreshold ?? null,
        fundsVoteApproved: r.fundsVoteApproved ?? false,
        fundsPolicyApprover: r.fundsPolicyApproval
          ? (charNameById.get(r.fundsPolicyApproval.characterId.toString()) ?? "Unknown")
          : null,
        canApprove,
        canCancel,
      };
    });

    return NextResponse.json({
      items,
      currencyCode: getSeedCurrencyCode(
        countryId,
        (await getGameStatePreset(db)) ?? DEFAULT_SEED_PRESET
      ),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
