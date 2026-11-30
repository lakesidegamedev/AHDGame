import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MongoClient, ObjectId, type Db } from "mongodb";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import { attemptResolution } from "./proposals";

vi.mock("./reconcileFundsVoteSettlements", () => ({ reconcileFundsVoteSettlements: vi.fn() }));

describe.runIf(REAL_MONGO_ENABLED)("funding vote race on an isolated replica set", () => {
  let fixture: IsolatedMongod;
  beforeAll(async () => {
    fixture = await startIsolatedMongod("ahd-funds-vote-", { replicaSet: "fundsVote" });
    const host = new URL(fixture.uri).host;
    await fixture.client
      .db("admin")
      .command({ replSetInitiate: { _id: "fundsVote", members: [{ _id: 0, host }] } });
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const hello = await fixture.client.db("admin").command({ hello: 1 });
      if (hello.isWritablePrimary) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Isolated replica set did not elect a primary");
  }, 60_000);
  afterAll(async () => {
    await stopIsolatedMongod(fixture);
  }, 60_000);

  it("commits one authorization for competing resolutions", async () => {
    const partyId = new ObjectId(),
      proposer = new ObjectId(),
      voter = new ObjectId(),
      recipient = new ObjectId(),
      transactionId = new ObjectId();
    const proposal = {
      _id: new ObjectId(),
      type: "fundsTransactionVote",
      status: "open",
      partyId,
      countryId: "US",
      proposedBy: proposer,
      createdAtTurn: 1,
      expiresAtTurn: 200,
      createdAt: new Date(Date.now() - 25 * 3600_000),
      updatedAt: new Date(),
      proposingVotes: [
        {
          voterId: voter,
          vote: "yes",
          votedAt: new Date(),
          audit: { userId: new ObjectId().toString(), username: "voter", characterName: "Voter" },
        },
      ],
      fundsTransactionVote: { transactionId, amount: 100, targetCharacterId: recipient },
    } as CommitteeProposal;
    await fixture.db.collection("politicalParties").insertOne({
      _id: partyId,
      countryId: "US",
      sequentialId: 1,
      committeeIds: [proposer, voter],
    });
    await fixture.db.collection("committeeProposals").insertOne(proposal);
    await fixture.db.collection("pendingTreasuryTransactions").insertOne({
      _id: transactionId,
      partyId,
      countryId: "US",
      status: "open",
      type: "request",
      amount: 100,
      targetCharacterId: recipient,
      proposedBy: proposer,
      approvalModeAtPropose: "single",
      fundsApprovalMethod: "committee_vote",
      fundsVoteProposalId: proposal._id,
      fundsVoteExpiresAt: new Date(Date.now() + 3600_000),
      expiresAtTurn: 300,
    });
    const clients = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const client = new MongoClient(fixture.uri);
        await client.connect();
        return client;
      })
    );
    try {
      await Promise.all(
        clients.map((client) => attemptResolution(client.db(fixture.dbName) as Db, proposal, 100))
      );
      expect(
        await fixture.db.collection("committeeProposals").findOne({ _id: proposal._id })
      ).toMatchObject({ status: "passed" });
      expect(
        await fixture.db.collection("pendingTreasuryTransactions").findOne({ _id: transactionId })
      ).toMatchObject({
        fundsVoteApproved: true,
        fundsVoteNeedsSettlement: true,
        fundsVoteActor: { characterId: voter },
      });
    } finally {
      await Promise.all(clients.map((client) => client.close()));
    }
  }, 60_000);
});
