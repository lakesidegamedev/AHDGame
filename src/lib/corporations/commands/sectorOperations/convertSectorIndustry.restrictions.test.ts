import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getDb } from "@/lib/mongodb";
import { foreignOperationBlocked } from "@/lib/corporations/foreignOperations/admission";
import { convertSectorIndustry } from "./convertSectorIndustry";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn().mockResolvedValue({ ok: true, user: { userId: "user" } }),
}));
vi.mock("./turnGuard", () => ({ rejectWhileTurnProcessing: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (db: Db, work: (db: Db) => Promise<Response>) => work(db),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: () => null,
}));
vi.mock("@/lib/corporations/foreignOperations/admission", () => ({
  foreignOperationBlocked: vi.fn(),
}));

const corpId = new ObjectId();
const sectorId = new ObjectId();
let db: ReturnType<typeof createInMemoryDb>;
beforeEach(async () => {
  vi.clearAllMocks();
  db = createInMemoryDb();
  db.seed("gameState", [{ _id: "current", currentTurn: 12 }]);
  db.seed("states", [{ _id: "CA", countryId: "US" }]);
  db.seed("corporateSectors", [
    { _id: sectorId, corporationId: corpId, stateId: "CA", sectorType: "media" },
  ]);
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: { _id: corpId },
  } as never);
});

describe("industry conversion restrictions", () => {
  it("rejects before changing the site using its current host", async () => {
    vi.mocked(foreignOperationBlocked).mockResolvedValue(true);
    const request = new Request("http://localhost/convert", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetLane: "energy" }),
    });
    const response = await convertSectorIndustry(request, {
      params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: expect.stringMatching(/restricts your company/i),
    });
    expect(foreignOperationBlocked).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        corporationId: corpId,
        hostCountryId: "US",
        sectorType: "energy",
        currentTurn: 12,
        change: "convert_industry",
      })
    );
    expect(db.collection("corporateSectors").docs[0].sectorType).toBe("media");
  });
});
