import { expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { settlePendingTreasuryTransaction } from "./settlePendingTreasuryTransaction";
import { reconcileFundsVoteSettlements } from "./reconcileFundsVoteSettlements";

vi.mock("@/lib/api/requirePlayerTransfers", () => ({
  requirePlayerTransfersEnabled: async () => null,
}));
vi.mock("./settlePendingTreasuryTransaction", () => ({
  settlePendingTreasuryTransaction: vi.fn(async () => ({})),
}));

it("retries ready votes from their saved audit identity without a live voter or user", async () => {
  const db = createInMemoryDb();
  const partyId = new ObjectId(),
    proposer = new ObjectId(),
    voter = new ObjectId();
  const actor = {
    characterId: voter,
    characterName: "Former voter",
    username: "former",
    userId: new ObjectId().toString(),
  };
  db.seed("gameState", [{ _id: "current", isProcessing: true }]);
  db.seed("politicalParties", [
    { _id: partyId, name: "Party", sequentialId: 1, countryId: "US", treasury: 1000 },
  ]);
  db.seed("nationalPartyElections", []);
  db.seed("pendingTreasuryTransactions", [
    {
      _id: new ObjectId(),
      partyId,
      countryId: "US",
      type: "request",
      proposedBy: proposer,
      status: "open",
      amount: 100,
      expiresAtTurn: 200,
      approvalModeAtPropose: "single",
      fundsApprovalMethod: "committee_vote",
      fundsVoteApproved: true,
      fundsVoteNeedsSettlement: true,
      fundsVoteActor: actor,
    },
  ]);
  await reconcileFundsVoteSettlements(db as unknown as Db, 100);
  expect(settlePendingTreasuryTransaction).not.toHaveBeenCalled();
  await db.collection("gameState").updateOne({ _id: "current" }, { $set: { isProcessing: false } });
  await reconcileFundsVoteSettlements(db as unknown as Db, 100);
  expect(settlePendingTreasuryTransaction).toHaveBeenCalledOnce();
  expect(vi.mocked(settlePendingTreasuryTransaction).mock.calls[0][0].user).toEqual({
    character: { _id: voter, name: "Former voter" },
    userId: actor.userId,
    username: "former",
  });
});
