import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { listSectorForSale } from "./listSectorForSale";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: async () => ({ ok: true, user: { userId: "owner" } }),
}));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: async () => null,
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: async (db: import("mongodb").Db, id: string) => ({
    ok: true,
    corporation: await db.collection("corporations").findOne({ _id: new ObjectId(id) }),
  }),
  requireCeo: () => null,
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ currentTurn: 100 }),
  getGameStateCore: async () => ({ currentTurn: 100 }),
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: async () => "plants",
  marketAtLeast: () => true,
}));
vi.mock("@/lib/currency/gdpAnchorRate", () => ({ loadWorldEraUnitScale: async () => 1 }));
vi.mock("@/lib/currency/corporationCapital", async (original) => ({
  ...(await original<typeof import("@/lib/currency/corporationCapital")>()),
  getSectorHostFxRate: async () => 1,
}));
vi.mock("@/lib/corporations/sectorValuation", () => ({
  computeSectorListingValuation: () => ({ priceAnchor: 1000, npvAnchor: 1200 }),
}));
let db: ReturnType<typeof createInMemoryDb>, corp: ObjectId, sector: ObjectId;
beforeEach(async () => {
  db = createInMemoryDb();
  corp = new ObjectId();
  sector = new ObjectId();
  db.seed("corporations", [{ _id: corp, userId: "owner", countryId: "US" }]);
  db.seed("corporateSectors", [{ _id: sector, corporationId: corp, countryId: "US" }]);
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as never);
});
function call(body?: string) {
  return listSectorForSale(
    new Request("http://localhost", { method: "POST", ...(body === undefined ? {} : { body }) }),
    { params: Promise.resolve({ id: String(corp), sectorId: String(sector) }) }
  );
}
describe("custom sector listing", () => {
  it("stores the custom ask and original reference", async () => {
    expect((await call(JSON.stringify({ priceAnchor: 750 }))).status).toBe(200);
    expect(
      (await db.collection("corporateSectors").findOne({ _id: sector }))?.forSale
    ).toMatchObject({ priceAnchor: 750, suggestedPriceAnchor: 1000, npvAnchor: 1200 });
  });
  it("keeps bodyless clients on the suggested price", async () => {
    expect((await call()).status).toBe(200);
    expect(
      (await db.collection("corporateSectors").findOne({ _id: sector }))?.forSale
    ).toMatchObject({ priceAnchor: 1000, suggestedPriceAnchor: 1000 });
  });
  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "1000", null])(
    "rejects invalid asking price %s",
    async (priceAnchor) => {
      expect((await call(JSON.stringify({ priceAnchor }))).status).toBe(400);
      expect(
        (await db.collection("corporateSectors").findOne({ _id: sector }))?.forSale
      ).toBeUndefined();
    }
  );
  it("preserves pending-loan restrictions and allows an eligible secured listing", async () => {
    await db.collection("corporateSectors").updateOne(
      { _id: sector },
      {
        $set: { constructionFinancing: { status: "building", loanFunded: true, escrowLocal: 1 } },
      }
    );
    expect((await call(JSON.stringify({ priceAnchor: 750 }))).status).toBe(409);
    await db
      .collection("corporateSectors")
      .updateOne({ _id: sector }, { $set: { "constructionFinancing.escrowLocal": 0 } });
    expect((await call(JSON.stringify({ priceAnchor: 750 }))).status).toBe(200);
    expect(
      (await db.collection("corporateSectors").findOne({ _id: sector }))?.forSale
    ).toMatchObject({ pledged: true, priceAnchor: 750, suggestedPriceAnchor: 1000 });
  });
});
