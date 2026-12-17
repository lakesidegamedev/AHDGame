import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankCharter, PropPosition } from "@/lib/db/types/bank";
import type { Corporation } from "@/lib/db/types/corporation";
import { CONFIDENCE_FORCED_LIQUIDATION_PENALTY, computeConfidence } from "../rules/confidence";
import {
  PER_CURRENCY_FOREX_CAP_FRACTION,
  PROP_LEVERAGE_MULTIPLE,
  closePosition,
  computePropEquityBase,
  forceLiquidateToLeverageCap,
  markBook,
  openPosition,
  sumPositionMarks,
} from "../propTrading";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function makeCharter(overrides: Partial<BankCharter> = {}): BankCharter {
  return {
    type: "investment",
    status: "active",
    currency: "USD",
    charteredTurn: 1,
    postedCapital: 100_000,
    // The bank's ring-fenced cash. Was the corporation's `liquidCapital` before
    // the two balances were separated.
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

describe("computePropEquityBase", () => {
  it("sums bank cash + mark and nets interbank + CB margin debt", () => {
    expect(
      computePropEquityBase(150_000, {
        propBookMarkValue: 80_000,
        interbankDebt: 20_000,
        cbMarginDebt: 10_000,
      })
    ).toBe(200_000);
  });

  it("does not add posted capital on top of the cash it already sits inside", () => {
    // Posting capital moves cash into `cashReserves` and increments the memo.
    // Counting both handed every bank leverage headroom equal to its own
    // contributed capital, for free.
    expect(
      computePropEquityBase(150_000, {
        postedCapital: 100_000,
        propBookMarkValue: 0,
        interbankDebt: 0,
        cbMarginDebt: 0,
      } as never)
    ).toBe(150_000);
  });

  it("falls back to summing position marks when cache absent", () => {
    const book: PropPosition[] = [
      { asset: "equity", ref: "a", units: 1, costBasis: 10, markValue: 12 },
      { asset: "forex", ref: "EUR", units: 5, costBasis: 5, markValue: 6 },
    ];
    expect(
      computePropEquityBase(0, {
        propBook: book,
      })
    ).toBe(18);
  });
});

describe("propTrading open/close/mark", () => {
  let db: InMemoryDb;
  let corpId: ObjectId;
  let liveCorp: Corporation;
  let fxDocs: { currencyCode: string; rate: number }[];
  let equityCorp: Corporation;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { resetCorpFxRateCacheForTests } = await import("@/lib/currency/corporationCapital");
    resetCorpFxRateCacheForTests();
    db = createInMemoryDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    db.collection("gameConfig");
    db.collection("corporations");
    db.collection("exchangeRates");
    db.collection("indexFunds");
    db.collection("bonds");
    db.collection("centralBanks");

    corpId = new ObjectId();
    const targetId = new ObjectId();
    liveCorp = {
      _id: corpId,
      name: "IB",
      liquidCapital: 1_000_000,
      liquidCurrencyCode: "USD",
      countryId: "US",
      bankCharter: makeCharter(),
    } as unknown as Corporation;

    equityCorp = {
      _id: targetId,
      name: "Target",
      sharePrice: 10,
      liquidCurrencyCode: "USD",
      countryId: "US",
    } as unknown as Corporation;

    fxDocs = [
      { currencyCode: "USD", rate: 1 },
      { currencyCode: "EUR", rate: 1 },
    ];

    db.seed("gameConfig", [
      {
        _id: "default",
        privateBankingEnabled: true,
        bankPropTradingEnabled: true,
      },
    ]);
    db.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
    db.seed("corporations", [{ ...liveCorp }, { ...equityCorp }]);
    // Mutations below model changes by other market participants in the persisted world.
    liveCorp = db.collection("corporations").docs[0] as unknown as Corporation;
    equityCorp = db.collection("corporations").docs[1] as unknown as Corporation;
    db.seed("exchangeRates", fxDocs);
    db.seed("centralBanks", [{ _id: "US", forexRevenue: 0, spreadFeeReserveBalances: { USD: 0 } }]);
  });

  it("refuses new player stock risk before pricing or cash while retaining forex", async () => {
    const before = liveCorp.bankCharter!.cashReserves;
    const refused = await openPosition(db as unknown as Db, corpId, {
      asset: "equity",
      ref: "UNLISTED",
      units: 1,
    });
    expect(refused).toMatchObject({
      ok: false,
      error: expect.stringMatching(/limited to bonds, index units and forex/),
    });
    expect(liveCorp.bankCharter!.cashReserves).toBe(before);
    expect(liveCorp.bankCharter!.propBook).toEqual([]);
    expect(
      await openPosition(db as unknown as Db, corpId, { asset: "forex", ref: "EUR", units: 1 })
    ).toMatchObject({ ok: true });
  });
  it.each(["npp", "imperial"] as const)(
    "keeps %s stock opening available in the advanced player cohort",
    async (ceoType) => {
      liveCorp.ceoType = ceoType;
      expect(
        await openPosition(db as unknown as Db, corpId, {
          asset: "equity",
          ref: equityCorp._id.toHexString(),
          units: 1,
        })
      ).toMatchObject({ ok: true });
    }
  );
  it("refuses an NPP stock purchase when player control resumes before the cash write", async () => {
    liveCorp.ceoType = "npp";
    const initialCash = liveCorp.bankCharter!.cashReserves;
    const collection = db.collection("corporations");
    const update = collection.updateOne.bind(collection);
    vi.spyOn(collection, "updateOne").mockImplementation(async (filter, mutation, options) => {
      if (JSON.stringify(filter).includes("bankPropBookRevision")) liveCorp.ceoType = "character";
      return update(filter, mutation, options);
    });
    expect(
      await openPosition(db as unknown as Db, corpId, {
        asset: "equity",
        ref: equityCorp._id.toHexString(),
        units: 1,
      })
    ).toMatchObject({ ok: false });
    expect(liveCorp.bankCharter!.cashReserves).toBe(initialCash);
    expect(liveCorp.bankCharter!.propBook).toEqual([]);
  });
  it("lets an existing player stock position close even though new risk is refused", async () => {
    // Player-controlled banks may not open equity any more, but a book they
    // already hold keeps every exit rail.
    const initialCash = liveCorp.bankCharter!.cashReserves ?? 0;
    const ref = equityCorp._id.toHexString();
    liveCorp.ceoType = "character";
    liveCorp.bankCharter!.propBook = [
      { asset: "equity", ref, units: 1, costBasis: 10, markValue: 10 },
    ];
    liveCorp.bankCharter!.propBookMarkValue = 10;
    expect(
      await openPosition(db as unknown as Db, corpId, { asset: "equity", ref, units: 1 })
    ).toMatchObject({ ok: false });
    const closed = await closePosition(db as unknown as Db, corpId, {
      asset: "equity",
      ref,
      units: 1,
    });
    expect(closed).toMatchObject({ ok: true });
    // The seeded position was never bought, so its proceeds are the only move.
    expect(liveCorp.bankCharter!.cashReserves).toBe(initialCash + 10);
    expect(liveCorp.bankCharter!.propBook).toEqual([]);
  });

  it("enforces leverage cap on open", async () => {
    // An NPP-controlled bank keeps the legacy asset set.
    liveCorp.ceoType = "npp";
    // True equity stays ~300k once debt is netted; max mark = 900k.
    // Buy 901k of equity while holding enough cash → leverage breach.
    liveCorp.bankCharter!.cashReserves = 950_000;
    liveCorp.bankCharter = makeCharter({
      postedCapital: 100_000,
      interbankDebt: 750_000,
      propBook: [],
      propBookMarkValue: 0,
    });
    const targetId = equityCorp._id.toString();
    const result = await openPosition(db as unknown as Db, corpId, {
      asset: "equity",
      ref: targetId,
      units: 90_100, // 901_000 at $10
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/leverage/i);
  });

  it("enforces per-currency forex cap", async () => {
    // equity ≈ 1.1M; forex cap 0.5 * equity = 550k. Buy 600k EUR at 1:1.
    const result = await openPosition(db as unknown as Db, corpId, {
      asset: "forex",
      ref: "EUR",
      units: 600_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/forex/i);
  });

  it("conserves cash on open and close (market counterparty)", async () => {
    liveCorp.ceoType = "npp";
    const targetId = equityCorp._id.toString();
    const before = liveCorp.bankCharter!.cashReserves ?? 0;
    const opened = await openPosition(db as unknown as Db, corpId, {
      asset: "equity",
      ref: targetId,
      units: 1_000,
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.cost).toBe(10_000);
    expect(liveCorp.bankCharter!.cashReserves).toBe(before - 10_000);
    expect(sumPositionMarks(liveCorp.bankCharter?.propBook)).toBe(10_000);

    // Mark price up: sharePrice 12 → close realizes gain from market.
    equityCorp.sharePrice = 12;
    const closed = await closePosition(db as unknown as Db, corpId, {
      asset: "equity",
      ref: targetId,
      units: 1_000,
    });
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    expect(closed.proceeds).toBe(12_000);
    expect(closed.realizedPnl).toBe(2_000);
    expect(liveCorp.bankCharter!.cashReserves).toBe(before + 2_000);
    expect(liveCorp.bankCharter?.propBook ?? []).toHaveLength(0);
  });

  it("opens an equity position by the corporation's displayed name", async () => {
    liveCorp.ceoType = "npp";
    const opened = await openPosition(db as unknown as Db, corpId, {
      asset: "equity",
      ref: "Target",
      units: 100,
    });

    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.position.ref).toBe(equityCorp._id.toString());
  });

  it("markBook updates mark values without moving cash", async () => {
    liveCorp.bankCharter = makeCharter({
      propBook: [
        {
          asset: "equity",
          ref: equityCorp._id.toString(),
          units: 100,
          costBasis: 1_000,
          markValue: 1_000,
        },
      ],
      propBookMarkValue: 1_000,
    });
    const cashBefore = liveCorp.bankCharter!.cashReserves;
    equityCorp.sharePrice = 15;
    const marked = await markBook(db as unknown as Db, liveCorp.bankCharter);
    expect(marked.propBookMarkValue).toBe(1_500);
    expect(liveCorp.bankCharter!.cashReserves).toBe(cashBefore);
  });

  it("markBook batches price reads: one read per collection however large the book", async () => {
    const fundIds = [new ObjectId(), new ObjectId(), new ObjectId()];
    db.seed(
      "indexFunds",
      fundIds.map((_id, i) => ({ _id, quotedNav: 10 * (i + 1) }))
    );
    const issuerId = new ObjectId();
    db.seed("corporations", [
      { _id: issuerId, name: "Issuer", liquidCurrencyCode: "USD", countryId: "US" },
    ]);
    const bondIds = [new ObjectId(), new ObjectId()];
    db.seed(
      "bonds",
      bondIds.map((_id) => ({ _id, marketPrice: 0.5, faceValue: 100, corporationId: issuerId }))
    );
    liveCorp.bankCharter = makeCharter({
      propBook: [
        ...fundIds.map((id) => ({
          asset: "indexUnit" as const,
          ref: id.toString(),
          units: 2,
          costBasis: 1,
        })),
        // Duplicate ref and an unpriceable ref both stay in place.
        { asset: "indexUnit", ref: fundIds[0]!.toString(), units: 1, costBasis: 1 },
        { asset: "indexUnit", ref: new ObjectId().toString(), units: 1, costBasis: 1 },
        { asset: "equity", ref: equityCorp._id.toString(), units: 10, costBasis: 1 },
        ...bondIds.map((id) => ({
          asset: "bond" as const,
          ref: id.toString(),
          units: 3,
          costBasis: 1,
        })),
        { asset: "forex", ref: "EUR", units: 7, costBasis: 1 },
      ],
    });

    const counts: Record<string, number> = {};
    for (const name of ["indexFunds", "corporations", "bonds"]) {
      const col = db.collection(name);
      const find = col.find.bind(col);
      const findOne = col.findOne.bind(col);
      vi.spyOn(col, "find").mockImplementation((...args: Parameters<typeof find>) => {
        counts[name] = (counts[name] ?? 0) + 1;
        return find(...args);
      });
      vi.spyOn(col, "findOne").mockImplementation(async (...args: Parameters<typeof findOne>) => {
        counts[name] = (counts[name] ?? 0) + 1;
        return findOne(...args);
      });
    }

    const marked = await markBook(db as unknown as Db, liveCorp.bankCharter);

    // Before: one indexFunds read per index position, one corporations read per
    // equity position, and two reads per bond position.
    expect(counts).toEqual({ indexFunds: 1, corporations: 2, bonds: 1 });
    expect(marked.positions.map((p) => p.markValue)).toEqual([20, 40, 60, 10, 0, 100, 150, 150, 7]);
    expect(marked.propBookMarkValue).toBe(537);
  });

  it("force liquidation shrinks mark to leverage cap and returns cash", async () => {
    // L=50k + P=50k + M=1M - D=850k → equity=250k; ratio=4 > 3 → force
    liveCorp.bankCharter = makeCharter({
      postedCapital: 50_000,
      cashReserves: 50_000,
      interbankDebt: 850_000,
      propBook: [
        {
          asset: "equity",
          ref: equityCorp._id.toString(),
          units: 100_000,
          costBasis: 1_000_000,
          markValue: 1_000_000,
        },
      ],
      propBookMarkValue: 1_000_000,
    });
    equityCorp.sharePrice = 10;
    const marked = await markBook(db as unknown as Db, liveCorp.bankCharter!);
    expect(marked.propBookMarkValue).toBe(1_000_000);
    const result = await forceLiquidateToLeverageCap(
      db as unknown as Db,
      corpId,
      liveCorp.bankCharter!.cashReserves!,
      liveCorp.bankCharter!,
      marked
    );
    expect(result.forced).toBe(true);
    const equity = computePropEquityBase(result.cashReserves, result.charter);
    expect(result.charter.propBookMarkValue ?? 0).toBeLessThanOrEqual(
      PROP_LEVERAGE_MULTIPLE * equity + 1e-6
    );
    expect(result.cashReserves + (result.charter.propBookMarkValue ?? 0)).toBeCloseTo(
      50_000 + 1_000_000,
      5
    );
  });
});

describe("forced liquidation confidence penalty", () => {
  it("subtracts the provisional flat penalty", () => {
    const base = computeConfidence({
      cashReserves: 200_000,
      postedCapital: 200_000,
      cashBackedDeposits: 0,
      totalLoans: 0,
      reserveRatioRequired: 0.1,
      arrearsOutstanding: 0,
      defaultsLastTurn: 0,
      panicTurns: 0,
    });
    const penalized = computeConfidence({
      cashReserves: 200_000,
      postedCapital: 200_000,
      cashBackedDeposits: 0,
      totalLoans: 0,
      reserveRatioRequired: 0.1,
      arrearsOutstanding: 0,
      defaultsLastTurn: 0,
      panicTurns: 0,
      forcedLiquidation: true,
    });
    expect(base.confidence - penalized.confidence).toBeCloseTo(
      CONFIDENCE_FORCED_LIQUIDATION_PENALTY,
      5
    );
  });
});

describe("forex cap constant", () => {
  it("exports the locked provisional fractions", () => {
    expect(PROP_LEVERAGE_MULTIPLE).toBe(3);
    expect(PER_CURRENCY_FOREX_CAP_FRACTION).toBe(0.5);
  });
});
