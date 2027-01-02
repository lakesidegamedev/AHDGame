import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { requireCeo, resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { setSectorPricing } from "./setSectorPricing";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => {
  const requireCeoMock = vi.fn();
  return {
    requireCeo: requireCeoMock,
    resolveCorporation: vi.fn(),
    requireCeoOrDirectingParent: vi.fn(async (_db, corporation, actor) => {
      const denied = requireCeoMock(corporation, actor);
      return denied ? { ok: false, response: denied } : { ok: true, directingParentId: null };
    }),
  };
});
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/market/featureFlag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/market/featureFlag")>()),
  getMarketSystemMode: vi.fn().mockResolvedValue("plants"),
}));

let db: MockDb;
const corpId = new ObjectId();
const sectorId = new ObjectId();
const sector = {
  _id: sectorId,
  corporationId: corpId,
  sectorType: "manufacturing",
};
const params = Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() });
const request = (body: object) =>
  new Request("http://localhost/pricing", { method: "POST", body: JSON.stringify(body) });

describe("setSectorPricing", () => {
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
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(sector);
  });

  const written = () => db.collectionMocks.corporateSectors.updateOne.mock.calls[0];

  it("changes only what was sent and keeps the site's other settings", async () => {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      ...sector,
      pricingPosture: 0.1,
      inputBuying: "careful",
    });
    const response = await setSectorPricing(request({ floor: 5 }), { params });
    expect(response.status).toBe(200);
    expect((await response.json()).setting).toMatchObject({
      target: 10,
      floor: 5,
      inputs: "careful",
    });
    expect(written()[0]).toEqual({ _id: sectorId, corporationId: corpId });
    expect(written()[1].$set).toMatchObject({
      pricingPosture: 0.1,
      priceFloorMarkup: 0.05,
      inputBuying: "careful",
    });
  });

  it("stores nothing for a setting at its usual value", async () => {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      ...sector,
      pricingPosture: 0.2,
      priceFloorMarkup: 0,
      goodPricing: { steel: { posture: 0.3 } },
    });
    await setSectorPricing(request({ target: 0, floor: null }), { params });
    expect(written()[1].$set.pricingPosture).toBeNull();
    expect(written()[1].$unset).toEqual({
      priceFloorMarkup: "",
      priceHoldTurns: "",
      inputBuying: "",
      goodPricing: "",
    });
  });

  it("refuses an empty change and a target outside the range", async () => {
    expect((await setSectorPricing(request({}), { params })).status).toBe(400);
    expect((await setSectorPricing(request({ target: 500 }), { params })).status).toBe(400);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });

  it("refuses the retired pricing modes", async () => {
    const body = { target: 0, pricingMode: "costPlus" };
    expect((await setSectorPricing(request(body), { params })).status).toBe(400);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });

  it("refuses a non-CEO before reading or writing the sector", async () => {
    vi.mocked(requireCeo).mockReturnValue(new Response("Forbidden", { status: 403 }) as never);
    expect((await setSectorPricing(request({ target: 10 }), { params })).status).toBe(403);
    expect(db.collectionMocks.corporateSectors.findOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });
});
