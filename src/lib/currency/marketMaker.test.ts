// src/lib/currency/marketMaker.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  executeMarketMakerTrade,
  getCountryForCurrency,
  distributeConversionSpread,
  distributeConversionSpreadsBatch,
} from "./marketMaker";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

/** A code no country issues, so no central bank can receive its spread. */
const UNKNOWN_CURRENCY = "ZZZ" as CurrencyCode;

function createMarketDb() {
  const db = createMockDb();
  return Object.assign(db, {
    client: {
      startSession: () => ({
        withTransaction: (work: (session: object) => unknown) => work({}),
        endSession: async () => {},
      }),
    },
  });
}

describe("distributeConversionSpread", () => {
  let db: MockDb;
  beforeEach(() => {
    db = createMarketDb();
    (db as unknown as Db).collection("centralBanks");
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });
  });

  it("routes a corp/fund conversion spread to source + destination CBs (50/25/25)", async () => {
    // GBP→USD conversion, fee 100 GBP: forexRevenue 25 → UK; reserve 50 GBP → US.
    await distributeConversionSpread(db as unknown as Db, 100, "GBP", "USD");
    const calls = db.collectionMocks.centralBanks.updateOne.mock.calls;
    expect(calls).toContainEqual([{ _id: "UK" }, { $inc: { forexRevenue: 25 } }, { upsert: true }]);
    expect(calls).toContainEqual([
      { _id: "US" },
      { $inc: { "spreadFeeReserveBalances.GBP": 50 } },
      { upsert: true },
    ]);
  });

  it("no-ops on a non-positive fee, same-currency, or unknown source currency", async () => {
    await distributeConversionSpread(db as unknown as Db, 0, "GBP", "USD");
    await distributeConversionSpread(db as unknown as Db, 100, "USD", "USD");
    await distributeConversionSpread(db as unknown as Db, 100, UNKNOWN_CURRENCY, "USD");
    expect(db.collectionMocks.centralBanks.updateOne).not.toHaveBeenCalled();
  });
});

describe("distributeConversionSpreadsBatch", () => {
  it("preserves per-fee rounding and emits one update per affected bank", async () => {
    const bulkWrite = vi.fn().mockResolvedValue({});
    const db = { collection: vi.fn(() => ({ bulkWrite })) };

    await distributeConversionSpreadsBatch(db as unknown as Db, [
      { fee: 3, fromCurrency: "GBP", toCurrency: "USD" },
      { fee: 3, fromCurrency: "GBP", toCurrency: "USD" },
      { fee: 100, fromCurrency: "USD", toCurrency: "JPY" },
      { fee: 100, fromCurrency: "USD", toCurrency: "USD" },
      { fee: Number.NaN, fromCurrency: "GBP", toCurrency: "USD" },
    ]);

    expect(bulkWrite).toHaveBeenCalledOnce();
    expect(bulkWrite.mock.calls[0]![0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          updateOne: expect.objectContaining({
            filter: { _id: "UK" },
            update: { $inc: { forexRevenue: 2 } },
            upsert: true,
          }),
        }),
        expect.objectContaining({
          updateOne: expect.objectContaining({
            filter: { _id: "US" },
            update: {
              $inc: {
                "spreadFeeReserveBalances.GBP": 4,
                forexRevenue: 25,
              },
            },
            upsert: true,
          }),
        }),
        expect.objectContaining({
          updateOne: expect.objectContaining({
            filter: { _id: "JP" },
            update: { $inc: { "spreadFeeReserveBalances.USD": 50 } },
            upsert: true,
          }),
        }),
      ])
    );
  });

  it("does not write when every spread is invalid or same-currency", async () => {
    const bulkWrite = vi.fn();
    const db = { collection: vi.fn(() => ({ bulkWrite })) };
    await distributeConversionSpreadsBatch(db as unknown as Db, [
      { fee: 0, fromCurrency: "GBP", toCurrency: "USD" },
      { fee: 10, fromCurrency: "USD", toCurrency: "USD" },
      { fee: 10, fromCurrency: UNKNOWN_CURRENCY, toCurrency: "USD" },
    ]);
    expect(bulkWrite).not.toHaveBeenCalled();
  });
});

describe("getCountryForCurrency", () => {
  it("resolves EUR to its anchor DE (never IE, which has no rate doc)", () => {
    expect(getCountryForCurrency("EUR")).toBe("DE");
  });

  it("resolves single-country currencies to themselves", () => {
    expect(getCountryForCurrency("USD")).toBe("US");
    expect(getCountryForCurrency("JPY")).toBe("JP");
    expect(getCountryForCurrency("CNY")).toBe("CN");
  });

  it("resolves CAD to Canada, its only home country", () => {
    expect(getCountryForCurrency("CAD")).toBe("CA");
  });

  it("resolves modern currencies to the anchor shared with their predecessor", () => {
    expect(getCountryForCurrency("RUB")).toBe("RU");
    expect(getCountryForCurrency("TRY")).toBe("TR");
    expect(getCountryForCurrency("PLN")).toBe("PL");
    expect(getCountryForCurrency("RON")).toBe("RO");
    expect(getCountryForCurrency("BGN")).toBe("BG");
    expect(getCountryForCurrency("UAH")).toBe("UKR");
  });

  it("returns null for a currency no country uses, keeping the trade guard", () => {
    expect(getCountryForCurrency(UNKNOWN_CURRENCY)).toBeNull();
  });
});

let db: MockDb;

beforeEach(async () => {
  vi.resetModules();
  db = createMarketDb();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

describe("executeMarketMakerTrade", () => {
  const characterId = new ObjectId();
  const buyerCountryId = "US" as const;

  it("executes a USD->JPY trade: deducts USD, credits JPY, records history", async () => {
    // Setup: USD rate = 1.0, JPY rate = 106.0
    // Cross rate USD/JPY = 106.0 / 1.0 = 106.0
    // Buying JPY with 1000 USD: spread = 1000 * 0.00275 = 2.75
    // Net amount after spread: 1000 - 2.75 = 997.25
    // JPY received: 997.25 * 106.0 = 105,708.5
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");
    typedDb.collection("tradeHistory");
    typedDb.collection("centralBanks");

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { USD: 1_000_000 } },
    });
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 })
      .mockResolvedValueOnce({ _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 106.0 });
    db.collectionMocks.characters.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId,
      countryId: buyerCountryId,
      fromCurrency: "USD",
      toCurrency: "JPY",
      amount: 1000,
      turn: 100,
    });

    expect(result.success).toBe(true);
    expect(result.fromAmount).toBe(1000);
    // Spread: Math.round(1000 * 0.004) = 4
    expect(result.spreadCharged).toBe(4);
    // Net: 1000 - 4 = 996, toAmount: Math.round(996 * 106.0) = 105576
    expect(result.toAmount).toBe(105576);
    expect(result.effectiveRate).toBeCloseTo(106.0);

    // Verify character balance updates were called
    expect(db.collectionMocks.characters.updateOne).toHaveBeenCalled();
    // Verify trade history was recorded
    expect(db.collectionMocks.tradeHistory.insertOne).toHaveBeenCalled();
  });

  it("scales the spread by the source currency chair's forexSpreadStrength", async () => {
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");
    typedDb.collection("tradeHistory");
    typedDb.collection("centralBanks");
    db.collectionMocks.exchangeRates.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { USD: 5000 } },
    });
    db.collectionMocks.characters.updateOne.mockResolvedValue({ modifiedCount: 1 });
    // US chair set spread strength to 1.5× → fee = round(1000 × 0.004 × 1.5) = 6.
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({
        _id: "US",
        countryId: "US",
        currencyCode: "USD",
        rate: 1.0,
        forexSpreadStrength: 1.5,
      })
      .mockResolvedValueOnce({ _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 106.0 });

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId: new ObjectId(),
      countryId: "US",
      fromCurrency: "USD",
      toCurrency: "JPY",
      amount: 1000,
      turn: 100,
    });

    expect(result.success).toBe(true);
    expect(result.spreadCharged).toBe(6); // 1.5× the base 4
  });

  describe("player size and liquidity fee (FX loop, ticket 1364)", () => {
    const setup = (opts: { usdVolume?: number; jpyVolume?: number; prior?: unknown[] } = {}) => {
      const typedDb = db as unknown as Db;
      typedDb.collection("exchangeRates");
      typedDb.collection("characters");
      typedDb.collection("tradeHistory");
      typedDb.collection("centralBanks");
      db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });
      db.collectionMocks.characters.findOne.mockResolvedValue({
        currencyBalances: { personal: { USD: 1e13 } },
      });
      db.collectionMocks.characters.updateOne.mockResolvedValue({ modifiedCount: 1 });
      db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
      db.collectionMocks.tradeHistory.find.mockReturnValue({
        toArray: vi.fn().mockResolvedValue(opts.prior ?? []),
      });
      db.collectionMocks.exchangeRates.findOne
        .mockResolvedValueOnce({
          _id: "US",
          countryId: "US",
          currencyCode: "USD",
          rate: 1.0,
          buyVolume24: opts.usdVolume ?? 1_000_000,
          sellVolume24: 0,
        })
        .mockResolvedValueOnce({
          _id: "JP",
          countryId: "JP",
          currencyCode: "JPY",
          rate: 106.0,
          buyVolume24: opts.jpyVolume ?? 1_000_000,
          sellVolume24: 0,
        });
      return typedDb;
    };

    it("charges a fortune-sized manual trade for its size and the quiet market", async () => {
      const typedDb = setup();
      const { executeMarketMakerTrade } = await import("./marketMaker");
      const result = await executeMarketMakerTrade(typedDb, {
        characterId: new ObjectId(),
        countryId: "US",
        fromCurrency: "USD",
        toCurrency: "JPY",
        amount: 400_000_000_000,
        turn: 100,
        source: "manual",
      });
      expect(result.success).toBe(true);
      const feeRate = result.spreadCharged / 400_000_000_000;
      expect(feeRate).toBeGreaterThan(0.27);
      expect(feeRate).toBeLessThanOrEqual(0.3);
      // The trade's ₳ size is recorded so later trades in the lookback see it.
      expect(db.collectionMocks.tradeHistory.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({ anchorAmount: 400_000_000_000 }),
        expect.objectContaining({ session: expect.anything() })
      );
    });

    it("keeps the plain spread for a conversion the game makes on a player's behalf", async () => {
      const typedDb = setup();
      const { executeMarketMakerTrade } = await import("./marketMaker");
      const result = await executeMarketMakerTrade(typedDb, {
        characterId: new ObjectId(),
        countryId: "US",
        fromCurrency: "USD",
        toCurrency: "JPY",
        amount: 400_000_000_000,
        turn: 100,
        source: "auto_dividend",
      });
      expect(result.success).toBe(true);
      expect(result.spreadCharged).toBe(1_600_000_000);
    });

    it("prices a trade after the trader's earlier conversions in the lookback", async () => {
      const fresh = setup();
      const { executeMarketMakerTrade } = await import("./marketMaker");
      const first = await executeMarketMakerTrade(fresh, {
        characterId: new ObjectId(),
        countryId: "US",
        fromCurrency: "USD",
        toCurrency: "JPY",
        amount: 1_000_000_000,
        turn: 100,
        source: "manual",
      });
      const afterSplits = setup({
        prior: [{ amount: 1, anchorAmount: 50_000_000_000, fromCurrency: "USD" }],
      });
      const second = await executeMarketMakerTrade(afterSplits, {
        characterId: new ObjectId(),
        countryId: "US",
        fromCurrency: "USD",
        toCurrency: "JPY",
        amount: 1_000_000_000,
        turn: 100,
        source: "manual",
      });
      expect(second.spreadCharged).toBeGreaterThan(first.spreadCharged);
    });
  });

  it("returns failure when source exchange rate not found", async () => {
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { USD: 1_000_000 } },
    });
    db.collectionMocks.exchangeRates.findOne.mockResolvedValue(null);

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId,
      countryId: buyerCountryId,
      fromCurrency: "USD",
      toCurrency: "JPY",
      amount: 1000,
      turn: 100,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exchange rate/i);
  });

  it("returns failure when character has insufficient balance", async () => {
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { USD: 50 } },
    });
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 })
      .mockResolvedValueOnce({ _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 106.0 });

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId,
      countryId: buyerCountryId,
      fromCurrency: "USD",
      toCurrency: "JPY",
      amount: 1000,
      turn: 100,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insufficient/i);
    expect(db.collectionMocks.characters.updateOne).not.toHaveBeenCalled();
  });

  it("returns failure without writing when fromExRate.rate is missing (regression: bond-maturity drain)", async () => {
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");
    typedDb.collection("tradeHistory");

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { GBP: 39_551_432 } },
    });
    // fromExRate exists but .rate is undefined (the failure mode observed on
    // turns 270–277 that drained ~$40M from a single player's maturity payout).
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "UK", countryId: "UK", currencyCode: "GBP" })
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 });

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId,
      countryId: buyerCountryId,
      fromCurrency: "GBP",
      toCurrency: "USD",
      amount: 39_551_432,
      turn: 271,
      source: "auto_coupon",
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalid/i);
    // Critical: the source balance must NOT have been debited when the rate is unusable.
    expect(db.collectionMocks.characters.updateOne).not.toHaveBeenCalled();
    expect(db.collectionMocks.tradeHistory.insertOne).not.toHaveBeenCalled();
  });

  it("returns failure when fromExRate.rate is NaN", async () => {
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");
    typedDb.collection("tradeHistory");

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { GBP: 1_000 } },
    });
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "UK", countryId: "UK", currencyCode: "GBP", rate: NaN })
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 });

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId,
      countryId: buyerCountryId,
      fromCurrency: "GBP",
      toCurrency: "USD",
      amount: 1_000,
      turn: 100,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalid/i);
    expect(db.collectionMocks.characters.updateOne).not.toHaveBeenCalled();
  });

  it("returns failure when toExRate.rate is zero or negative", async () => {
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");
    typedDb.collection("tradeHistory");

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { GBP: 1_000 } },
    });
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "UK", countryId: "UK", currencyCode: "GBP", rate: 0.75 })
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 0 });

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId,
      countryId: buyerCountryId,
      fromCurrency: "GBP",
      toCurrency: "USD",
      amount: 1_000,
      turn: 100,
    });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/invalid/i);
    expect(db.collectionMocks.characters.updateOne).not.toHaveBeenCalled();
  });

  it("floors the spend to supported precision when display rounding exceeds the wallet", async () => {
    const typedDb = db as unknown as Db;
    typedDb.collection("exchangeRates");
    typedDb.collection("characters");
    typedDb.collection("tradeHistory");
    typedDb.collection("centralBanks");

    const stored = 12_002_473.049_999_5;
    const requested = 12_002_473.05;

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { GBP: stored } },
    });
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "UK", countryId: "UK", currencyCode: "GBP", rate: 0.75 })
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 });
    db.collectionMocks.characters.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const { executeMarketMakerTrade } = await import("./marketMaker");
    const result = await executeMarketMakerTrade(typedDb, {
      characterId,
      countryId: buyerCountryId,
      fromCurrency: "GBP",
      toCurrency: "USD",
      amount: requested,
      turn: 100,
    });

    expect(result.success).toBe(true);
    expect(result.fromAmount).toBe(12_002_473.04);

    const updateCall = db.collectionMocks.characters.updateOne.mock.calls[0];
    expect(updateCall[0]).toMatchObject({
      [`currencyBalances.personal.GBP`]: { $gte: 12_002_473.04 },
    });
  });
});

it("converts euro ledger denominations at their locked quote without FX fees or rounding gains", async () => {
  const { planEuroSettlement } = await import("./euro/rules");
  const union = planEuroSettlement({
    year: 1999,
    turn: 385,
    preset: "1991-default",
    europeanMembers: ["DE", "IE", "UK"],
    consentedCountries: ["DE", "IE", "UK"],
    rates: { EUR: 0.8, IEP: 0.7, GBP: 0.6 },
  }).union;
  const db = createMarketDb();
  db.collection("gameState").findOne.mockResolvedValue({ euroMonetaryUnion: union });
  db.collection("characters").findOne.mockResolvedValue({
    currencyBalances: { personal: { GBP: 10000 } },
  });
  db.collection("characters").updateOne.mockResolvedValue({ modifiedCount: 1 });
  // A stale FX materialization must not change the accepted conversion ratio.
  db.collection("exchangeRates").findOne.mockResolvedValue({ rate: 99, forexSpreadStrength: 1.5 });
  const result = await executeMarketMakerTrade(db as unknown as Db, {
    characterId: new ObjectId(),
    countryId: "UK",
    fromCurrency: "GBP",
    toCurrency: "EUR",
    amount: 1000,
    turn: 386,
  });
  expect(result.success).toBe(true);
  expect(result.spreadCharged).toBe(0);
  expect(result.toAmount).toBe(1333);
  expect(result.toAmount * (0.6 / 0.8)).toBeLessThanOrEqual(1000);
  expect(db.collectionMocks.centralBanks?.updateOne).toBeUndefined();
});

it.each([true, false])(
  "uses the common external quote and fee, or rejects a missing anchor (%s)",
  async (anchorAvailable) => {
    const { planEuroSettlement } = await import("./euro/rules");
    const { MARKET_MAKER_SPREAD } = await import("@/lib/constants/currencies");
    const { calculateSpreadFee } = await import("./spreadFees");
    const union = planEuroSettlement({
      year: 1999,
      turn: 385,
      preset: "1991-default",
      europeanMembers: ["DE", "IE", "UK"],
      consentedCountries: ["DE", "IE", "UK"],
      rates: { EUR: 0.8, IEP: 0.7, GBP: 0.6 },
    }).union;
    const db = createMarketDb();
    db.collection("gameState").findOne.mockResolvedValue({ euroMonetaryUnion: union });
    db.collection("characters").findOne.mockResolvedValue({
      currencyBalances: { personal: { GBP: 10000 } },
    });
    db.collection("characters").updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collection("exchangeRates").findOne.mockImplementation(async ({ _id }: { _id: string }) => {
      if (_id === "DE")
        return anchorAvailable
          ? { _id, currencyCode: "EUR", rate: 1.6, forexSpreadStrength: 1.5 }
          : null;
      return {
        _id,
        currencyCode: _id === "UK" ? "GBP" : "USD",
        rate: _id === "UK" ? 99 : 1,
        forexSpreadStrength: 0.5,
      };
    });
    const result = await executeMarketMakerTrade(db as unknown as Db, {
      characterId: new ObjectId(),
      countryId: "UK",
      fromCurrency: "GBP",
      toCurrency: "USD",
      amount: 1000,
      turn: 386,
    });
    expect(result.success).toBe(anchorAvailable);
    if (anchorAvailable) {
      const fee = calculateSpreadFee(1000, MARKET_MAKER_SPREAD * 1.5);
      expect(result.spreadCharged).toBe(fee);
      expect(result.toAmount).toBe(Math.floor((1000 - fee) / 1.2));
    } else expect(db.collection("characters").updateOne).not.toHaveBeenCalled();
  }
);

it("reuses one projected quote snapshot for multiple turn payouts", async () => {
  const { loadConversionQuoteContext } = await import("./euro/quotes");
  const { planEuroSettlement } = await import("./euro/rules");
  const union = planEuroSettlement({
    year: 1999,
    turn: 385,
    preset: "1991-default",
    europeanMembers: ["DE", "IE", "UK"],
    consentedCountries: ["DE", "IE", "UK"],
    rates: { EUR: 0.8, IEP: 0.7, GBP: 0.6 },
  }).union;
  const db = createMarketDb();
  db.collection("characters").findOne.mockResolvedValue({
    currencyBalances: { personal: { GBP: 10000 } },
  });
  db.collection("characters").updateOne.mockResolvedValue({ modifiedCount: 1 });
  db.collection("exchangeRates")
    .find()
    .toArray.mockResolvedValue([
      { currencyCode: "EUR", rate: 1.6, forexSpreadStrength: 1.5 },
      { currencyCode: "GBP", rate: 99, forexSpreadStrength: 0.5 },
      { currencyCode: "USD", rate: 1 },
    ]);
  db.collection("exchangeRates").find.mockClear();
  const quoteContext = await loadConversionQuoteContext(db as unknown as Db, union);
  for (let i = 0; i < 2; i++) {
    const result = await executeMarketMakerTrade(db as unknown as Db, {
      characterId: new ObjectId(),
      countryId: "UK",
      fromCurrency: "GBP",
      toCurrency: "USD",
      amount: 1000,
      turn: 386,
      source: "auto_coupon",
      quoteContext,
    });
    expect(result.success).toBe(true);
    expect(result.effectiveRate).toBeCloseTo(1 / 1.2);
  }
  expect(db.collection("exchangeRates").find).toHaveBeenCalledTimes(1);
  expect(db.collection("exchangeRates").find).toHaveBeenCalledWith(
    {},
    {
      projection: {
        currencyCode: 1,
        rate: 1,
        forexSpreadStrength: 1,
        forexSpreadStrengthLastChangedTurn: 1,
      },
    }
  );
  expect(db.collection("exchangeRates").findOne).not.toHaveBeenCalled();
  expect(db.collection("gameState").findOne).not.toHaveBeenCalled();
});
