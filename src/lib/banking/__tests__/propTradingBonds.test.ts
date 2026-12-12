import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankCharter } from "@/lib/db/types/bank";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import { closePosition, openPosition } from "../propTrading";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function makeCharter(overrides: Partial<BankCharter> = {}): BankCharter {
  return {
    type: "investment",
    status: "active",
    currency: "USD",
    charteredTurn: 1,
    postedCapital: 100_000,
    cashReserves: 1_000_000,
    depositOffset: 0,
    lendingOffset: 0,
    propBook: [],
    propBookMarkValue: 0,
    interbankDebt: 0,
    cbMarginDebt: 0,
    ...overrides,
  };
}

describe("prop-book bond positions", () => {
  let db: ReturnType<typeof createInMemoryDb>;
  let corpId: ObjectId;
  let bondId: ObjectId;

  const bondDoc = () => db.collection("bonds").docs[0] as unknown as Bond;
  const charterDoc = () =>
    (db.collection("corporations").docs[0] as unknown as Corporation).bankCharter!;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { resetCorpFxRateCacheForTests } = await import("@/lib/currency/corporationCapital");
    resetCorpFxRateCacheForTests();
    db = createInMemoryDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    for (const name of [
      "gameConfig",
      "corporations",
      "exchangeRates",
      "indexFunds",
      "bonds",
      "centralBanks",
    ])
      db.collection(name);

    corpId = new ObjectId();
    bondId = new ObjectId();
    const issuerId = new ObjectId();

    db.seed("gameConfig", [
      { _id: "default", privateBankingEnabled: true, bankPropTradingEnabled: true },
    ]);
    db.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
    db.seed("corporations", [
      {
        _id: corpId,
        name: "IB",
        liquidCapital: 1_000_000,
        liquidCurrencyCode: "USD",
        countryId: "US",
        bankCharter: makeCharter(),
      },
      {
        _id: issuerId,
        name: "Issuer",
        liquidCapital: 5_000_000,
        liquidCurrencyCode: "USD",
        countryId: "US",
      },
    ]);
    db.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    db.seed("centralBanks", [{ _id: "US", forexRevenue: 0, spreadFeeReserveBalances: { USD: 0 } }]);
    // 25 units issued, 15 still on the float: the whole supply the bank can buy.
    db.seed("bonds", [
      {
        _id: bondId,
        issuerType: "corporation",
        corporationId: issuerId,
        issuerName: "Issuer",
        faceValue: 1_000,
        couponRate: 4.8,
        marketPrice: 1,
        totalIssued: 25,
        publicFloat: 15,
        holders: [],
        currencyCode: "USD",
        issuedAtTurn: 1,
        maturityTurn: 500,
        defaulted: false,
        matured: false,
        defaultedAtTurn: null,
      },
    ]);
  });

  it("takes bought units off the public float and registers the bank as a prop holder", async () => {
    const opened = await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 10,
    });

    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.cost).toBe(10_000);
    expect(bondDoc().publicFloat).toBe(5);
    expect(bondDoc().holders).toEqual([
      { corporationId: corpId, units: 10, avgCostPerUnit: 1_000, bankPropBook: true },
    ]);
    expect(charterDoc().propBook).toHaveLength(1);
    expect(charterDoc().propBook![0]!.units).toBe(10);
  });

  it("refuses to buy beyond the available float and writes neither side", async () => {
    const refused = await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 16,
    });

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error).toMatch(/available to buy/);
    expect(bondDoc().publicFloat).toBe(15);
    expect(bondDoc().holders).toEqual([]);
    expect(charterDoc().cashReserves).toBe(1_000_000);
    expect(charterDoc().propBook).toEqual([]);
  });

  it("adds a second buy onto the same holder row instead of a duplicate", async () => {
    await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 10,
    });
    const second = await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 5,
    });

    expect(second.ok).toBe(true);
    expect(bondDoc().publicFloat).toBe(0);
    expect(bondDoc().holders).toHaveLength(1);
    expect(bondDoc().holders[0]!.units).toBe(15);
    expect(bondDoc().holders[0]!.bankPropBook).toBe(true);
    // The float is spent: a further buy has nothing to take.
    const third = await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 1,
    });
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error).toMatch(/available to buy/);
  });

  it("returns sold units to the float and clears the row on a full exit", async () => {
    await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 10,
    });

    const partial = await closePosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 4,
    });
    expect(partial.ok).toBe(true);
    expect(bondDoc().publicFloat).toBe(9);
    expect(bondDoc().holders).toHaveLength(1);
    expect(bondDoc().holders[0]!.units).toBe(6);

    const rest = await closePosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 6,
    });
    expect(rest.ok).toBe(true);
    expect(bondDoc().publicFloat).toBe(15);
    expect(bondDoc().holders).toEqual([]);
    expect(charterDoc().propBook).toEqual([]);
  });
});
