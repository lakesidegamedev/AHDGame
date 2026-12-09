import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCeo, resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { setSectorStockpile } from "./setSectorStockpile";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  requireCeo: vi.fn(),
  resolveCorporation: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const corpId = new ObjectId();
const sectorId = new ObjectId();
const params = Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() });
const request = (body: object) =>
  new Request("http://localhost/stockpile", { method: "POST", body: JSON.stringify(body) });

describe("setSectorStockpile command", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("corporateSectors");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    vi.mocked(requireBasicAuth).mockResolvedValue({ ok: true, user: { userId: "owner" } } as never);
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: { _id: corpId },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: corpId,
      stockpileUnsold: false,
      runFullToStockpile: false,
    });
  });

  it("keeps runFullToStockpile off when a legacy caller only sets stockpileUnsold true", async () => {
    const res = await setSectorStockpile(request({ stockpileUnsold: true }), { params });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      stockpileUnsold: boolean;
      runFullToStockpile: boolean;
    };
    expect(body).toEqual({ success: true, stockpileUnsold: true, runFullToStockpile: false });
    const updateSet = db.collectionMocks.corporateSectors.updateOne.mock.calls[0][1].$set;
    expect(updateSet.stockpileUnsold).toBe(true);
    expect(updateSet).not.toHaveProperty("runFullToStockpile");
  });

  it("persists runFullToStockpile opt-in and enables stockpileUnsold alongside it", async () => {
    const res = await setSectorStockpile(request({ runFullToStockpile: true }), { params });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      stockpileUnsold: boolean;
      runFullToStockpile: boolean;
    };
    expect(body).toEqual({ success: true, stockpileUnsold: true, runFullToStockpile: true });
    expect(db.collectionMocks.corporateSectors.updateOne).toHaveBeenCalledWith(
      { _id: sectorId },
      {
        $set: {
          stockpileUnsold: true,
          runFullToStockpile: true,
          updatedAt: expect.any(Date),
        },
      }
    );
  });

  it("clears runFullToStockpile when stockpileUnsold is explicitly turned off", async () => {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: corpId,
      stockpileUnsold: true,
      runFullToStockpile: true,
    });
    const res = await setSectorStockpile(request({ stockpileUnsold: false }), { params });
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporateSectors.updateOne).toHaveBeenCalledWith(
      { _id: sectorId },
      {
        $set: {
          stockpileUnsold: false,
          runFullToStockpile: false,
          updatedAt: expect.any(Date),
        },
      }
    );
  });

  it("rejects an empty payload", async () => {
    const res = await setSectorStockpile(request({}), { params });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });
});
