import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { attemptResolution } from "./proposals";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";

vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: unknown, work: (db: unknown) => unknown) => work(db),
  afterCommit: (_db: unknown, work: () => unknown) => work(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));
vi.mock("./reconcileFundsVoteSettlements", () => ({ reconcileFundsVoteSettlements: vi.fn() }));

function setup(opts: { mismatch?: boolean; proposerOnly?: boolean } = {}) {
  const db = createInMemoryDb();
  const partyId = new ObjectId();
  const proposer = new ObjectId();
  const voter = new ObjectId();
  const transactionId = new ObjectId();
  const voteId = new ObjectId();
  const recipient = new ObjectId();
  const audit = { userId: new ObjectId().toString(), username: "voter", characterName: "Voter" };
  const proposal = {
    _id: voteId,
    type: "fundsTransactionVote",
    status: "open",
    partyId,
    countryId: "US",
    proposedBy: proposer,
    createdAt: new Date(Date.now() - 25 * 3600_000),
    updatedAt: new Date(),
    createdAtTurn: 1,
    expiresAtTurn: 200,
    proposingVotes: [
      { voterId: opts.proposerOnly ? proposer : voter, vote: "yes", votedAt: new Date(), audit },
    ],
    fundsTransactionVote: { transactionId, amount: 100, targetCharacterId: recipient },
  } as CommitteeProposal;
  db.seed("politicalParties", [
    { _id: partyId, countryId: "US", sequentialId: 1, committeeIds: [proposer, voter] },
  ]);
  db.seed("committeeProposals", [{ ...proposal }]);
  db.seed("pendingTreasuryTransactions", [
    {
      _id: transactionId,
      partyId,
      countryId: "US",
      type: "request",
      proposedBy: proposer,
      amount: opts.mismatch ? 101 : 100,
      targetCharacterId: recipient,
      status: "open",
      approvalModeAtPropose: "single",
      fundsApprovalMethod: "committee_vote",
      fundsVoteProposalId: voteId,
      fundsVoteExpiresAt: new Date(Date.now() + 3600_000),
      expiresAtTurn: 300,
    },
  ]);
  return { db, proposal, transactionId, voter, audit };
}

describe("funding vote resolution", () => {
  it("excludes the proposer from both the vote and the quorum", async () => {
    const f = setup({ proposerOnly: true });
    await attemptResolution(f.db as unknown as Db, f.proposal, 100);
    expect(
      (await f.db.collection("committeeProposals").findOne({ _id: f.proposal._id }))?.status
    ).toBe("open");
    expect(
      (await f.db.collection("pendingTreasuryTransactions").findOne({ _id: f.transactionId }))
        ?.fundsVoteApproved
    ).toBeUndefined();
  });
  it("rejects a vote whose linked transaction amount changed", async () => {
    const f = setup({ mismatch: true });
    await attemptResolution(f.db as unknown as Db, f.proposal, 100);
    expect(
      (await f.db.collection("committeeProposals").findOne({ _id: f.proposal._id }))?.status
    ).toBe("rejected");
    expect(
      (await f.db.collection("pendingTreasuryTransactions").findOne({ _id: f.transactionId }))
        ?.fundsVoteApproved
    ).toBeUndefined();
  });
  it("does not reject an accelerated-turn vote before its real-time window ends", async () => {
    const f = setup();
    const createdAt = new Date(Date.now() - 60_000);
    await f.db
      .collection("committeeProposals")
      .updateOne(
        { _id: f.proposal._id },
        { $set: { createdAt, proposingVotes: [], expiresAtTurn: 5 } }
      );
    await attemptResolution(f.db as unknown as Db, f.proposal, 100, { expired: true });
    expect(
      (await f.db.collection("committeeProposals").findOne({ _id: f.proposal._id }))?.status
    ).toBe("open");
  });
  it("does not authorize a cancelled transaction", async () => {
    const f = setup();
    await f.db
      .collection("pendingTreasuryTransactions")
      .updateOne({ _id: f.transactionId }, { $set: { status: "cancelled" } });
    await attemptResolution(f.db as unknown as Db, f.proposal, 100);
    const row = await f.db
      .collection("pendingTreasuryTransactions")
      .findOne({ _id: f.transactionId });
    expect(row?.fundsVoteApproved).toBeUndefined();
    expect(row?.status).toBe("cancelled");
  });
  it("records one durable ready authorization under competing resolutions", async () => {
    const f = setup();
    await Promise.all([
      attemptResolution(f.db as unknown as Db, f.proposal, 100),
      attemptResolution(f.db as unknown as Db, f.proposal, 100),
    ]);
    const row = await f.db
      .collection("pendingTreasuryTransactions")
      .findOne({ _id: f.transactionId });
    expect(row?.fundsVoteExpiresAt).toBeInstanceOf(Date);
    if (!(row?.fundsVoteExpiresAt instanceof Date)) throw new Error("Missing vote expiry");
    expect(row.fundsVoteExpiresAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(row).toMatchObject({
      fundsVoteApproved: true,
      fundsVoteNeedsSettlement: true,
      fundsVoteActor: { characterId: f.voter, ...f.audit },
    });
    expect(
      (await f.db.collection("committeeProposals").findOne({ _id: f.proposal._id }))?.status
    ).toBe("passed");
  });
});

it("sets and removes only the selected policy scope through committee resolution", async () => {
  const f = setup();
  await f.db
    .collection("politicalParties")
    .updateOne(
      { _id: f.proposal.partyId },
      { $set: { fundsApprovalPolicies: { request: { threshold: 99, method: "leadership" } } } }
    );
  const payload = { scope: "send", policy: { threshold: 1000, method: "leadership_or_committee" } };
  await f.db.collection("committeeProposals").updateOne(
    { _id: f.proposal._id },
    {
      $set: {
        type: "fundsApprovalPolicy",
        fundsApprovalPolicy: payload,
        proposingVotes: [
          ...f.proposal.proposingVotes,
          { voterId: f.proposal.proposedBy, vote: "yes", votedAt: new Date() },
        ],
      },
    }
  );
  await attemptResolution(
    f.db as unknown as Db,
    {
      ...f.proposal,
      type: "fundsApprovalPolicy",
      fundsApprovalPolicy: payload,
    } as CommitteeProposal,
    100
  );
  const party = await f.db.collection("politicalParties").findOne({ _id: f.proposal.partyId });
  expect(party?.fundsApprovalPolicies).toMatchObject({
    request: { threshold: 99 },
    send: { threshold: 1000, method: "leadership_or_committee" },
  });
  expect(party?.proposalCooldowns).toMatchObject({
    fundsApprovalPolicySend: { lockedUntilTurn: 196 },
  });
  expect(party?.proposalCooldowns).not.toHaveProperty("fundsApprovalPolicyRequest");
});

it("removes the selected policy without changing the other limit", async () => {
  const f = setup();
  await f.db.collection("politicalParties").updateOne(
    { _id: f.proposal.partyId },
    {
      $set: {
        fundsApprovalPolicies: {
          request: { threshold: 99, method: "leadership" },
          send: { threshold: 1000, method: "committee_vote" },
        },
      },
    }
  );
  const payload = { scope: "request" as const, policy: null };
  await f.db.collection("committeeProposals").updateOne(
    { _id: f.proposal._id },
    {
      $set: {
        type: "fundsApprovalPolicy",
        fundsApprovalPolicy: payload,
        proposingVotes: [
          ...f.proposal.proposingVotes,
          { voterId: f.proposal.proposedBy, vote: "yes", votedAt: new Date() },
        ],
      },
    }
  );
  await attemptResolution(
    f.db as unknown as Db,
    { ...f.proposal, type: "fundsApprovalPolicy", fundsApprovalPolicy: payload },
    100
  );
  const party = await f.db.collection("politicalParties").findOne({ _id: f.proposal.partyId });
  expect(party?.fundsApprovalPolicies).not.toHaveProperty("request");
  expect(party?.fundsApprovalPolicies).toMatchObject({
    send: { threshold: 1000, method: "committee_vote" },
  });
});
