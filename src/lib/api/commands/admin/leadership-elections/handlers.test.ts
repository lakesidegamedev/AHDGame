import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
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

describe("admin leadership collection selection", () => {
  describe.each(usCases)("$type", ({ type, role, electionKey, prefix }) => {
    it.each(["pass", "fail", "cancel"])("routes %s to the matching collections", async (action) => {
      const nominations = db.collection(`${prefix}Nominations`);
      const elections = db.collection(`${prefix}Elections`);
      nominations.findOne.mockResolvedValue({
        _id: winnerId,
        nomineeId,
        nomineeName: "Nominee",
        nomineeParty: "1",
      });
      db.collection.mockClear();

      const response = await post({
        type,
        role,
        electionId,
        action,
        winnerId: winnerId.toHexString(),
      });
      expect(response.status).toBe(200);
      const updatedAt = expect.any(Date);
      expect(elections.updateOne).toHaveBeenCalledExactlyOnceWith(
        { _id: electionKey },
        { $set: { status: action === "cancel" ? "cancelled" : "closed", updatedAt } }
      );
      expect(nominations.updateMany).toHaveBeenCalledExactlyOnceWith(
        {
          ...(action === "pass" ? { _id: { $ne: winnerId } } : {}),
          ...(role ? { role } : {}),
          status: { $nin: ["confirmed", "failed", "cancelled"] },
        },
        { $set: { status: action === "cancel" ? "cancelled" : "failed", updatedAt } }
      );
      expect(db.collection).toHaveBeenCalledWith(`${prefix}Nominations`);
      expect(db.collection).toHaveBeenCalledWith(`${prefix}Elections`);
      if (action === "pass") {
        expect(nominations.findOne).toHaveBeenCalledExactlyOnceWith({
          _id: winnerId,
          ...(role ? { role } : {}),
        });
        expect(nominations.updateOne).toHaveBeenCalledExactlyOnceWith(
          { _id: winnerId },
          { $set: { status: "confirmed", updatedAt } }
        );
        expect(mocks.markCongressLeadershipHeld).toHaveBeenCalledWith(
          db,
          nomineeId.toHexString(),
          expect.any(Date)
        );
      }
    });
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
