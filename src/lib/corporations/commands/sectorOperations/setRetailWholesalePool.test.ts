import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));

let db: MockDb;
const corpId = new ObjectId();
const sectorId = new ObjectId();

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporateSectors");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: "ceo-user" },
  } as never);
  const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: { _id: corpId, userId: "ceo-user" },
  } as never);
  vi.mocked(requireCeo).mockReturnValue(null);
});

describe("setRetailWholesalePool command", () => {
  it("toggles sellToRetailPool for eligible producer sectors and rejects ineligible ones", async () => {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValueOnce({
      _id: sectorId,
      corporationId: corpId,
      sectorType: "manufacturing",
    });

    const { setRetailWholesalePool } = await import("./setRetailWholesalePool");
    const okRes = await setRetailWholesalePool(
      new Request("http://localhost/api/test?scope=retail-pool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sellToRetailPool: false }),
      }),
      { params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }) }
    );
    expect(okRes.status).toBe(200);
    const body = await okRes.json();
    expect(body.sellToRetailPool).toBe(false);
    expect(db.collectionMocks.corporateSectors.updateOne).toHaveBeenCalledTimes(1);

    db.collectionMocks.corporateSectors.findOne.mockResolvedValueOnce({
      _id: sectorId,
      corporationId: corpId,
      sectorType: "retail",
    });
    const badRes = await setRetailWholesalePool(
      new Request("http://localhost/api/test?scope=retail-pool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sellToRetailPool: true }),
      }),
      { params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }) }
    );
    expect(badRes.status).toBe(400);
  });
});
