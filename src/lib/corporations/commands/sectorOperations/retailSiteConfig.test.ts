import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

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
  db.collection("gameConfig");
  db.collectionMocks.gameConfig.findOne.mockResolvedValue({
    _id: "default",
    retailV2Enabled: true,
  });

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

describe("retailSiteConfig commands", () => {
  it.each([
    [undefined, 0],
    [0, 0],
    [1, -0.12],
  ] as const)("previews stock retail with industry cost stage %s", async (stage, delta) => {
    db.collectionMocks.gameConfig.findOne.mockResolvedValueOnce({
      retailV2Enabled: true,
      conglomerateScopeStage: stage,
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: corpId,
      sectorType: "retail",
      strategyId: "brick_mortar",
      stateId: "ca",
      retailConfig: { range: ["food"], pricingMode: "auto" },
    });
    db.collectionMocks.corporateSectors.find.mockReturnValue(
      createAsyncIterableCursor([
        { sectorType: "retail", stateId: "ca" },
        { sectorType: "retail", stateId: "tx" },
      ])
    );

    const { getRetailSiteConfig } = await import("./retailSiteConfig");
    const res = await getRetailSiteConfig(new Request("http://localhost/api/test"), {
      params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.pricingMode).toBe("auto");
    expect(body.assortment.focusStyle).toBe("specialist");
    expect(body.scope.distinctSectorTypes).toBe(1);
    expect(body.scope.runningCostDelta).toBeCloseTo(delta);
    expect(body.scope.runningCostMultiplier).toBeCloseTo(1 + delta);
    expect(body.chain.stateCount).toBe(2);
  });

  it("saves valid retailConfig on POST and rejects non-retail sectors", async () => {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValueOnce({
      _id: sectorId,
      corporationId: corpId,
      sectorType: "retail",
      strategyId: "standard",
    });

    const { updateRetailSiteConfig } = await import("./retailSiteConfig");
    const res = await updateRetailSiteConfig(
      new Request("http://localhost/api/test?scope=retail-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          range: ["food", "consumer_goods"],
          pricingMode: "volume_leader",
          autoInventory: true,
        }),
      }),
      { params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.pricingMode).toBe("volume_leader");
    expect(db.collectionMocks.corporateSectors.updateOne).toHaveBeenCalledTimes(1);

    db.collectionMocks.corporateSectors.findOne.mockResolvedValueOnce({
      _id: sectorId,
      corporationId: corpId,
      sectorType: "manufacturing",
    });
    const bad = await updateRetailSiteConfig(
      new Request("http://localhost/api/test?scope=retail-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pricingMode: "auto" }),
      }),
      { params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }) }
    );
    expect(bad.status).toBe(400);
  });

  it("returns 403 and writes nothing when Retail V2 is disabled", async () => {
    db.collectionMocks.gameConfig.findOne.mockResolvedValue({
      _id: "default",
      retailV2Enabled: false,
    });
    const { getRetailSiteConfig, updateRetailSiteConfig } = await import("./retailSiteConfig");

    const getRes = await getRetailSiteConfig(new Request("http://localhost/api/test"), {
      params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }),
    });
    expect(getRes.status).toBe(403);

    const postRes = await updateRetailSiteConfig(
      new Request("http://localhost/api/test?scope=retail-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pricingMode: "auto" }),
      }),
      { params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }) }
    );
    expect(postRes.status).toBe(403);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });
});

describe("independent store controls", () => {
  async function save(change: object) {
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: corpId,
      sectorType: "retail",
      strategyId: "brick_mortar",
      retailConfig: {
        range: ["food", "electronics"],
        pricingMode: "manual",
        overrides: { electronics: 0.21 },
        autoInventory: false,
        targetCoverByGood: { food: 2 },
      },
    });
    const { updateRetailSiteConfig } = await import("./retailSiteConfig");
    return updateRetailSiteConfig(
      new Request("http://localhost/api/test?scope=retail-config", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(change),
      }),
      { params: Promise.resolve({ id: corpId.toString(), sectorId: sectorId.toString() }) }
    );
  }

  it("preserves existing exceptions when changing an unrelated setting", async () => {
    const res = await save({ blanketMarkup: 0.3 });
    expect(res.status).toBe(200);
    const { config } = await res.json();
    expect(config).toMatchObject({
      overrides: { electronics: 0.21 },
      targetCoverByGood: { food: 2 },
    });
    expect(
      db.collectionMocks.corporateSectors.updateOne.mock.calls[0][1].$set.retailConfig
    ).toMatchObject({
      overrides: { electronics: 0.21 },
      targetCoverByGood: { food: 2 },
    });
  });
  it("accepts a single price exception and an explicit stock reset", async () => {
    const res = await save({ overrides: { food: 0.1 }, targetCoverByGood: {} });
    expect(res.status).toBe(200);
    const { config } = await res.json();
    expect(config.overrides).toEqual({ food: 0.1 });
    expect(config.targetCoverByGood).toBeUndefined();
  });
  it("accepts a single stock target and clears prices explicitly", async () => {
    const res = await save({ overrides: {}, targetCoverByGood: { electronics: 2 } });
    expect(res.status).toBe(200);
    const { config } = await res.json();
    expect(config.overrides).toEqual({});
    expect(config.targetCoverByGood).toEqual({ electronics: 2 });
  });
  it("rejects products that stores cannot carry", async () => {
    expect((await save({ overrides: { steel: 0.1 } })).status).toBe(400);
    expect(db.collectionMocks.corporateSectors.updateOne).not.toHaveBeenCalled();
  });
});
