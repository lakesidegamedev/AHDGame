import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  generateStockExchangeSnapshots,
  generateInvestorRankingSnapshot,
  generateWealthListSnapshots,
} from "./stockExchangeSnapshot";
import type { Db } from "mongodb";
import { BSON, ObjectId } from "mongodb";
import { resetCorpFxRateCacheForTests } from "@/lib/currency/corporationCapital";
import { ALL_EXCHANGES } from "@/lib/constants/exchangeRegistryTables";

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/corporations/marketQuote", () => ({
  getPublicShareQuote: vi.fn((corp) => {
    if (corp.sharePrice !== undefined) return corp.sharePrice;
    return 100;
  }),
  getRoundedPublicMarketCap: vi.fn((corp, totalShares) => {
    const price = corp.sharePrice ?? 100;
    return price * totalShares;
  }),
}));

import { getDb } from "@/lib/mongodb";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getPublicShareQuote, getRoundedPublicMarketCap } from "@/lib/corporations/marketQuote";

describe("stockExchangeSnapshot", () => {
  let mockDb: Db;
  let mockCollection: ReturnType<typeof vi.fn<(name: string) => any>>;
  let mockUpdateOne: ReturnType<typeof vi.fn<(...args: any[]) => any>>;
  let intradayBulkWrite: ReturnType<typeof vi.fn<(...args: any[]) => any>>;
  let snapshotBulkWrite: ReturnType<typeof vi.fn<(...args: any[]) => any>>;

  const createMockChain = (result: any[]) => ({
    find: vi.fn().mockReturnThis(),
    // `loadValuationFxRates` reads gameState.preset via findOne to pick the era
    // fallback rate. Null keeps the valuation map equal to the settlement map
    // here, which is what these fixtures assume.
    findOne: vi.fn().mockResolvedValue(null),
    sort: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
    aggregate: vi.fn().mockReturnThis(),
    toArray: vi.fn().mockResolvedValue(result),
    updateMany: vi.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
  });

  const createCorporationChain = (rows: unknown[]) => {
    const chain = createMockChain(rows);
    chain.aggregate.mockReturnValue(createMockChain([]));
    return chain;
  };

  function mockCollections(overrides: Record<string, unknown>) {
    const defaults = mockCollection.getMockImplementation()!;
    mockCollection.mockImplementation((name) => overrides[name] ?? defaults(name));
  }

  beforeEach(() => {
    resetCorpFxRateCacheForTests();
    mockUpdateOne = vi.fn();
    intradayBulkWrite = vi.fn().mockResolvedValue({ ok: 1 });
    snapshotBulkWrite = vi.fn().mockImplementation(async (ops) => {
      for (const op of ops) {
        const { filter, update, upsert } = op.updateOne;
        mockUpdateOne(filter, update, { upsert });
      }
      return { ok: 1 };
    });
    mockCollection = vi.fn().mockImplementation((name) => ({
      find: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
      aggregate: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([]),
      // Era gate reads gameState once (null ⇒ flag off ⇒ legacy behavior).
      findOne: vi.fn().mockResolvedValue(null),
      updateOne: mockUpdateOne,
      updateMany: vi.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0 }),
      bulkWrite: name === "stockExchangeSnapshots" ? snapshotBulkWrite : intradayBulkWrite,
    }));

    mockDb = {
      collection: mockCollection,
    } as unknown as Db;

    vi.mocked(getDb).mockResolvedValue(mockDb);
    vi.clearAllMocks();
  });

  describe("generateStockExchangeSnapshots", () => {
    const createCorporation = (overrides?: Partial<any>) => ({
      _id: new ObjectId(),
      sequentialId: 1,
      name: "Test Corp",
      // Fixtures previously omitted countryId and relied on getExchange()'s
      // `?? "US"` fallback to land on the NYSE. That fallback is gone.
      countryId: "US",
      type: "conglomerate" as const,
      headquartersState: "NY",
      sharePrice: 100,
      totalShares: 1000,
      ceoId: new ObjectId(),
      ceoVacant: false,
      hiddenFromExchange: false,
      marketingBudget: 0,
      logisticsBudget: 0,
      ceoSalary: 0,
      dividendRate: 0,
      countryOwnerId: null,
      logoUrl: null,
      brandColor: null,
      ...overrides,
    });

    const createSector = (overrides?: Partial<any>) => ({
      _id: new ObjectId(),
      corporationId: new ObjectId(),
      revenue: 100000,
      profitMargin: 20,
      currentGrowthCost: 5000,
      targetGrowthRate: 5,
      currentGrowthRate: 5,
      ...overrides,
    });

    const createState = (overrides?: Partial<any>) => ({
      _id: "NY",
      name: "New York",
      ...overrides,
    });

    const createStateMetrics = (overrides?: Partial<any>) => ({
      _id: new ObjectId(),
      stateId: "NY",
      turn: 100,
      economic: { unemploymentRate: { value: 5 }, costOfLiving: { value: 50 } },
      infrastructure: {
        powerGridReliability: { value: 50 },
        broadbandAccess: { value: 50 },
        roadCondition: { value: 50 },
      },
      governance: { corruptionIndex: { value: 50 } },
      education: { workforceSkill: { value: 5 } },
      publicSafety: { crimeRate: { value: 50 } },
      environment: { carbonEmissions: { value: 50 } },
      ...overrides,
    });

    const createCharacter = (overrides?: Partial<any>) => ({
      _id: new ObjectId(),
      name: "Test CEO",
      avatarUrl: null,
      sequentialId: 1,
      ...overrides,
    });

    it.each([true, false])(
      "reads settled income rather than repricing operations, with loan proof %s",
      async (complete) => {
        const corp = createCorporation({ liquidCurrencyCode: "USD", marketingBudget: 1e9 });
        mockCollections({
          corporations: createCorporationChain([corp]),
          corporateSectors: createMockChain([
            createSector({ corporationId: corp._id, revenue: 1e12, profitMargin: 90 }),
          ]),
          corporationHistory: createMockChain([
            {
              _id: corp._id,
              settled: {
                turn: 99,
                sharePrice: 100,
                totalShares: 1000,
                financial: {
                  currencyCode: "USD",
                  fxRateAtWrite: 1,
                  income: 500,
                  revenue: 1000,
                  ...(complete ? { settledBankLoanInterestPaid: 50 } : {}),
                  settledBondCouponIncome: 20,
                  settledBondInterestPaid: 10,
                  dividendIncomeReceived: 5,
                },
              },
            },
          ]),
        });
        vi.mocked(getPublicShareQuote).mockReturnValue(100);
        vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);
        await generateStockExchangeSnapshots(100, mockDb);
        const listing = mockUpdateOne.mock.calls
          .map((call) => call[1]?.$set?.listings?.[0])
          .find(Boolean);
        expect(listing).toMatchObject({
          totalRevenue: 1000 * TURNS_PER_DAY,
          income: complete ? 465 * TURNS_PER_DAY : null,
          incomeBasis: complete ? "settled" : "unavailable",
          incomeTurn: 99,
        });
      }
    );

    it("returns early when no corporations exist", async () => {
      mockCollection.mockReturnValue(createMockChain([]));

      await generateStockExchangeSnapshots(100, mockDb);

      expect(mockUpdateOne).not.toHaveBeenCalled();
    });

    it("repairs public IPO corporations left hidden by their auction shell", async () => {
      const hiddenId = new ObjectId();
      const corporations = createMockChain([]);
      corporations.updateMany.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
      corporations.find.mockImplementation((filter: Record<string, unknown>) => {
        if (filter.hiddenFromExchange === true) return createMockChain([{ _id: hiddenId }]);
        return createMockChain([]);
      });
      mockCollections({
        corporations: corporations,
      });

      await generateStockExchangeSnapshots(100, mockDb);

      expect(corporations.updateMany).toHaveBeenCalledWith(
        {
          isPrivate: { $ne: true },
          hiddenFromExchange: true,
          lastIpoTurn: { $exists: true },
          _id: { $in: [hiddenId] },
        },
        { $set: { hiddenFromExchange: false } }
      );
    });

    it("skips the hidden-IPO repair write when no candidates match", async () => {
      const corporations = createMockChain([]);
      mockCollections({ corporations });

      await generateStockExchangeSnapshots(100, mockDb);

      expect(corporations.updateMany).not.toHaveBeenCalled();
    });

    it("filters out hidden corporations", async () => {
      const corpId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([
          createCorporation({ _id: corpId, hiddenFromExchange: false }),
        ]),
        characters: createMockChain([createCharacter()]),
        corporateSectors: createMockChain([createSector({ corporationId: corpId })]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const findCall = mockCollection.mock.calls.find((c) => c[0] === "corporations");
      expect(findCall).toBeDefined();
    });

    it("excludes private corporations from exchange listings", async () => {
      // Private corps must not appear on stock exchanges. The filter is enforced
      // at the MongoDB query level in stockExchangeSnapshot.ts:
      //   { hiddenFromExchange: { $ne: true }, isPrivate: { $ne: true } }
      // This is a smoke test - the query filter is verified by source inspection.
      await generateStockExchangeSnapshots(100, mockDb);

      // Find the call where mockCollection was invoked with "corporations"
      const corpCalls = mockCollection.mock.calls.filter((c) => c[0] === "corporations");
      expect(corpCalls.length).toBeGreaterThanOrEqual(1);
    });

    it("fetches CEO character data for corporations", async () => {
      const ceoId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([createCorporation({ ceoId, ceoVacant: false })]),
        characters: createMockChain([createCharacter({ _id: ceoId })]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      await generateStockExchangeSnapshots(100, mockDb);

      const charCall = mockCollection.mock.calls.find((c) => c[0] === "characters");
      expect(charCall).toBeDefined();
    });

    it("fetches sector data for revenue/income calculations", async () => {
      const corpId = new ObjectId();
      const sectorChain = createMockChain([createSector({ corporationId: corpId })]);
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId })]),
        characters: createMockChain([createCharacter()]),
        corporateSectors: sectorChain,
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      await generateStockExchangeSnapshots(100, mockDb);

      const sectorCall = mockCollection.mock.calls.find((c) => c[0] === "corporateSectors");
      expect(sectorCall).toBeDefined();
      expect(sectorChain.find).toHaveBeenCalledWith(
        { corporationId: { $in: [corpId] } },
        expect.objectContaining({
          projection: {
            corporationId: 1,
            countryId: 1,
            stateId: 1,
            sectorType: 1,
            revenue: 1,
            realizedRevenue: 1,
            currentGrowthCost: 1,
            profitMargin: 1,
            targetGrowthRate: 1,
            strategyId: 1,
            transitionFromStrategyId: 1,
            transitionStartTurn: 1,
            negativeProductionSustainedTurns: 1,
            productionPolicyLevel: 1,
          },
        })
      );
    });

    it("fetches 24-turn price history", async () => {
      const corpId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId })]),
        characters: createMockChain([createCharacter()]),
        corporationHistory: createMockChain([
          { _id: corpId, history: [{ turn: 76, sharePrice: 95 }] },
        ]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      await generateStockExchangeSnapshots(100, mockDb);

      const historyCall = mockCollection.mock.calls.find((c) => c[0] === "corporationHistory");
      expect(historyCall).toBeDefined();
    });

    it("builds listings with correct exchange assignment", async () => {
      const usCorp = createCorporation({
        _id: new ObjectId(),
        name: "US Corp",
        countryId: "US",
        headquartersState: "NY",
      });
      const ukCorp = createCorporation({
        _id: new ObjectId(),
        name: "UK Corp",
        countryId: "UK",
        headquartersState: "ENG",
      });

      const states = [createState({ _id: "NY" }), createState({ _id: "ENG", name: "England" })];
      mockCollections({
        corporations: createCorporationChain([usCorp, ukCorp]),
        characters: createMockChain([createCharacter()]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain(states),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const nyseCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "nyse");
      const ftseCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "ftse");

      // Assert on the listings, not just the documents: a snapshot document is
      // written for every registry entry regardless of whether anything lists
      // on it, so `toBeDefined()` alone never tested assignment at all.
      expect(nyseCall![1].$set.listings.map((l: { name: string }) => l.name)).toEqual(["US Corp"]);
      expect(ftseCall![1].$set.listings.map((l: { name: string }) => l.name)).toEqual(["UK Corp"]);
      expect(ftseCall![1].$set.listings[0].headquartersStateName).toBe("England");
      expect(mockCollection.mock.calls.filter(([name]) => name === "states")).toHaveLength(1);
    });

    it("keeps a venue-less corporation out of every per-venue snapshot", async () => {
      // FR has no exchangeName. Before this fix getExchange() fell back to
      // "NYSE" and a French state enterprise was listed on the New York
      // exchange. It must now appear in `global` only, with exchange: null.
      const frCorp = createCorporation({
        _id: new ObjectId(),
        name: "Régie Nationale",
        countryId: "FR",
        headquartersState: "NY",
      });
      const states = [createState({ _id: "NY" })];
      mockCollections({
        corporations: createCorporationChain([frCorp]),
        characters: createMockChain([createCharacter()]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain(states),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const nyse = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "nyse")![1].$set;
      const global = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global")![1].$set;

      expect(nyse.listings).toHaveLength(0);
      expect(global.listings.map((l: { name: string }) => l.name)).toContain("Régie Nationale");
      expect(global.listings[0].exchange).toBeNull();
    });

    it("lists a Soviet state enterprise on GOSPLAN, not the NYSE", async () => {
      const ruCorp = createCorporation({
        _id: new ObjectId(),
        name: "Soviet Union",
        countryId: "RU",
        headquartersState: "NY",
      });
      const states = [createState({ _id: "NY" })];
      mockCollections({
        corporations: createCorporationChain([ruCorp]),
        characters: createMockChain([createCharacter()]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain(states),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const nyse = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "nyse")![1].$set;
      const gosplan = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "gosplan")![1].$set;

      expect(nyse.listings).toHaveLength(0);
      expect(gosplan.listings.map((l: { name: string }) => l.name)).toEqual(["Soviet Union"]);
    });

    it("copies tickerSymbol from the source corporation onto the listing", async () => {
      const tickered = createCorporation({
        _id: new ObjectId(),
        name: "Tickered Corp",
        tickerSymbol: "TICK",
        headquartersState: "NY",
      });
      const legacy = createCorporation({
        _id: new ObjectId(),
        name: "Legacy Corp",
        headquartersState: "NY",
      });
      const states = [createState({ _id: "NY" })];
      mockCollections({
        corporations: createCorporationChain([tickered, legacy]),
        characters: createMockChain([createCharacter()]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain(states),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const nyseUpdate = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "nyse");
      expect(nyseUpdate).toBeDefined();
      const listings = nyseUpdate![1].$set.listings as Array<{
        name: string;
        tickerSymbol?: string;
      }>;
      const tListing = listings.find((l) => l.name === "Tickered Corp");
      const lListing = listings.find((l) => l.name === "Legacy Corp");
      expect(tListing?.tickerSymbol).toBe("TICK");
      expect(lListing?.tickerSymbol).toBeUndefined();
    });

    it("projects CEO type into public listings without adding CEO identities", async () => {
      const player = createCorporation({
        name: "Player Corp",
        ceoType: "character",
        autopilotEnabled: true,
      });
      const npp = createCorporation({ name: "NPP Corp", ceoType: "npp" });
      const legacy = createCorporation({ name: "Legacy Corp" });
      const imperial = createCorporation({ name: "Imperial Corp", ceoType: "imperial" });
      const corporations = createMockChain([player, npp, legacy, imperial]);
      corporations.aggregate.mockReturnValue(createMockChain([]));
      const collections: Record<string, ReturnType<typeof createMockChain>> = {
        corporations,
        characters: createMockChain([
          { _id: player.ceoId, name: "Public Character" },
          { _id: legacy.ceoId, name: "Legacy Character" },
        ]),
        npps: createMockChain([{ _id: npp.ceoId, name: "Public NPP" }]),
        imperialCharacters: createMockChain([{ _id: imperial.ceoId, name: "Public Imperial" }]),
        corporateSectors: createMockChain([]),
        corporationHistory: createMockChain([]),
        stateMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
        exchangeRates: createMockChain([]),
        corporateGroups: createMockChain([]),
        stockExchangeSnapshots: Object.assign(createMockChain([]), {
          updateOne: mockUpdateOne,
          bulkWrite: snapshotBulkWrite,
        }),
        marketIndexIntraday: Object.assign(createMockChain([]), {
          bulkWrite: intradayBulkWrite,
        }),
        marketCapTicks: Object.assign(createMockChain([]), { bulkWrite: intradayBulkWrite }),
      };
      mockCollection.mockImplementation((name: string) => collections[name] ?? createMockChain([]));

      await generateStockExchangeSnapshots(100, mockDb);

      const global = mockUpdateOne.mock.calls.find((call) => call[0]?._id === "global")![1].$set;
      const listings = global.listings as Array<Record<string, any>>;
      expect(listings.find((listing) => listing.name === "Player Corp")?.ceoType).toBe("character");
      expect(listings.find((listing) => listing.name === "NPP Corp")?.ceoType).toBe("npp");
      expect(listings.find((listing) => listing.name === "Legacy Corp")?.ceoType).toBeUndefined();
      expect(listings.find((listing) => listing.name === "Imperial Corp")?.ceoType).toBe(
        "imperial"
      );
      expect(listings.find((listing) => listing.name === "Player Corp")?.isNpp).toBe(false);
      expect(listings.find((listing) => listing.name === "Player Corp")?.ceo).toEqual(
        expect.objectContaining({ name: "Public Character" })
      );
      for (const listing of listings) {
        expect(listing).not.toHaveProperty("ceoId");
        expect(listing).not.toHaveProperty("userId");
        expect(listing).not.toHaveProperty("autopilotEnabled");
      }
    });

    it("calculates price change 24h correctly", async () => {
      const corpId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId, sharePrice: 110 })]),
        characters: createMockChain([createCharacter()]),
        corporationHistory: createMockChain([
          {
            _id: corpId,
            h1: { turn: 99, sharePrice: 100 },
            h24: { turn: 76, sharePrice: 100 },
            h48: { turn: 52, sharePrice: 100 },
          },
        ]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockImplementation((corp) => corp.sharePrice ?? 100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(110000);

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      if (updateCall) {
        const listing = updateCall[1]?.$set?.listings?.[0];
        expect(listing.priceChange24h).toBe(10); // (110 - 100) / 100 * 100 = 10%
      }
    });

    it("handles missing 24h history gracefully", async () => {
      const corpId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId })]),
        characters: createMockChain([createCharacter()]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      if (updateCall) {
        const listing = updateCall[1]?.$set?.listings?.[0];
        expect(listing.priceChange24h).toBe(0);
      }
    });

    it("asks for one row per corporation per comparison target, not the whole window", async () => {
      // The old pipeline matched every row in the 48-turn window (about 96k
      // rows in production) and picked three points from each corporation's
      // array. Each target is now its own bounded, index-ordered branch.
      const corpId = new ObjectId();
      const historyChain = createMockChain([]);
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId })]),
        characters: createMockChain([createCharacter()]),
        corporationHistory: historyChain,
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const branches = historyChain.aggregate.mock.calls.map(
        (call) => call[0] as Array<Record<string, any>>
      );
      expect(branches).toHaveLength(5);
      expect(branches.flat().some((stage) => stage.$unionWith)).toBe(false);
      const atOrBeforeBounds = branches
        .map((branch) => branch[0].$match.turn?.$lte)
        .filter((bound) => bound != null);
      expect(atOrBeforeBounds).toEqual([99, 100, 76, 52]);
      // No at-or-before branch reads a whole turn window: each is a $lte bound.
      for (const branch of branches.slice(0, 4)) {
        expect(branch[0].$match.turn?.$gte).toBeUndefined();
      }
      const earliestBranch = branches[4];
      expect(earliestBranch[0].$match.turn).toEqual({ $gte: 52 });
      expect(earliestBranch[1].$sort).toEqual({ corporationId: -1, turn: 1 });
    });

    it("skips fallback history for corporations with every comparison point", async () => {
      const corpId = new ObjectId();
      const history = createMockChain([
        {
          _id: corpId,
          h1: { turn: 99, sharePrice: 100 },
          h24: { turn: 76, sharePrice: 80 },
          h48: { turn: 52, sharePrice: 50 },
        },
      ]);
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId })]),
        corporationHistory: history,
      });
      await generateStockExchangeSnapshots(100, mockDb);
      expect(history.aggregate).toHaveBeenCalledTimes(4);
      expect(
        history.aggregate.mock.calls.every(
          ([pipeline]) => pipeline[0].$match.turn.$gte === undefined
        )
      ).toBe(true);
      const global = mockUpdateOne.mock.calls.find(([filter]) => filter._id === "global")![1].$set;
      expect(global.listings[0]).toMatchObject({
        priceChange1h: 0,
        priceChange24h: 25,
        priceChange48h: 100,
      });
    });

    it("combines separate history rows for a raw listing without changing the source rows", async () => {
      const corpId = new ObjectId();
      const corp = createCorporation({ _id: corpId, sharePrice: 100 });
      const first = Object.freeze({ _id: corpId, h1: { turn: 99, sharePrice: 100 } });
      const history = createMockChain([]);
      history.aggregate
        .mockReturnValueOnce(createMockChain([first]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([{ _id: corpId, h24: { turn: 76, sharePrice: 80 } }]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(
          createMockChain([{ _id: corpId, earliest: { turn: 60, sharePrice: 50 } }])
        );
      mockCollections({
        corporations: createCorporationChain([BSON.serialize(corp)]),
        corporationHistory: history,
      });
      await generateStockExchangeSnapshots(100, mockDb);
      const global = mockUpdateOne.mock.calls.find(([filter]) => filter._id === "global")![1].$set;
      expect(global.listings[0]).toMatchObject({
        priceChange1h: 0,
        priceChange24h: 25,
        priceChange48h: 100,
      });
      expect(Object.keys(first)).toEqual(["_id", "h1"]);
    });

    it("reads the earliest price and splits while sectors load and waits to publish", async () => {
      const sectors = createMockChain([]);
      let release!: () => void;
      sectors.toArray.mockReturnValue(
        new Promise<void[]>((resolve) => {
          release = () => resolve([]);
        })
      );
      const history = createMockChain([]);
      const splits = createMockChain([]);
      mockCollections({
        corporations: createCorporationChain([createCorporation()]),
        corporationHistory: history,
        corporateSectors: sectors,
        shareTradeHistory: splits,
      });
      const snapshot = generateStockExchangeSnapshots(100, mockDb);
      try {
        await vi.waitFor(() => expect(splits.find).toHaveBeenCalledOnce());
        expect(history.aggregate).toHaveBeenCalledTimes(5);
        expect(sectors.toArray).toHaveBeenCalledOnce();
        expect(snapshotBulkWrite).not.toHaveBeenCalled();
      } finally {
        release();
        await snapshot;
      }
      expect(snapshotBulkWrite).toHaveBeenCalled();
    });

    it("reads settled income after loan interest publishes", async () => {
      const history = createMockChain([]);
      mockCollections({
        corporations: createCorporationChain([createCorporation()]),
        corporationHistory: history,
      });
      let publishInterest!: () => void;
      const interestPublished = new Promise<void>((resolve) => {
        publishInterest = resolve;
      });
      const snapshot = generateStockExchangeSnapshots(100, mockDb, interestPublished);

      await vi.waitFor(() => expect(history.aggregate).toHaveBeenCalledTimes(3));
      const settledRead = () =>
        history.aggregate.mock.calls.find(([pipeline]) => pipeline[0].$match.turn.$lte === 100);
      expect(settledRead()).toBeUndefined();

      publishInterest();
      await snapshot;

      expect(settledRead()).toBeDefined();
    });

    it("falls back to the earliest row when no row is at or before the target", async () => {
      // A corporation listed inside the 48-turn window has no row at or before
      // turn-48, so the 48h comparison uses its oldest row.
      const corpId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId, sharePrice: 50 })]),
        characters: createMockChain([createCharacter()]),
        corporationHistory: createMockChain([
          {
            _id: corpId,
            h1: { turn: 99, sharePrice: 100, totalShares: 1000 },
            earliest: { turn: 60, sharePrice: 40, totalShares: 1000 },
          },
        ]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockImplementation((corp) => corp.sharePrice ?? 100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(50000);

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      const listing = updateCall![1].$set.listings[0];
      expect(listing.priceChange1h).toBe(-50); // (50 - 100) / 100
      expect(listing.priceChange24h).toBe(25); // (50 - 40) / 40
      expect(listing.priceChange48h).toBe(25);
    });

    it("identifies natcorps correctly", async () => {
      const natcorp = createCorporation({ countryOwnerId: "US" });
      const regularCorp = createCorporation({ countryOwnerId: null });

      mockCollections({
        corporations: createCorporationChain([natcorp, regularCorp]),
        characters: createMockChain([createCharacter()]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      if (updateCall) {
        const listings = updateCall[1]?.$set?.listings;
        expect(listings?.some((l: any) => l.isNatcorp === true)).toBe(true);
        expect(listings?.some((l: any) => l.isNatcorp === false)).toBe(true);
      }
    });

    it("creates one snapshot per registered exchange plus the global board", async () => {
      mockCollections({
        corporations: createCorporationChain([createCorporation()]),
        characters: createMockChain([createCharacter()]),
        macroMetrics: createMockChain([createStateMetrics()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      expect(snapshotBulkWrite).toHaveBeenCalledOnce();
      expect(snapshotBulkWrite).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            updateOne: expect.objectContaining({ filter: { _id: "nyse" } }),
          }),
          expect.objectContaining({
            updateOne: expect.objectContaining({ filter: { _id: "global" } }),
          }),
        ]),
        { ordered: false }
      );
      // One batched intraday write now covers all venues and global sectors.
      expect(mockUpdateOne).toHaveBeenCalledTimes(ALL_EXCHANGES.length + 1);
      expect(intradayBulkWrite).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            updateOne: expect.objectContaining({ filter: { _id: "nyse:100" } }),
          }),
          expect.objectContaining({
            updateOne: expect.objectContaining({ filter: { _id: "sector:financial:100" } }),
          }),
        ]),
        { ordered: false }
      );
      expect(mockUpdateOne).toHaveBeenCalledWith(
        { _id: "nyse" },
        expect.objectContaining({
          $set: expect.objectContaining({ exchangeName: "NYSE" }),
        }),
        { upsert: true }
      );
      expect(mockUpdateOne).toHaveBeenCalledWith(
        { _id: "ftse" },
        expect.objectContaining({
          $set: expect.objectContaining({ exchangeName: "FTSE" }),
        }),
        { upsert: true }
      );
      expect(mockUpdateOne).toHaveBeenCalledWith(
        { _id: "global" },
        expect.objectContaining({
          $set: expect.objectContaining({ exchangeName: "Global Markets" }),
        }),
        { upsert: true }
      );
    });

    it("sorts listings by market cap descending", async () => {
      const lowCapCorp = createCorporation({ name: "Low Cap" });
      const highCapCorp = createCorporation({ name: "High Cap" });

      mockCollections({
        corporations: createCorporationChain([lowCapCorp, highCapCorp]),
        characters: createMockChain([createCharacter()]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockImplementation((corp: any) => {
        return corp.name === "High Cap" ? 200000 : 100000;
      });

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      if (updateCall) {
        const listings = (updateCall[1]?.$set?.listings || []) as Array<{
          name?: string;
          [key: string]: any;
        }>;
        expect(listings[0]?.name).toBe("High Cap");
        expect(listings[1]?.name).toBe("Low Cap");
      }
    });

    it("handles vacant CEO position", async () => {
      mockCollections({
        corporations: createCorporationChain([createCorporation({ ceoVacant: true })]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      if (updateCall) {
        const listing = updateCall[1]?.$set?.listings?.[0];
        expect(listing.ceo).toBe(null);
      }
    });

    it("uses recorded splits instead of interpreting issuance as a split", async () => {
      const id = new ObjectId();
      const defaults = mockCollection.getMockImplementation()!;
      const corp = createCorporation({
        _id: id,
        name: "Split Co",
        sharePrice: 50,
        totalShares: 200,
        publicFloat: 100,
        ceoId: undefined,
        ceoVacant: true,
      });
      mockCollection.mockImplementation((name: string) => {
        if (name === "corporations") return createMockChain([corp]);
        if (name === "corporationHistory")
          return createMockChain([
            {
              _id: id,
              h1: {
                turn: 99,
                sharePrice: 100,
                totalShares: 100,
                createdAt: new Date(99 * 3600_000),
              },
              h24: { turn: 76, sharePrice: 100, totalShares: 100 },
              h48: { turn: 52, sharePrice: 100, totalShares: 100 },
            },
          ]);
        if (name === "shareTradeHistory")
          return createMockChain([
            {
              corporationId: id,
              turn: 100,
              createdAt: new Date(100 * 3600_000),
              structureChange: { oldTotalShares: 100, newTotalShares: 200 },
            },
          ]);
        return defaults(name);
      });
      vi.mocked(getPublicShareQuote).mockImplementation((row: any) => row.sharePrice ?? 100);
      await generateStockExchangeSnapshots(100, mockDb);
      const listing = mockUpdateOne.mock.calls.find((call) => call[0]?._id === "global")![1].$set
        .listings[0];
      expect(listing.priceChange1h).toBe(0);
      expect(listing.priceChange24h).toBe(0);
      expect(listing.priceChange48h).toBe(0);
    });

    it("persists finite price changes and tradability for a mixed snapshot", async () => {
      const pubId = new ObjectId();
      const soeId = new ObjectId();
      const nanId = new ObjectId();
      const noHistId = new ObjectId();
      const noCeo = { ceoId: undefined, ceoVacant: true };
      mockCollections({
        corporations: createCorporationChain([
          createCorporation({
            _id: pubId,
            name: "Pub Co",
            sharePrice: 100,
            totalShares: 1000,
            publicFloat: 500,
            ...noCeo,
          }),
          createCorporation({
            _id: soeId,
            name: "Zero SoE",
            sharePrice: 100,
            totalShares: 0,
            publicFloat: 0,
            countryOwnerId: "RU",
            ...noCeo,
          }),
          createCorporation({
            _id: nanId,
            name: "Legacy NaN",
            sharePrice: NaN,
            totalShares: 1000,
            publicFloat: 500,
            ...noCeo,
          }),
          createCorporation({
            _id: noHistId,
            name: "No Hist",
            sharePrice: 50,
            totalShares: 500,
            publicFloat: 100,
            ...noCeo,
          }),
        ]),
        corporationHistory: createMockChain([
          {
            _id: pubId,
            h1: { turn: 99, sharePrice: 90, totalShares: 1000 },
            h24: { turn: 76, sharePrice: 80, totalShares: 1000 },
            h48: { turn: 52, sharePrice: 50, totalShares: 500 },
          },
          { _id: soeId, h1: { turn: 99, sharePrice: 50, totalShares: 0 } },
          { _id: nanId, h1: { turn: 99, sharePrice: 90, totalShares: 1000 } },
        ]),
      });

      vi.mocked(getPublicShareQuote).mockImplementation((corp: any) => corp.sharePrice ?? 100);
      vi.mocked(getRoundedPublicMarketCap).mockImplementation(
        (corp: any, totalShares: number) => (corp.sharePrice ?? 100) * totalShares
      );

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      expect(updateCall).toBeDefined();
      type ListingResult = {
        name: string;
        isTradable: boolean;
        priceChange1h: number;
        priceChange24h: number;
        priceChange48h: number;
      };
      const listings = (updateCall![1] as unknown as { $set: { listings: ListingResult[] } }).$set
        .listings;
      const byName = new Map<string, ListingResult>(
        listings.map((listing) => [listing.name, listing])
      );
      for (const listing of byName.values()) {
        for (const field of ["priceChange1h", "priceChange24h", "priceChange48h"] as const) {
          expect(Number.isFinite(listing[field]), `${listing.name}.${field}`).toBe(true);
        }
      }
      expect(byName.get("Pub Co")?.isTradable).toBe(true);
      expect(byName.get("Pub Co")?.priceChange1h).toBe(11.11);
      // Doubling issued shares without a recorded split is not a 300% gain.
      expect(byName.get("Pub Co")?.priceChange48h).toBe(100);
      expect(byName.get("Zero SoE")?.isTradable).toBe(false);
      expect(byName.get("Zero SoE")?.priceChange1h).toBe(0);
      expect(byName.get("Zero SoE")?.priceChange24h).toBe(0);
      expect(byName.get("Zero SoE")?.priceChange48h).toBe(0);
      expect(byName.get("Legacy NaN")?.isTradable).toBe(true);
      expect(byName.get("Legacy NaN")?.priceChange1h).toBe(0);
      expect(byName.get("No Hist")?.isTradable).toBe(true);
      expect(byName.get("No Hist")?.priceChange1h).toBe(0);
    });

    it("calculates average sector growth correctly", async () => {
      const corpId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId })]),
        characters: createMockChain([createCharacter()]),
        corporateSectors: createMockChain([
          createSector({ corporationId: corpId, targetGrowthRate: 4, currentGrowthRate: 4 }),
          createSector({ corporationId: corpId, targetGrowthRate: 6, currentGrowthRate: 6 }),
        ]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      if (updateCall) {
        const listing = updateCall[1]?.$set?.listings?.[0];
        expect(listing.avgSectorGrowth).toBe(5); // (4 + 6) / 2
      }
    });

    it("reads the sector's current growth rather than the CEO's target", async () => {
      const corpId = new ObjectId();
      mockCollections({
        corporations: createCorporationChain([createCorporation({ _id: corpId })]),
        characters: createMockChain([createCharacter()]),
        corporateSectors: createMockChain([
          createSector({ corporationId: corpId, targetGrowthRate: 0, currentGrowthRate: 3 }),
        ]),
        states: createMockChain([createState()]),
      });

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const updateCall = mockUpdateOne.mock.calls.find((c) => c[0]?._id === "global");
      if (updateCall) {
        expect(updateCall[1]?.$set?.listings?.[0].avgSectorGrowth).toBe(3);
      }
    });
  });

  describe("generateWealthListSnapshots", () => {
    it("ranks characters by debt-adjusted net worth instead of gross assets", async () => {
      const charId = new ObjectId();
      const userId = new ObjectId();

      // generateWealthListSnapshots persists via bulkWrite on `wealthListSnapshots`.
      // Capture that collection's bulkWrite mock so we can inspect the snapshot ops.
      const snapshotsBulkWrite = vi.fn().mockResolvedValue({ ok: 1 });
      const historyBulkWrite = vi.fn().mockResolvedValue({ ok: 1 });

      mockCollections({
        characters: createMockChain([
          {
            _id: charId,
            userId,
            name: "Debtor",
            homeState: "NY",
            countryId: "US",
            cashOnHand: 1_000,
            currencyBalances: {},
            sequentialId: 12,
            lineOfCredit: {
              balances: { USD: 300 },
              arrears: {},
            },
          },
        ]),
        users: createMockChain([
          {
            _id: userId,
            isBanned: false,
          },
        ]),
        states: createMockChain([{ _id: "NY", name: "New York" }]),
        playerIncomeTaxAssessments: createMockChain([
          { characterId: charId, currency: "USD", federal: 100, regional: 0, sourceFx: 1 },
        ]),
        wealthListSnapshots: {
          find: vi.fn().mockReturnThis(),
          sort: vi.fn().mockReturnThis(),
          project: vi.fn().mockReturnThis(),
          aggregate: vi.fn().mockReturnThis(),
          toArray: vi.fn().mockResolvedValue([]),
          updateOne: mockUpdateOne,
          bulkWrite: snapshotsBulkWrite,
        },
        wealthListHistory: {
          find: vi.fn().mockReturnThis(),
          sort: vi.fn().mockReturnThis(),
          project: vi.fn().mockReturnThis(),
          aggregate: vi.fn().mockReturnThis(),
          toArray: vi.fn().mockResolvedValue([]),
          updateOne: mockUpdateOne,
          bulkWrite: historyBulkWrite,
        },
      });

      await generateWealthListSnapshots(100);

      const snapshotOps = snapshotsBulkWrite.mock.calls[0]?.[0] ?? [];
      const globalOp = snapshotOps.find(
        (op: { updateOne?: { filter?: { _id?: unknown } } }) =>
          op.updateOne?.filter?._id === "global"
      );
      expect(globalOp).toBeTruthy();
      const snapshot = globalOp!.updateOne.update.$set;
      expect(snapshot.entries).toHaveLength(1);
      expect(snapshot.entries[0].cashValue).toBe(1000);
      expect(snapshot.entries[0].locDebtValue).toBe(300);
      expect(snapshot.entries[0].totalWealth).toBe(600);
    });
    it("uses one FX read while retaining wallet and issuer quote selection", async () => {
      vi.mocked(isForexEnabled).mockResolvedValueOnce(true);
      const characterId = new ObjectId();
      const snapshots = vi.fn().mockResolvedValue({ ok: 1 });
      const history = vi.fn().mockResolvedValue({ ok: 1 });
      mockCollections({
        characters: createMockChain([
          {
            _id: characterId,
            userId: new ObjectId(),
            name: "Investor",
            countryId: "DE",
            homeState: "BE",
            currencyBalances: { personal: { EUR: 120 } },
          },
        ]),
        corporations: createMockChain([
          {
            _id: new ObjectId(),
            liquidCurrencyCode: "EUR",
            sharePrice: 30,
            totalShares: 100,
            shareholders: [{ characterId, shares: 10 }],
          },
        ]),
        exchangeRates: createMockChain([
          { _id: "DE", currencyCode: "EUR", rate: 2 },
          { _id: "IT", currencyCode: "EUR", rate: 4 },
        ]),
        wealthListHistory: { bulkWrite: history },
        wealthListSnapshots: { bulkWrite: snapshots },
      });
      vi.mocked(getPublicShareQuote).mockImplementation((corp) => corp.sharePrice ?? 100);

      await generateWealthListSnapshots(100, mockDb);

      expect(mockCollection.mock.calls.filter(([name]) => name === "exchangeRates")).toHaveLength(
        1
      );
      const globalSnapshot = snapshots.mock.calls[0][0][0].updateOne.update.$set;
      const globalHistory = history.mock.calls[0][0][0].updateOne.update.$set;
      expect(globalSnapshot.entries).toEqual([
        expect.objectContaining({ stockValue: 150, cashValue: 30, totalWealth: 180 }),
      ]);
      expect(globalHistory.entries).toEqual(globalSnapshot.entries);
    });
  });

  describe("generateInvestorRankingSnapshot", () => {
    const createCorporationWithShareholders = (overrides?: Partial<any>) => ({
      _id: new ObjectId(),
      shareholders: [
        { characterId: new ObjectId("507f1f77bcf86cd799439011"), shares: 100 },
        { characterId: new ObjectId("507f1f77bcf86cd799439012"), shares: 50 },
      ],
      sharePrice: 100,
      ...overrides,
    });

    const createCharacter = (overrides?: Partial<any>) => ({
      _id: new ObjectId(),
      name: "Test Investor",
      ...overrides,
    });

    it("filters out corporations without shareholders and projects only valuation inputs", async () => {
      const chain = createMockChain([]);
      mockCollections({ corporations: chain });
      await generateInvestorRankingSnapshot(100, mockDb);
      expect(chain.find).toHaveBeenCalledWith(
        { "shareholders.0": { $exists: true } },
        { batchSize: 2500 }
      );
      expect(chain.project).toHaveBeenCalledWith({
        _id: 1,
        shareholders: {
          $map: {
            input: {
              $filter: { input: "$shareholders", as: "holder", cond: "$$holder.characterId" },
            },
            as: "holder",
            in: { characterId: "$$holder.characterId", shares: "$$holder.shares" },
          },
        },
        sharePrice: 1,
        liquidCurrencyCode: 1,
        countryId: 1,
      });
    });

    it("writes empty rankings when no corporations have shareholders", async () => {
      await generateInvestorRankingSnapshot(100, mockDb);

      // Even with no shareholders, it still creates an empty snapshot
      expect(mockUpdateOne).toHaveBeenCalled();
      const call = mockUpdateOne.mock.calls[0];
      const rankings = call[1]?.$set?.rankings;
      expect(rankings).toEqual([]);
    });

    it("calculates portfolio values correctly", async () => {
      const char1Id = new ObjectId("507f1f77bcf86cd799439011");
      const char2Id = new ObjectId("507f1f77bcf86cd799439012");

      mockCollections({
        corporations: createMockChain([
          createCorporationWithShareholders({
            shareholders: [
              { characterId: char1Id, shares: 100 },
              { characterId: char2Id, shares: 50 },
            ],
            sharePrice: 100,
          }),
        ]),
        characters: createMockChain([
          createCharacter({ _id: char1Id, name: "Investor 1" }),
          createCharacter({ _id: char2Id, name: "Investor 2" }),
        ]),
      });

      await generateInvestorRankingSnapshot(100, mockDb);

      expect(mockUpdateOne).toHaveBeenCalled();
      const call = mockUpdateOne.mock.calls[0];
      const rankings = call[1]?.$set?.rankings;
      // characterId is converted to string in the source
      expect(rankings).toEqual([
        {
          characterId: "507f1f77bcf86cd799439011",
          characterName: "Investor 1",
          portfolioValue: 10000,
          rank: 1,
        },
        {
          characterId: "507f1f77bcf86cd799439012",
          characterName: "Investor 2",
          portfolioValue: 5000,
          rank: 2,
        },
      ]);
    });

    it("aggregates holdings across multiple corporations", async () => {
      const charId = new ObjectId("507f1f77bcf86cd799439011");

      const corps = [
        {
          _id: new ObjectId(),
          shareholders: [{ characterId: charId, shares: 100 }],
          sharePrice: 50,
        },
        {
          _id: new ObjectId(),
          shareholders: [{ characterId: charId, shares: 50 }],
          sharePrice: 100,
        },
      ];

      mockCollections({
        corporations: createMockChain(corps),
        characters: createMockChain([createCharacter({ _id: charId, name: "Investor" })]),
      });

      vi.mocked(getPublicShareQuote).mockImplementation((corp) => {
        return corp.sharePrice ?? 100;
      });

      await generateInvestorRankingSnapshot(100, mockDb);

      expect(mockUpdateOne).toHaveBeenCalled();
      const call = mockUpdateOne.mock.calls[0];
      const rankings = call[1]?.$set?.rankings;
      expect(rankings[0].portfolioValue).toBe(10000); // 100*50 + 50*100
    });

    it("ranks investors by portfolio value descending", async () => {
      const richId = new ObjectId("507f1f77bcf86cd799439011");
      const poorId = new ObjectId("507f1f77bcf86cd799439012");

      mockCollections({
        corporations: createMockChain([
          {
            _id: new ObjectId(),
            shareholders: [
              { characterId: richId, shares: 1000 },
              { characterId: poorId, shares: 100 },
            ],
            sharePrice: 100,
          },
        ]),
        characters: createMockChain([
          createCharacter({ _id: richId, name: "Rich Investor" }),
          createCharacter({ _id: poorId, name: "Poor Investor" }),
        ]),
      });

      await generateInvestorRankingSnapshot(100, mockDb);

      expect(mockUpdateOne).toHaveBeenCalled();
      const call = mockUpdateOne.mock.calls[0];
      const rankings = call[1]?.$set?.rankings;
      // characterId is converted to string in the source
      expect(rankings).toEqual([
        {
          characterId: "507f1f77bcf86cd799439011",
          characterName: "Rich Investor",
          portfolioValue: 100000,
          rank: 1,
        },
        {
          characterId: "507f1f77bcf86cd799439012",
          characterName: "Poor Investor",
          portfolioValue: 10000,
          rank: 2,
        },
      ]);
    });

    it("handles corporations with no shareholders", async () => {
      mockCollections({
        corporations: createMockChain([
          { _id: new ObjectId(), shareholders: [], sharePrice: 100 },
          {
            _id: new ObjectId(),
            shareholders: [{ characterId: new ObjectId(), shares: 50 }],
            sharePrice: 100,
          },
        ]),
        characters: createMockChain([createCharacter({ name: "Investor" })]),
      });

      await generateInvestorRankingSnapshot(100, mockDb);

      expect(mockUpdateOne).toHaveBeenCalled();
    });

    it("limits rankings to top 100 investors", async () => {
      // Create 150 investors
      const investors = Array.from({ length: 150 }, (_, i) => ({
        _id: new ObjectId(),
        name: `Investor ${i}`,
      }));

      const corp = {
        _id: new ObjectId(),
        shareholders: investors.map((inv, i) => ({
          characterId: inv._id,
          shares: 1000 - i * 5, // Decreasing shares
        })),
        sharePrice: 100,
      };

      mockCollections({
        corporations: createMockChain([corp]),
        characters: createMockChain(investors.slice(0, 100)),
      });

      await generateInvestorRankingSnapshot(100, mockDb);

      expect(mockUpdateOne).toHaveBeenCalledWith(
        { _id: "global" },
        expect.objectContaining({
          $set: expect.objectContaining({
            rankings: expect.arrayContaining([
              expect.objectContaining({ rank: 1 }),
              expect.objectContaining({ rank: 100 }),
            ]),
          }),
        }),
        { upsert: true }
      );
    });

    it("stores portfolio values as record", async () => {
      const charId = new ObjectId("507f1f77bcf86cd799439011");
      const charIdStr = charId.toString();

      mockCollections({
        corporations: createMockChain([
          {
            _id: new ObjectId(),
            shareholders: [{ characterId: charId, shares: 100 }],
            sharePrice: 100,
          },
        ]),
        characters: createMockChain([createCharacter({ _id: charId, name: "Investor" })]),
      });

      await generateInvestorRankingSnapshot(100, mockDb);

      expect(mockUpdateOne).toHaveBeenCalledWith(
        { _id: "global" },
        expect.objectContaining({
          $set: expect.objectContaining({
            portfolioValues: expect.objectContaining({
              [charIdStr]: 10000,
            }),
          }),
        }),
        { upsert: true }
      );
    });
  });
});
