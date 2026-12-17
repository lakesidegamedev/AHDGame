import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  requireAdmin: vi.fn(),
  markCongressLeadershipHeld: vi.fn(),
  tallyCommonsSeatsByParty: vi.fn(),
  getLargestParty: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/wiki/markCongressLeadership", () => ({
  markCongressLeadershipHeld: mocks.markCongressLeadershipHeld,
}));
vi.mock("@/lib/countries/uk/governmentFormation", () => ({
  tallyCommonsSeatsByParty: mocks.tallyCommonsSeatsByParty,
  getLargestParty: mocks.getLargestParty,
}));

import { POST } from "./handlers";

let db: MockDb;
const winnerId = new ObjectId();
const nomineeId = new ObjectId();
const electionId = new ObjectId().toHexString();

beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  mocks.getDb.mockResolvedValue(db);
  mocks.requireAdmin.mockResolvedValue({ ok: true });
  mocks.markCongressLeadershipHeld.mockResolvedValue(undefined);
  mocks.tallyCommonsSeatsByParty.mockResolvedValue({ "1": 300 });
  mocks.getLargestParty.mockReturnValue("1");
});

function post(body: Record<string, unknown>) {
  return POST(
    new Request("http://localhost/api/admin/leadership-elections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

const usCases = [
  { type: "speaker", role: undefined, electionKey: "current", prefix: "speaker" },
  {
    type: "house_leadership",
    role: "majority_leader",
    electionKey: "majority_leader",
    prefix: "houseLeadership",
  },
  {
    type: "senate_leadership",
    role: "pro_tempore",
    electionKey: "pro_tempore",
    prefix: "senateLeadership",
  },
];

async function votingBallot(prefix: string, electionKey: string, role?: string) {
  const { db: transactionDb, memory } = createTransactionalMemoryDb();
  mocks.getDb.mockResolvedValue(transactionDb);
  const elections = memory.collection(`${prefix}Elections`);
  const nominations = memory.collection(`${prefix}Nominations`);
  const leaders = memory.collection("congressLeaders");
  const startedAt = new Date("2026-04-01T00:00:00Z");
  const competingId = new ObjectId();
  const staleId = new ObjectId();
  await elections.insertOne({ _id: electionKey, status: "voting", startedAt });
  await nominations.insertMany([
    {
      _id: winnerId,
      role,
      status: "voting",
      createdAt: startedAt,
      nomineeId,
      nomineeName: "Nominee",
    },
    { _id: competingId, role, status: "open", createdAt: startedAt },
    { _id: staleId, role, status: "open", createdAt: new Date("2026-03-31T23:59:59Z") },
  ]);
  return { db: transactionDb, elections, nominations, leaders, competingId, staleId };
}

describe("admin leadership collection selection", () => {
  describe.each(usCases)("$type", ({ type, role, electionKey, prefix }) => {
    it.each(["fail", "cancel"])("routes %s to the matching collections", async (action) => {
      const nominations = db.collection(`${prefix}Nominations`);
      const elections = db.collection(`${prefix}Elections`);
      db.collection.mockClear();

      const response = await post({
        type,
        role,
        electionId: electionKey,
        action,
      });
      expect(response.status).toBe(200);
      const updatedAt = expect.any(Date);
      expect(elections.updateOne).toHaveBeenCalledExactlyOnceWith(
        { _id: electionKey },
        { $set: { status: action === "cancel" ? "cancelled" : "closed", updatedAt } }
      );
      expect(nominations.updateMany).toHaveBeenCalledExactlyOnceWith(
        {
          ...(role ? { role } : {}),
          status: { $nin: ["confirmed", "failed", "cancelled"] },
        },
        { $set: { status: action === "cancel" ? "cancelled" : "failed", updatedAt } }
      );
      expect(db.collection).toHaveBeenCalledWith(`${prefix}Nominations`);
      expect(db.collection).toHaveBeenCalledWith(`${prefix}Elections`);
    });

    it("confirms only the current ballot and projects the wiki after commit", async () => {
      const fixture = await votingBallot(prefix, electionKey, role);
      const { elections, nominations, leaders, competingId, staleId } = fixture;

      const response = await post({
        type,
        role,
        electionId: electionKey,
        action: "pass",
        winnerId: winnerId.toHexString(),
      });

      expect(response.status).toBe(200);
      expect(await elections.findOne({ _id: electionKey })).toMatchObject({ status: "closed" });
      expect(await nominations.findOne({ _id: winnerId })).toMatchObject({ status: "confirmed" });
      expect(await nominations.findOne({ _id: competingId })).toMatchObject({ status: "failed" });
      expect(await nominations.findOne({ _id: staleId })).toMatchObject({ status: "open" });
      expect(await leaders.findOne({ characterId: nomineeId })).not.toBeNull();
      expect(mocks.markCongressLeadershipHeld).toHaveBeenCalledExactlyOnceWith(
        fixture.db,
        nomineeId.toHexString(),
        expect.any(Date)
      );
    });
  });

  it("rejects a pass for a different election key", async () => {
    const nominations = db.collection("houseLeadershipNominations");
    nominations.findOne.mockResolvedValue({
      _id: winnerId,
      nomineeId,
      nomineeName: "Nominee",
    });

    const response = await post({
      type: "house_leadership",
      role: "majority_leader",
      electionId: "minority_leader",
      action: "pass",
      winnerId: winnerId.toHexString(),
    });

    expect(response.status).toBe(400);
    expect(nominations.updateOne).not.toHaveBeenCalled();
    expect(mocks.markCongressLeadershipHeld).not.toHaveBeenCalled();
  });

  it("rejects a stale nomination after the same election key has reopened", async () => {
    const { elections, nominations, leaders, staleId } = await votingBallot("speaker", "current");

    const response = await post({
      type: "speaker",
      electionId: "current",
      action: "pass",
      winnerId: staleId.toHexString(),
    });

    expect(response.status).toBe(409);
    expect(await elections.findOne({ _id: "current" })).toMatchObject({ status: "voting" });
    expect(await nominations.findOne({ _id: staleId })).toMatchObject({ status: "open" });
    expect(await leaders.findOne({})).toBeNull();
    expect(mocks.markCongressLeadershipHeld).not.toHaveBeenCalled();
  });

  it("rolls back the ballot when the leader write fails", async () => {
    const { elections, nominations, leaders, competingId } = await votingBallot(
      "senateLeadership",
      "pro_tempore",
      "pro_tempore"
    );
    vi.spyOn(leaders, "updateOne").mockRejectedValueOnce(new Error("Leader write failed"));

    const response = await post({
      type: "senate_leadership",
      role: "pro_tempore",
      electionId: "pro_tempore",
      action: "pass",
      winnerId: winnerId.toHexString(),
    });

    expect(response.status).toBe(500);
    expect(await elections.findOne({ _id: "pro_tempore" })).toMatchObject({ status: "voting" });
    expect(await nominations.findOne({ _id: winnerId })).toMatchObject({ status: "voting" });
    expect(await nominations.findOne({ _id: competingId })).toMatchObject({ status: "open" });
    expect(await leaders.findOne({})).toBeNull();
    expect(mocks.markCongressLeadershipHeld).not.toHaveBeenCalled();
  });

  describe.each([
    ["confidence_vote", "confidenceVotes"],
    ["no_confidence_vote", "noConfidenceVotes"],
  ])("%s", (type, collectionName) => {
    it.each(["pass", "fail", "cancel"])("routes %s to its vote collection", async (action) => {
      const votes = db.collection(collectionName);
      votes.updateOne.mockResolvedValue({ matchedCount: 1 });
      const response = await post({ type, action, electionId });
      expect(response.status).toBe(200);
      expect(votes.updateOne).toHaveBeenCalledExactlyOnceWith(
        { _id: new ObjectId(electionId) },
        {
          $set: {
            status: action === "pass" ? "passed" : action === "fail" ? "failed" : "cancelled",
            closedAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
        }
      );
      expect(db.collectionMocks.governmentFormations.updateOne).toHaveBeenCalledWith(
        { activeVoteId: new ObjectId(electionId) },
        { $set: { activeVoteId: null, updatedAt: expect.any(Date) } }
      );
      if (type === "no_confidence_vote" && action === "pass") {
        expect(db.collectionMocks.cabinetMembers.deleteMany).toHaveBeenCalledWith({
          countryId: "UK",
        });
        expect(db.collectionMocks.ukCabinetCooldowns.deleteMany).toHaveBeenCalledWith({
          countryId: "UK",
        });
        expect(db.collectionMocks.characters.updateMany).toHaveBeenCalledWith(
          { "currentOffice.type": "primeMinister", countryId: "UK" },
          { $set: { currentOffice: null, updatedAt: expect.any(Date) } }
        );
      }
    });
  });
});
