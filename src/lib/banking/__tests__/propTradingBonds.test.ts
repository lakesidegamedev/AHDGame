import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankCharter } from "@/lib/db/types/bank";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation } from "@/lib/db/types/corporation";
import {
  closePosition,
  forceLiquidateToLeverageCap,
  markBook,
  openPosition,
  PROP_LEVERAGE_MULTIPLE,
} from "../propTrading";
import { computePropEquityBase } from "../rules/propLeverage";
import { releasePropBondUnits, reservePropBondUnits } from "../propBondHolders";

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

  it("releases sold bond units back to publicFloat on partial forced liquidation", async () => {
    const corpDoc = db.collection("corporations").docs[0]!;
    corpDoc.bankCharter = makeCharter({
      postedCapital: 5_000,
      cashReserves: 50_000,
      interbankDebt: 45_000,
    });

    const opened = await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 12,
    });
    expect(opened.ok).toBe(true);
    expect(bondDoc().publicFloat).toBe(3);

    // Raise debt so leverage breaches 3x equity and forces a partial shrink.
    corpDoc.bankCharter = {
      ...(corpDoc.bankCharter as BankCharter),
      interbankDebt: 47_000,
    };
    const charterBefore = corpDoc.bankCharter as BankCharter;
    const marked = await markBook(db as unknown as Db, charterBefore);
    const result = await forceLiquidateToLeverageCap(
      db as unknown as Db,
      corpId,
      charterBefore.cashReserves ?? 0,
      charterBefore,
      marked,
      (corpDoc.bankPropBookRevision as number | undefined) ?? undefined,
      "IB",
      10
    );

    expect(result.forced).toBe(true);
    expect(result.stale).toBeUndefined();
    const remainingBookUnits = result.charter.propBook![0]!.units;
    expect(remainingBookUnits).toBeGreaterThan(0);
    expect(remainingBookUnits).toBeLessThan(12);
    expect(bondDoc().holders).toHaveLength(1);
    expect(bondDoc().holders[0]!.corporationId).toBeInstanceOf(ObjectId);
    expect(bondDoc().holders[0]!.corporationId!.equals(corpId)).toBe(true);
    expect(bondDoc().holders[0]!.bankPropBook).toBe(true);
    expect(bondDoc().holders[0]!.units).toBeCloseTo(remainingBookUnits, 9);
    expect(bondDoc().publicFloat + bondDoc().holders[0]!.units).toBeCloseTo(15, 9);
    const equity = computePropEquityBase(result.cashReserves, result.charter);
    expect(result.charter.propBookMarkValue ?? 0).toBeLessThanOrEqual(
      PROP_LEVERAGE_MULTIPLE * equity + 1e-6
    );
  });

  it("removes bond holder row and restores full publicFloat when forced liquidation closes position completely", async () => {
    const opened = await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 10,
    });
    expect(opened.ok).toBe(true);
    expect(bondDoc().publicFloat).toBe(5);

    const corpDoc = db.collection("corporations").docs[0]!;
    // Zero/negative equity forces keepFraction === 0 -> full liquidation.
    corpDoc.bankCharter = {
      ...(corpDoc.bankCharter as BankCharter),
      interbankDebt: 1_200_000,
    };
    const charterBefore = corpDoc.bankCharter as BankCharter;
    const marked = await markBook(db as unknown as Db, charterBefore);
    const result = await forceLiquidateToLeverageCap(
      db as unknown as Db,
      corpId,
      charterBefore.cashReserves ?? 0,
      charterBefore,
      marked,
      (corpDoc.bankPropBookRevision as number | undefined) ?? undefined,
      "IB",
      10
    );

    expect(result.forced).toBe(true);
    expect(result.charter.propBook).toEqual([]);
    expect(bondDoc().holders).toEqual([]);
    expect(bondDoc().publicFloat).toBe(15);
  });

  it("rolls back released bond units if settlePropBookChange fails on stale charter", async () => {
    const secondBondId = new ObjectId();
    db.collection("bonds").docs.push({
      _id: secondBondId,
      issuerType: "sovereign",
      countryId: "US",
      corporationId: new ObjectId(),
      issuerName: "US Treasury",
      faceValue: 1_000,
      couponRate: 5,
      marketPrice: 1,
      totalIssued: 20,
      publicFloat: 20,
      holders: [],
      currencyCode: "USD",
      issuedAtTurn: 1,
      maturityTurn: 500,
      defaulted: false,
      matured: false,
      defaultedAtTurn: null,
    });

    await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: bondId.toString(),
      units: 10,
    });
    await openPosition(db as unknown as Db, corpId, {
      asset: "bond",
      ref: secondBondId.toString(),
      units: 10,
    });

    const corpDoc = db.collection("corporations").docs[0]!;
    corpDoc.bankCharter = {
      ...(corpDoc.bankCharter as BankCharter),
      interbankDebt: 1_200_000,
    };
    const staleCharter = { ...(corpDoc.bankCharter as BankCharter) };
    const marked = await markBook(db as unknown as Db, staleCharter);

    // Mutate cashReserves concurrently so settlePropBookChange rejects on stale charter.
    (corpDoc.bankCharter as BankCharter).cashReserves = 999_999;

    const result = await forceLiquidateToLeverageCap(
      db as unknown as Db,
      corpId,
      staleCharter.cashReserves ?? 0,
      staleCharter,
      marked,
      (corpDoc.bankPropBookRevision as number | undefined) ?? undefined,
      "IB",
      10
    );

    expect(result.stale).toBe(true);
    expect(result.forced).toBe(false);
    const firstBond = db.collection("bonds").docs[0] as unknown as Bond;
    const secondBond = db.collection("bonds").docs[1] as unknown as Bond;
    expect(firstBond.publicFloat).toBe(5);
    expect(firstBond.holders).toHaveLength(1);
    expect(firstBond.holders[0]!.units).toBe(10);
    expect(secondBond.publicFloat).toBe(10);
    expect(secondBond.holders).toHaveLength(1);
    expect(secondBond.holders[0]!.units).toBe(10);
  });

  it("coerces legacy string corporationId to ObjectId and rejects matured bond releases", async () => {
    const legacyBondId = new ObjectId();
    db.collection("bonds").docs.push({
      _id: legacyBondId,
      issuerType: "sovereign",
      countryId: "US",
      corporationId: new ObjectId(),
      faceValue: 1_000,
      couponRate: 4,
      marketPrice: 1,
      totalIssued: 20,
      publicFloat: 12,
      holders: [{ corporationId: corpId.toString(), units: 8, avgCostPerUnit: 1_000 }],
      currencyCode: "USD",
      matured: false,
    });

    const now = new Date();
    const partial = await releasePropBondUnits(db as unknown as Db, legacyBondId, corpId, 3, now);
    expect(partial).toEqual({ ok: true, publicFloat: 15 });
    const legacyBond = db.collection("bonds").docs[1] as unknown as Bond;
    expect(legacyBond.holders[0]!.corporationId).toBeInstanceOf(ObjectId);
    expect(legacyBond.holders[0]!.corporationId!.equals(corpId)).toBe(true);
    expect(legacyBond.holders[0]!.bankPropBook).toBe(true);
    expect(legacyBond.holders[0]!.units).toBe(5);

    const added = await reservePropBondUnits(db as unknown as Db, legacyBondId, corpId, 2, now);
    expect(added).toEqual({ ok: true, publicFloat: 13 });
    expect(legacyBond.holders[0]!.units).toBe(7);

    legacyBond.matured = true;
    const maturedRelease = await releasePropBondUnits(
      db as unknown as Db,
      legacyBondId,
      corpId,
      1,
      now
    );
    expect(maturedRelease).toEqual({ ok: false, error: "Bond has already matured" });
  });

  it("marks foreign-currency sovereign bonds in home currency using bond.currencyCode", async () => {
    const jpBondId = new ObjectId();
    db.collection("exchangeRates").docs.push({ currencyCode: "JPY", rate: 100 });
    db.collection("bonds").docs.push({
      _id: jpBondId,
      issuerType: "sovereign",
      countryId: "JP",
      corporationId: new ObjectId(),
      faceValue: 1_000,
      couponRate: 2,
      marketPrice: 1,
      totalIssued: 20,
      publicFloat: 20,
      holders: [],
      currencyCode: "JPY",
      matured: false,
    });

    const marked = await markBook(
      db as unknown as Db,
      makeCharter({
        propBook: [{ asset: "bond", ref: jpBondId.toString(), units: 10, costBasis: 100 }],
      })
    );
    // 10 units * 1000 JPY * 1.0 = 10,000 JPY -> / 100 = 100 USD
    expect(marked.propBookMarkValue).toBeCloseTo(100, 6);
  });
});
