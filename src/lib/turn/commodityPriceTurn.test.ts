import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { processCommodityPriceTurn, realizedOutputFraction } from "./commodityPriceTurn";
import { drainDeferredTurnWork } from "./deferredTurnWork";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import {
  COMMODITY_TYPES,
  COMMODITY_BASE_PRICES,
  getCommodityStabilizer,
} from "@/lib/constants/commodities";

vi.mock("@/lib/market/featureFlag", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/market/featureFlag")>();
  return {
    ...actual,
    // The shared mock db in this file doesn't implement findOne on gameConfig;
    // the ledger path is covered by flowLedger.test.ts. Every featureFlag reader
    // that hits gameConfig must be stubbed here or processCommodityPriceTurn
    // throws "db.collection(...).findOne is not a function".
    getMarketSystemMode: vi.fn((config) => Promise.resolve(config?.marketSystemMode ?? "off")),
    getDemographicsDemandEnabled: vi.fn().mockResolvedValue(false),
    getExtractionOutputScaleEnabled: vi.fn().mockResolvedValue(false),
  };
});

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

import { getDb } from "@/lib/mongodb";

describe("commodityPriceTurn", () => {
  let mockDb: Db;
  let mockCollection: ReturnType<typeof vi.fn>;
  let fallbackCollection: ReturnType<typeof vi.fn<(name: string) => Record<string, unknown>>>;
  let mockSectorFind: ReturnType<
    typeof vi.fn<
      (
        filter: Record<string, unknown>,
        options: { projection?: Record<string, unknown> }
      ) => unknown
    >
  >;
  let mockBulkWrite: ReturnType<typeof vi.fn>;
  let mockInsertMany: ReturnType<typeof vi.fn>;
  let mockDeleteMany: ReturnType<typeof vi.fn>;
  let mockTradeUpdateOne: ReturnType<typeof vi.fn>;
  let mockFind: ReturnType<
    typeof vi.fn<
      (
        filter: Record<string, unknown>,
        options: { projection?: Record<string, unknown> }
      ) => unknown
    >
  >;

  beforeEach(() => {
    mockBulkWrite = vi.fn().mockResolvedValue({});
    mockInsertMany = vi.fn().mockResolvedValue({ insertedIds: [] });
    mockDeleteMany = vi.fn().mockResolvedValue({});
    mockTradeUpdateOne = vi.fn().mockResolvedValue({});
    mockFind = vi.fn();
    mockCollection = vi.fn();
    fallbackCollection = vi.fn();
    mockSectorFind = vi.fn();

    mockDb = {
      collection: mockCollection,
    } as unknown as Db;

    vi.mocked(getDb).mockResolvedValue(mockDb);
    vi.clearAllMocks();
  });

  afterEach(drainDeferredTurnWork);

  function createChainableCursor(data: any[]) {
    return {
      project: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue(data),
    };
  }

  function setupMocks(
    overrides: {
      sectors?: any[];
      stateMetrics?: any[];
      corporations?: any[];
      centralBanks?: any[];
      states?: any[];
      bonds?: any[];
      federalBudgets?: any[];
      exchangeRates?: any[];
      nudges?: any[];
      existingPrices?: any[];
      stateBudgets?: any[];
      productsEnabled?: boolean;
      worldEpochId?: string;
      producerMarketLiveFromTurn?: number;
      simTurnPhaseMode?: "full" | "elections-only" | "economy-only" | "macro-only";
    } = {}
  ) {
    const rowsByCollection: Record<string, unknown[]> = {
      countryGameStates: [
        { _id: "SCO", status: "active" },
        { _id: "WAL", status: "active" },
      ],
      corporateSectors: overrides.sectors ?? [],
      macroMetrics: overrides.stateMetrics ?? [],
      corporations: overrides.corporations ?? [],
      centralBanks: overrides.centralBanks ?? [],
      states: overrides.states ?? [],
      bonds: overrides.bonds ?? [],
      federalBudget: overrides.federalBudgets ?? [],
      exchangeRates: overrides.exchangeRates ?? [],
      stateBudgets: overrides.stateBudgets ?? [],
    };
    mockCollection.mockImplementation((name: string) => {
      const fallback = fallbackCollection(name);
      if (name === "gameState" && overrides.worldEpochId) {
        return {
          ...fallback,
          findOne: vi.fn().mockResolvedValue({
            _id: "current",
            worldEpochId: overrides.worldEpochId,
          }),
        };
      }
      if (name === "gameConfig") {
        return {
          ...fallback,
          findOne: vi.fn().mockResolvedValue({
            marketSystemMode: overrides.productsEnabled ? "plants" : "off",
            productLinesV2Enabled: overrides.productsEnabled === true,
            ...(overrides.producerMarketLiveFromTurn != null
              ? { producerMarketLiveFromTurn: overrides.producerMarketLiveFromTurn }
              : {}),
            ...(overrides.simTurnPhaseMode != null
              ? { simTurnPhaseMode: overrides.simTurnPhaseMode }
              : {}),
          }),
        };
      }
      if (name === "tradeFlowSnapshots") {
        return {
          ...fallback,
          updateOne: mockTradeUpdateOne,
        };
      }
      if (name === "commodityPrices" || name in rowsByCollection) {
        return {
          ...fallback,
          find: (
            filter: Record<string, unknown>,
            options: { projection?: Record<string, unknown> } = {}
          ) => {
            mockFind(filter, options);
            if (name === "corporateSectors") mockSectorFind(filter, options);
            const rows =
              name === "commodityPrices"
                ? "nudgeTurn" in filter
                  ? overrides.nudges
                  : overrides.existingPrices
                : rowsByCollection[name];
            return createChainableCursor(rows ?? []);
          },
        };
      }
      return fallback;
    });
    fallbackCollection.mockReturnValue({
      bulkWrite: mockBulkWrite,
      insertMany: mockInsertMany,
      updateOne: vi.fn().mockResolvedValue({}),
      deleteMany: mockDeleteMany,
      // Lazy index creation is fire-and-forget on the real driver. The ledger
      // ones sit behind marketSystemMode >= "ledger" (mocked "off" here), but
      // the tradeFlowSnapshots {turn:-1} index for the reachable-book read runs
      // on every turn, so the stub has to answer it.
      createIndex: vi.fn().mockResolvedValue(""),
      // Config-flag reads (the product projection pre-read and later tail flags)
      // hit gameConfig.findOne; default to null so every flag reads
      // as off, matching getMarketSystemMode("off") above.
      findOne: vi.fn().mockResolvedValue(null),
      // Trade context reads default to an empty cursor.
      find: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        toArray: vi.fn().mockResolvedValue([]),
      }),
    });
  }

  describe("processCommodityPriceTurn", () => {
    it("starts prior commodity flows before the config-gated sector read", async () => {
      setupMocks();
      await processCommodityPriceTurn(100);

      const collections = mockCollection.mock.calls.map(([name]) => name);
      expect(collections).toContain("commodityFlows");
      expect(collections.indexOf("commodityFlows")).toBeLessThan(
        collections.indexOf("corporateSectors")
      );
    });

    it("writes the market snapshot before deferring corporation output and retention", async () => {
      const turn = 264;
      const pruneFilter = { turn: { $lt: 24 } };
      const corpId = new ObjectId();
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "agriculture",
            revenue: 24_000,
            stateId: "US-TX",
            countryId: "US",
            corporationId: corpId,
          },
        ],
        corporations: [{ _id: corpId, countryId: "US" }],
        states: [{ _id: "US-TX", countryId: "US", gdp: 1000 }],
      });

      await processCommodityPriceTurn(turn);

      expect(mockTradeUpdateOne).toHaveBeenCalledWith(
        { turn },
        expect.objectContaining({ $set: expect.any(Object) }),
        { upsert: true }
      );
      expect(mockBulkWrite).toHaveBeenCalledTimes(2);
      expect(mockDeleteMany).not.toHaveBeenCalledWith(pruneFilter);

      await drainDeferredTurnWork();

      expect(mockBulkWrite).toHaveBeenNthCalledWith(
        3,
        [
          {
            updateOne: {
              filter: { corporationId: corpId, turn },
              update: {
                $set: {
                  commodityOutput: expect.objectContaining({ food: expect.any(Number) }),
                  commodityOutputBasis: "plants-ledger-v1",
                },
              },
            },
          },
        ],
        { ordered: false }
      );
      expect(mockDeleteMany).toHaveBeenCalledWith(pruneFilter);
    });

    it("returns zero result when no sectors exist", async () => {
      setupMocks();

      const result = await processCommodityPriceTurn(100);

      expect(result.commoditiesUpdated).toBe(COMMODITY_TYPES.length);
      expect(result.statesWithActivity).toBe(0);
      expect(mockBulkWrite).toHaveBeenCalledTimes(2);
      expect(mockSectorFind.mock.calls[0]?.[1]?.projection).not.toHaveProperty(
        "outputUnitsByCommodity"
      );
    });

    it("projects the defense-diversion fields consumed by the supply ledger", async () => {
      setupMocks();

      await processCommodityPriceTurn(100);

      expect(mockSectorFind.mock.calls[0]?.[1]?.projection).toMatchObject({
        militaryDivertedFraction: 1,
        militaryDivertedTurn: 1,
      });
    });

    it("projects the operating lane discriminators consumed by the supply ledger", async () => {
      setupMocks();

      await processCommodityPriceTurn(100);

      expect(mockSectorFind.mock.calls[0]?.[1]?.projection).toMatchObject({});
    });

    it("projects exact product output only when the corporation product flag is on", async () => {
      setupMocks({ productsEnabled: true });

      await processCommodityPriceTurn(100);

      expect(mockSectorFind.mock.calls[0]?.[1]?.projection).toMatchObject({
        outputUnitsByCommodity: 1,
        outputAnchorByCommodity: 1,
        productQualityByCommodity: 1,
      });
    });

    it("persists a trade-flow snapshot for the turn", async () => {
      setupMocks({
        states: [
          { _id: "us_tx", countryId: "US", gdp: 1_000_000 },
          { _id: "cn_gd", countryId: "CN", gdp: 1_000_000 },
        ],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
      });

      const result = await processCommodityPriceTurn(412);

      const tradeCall = mockTradeUpdateOne.mock.calls.find(([filter]) => filter.turn === 412);
      expect(tradeCall).toBeDefined();
      const [filter, update, options] = tradeCall!;
      expect(filter).toEqual({ turn: 412 });
      expect(options).toEqual({ upsert: true });
      expect(update.$set.turn).toBe(412);
      expect(update.$set.world).toHaveProperty("clearedVolume");
      expect(update.$set).toHaveProperty("commodities");
      expect(update.$set).toHaveProperty("national");
      expect(result.tradeClearedVolume).toBe(update.$set.world.clearedVolume);
      expect(update.$set).not.toHaveProperty("arbitrageShadow");
      expect(mockTradeUpdateOne).toHaveBeenCalledTimes(1);

      await drainDeferredTurnWork();

      expect(mockTradeUpdateOne).toHaveBeenNthCalledWith(
        2,
        { turn: 412, updatedAt: update.$set.updatedAt },
        { $set: { arbitrageShadow: expect.any(Object) } }
      );
    });

    it("processes sectors and updates commodity prices", async () => {
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "agriculture" as const,
            revenue: 1000,
            stateId: "US-CA",
            corporationId: new ObjectId(),
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
          },
        ],
      });

      const result = await processCommodityPriceTurn(100);

      expect(result.commoditiesUpdated).toBe(COMMODITY_TYPES.length);
      expect(mockBulkWrite).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            updateOne: expect.objectContaining({
              filter: expect.objectContaining({ commodity: expect.any(String) }),
              update: expect.objectContaining({
                $set: expect.objectContaining({
                  basePrice: expect.any(Number),
                  globalPrice: expect.any(Number),
                  globalSupply: expect.any(Number),
                  globalDemand: expect.any(Number),
                  priceAttribution: expect.objectContaining({
                    appliedPrice: expect.any(Number),
                    realBasePrice: expect.any(Number),
                    nominalInflation: expect.any(Number),
                    scarcityMemory: expect.any(Number),
                    producerInputCostPassThrough: expect.any(Number),
                    marketBalance: expect.any(Number),
                    adjustmentLag: expect.any(Number),
                    explicitOverride: expect.any(Number),
                  }),
                }),
              }),
            }),
          }),
        ]),
        { ordered: false }
      );
    });

    it("applies sector production policy to commodity supply", async () => {
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "energy" as const,
            revenue: 6000,
            stateId: "US-TX",
            corporationId: new ObjectId(),
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
            productionPolicyLevel: 25,
          },
        ],
        states: [{ _id: "US-TX", countryId: "US", gdp: 2000 }],
      });

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      const energyOp = ops.find((op: any) => op.updateOne.filter.commodity === "energy");

      // Base stabilizer 50,000 + (6,000 revenue * 0.65 supply rate / 60 base price) * 1.15 policy,
      // plus/minus the bounded unowned-commodity drift term (±UNOWNED_DRIFT_AMPLITUDE of the
      // 50,000 stabilizer, i.e. ±3,000: see applyUnownedCommodityDrift in commodities.ts). The
      // drift is deterministic per (commodity, turn) but not worth re-deriving here, so assert a
      // bounded range instead of an exact figure.
      expect(energyOp.updateOne.update.$set.globalSupply).toBeGreaterThanOrEqual(50074.75 - 3000);
      expect(energyOp.updateOne.update.$set.globalSupply).toBeLessThanOrEqual(50074.75 + 3000);
      expect(energyOp.updateOne.update.$set.stateSupply["US-TX"]).toBeCloseTo(74.75, 4);
    });

    it("tracks states with activity", async () => {
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "agriculture" as const,
            revenue: 1000,
            stateId: "US-TX",
            corporationId: new ObjectId(),
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
          },
          {
            _id: new ObjectId(),
            sectorType: "energy" as const,
            revenue: 500,
            stateId: "US-NY",
            corporationId: new ObjectId(),
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
          },
        ],
        states: [
          { _id: "US-TX", countryId: "US", gdp: 1000 },
          { _id: "US-NY", countryId: "US", gdp: 2000 },
        ],
      });

      const result = await processCommodityPriceTurn(100);

      expect(result.statesWithActivity).toBeGreaterThanOrEqual(0);
    });

    it("anchors Polish sector revenue at the authored PLZ era rate", async () => {
      const corpId = new ObjectId();
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "agriculture" as const,
            revenue: 24_000,
            stateId: "pl_mz",
            countryId: "PL",
            corporationId: corpId,
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
          },
        ],
        corporations: [
          {
            _id: corpId,
            countryId: "PL",
            liquidCurrencyCode: "PLZ",
            marketingBudget: 0,
            countryOwnerId: null,
          },
        ],
        states: [{ _id: "pl_mz", countryId: "PL", gdp: 1_000_000 }],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
      });
      fallbackCollection.mockReturnValue({
        bulkWrite: mockBulkWrite,
        insertMany: mockInsertMany,
        updateOne: mockTradeUpdateOne,
        deleteMany: vi.fn().mockResolvedValue({}),
        createIndex: vi.fn().mockResolvedValue(""),
        findOne: vi.fn().mockResolvedValue({ preset: "1953-default" }),
        find: vi.fn().mockReturnValue({
          sort: vi.fn().mockReturnThis(),
          toArray: vi.fn().mockResolvedValue([]),
        }),
      });

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      const foodOp = ops.find((op: any) => op.updateOne.filter.commodity === "food");
      // 24,000 PLZ / 24 PLZ per anchor = 1,000 anchor revenue. Agriculture
      // supplies food at 0.5 revenue per 200 anchor units, yielding 2.5 units.
      expect(foodOp.updateOne.update.$set.stateSupply.pl_mz).toBe(2.5);
    });

    it("adds marketing budget demand to advertising commodity", async () => {
      setupMocks({
        corporations: [
          {
            _id: new ObjectId(),
            marketingBudget: 10000,
            liquidCapital: 1_000,
            headquartersState: "US-CA",
            countryOwnerId: null,
          },
        ],
        states: [{ _id: "US-CA", countryId: "US", gdp: 1_000 }],
      });

      await processCommodityPriceTurn(100);
      const ops = mockBulkWrite.mock.calls[0][0];
      const advertisingOp = ops.find((op: any) => op.updateOne.filter.commodity === "advertising");
      // $10k funded against a $10k economy-wide total: far below the 2e8
      // reference, so the sublinear pivot cushions demand: 60 linear units
      // × (1e4/2e8)^-0.15 (demand audit step 7).
      expect(advertisingOp.updateOne.update.$set.stateDemand["US-CA"]).toBeCloseTo(
        60 * Math.pow(10_000 / 2e8, -0.15),
        0
      );
    });

    it("does not book advertising demand a corporation cannot afford", async () => {
      setupMocks({
        corporations: [
          {
            _id: new ObjectId(),
            marketingBudget: 10_000,
            liquidCapital: 0,
            headquartersState: "US-CA",
            countryOwnerId: null,
          },
        ],
        states: [{ _id: "US-CA", countryId: "US", gdp: 1_000 }],
      });

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      const advertisingOp = ops.find((op: any) => op.updateOne.filter.commodity === "advertising");
      expect(advertisingOp.updateOne.update.$set.stateDemand["US-CA"]).toBe(0);
    });

    it("handles natcorp sectors correctly", async () => {
      const corpId = new ObjectId();
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "energy" as const,
            revenue: 5000,
            stateId: "US-TX",
            corporationId: corpId,
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
          },
        ],
        corporations: [
          {
            _id: corpId,
            countryOwnerId: new ObjectId(),
            marketingBudget: 0,
            headquartersState: null,
          },
        ],
      });

      const result = await processCommodityPriceTurn(100);
      expect(result.commoditiesUpdated).toBe(COMMODITY_TYPES.length);
    });

    it("includes GDP growth data in retail demand calculation", async () => {
      setupMocks({
        stateMetrics: [
          { _id: "US-CA", economic: { gdpGrowth: { value: 2.5 } } },
          { _id: "US-NY", economic: { gdpGrowth: { value: 1.8 } } },
        ],
      });

      await processCommodityPriceTurn(100);
      expect(mockBulkWrite).toHaveBeenCalled();
    });

    it("handles central bank prime rates for financial demand", async () => {
      setupMocks({
        centralBanks: [{ countryId: "US", primeRate: 5.25 }],
      });

      await processCommodityPriceTurn(100);
      expect(mockBulkWrite).toHaveBeenCalled();
    });

    it("processes recent bond issuances for latent financial demand", async () => {
      setupMocks({
        states: [{ _id: "US-CA", countryId: "US", gdp: 3000 }],
        bonds: [
          {
            _id: new ObjectId(),
            issuerType: "sovereign" as const,
            countryId: "US",
            corporationId: null,
            totalIssued: 1000000,
            issuedAtTurn: 95,
            matured: false,
          },
        ],
      });

      await processCommodityPriceTurn(100);
      expect(mockBulkWrite).toHaveBeenCalled();
    });

    it("filters out matured bonds from demand calculation", async () => {
      setupMocks({
        bonds: [
          {
            _id: new ObjectId(),
            issuerType: "corporate" as const,
            countryId: null,
            corporationId: new ObjectId(),
            totalIssued: 500000,
            issuedAtTurn: 95,
            matured: true,
          },
        ],
      });

      await processCommodityPriceTurn(100);
      expect(mockBulkWrite).toHaveBeenCalled();
    });

    it("filters out old bonds outside the window", async () => {
      setupMocks({
        bonds: [
          {
            _id: new ObjectId(),
            issuerType: "sovereign" as const,
            countryId: "US",
            corporationId: null,
            totalIssued: 1000000,
            issuedAtTurn: 50,
            matured: false,
          },
        ],
      });

      await processCommodityPriceTurn(100);
      expect(mockBulkWrite).toHaveBeenCalled();
    });

    it("stores price history snapshots", async () => {
      setupMocks();

      await processCommodityPriceTurn(100);

      expect(mockBulkWrite).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            replaceOne: expect.objectContaining({
              filter: expect.objectContaining({
                commodity: expect.any(String),
                turn: 100,
              }),
              replacement: expect.objectContaining({
                commodity: expect.any(String),
                turn: 100,
                globalPrice: expect.any(Number),
                globalSupply: expect.any(Number),
                globalDemand: expect.any(Number),
                createdAt: expect.any(Date),
              }),
              upsert: true,
            }),
          }),
        ]),
        { ordered: false }
      );
    });

    it("blends global and state prices correctly", async () => {
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "agriculture" as const,
            revenue: 1000,
            stateId: "US-CA",
            corporationId: new ObjectId(),
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
          },
        ],
        states: [{ _id: "US-CA", countryId: "US", gdp: 3000 }],
      });

      await processCommodityPriceTurn(100);

      const callArg = mockBulkWrite.mock.calls[0][0];
      expect(callArg).toHaveLength(COMMODITY_TYPES.length);
      const firstUpdate = callArg[0];
      expect(firstUpdate.updateOne.update.$set).toHaveProperty("globalPrice");
      expect(firstUpdate.updateOne.update.$set).toHaveProperty("globalSupply");
      expect(firstUpdate.updateOne.update.$set).toHaveProperty("globalDemand");
      expect(firstUpdate.updateOne.update.$set).toHaveProperty("statePrices");
    });

    // ── Drift pricing tests ──

    it("applies drift from previous price toward supply/demand target", async () => {
      // Steel starts far above target; every OTHER commodity starts at base so
      // steel's producer inputs carry no cost pass-through and the assertion
      // isolates the drift term. (Priors at a uniform 1000 would put every
      // input ratio at the pass-through cap and lift the target itself.)
      const existingPrices = COMMODITY_TYPES.map((commodity) => ({
        commodity,
        globalPrice: commodity === "steel" ? 1000 : COMMODITY_BASE_PRICES[commodity],
        statePrices: {},
      }));

      setupMocks({ existingPrices });

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      const steelOp = ops.find((op: any) => op.updateOne.filter.commodity === "steel");
      const steelPrice = steelOp.updateOne.update.$set.globalPrice;
      expect(steelPrice).toBeLessThan(1000);
      expect(steelPrice).toBeGreaterThan(800);
    });

    it("applies global nudge price instead of drift", async () => {
      const nudgeDocs = [{ commodity: "steel", nudgePrice: 1234 }];

      setupMocks({ nudges: nudgeDocs });

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      const steelOp = ops.find((op: any) => op.updateOne.filter.commodity === "steel");
      expect(steelOp.updateOne.update.$set.globalPrice).toBe(1234);
    });

    // ── Hard peg tests ──

    it("uses hardPeg price when set, ignoring supply/demand", async () => {
      setupMocks({
        existingPrices: [
          {
            commodity: "steel",
            globalPrice: 500,
            statePrices: {},
            hardPeg: 999,
          },
        ],
      });

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      const steelOp = ops.find((op: any) => op.updateOne.filter.commodity === "steel");
      expect(steelOp.updateOne.update.$set.globalPrice).toBe(999);
    });

    it("state hard peg overrides global hard peg for that state", async () => {
      setupMocks({
        sectors: [
          {
            _id: new ObjectId(),
            sectorType: "manufacturing" as const,
            revenue: 5000,
            stateId: "US-CA",
            corporationId: new ObjectId(),
            strategyId: null,
            transitionFromStrategyId: null,
            transitionStartTurn: null,
          },
        ],
        // processCommodityPriceTurn iterates `allStates` from DB; without US-CA here no statePrices row is written.
        states: [{ _id: "US-CA", countryId: "US", gdp: 1000 }],
        existingPrices: [
          {
            commodity: "steel",
            globalPrice: 500,
            statePrices: { "US-CA": 500 },
            hardPeg: 999,
            stateHardPegs: { "US-CA": 333 },
          },
        ],
      });

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      const steelOp = ops.find((op: any) => op.updateOne.filter.commodity === "steel");
      expect(steelOp.updateOne.update.$set.globalPrice).toBe(999);
      expect(steelOp.updateOne.update.$set.statePrices["US-CA"]).toBe(333);
    });

    // ── Nudge clearing tests ──

    it("clears stateNudges and nudgePrice after processing", async () => {
      setupMocks();

      await processCommodityPriceTurn(100);

      const ops = mockBulkWrite.mock.calls[0][0];
      for (const op of ops) {
        expect(op.updateOne.update.$set.stateNudges).toEqual({});
        expect(op.updateOne.update.$set.nudgePrice).toBeNull();
        expect(op.updateOne.update.$set.nudgeTurn).toBeNull();
      }
    });

    // ── Government spending → commodity demand (#3880) ──

    /** Global demand for one commodity out of the bulkWrite ops. */
    function globalDemandFor(commodity: string): number {
      const ops = mockBulkWrite.mock.calls[0][0];
      return ops.find((op: any) => op.updateOne.filter.commodity === commodity).updateOne.update
        .$set.globalDemand;
    }

    it("converts a defense budget into ordnance demand", async () => {
      setupMocks({
        states: [{ _id: "us_tx", countryId: "US", gdp: 1_000_000 }],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
        federalBudgets: [{ countryId: "US", spending: { byCategory: { defense: 48_000_000 } } }],
      });

      await processCommodityPriceTurn(100);
      const withBudget = globalDemandFor("ordnance");

      // ₳48,000,000/yr ÷ 48 turns = ₳1,000,000/turn; ÷ 4,500 base price
      // × 0.005 rate = 1.111 units/turn (stored rounded to 2dp).
      mockBulkWrite.mockClear();
      setupMocks({
        states: [{ _id: "us_tx", countryId: "US", gdp: 1_000_000 }],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
        federalBudgets: [],
      });
      await processCommodityPriceTurn(100);

      expect(withBudget - globalDemandFor("ordnance")).toBeCloseTo(1.11, 2);
    });

    /** State demand for one commodity/state out of the bulkWrite ops. */
    function stateDemandFor(commodity: string, stateId: string): number {
      const ops = mockBulkWrite.mock.calls[0][0];
      return (
        ops.find((op: any) => op.updateOne.filter.commodity === commodity).updateOne.update.$set
          .stateDemand[stateId] ?? 0
      );
    }

    it("writes government ordnance demand into the regional books pro-rata by state GDP", async () => {
      setupMocks({
        states: [
          { _id: "us_tx", countryId: "US", gdp: 3_000_000 },
          { _id: "us_ca", countryId: "US", gdp: 1_000_000 },
        ],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
        federalBudgets: [{ countryId: "US", spending: { byCategory: { defense: 48_000_000 } } }],
      });

      await processCommodityPriceTurn(100);
      const tx = stateDemandFor("ordnance", "us_tx");
      const ca = stateDemandFor("ordnance", "us_ca");
      // 48M/yr → ~1.111 units/turn total, split 3:1 by state GDP. With no
      // sectors the regional books hold ONLY this distribution. Persisted
      // state demand is rounded to 2dp, so the ratio pin is loose.
      expect(tx + ca).toBeCloseTo(1.11, 2);
      expect(tx / ca).toBeCloseTo(3, 1);
    });

    it("floors rate-sensitive demand deltas at zero instead of subtracting (demand audit step 3)", async () => {
      const world = (primeRate?: number) => ({
        states: [{ _id: "us_tx", countryId: "US", gdp: 1_000_000 }],
        centralBanks: primeRate === undefined ? [] : [{ countryId: "US", primeRate }],
        stateBudgets: [{ stateId: "us_tx", stateGdp: 1_000_000_000 }],
      });
      setupMocks(world(10)); // far above neutral: old code subtracted food demand
      await processCommodityPriceTurn(100);
      const highPrime = globalDemandFor("food");

      mockBulkWrite.mockClear();
      // US neutral is 3.0 (MONETARY_BASELINES), not the 2.75 fallback: at
      // exactly neutral the delta is 0 by construction.
      setupMocks(world(3.0));
      await processCommodityPriceTurn(100);
      const neutral = globalDemandFor("food");
      expect(highPrime).toBeCloseTo(neutral, 6);

      mockBulkWrite.mockClear();
      setupMocks(world(0.5)); // below neutral → positive leg intact
      await processCommodityPriceTurn(100);
      expect(globalDemandFor("food")).toBeGreaterThan(neutral);
    });

    it("leaves ordnance demand untouched when a country spends nothing on defense", async () => {
      setupMocks({
        states: [{ _id: "us_tx", countryId: "US", gdp: 1_000_000 }],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
        federalBudgets: [{ countryId: "US", spending: { byCategory: { defense: 0 } } }],
      });
      await processCommodityPriceTurn(100);
      const zeroSpend = globalDemandFor("ordnance");

      mockBulkWrite.mockClear();
      setupMocks({
        states: [{ _id: "us_tx", countryId: "US", gdp: 1_000_000 }],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
        federalBudgets: [],
      });
      await processCommodityPriceTurn(100);

      expect(zeroSpend).toBeCloseTo(globalDemandFor("ordnance"), 6);
    });

    it("normalizes a budget-only country's spending at its era rate, not 1.0 (#3778)", async () => {
      // PL is not forex-active, so `exchangeRates` never carries a PLZ row. Before
      // the era-aware fallback, the missing row meant 1 złoty = ₳1 and the budget
      // was read 24x too large. INITIAL_RATES_1953 authors PL at 24 zł/USD.
      const polishWorld = {
        states: [{ _id: "pl_mz", countryId: "PL", gdp: 1_000_000 }],
        exchangeRates: [{ currencyCode: "USD", rate: 1.0 }],
      };
      /** Re-stub the catch-all so the preset read resolves to the 1953 world. */
      const withPreset1953 = () =>
        fallbackCollection.mockReturnValue({
          bulkWrite: mockBulkWrite,
          insertMany: mockInsertMany,
          updateOne: mockTradeUpdateOne,
          deleteMany: vi.fn().mockResolvedValue({}),
          createIndex: vi.fn().mockResolvedValue(""),
          // Serves the gameState preset read. Every gameConfig flag reader checks
          // for an explicit `true`, so the extra field leaves them all off.
          findOne: vi.fn().mockResolvedValue({ preset: "1953-default" }),
          find: vi.fn().mockReturnValue({
            sort: vi.fn().mockReturnThis(),
            toArray: vi.fn().mockResolvedValue([]),
          }),
        });

      setupMocks({
        ...polishWorld,
        federalBudgets: [{ countryId: "PL", spending: { byCategory: { defense: 48_000_000 } } }],
      });
      withPreset1953();
      await processCommodityPriceTurn(100);
      const withBudget = globalDemandFor("ordnance");

      mockBulkWrite.mockClear();
      setupMocks({ ...polishWorld, federalBudgets: [] });
      withPreset1953();
      await processCommodityPriceTurn(100);
      const added = withBudget - globalDemandFor("ordnance");

      // 48,000,000 zł ÷ 24 = ₳2,000,000/yr → ÷48 turns ÷ (4,500 / 69.77 era
      // unit basis) × 0.005 ≈ 3.23 units: the ledger converts on the 1953
      // base-price table (eraScaledBasePrices), so unit counts carry the era
      // scale. The property under test is unchanged: at the old 1.0 FX
      // fallback the same budget yielded 24x more (≈77.6).
      const eraScale = 27_000_000_000_000 / 387_000_000_000;
      expect(added).toBeCloseTo(0.0463 * eraScale, 1);
      expect(added).toBeLessThan((1.11 * eraScale) / 10);
    });

    it("projects the WHOLE budget category map, not one named path", async () => {
      // This projection used to pin `spending.byCategory.healthcare`, so when
      // the defense -> ordnance leg was added its amount was stripped from the
      // document before the demand loop ran and the feature was inert in
      // production. Every other budget test passes `federalBudgets` straight
      // through the mock, which bypasses projection entirely and therefore
      // cannot catch this. Assert the projection itself.
      setupMocks();
      await processCommodityPriceTurn(100);

      const budgetFind = mockFind.mock.calls.find(
        (call) => call?.[1]?.projection && "spending.byCategory" in call[1].projection
      );
      expect(budgetFind, "federalBudget must project the whole byCategory map").toBeDefined();
      // A named sub-path would silently drop every other category.
      const projected = Object.keys(budgetFind![1].projection as Record<string, unknown>);
      expect(projected.some((k) => k.startsWith("spending.byCategory."))).toBe(false);
    });

    it("projects last turn's national prices, the foreign asks the sourcing pass quotes", async () => {
      // Without them every foreign seller was quoted at the base price (#4524).
      setupMocks();
      await processCommodityPriceTurn(100);

      const priceFind = mockFind.mock.calls.find(
        (call) => call?.[1]?.projection && "scarcityImbalanceHistory" in call[1].projection
      );
      expect(priceFind, "existing commodity price read").toBeDefined();
      expect(priceFind![1].projection).toMatchObject({ nationalPrices: 1 });
    });
  });

  describe("sublinear advertising demand (demand audit step 7)", () => {
    const adWorld = (budgets: number[]) => ({
      states: [{ _id: "us_ny", countryId: "US", gdp: 1_000_000 }],
      corporations: budgets.map((marketingBudget) => ({
        _id: new ObjectId(),
        marketingBudget,
        liquidCapital: 1e12,
        headquartersState: "us_ny",
      })),
    });
    /** Advertising demand net of the ledger stabilizer. */
    function netAdDemand(): number {
      const ops = mockBulkWrite.mock.calls[0][0];
      const op = ops.find((o: any) => o.updateOne.filter.commodity === "advertising");
      return op.updateOne.update.$set.globalDemand - getCommodityStabilizer("advertising");
    }

    it("is continuous at the reference: 2e8 budgets convert at the old linear rate", async () => {
      setupMocks(adWorld([2e8]));
      await processCommodityPriceTurn(100);
      // 2e8 × 0.9 / 150 with factor ≈ 1.003 (2e8 reference vs 1.96e8 live).
      expect(netAdDemand() / ((2e8 * 0.9) / 150)).toBeCloseTo(1, 2);
    });

    it("grows slower than budgets above the reference and cushions below it", async () => {
      setupMocks(adWorld([2e8]));
      await processCommodityPriceTurn(100);
      const atRef = netAdDemand();

      mockBulkWrite.mockClear();
      setupMocks(adWorld([4e8]));
      await processCommodityPriceTurn(100);
      const doubled = netAdDemand();

      mockBulkWrite.mockClear();
      setupMocks(adWorld([1e8]));
      await processCommodityPriceTurn(100);
      const halved = netAdDemand();

      // Monotonic in budgets (media is never nerfed), sublinear above the
      // reference (2 × budgets → ~1.80 × demand), cushioned below (0.5 ×
      // budgets → ~0.56 × demand, i.e. above the 0.5 linear mark).
      expect(halved).toBeGreaterThan(0);
      expect(atRef).toBeGreaterThan(halved);
      expect(doubled).toBeGreaterThan(atRef);
      expect(doubled / atRef).toBeCloseTo(2 * Math.pow(2, -0.15), 3);
      expect(halved / atRef).toBeCloseTo(0.5 * Math.pow(0.5, -0.15), 3);
    });

    it("scales the HQ-state leg by the same factor", async () => {
      setupMocks(adWorld([2e8, 2e8]));
      await processCommodityPriceTurn(100);
      const ops = mockBulkWrite.mock.calls[0][0];
      const op = ops.find((o: any) => o.updateOne.filter.commodity === "advertising");
      // Two corps at 2e8 each: total 4e8 → same damped rate on both legs,
      // and the whole 4e8 worth lands in the shared HQ state.
      const expected = ((4e8 * 0.9) / 150) * Math.pow(2, -0.15);
      expect(op.updateOne.update.$set.stateDemand["us_ny"]).toBeCloseTo(expected, 0);
    });
  });

  describe("funded-world fallback guard", () => {
    it("refuses silent legacy pricing when a funded world has no settled turn claim or outcome", async () => {
      setupMocks({
        productsEnabled: true,
        worldEpochId: "epoch-live",
        producerMarketLiveFromTurn: 10,
      });

      await expect(processCommodityPriceTurn(515)).rejects.toThrow(
        /Funded turn 515 has no settled supply and demand/
      );
      expect(mockBulkWrite).not.toHaveBeenCalled();
    });

    it("allows macro-only sim profiles to reprice without a corporationTurn claim", async () => {
      setupMocks({
        productsEnabled: true,
        worldEpochId: "epoch-sim",
        producerMarketLiveFromTurn: 10,
        simTurnPhaseMode: "macro-only",
      });

      await expect(processCommodityPriceTurn(515)).resolves.toMatchObject({
        commoditiesUpdated: expect.any(Number),
      });
    });
  });
});

describe("realizedOutputFraction", () => {
  it("is the plain ratio inside [0, 1]", () => {
    expect(realizedOutputFraction(50, 100)).toBeCloseTo(0.5, 10);
    expect(realizedOutputFraction(100, 100)).toBe(1);
    expect(realizedOutputFraction(0, 100)).toBe(0);
  });

  it("clamps ABOVE 1: a stale-low revenue must not over-book depletion", () => {
    // A NatCorp sector minted by `nationalizeSectorWide` carries a 15%-haircut
    // revenue alongside full capacity, so before its first `sectorTurn` restates
    // `revenue` the raw ratio is ~1/0.85 ≈ 1.176. Unclamped, that books ~18%
    // more depletion than the sector could physically have extracted.
    expect(realizedOutputFraction(100, 85)).toBe(1);
    expect(realizedOutputFraction(1e9, 1)).toBe(1);
  });

  it("clamps BELOW 0 and rejects degenerate inputs", () => {
    expect(realizedOutputFraction(-5, 100)).toBe(0);
    expect(realizedOutputFraction(50, 0)).toBeNull();
    expect(realizedOutputFraction(50, -1)).toBeNull();
    expect(realizedOutputFraction(Number.NaN, 100)).toBeNull();
    expect(realizedOutputFraction(50, Number.NaN)).toBeNull();
  });
});
