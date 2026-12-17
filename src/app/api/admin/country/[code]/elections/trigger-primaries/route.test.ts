import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/turnSystem", () => ({ recordPrimarySnapshots: vi.fn().mockResolvedValue(0) }));
vi.mock("@/lib/turn/primaryResolution", () => ({
  resolvePrimariesIfNeeded: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn().mockResolvedValue({ currentTurn: 100, effectiveNow: new Date() }),
}));

describe("US presidential trigger", () => {
  let db: MockDb;
  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    vi.mocked(requireAdmin).mockResolvedValue({ ok: true, admin: { username: "admin" } } as never);
  });
  it("closes the selected primary and delegates nomination to the shared resolver", async () => {
    const id = new ObjectId();
    db.collection("elections");
    db.collectionMocks.elections.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: id,
          countryId: "US",
          electionType: "president",
          status: "active",
          usDualNominationPending: true,
        },
      ]),
    });
    db.collection("electionCandidates");
    db.collectionMocks.electionCandidates.findOne.mockResolvedValue(null);
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/admin/country/us/elections/trigger-primaries", {
        method: "POST",
      }),
      { params: Promise.resolve({ code: "us" }) }
    );
    expect(response.status).toBe(200);
    expect(db.collectionMocks.elections.updateMany).toHaveBeenCalledWith(
      { _id: { $in: [id] } },
      expect.objectContaining({ $set: expect.objectContaining({ primaryEndTurn: 100 }) })
    );
    const { resolvePrimariesIfNeeded } = await import("@/lib/turn/primaryResolution");
    expect(resolvePrimariesIfNeeded).toHaveBeenCalledWith(expect.any(Date), 100, {
      electionIds: [id],
    });
  }, 30000);

  it("keeps an unmarked standalone presidential primary on the legacy route", async () => {
    const id = new ObjectId();
    db.collection("elections");
    db.collectionMocks.elections.find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { _id: id, countryId: "US", electionType: "president", status: "active" },
        ]),
    });
    db.collection("electionCandidates");
    db.collectionMocks.electionCandidates.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/admin/country/us/elections/trigger-primaries", {
        method: "POST",
      }),
      { params: Promise.resolve({ code: "us" }) }
    );
    expect(response.status).toBe(200);
    const { resolvePrimariesIfNeeded } = await import("@/lib/turn/primaryResolution");
    expect(resolvePrimariesIfNeeded).not.toHaveBeenCalled();
  }, 30000);
});
