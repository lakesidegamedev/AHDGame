/** Treasury cash accrual must be witnessed by the same per-turn owner. */
import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { deriveLedgerEntry } from "@/lib/ledger/deriveFromTx";
import { reconcileLedger } from "@/lib/ledger/reconcile";
import type { LedgerEntry } from "@/lib/ledger/types";
import type { FederalBudget } from "@/lib/db/types/budget";
import { INITIAL_RATES_1979 } from "@/lib/constants/currenciesTables";
import type { CountryId } from "@/lib/constants/countries";
import { processTreasuryTurn } from "./treasuryTurn";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function world(privateBankingEnabled = false) {
  const db = createInMemoryDb();
  db.seed("gameConfig", [{ _id: "default", ledgerShadow: true, privateBankingEnabled }]);
  db.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  db.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
  db.seed("federalBudget", [
    {
      _id: "federal",
      countryId: "US",
      currencyCode: "USD",
      gdp: 48000,
      revenue: { total: 48000 },
      spending: { total: 24000, debtInterest: 0 },
      debt: { principal: 0, interestRate: 0 },
      treasuryBalance: -1000,
    },
  ]);
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  return db;
}

describe("treasury accrual stock-flow ownership", () => {
  it.each([false, true])(
    "accrues only funded national cash, replays once, and restores the voted level with a historic key=%s",
    async (historic) => {
      vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
      try {
        const db = world();
        const budget = db.collection("federalBudget").docs[0];
        if (historic) delete budget.countryId;
        budget.treasuryBalance = 1000;
        budget.revenue = { total: 0 };
        budget.spending = {
          byCategory: { healthcare: 1440 },
          total: 1440,
          debtInterest: 0,
          supplyPrograms: [
            { programId: "clinic", category: "healthcare", annual: 480, protected: false },
            { programId: "medicaid", category: "healthcare", annual: 960, protected: true },
          ],
        };
        await processTreasuryTurn(40);
        expect(budget).toMatchObject({
          treasuryBalance: 980,
          treasuryAccrual: {
            programMetricEffects: [{ programId: "clinic", multiplier: 0 }],
          },
        });
        await processTreasuryTurn(40);
        expect(budget.treasuryBalance).toBe(980);
        budget.legislativeSupply = {
          revision: 1,
          grants: [
            {
              periodStart: 40,
              effectiveTurn: 41,
              through: 87,
              kind: "annual",
              billId: "renewed",
              lines: [{ programId: "clinic", percent: 150 }],
            },
          ],
        };
        await processTreasuryTurn(41);
        expect(budget).toMatchObject({
          treasuryBalance: 945,
          treasuryAccrual: {
            programMetricEffects: [{ programId: "clinic", multiplier: 1.25 }],
          },
          spending: { total: 1440 },
        });
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  function fundedCouponWorld(maturityTurn: number, treasuryCashLocal: number) {
    const db = world(true);
    const bankId = new ObjectId("650000000000000000000081");
    const bondId = new ObjectId("650000000000000000000082");
    db.collection("gameConfig").docs[0].treasuryCashLedgerEnabled = true;
    db.seed("corporations", [
      {
        _id: bankId,
        bankCharter: {
          status: "active",
          currency: "USD",
          charteredTurn: 4,
          cashReserves: 5,
        },
      },
    ]);
    db.seed("bondMarketPools", [{ _id: "USD", cashLocal: 0 }]);
    db.seed("bonds", [
      {
        _id: bondId,
        issuerType: "sovereign",
        countryId: "US",
        currencyCode: "USD",
        couponRate: 4.8,
        maturityTurn,
        matured: false,
        defaulted: false,
        publicFloat: 50,
        holders: [{ bankId, charteredTurn: 4, units: 50 }],
      },
    ]);
    const budget = db.collection("federalBudget").docs[0];
    budget.treasuryCashLocal = treasuryCashLocal;
    return { db, bondId };
  }

  it.each([10, 11])("pays contract coupons through maturity turn %i", async (maturityTurn) => {
    const { db } = fundedCouponWorld(maturityTurn, 1_000);

    await processTreasuryTurn(10);
    await processTreasuryTurn(10);

    expect(db.collection("federalBudget").docs[0].treasuryCashLocal).toBe(900);
    expect(db.collection("corporations").docs[0].bankCharter).toMatchObject({ cashReserves: 55 });
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBe(50);
  });

  it.each([false, true])(
    "pays mixed holders once on the first funded-cash turn with shadow=%s",
    async (ledgerShadow) => {
      const db = world(false);
      const config = db.collection("gameConfig").docs[0];
      config.ledgerShadow = ledgerShadow;
      const nppIds = Array.from(
        { length: 4 },
        (_, i) => new ObjectId(`65000000000000000000009${i}`)
      );
      const fundIds = Array.from(
        { length: 4 },
        (_, i) => new ObjectId(`6500000000000000000000a${i}`)
      );
      db.seed(
        "npps",
        nppIds.map((_id) => ({ _id, nppInvestmentCashAnchor: 0 }))
      );
      db.seed(
        "indexFunds",
        fundIds.map((_id) => ({ _id, cashAnchor: 0 }))
      );
      db.seed("bonds", [
        {
          _id: new ObjectId("6500000000000000000000b0"),
          issuerType: "sovereign",
          countryId: "US",
          currencyCode: "USD",
          couponRate: 4.8,
          maturityTurn: 48,
          matured: false,
          defaulted: false,
          publicFloat: 0,
          holders: [
            ...nppIds.map((nppId) => ({ nppId, units: 10 })),
            ...fundIds.map((fundId) => ({ fundId, units: 10 })),
          ],
        },
      ]);
      const budget = db.collection("federalBudget").docs[0];
      budget.treasuryCashLocal = 1_000;
      await processTreasuryTurn(9);
      expect(db.collection("indexFunds").docs.every((row) => row.cashAnchor === 0)).toBe(true);
      config.treasuryCashLedgerEnabled = true;
      const nppWrites = vi.spyOn(db.collection("npps"), "bulkWrite");
      const fundWrites = vi.spyOn(db.collection("indexFunds"), "bulkWrite");
      await processTreasuryTurn(10);
      await processTreasuryTurn(10);
      expect(budget.treasuryCashLocal).toBe(920);
      for (const row of db.collection("npps").docs) expect(row.nppInvestmentCashAnchor).toBe(10);
      for (const row of db.collection("indexFunds").docs) expect(row.cashAnchor).toBe(10);
      expect(nppWrites).toHaveBeenCalledTimes(2);
      expect(fundWrites).toHaveBeenCalledTimes(2);
    }
  );

  it("pays frozen coupon arrears without accruing new coupons after maturity", async () => {
    const { db, bondId } = fundedCouponWorld(9, 0);
    await processTreasuryTurn(8);
    const budget = db.collection("federalBudget").docs[0];
    expect(budget.bankSovereignClaims).toEqual([
      expect.objectContaining({ turn: 8, amountLocal: 50 }),
    ]);
    const openCouponClaims = () =>
      db
        .collection("sovereignCouponClaims")
        .docs.filter((row) => row.settledTurn === undefined)
        .map((row) => row.claim);
    expect(budget.sovereignCouponClaims ?? []).toEqual([]);
    expect(openCouponClaims()).toEqual([expect.objectContaining({ dueTurn: 8, amountLocal: 50 })]);

    budget.treasuryCashLocal = 1_000;
    await processTreasuryTurn(10);
    await processTreasuryTurn(10);

    expect(budget.treasuryCashLocal).toBe(900);
    expect(budget.bankSovereignClaims).toEqual([]);
    expect(openCouponClaims()).toEqual([]);
    expect(budget.sovereignCouponFrozenThrough).toEqual({ [`b${bondId.toHexString()}`]: 8 });
    expect(db.collection("corporations").docs[0].bankCharter).toMatchObject({ cashReserves: 55 });
    expect(db.collection("bondMarketPools").docs[0].cashLocal).toBe(50);
  });

  it("does not read an unfunded coupon backlog to build payee locks", async () => {
    // The production shape: a Treasury with no cash against a long backlog. The
    // payee locks used to come from every open claim document; now the server
    // groups the settleable ones down to distinct keys, scoped by budget and its
    // cash bound, and the prefetch groups the queue once for every budget.
    const { db } = fundedCouponWorld(11, 0);
    await processTreasuryTurn(8);
    expect(
      db.collection("sovereignCouponClaims").docs.filter((row) => row.settledTurn === undefined)
    ).toHaveLength(1);

    const claims = db.collection("sovereignCouponClaims");
    const find = vi.spyOn(claims, "find");
    const aggregate = vi.spyOn(claims, "aggregate");

    await processTreasuryTurn(10);

    // The phase prefetch runs only the oldest-open aggregation once, deriving
    // pool currencies from loaded claims and skipping settleable holder keys
    // when passable budgets cover the cohort.
    expect(aggregate).toHaveBeenCalledTimes(1);
    for (const [pipeline] of aggregate.mock.calls) {
      const [match] = pipeline as Array<{ $match?: Record<string, unknown> }>;
      const filter = match.$match ?? {};
      const branches = Array.isArray(filter.$or)
        ? (filter.$or as Array<Record<string, unknown>>)
        : [];
      expect(
        filter.budgetId !== undefined ||
          (branches.length > 0 && branches.every((row) => row.budgetId !== undefined))
      ).toBe(true);
    }
    // A budget with no cash against the backlog settles nothing, so the phase
    // skips its claim load; the only claim read left is the frozen-claim
    // install probe, scoped to this turn's ids.
    for (const [filter] of find.mock.calls) {
      const scoped = filter as Record<string, unknown>;
      expect(scoped.budgetId ?? scoped._id).toBeDefined();
    }
  });

  it("does not treat modeled revenue totals as spendable cash under the funded-cash flag", async () => {
    const db = world(false);
    await db
      .collection("gameConfig")
      .updateOne({ _id: "default" }, { $set: { treasuryCashLedgerEnabled: true } });
    await db
      .collection("federalBudget")
      .updateOne({ _id: "federal" }, { $set: { revenue: { total: 4_800_000 } } });

    await processTreasuryTurn(10);

    expect(db.collection("federalBudget").docs[0].treasuryCashLocal).toBeUndefined();
    expect(db.collection("federalBudget").docs[0].treasuryAccrual).toMatchObject({
      treasuryCashLedgerEnabled: true,
    });
  });

  it("reads bonds without holder arrays while bank treasury holdings are disabled", async () => {
    const db = world(false);
    const bonds = db.collection("bonds");
    const find = vi.spyOn(bonds, "find");
    await processTreasuryTurn(10);
    // One projected coupon-book read prices debt service (#2089); the funded
    // holder paths stay off, so holder arrays are never loaded.
    expect(find).toHaveBeenCalledTimes(1);
    const options = (find.mock.calls[0] as unknown[] | undefined)?.[1] as
      { projection?: Record<string, unknown> } | undefined;
    expect(options?.projection).not.toHaveProperty("holders");
  });

  /**
   * A process death at ANY write boundary of the treasury phase, followed by a
   * rerun of the same turn, lands the same cash, holder credits and ledger as an
   * uninterrupted turn. Sweeps every write call, before and after it applies.
   */
  async function mixedHolderWorldAfterTurn9() {
    const db = world(false);
    const nppIds = Array.from({ length: 4 }, (_, i) => new ObjectId(`65000000000000000000009${i}`));
    const fundIds = Array.from(
      { length: 4 },
      (_, i) => new ObjectId(`6500000000000000000000a${i}`)
    );
    db.seed(
      "npps",
      nppIds.map((_id) => ({ _id, nppInvestmentCashAnchor: 0 }))
    );
    db.seed(
      "indexFunds",
      fundIds.map((_id) => ({ _id, cashAnchor: 0 }))
    );
    db.seed("bonds", [
      {
        _id: new ObjectId("6500000000000000000000b0"),
        issuerType: "sovereign",
        countryId: "US",
        currencyCode: "USD",
        couponRate: 4.8,
        maturityTurn: 48,
        matured: false,
        defaulted: false,
        publicFloat: 0,
        holders: [
          ...nppIds.map((nppId) => ({ nppId, units: 10 })),
          ...fundIds.map((fundId) => ({ fundId, units: 10 })),
        ],
      },
    ]);
    db.collection("federalBudget").docs[0].treasuryCashLocal = 1_000;
    await processTreasuryTurn(9);
    db.collection("gameConfig").docs[0].treasuryCashLedgerEnabled = true;
    return db;
  }

  function endState(db: Awaited<ReturnType<typeof mixedHolderWorldAfterTurn9>>) {
    return {
      cashLocal: db.collection("federalBudget").docs[0].treasuryCashLocal,
      balance: db.collection("federalBudget").docs[0].treasuryBalance,
      npps: db.collection("npps").docs.map((r) => r.nppInvestmentCashAnchor),
      funds: db.collection("indexFunds").docs.map((r) => r.cashAnchor),
      ledgerEntries: db.collection("ledgerEntries").docs.length,
    };
  }

  it("a death at any write boundary then a rerun equals an uninterrupted turn", async () => {
    const clean = await mixedHolderWorldAfterTurn9();
    await processTreasuryTurn(10);
    const expected = endState(clean);
    expect(expected.cashLocal).toBe(920);

    let boundaries = 0;
    for (const afterWrite of [false, true]) {
      for (let onCall = 1; onCall <= 80; onCall++) {
        const db = await mixedHolderWorldAfterTurn9();
        const crash = withInjectedCrash(db, { onCall, afterWrite });
        vi.mocked(getDb).mockResolvedValue(crash.db);
        let died = false;
        try {
          await processTreasuryTurn(10);
        } catch {
          died = true;
        }
        vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
        if (!died) break;
        boundaries += 1;
        await processTreasuryTurn(10);
        expect(endState(db), `death at write ${onCall} afterWrite=${afterWrite}`).toEqual(expected);
      }
    }
    expect(boundaries).toBeGreaterThan(4);
  });

  it("funds opening bank-holder coupons once from treasury cash without changing gross budget interest", async () => {
    const db = world(true);
    const bankId = new ObjectId("650000000000000000000001");
    const bondId = new ObjectId("650000000000000000000002");
    await db.collection("corporations").insertOne({
      _id: bankId,
      bankCharter: {
        status: "active",
        currency: "USD",
        charteredTurn: 4,
        cashReserves: 5,
      },
    });
    await db.collection("bonds").insertOne({
      _id: bondId,
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      couponRate: 4.8,
      maturityTurn: 48,
      defaulted: false,
      holders: [{ bankId, charteredTurn: 4, units: 100 }],
    });
    await db.collection("federalBudget").updateOne(
      { _id: "federal" },
      {
        $set: {
          treasuryBalance: 1_000,
          debt: { principal: 48_000, interestRate: 0.05 },
          spending: { total: 24_000, debtInterest: 7_500 },
        },
      }
    );

    await processTreasuryTurn(10);
    const budget = db.collection("federalBudget").docs[0] as Pick<
      FederalBudget,
      "spending" | "treasuryAccrual" | "bankSovereignClaims" | "treasuryBalance"
    >;
    const receipt = budget.treasuryAccrual as {
      cashDelta: number;
      bankCouponPlan?: Array<{ amountLocal: number; bankId: string; charteredTurn: number }>;
      components: { debtService: number };
    };
    expect(receipt.bankCouponPlan).toEqual([
      {
        amountLocal: 100,
        bankId: bankId.toHexString(),
        charteredTurn: 4,
        bondIds: [bondId.toHexString()],
      },
    ]);
    expect(receipt.components.debtService).toBeCloseTo(0);
    expect(budget.spending.debtInterest).toBe(7_500);
    expect(budget.bankSovereignClaims).toEqual([]);
    expect(budget.treasuryBalance).toBe(1_000 + receipt.cashDelta - 100);
    expect(
      (db.collection("corporations").docs[0].bankCharter as { cashReserves: number }).cashReserves
    ).toBe(105);
    expect(db.collection("bankMoneyMoves").docs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ _id: expect.stringContaining(":funding:10"), status: "applied" }),
        expect.objectContaining({ _id: expect.stringContaining(":bank:10"), status: "applied" }),
      ])
    );
    const transfer = db
      .collection("ledgerEntries")
      .docs.find((entry) => entry.emitSite === "banking/bankSovereignClaims");
    expect(transfer?.legs).toMatchObject([
      { account: "government:US:USD", amount: -100, role: "primary" },
      { account: `bank_vault:${bankId.toHexString()}:USD`, amount: 100, role: "contra" },
    ]);
  });

  it("records the actual signed treasury movement without inventing financing", async () => {
    const db = world();
    await processTreasuryTurn(10);
    const close = Number(db.collection("federalBudget").docs[0].treasuryBalance);
    expect(close).toBe(-500);
    const report = reconcileLedger({
      turn: 10,
      openingBalances: { "government:US:USD": -1000 },
      closingBalances: { "government:US:USD": close },
      entries: db.collection("ledgerEntries").docs as unknown as LedgerEntry[],
    });
    expect(report.stockVsFlow.divergentCount).toBe(0);
    expect(report.trialBalance.status).toBe("green");
    expect(report.unattributed).toEqual([]);
  });
  it("two concurrent phase calls accrue once and publish one witness", async () => {
    const db = world();
    await Promise.all([processTreasuryTurn(10), processTreasuryTurn(10)]);
    expect(db.collection("federalBudget").docs[0].treasuryBalance).toBe(-500);
    expect(db.collection("ledgerEntries").docs).toHaveLength(1);
  });

  // Accrual and witness publishing use separate bulk writes.
  it.each([
    { collection: "federalBudget", op: "bulkWrite" as const, afterWrite: true },
    { collection: "ledgerEntries", op: "bulkWrite" as const, afterWrite: false },
    { collection: "ledgerEntries", op: "bulkWrite" as const, afterWrite: true },
  ])("recovers $collection afterWrite=$afterWrite without charging again", async (fault) => {
    const db = world();
    const crash = withInjectedCrash(db, { ...fault, onCall: 1 });
    vi.mocked(getDb).mockResolvedValue(crash.db);
    await expect(processTreasuryTurn(10)).rejects.toThrow("crash");
    await processTreasuryTurn(10);
    expect(db.collection("federalBudget").docs[0].treasuryBalance).toBe(-500);
    expect(db.collection("ledgerEntries").docs).toHaveLength(1);
  });

  it("recovers the previous witness before the next turn replaces its receipt", async () => {
    const db = world();
    const crash = withInjectedCrash(db, {
      collection: "ledgerEntries",
      op: "bulkWrite",
      onCall: 1,
    });
    vi.mocked(getDb).mockResolvedValue(crash.db);
    await expect(processTreasuryTurn(10)).rejects.toThrow("crash");
    await processTreasuryTurn(11);
    expect(db.collection("federalBudget").docs[0].treasuryBalance).toBe(0);
    expect(
      db
        .collection("ledgerEntries")
        .docs.map((d) => d.turn)
        .sort()
    ).toEqual([10, 11]);
  });

  it("preserves negative cash and records named spending, service and rounding", async () => {
    const db = world();
    await db.collection("federalBudget").updateOne(
      { _id: "federal" },
      {
        $set: {
          revenue: { total: 4801 },
          spending: { total: 9601, debtInterest: 0 },
          debt: { principal: 48000, interestRate: 0.05 },
          unionsBanned: true,
          unionEnforcementPosture: "crackdown",
          gdp: 48000,
        },
      }
    );
    await processTreasuryTurn(10);
    const close = Number(db.collection("federalBudget").docs[0].treasuryBalance);
    expect(close).toBeLessThan(-1100);
    const entries = db.collection("ledgerEntries").docs as unknown as LedgerEntry[];
    expect(entries[0].legs.some((l) => l.account.includes("fiscal_debt_service"))).toBe(true);
    expect(entries[0].legs.some((l) => l.account.includes("fiscal_union_enforcement"))).toBe(true);
    const report = reconcileLedger({
      turn: 10,
      openingBalances: { "government:US:USD": -1000 },
      closingBalances: { "government:US:USD": close },
      entries,
    });
    expect(report.stockVsFlow.divergentCount).toBe(0);
  });

  it.each(["gov_tax_revenue", "gov_coupon_payment"] as const)(
    "marks %s statistics without suppressing real cash rows",
    (type) => {
      const row = {
        type,
        turn: 10,
        createdAt: new Date(),
        subjectType: "government" as const,
        countryId: "US",
        amount: 100,
        currencyCode: "USD" as const,
        anchorAmount: 100,
      };
      expect(deriveLedgerEntry({ ...row, meta: { treasuryCashMovement: false } })).toBeNull();
      expect(deriveLedgerEntry(row)).not.toBeNull();
    }
  );
  it.each([undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses invalid floating USD FX %s before cash accrual",
    async (rate) => {
      const db = world();
      await db.collection("exchangeRates").deleteMany({});
      if (rate !== undefined) db.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate }]);
      await expect(processTreasuryTurn(10)).rejects.toThrow("exchange rate");
      expect(db.collection("federalBudget").docs[0].treasuryBalance).toBe(-1000);
      expect(db.collection("federalBudget").docs[0].treasuryAccrual).toBeUndefined();
      expect(db.collection("ledgerEntries").docs).toHaveLength(0);
    }
  );
  it("prevalidates the full cohort before advancing any earlier valid treasury", async () => {
    const db = world();
    await db.collection("federalBudget").insertOne({
      ...db.collection("federalBudget").docs[0],
      _id: "UK",
      countryId: "UK",
      currencyCode: "GBP",
    });
    await expect(processTreasuryTurn(10)).rejects.toThrow("GBP");
    for (const budget of db.collection("federalBudget").docs) {
      expect(budget.treasuryBalance).toBe(-1000);
      expect(budget.treasuryAccrual).toBeUndefined();
    }
    expect(db.collection("ledgerEntries").docs).toHaveLength(0);
  });
  it.each([
    ["BG", "BGL"],
    ["CS", "CSK"],
    ["HU", "HUF"],
    ["PL", "PLZ"],
    ["RO", "ROL"],
    ["YU", "YUD"],
  ])(
    "values budget-only %s using authored era without creating a tradable rate",
    async (countryId, currencyCode) => {
      const db = world();
      await db
        .collection("gameState")
        .updateOne({ _id: "current" }, { $set: { preset: "1991-default" } });
      await db
        .collection("federalBudget")
        .updateOne({ _id: "federal" }, { $set: { countryId, currencyCode } });
      await processTreasuryTurn(10);
      const budget = db.collection("federalBudget").docs[0];
      const receipt = budget.treasuryAccrual as {
        anchorRate: number;
        anchorRateSource: string;
        anchorRatePreset: string;
      };
      expect(budget.treasuryBalance).toBe(-500);
      expect(receipt.anchorRate).toBeGreaterThan(0);
      expect(receipt.anchorRateSource).toBe("authored_budget_only");
      expect(receipt.anchorRatePreset).toBe("1991-default");
      expect(db.collection("exchangeRates").docs).toHaveLength(1);
      const report = reconcileLedger({
        turn: 10,
        openingBalances: {
          [`government:${countryId}:${currencyCode}`]: -1000 / receipt.anchorRate,
        },
        closingBalances: { [`government:${countryId}:${currencyCode}`]: -500 / receipt.anchorRate },
        entries: db.collection("ledgerEntries").docs as unknown as LedgerEntry[],
      });
      expect(report.stockVsFlow.divergentCount).toBe(0);
    }
  );
  it("rejects corrupt explicit budget-only FX before any treasury advances", async () => {
    const db = world();
    await db
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { preset: "1991-default" } });
    db.seed("federalBudget", [
      {
        ...db.collection("federalBudget").docs[0],
        _id: "budget-only",
        countryId: "BG",
        currencyCode: "BGL",
      },
    ]);
    db.seed("exchangeRates", [{ _id: "BGL", currencyCode: "BGL", rate: 0 }]);
    await expect(processTreasuryTurn(10)).rejects.toThrow("exchange rate for BGL");
    expect(db.collection("federalBudget").docs.every((b) => b.treasuryBalance === -1000)).toBe(
      true
    );
    expect(db.collection("ledgerEntries").docs).toHaveLength(0);
  });
  it("keeps flag-off native cash and retries independent of unavailable FX", async () => {
    const db = world();
    await db
      .collection("gameConfig")
      .updateOne({ _id: "default" }, { $set: { ledgerShadow: false } });
    await db.collection("exchangeRates").deleteMany({});
    await processTreasuryTurn(10);
    await processTreasuryTurn(10);
    expect(db.collection("federalBudget").docs[0].treasuryBalance).toBe(-500);
    expect(db.collection("federalBudget").docs[0].treasuryAccrual).toMatchObject({
      anchorRate: null,
      anchorRateSource: "unpriced",
      ledgerShadow: false,
    });
    expect(db.collection("ledgerEntries").docs).toHaveLength(0);
    // Enabling shadow accounting never fabricates the previous receipt's rate.
    await db
      .collection("gameConfig")
      .updateOne({ _id: "default" }, { $set: { ledgerShadow: true } });
    await expect(processTreasuryTurn(11)).rejects.toThrow("exchange rate for USD");
    expect(db.collection("federalBudget").docs[0].treasuryBalance).toBe(-500);
    db.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1.25 }]);
    await processTreasuryTurn(10);
    expect(db.collection("ledgerEntries").docs).toHaveLength(0);
    await processTreasuryTurn(11);
    expect(db.collection("federalBudget").docs[0].treasuryBalance).toBe(0);
    expect(db.collection("ledgerEntries").docs.map((e) => e.turn)).toEqual([11]);
  });
  it("settles the flag-off 1979 Eastern bloc cohort at its authored rates", async () => {
    const db = world();
    await db
      .collection("gameConfig")
      .updateOne({ _id: "default" }, { $set: { ledgerShadow: false } });
    await db
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { preset: "1979-default" } });
    await db.collection("exchangeRates").deleteMany({});
    const template = db.collection("federalBudget").docs[0];
    for (const [countryId, currencyCode] of [
      ["BG", "BGL"],
      ["CS", "CSK"],
      ["HU", "HUF"],
      ["PL", "PLZ"],
      ["RO", "ROL"],
      ["YU", "YUD"],
    ])
      db.seed("federalBudget", [{ ...template, _id: countryId, countryId, currencyCode }]);
    expect((await processTreasuryTurn(10)).countriesProcessed).toBe(7);
    expect((await processTreasuryTurn(10)).countriesProcessed).toBe(0);
    for (const budget of db.collection("federalBudget").docs) {
      const authored = INITIAL_RATES_1979[budget.countryId as CountryId];
      expect(budget.treasuryBalance).toBe(-500);
      expect(budget.treasuryAccrual).toMatchObject(
        budget._id === template._id
          ? { anchorRate: null, anchorRateSource: "unpriced", ledgerShadow: false }
          : { anchorRate: authored, anchorRateSource: "authored_budget_only", ledgerShadow: false }
      );
    }
    expect(db.collection("ledgerEntries").docs).toHaveLength(0);
  });
});
