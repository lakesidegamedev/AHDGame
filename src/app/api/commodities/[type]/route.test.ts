import { bookPerTurn } from "@/lib/commodities/perTurnUnits";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { getAllCountryAccess, getEconomyVisibleCountryIds } from "@/lib/countryAccess";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { GET, getCommodityDetailData } from "./route";
import { buildCommodityMarketScope } from "@/app/commodity/[type]/lib/marketScope";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn().mockResolvedValue({ isAdmin: true }),
}));

vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/currency/corporationCapital")>()),
  loadFxRatesByCurrency: vi.fn(),
}));

vi.mock("@/lib/countryAccess", () => ({
  getAllCountryAccess: vi.fn(),
  getEconomyVisibleCountryIds: vi.fn(),
}));

const corpId = new ObjectId();

describe("advertising commodity detail", () => {
  let db: MockDb;

  beforeEach(() => {
    db = createMockDb();
    vi.mocked(getAllCountryAccess).mockResolvedValue({} as never);
    vi.mocked(getAuthUser).mockImplementation(vi.fn().mockResolvedValue({ isAdmin: true }));
    vi.mocked(loadFxRatesByCurrency).mockResolvedValue(
      new Map([
        ["USD", 2],
        ["GBP", 0.5],
      ])
    );
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 91 });
    db.collection("commodityPrices").findOne.mockResolvedValue({
      basePrice: 100,
      globalPrice: 100,
      // 1000 per turn, stored on the price phase's 24-turn basis.
      globalDemand: 24_000,
      turn: 91,
    });
    db.collection("gameConfig").findOne.mockResolvedValue({ marketSystemMode: "plants" });
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        { _id: corpId, name: "Retailer", type: "retail", countryId: "US", marketingBudget: 1e12 },
      ]);
    db.collection("corporateSectors")
      .find()
      .toArray.mockResolvedValue([
        {
          corporationId: corpId,
          sectorType: "retail",
          stateId: "CA",
          countryId: "US",
          revenue: 400_000,
          strategyId: "standard",
          producedUnits: 1000,
          operatingCapacityUnits: 1000,
        },
      ]);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([{ _id: "CA", countryId: "US" }]);
  });

  it("returns per-turn one-hop state estimates beside the latest observed load and freight supply on legacy sourcing worlds", async () => {
    db.collection("corporateSectors").find().toArray.mockResolvedValue([]);
    db.collection("commodityPrices").findOne.mockResolvedValue({
      basePrice: 1,
      globalSupply: 50 * 24,
      globalDemand: 50 * 24,
      stateSupply: { CA: 75 * 24 },
    });
    db.collection("commodityPrices")
      .find()
      .toArray.mockResolvedValue([{ commodity: "coal", stateSupply: { CA: 100 * 24 } }]);
    db.collection("sourcingNetworkLoad")
      .find()
      .toArray.mockResolvedValue([
        { turn: 91, freightTeuByState: { CA: { bulk: 12 * 24, special: 3 * 24, grid: 0 } } },
      ]);

    const data = await getCommodityDetailData("freight");

    expect(data.freightMode).toBe("sourcing");
    expect(data.freightNetwork).toEqual({
      turn: 91,
      states: {
        CA: { observedLoad: 15, capacity: 75, fullCapacityOneHopEstimate: 4 },
      },
    });
    expect(data.freightNetwork?.states.CA.capacity).toBe(data.stateSupply.CA);
    expect(db.collection("commodityPrices").find).toHaveBeenCalledWith({
      commodity: { $in: expect.any(Array) },
    });
  });

  it("omits legacy sourcing freightNetwork on funded worlds so freight matches the funded regional breakdown", async () => {
    db.collection("corporateSectors").find().toArray.mockResolvedValue([]);
    db.collection("gameConfig").findOne.mockResolvedValue({
      marketSystemMode: "plants",
      producerMarketLiveFromTurn: 1,
    });
    db.collection("commodityPrices").findOne.mockResolvedValue({
      basePrice: 3_000,
      turn: 91,
      globalSupply: 1_143_741,
      globalDemand: 1_197_371,
      stateSupply: { CA: 108_190.78 },
      stateDemand: { CA: 33_184.59 },
    });
    db.collection("sourcingNetworkLoad")
      .find()
      .toArray.mockResolvedValue([
        { turn: 91, freightTeuByState: { CA: { bulk: 162_286, special: 0, grid: 0 } } },
      ]);

    const data = await getCommodityDetailData("freight");

    expect(data.freightMode).toBe("funded");
    expect(data.freightNetwork).toBeUndefined();
    expect(data.stateSupply.CA).toBe(4_507.95);
    expect(data.stateDemand.CA).toBe(1_382.69);
  });

  it("reports only the global residual, even when configured budgets exceed stored demand", async () => {
    const response = await GET(new Request("http://localhost/api/commodities/advertising"), {
      params: Promise.resolve({ type: "advertising" }),
    });
    expect(response.status).toBe(200);
    expect(db.collection("corporateSectors").find).toHaveBeenCalledWith(
      {},
      {
        projection: expect.objectContaining({
          corporationId: 1,
          sectorType: 1,
          producedUnits: 1,
          operatingCapacityUnits: 1,
          revenue: 1,
        }),
      }
    );
    const data: Awaited<ReturnType<typeof getCommodityDetailData>> = await response.json();
    const plantDemand = data.topConsumers.reduce((sum, row) => sum + row.units, 0);
    const residual = data.demandDriver?.sourceUnits ?? -1;

    expect(plantDemand).toBeGreaterThan(0);
    expect(residual).toBeCloseTo(1000 - plantDemand, 1);
    expect(residual).toBeLessThanOrEqual(data.globalDemand);
    expect(data.demandDriver?.sourceLabel).toBe("Other global demand (including marketing)");
    expect(data.demandDriver?.sourceShare).toBeCloseTo((residual / 1000) * 100, 1);
    expect(data.demandDriver?.description).toContain("not an exact marketing total");
    expect(data.syntheticDemandSources).toEqual([
      expect.objectContaining({ name: "Other demand (including marketing)", units: residual }),
    ]);
    expect(data).not.toHaveProperty("advertisingBudgetDemand");
  });

  it("keeps corporate consumption on the plant-input basis when budgets change", async () => {
    const withBudget = await getCommodityDetailData("advertising");
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        { _id: corpId, name: "Retailer", type: "retail", countryId: "US", marketingBudget: 0 },
      ]);
    const withoutBudget = await getCommodityDetailData("advertising");

    expect(withBudget.topConsumers).toEqual(withoutBudget.topConsumers);
    expect(withBudget.topConsumersByCountry.US).toEqual(withoutBudget.topConsumersByCountry.US);
    expect(withBudget.demandDriver).toEqual(withoutBudget.demandDriver);
    expect(withBudget.syntheticDemandSources).toEqual(withoutBudget.syntheticDemandSources);
  });

  it("clamps a negative residual to zero", async () => {
    db.collection("commodityPrices").findOne.mockResolvedValue({ basePrice: 100, globalDemand: 1 });
    const data = await getCommodityDetailData("advertising");

    expect(data.demandDriver?.sourceUnits).toBe(0);
    expect(data.demandDriver?.sourceShare).toBe(0);
    expect(data.syntheticDemandSources).toEqual([]);
  });

  it("does not reconstruct quantities for the light header response", async () => {
    const data = await getCommodityDetailData("advertising", { includeHeavy: false });

    expect(data.demandDriver).not.toHaveProperty("sourceUnits");
    expect(data.demandDriver).not.toHaveProperty("sourceShare");
    expect(data.syntheticDemandSources).toEqual([]);
  });

  it.each([1000, 0])(
    "handles a market without plant consumers at total demand %s",
    async (total) => {
      db.collection("corporateSectors").find().toArray.mockResolvedValue([]);
      db.collection("commodityPrices").findOne.mockResolvedValue({
        basePrice: 100,
        globalDemand: total,
      });
      const data = await getCommodityDetailData("advertising");

      expect(data.topConsumers).toEqual([]);
      expect(data.demandDriver?.sourceUnits).toBe(bookPerTurn(total));
      expect(data.demandDriver?.sourceShare).toBe(total > 0 ? 100 : 0);
      expect(data.syntheticDemandSources).toHaveLength(total > 0 ? 1 : 0);
    }
  );

  it("keeps the residual global instead of attributing it to country or state markets", async () => {
    const data = await getCommodityDetailData("advertising");

    expect(buildCommodityMarketScope(data, null).syntheticDemandSources).toEqual(
      data.syntheticDemandSources
    );
    expect(buildCommodityMarketScope(data, "US").syntheticDemandSources).toEqual([]);
    expect(buildCommodityMarketScope(data, "US", "CA").syntheticDemandSources).toEqual([]);
    expect(data.demandDriver?.sourceLabel).toContain("global");
  });

  it("lists marketing-only private and public companies by normalized daily budget", async () => {
    const privateId = new ObjectId();
    const publicId = new ObjectId();
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: privateId,
          name: "Private advertiser",
          type: "retail",
          isPublic: false,
          liquidCurrencyCode: "GBP",
          headquartersState: "CA",
          marketingBudget: 100,
          sequentialId: 42,
          logoUrl: "/logo.png",
        },
        {
          _id: publicId,
          name: "Public advertiser",
          type: "retail",
          isPublic: true,
          ceoType: "npp",
          liquidCurrencyCode: "USD",
          headquartersState: "CA",
          marketingBudget: 300,
        },
        ...[0, -1, NaN, Infinity].map((marketingBudget) => ({
          _id: new ObjectId(),
          marketingBudget,
        })),
      ]);
    const response = await GET(new Request("http://localhost/api/commodities/advertising"), {
      params: Promise.resolve({ type: "advertising" }),
    });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.marketingBudgets).toEqual([
      expect.objectContaining({
        corpId: privateId.toString(),
        name: "Private advertiser",
        dailyBudgetAnchor: 200,
        headquartersState: "CA",
        countryId: "US",
        sequentialId: 42,
        logoUrl: "/logo.png",
        typeLabel: "Retail",
      }),
      expect.objectContaining({ corpId: publicId.toString(), dailyBudgetAnchor: 150 }),
    ]);
    expect(data.topConsumers.map((row: { corpId: string }) => row.corpId)).not.toContain(
      privateId.toString()
    );
  });

  it("uses authored FX for command-economy currencies and keeps unstamped anchor budgets", async () => {
    db.collection("gameState").findOne.mockResolvedValue({ preset: "1991" });
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        { _id: new ObjectId(), name: "Legacy", marketingBudget: 100 },
        {
          _id: new ObjectId(),
          name: "Ruble",
          countryId: "RU",
          liquidCurrencyCode: "RUB",
          marketingBudget: 100,
        },
      ]);
    const data = await getCommodityDetailData("advertising");
    const { eraRateForCurrency } = await import("@/lib/constants/currencies");
    expect(
      data.marketingBudgets?.find((row) => row.name === "Ruble")?.dailyBudgetAnchor
    ).toBeCloseTo(100 / eraRateForCurrency("RUB", "1991")!);
    expect(data.marketingBudgets?.find((row) => row.name === "Legacy")?.dailyBudgetAnchor).toBe(
      100
    );
  });

  it("adds no budget reads to light or non-advertising requests", async () => {
    const corps = db.collection("corporations");
    corps.find.mockClear();
    const light = await getCommodityDetailData("advertising", { includeHeavy: false });
    expect(light.marketingBudgets).toBeUndefined();
    expect(corps.find).not.toHaveBeenCalled();
    expect(loadFxRatesByCurrency).not.toHaveBeenCalled();
    const other = await getCommodityDetailData("steel");
    expect(other.marketingBudgets).toBeUndefined();
    expect(corps.find).toHaveBeenCalledTimes(1);
    expect(corps.find().project).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ marketingBudget: 1 })
    );
  });
  it("attributes company budgets to headquarters rather than registration or plant locations", async () => {
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "CA", countryId: "US" },
        { _id: "BRE", countryId: "DE" },
      ]);
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        {
          _id: corpId,
          name: "Foreign HQ",
          countryId: "US",
          headquartersState: "BRE",
          marketingBudget: 100,
        },
        { _id: new ObjectId(), name: "Unknown HQ", countryId: "US", marketingBudget: 50 },
      ]);
    const data = await getCommodityDetailData("advertising");
    expect(data.marketingBudgets).toHaveLength(2);
    expect(buildCommodityMarketScope(data, "US").marketingBudgets).toEqual([]);
    expect(buildCommodityMarketScope(data, "DE").marketingBudgets?.map((row) => row.name)).toEqual([
      "Foreign HQ",
    ]);
    expect(
      buildCommodityMarketScope(data, "DE", "BRE").marketingBudgets?.map((row) => row.name)
    ).toEqual(["Foreign HQ"]);
    expect(buildCommodityMarketScope(data, "US", "CA").marketingBudgets).toEqual([]);
  });

  it("includes economy-preview regions for non-admin readers while keeping hidden countries out", async () => {
    vi.mocked(getAuthUser).mockResolvedValue(null);
    vi.mocked(getEconomyVisibleCountryIds).mockResolvedValue(["US", "DE"]);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "CA", countryId: "US" },
        { _id: "BRE", countryId: "DE" },
        { _id: "LON", countryId: "UK" },
      ]);
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        { _id: corpId, name: "Economy preview", headquartersState: "BRE", marketingBudget: 100 },
        {
          _id: new ObjectId(),
          name: "Hidden country",
          headquartersState: "LON",
          marketingBudget: 100,
        },
      ]);
    const data = await getCommodityDetailData("advertising");
    expect(data.marketingBudgets?.map((row) => row.name)).toEqual(["Economy preview"]);
    expect(data.stateCountryMap).toEqual({ CA: "US", BRE: "DE" });
  });

  it("returns recorded regional figures for registered economy-only countries without exposing company details", async () => {
    vi.mocked(getAuthUser).mockResolvedValue(null);
    vi.mocked(getEconomyVisibleCountryIds).mockResolvedValue(["US"]);
    vi.mocked(getAllCountryAccess).mockResolvedValue({ AT: { registered: true } } as never);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "CA", countryId: "US" },
        { _id: "AT_VIE", countryId: "AT" },
        { _id: "AT_NOE", countryId: "AT" },
        { _id: "HIDDEN", countryId: "DE" },
      ]);
    db.collection("commodityPrices").findOne.mockResolvedValue({
      commodity: "steel",
      basePrice: 100,
      turn: 91,
      stateSupply: { CA: 24, AT_VIE: 48, HIDDEN: 96 },
      stateDemand: { CA: 24, AT_VIE: 72, AT_NOE: 20, HIDDEN: 96 },
    });
    const response = await GET(new Request("http://localhost/api/commodities/steel"), {
      params: Promise.resolve({ type: "steel" }),
    });
    const data = await response.json();
    expect(data.stateCountryMap).toEqual({ CA: "US", AT_VIE: "AT" });
    expect(data.stateSupply).toEqual({ CA: 1, AT_VIE: 2 });
    expect(data.stateDemand).toEqual({ CA: 1, AT_VIE: 3 });
    expect(buildCommodityMarketScope(data, "AT").stateCountryMap).toEqual({ AT_VIE: "AT" });
  });

  it("omits inaccessible and unknown headquarters for non-admin readers", async () => {
    vi.mocked(getAuthUser).mockResolvedValue(null);
    vi.mocked(getEconomyVisibleCountryIds).mockResolvedValue(["US"]);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "CA", countryId: "US" },
        { _id: "BRE", countryId: "DE" },
      ]);
    db.collection("corporations")
      .find()
      .toArray.mockResolvedValue([
        { _id: corpId, name: "Visible", headquartersState: "CA", marketingBudget: 100 },
        { _id: new ObjectId(), name: "Hidden", headquartersState: "BRE", marketingBudget: 100 },
        { _id: new ObjectId(), name: "Unknown", marketingBudget: 100 },
      ]);
    const data = await getCommodityDetailData("advertising");
    expect(data.marketingBudgets?.map((row) => row.name)).toEqual(["Visible"]);
  });

  it("shows a country's funded book, public buyers included, when the prices' turn has one", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 91,
      worldEpochId: "epoch",
    });
    db.collection("commodityPrices").findOne.mockResolvedValue({
      commodity: "advertising",
      basePrice: 100,
      globalPrice: 100,
      globalSupply: 1000,
      globalDemand: 3000,
      // Stored national demand only counts buyers placed in a state.
      nationalSupply: { US: 800 },
      nationalDemand: { US: 40 },
      turn: 91,
    });
    db.collection("producerMarketOutcomes").findOne.mockResolvedValue({
      books: [
        {
          countryId: "US",
          commodity: "advertising",
          supply: 800,
          demand: 2500,
          requested: 2400,
          filled: 700,
          imports: 0,
          exports: 100,
        },
      ],
    });

    const data = await getCommodityDetailData("advertising");

    expect(db.collection("producerMarketOutcomes").findOne).toHaveBeenCalledWith(
      { _id: "epoch:91" },
      { projection: { books: 1, regionalGovernmentPurchases: 1 } }
    );
    expect(data.nationalBalanceSource).toBe("funded_book");
    expect(data.nationalDemand).toEqual({ US: bookPerTurn(2400) });
    expect(data.reachableBooks?.US).toMatchObject({
      domesticDemand: bookPerTurn(2400),
      exports: bookPerTurn(100),
    });
    const scope = buildCommodityMarketScope(data, "US");
    expect(scope.demand).toBe(bookPerTurn(2400));
    expect(scope.filled).toBe(bookPerTurn(700));
    expect(scope.demandBasis).toBe("funded_orders");
  });

  it("reads government purchases from the matching epoch and price turn only", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 91,
      worldEpochId: "epoch",
    });
    db.collection("commodityPrices").findOne.mockResolvedValue({
      commodity: "healthcare_services",
      basePrice: 100,
      turn: 90,
    });
    db.collection("producerMarketOutcomes").findOne.mockImplementation(
      async (query: { _id: string }) =>
        query._id === "epoch:90"
          ? {
              books: [
                {
                  countryId: "US",
                  commodity: "healthcare_services",
                  supply: 1,
                  demand: 1,
                  imports: 0,
                  exports: 0,
                },
              ],
              regionalGovernmentPurchases: { byState: { CA: 3 }, unlocated: 2 },
            }
          : null
    );
    const data = await getCommodityDetailData("healthcare_services");
    expect(data.regionalGovernmentPurchases).toEqual({
      turn: 90,
      byState: { CA: 3 },
      unlocated: 2,
      otherRegional: 0,
    });
    expect(db.collection("producerMarketOutcomes").findOne).toHaveBeenCalledWith(
      { _id: "epoch:90" },
      { projection: { books: 1, regionalGovernmentPurchases: 1 } }
    );
    db.collection("producerMarketOutcomes").findOne.mockResolvedValue(null);
    expect(
      (await getCommodityDetailData("healthcare_services")).regionalGovernmentPurchases
    ).toBeNull();
  });

  it("does not expose government purchases for hidden states", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 91,
      worldEpochId: "epoch",
    });
    vi.mocked(getAuthUser).mockResolvedValue(null);
    vi.mocked(getEconomyVisibleCountryIds).mockResolvedValue(["US"]);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue([
        { _id: "CA", countryId: "US" },
        { _id: "AT_VIE", countryId: "AT" },
      ]);
    db.collection("commodityPrices").findOne.mockResolvedValue({
      commodity: "healthcare_services",
      basePrice: 100,
      turn: 91,
    });
    db.collection("producerMarketOutcomes").findOne.mockResolvedValue({
      books: [
        {
          countryId: "US",
          commodity: "healthcare_services",
          supply: 1,
          demand: 1,
          imports: 0,
          exports: 0,
        },
      ],
      regionalGovernmentPurchases: { byState: { CA: 3, AT_VIE: 7 }, unlocated: 2 },
    });
    const response = await GET(
      new Request("http://localhost/api/commodities/healthcare_services"),
      { params: Promise.resolve({ type: "healthcare_services" }) }
    );
    const data = await response.json();
    expect(data.regionalGovernmentPurchases).toEqual({
      turn: 91,
      byState: { CA: 3 },
      otherRegional: 7,
      unlocated: 2,
    });
    expect(JSON.stringify(data.regionalGovernmentPurchases)).not.toContain("AT_VIE");
  });

  it("keeps the stored national figures when the turn has no funded book", async () => {
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 91,
      worldEpochId: "epoch",
    });
    db.collection("commodityPrices").findOne.mockResolvedValue({
      basePrice: 100,
      globalDemand: 3000,
      nationalDemand: { US: 40 },
      turn: 91,
    });
    db.collection("producerMarketOutcomes").findOne.mockResolvedValue(null);

    const data = await getCommodityDetailData("advertising");

    expect(data.nationalBalanceSource).toBe("modelled");
    expect(data.nationalDemand).toEqual({ US: bookPerTurn(40) });
  });
});
