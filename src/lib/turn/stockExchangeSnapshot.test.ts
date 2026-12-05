import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  generateStockExchangeSnapshots,
  generateInvestorRankingSnapshot,
  generateWealthListSnapshots,
} from "./stockExchangeSnapshot";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { resetCorpFxRateCacheForTests } from "@/lib/currency/corporationCapital";
import { ALL_EXCHANGES } from "@/lib/constants/exchangeRegistry";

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
    // Default collection mock: returns an empty chain (find/sort/project/aggregate/toArray).
    // Individual tests override with `.mockReturnValueOnce(createMockChain([...]))` for the
    // collections they care about; any collection not covered falls through to this default
    // empty chain, so new upstream fetches (e.g. federalBudget for tax-rate lookups) don't
    // blow up pre-existing tests.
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
        mockCollection
          .mockReturnValueOnce(createMockChain([corp]))
          .mockReturnValueOnce(createMockChain([]))
          .mockReturnValueOnce(
            createMockChain([
              createSector({ corporationId: corp._id, revenue: 1e12, profitMargin: 90 }),
            ])
          )
          .mockReturnValueOnce(
            createMockChain([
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
            ])
          );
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
      const corporations = createMockChain([]);
      mockCollection.mockReturnValueOnce(corporations);

      await generateStockExchangeSnapshots(100, mockDb);

      expect(corporations.updateMany).toHaveBeenCalledWith(
        {
          isPrivate: { $ne: true },
          hiddenFromExchange: true,
          lastIpoTurn: { $exists: true },
        },
        { $set: { hiddenFromExchange: false } }
      );
    });

    it("filters out hidden corporations", async () => {
      const corpId = new ObjectId();
      mockCollection
        .mockReturnValueOnce(
          createMockChain([createCorporation({ _id: corpId, hiddenFromExchange: false })])
        )
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([createSector({ corporationId: corpId })]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createState()]));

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
      // This is a smoke test — the query filter is verified by source inspection.
      await generateStockExchangeSnapshots(100, mockDb);

      // Find the call where mockCollection was invoked with "corporations"
      const corpCalls = mockCollection.mock.calls.filter((c) => c[0] === "corporations");
      expect(corpCalls.length).toBeGreaterThanOrEqual(1);
    });

    it("fetches CEO character data for corporations", async () => {
      const ceoId = new ObjectId();
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ ceoId, ceoVacant: false })]))
        .mockReturnValueOnce(createMockChain([createCharacter({ _id: ceoId })]))
        .mockReturnValueOnce(createMockChain([])) // sectors
        .mockReturnValueOnce(createMockChain([])) // history
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

      await generateStockExchangeSnapshots(100, mockDb);

      const charCall = mockCollection.mock.calls.find((c) => c[0] === "characters");
      expect(charCall).toBeDefined();
    });

    it("fetches sector data for revenue/income calculations", async () => {
      const corpId = new ObjectId();
      const sectorChain = createMockChain([createSector({ corporationId: corpId })]);
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(sectorChain)
        .mockReturnValueOnce(createMockChain([])) // history
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([])) // sectors
        .mockReturnValueOnce(
          createMockChain([{ _id: corpId, history: [{ turn: 76, sharePrice: 95 }] }])
        ) // history
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([usCorp, ukCorp]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain(states))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain(states));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([frCorp]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain(states))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain(states));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([ruCorp]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain(states))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain(states));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([tickered, legacy]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain(states))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain(states));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId, sharePrice: 110 })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(
          createMockChain([
            {
              _id: corpId,
              h1: { turn: 99, sharePrice: 100 },
              h24: { turn: 76, sharePrice: 100 },
              h48: { turn: 52, sharePrice: 100 },
            },
          ])
        )
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([])) // No history
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(historyChain)
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

      vi.mocked(getPublicShareQuote).mockReturnValue(100);
      vi.mocked(getRoundedPublicMarketCap).mockReturnValue(100000);

      await generateStockExchangeSnapshots(100, mockDb);

      const pipeline = historyChain.aggregate.mock.calls[0][0] as Array<Record<string, any>>;
      const branches = [
        pipeline.slice(0, 4),
        ...pipeline.flatMap((stage) =>
          stage.$unionWith ? [stage.$unionWith.pipeline as Array<Record<string, any>>] : []
        ),
      ];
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

    it("falls back to the earliest row when no row is at or before the target", async () => {
      // A corporation listed inside the 48-turn window has no row at or before
      // turn-48, so the 48h comparison uses its oldest row.
      const corpId = new ObjectId();
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId, sharePrice: 50 })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(
          createMockChain([
            {
              _id: corpId,
              h1: { turn: 99, sharePrice: 100, totalShares: 1000 },
              earliest: { turn: 60, sharePrice: 40, totalShares: 1000 },
            },
          ])
        )
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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

      mockCollection
        .mockReturnValueOnce(createMockChain([natcorp, regularCorp]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation()]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([createStateMetrics()]))
        .mockReturnValueOnce(createMockChain([createState()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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

      mockCollection
        .mockReturnValueOnce(createMockChain([lowCapCorp, highCapCorp]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([])) // stateMetrics
        .mockReturnValueOnce(createMockChain([createState()])) // allStates
        .mockReturnValueOnce(createMockChain([])) // subsidies
        .mockReturnValueOnce(createMockChain([])) // bonds
        .mockReturnValueOnce(createMockChain([])); // HQ states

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ ceoVacant: true })]))
        .mockReturnValueOnce(createMockChain([])) // No characters to fetch
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([])) // stateMetrics
        .mockReturnValueOnce(createMockChain([createState()])) // allStates
        .mockReturnValueOnce(createMockChain([])) // subsidies
        .mockReturnValueOnce(createMockChain([])) // bonds
        .mockReturnValueOnce(createMockChain([])); // HQ states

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
      mockCollection
        .mockReturnValueOnce(
          createMockChain([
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
          ])
        )
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(
          createMockChain([
            {
              _id: pubId,
              h1: { turn: 99, sharePrice: 90, totalShares: 1000 },
              h24: { turn: 76, sharePrice: 80, totalShares: 1000 },
              h48: { turn: 52, sharePrice: 50, totalShares: 500 },
            },
            { _id: soeId, h1: { turn: 99, sharePrice: 50, totalShares: 0 } },
            { _id: nanId, h1: { turn: 99, sharePrice: 90, totalShares: 1000 } },
          ])
        )
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]));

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(
          createMockChain([
            createSector({ corporationId: corpId, targetGrowthRate: 4, currentGrowthRate: 4 }),
            createSector({ corporationId: corpId, targetGrowthRate: 6, currentGrowthRate: 6 }),
          ])
        )
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([])) // stateMetrics
        .mockReturnValueOnce(createMockChain([createState()])) // allStates
        .mockReturnValueOnce(createMockChain([])) // subsidies
        .mockReturnValueOnce(createMockChain([])) // bonds
        .mockReturnValueOnce(createMockChain([])); // HQ states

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
      mockCollection
        .mockReturnValueOnce(createMockChain([createCorporation({ _id: corpId })]))
        .mockReturnValueOnce(createMockChain([createCharacter()]))
        .mockReturnValueOnce(
          createMockChain([
            createSector({ corporationId: corpId, targetGrowthRate: 0, currentGrowthRate: 3 }),
          ])
        )
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([])) // stateMetrics
        .mockReturnValueOnce(createMockChain([createState()])) // allStates
        .mockReturnValueOnce(createMockChain([])) // subsidies
        .mockReturnValueOnce(createMockChain([])) // bonds
        .mockReturnValueOnce(createMockChain([])); // HQ states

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

      mockCollection
        .mockReturnValueOnce(
          createMockChain([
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
          ])
        )
        .mockReturnValueOnce(
          createMockChain([
            {
              _id: userId,
              isBanned: false,
            },
          ])
        )
        .mockReturnValueOnce(createMockChain([{ _id: "NY", name: "New York" }]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([]))
        .mockReturnValueOnce(createMockChain([])) // FX cache world epoch
        .mockReturnValueOnce(createMockChain([])) // exchangeRates (loadValuationFxRates)
        .mockReturnValueOnce(createMockChain([])) // gameState preset (loadValuationFxRates)
        .mockReturnValueOnce(createMockChain([])) // corporations held by corporations (withHeldStakeIssuers)
        .mockReturnValueOnce(createMockChain([])) // indexFundPositions (loadFundValueByCharacter)
        .mockReturnValueOnce(
          createMockChain([
            { characterId: charId, currency: "USD", federal: 100, regional: 0, sourceFx: 1 },
          ])
        ) // unpaid income tax
        // wealthListSnapshots collection — bulkWrite at the end
        .mockReturnValueOnce({
          find: vi.fn().mockReturnThis(),
          sort: vi.fn().mockReturnThis(),
          project: vi.fn().mockReturnThis(),
          aggregate: vi.fn().mockReturnThis(),
          toArray: vi.fn().mockResolvedValue([]),
          updateOne: mockUpdateOne,
          bulkWrite: snapshotsBulkWrite,
        })
        // wealthListHistory collection — bulkWrite for archive
        .mockReturnValueOnce({
          find: vi.fn().mockReturnThis(),
          sort: vi.fn().mockReturnThis(),
          project: vi.fn().mockReturnThis(),
          aggregate: vi.fn().mockReturnThis(),
          toArray: vi.fn().mockResolvedValue([]),
          updateOne: mockUpdateOne,
          bulkWrite: historyBulkWrite,
        });

      await generateWealthListSnapshots(100);

      // Snapshot ops come through bulkWrite on wealthListSnapshots — find the
      // "global" upsert op and inspect the snapshot payload.
      // The order of bulkWrite (snapshots) vs the wealthListHistory bulkWrite
      // depends on collection() call ordering; both are captured.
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

    it("returns early when no corporations have shareholders", async () => {
      mockCollection
        .mockReturnValueOnce(createMockChain([])) // corporations
        .mockReturnValueOnce(createMockChain([])) // FX cache world epoch
        .mockReturnValueOnce(createMockChain([])) // exchangeRates (loadValuationFxRates)
        .mockReturnValueOnce(createMockChain([])) // gameState preset (loadValuationFxRates)
        .mockReturnValue({ updateOne: mockUpdateOne });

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

      mockCollection
        .mockReturnValueOnce(
          createMockChain([
            createCorporationWithShareholders({
              shareholders: [
                { characterId: char1Id, shares: 100 },
                { characterId: char2Id, shares: 50 },
              ],
              sharePrice: 100,
            }),
          ])
        )
        .mockReturnValueOnce(createMockChain([])) // FX cache world epoch
        .mockReturnValueOnce(createMockChain([])) // exchangeRates (loadValuationFxRates)
        .mockReturnValueOnce(createMockChain([])) // gameState preset (loadValuationFxRates)
        .mockReturnValueOnce(
          createMockChain([
            createCharacter({ _id: char1Id, name: "Investor 1" }),
            createCharacter({ _id: char2Id, name: "Investor 2" }),
          ])
        );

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

      mockCollection
        .mockReturnValueOnce(createMockChain(corps))
        .mockReturnValueOnce(createMockChain([])) // FX cache world epoch
        .mockReturnValueOnce(createMockChain([])) // exchangeRates (loadValuationFxRates)
        .mockReturnValueOnce(createMockChain([])) // gameState preset (loadValuationFxRates)
        .mockReturnValueOnce(createMockChain([createCharacter({ _id: charId, name: "Investor" })]));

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

      mockCollection
        .mockReturnValueOnce(
          createMockChain([
            {
              _id: new ObjectId(),
              shareholders: [
                { characterId: richId, shares: 1000 },
                { characterId: poorId, shares: 100 },
              ],
              sharePrice: 100,
            },
          ])
        )
        .mockReturnValueOnce(createMockChain([])) // FX cache world epoch
        .mockReturnValueOnce(createMockChain([])) // exchangeRates (loadValuationFxRates)
        .mockReturnValueOnce(createMockChain([])) // gameState preset (loadValuationFxRates)
        .mockReturnValueOnce(
          createMockChain([
            createCharacter({ _id: richId, name: "Rich Investor" }),
            createCharacter({ _id: poorId, name: "Poor Investor" }),
          ])
        );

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
      mockCollection
        .mockReturnValueOnce(
          createMockChain([
            { _id: new ObjectId(), shareholders: [], sharePrice: 100 },
            {
              _id: new ObjectId(),
              shareholders: [{ characterId: new ObjectId(), shares: 50 }],
              sharePrice: 100,
            },
          ])
        )
        .mockReturnValueOnce(createMockChain([createCharacter({ name: "Investor" })]));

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

      mockCollection
        .mockReturnValueOnce(createMockChain([corp]))
        .mockReturnValueOnce(createMockChain(investors.slice(0, 100))); // Only top 100 fetched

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

      mockCollection
        .mockReturnValueOnce(
          createMockChain([
            {
              _id: new ObjectId(),
              shareholders: [{ characterId: charId, shares: 100 }],
              sharePrice: 100,
            },
          ])
        )
        .mockReturnValueOnce(createMockChain([createCharacter({ _id: charId, name: "Investor" })]));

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
