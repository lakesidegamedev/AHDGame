import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { bulkSetSectorOperations } from "./bulkSetSectorOperations";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/corporations/marketShare", () => ({
  fetchSectorMarketSharePercent: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/corporations/sectorGrowthCost", () => ({
  growthCostFor: vi.fn().mockReturnValue(123),
  resolveCountryPrimeRate: vi.fn().mockResolvedValue(4),
}));
vi.mock("@/lib/corporations/economicActionLog", () => ({
  logEconomicAction: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn().mockResolvedValue(5) }));
vi.mock("@/lib/market/featureFlag", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/market/featureFlag")>();
  return {
    ...actual,
    // Mode is mocked; the tier comparators keep their real semantics so
    // tier-gated guards (clearing posture, plants growth retirement) behave.
    getMarketSystemMode: vi.fn().mockResolvedValue("clearing"),
  };
});

vi.mock("@/lib/unions/collectiveAgreementEffects", () => ({
  loadCollectiveAgreementEffects: vi.fn().mockResolvedValue({ wageFloorBySectorId: new Map() }),
}));
vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/currency/corporationCapital")>()),
  loadValuationFxRates: vi.fn().mockResolvedValue(new Map([["USD", 1]])),
}));
let db: MockDb;
const corpId = new ObjectId();
const corp = { _id: corpId, name: "Energy Co", ceoId: new ObjectId(), countryId: "US" };

function energySector(state: string) {
  return {
    _id: new ObjectId(),
    corporationId: corpId,
    stateId: state,
    countryId: "US",
    sectorType: "energy",
    revenue: 1000,
    currentGrowthRate: 4,
    targetGrowthRate: 4,
    currentGrowthCost: 50,
    productionPolicy: 0,
  };
}

async function wire(sectors: unknown[]) {
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({ ok: true, user: { userId: "u1" } } as never);
  const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: corp } as never);
  vi.mocked(requireCeo).mockReturnValue(null);
  db.collectionMocks.corporateSectors.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(sectors),
  });
}

function req(body: Record<string, unknown>) {
  return new Request("http://localhost/api/corporations/1/sectors/bulk", {
    method: "POST",
    body: JSON.stringify(body),
  });
}
const params = Promise.resolve({ id: corpId.toString() });

describe("bulkSetSectorOperations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("corporateSectors");
  });

  it("By Type: filters by corporationId + countryId + sectorType", async () => {
    await wire([energySector("CA"), energySector("NY")]);
    await bulkSetSectorOperations(
      req({ countryId: "US", sectorType: "energy", targetGrowthRate: 8 }),
      { params }
    );
    expect(db.collectionMocks.corporateSectors.find).toHaveBeenCalledWith({
      corporationId: corpId,
      countryId: "US",
      sectorType: "energy",
    });
  });

  it("Corporate-Wide: omits sectorType from the filter", async () => {
    await wire([energySector("CA")]);
    await bulkSetSectorOperations(req({ countryId: "US", productionPolicy: 10 }), { params });
    expect(db.collectionMocks.corporateSectors.find).toHaveBeenCalledWith({
      corporationId: corpId,
      countryId: "US",
    });
  });

  it("Explicit sectorIds: filters directly by _id without requiring countryId", async () => {
    const s1 = energySector("CA");
    const s2 = energySector("NY");
    await wire([s1, s2]);
    const res = await bulkSetSectorOperations(
      req({ sectorIds: [s1._id.toHexString(), s2._id.toHexString()], pricingPosture: -0.05 }),
      { params }
    );
    expect(res.status).toBe(200);
    expect(db.collectionMocks.corporateSectors.find).toHaveBeenCalledWith({
      corporationId: corpId,
      _id: { $in: [s1._id, s2._id] },
    });
  });

  it("applies one bulkWrite op per matching holding", async () => {
    await wire([energySector("CA"), energySector("NY"), energySector("TX")]);
    await bulkSetSectorOperations(
      req({ countryId: "US", sectorType: "energy", targetGrowthRate: 8 }),
      { params }
    );
    const ops = db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0];
    expect(ops).toHaveLength(3);
    expect(ops[0].updateOne.update.$set.targetGrowthRate).toBe(8);
  });

  it("growth-only leaves productionPolicy untouched", async () => {
    await wire([energySector("CA")]);
    await bulkSetSectorOperations(
      req({ countryId: "US", sectorType: "energy", targetGrowthRate: 8 }),
      { params }
    );
    const set =
      db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0][0].updateOne.update.$set;
    expect(set).not.toHaveProperty("productionPolicy"); // pragma: allowlist secret
    expect(set.targetGrowthRate).toBe(8);
    expect(set.currentGrowthCost).toBe(123);
  });

  it("clamps production policy to [-25, 25]", async () => {
    await wire([energySector("CA")]);
    await bulkSetSectorOperations(req({ countryId: "US", productionPolicy: 25 }), { params });
    const set =
      db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0][0].updateOne.update.$set;
    expect(set.productionPolicy).toBe(25);
  });

  it("preview: persists nothing and returns projected cost", async () => {
    await wire([energySector("CA"), energySector("NY")]);
    const res = await bulkSetSectorOperations(
      req({ countryId: "US", sectorType: "energy", targetGrowthRate: 8, preview: true }),
      { params }
    );
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.preview).toBe(true);
    expect(json.matchedCount).toBe(2);
    expect(json.growth.projectedTotalCostPerTurn).toBe(246); // 123 * 2
  });

  it("matchedCount 0 when no holdings match (no bulkWrite, no error)", async () => {
    await wire([]);
    const res = await bulkSetSectorOperations(
      req({ countryId: "US", sectorType: "energy", productionPolicy: 5 }),
      { params }
    );
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.matchedCount).toBe(0);
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
  });

  it("returns 403 for a non-CEO", async () => {
    const { NextResponse } = await import("next/server");
    await wire([energySector("CA")]);
    const { requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(requireCeo).mockReturnValue(NextResponse.json({ error: "Not CEO" }, { status: 403 }));
    const res = await bulkSetSectorOperations(req({ countryId: "US", productionPolicy: 5 }), {
      params,
    });
    expect(res.status).toBe(403);
  });

  it("logs exactly one economic action per apply", async () => {
    const { logEconomicAction } = await import("@/lib/corporations/economicActionLog");
    await wire([energySector("CA"), energySector("NY")]);
    await bulkSetSectorOperations(
      req({ countryId: "US", sectorType: "energy", targetGrowthRate: 8 }),
      { params }
    );
    expect(vi.mocked(logEconomicAction)).toHaveBeenCalledTimes(1);
  });

  it("applies pricingPosture across matched holdings", async () => {
    await wire([energySector("CA"), energySector("NY")]);
    await bulkSetSectorOperations(
      req({ countryId: "US", sectorType: "energy", pricingPosture: -0.1 }),
      { params }
    );
    const ops = db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0];
    expect(ops).toHaveLength(2);
    expect(ops[0].updateOne.update.$set.pricingPosture).toBe(-0.1);
    expect(ops[1].updateOne.update.$set.pricingPosture).toBe(-0.1);
  });

  it("pricing-only leaves growth and output policy untouched", async () => {
    await wire([energySector("CA")]);
    await bulkSetSectorOperations(req({ countryId: "US", pricingPosture: 0.05 }), { params });
    const set =
      db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0][0].updateOne.update.$set;
    expect(set.pricingPosture).toBe(0.05);
    expect(set).not.toHaveProperty("productionPolicy"); // pragma: allowlist secret
    expect(set).not.toHaveProperty("targetGrowthRate");
  });

  it("goes back to the market price and drops prices set per good", async () => {
    await wire([energySector("CA")]);
    await bulkSetSectorOperations(req({ countryId: "US", pricingPosture: null }), { params });
    const { update } = db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0][0].updateOne;
    expect(update.$set.pricingPosture).toBeNull();
    expect(update.$unset).toEqual({ goodPricing: "" });
  });

  it("returns 400 when pricing is requested but clearing is off", async () => {
    const { getMarketSystemMode } = await import("@/lib/market/featureFlag");
    vi.mocked(getMarketSystemMode).mockResolvedValueOnce("off" as never);
    await wire([energySector("CA")]);
    const res = await bulkSetSectorOperations(req({ countryId: "US", pricingPosture: 0 }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
  });
  it("returns 400 for growth targets on a plants world (growth is retired)", async () => {
    const { getMarketSystemMode } = await import("@/lib/market/featureFlag");
    vi.mocked(getMarketSystemMode).mockResolvedValueOnce("plants" as never);
    await wire([energySector("CA")]);
    const res = await bulkSetSectorOperations(req({ countryId: "US", targetGrowthRate: 8 }), {
      params,
    });
    expect(res.status).toBe(400);
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
  });
});

describe("bulk wage controls", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("corporateSectors");
  });
  it("previews wages without writing and then applies the setting", async () => {
    await wire([{ ...energySector("CA"), laborCost: 2400, wageLevel: 1 }]);
    const response = await bulkSetSectorOperations(
      req({ countryId: "US", wageLevel: 1.2, preview: true }),
      { params }
    );
    // laborCost is stored per financial day (24 turns); the preview is per turn.
    expect((await response.json()).wages.costDeltaPerTurn).toBeCloseTo(20);
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
    await bulkSetSectorOperations(req({ countryId: "US", wageLevel: 1.2 }), { params });
    expect(
      db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0][0].updateOne.update.$set
        .wageLevel
    ).toBe(1.2);
  });
  it("rejects wage levels outside single-sector bounds", async () => {
    await wire([energySector("CA")]);
    expect(
      (await bulkSetSectorOperations(req({ countryId: "US", wageLevel: 0.1 }), { params })).status
    ).toBe(400);
  });
});

describe("bulkSetSectorOperations capacity", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("corporateSectors");
    const { getMarketSystemMode } = await import("@/lib/market/featureFlag");
    vi.mocked(getMarketSystemMode).mockResolvedValue("plants");
  });

  function bulkWriteResult(modifiedCount: number) {
    db.collectionMocks.corporateSectors.bulkWrite.mockResolvedValue({ modifiedCount } as never);
  }

  it("mothballs every running holding in scope and skips locked ones", async () => {
    const running = [energySector("CA"), energySector("NY")];
    const listed = { ...energySector("TX"), forSale: { price: 1 } };
    const financing = {
      ...energySector("WA"),
      constructionFinancing: { status: "funding" },
    };
    const already = { ...energySector("OR"), mothballed: true };
    await wire([...running, listed, financing, already]);
    bulkWriteResult(2);

    const res = await bulkSetSectorOperations(req({ countryId: "US", capacity: "mothball" }), {
      params,
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.capacity).toEqual({
      action: "mothball",
      eligibleCount: 2,
      lockedCount: 2,
      changedCount: 2,
    });
    const ops = db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0];
    expect(
      ops.map((o: { updateOne: { filter: { _id: ObjectId } } }) => o.updateOne.filter._id)
    ).toEqual(running.map((s) => s._id));
    expect(ops[0].updateOne.filter.forSale).toBeNull();
    expect(ops[0].updateOne.update.$set).toMatchObject({
      mothballed: true,
      activeCapacityPercent: 100,
    });
  });

  it("reactivates only mothballed holdings", async () => {
    const parked = { ...energySector("CA"), mothballed: true };
    await wire([parked, energySector("NY")]);
    bulkWriteResult(1);

    const res = await bulkSetSectorOperations(req({ countryId: "US", capacity: "reactivate" }), {
      params,
    });
    const body = await res.json();

    expect(body.capacity.changedCount).toBe(1);
    const ops = db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0];
    expect(ops).toHaveLength(1);
    expect(ops[0].updateOne.update.$set.mothballed).toBe(false);
    expect(ops[0].updateOne.update.$set).toMatchObject({
      pnlLossTurns: 0,
      producerZeroSalesTurns: 0,
      manualReactivatedTurn: 5,
    });
  });

  it("previews counts without writing", async () => {
    await wire([energySector("CA"), energySector("NY")]);
    const res = await bulkSetSectorOperations(
      req({ countryId: "US", capacity: "mothball", preview: true }),
      { params }
    );
    const body = await res.json();
    expect(body.capacity.eligibleCount).toBe(2);
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
  });

  it("refuses below the plants tier", async () => {
    const { getMarketSystemMode } = await import("@/lib/market/featureFlag");
    vi.mocked(getMarketSystemMode).mockResolvedValue("clearing");
    await wire([energySector("CA")]);
    const res = await bulkSetSectorOperations(req({ countryId: "US", capacity: "mothball" }), {
      params,
    });
    expect(res.status).toBe(400);
  });

  it("rejects capacity combined with another lever", async () => {
    await wire([energySector("CA")]);
    const res = await bulkSetSectorOperations(
      req({ countryId: "US", capacity: "mothball", productionPolicy: 5 }),
      { params }
    );
    expect(res.status).toBe(400);
  });
});

describe("company controls", () => {
  const plants = [
    { ...energySector("CA"), strategyId: "standard" },
    { ...energySector("NY"), strategyId: "standard", mothballed: true },
  ];

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    for (const name of ["corporateSectors", "corporations"]) db.collection(name);
    const { getMarketSystemMode } = await import("@/lib/market/featureFlag");
    vi.mocked(getMarketSystemMode).mockResolvedValue("plants");
    await wire(plants);
  });

  const send = (controls: object) => bulkSetSectorOperations(req({ controls }), { params });
  const updates = () =>
    db.collectionMocks.corporateSectors.bulkWrite.mock.calls[0][0].map(
      (op: { updateOne: { update: object } }) => op.updateOne.update
    );

  it("reaches every site of the company and writes only what moved", async () => {
    const response = await send({ pricing: { all: { target: 10 } } });
    expect(await response.json()).toMatchObject({ success: true, changedSites: 2 });
    expect(db.collectionMocks.corporateSectors.find.mock.calls[0][0]).toEqual({
      corporationId: corpId,
    });
    for (const update of updates()) {
      expect(update.$set.pricingPosture).toBe(0.1);
      expect(update.$set).not.toHaveProperty("wageLevel");
      expect(update.$set).not.toHaveProperty("productionPolicy"); // pragma: allowlist secret
      expect(update.$set).not.toHaveProperty("mothballed");
    }
  });

  it("marks a paused site as restarted by its owner", async () => {
    await send({ production: { all: { plantsRunning: 50 } } });
    const [running, paused] = updates();
    expect(running.$set).toMatchObject({ mothballed: false, activeCapacityPercent: 50 });
    expect(running.$set).not.toHaveProperty("manualReactivatedTurn");
    expect(paused.$set).toMatchObject({ mothballed: false, manualReactivatedTurn: 5 });
  });

  it("saves the expansion share without touching a site, and clears it at zero", async () => {
    await send({ expansion: { sharePct: 20, focus: "shortage" } });
    const write = db.collectionMocks.corporations.updateOne;
    expect(write.mock.calls[0][1].$set).toMatchObject({
      "expansion.sharePct": 20,
      "expansion.focus": "shortage",
    });
    await send({ expansion: { sharePct: 0, focus: "shortage" } });
    expect(write.mock.calls[1][1].$unset).toEqual({ expansion: "" });
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
  });

  it("refuses an unknown control and a caller who is not the CEO", async () => {
    expect((await send({ pricing: { all: { mode: "costPlus" } } })).status).toBe(400);
    const { NextResponse } = await import("next/server");
    const { requireCeo } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(requireCeo).mockReturnValue(NextResponse.json({ error: "Not CEO" }, { status: 403 }));
    expect((await send({ wage: 110 })).status).toBe(403);
    expect(db.collectionMocks.corporateSectors.bulkWrite).not.toHaveBeenCalled();
  });
});
