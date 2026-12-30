import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { processForexTurn } from "./forexTurn";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

// Match forexTurn.test.ts: avoid second-order DB mocking.
vi.mock("@/lib/currency/volumeTracker", () => ({
  computeCurrencyVolumes: vi.fn().mockResolvedValue({
    USD: { buyVolume24: 0, sellVolume24: 0 },
    GBP: { buyVolume24: 0, sellVolume24: 0 },
    JPY: { buyVolume24: 0, sellVolume24: 0 },
    EUR: { buyVolume24: 0, sellVolume24: 0 },
  }),
}));

let db: MockDb;

function makeCentralBank(countryId: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: countryId,
    countryId,
    primeRate: 2.5,
    inflationHistory: [{ turn: 49, rate: 2.0 }],
    gdpGrowthHistory: [{ turn: 49, rate: 2.5 }],
    tradeGrowth: 0,
    forexRevenue: 0,
    reserveBalance: 0,
    ...overrides,
  };
}

function makeExchangeRate(
  countryId: string,
  currencyCode: string,
  rate: number,
  baseRate: number,
  overrides: Record<string, unknown> = {}
) {
  return {
    _id: countryId,
    countryId,
    currencyCode,
    rate,
    baseRate,
    macroTarget: rate,
    rateHistory: [],
    buyVolume24: 0,
    sellVolume24: 0,
    updatedAt: new Date(),
    ...overrides,
  };
}

function mockEuroBanksAndRates(options: { frCode?: string; itCode?: string } = {}) {
  const { frCode = "EUR", itCode = "EUR" } = options;
  const banks = [makeCentralBank("DE"), makeCentralBank("FR"), makeCentralBank("IT")];
  db.collectionMocks.centralBanks.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue(banks),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  });
  // Followers start drifted off the anchor to prove the peg pulls them back.
  db.collectionMocks.exchangeRates.find.mockReturnValue({
    toArray: vi
      .fn()
      .mockResolvedValue([
        makeExchangeRate("DE", "EUR", 0.92, 0.92),
        makeExchangeRate("FR", frCode, 1.5, frCode === "EUR" ? 0.92 : 4.2),
        makeExchangeRate("IT", itCode, 0.5, itCode === "EUR" ? 0.92 : 833),
      ]),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  });
}

function rateUpdateFor(countryId: string) {
  const ops = db.collectionMocks.exchangeRates.bulkWrite.mock.calls.flatMap(
    (call: unknown[]) =>
      call[0] as Array<{
        updateOne?: { filter: { _id: string }; update: { $set: Record<string, unknown> } };
      }>
  );
  const op = ops.find((entry) => entry.updateOne?.filter._id === countryId)?.updateOne;
  return op?.update.$set;
}

beforeEach(() => {
  db = createMockDb();
  db.collection("centralBanks");
  db.collection("exchangeRates");
  db.collection("currencyOrders");
  db.collection("tradeHistory");
  db.collection("characters");

  db.collectionMocks.currencyOrders.find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([]),
    sort: vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    }),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  });
});

describe("euro follower live peg", () => {
  it.each(["EUR", "BGL"])(
    "updates a bankless shared quote without converting a %s ledger",
    async (currencyCode) => {
      mockEuroBanksAndRates();
      const cursor = db.collectionMocks.exchangeRates.find();
      const rows = await cursor.toArray();
      cursor.toArray.mockResolvedValue([...rows, makeExchangeRate("BG", currencyCode, 0.92, 0.92)]);
      db.collectionMocks.exchangeRates.bulkWrite.mockImplementation(
        async (ops: unknown[], opts?: { ordered?: boolean }) => ({
          matchedCount: opts?.ordered === false ? ops.length : 1,
        })
      );

      await processForexTurn(db as unknown as Db, 50, "2027-default");

      const writes = db.collectionMocks.exchangeRates.bulkWrite.mock.calls
        .filter(([, opts]) => opts === undefined)
        .flatMap(([ops]) => ops);
      if (currencyCode === "EUR") {
        const update = writes.find((op) => op.updateOne.filter._id === "BG").updateOne;
        expect(update.filter).toEqual({ _id: "BG", currencyCode: "EUR" });
        expect(update.update.$set.rate).toBe(rateUpdateFor("DE")?.rate);
        expect(update.update.$set.rateHistory).toEqual([
          { turn: 50, rate: rateUpdateFor("DE")?.rate },
        ]);
        expect(update.update.$set).not.toHaveProperty("currencyCode");
      } else {
        expect(writes).toEqual([]);
      }
    }
  );

  it("publishes DE's post-update rate and macro target on every 2027 follower", async () => {
    mockEuroBanksAndRates();
    const result = await processForexTurn(db as unknown as Db, 50, "2027-default");

    expect(result.countriesUpdated).toBe(3);
    const de = rateUpdateFor("DE");
    const fr = rateUpdateFor("FR");
    const it = rateUpdateFor("IT");
    expect(de).toBeDefined();
    expect(fr?.rate).toBe(de?.rate);
    expect(it?.rate).toBe(de?.rate);
    expect(fr?.macroTarget).toBe(de?.macroTarget);
    expect(it?.macroTarget).toBe(de?.macroTarget);
    // Already-EUR rows are not rewritten.
    expect(fr).not.toHaveProperty("currencyCode");
  });

  it("heals a pre-fix legacy code on the same write that pegs the rate", async () => {
    mockEuroBanksAndRates({ frCode: "EUR", itCode: "ITL" });
    await processForexTurn(db as unknown as Db, 50, "2027-default");

    const de = rateUpdateFor("DE");
    const it = rateUpdateFor("IT");
    expect(it?.rate).toBe(de?.rate);
    expect(it?.currencyCode).toBe("EUR");
  });

  it("skips intervention side effects for pegged followers, even breached", async () => {
    mockEuroBanksAndRates();
    // Breach FR's band hard: the pegged rate (~0.92) sits far outside it.
    const frDoc = {
      ...makeExchangeRate("FR", "EUR", 1.5, 0.92),
      interventionPolicy: {
        floor: 100,
        ceiling: 200,
        setByCharacterId: new ObjectId(),
        setByCharacterName: "chair",
        setAtTurn: 1,
        lastAdjustedAtTurn: 1,
        recentInterventions: [],
      },
    };
    db.collectionMocks.exchangeRates.find.mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          makeExchangeRate("DE", "EUR", 0.92, 0.92),
          frDoc,
          makeExchangeRate("IT", "EUR", 0.5, 0.92),
        ]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });
    // Give FR a seated chair with no reserves: had intervention run, it would
    // have charged failure infamy (centralBanks.updateOne + chair mail).
    const banks = [
      makeCentralBank("DE"),
      makeCentralBank("FR", { chairCharacterId: new ObjectId(), chairInfamy: 0 }),
      makeCentralBank("IT"),
    ];
    db.collectionMocks.centralBanks.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(banks),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await processForexTurn(db as unknown as Db, 50, "2027-default");

    expect(db.collectionMocks.centralBanks.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.characters.findOne).not.toHaveBeenCalled();
    // Still pegged despite the breached band.
    expect(rateUpdateFor("FR")?.rate).toBe(rateUpdateFor("DE")?.rate);
  });

  it("1991 worlds keep independent floats: no peg, no code rewrite", async () => {
    mockEuroBanksAndRates({ frCode: "FRF", itCode: "ITL" });
    await processForexTurn(db as unknown as Db, 50, "1991-default");

    const de = rateUpdateFor("DE");
    const fr = rateUpdateFor("FR");
    const it = rateUpdateFor("IT");
    expect(fr?.rate).not.toBe(de?.rate);
    expect(it?.rate).not.toBe(de?.rate);
    expect(fr).not.toHaveProperty("currencyCode");
    expect(it).not.toHaveProperty("currencyCode");
  });

  it("keeps rate reads batched with one projected monetary-authority lookup", async () => {
    mockEuroBanksAndRates();
    await processForexTurn(db as unknown as Db, 50, "2027-default");

    expect(db.collectionMocks.gameState.findOne).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.gameState.findOne).toHaveBeenCalledWith(
      { _id: "current" },
      expect.objectContaining({ projection: expect.objectContaining({ euroMonetaryUnion: 1 }) })
    );
    expect(db.collectionMocks.gameState.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.centralBanks.find).toHaveBeenCalledTimes(1);
    // Pre-existing reads only: the turn-open pre-fetch plus the limit-order
    // phase's rate reload. The peg adds neither.
    expect(db.collectionMocks.exchangeRates.find).toHaveBeenCalledTimes(2);
    // One writeback per processed country, nothing else.
    const rateOps = db.collectionMocks.exchangeRates.bulkWrite.mock.calls.flatMap(([ops]) => ops);
    expect(rateOps).toHaveLength(3);
    expect(db.collectionMocks.exchangeRates.insertMany).not.toHaveBeenCalled();
  });

  it("seeds a missing 2027 follower row as EUR at the DE anchor", async () => {
    const banks = [makeCentralBank("DE"), makeCentralBank("FR"), makeCentralBank("IT")];
    db.collectionMocks.centralBanks.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(banks),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });
    db.collectionMocks.exchangeRates.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([makeExchangeRate("DE", "EUR", 0.92, 0.92)]),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      project: vi.fn().mockReturnThis(),
    });

    await processForexTurn(db as unknown as Db, 50, "2027-default");

    const frSeed = db.collectionMocks.exchangeRates.insertMany.mock.calls
      .flatMap((call: unknown[]) => call[0] as Array<{ _id: string }>)
      .find((doc) => doc._id === "FR");
    expect(frSeed).toEqual(
      expect.objectContaining({ _id: "FR", currencyCode: "EUR", rate: 0.92, baseRate: 0.92 })
    );
  });
});
