import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { GET, resetCommoditiesCacheForTests } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: vi.fn() }));
vi.mock("@/lib/market/producerMarket/loadFundedCountryBooks", () => ({
  withFundedNationalBalances: vi.fn(async (_db: unknown, rows: unknown[]) => rows),
}));

function makeNamedDb() {
  const db = createMockDb();
  (db as typeof db & { databaseName?: string }).databaseName = "commodities_test_db";
  db.collection("commodityPrices").find.mockReturnValue({
    toArray: async () => [],
  });
  db.collection("commodityPriceHistory").find.mockReturnValue({
    project: vi.fn().mockReturnValue({ toArray: async () => [] }),
  });
  db.collection("commodityPriceHistory").aggregate.mockReturnValue({
    toArray: async () => [],
  });
  db.collection("gameConfig").findOne.mockResolvedValue({ _id: "default" });
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    currentTurn: 50,
    worldEpochId: "epoch-1",
  });
  db.collection("states").find.mockReturnValue({
    project: vi.fn().mockReturnValue({ toArray: async () => [] }),
  });
  return db;
}

describe("GET /api/commodities cache and access control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reuses cached response and ETag across requests without re-running aggregations", async () => {
    const db = makeNamedDb();
    vi.mocked(getDb).mockResolvedValue(db as never);
    vi.mocked(getAuthUser).mockResolvedValue({ isAdmin: true } as never);
    resetCommoditiesCacheForTests(db as never);

    const first = await GET(new Request("http://localhost/api/commodities?exchange=nyse"));
    expect(first.status).toBe(200);
    // Admin / country-gated exchange responses must not be cached publicly by CDN.
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    const etag = first.headers.get("etag")!;
    expect(db.collectionMocks.commodityPriceHistory.aggregate).toHaveBeenCalledTimes(3);

    const second = await GET(
      new Request("http://localhost/api/commodities?exchange=nyse", {
        headers: { "if-none-match": etag },
      })
    );
    expect(second.status).toBe(304);
    expect(db.collectionMocks.commodityPriceHistory.aggregate).toHaveBeenCalledTimes(3);
  });

  it("enforces country access gate before returning cached exchange data", async () => {
    const db = makeNamedDb();
    vi.mocked(getDb).mockResolvedValue(db as never);
    resetCommoditiesCacheForTests(db as never);

    // Warm the cache as admin.
    vi.mocked(getAuthUser).mockResolvedValue({ isAdmin: true } as never);
    const warm = await GET(new Request("http://localhost/api/commodities?exchange=nyse"));
    expect(warm.status).toBe(200);

    // Unauthorized viewer for US/NYSE still gets an empty array.
    vi.mocked(getAuthUser).mockResolvedValue({ isAdmin: false } as never);
    vi.mocked(getEnabledCountryIds).mockResolvedValue([]);
    const blocked = await GET(new Request("http://localhost/api/commodities?exchange=nyse"));
    expect(blocked.status).toBe(200);
    expect(await blocked.json()).toEqual({ commodities: [] });
  });
});
