import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getAuthUser: vi.fn(),
  getCurrentTurn: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth", () => ({
  getAuthUser: mocks.getAuthUser,
}));

vi.mock("@/lib/currentTurn", () => ({
  getCurrentTurn: mocks.getCurrentTurn,
}));

import { GET } from "./route";

describe("GET /api/prospecting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthUser.mockResolvedValue(null);
    mocks.getCurrentTurn.mockResolvedValue(558);
  });

  it("resolves sequential corporationId as well as ObjectId and enriches corporationName", async () => {
    const db = createInMemoryDb();
    const corpId = new ObjectId();
    db.seed("corporations", [
      {
        _id: corpId,
        sequentialId: 42,
        name: "Keystone Mining Co",
        userId: new ObjectId(),
      },
    ]);
    db.seed("prospectingSurveys", [
      {
        _id: new ObjectId(),
        initiatorType: "corporation",
        corporationId: corpId,
        initiatorUserId: "user-secret-1",
        countryId: "US",
        stateId: "PA",
        resource: "iron",
        startedTurn: 555,
        completesTurn: 561,
        costAnchor: 500_000,
        status: "active",
      },
    ]);
    mocks.getDb.mockResolvedValue(db);

    const res = await GET(
      new Request("http://localhost/api/prospecting?stateId=PA&corporationId=42")
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.currentTurn).toBe(558);
    expect(json.active).toHaveLength(1);
    expect(json.active[0]).toMatchObject({
      corporationId: corpId.toHexString(),
      corporationName: "Keystone Mining Co",
      stateId: "PA",
      resource: "iron",
      startedTurn: 555,
      completesTurn: 561,
    });
    expect(json.active[0].initiatorUserId).toBeUndefined();
  });

  it("rejects malformed corporationId with 400", async () => {
    const db = createInMemoryDb();
    mocks.getDb.mockResolvedValue(db);

    const res = await GET(new Request("http://localhost/api/prospecting?corporationId=not-an-id"));
    expect(res.status).toBe(400);
  });

  it("returns both corporate and government surveys in a state plus signed-in user surveys across states when includeMine=1", async () => {
    const db = createInMemoryDb();
    const userId = new ObjectId().toHexString();
    const myCorpId = new ObjectId();
    const otherCorpId = new ObjectId();

    db.seed("corporations", [
      {
        _id: myCorpId,
        sequentialId: 7,
        name: "Keystone Mining Co",
        userId: new ObjectId(userId),
      },
      {
        _id: otherCorpId,
        sequentialId: 8,
        name: "Rival Ore Works",
        userId: new ObjectId(),
      },
    ]);

    const paCorpSurveyId = new ObjectId();
    const txTreasurySurveyId = new ObjectId();
    const paRivalSurveyId = new ObjectId();

    db.seed("prospectingSurveys", [
      {
        _id: paCorpSurveyId,
        initiatorType: "corporation",
        corporationId: myCorpId,
        initiatorUserId: userId,
        countryId: "US",
        stateId: "PA",
        resource: "iron",
        startedTurn: 556,
        completesTurn: 562,
        costAnchor: 500_000,
        status: "active",
      },
      {
        _id: txTreasurySurveyId,
        initiatorType: "national_government",
        initiatorUserId: userId,
        countryId: "US",
        stateId: "TX",
        resource: "oil",
        startedTurn: 555,
        completesTurn: 561,
        costAnchor: 500_000,
        status: "active",
      },
      {
        _id: paRivalSurveyId,
        initiatorType: "corporation",
        corporationId: otherCorpId,
        initiatorUserId: "other-user",
        countryId: "US",
        stateId: "PA",
        resource: "timber",
        startedTurn: 557,
        completesTurn: 563,
        costAnchor: 500_000,
        status: "active",
      },
    ]);

    mocks.getDb.mockResolvedValue(db);
    mocks.getAuthUser.mockResolvedValue({ userId });

    const res = await GET(
      new Request("http://localhost/api/prospecting?stateId=PA&countryId=US&includeMine=1")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const json = await res.json();
    // State-scoped list includes all active surveys in PA
    expect(json.active.map((s: { _id: string }) => s._id)).toEqual([
      paCorpSurveyId.toHexString(),
      paRivalSurveyId.toHexString(),
    ]);
    // Viewer's own list includes BOTH the CEO survey in PA and the Treasury Secretary survey in TX
    expect(json.mine.active.map((s: { _id: string }) => s._id)).toEqual([
      txTreasurySurveyId.toHexString(),
      paCorpSurveyId.toHexString(),
    ]);
    expect(json.mine.active[0]).toMatchObject({
      initiatorType: "national_government",
      stateId: "TX",
      resource: "oil",
    });
    expect(json.mine.active[1]).toMatchObject({
      initiatorType: "corporation",
      corporationName: "Keystone Mining Co",
      stateId: "PA",
      resource: "iron",
    });
    // Never leaks initiatorUserId even on mine rows
    for (const row of [...json.active, ...json.mine.active]) {
      expect(row.initiatorUserId).toBeUndefined();
    }
  });

  it("returns empty mine lists when includeMine=1 is called unauthenticated", async () => {
    const db = createInMemoryDb();
    db.seed("prospectingSurveys", [
      {
        _id: new ObjectId(),
        initiatorType: "national_government",
        initiatorUserId: "user-1",
        countryId: "US",
        stateId: "TX",
        resource: "oil",
        startedTurn: 555,
        completesTurn: 561,
        costAnchor: 500_000,
        status: "active",
      },
    ]);
    mocks.getDb.mockResolvedValue(db);
    mocks.getAuthUser.mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/prospecting?includeMine=1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.active).toHaveLength(1);
    expect(json.mine).toEqual({ active: [], resolved: [] });
  });
});
