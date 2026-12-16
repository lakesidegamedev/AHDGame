import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { CAMPAIGN_ACTIVITY_HISTORY_CAP } from "@/lib/campaigns/constants/activityHistory";

vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireHumanSessionWithCharacter: vi.fn() }));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn().mockResolvedValue({ currentTurn: 200 }),
}));
vi.mock("@/lib/campaigns/access", () => ({
  isCampaignNomineeUser: vi.fn().mockResolvedValue(true),
}));

let db: MockDb;

const mockUserId = new ObjectId();
const mockCharacterId = new ObjectId();
const mockCampaignId = new ObjectId();
const mockElectionId = new ObjectId();
const ownCandidateId = new ObjectId();
const endorsedCandidateId = new ObjectId();

function makeMockUser() {
  return {
    userId: mockUserId.toString(),
    username: "testuser",
    email: "test@example.com",
    role: "user",
    isAdmin: false,
    hasCharacter: true,
    character: {
      _id: mockCharacterId,
      name: "Test Nominee",
      countryId: "US",
      actions: 10,
      funds: 100_000,
    },
  };
}

function makeRequest(candidateId: string) {
  return new Request(
    `http://localhost/api/campaigns/${mockCampaignId.toString()}/suspend-endorse`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ candidateId }),
    }
  );
}

/**
 * Wire up an active presidential nominee whose campaign can be suspended, with
 * a valid endorsement target. Shared so each test asserts on one write rather
 * than restating the whole fixture.
 */
async function setUpSuspendableCampaign() {
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

  const { requireHumanSessionWithCharacter } = await import("@/lib/api/requireAuth");
  vi.mocked(requireHumanSessionWithCharacter).mockResolvedValue({
    ok: true,
    user: makeMockUser(),
  } as never);

  db.collection("gameState");
  db.collection("campaigns");
  db.collection("elections");
  db.collection("electionCandidates");
  db.collection("playerEndorsements");

  db.collectionMocks.gameState!.findOne.mockResolvedValue({ _id: "current", currentTurn: 42 });

  db.collectionMocks.campaigns!.findOne.mockResolvedValue({
    _id: mockCampaignId,
    electionId: mockElectionId,
    candidateId: mockCharacterId,
    candidateIsNPP: false,
    status: "active",
  });
  db.collectionMocks.elections!.findOne.mockResolvedValue({
    _id: mockElectionId,
    electionType: "president",
    status: "active",
    countryId: "US",
    primaryEndTurn: 100,
    endTurn: 300,
  });
  db.collectionMocks
    .electionCandidates!.findOne.mockResolvedValueOnce({
      _id: ownCandidateId,
      electionId: mockElectionId,
      characterId: mockCharacterId,
      status: "active",
      campaignSuspended: false,
    })
    .mockResolvedValueOnce({
      _id: endorsedCandidateId,
      electionId: mockElectionId,
      characterId: new ObjectId(),
      characterName: "Endorsed Nominee",
      status: "active",
    });
  db.collectionMocks.electionCandidates!.updateOne.mockResolvedValue({ modifiedCount: 1 });
  db.collectionMocks.campaigns!.updateOne.mockResolvedValue({ modifiedCount: 1 });
}

describe("POST /api/campaigns/[id]/suspend-endorse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = Object.assign(createMockDb(), { client: createTransactionalMemoryDb().db.client });
  });

  it("suspends the nominee campaign and records the endorsement target", async () => {
    await setUpSuspendableCampaign();

    const { POST } = await import("./route");
    const res = await POST(makeRequest(endorsedCandidateId.toString()), {
      params: Promise.resolve({ id: mockCampaignId.toString() }),
    });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.endorsedCandidateName).toBe("Endorsed Nominee");
    expect(db.collectionMocks.electionCandidates!.updateOne).toHaveBeenCalledWith(
      { _id: ownCandidateId, status: "active", campaignSuspended: { $ne: true } },
      expect.objectContaining({
        $set: expect.objectContaining({
          campaignSuspended: true,
          endorsedElectionCandidateId: endorsedCandidateId,
          rallyTourActive: false,
        }),
      }),
      expect.objectContaining({ session: expect.anything() })
    );
    expect(db.collectionMocks.playerEndorsements!.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        characterId: mockCharacterId,
        electionId: mockElectionId,
        candidateId: endorsedCandidateId,
        isActive: true,
      }),
      expect.objectContaining({ session: expect.anything() })
    );
  });

  it("does not apply strength or Support after losing the suspension claim", async () => {
    await setUpSuspendableCampaign();
    db.collectionMocks.electionCandidates!.updateOne.mockResolvedValue({ modifiedCount: 0 });
    const { POST } = await import("./route");
    const res = await POST(makeRequest(endorsedCandidateId.toString()), {
      params: Promise.resolve({ id: mockCampaignId.toString() }),
    });
    expect(res.status).toBe(409);
    expect(db.collectionMocks.campaigns!.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.playerEndorsements!.insertOne).not.toHaveBeenCalled();
  });

  it("caps the activity entry it pushes at the shared history cap", async () => {
    await setUpSuspendableCampaign();

    const { POST } = await import("./route");
    await POST(makeRequest(endorsedCandidateId.toString()), {
      params: Promise.resolve({ id: mockCampaignId.toString() }),
    });

    const update = db.collectionMocks.campaigns!.updateOne.mock.calls[0][1] as {
      $push: { activityHistory: { $each: unknown[]; $slice: number } };
    };
    expect(update.$push.activityHistory.$slice).toBe(-CAMPAIGN_ACTIVITY_HISTORY_CAP);
    expect(update.$push.activityHistory.$each).toHaveLength(1);
  });
});

const mongoUri = process.env.FEDERATION_TEST_MONGO_URI;
describe.skipIf(!mongoUri)("suspension and withdrawal on isolated Mongo", () => {
  it("transfers strength once and withdrawal reverses only the capped Support gain", async () => {
    const { MongoClient } = await import("mongodb");
    const { getDb } = await import("@/lib/mongodb");
    const { requireHumanSessionWithCharacter } = await import("@/lib/api/requireAuth");
    const { POST } = await import("./route");
    const { DELETE, POST: postOrdinaryEndorsement } =
      await import("@/lib/api/commands/elections/[id]/endorse/handlers");
    const address = new URL(mongoUri!);
    if (!["127.0.0.1", "localhost"].includes(address.hostname)) {
      throw new Error("Isolated loopback Mongo required");
    }
    const client = await new MongoClient(mongoUri!).connect();
    const db = client.db(`ahd_test_suspend_endorse_${new ObjectId()}`);
    const targetCharacterId = new ObjectId();
    const targetCampaignId = new ObjectId();
    const priorEndorseeId = new ObjectId();
    try {
      vi.mocked(getDb).mockResolvedValue(db);
      vi.mocked(requireHumanSessionWithCharacter).mockResolvedValue({
        ok: true,
        user: makeMockUser(),
      } as never);
      await db.collection("campaigns").insertMany([
        {
          _id: mockCampaignId,
          electionId: mockElectionId,
          candidateId: mockCharacterId,
          campaignStrength: 80,
        },
        {
          _id: targetCampaignId,
          electionId: mockElectionId,
          candidateId: targetCharacterId,
          campaignStrength: 10,
        },
      ]);
      await db.collection("elections").insertOne({
        _id: mockElectionId,
        electionType: "president",
        status: "active",
        countryId: "US",
        primaryEndTurn: 100,
        endTurn: 300,
      });
      const candidates = db.collection("electionCandidates");
      await candidates.insertMany([
        {
          _id: ownCandidateId,
          electionId: mockElectionId,
          characterId: mockCharacterId,
          characterName: "Nominee",
          status: "active",
        },
        {
          _id: endorsedCandidateId,
          electionId: mockElectionId,
          characterId: targetCharacterId,
          characterName: "Endorsee",
          status: "active",
          support: 99,
        },
        {
          _id: priorEndorseeId,
          electionId: mockElectionId,
          characterId: new ObjectId(),
          characterName: "Prior endorsee",
          status: "active",
          support: 98,
        },
      ]);
      const ordinary = await postOrdinaryEndorsement(makeRequest(String(priorEndorseeId)), {
        params: Promise.resolve({ id: String(mockElectionId) }),
      });
      expect(ordinary.status).toBe(200);
      expect(await candidates.findOne({ _id: priorEndorseeId })).toMatchObject({ support: 100 });
      const endorse = () =>
        POST(makeRequest(String(endorsedCandidateId)), {
          params: Promise.resolve({ id: String(mockCampaignId) }),
        });
      const responses = await Promise.all([endorse(), endorse()]);
      expect(responses.filter((response) => response.ok)).toHaveLength(1);
      expect(await db.collection("campaigns").findOne({ _id: mockCampaignId })).toMatchObject({
        campaignStrength: 60,
      });
      expect(await db.collection("campaigns").findOne({ _id: targetCampaignId })).toMatchObject({
        campaignStrength: 30,
      });
      expect(await candidates.findOne({ _id: priorEndorseeId })).toMatchObject({ support: 98 });
      expect(await candidates.findOne({ _id: endorsedCandidateId })).toMatchObject({
        support: 100,
      });
      expect(await db.collection("playerEndorsements").findOne({ isActive: true })).toMatchObject({
        supportDeltas: [{ candidateId: endorsedCandidateId, delta: 1 }],
      });
      const withdrawn = await DELETE(new Request("http://localhost", { method: "DELETE" }), {
        params: Promise.resolve({ id: String(mockElectionId) }),
      });
      expect(withdrawn.status).toBe(200);
      expect(await candidates.findOne({ _id: endorsedCandidateId })).toMatchObject({ support: 99 });
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  });
});
