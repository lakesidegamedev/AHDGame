import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn().mockResolvedValue(null) }));

describe("GET /api/corporations/[id]/commodity-history", () => {
  const corpId = new ObjectId();
  let memory: ReturnType<typeof createInMemoryDb>;

  beforeEach(async () => {
    vi.clearAllMocks();
    memory = createInMemoryDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(memory as unknown as Db);

    memory.seed("corporations", [
      {
        _id: corpId,
        sequentialId: 7,
        name: "Rustbelt Extraction",
        countryId: "US",
        isPrivate: false,
      },
    ]);
    memory.seed("gameState", [{ _id: "current", currentTurn: 20, worldEpochId: "epoch1" }]);
    memory.seed("states", [
      { _id: "US_OH", countryId: "US" },
      { _id: "DE_BY", countryId: "DE" },
    ]);
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        stateId: "US_OH",
        sectorType: "extraction",
        revenue: 600,
      },
      {
        _id: new ObjectId(),
        corporationId: corpId,
        stateId: "DE_BY",
        sectorType: "extraction",
        revenue: 400,
      },
    ]);
    memory.seed("corporationHistory", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        turn: 10,
        commodityOutput: { iron: 100 },
        commodityOutputBasis: "market-receipts-per-turn-v1",
        sectorRevenueByTypeState: [
          { sectorType: "extraction", stateId: "US_OH", revenueAnchor: 300 },
          { sectorType: "extraction", stateId: "DE_BY", revenueAnchor: 100 },
        ],
      },
      {
        _id: new ObjectId(),
        corporationId: corpId,
        turn: 20,
        commodityOutput: { iron: 200 },
        commodityOutputBasis: "market-receipts-per-turn-v1",
      },
    ]);
    memory.seed("producerMarketCompanyBooks", [
      {
        _id: "epoch1:20:iron",
        worldEpoch: "epoch1",
        turn: 20,
        commodity: "iron",
        rows: [
          {
            countryId: "US",
            accountId: corpId.toString(),
            offered: 150,
            sold: 150,
            requested: 0,
            filled: 0,
          },
          {
            countryId: "DE",
            accountId: corpId.toString(),
            offered: 50,
            sold: 50,
            requested: 0,
            filled: 0,
          },
        ],
      },
    ]);
    memory.seed("commodityFlows", [
      {
        _id: new ObjectId(),
        commodity: "iron",
        turn: 10,
        supplyUnits: 2000 * TURNS_PER_DAY,
        stockUnits: 500 * TURNS_PER_DAY,
        byCountry: {
          US: { supply: 500 * TURNS_PER_DAY },
          DE: { supply: 300 * TURNS_PER_DAY },
        },
      },
      {
        _id: new ObjectId(),
        commodity: "iron",
        turn: 20,
        supplyUnits: 4000 * TURNS_PER_DAY,
        stockUnits: 600 * TURNS_PER_DAY,
      },
    ]);
    memory.seed("producerMarketOutcomes", [
      {
        _id: "epoch1:20",
        turn: 20,
        books: [
          {
            countryId: "US",
            commodity: "iron",
            supply: 1000 * TURNS_PER_DAY,
            demand: 900 * TURNS_PER_DAY,
            imports: 0,
            exports: 0,
            supplyBy: { company: 300 * TURNS_PER_DAY, wideEconomy: 700 * TURNS_PER_DAY },
          },
          {
            countryId: "DE",
            commodity: "iron",
            supply: 3000 * TURNS_PER_DAY,
            demand: 2900 * TURNS_PER_DAY,
            imports: 0,
            exports: 0,
            supplyBy: { company: 500 * TURNS_PER_DAY, wideEconomy: 2500 * TURNS_PER_DAY },
          },
        ],
      },
    ]);
  });

  it("returns 400 for an unknown country scope", async () => {
    const { GET } = await import("./route");
    const res = await GET(
      new Request("https://example.com/api/corporations/7/commodity-history?scope=ZZ"),
      { params: Promise.resolve({ id: "7" }) }
    );
    expect(res.status).toBe(400);
  });

  it("resolves scope=auto to the home country and includes corporate and total shares", async () => {
    const { GET } = await import("./route");
    const res = await GET(
      new Request("https://example.com/api/corporations/7/commodity-history?scope=auto"),
      { params: Promise.resolve({ id: "7" }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.homeCountryId).toBe("US");
    expect(json.scope).toBe("US");
    expect(json.availableCountries).toEqual([
      { countryId: "US", isHome: true },
      { countryId: "DE", isHome: false },
    ]);
    expect(json.series).toHaveLength(1);
    expect(json.series[0].points).toEqual([
      {
        turn: 10,
        outputUnits: 75,
        globalSupplyUnits: 500,
        sharePercent: 15,
        corporateSupplyUnits: null,
        corporateSharePercent: null,
        stockUnits: 500,
        outputEstimated: true,
      },
      {
        turn: 20,
        outputUnits: 150,
        globalSupplyUnits: 1000,
        sharePercent: 15,
        corporateSupplyUnits: 300,
        corporateSharePercent: 50,
        stockUnits: 600,
      },
    ]);
  });

  it("aggregates across all countries for scope=global", async () => {
    const { GET } = await import("./route");
    const res = await GET(
      new Request("https://example.com/api/corporations/7/commodity-history?scope=global"),
      { params: Promise.resolve({ id: "7" }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.scope).toBe("global");
    expect(json.series[0].points[1]).toEqual({
      turn: 20,
      outputUnits: 200,
      globalSupplyUnits: 4000,
      sharePercent: 5,
      corporateSupplyUnits: 800,
      corporateSharePercent: 25,
      stockUnits: 600,
    });
  });

  it("falls back to global on scope=auto when the corp only produces abroad", async () => {
    for (const col of ["corporateSectors", "corporationHistory", "producerMarketCompanyBooks"]) {
      memory.collection(col).docs.length = 0;
    }
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        stateId: "DE_BY",
        sectorType: "extraction",
        revenue: 400,
      },
    ]);
    memory.seed("corporationHistory", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        turn: 20,
        commodityOutput: { iron: 50 },
        commodityOutputBasis: "market-receipts-per-turn-v1",
        sectorRevenueByTypeState: [
          { sectorType: "extraction", stateId: "DE_BY", revenueAnchor: 400 },
        ],
      },
    ]);
    memory.seed("producerMarketCompanyBooks", [
      {
        _id: "epoch1:20:iron",
        worldEpoch: "epoch1",
        turn: 20,
        commodity: "iron",
        rows: [
          {
            countryId: "DE",
            accountId: corpId.toString(),
            offered: 50,
            sold: 50,
            requested: 0,
            filled: 0,
          },
        ],
      },
    ]);

    const { GET } = await import("./route");
    const res = await GET(
      new Request("https://example.com/api/corporations/7/commodity-history?scope=auto"),
      { params: Promise.resolve({ id: "7" }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.scope).toBe("global");
    expect(json.availableCountries).toEqual([
      { countryId: "US", isHome: true },
      { countryId: "DE", isHome: false },
    ]);
    expect(json.series[0].points[0].outputUnits).toBe(50);
  });
});
