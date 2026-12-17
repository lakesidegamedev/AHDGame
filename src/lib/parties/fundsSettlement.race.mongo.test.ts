import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MongoClient, ObjectId, type Db } from "mongodb";
import { NextResponse } from "next/server";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PendingTreasuryTransaction } from "@/lib/db/types/pendingTreasuryTransaction";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { initializeLocalReplicaSet } from "@/lib/singleplayer/prepareManagedMongo";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { executeSendToMember } from "@/lib/treasury/executeSendToMember";
import { settlePendingTreasuryTransaction } from "./settlePendingTreasuryTransaction";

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

describe.runIf(REAL_MONGO_ENABLED)("funding settlement race on isolated Mongo", () => {
  let fixture: IsolatedMongod;
  beforeAll(async () => {
    fixture = await startIsolatedMongod("ahd-funds-race-", { replicaSet: "ahd-local" });
    await initializeLocalReplicaSet(fixture.client.db("admin").admin(), new URL(fixture.uri).host);
  }, 120_000);
  afterAll(async () => {
    await stopIsolatedMongod(fixture);
  }, 120_000);
  it("pays once across competing independent clients", async () => {
    const partyId = new ObjectId(),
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
    const ready = {
      _id: new ObjectId(),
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
    await fixture.db.collection("politicalParties").insertOne(party);
    await fixture.db.collection("pendingTreasuryTransactions").insertOne(ready);
    await fixture.db.collection("characters").insertOne({ _id: target, name: "Member" });
    const clients = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const client = new MongoClient(fixture.uri);
        await client.connect();
        return client;
      })
    );
    try {
      await Promise.all(
        clients.map((client) =>
          settlePendingTreasuryTransaction({
            db: client.db(fixture.dbName) as Db,
            party,
            countryId: "US",
            ready,
            user: {
              character: { _id: voter, name: "Voter" },
              userId: new ObjectId().toString(),
              username: "voter",
            },
            releaseClaimedSlot: async () => {},
            now: new Date(),
          })
        )
      );
      expect(executeSendToMember).toHaveBeenCalledTimes(1);
      expect(
        (await fixture.db.collection("pendingTreasuryTransactions").findOne({ _id: ready._id }))
          ?.status
      ).toBe("approved");
      await settlePendingTreasuryTransaction({
        db: fixture.db,
        party,
        countryId: "US",
        ready,
        user: {
          character: { _id: voter, name: "Voter" },
          userId: new ObjectId().toString(),
          username: "voter",
        },
        releaseClaimedSlot: async () => {},
        now: new Date(),
      });
      expect(executeSendToMember).toHaveBeenCalledTimes(1);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
    }
  }, 60_000);
  async function newPending() {
    const partyId = new ObjectId(),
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
    const ready = {
      _id: new ObjectId(),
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
    await fixture.db.collection("politicalParties").insertOne(party);
    await fixture.db.collection("pendingTreasuryTransactions").insertOne(ready);
    await fixture.db.collection("characters").insertOne({ _id: target, name: "Member", funds: 0 });
    const releaseClaimedSlot = vi.fn(async () => {});
    const args = {
      db: fixture.db,
      party,
      countryId: "US" as const,
      ready,
      user: {
        character: { _id: voter, name: "Voter" },
        userId: new ObjectId().toString(),
        username: "voter",
      },
      releaseClaimedSlot,
      now: new Date(),
    };
    return { party, ready, target, args, releaseClaimedSlot };
  }

  it("rolls back the claim and partial payout after a crash before the final stamp", async () => {
    const f = await newPending();
    vi.mocked(executeSendToMember).mockImplementationOnce(async ({ db }) => {
      await db.collection("characters").updateOne({ _id: f.target }, { $inc: { funds: 100 } });
      throw new Error("crash before stamp");
    });
    await expect(settlePendingTreasuryTransaction(f.args)).rejects.toThrow("crash before stamp");
    expect(
      (await fixture.db.collection("pendingTreasuryTransactions").findOne({ _id: f.ready._id }))
        ?.status
    ).toBe("open");
    expect((await fixture.db.collection("characters").findOne({ _id: f.target }))?.funds).toBe(0);
  });

  it("preserves a nested typed refusal and releases the signature only after abort", async () => {
    const f = await newPending();
    vi.mocked(executeSendToMember).mockImplementationOnce(async ({ db }) =>
      withAtomicResult(db, async () => ({
        ok: false,
        response: NextResponse.json({ error: "Turn is processing" }, { status: 409 }),
      }))
    );
    f.releaseClaimedSlot.mockImplementation(async () => {
      expect(
        (await fixture.db.collection("pendingTreasuryTransactions").findOne({ _id: f.ready._id }))
          ?.status
      ).toBe("open");
    });
    const response = await settlePendingTreasuryTransaction(f.args);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "Turn is processing" });
    expect(f.releaseClaimedSlot).toHaveBeenCalledOnce();
  });

  it("refuses a party dissolved after the caller read it", async () => {
    const f = await newPending();
    await fixture.db
      .collection("politicalParties")
      .updateOne({ _id: f.party._id }, { $set: { isDefunct: true } });
    vi.mocked(executeSendToMember).mockClear();
    const response = await settlePendingTreasuryTransaction(f.args);
    expect(response.status).toBe(400);
    expect(executeSendToMember).not.toHaveBeenCalled();
    expect(
      (await fixture.db.collection("pendingTreasuryTransactions").findOne({ _id: f.ready._id }))
        ?.status
    ).toBe("open");
  });
});

describe.runIf(REAL_MONGO_ENABLED)("policy settlement on standalone Mongo", () => {
  let fixture: IsolatedMongod;
  beforeAll(async () => {
    fixture = await startIsolatedMongod("ahd-funds-standalone-");
  }, 60_000);
  afterAll(async () => {
    await stopIsolatedMongod(fixture);
  }, 60_000);
  it("fails closed without claiming or paying when transactions are unsupported", async () => {
    const partyId = new ObjectId(),
      target = new ObjectId();
    const party = {
      _id: partyId,
      countryId: "US",
      sequentialId: 1,
      name: "Party",
      treasury: 1000,
    } as PoliticalParty;
    const ready = {
      _id: new ObjectId(),
      partyId,
      countryId: "US",
      type: "request",
      amount: 100,
      targetCharacterId: target,
      proposedBy: new ObjectId(),
      status: "open",
      approvalModeAtPropose: "single",
      fundsApprovalMethod: "committee_vote",
      fundsVoteApproved: true,
      fundsVoteProposalId: new ObjectId(),
      fundsVoteExpiresAt: new Date(Date.now() + 60_000),
      expiresAtTurn: 20,
    } as PendingTreasuryTransaction;
    await fixture.db.collection("politicalParties").insertOne(party);
    await fixture.db.collection("pendingTreasuryTransactions").insertOne(ready);
    vi.mocked(executeSendToMember).mockClear();
    await expect(
      settlePendingTreasuryTransaction({
        db: fixture.db,
        party,
        countryId: "US",
        ready,
        user: {
          character: { _id: new ObjectId(), name: "Voter" },
          userId: new ObjectId().toString(),
          username: "voter",
        },
        releaseClaimedSlot: async () => {},
        now: new Date(),
      })
    ).rejects.toThrow();
    expect(executeSendToMember).not.toHaveBeenCalled();
    expect(
      (await fixture.db.collection("pendingTreasuryTransactions").findOne({ _id: ready._id }))
        ?.status
    ).toBe("open");
  }, 60_000);
});
