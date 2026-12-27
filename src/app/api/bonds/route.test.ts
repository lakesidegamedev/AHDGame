import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { GET, resetBondsCacheForTests } from "./route";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn().mockResolvedValue({ isAdmin: true }) }));
vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/gameState", () => {
  const getGameState = vi.fn().mockResolvedValue({ currentTurn: 12 });
  return { getGameState, getCachedGameStateCore: getGameState };
});
vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/currency/corporationCapital")>()),
  loadFxRatesByCurrency: vi.fn().mockResolvedValue(new Map([["JPY", 100]])),
}));

describe("sovereign bond listing risk", () => {
  beforeEach(() => vi.clearAllMocks());
  it("includes issuer rating and prior default even for a non-defaulted series", async () => {
    const db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    db.collection("bonds")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: new ObjectId(),
          corporationId: new ObjectId(),
          issuerType: "sovereign",
          countryId: "JP",
          currencyCode: "JPY",
          issuerName: "Japan",
          couponRate: 5,
          maturityTurns: 48,
          issuedAtTurn: 1,
          maturityTurn: 49,
          marketPrice: 1,
          totalIssued: 10_000,
          publicFloat: 10,
          holders: [],
          defaulted: false,
        },
      ]);
    db.collection("federalBudget")
      .find()
      .toArray.mockResolvedValue([
        { _id: "JP", creditRating: "BB", sovereignCrisisState: "recovering", lastDefaultTurn: 8 },
      ]);
    const response = await GET(new Request("http://localhost/api/bonds?exchange=global"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.bonds).toHaveLength(1);
    expect(body.bonds[0]).toMatchObject({
      defaulted: false,
      sovereignRisk: {
        creditRating: "BB",
        crisisState: "recovering",
        lastDefaultTurn: 8,
      },
    });
  });
});

describe("bonds listing paging", () => {
  it("ships one page of rows with the full count and per-tab counts", async () => {
    const db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const bonds = Array.from({ length: 30 }, (_, index) => ({
      _id: new ObjectId(),
      corporationId: new ObjectId(),
      issuerType: "corporation",
      currencyCode: "USD",
      issuerName: `Issuer ${index + 1}`,
      couponRate: 5,
      maturityTurns: 48,
      issuedAtTurn: 1,
      maturityTurn: 60,
      marketPrice: 1,
      totalIssued: 10_000,
      publicFloat: 10,
      holders: [],
      defaulted: false,
    }));
    db.collection("bonds").find().toArray.mockResolvedValue(bonds);

    const response = await GET(
      new Request("http://localhost/api/bonds?type=corporate&page=2&pageSize=10")
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.bonds).toHaveLength(10);
    expect(body.totalCount).toBe(30);
    expect({ page: body.page, pageSize: body.pageSize, totalPages: body.totalPages }).toEqual({
      page: 2,
      pageSize: 10,
      totalPages: 3,
    });
    expect(body.counts).toEqual({
      corpActive: 30,
      corpDefaulted: 0,
      sovActive: 0,
      sovDefaulted: 0,
    });
  });

  it("caches exchange books, memoizes ?preview=N, and checks access control before cache", async () => {
    const db = createMockDb();
    (db as typeof db & { databaseName?: string }).databaseName = "bonds_cache_test_db";
    vi.mocked(getDb).mockResolvedValue(db as never);
    vi.mocked(getAuthUser).mockResolvedValue({ isAdmin: true } as never);
    resetBondsCacheForTests(db as never);

    const corpId = new ObjectId();
    db.collection("bonds")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: new ObjectId(),
          corporationId: corpId,
          issuerType: "corporation",
          currencyCode: "USD",
          issuerName: "Cache Corp",
          couponRate: 8,
          maturityTurns: 48,
          issuedAtTurn: 1,
          maturityTurn: 60,
          marketPrice: 1,
          totalIssued: 10_000,
          publicFloat: 10,
          holders: [],
          defaulted: false,
        },
      ]);
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: corpId,
          name: "Cache Corp",
          countryId: "US",
          headquartersState: "NY",
          type: "energy",
        },
      ]);

    const bondsFindCallsBefore = db.collectionMocks.bonds.find.mock.calls.length;
    const preview1 = await GET(new Request("http://localhost/api/bonds?exchange=nyse&preview=5"));
    expect(preview1.status).toBe(200);
    const etag = preview1.headers.get("etag")!;
    expect(db.collectionMocks.bonds.find).toHaveBeenCalledTimes(bondsFindCallsBefore + 1);

    const preview2 = await GET(
      new Request("http://localhost/api/bonds?exchange=nyse&preview=5", {
        headers: { "if-none-match": etag },
      })
    );
    expect(preview2.status).toBe(304);
    expect(db.collectionMocks.bonds.find).toHaveBeenCalledTimes(bondsFindCallsBefore + 1);

    // Non-admin without US access still gets empty listing even with warm cache.
    vi.mocked(getAuthUser).mockResolvedValue({ isAdmin: false } as never);
    vi.mocked(getEnabledCountryIds).mockResolvedValue([]);
    const blocked = await GET(new Request("http://localhost/api/bonds?exchange=nyse&preview=5"));
    expect(blocked.status).toBe(200);
    const blockedBody = await blocked.json();
    expect(blockedBody.bonds).toEqual([]);
    expect(blockedBody.totalCount).toBe(0);
  });
});
