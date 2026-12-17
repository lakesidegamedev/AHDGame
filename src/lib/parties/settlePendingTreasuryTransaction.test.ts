vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  boundSession: () => ({}),
}));
import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { NextResponse } from "next/server";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PendingTreasuryTransaction } from "@/lib/db/types/pendingTreasuryTransaction";
import { settlePendingTreasuryTransaction } from "./settlePendingTreasuryTransaction";
import { executeSendToMember } from "@/lib/treasury/executeSendToMember";

vi.mock("@/lib/time/gameTime", () => ({ getGameTime: async () => ({ currentTurn: 10 }) }));
vi.mock("@/lib/db/collections", () => ({ getPartyBudgetCollection: async () => ({}) }));
vi.mock("@/lib/partyBudgetGuards", () => ({ findPartyBudgetForScope: async () => null }));
vi.mock("@/lib/partyTreasuryPlan", () => ({ wouldTriggerTreasuryReserveOverride: () => false }));
vi.mock("@/lib/treasury/executeSendToMember", () => ({
  executeSendToMember: vi.fn(async () => ({
    ok: true,
    response: NextResponse.json({ success: true }),
  })),
}));

function fixture() {
  const db = createInMemoryDb();
  const partyId = new ObjectId(),
    txnId = new ObjectId(),
    proposer = new ObjectId(),
    voter = new ObjectId(),
    target = new ObjectId();
  const party = {
    _id: partyId,
    countryId: "US",
    sequentialId: 1,
    name: "Party",
    treasury: 1000,
  } as PoliticalParty;
  const row = {
    _id: txnId,
    partyId,
    countryId: "US",
    type: "request",
    amount: 100,
    targetCharacterId: target,
    proposedBy: proposer,
    status: "open",
    approvalModeAtPropose: "single",
    fundsApprovalMethod: "committee_vote",
    fundsVoteApproved: true,
    fundsVoteProposalId: new ObjectId(),
    fundsVoteExpiresAt: new Date(Date.now() + 60_000),
    expiresAtTurn: 20,
  } as PendingTreasuryTransaction;
  db.seed("politicalParties", [{ ...party }]);
  db.seed("pendingTreasuryTransactions", [{ ...row }]);
  db.seed("characters", [{ _id: target, name: "Member" }]);
  const args = {
    db: db as unknown as Db,
    party,
    countryId: "US" as const,
    ready: row,
    user: {
      character: { _id: voter, name: "Voter" },
      userId: new ObjectId().toString(),
      username: "voter",
    },
    releaseClaimedSlot: vi.fn(async () => {}),
    now: new Date(),
  };
  return { db, args, row };
}

describe("guarded treasury settlement", () => {
  it("pays once when a vote and an officer race to settle", async () => {
    vi.mocked(executeSendToMember).mockClear();
    const f = fixture();
    await Promise.all([
      settlePendingTreasuryTransaction(f.args),
      settlePendingTreasuryTransaction(f.args),
    ]);
    expect(executeSendToMember).toHaveBeenCalledTimes(1);
    expect(
      (await f.db.collection("pendingTreasuryTransactions").findOne({ _id: f.row._id }))?.status
    ).toBe("approved");
  });
  it("refuses a defunct party from the current database state", async () => {
    vi.mocked(executeSendToMember).mockClear();
    const f = fixture();
    await f.db
      .collection("politicalParties")
      .updateOne({ _id: f.args.party._id }, { $set: { isDefunct: true } });
    const response = await settlePendingTreasuryTransaction(f.args);
    expect(response.status).toBe(400);
    expect(executeSendToMember).not.toHaveBeenCalled();
    expect(
      (await f.db.collection("pendingTreasuryTransactions").findOne({ _id: f.row._id }))?.status
    ).toBe("open");
  });
  it("does not execute a cancelled or expired linked transaction", async () => {
    vi.mocked(executeSendToMember).mockClear();
    const f = fixture();
    await f.db
      .collection("pendingTreasuryTransactions")
      .updateOne({ _id: f.row._id }, { $set: { status: "cancelled" } });
    await settlePendingTreasuryTransaction(f.args);
    expect(executeSendToMember).not.toHaveBeenCalled();
    const g = fixture();
    await g.db
      .collection("pendingTreasuryTransactions")
      .updateOne(
        { _id: g.row._id },
        { $set: { expiresAtTurn: 1, fundsVoteExpiresAt: new Date(Date.now() - 1000) } }
      );
    await settlePendingTreasuryTransaction(g.args);
    expect(executeSendToMember).not.toHaveBeenCalled();
  });
  it("does not pay from a stale read after a required signature is released", async () => {
    vi.mocked(executeSendToMember).mockClear();
    const f = fixture();
    f.args.ready.treasurerApproval = { characterId: new ObjectId(), approvedAt: new Date() };
    await settlePendingTreasuryTransaction(f.args);
    expect(executeSendToMember).not.toHaveBeenCalled();
  });
});

it("preserves the settlement error when releasing the claim also fails", async () => {
  const f = fixture();
  vi.mocked(executeSendToMember).mockRejectedValueOnce(new Error("settlement failed"));
  f.args.releaseClaimedSlot.mockRejectedValueOnce(new Error("release failed"));
  await expect(settlePendingTreasuryTransaction(f.args)).rejects.toThrow("settlement failed");
});
