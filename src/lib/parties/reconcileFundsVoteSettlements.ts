/**
 * Formal treasury votes make a request ready for the normal guarded settlement.
 * Open ready rows are retried after a restart or a temporary refusal.
 */
import type { Db, ObjectId } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import { logger } from "@/lib/observability/logger";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { pendingTreasuryTransactionsCollection } from "@/lib/db/repositories/pendingTreasuryTransactions";
import { nationalPartyElectionsCollection } from "@/lib/db/repositories/nationalPartyElections";
import { requirePlayerTransfersEnabled } from "@/lib/api/requirePlayerTransfers";
import { LEADERSHIP_FREEZE_TURNS } from "@/lib/parties/leadershipElectionFreeze";
import { isPendingTransactionComplete } from "@/lib/parties/pendingTreasuryTransactions";
import { settlePendingTreasuryTransaction } from "@/lib/parties/settlePendingTreasuryTransaction";

async function releaseVoteSettlement(db: Db, id: ObjectId): Promise<void> {
  await pendingTreasuryTransactionsCollection(db).updateOne(
    { _id: id, status: "executing" },
    { $unset: { executingAt: "" }, $set: { status: "open" } }
  );
}

export async function reconcileFundsVoteSettlements(
  db: Db,
  currentTurn: number,
  transactionId?: ObjectId
): Promise<void> {
  if (await requirePlayerTransfersEnabled(db)) return;
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { isProcessing: 1 } }
  );
  if (!game || game.isProcessing) return;
  const collection = pendingTreasuryTransactionsCollection(db);
  const rows = await collection
    .find({
      status: "open",
      fundsVoteNeedsSettlement: true,
      ...(transactionId ? { _id: transactionId } : {}),
    })
    .sort({ fundsVoteCheckedAt: 1, _id: 1 })
    .limit(100)
    .toArray();
  if (!rows.length) return;
  await collection.bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { _id: row._id, status: "open" },
        update: { $set: { fundsVoteCheckedAt: new Date() } },
      },
    }))
  );
  const parties = await politicalPartiesCollection(db)
    .find({ _id: { $in: rows.map((r) => r.partyId) } })
    .project<PoliticalParty>({
      _id: 1,
      countryId: 1,
      sequentialId: 1,
      name: 1,
      treasury: 1,
      chairId: 1,
      viceChairId: 1,
      treasurerId: 1,
      isDefunct: 1,
    })
    .toArray();
  const partyById = new Map(parties.map((party) => [party._id.toString(), party]));
  if (!parties.length) return;
  const elections = await nationalPartyElectionsCollection(db)
    .find({
      status: "voting",
      endTurn: { $lte: currentTurn + LEADERSHIP_FREEZE_TURNS },
      $or: parties.map((p) => ({ partyId: String(p.sequentialId), countryId: p.countryId })),
    })
    .project({ partyId: 1, countryId: 1 })
    .toArray();
  const frozen = new Set(elections.map((e) => `${e.countryId}:${e.partyId}`));
  for (const ready of rows) {
    if (!isPendingTransactionComplete(ready) || !ready.fundsVoteActor) continue;
    if (
      ready.expiresAtTurn <= currentTurn &&
      (!ready.fundsVoteExpiresAt || ready.fundsVoteExpiresAt.getTime() <= Date.now())
    )
      continue;
    const party = partyById.get(ready.partyId.toString());
    if (!party || party.isDefunct || frozen.has(`${party.countryId}:${party.sequentialId}`))
      continue;
    const actor = ready.fundsVoteActor;
    try {
      await settlePendingTreasuryTransaction({
        db,
        party,
        countryId: ready.countryId,
        ready,
        now: new Date(),
        user: {
          character: { _id: actor.characterId, name: actor.characterName },
          userId: actor.userId,
          username: actor.username,
        },
        releaseClaimedSlot: () => releaseVoteSettlement(db, ready._id),
      });
    } catch (error) {
      logger.error(
        "funds-vote-settlement",
        "Settlement failed; the guarded row remains available for recovery",
        error
      );
    }
  }
}
