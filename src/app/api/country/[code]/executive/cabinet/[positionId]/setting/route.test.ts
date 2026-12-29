import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: vi.fn() }));
vi.mock("@/lib/gameState", () => ({ getGameStateCore: vi.fn() }));
vi.mock("@/lib/api/headOfGovernment", () => ({
  getHeadOfGovernmentCharacterId: vi.fn().mockResolvedValue("head"),
}));
vi.mock("@/lib/cabinet/directives/headFence", () => ({ fenceDirectiveHead: vi.fn() }));
vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: vi.fn() }));
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => unknown) => work(_db),
}));

const { getDb } = await import("@/lib/mongodb");
const { requireAuth } = await import("@/lib/api/requireAuth");
const { getGameStateCore } = await import("@/lib/gameState");

describe("POST /api/country/[code]/executive/cabinet/[positionId]/setting", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireAuth).mockResolvedValue({
      ok: true,
      user: {
        isAdmin: false,
        character: { _id: "char_1" },
      },
    } as never);
    vi.mocked(getGameStateCore).mockResolvedValue({ currentTurn: 100 } as never);

    db.collection("cabinetMembers");
    db.collection("cabinetSettings");
    db.collection("cabinetDirectives");
    db.collectionMocks.cabinetDirectives.findOne.mockResolvedValue({ _id: "active" });
    db.collectionMocks.cabinetMembers.updateOne.mockResolvedValue({ matchedCount: 1 });
    db.collectionMocks.cabinetDirectives.find.mockReturnValue({
      limit: () => ({ toArray: async () => [] }),
    });
    db.collectionMocks.cabinetMembers.findOne.mockResolvedValue({
      characterId: "char_1",
    });
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue(null);
    db.collectionMocks.cabinetSettings.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
  });

  it("allows an acting secretary to change the department stance", async () => {
    db.collectionMocks.cabinetMembers.findOne.mockResolvedValue({
      characterId: "char_1",
      acting: true,
    });

    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");

    const response = await POST(
      new Request(
        "http://localhost/api/country/us/executive/cabinet/secretary_of_treasury/setting",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tierSetting: "expansionary" }),
        }
      ),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) }
    );

    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetSettings.updateOne).toHaveBeenCalledWith(
      { _id: "US_secretary_of_treasury" },
      { $set: expect.objectContaining({ tierSetting: "expansionary", lastChangedTurn: 100 }) },
      { upsert: true }
    );
  });

  it("allows tier setting changes when only allocation was changed this turn", async () => {
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({
      allocationPercents: { CA: 100 },
      lastAllocationChangedTurn: 100,
    });

    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");

    const response = await POST(
      new Request(
        "http://localhost/api/country/us/executive/cabinet/secretary_of_treasury/setting",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tierSetting: "expansionary" }),
        }
      ),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) }
    );

    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetSettings.updateOne).toHaveBeenCalledWith(
      { _id: "US_secretary_of_treasury" },
      expect.objectContaining({
        $set: expect.objectContaining({
          tierSetting: "expansionary",
          lastChangedTurn: 100,
        }),
      }),
      { upsert: true }
    );
  });

  it("allows tier setting after legacy allocation-only lastChangedTurn", async () => {
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({
      allocationPercents: { CA: 100 },
      lastChangedTurn: 100,
    });

    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");

    const response = await POST(
      new Request(
        "http://localhost/api/country/us/executive/cabinet/secretary_of_treasury/setting",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tierSetting: "expansionary" }),
        }
      ),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) }
    );

    expect(response.status).toBe(200);
  });

  it("blocks tier setting changes within the 12-turn cooldown", async () => {
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({
      tierSetting: "moderate",
      lastChangedTurn: 90,
    });

    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");

    const response = await POST(
      new Request(
        "http://localhost/api/country/us/executive/cabinet/secretary_of_treasury/setting",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tierSetting: "expansionary" }),
        }
      ),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) }
    );

    expect(response.status).toBe(400);
    const json = (await response.json()) as { error?: string };
    expect(json.error).toContain("Settings can only be changed once per 12 turns");
    expect(json.error).toContain("2 turns remaining");
  });

  it("allows a regional target after a recent independent tier change (ticket #1079)", async () => {
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({
      tierSetting: "balanced",
      lastChangedTurn: 90,
    });

    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");

    const response = await POST(
      new Request("http://localhost/api/country/us/executive/cabinet/secretary_of_health/setting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetRegionId: "CA" }),
      }),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_health" }) }
    );

    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetSettings.updateOne).toHaveBeenCalledWith(
      { _id: "US_secretary_of_health" },
      expect.objectContaining({
        $set: expect.objectContaining({
          targetRegionId: "CA",
          lastRegionChangedTurn: 100,
        }),
      }),
      { upsert: true }
    );
    const setArg = db.collectionMocks.cabinetSettings.updateOne.mock.calls[0][1].$set as Record<
      string,
      unknown
    >;
    expect(setArg).not.toHaveProperty("lastChangedTurn");
  });

  it("still blocks a regional target inside its own 12-turn window", async () => {
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({
      targetRegionId: "TX",
      lastRegionChangedTurn: 90,
    });

    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");

    const response = await POST(
      new Request("http://localhost/api/country/us/executive/cabinet/secretary_of_health/setting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetRegionId: "CA" }),
      }),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_health" }) }
    );

    expect(response.status).toBe(400);
    const json = (await response.json()) as { error?: string };
    expect(json.error).toContain("2 turns remaining");
  });

  it("keeps foreign envoy target and aid priority on independent cooldowns", async () => {
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({
      targetCountryId: "UK",
      lastTargetCountryChangedTurn: 90,
    });

    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");

    const response = await POST(
      new Request("http://localhost/api/country/us/executive/cabinet/secretary_of_state/setting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aidPriority: "humanitarian" }),
      }),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_state" }) }
    );

    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetSettings.updateOne).toHaveBeenCalledWith(
      { _id: "US_secretary_of_state" },
      expect.objectContaining({
        $set: expect.objectContaining({
          aidPriority: "humanitarian",
          lastAidPriorityChangedTurn: 100,
        }),
      }),
      { upsert: true }
    );
  });
  it("completes an accepted directive only when its requested setting actually changes", async () => {
    const { fenceDirectiveHead } = await import("@/lib/cabinet/directives/headFence");
    const headOffice = { source: "president", officeId: "seat" };
    vi.mocked(fenceDirectiveHead).mockResolvedValue(headOffice as never);
    const directive = {
      _id: "directive",
      headCharacterId: "head",
      headOffice,
      action: { kind: "tier", value: "expansionary" },
    };
    db.collectionMocks.cabinetDirectives.find.mockReturnValue({
      limit: () => ({ toArray: async () => [directive] }),
    });
    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");
    const request = () =>
      new Request("http://localhost/setting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tierSetting: "expansionary" }),
      });
    const params = { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) };
    expect((await POST(request(), params)).status).toBe(200);
    expect(db.collectionMocks.cabinetDirectives.find).toHaveBeenCalledWith(
      expect.objectContaining({ headCharacterId: "head", headOffice, status: "accepted" })
    );
    expect(db.collectionMocks.cabinetDirectives.updateOne).toHaveBeenCalledWith(
      { _id: "directive", status: "accepted" },
      { $set: expect.objectContaining({ status: "completed" }) }
    );
    db.collectionMocks.cabinetDirectives.updateOne.mockClear();
    db.collectionMocks.cabinetSettings.findOne.mockResolvedValue({ tierSetting: "expansionary" });
    expect((await POST(request(), params)).status).toBe(200);
    expect(db.collectionMocks.cabinetDirectives.updateOne).not.toHaveBeenCalled();
  });

  it("does not complete a directive from a replaced government", async () => {
    const { fenceDirectiveHead } = await import("@/lib/cabinet/directives/headFence");
    vi.mocked(fenceDirectiveHead).mockResolvedValue(null);
    db.collectionMocks.cabinetDirectives.find.mockReturnValue({
      limit: () => ({
        toArray: async () => [
          {
            _id: "old",
            headCharacterId: "head",
            headOffice: {},
            action: { kind: "tier", value: "expansionary" },
          },
        ],
      }),
    });
    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");
    const response = await POST(
      new Request("http://localhost/setting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tierSetting: "expansionary" }),
      }),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_treasury" }) }
    );
    expect(response.status).toBe(200);
    expect(db.collectionMocks.cabinetDirectives.updateOne).not.toHaveBeenCalled();
  });
  it("rejects a focus region that has left the country before changing settings", async () => {
    db.collection("states");
    db.collectionMocks.states.updateOne.mockResolvedValue({ matchedCount: 0 });
    const { POST } =
      await import("@/app/api/country/[code]/executive/cabinet/[positionId]/setting/route");
    const response = await POST(
      new Request("http://localhost/setting", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetRegionId: "CA" }),
      }),
      { params: Promise.resolve({ code: "us", positionId: "secretary_of_health" }) }
    );
    expect(response.status).toBe(400);
    expect(db.collectionMocks.states.updateOne).toHaveBeenCalledWith(
      { _id: "CA", countryId: "US" },
      { $inc: { cabinetFocusRevision: 1 } }
    );
    expect(db.collectionMocks.cabinetSettings.updateOne).not.toHaveBeenCalled();
  });
});
