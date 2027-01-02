import { NextResponse } from "next/server";

// Collection-spy route fixtures isolate admission and session transport.
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (db: unknown, work: (db: unknown) => unknown) => work(db),
  fenceEconomicTurn: async () => null,
}));
vi.mock("@/lib/turn/withTurnValueSettlement", async (original) => ({
  ...(await original<typeof import("@/lib/turn/withTurnValueSettlement")>()),
  withTurnValueSettlement: (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => unknown
  ) => work(db),
}));
vi.mock("@/lib/db/sessionDb", async (original) => ({
  ...(await original<typeof import("@/lib/db/sessionDb")>()),
  boundSession: () => undefined,
  withSessionDb: async (
    db: import("mongodb").Db,
    work: (tx: import("mongodb").Db) => Promise<unknown>
  ) => work(db),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn(), getMongoClient: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
  requireCeoOrDirectingParent: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/currency/gdpAnchorRate", async (orig) => ({
  ...(await orig<typeof import("@/lib/currency/gdpAnchorRate")>()),
  loadWorldEraUnitScale: vi.fn().mockResolvedValue(1),
}));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(null),
}));

let db: MockDb;

beforeEach(() => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("corporateSectors");
  db.collection("corporations");
  db.collection("exchangeRates");
  db.collection("states");
});

describe("POST /api/corporations/[id]/sectors/[sectorId]/abandon", () => {
  it("deletes the abandoned sector without crediting any market pool", async () => {
    const corpId = new ObjectId();
    const sectorId = new ObjectId();

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "user-1" },
    } as never);

    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({
      ok: true,
      limit: 100,
      remaining: 99,
      resetAt: Date.now() + 60_000,
    });

    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: { _id: corpId },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);

    // The command reserves the row before refunding, so only the winning request
    // refunds.
    db.collectionMocks.corporateSectors.findOneAndUpdate.mockResolvedValue({
      _id: sectorId,
      corporationId: corpId,
      countryId: "US",
      stateId: "MN",
      sectorType: "energy",
      revenue: 1_543_872,
    });
    db.collectionMocks.corporations.find.mockReturnValue({
      project: vi.fn().mockReturnValue({
        toArray: async () => [{ _id: corpId, countryId: "US", liquidCurrencyCode: "USD" }],
      }),
    });
    db.collectionMocks.corporateSectors.deleteMany.mockResolvedValue({ deletedCount: 1 });
    db.collectionMocks.states.findOne.mockResolvedValue({ _id: "MN", name: "Minnesota" });

    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/corporations/1/sectors/1/abandon"),
      {
        params: Promise.resolve({ id: "1", sectorId: sectorId.toString() }),
      }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.message).toContain("Its market reopens to builders");
    expect(db.collectionMocks.unownedSectors).toBeUndefined();
    expect(db.collectionMocks.corporateSectors.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: sectorId, corporationId: corpId }),
      {
        $set: {
          constructionPropertyTransition: {
            key: `restore:${sectorId.toHexString()}`,
            kind: "restore",
            stage: "reserved",
          },
        },
      },
      { returnDocument: "after" }
    );
    const deleteFilter = db.collectionMocks.corporateSectors.deleteMany.mock.calls[0]![0];
    expect(deleteFilter._id.$in).toEqual([sectorId]);
    expect(deleteFilter["constructionPropertyTransition.kind"]).toBe("restore");
  });
});

describe("abandon construction settlement", () => {
  it("refunds only the unfinished half of a smooth build, and cannot refund a second abandon", async () => {
    const corpId = new ObjectId();
    const sectorId = new ObjectId();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "user-1" },
    } as never);
    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({ ok: true } as never);
    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        countryId: "US",
        liquidCurrencyCode: "USD",
        name: "Fixture Corporation",
      },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({ _id: "current", currentTurn: 148 });
    db.collectionMocks.corporateSectors.findOneAndUpdate
      .mockResolvedValueOnce({
        _id: sectorId,
        corporationId: corpId,
        stateId: "US-MN",
        countryId: "US",
        sectorType: "energy",
        revenue: 10000,
        // No built stock, so the abandoned plant has nothing for an NPP operator to take over.
        capitalStock: 0,
        capacityBookAnchor: 200000,
        buildQueue: [
          {
            unitsOrdered: 1000,
            costPaidAnchor: 400000,
            startTurn: 100,
            onlineTurn: 196,
            smooth: true,
          },
        ],
      })
      .mockResolvedValueOnce(null);
    db.collectionMocks.corporations.find.mockReturnValue({
      project: () => ({
        toArray: async () => [{ _id: corpId, countryId: "US", liquidCurrencyCode: "USD" }],
      }),
    });
    db.collectionMocks.states.findOne.mockResolvedValue({ _id: "US-MN", name: "Minnesota" });
    const { POST } = await import("./route");
    const routeParams = {
      params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }),
    };
    expect((await POST(new Request("http://localhost/abandon"), routeParams)).status).toBe(200);
    const refunds = db.collectionMocks.corporations.updateOne.mock.calls.filter(
      ([, update]) => update.$inc?.liquidCapital
    );
    expect(refunds).toHaveLength(1);
    expect(refunds[0][1].$inc.liquidCapital).toBe(150000);
    expect((await POST(new Request("http://localhost/abandon"), routeParams)).status).toBe(404);
    expect(
      db.collectionMocks.corporations.updateOne.mock.calls.filter(
        ([, update]) => update.$inc?.liquidCapital
      )
    ).toHaveLength(1);
  });
});

describe("abandoning a sector that feeds the company's bank", () => {
  async function setup(acknowledge: boolean) {
    const corpId = new ObjectId();
    const sectorId = new ObjectId();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "user-1" },
    } as never);
    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({
      ok: true,
      limit: 100,
      remaining: 99,
      resetAt: Date.now() + 60_000,
    });
    const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        bankCharter: {
          type: "retail",
          status: "active",
          branchCapacityShare: 0.8,
          totalDeposits: 28_860_000,
        },
      },
    } as never);
    vi.mocked(requireCeo).mockReturnValue(null);
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      sectorType: "financial",
    });
    db.collectionMocks.corporateSectors.find.mockReturnValue({
      toArray: async () => [{ _id: sectorId, sectorType: "financial", capitalStock: 120 }],
    });
    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/corporations/1/sectors/1/abandon", {
        method: "POST",
        body: JSON.stringify(acknowledge ? { acknowledgeBankImpact: true } : {}),
      }),
      { params: Promise.resolve({ id: "1", sectorId: sectorId.toString() }) }
    );
    return { response, data: await response.json(), corpId, sectorId, POST };
  }

  it("refuses the last financial sector until the CEO acknowledges the deposit ceiling falls to zero (ticket 1553)", async () => {
    const { response, data } = await setup(false);
    expect(response.status).toBe(409);
    expect(data.code).toBe("BANK_CAPACITY_IMPACT");
    expect(data.error).toMatch(/last financial sector/);
    expect(data.bankImpact.ceilingBefore).toBeGreaterThan(0);
    expect(data.bankImpact.ceilingAfter).toBe(0);
    expect(data.bankImpact.lastFinancialSector).toBe(true);
    expect(db.collectionMocks.corporateSectors.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("goes ahead once acknowledged", async () => {
    const { corpId: testCorpId, sectorId: testSectorId, POST } = await setup(true);
    // The acknowledgement releases the 409 gate, so the command reserves the
    // row and disposes of it. Without a reservation there is nothing to abandon.
    db.collectionMocks.corporateSectors.findOneAndUpdate.mockResolvedValue({
      _id: testSectorId,
      corporationId: testCorpId,
      stateId: "MN",
      sectorType: "financial",
      revenue: 1_000,
    });
    db.collectionMocks.corporateSectors.deleteMany.mockResolvedValue({ deletedCount: 1 });
    db.collectionMocks.states.findOne.mockResolvedValue({ _id: "MN", name: "Minnesota" });
    // Disposal loads the owners in one batch and needs this corporation among them.
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: testCorpId,
      name: "Fixture Corporation",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporations.find.mockReturnValue({
      project: vi.fn().mockReturnValue({
        toArray: async () => [{ _id: testCorpId, countryId: "US", liquidCurrencyCode: "USD" }],
      }),
    });

    const res = await POST(
      new Request("http://localhost/api/corporations/1/sectors/1/abandon", {
        method: "POST",
        body: JSON.stringify({ acknowledgeBankImpact: true }),
      }),
      { params: Promise.resolve({ id: "1", sectorId: testSectorId.toString() }) }
    );

    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporateSectors.findOneAndUpdate).toHaveBeenCalled();
  });
});

describe("parent-initiated abandon (suggestion 526)", () => {
  const corpId = new ObjectId();
  const sectorId = new ObjectId();

  beforeEach(async () => {
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as import("mongodb").Db);
    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: "parent-user-1" },
    } as never);
    const { checkRateLimit } = await import("@/lib/api/rateLimit");
    vi.mocked(checkRateLimit).mockReturnValue({
      ok: true,
      limit: 100,
      remaining: 99,
      resetAt: Date.now() + 60_000,
    });
    const { resolveCorporation, requireCeo, requireCeoOrDirectingParent } =
      await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: { _id: corpId, countryId: "US", liquidCurrencyCode: "USD" },
    } as never);
    // Every case below is viewed by someone who is not the subsidiary's own
    // CEO; each test decides whether the viewer directs the parent.
    vi.mocked(requireCeo).mockReturnValue(
      NextResponse.json({ error: "Only the CEO can perform this action" }, { status: 403 })
    );
    vi.mocked(requireCeoOrDirectingParent).mockResolvedValue({ ok: false } as never);
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(null);
  });

  async function post() {
    const { POST } = await import("./route");
    return POST(new Request("http://localhost/abandon", { method: "POST" }), {
      params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }),
    });
  }

  it("refuses a viewer who is neither the CEO nor the directing parent", async () => {
    const res = await post();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("Only the CEO");
  });

  it("refuses while the industry is under an open Competition Act case", async () => {
    const { resolveCorporation, requireCeoOrDirectingParent } =
      await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(requireCeoOrDirectingParent).mockResolvedValue({
      ok: true,
      directingParentId: new ObjectId(),
    } as never);
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corpId,
        countryId: "US",
        liquidCurrencyCode: "USD",
        antitrustCase: {
          countryId: "US",
          sectorType: "energy",
          sharePercent: 55,
          thresholdPercent: 50,
          openedTurn: 100,
          decideByTurn: 110,
        },
      },
    } as never);
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({ sectorType: "energy" });

    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("Competition Act");
  });

  it("lets the directing parent abandon the sector through the normal machinery", async () => {
    const { requireCeoOrDirectingParent } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(requireCeoOrDirectingParent).mockResolvedValue({
      ok: true,
      directingParentId: new ObjectId(),
    } as never);
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({ sectorType: "energy" });
    db.collectionMocks.corporateSectors.findOneAndUpdate.mockResolvedValue({
      _id: sectorId,
      corporationId: corpId,
      countryId: "US",
      stateId: "MN",
      sectorType: "energy",
      revenue: 1_543_872,
    });
    db.collectionMocks.corporations.find.mockReturnValue({
      project: vi.fn().mockReturnValue({
        toArray: async () => [{ _id: corpId, countryId: "US", liquidCurrencyCode: "USD" }],
      }),
    });
    db.collectionMocks.corporateSectors.deleteMany.mockResolvedValue({ deletedCount: 1 });
    db.collectionMocks.states.findOne.mockResolvedValue({ _id: "MN", name: "Minnesota" });

    const res = await post();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.message).toContain("Its market reopens to builders");
    expect(db.collectionMocks.corporateSectors.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: sectorId, corporationId: corpId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          constructionPropertyTransition: expect.objectContaining({ kind: "restore" }),
        }),
      }),
      { returnDocument: "after" }
    );
  });
});
