// src/lib/currency/autoConvert.test.ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

let db: MockDb;

beforeEach(async () => {
  vi.resetModules();
  db = createMockDb();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

/** Initialize collection mocks by accessing them through db.collection() */
function initCollections(...names: string[]) {
  const typedDb = db as unknown as Db;
  for (const name of names) typedDb.collection(name);
}

describe("autoConvertForPurchase", () => {
  const characterId = new ObjectId();

  it("returns no-op when character has sufficient foreign currency", async () => {
    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 5000, JPY: 200000 } },
      autoConvertEnabled: true,
    };

    const { autoConvertForPurchase } = await import("./autoConvert");
    const result = await autoConvertForPurchase(db as unknown as Db, {
      character: character as never,
      requiredCurrency: "JPY",
      requiredAmount: 100000,
      turn: 100,
      forexEnabled: true,
    });

    expect(result.needed).toBe(false);
    expect(result.convertedAmount).toBe(0);
  });

  it("converts shortfall from home currency at market maker rate", async () => {
    initCollections("exchangeRates", "characters", "tradeHistory", "centralBanks");

    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 5000, JPY: 50000 } },
      autoConvertEnabled: true,
    };

    // Stateful balances so consolidation + FX legs see post-trade wallets (matches real DB).
    const balances: Record<string, number> = { USD: 5000, JPY: 50000 };
    db.collectionMocks.characters.findOne.mockImplementation(async () => ({
      currencyBalances: { personal: { ...balances } },
    }));
    // Consolidation + FX may query rates many times — avoid exhausting Once() mocks.
    db.collectionMocks.exchangeRates.findOne.mockImplementation(async ({ _id }: { _id: string }) =>
      _id === "US"
        ? { _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 }
        : { _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 106.0 }
    );
    db.collectionMocks.characters.updateOne.mockImplementation(async (_f, update) => {
      const inc = (update as { $inc?: Record<string, number> }).$inc;
      if (inc) {
        for (const [k, delta] of Object.entries(inc)) {
          const m = k.match(/^currencyBalances\.personal\.(USD|GBP|JPY)$/);
          if (m && typeof delta === "number") {
            balances[m[1] as string] = (balances[m[1] as string] ?? 0) + delta;
          }
        }
      }
      return { modifiedCount: 1, matchedCount: 1 };
    });
    db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const { autoConvertForPurchase } = await import("./autoConvert");
    const result = await autoConvertForPurchase(db as unknown as Db, {
      character: character as never,
      requiredCurrency: "JPY",
      requiredAmount: 100000,
      turn: 100,
      forexEnabled: true,
    });

    expect(result.needed).toBe(true);
    expect(result.success).toBe(true);
    expect(result.shortfall).toBe(0);
    expect(result.convertedAmount).toBeGreaterThan(0);
  });

  it("returns error when autoConvert is disabled", async () => {
    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 5000, JPY: 0 } },
      autoConvertEnabled: false,
    };

    const { autoConvertForPurchase } = await import("./autoConvert");
    const result = await autoConvertForPurchase(db as unknown as Db, {
      character: character as never,
      requiredCurrency: "JPY",
      requiredAmount: 100000,
      turn: 100,
      forexEnabled: true,
    });

    expect(result.needed).toBe(true);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/auto-convert.*disabled/i);
  });

  it("returns error when home currency balance insufficient for conversion", async () => {
    initCollections("exchangeRates");

    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 10, JPY: 0 } },
      autoConvertEnabled: true,
    };

    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 })
      .mockResolvedValueOnce({ _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 106.0 });

    const { autoConvertForPurchase } = await import("./autoConvert");
    const result = await autoConvertForPurchase(db as unknown as Db, {
      character: character as never,
      requiredCurrency: "JPY",
      requiredAmount: 100000,
      turn: 100,
      forexEnabled: true,
    });

    expect(result.needed).toBe(true);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insufficient/i);
  });

  it("treats undefined autoConvertEnabled as enabled (default on)", async () => {
    initCollections("exchangeRates", "characters", "tradeHistory", "centralBanks");

    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 5000, JPY: 0 } },
      // autoConvertEnabled intentionally undefined
    };

    const balances: Record<string, number> = { USD: 5000, JPY: 0 };
    db.collectionMocks.characters.findOne.mockImplementation(async () => ({
      currencyBalances: { personal: { ...balances } },
    }));
    db.collectionMocks.exchangeRates.findOne.mockImplementation(async ({ _id }: { _id: string }) =>
      _id === "US"
        ? { _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 }
        : { _id: "JP", countryId: "JP", currencyCode: "JPY", rate: 106.0 }
    );
    db.collectionMocks.characters.updateOne.mockImplementation(async (_f, update) => {
      const inc = (update as { $inc?: Record<string, number> }).$inc;
      if (inc) {
        for (const [k, delta] of Object.entries(inc)) {
          const m = k.match(/^currencyBalances\.personal\.(USD|GBP|JPY)$/);
          if (m && typeof delta === "number") {
            balances[m[1] as string] = (balances[m[1] as string] ?? 0) + delta;
          }
        }
      }
      return { modifiedCount: 1, matchedCount: 1 };
    });
    db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const { autoConvertForPurchase } = await import("./autoConvert");
    const result = await autoConvertForPurchase(db as unknown as Db, {
      character: character as never,
      requiredCurrency: "JPY",
      requiredAmount: 100000,
      turn: 100,
      forexEnabled: true,
    });

    // Should attempt conversion (not reject due to disabled flag)
    expect(result.needed).toBe(true);
    expect(result.success).toBe(true);
  });
});

describe("convertForExplicitPay", () => {
  const characterId = new ObjectId();

  it("returns no-op when payCurrency equals requiredCurrency", async () => {
    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 1000 } },
    };

    const { convertForExplicitPay } = await import("./autoConvert");
    const result = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "USD",
      requiredAmount: 500,
      turn: 1,
      forexEnabled: true,
    });

    expect(result.needed).toBe(false);
    expect(result.success).toBe(true);
    expect(result.convertedAmount).toBe(0);
  });

  it("returns error when exchange rates are unavailable", async () => {
    initCollections("exchangeRates");
    // findOne returns null by default on uninitialised mock — simulates missing exchange rates

    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 1000, GBP: 0 } },
    };

    const { convertForExplicitPay } = await import("./autoConvert");
    const result = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "GBP",
      requiredAmount: 100,
      turn: 1,
      forexEnabled: true,
    });

    expect(result.needed).toBe(true);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/exchange rates not available/i);
  });

  it("returns error when payCurrency balance is insufficient", async () => {
    initCollections("exchangeRates");

    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 10, GBP: 0 } },
    };

    // USD→GBP: cross_rate = 0.75/1.0 = 0.75
    // To get 100 GBP: need 100 / (0.75 * (1-0.00275)) ≈ 133.7 USD
    // Player has only 10 USD → insufficient
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 })
      .mockResolvedValueOnce({ _id: "UK", countryId: "UK", currencyCode: "GBP", rate: 0.75 });

    const { convertForExplicitPay } = await import("./autoConvert");
    const result = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "GBP",
      requiredAmount: 100,
      turn: 1,
      forexEnabled: true,
    });

    expect(result.needed).toBe(true);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/insufficient/i);
  });

  it("executes conversion when balance is sufficient", async () => {
    initCollections("exchangeRates", "characters", "tradeHistory", "centralBanks");

    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 500, GBP: 0 } },
    };

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { USD: 500, GBP: 0 } },
    });
    db.collectionMocks.exchangeRates.findOne
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 })
      .mockResolvedValueOnce({ _id: "UK", countryId: "UK", currencyCode: "GBP", rate: 0.75 })
      .mockResolvedValueOnce({ _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 })
      .mockResolvedValueOnce({ _id: "UK", countryId: "UK", currencyCode: "GBP", rate: 0.75 });
    db.collectionMocks.characters.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const { convertForExplicitPay } = await import("./autoConvert");
    const result = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "GBP",
      requiredAmount: 100,
      turn: 1,
      forexEnabled: true,
    });

    expect(result.needed).toBe(true);
    expect(result.success).toBe(true);
    expect(result.convertedAmount).toBeGreaterThan(0);
    expect(result.shortfall).toBe(0);
  });

  it("converts USD into modern RUB through the shared RU anchor", async () => {
    initCollections("exchangeRates", "characters", "tradeHistory", "centralBanks");

    const character = {
      _id: characterId,
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { USD: 500, RUB: 0 } },
    };

    db.collectionMocks.characters.findOne.mockResolvedValue({
      currencyBalances: { personal: { USD: 500, RUB: 0 } },
    });
    db.collectionMocks.exchangeRates.findOne.mockImplementation(async ({ _id }: { _id: string }) =>
      _id === "US"
        ? { _id: "US", countryId: "US", currencyCode: "USD", rate: 1.0 }
        : { _id: "RU", countryId: "RU", currencyCode: "RUB", rate: 92.5 }
    );
    db.collectionMocks.characters.updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });

    const { convertForExplicitPay } = await import("./autoConvert");
    const result = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "RUB",
      requiredAmount: 9250,
      turn: 384,
      forexEnabled: true,
    });

    expect(result.needed).toBe(true);
    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.shortfall).toBe(0);
  });
});

it("funds a purchase from euro ledger units without spread even when market quotes are stale", async () => {
  const { planEuroSettlement } = await import("./euro/rules");
  const { convertForExplicitPay } = await import("./autoConvert");
  const union = planEuroSettlement({
    year: 1999,
    turn: 385,
    preset: "1991-default",
    europeanMembers: ["DE", "IE", "UK"],
    consentedCountries: ["DE", "IE", "UK"],
    rates: { EUR: 0.8, IEP: 0.7, GBP: 0.6 },
  }).union;
  const character = {
    _id: new ObjectId(),
    countryId: "UK",
    currencyBalances: { campaign: 0, personal: { GBP: 750 } },
  };
  db.collection("gameState").findOne.mockResolvedValue({ euroMonetaryUnion: union });
  db.collection("characters").findOne.mockResolvedValue(character);
  db.collection("characters").updateOne.mockResolvedValue({ modifiedCount: 1 });
  db.collection("exchangeRates").findOne.mockResolvedValue({ rate: 99 });
  const result = await convertForExplicitPay(db as unknown as Db, {
    character,
    payCurrency: "GBP",
    requiredCurrency: "EUR",
    requiredAmount: 1000,
    turn: 386,
    forexEnabled: true,
  });
  expect(result.success).toBe(true);
  expect(result.convertedAmount).toBeCloseTo(750);
  expect(result.spreadCharged).toBe(0);
  expect(db.collection("characters").updateOne).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      $inc: expect.objectContaining({ "currencyBalances.personal.EUR": 1000 }),
    })
  );
});

it("funds external purchases with the common anchor's spread setting", async () => {
  const { planEuroSettlement } = await import("./euro/rules");
  const { convertForExplicitPay } = await import("./autoConvert");
  const union = planEuroSettlement({
    year: 1999,
    turn: 385,
    preset: "1991-default",
    europeanMembers: ["DE", "IE", "UK"],
    consentedCountries: ["DE", "IE", "UK"],
    rates: { EUR: 0.8, IEP: 0.7, GBP: 0.6 },
  }).union;
  const character = {
    _id: new ObjectId(),
    countryId: "UK",
    currencyBalances: { campaign: 0, personal: { GBP: 200000 } },
  };
  db.collection("gameState").findOne.mockResolvedValue({ euroMonetaryUnion: union });
  db.collection("characters").findOne.mockResolvedValue(character);
  db.collection("characters").updateOne.mockResolvedValue({ modifiedCount: 1 });
  db.collection("exchangeRates").findOne.mockImplementation(async ({ _id }: { _id: string }) => {
    if (_id === "DE") return { _id, currencyCode: "EUR", rate: 1.6, forexSpreadStrength: 1.5 };
    return {
      _id,
      currencyCode: _id === "UK" ? "GBP" : "USD",
      rate: _id === "UK" ? 99 : 1,
      forexSpreadStrength: 0.5,
    };
  });
  const result = await convertForExplicitPay(db as unknown as Db, {
    character,
    payCurrency: "GBP",
    requiredCurrency: "USD",
    requiredAmount: 100000,
    turn: 386,
    forexEnabled: true,
  });
  expect(result.success).toBe(true);
  const update = db.collection("characters").updateOne.mock.calls[0][1];
  expect(update.$inc["currencyBalances.personal.USD"]).toBeGreaterThanOrEqual(100000);
});

describe("explicit-pay sizing and reversal", () => {
  const rate = 199.64422498404926;
  const target = 1_056_600_000;

  function wallet(initial: Record<string, number>) {
    initCollections("exchangeRates", "characters", "tradeHistory", "centralBanks", "gameState");
    const balances = { ...initial };
    db.collectionMocks.exchangeRates.findOne.mockImplementation(async ({ _id }: { _id: string }) =>
      _id === "US"
        ? { _id: "US", currencyCode: "USD", rate: 1 }
        : { _id: "GR", currencyCode: "GRD", rate }
    );
    db.collectionMocks.characters.findOne.mockImplementation(async () => ({
      currencyBalances: { personal: { ...balances } },
    }));
    db.collectionMocks.characters.updateOne.mockImplementation(async (filter, update) => {
      for (const [key, min] of Object.entries(filter as Record<string, unknown>)) {
        const m = key.match(/^currencyBalances\.personal\.(\w+)$/);
        const gte = (min as { $gte?: number } | undefined)?.$gte;
        if (m && gte !== undefined && (balances[m[1]] ?? 0) < gte)
          return { modifiedCount: 0, matchedCount: 0 };
      }
      for (const [key, delta] of Object.entries(
        (update as { $inc?: Record<string, number> }).$inc ?? {}
      )) {
        const m = key.match(/^currencyBalances\.personal\.(\w+)$/);
        if (m) balances[m[1]] = (balances[m[1]] ?? 0) + delta;
      }
      return { modifiedCount: 1, matchedCount: 1 };
    });
    db.collectionMocks.tradeHistory.insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collectionMocks.centralBanks.updateOne.mockResolvedValue({ modifiedCount: 1 });
    return balances;
  }

  it("delivers at least the target at the rate that stranded a bond order", async () => {
    const balances = wallet({ USD: 6_000_000, GRD: 0 });
    const character = {
      _id: new ObjectId(),
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { ...balances } },
    };
    const { convertForExplicitPay } = await import("./autoConvert");
    const result = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "GRD",
      requiredAmount: target,
      turn: 542,
      forexEnabled: true,
    });
    expect(result.success).toBe(true);
    expect(balances.GRD).toBeGreaterThanOrEqual(target);
    expect(result.conversion?.received).toBe(balances.GRD);
  });

  it("converts only what the wallet is missing in the target currency", async () => {
    const balances = wallet({ USD: 6_000_000, GRD: 1_000_000_000 });
    const character = {
      _id: new ObjectId(),
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { ...balances } },
    };
    const { convertForExplicitPay } = await import("./autoConvert");
    const covered = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "GRD",
      requiredAmount: 105_660_000,
      turn: 542,
      forexEnabled: true,
    });
    expect(covered.needed).toBe(false);
    expect(balances.USD).toBe(6_000_000);

    const partial = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "GRD",
      requiredAmount: target,
      turn: 542,
      forexEnabled: true,
    });
    expect(partial.success).toBe(true);
    expect(partial.conversion!.paid).toBeLessThan(300_000);
    expect(balances.GRD).toBeGreaterThanOrEqual(target);
  });

  it("reversal puts the wallet back exactly, spread included", async () => {
    const balances = wallet({ USD: 6_000_000, GRD: 0 });
    const character = {
      _id: new ObjectId(),
      countryId: "US",
      currencyBalances: { campaign: 0, personal: { ...balances } },
    };
    const { convertForExplicitPay, reverseExplicitPayConversion } = await import("./autoConvert");
    const result = await convertForExplicitPay(db as unknown as Db, {
      character: character as never,
      payCurrency: "USD",
      requiredCurrency: "GRD",
      requiredAmount: target,
      turn: 542,
      forexEnabled: true,
    });
    expect(result.spreadCharged).toBeGreaterThan(0);
    expect(await reverseExplicitPayConversion(db as unknown as Db, result.conversion)).toBe(true);
    expect(balances.GRD).toBe(0);
    expect(balances.USD).toBeCloseTo(6_000_000, 6);
    expect(db.collectionMocks.tradeHistory.insertOne).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: "auto_purchase_reversal", fromCurrency: "GRD" })
    );
  });

  it("reversal refuses when the converted balance is already gone", async () => {
    const balances = wallet({ USD: 0, GRD: 10 });
    const { reverseExplicitPayConversion } = await import("./autoConvert");
    const ok = await reverseExplicitPayConversion(db as unknown as Db, {
      characterId: new ObjectId(),
      collectionName: "characters",
      payCurrency: "USD",
      requiredCurrency: "GRD",
      paid: 100,
      received: 19_000,
      spread: 1,
      turn: 1,
    });
    expect(ok).toBe(false);
    expect(balances).toEqual({ USD: 0, GRD: 10 });
  });
});
